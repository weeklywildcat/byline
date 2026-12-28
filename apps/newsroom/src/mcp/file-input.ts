import { lookup } from "node:dns/promises";
import { request } from "node:https";
import type { IncomingHttpHeaders } from "node:http";
import { checkServerIdentity } from "node:tls";
import { extname } from "node:path";
import { fileTypeFromBuffer } from "file-type";
import { APIError } from "payload";
import { z } from "zod";
import { callbackUrl, publicAddress } from "./webhooks";

// OpenAI's file parameter contract: all four properties must appear in the
// schema, but only file_id and download_url are required. No arbitrary URLs.
export const fileParam = z.strictObject({
  download_url: z.string().min(1).max(8192),
  file_id: z.string().min(1).max(512),
  mime_type: z.string().max(200).optional(),
  file_name: z.string().max(500).optional()
});
export type FileParam = z.infer<typeof fileParam>;
export const MCP_FILE_MAX_BYTES = 50 * 1024 * 1024 - 1;
export const MCP_TRANSCRIPT_MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 2;

export type DownloadedFile = { data: Buffer; contentType?: string; disposition?: string };
type Hop = DownloadedFile | { redirect: string };
type Transfer = (target: URL, signal: AbortSignal, maxBytes: number) => Promise<Hop>;
type Resolve = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

/** Only OpenAI's file-serving domain by default; operators can add exact,
 * trusted file hosts, e.g. a particular signed-URL storage account. Never
 * trust a shared storage domain, wildcard supplied by a caller, or IP literal. */
export function attachmentUrl(value: string, extraHosts = process.env.BYLINE_MCP_FILE_HOSTS ?? ""): URL {
  let url: URL;
  try { url = callbackUrl(value); }
  catch { throw new APIError("Invalid attachment URL.", 400); }
  const allowed = extraHosts.split(",").map((host) => host.trim().toLowerCase()).filter(Boolean);
  const host = url.hostname;
  if (!(host === "oaiusercontent.com" || host.endsWith(".oaiusercontent.com") || allowed.includes(host))) {
    throw new APIError("Attachment host is not allowed.", 400);
  }
  return url;
}

export async function attachmentAddress(host: string, signal: AbortSignal, resolve: Resolve = (name) => lookup(name, { all: true })) {
  signal.throwIfAborted();
  const addresses = await new Promise<Array<{ address: string; family: number }>>((done, fail) => {
    const abort = () => fail(new Error("Attachment timed out"));
    signal.addEventListener("abort", abort, { once: true });
    resolve(host).then(done, fail).finally(() => signal.removeEventListener("abort", abort));
  });
  if (!addresses.length || addresses.some(({ address }) => !publicAddress(address))) throw new APIError("Unsafe attachment address.", 400);
  return addresses[0]!.address;
}

/** Content length is only an early rejection; count the actual bytes too. */
export async function attachmentBody(stream: AsyncIterable<Uint8Array>, headers: IncomingHttpHeaders, maxBytes: number) {
  const length = headers["content-length"];
  if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > maxBytes)) throw new APIError("Attachment is too large.", 413);
  if (headers["content-encoding"] && headers["content-encoding"].toLowerCase() !== "identity") throw new APIError("Compressed HTTP attachments are not supported.", 400);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new APIError("Attachment is too large.", 413);
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  if (!size || (length !== undefined && Number(length) !== size)) throw new APIError("Attachment is empty or incomplete.", 400);
  return Buffer.concat(chunks, size);
}

const transfer: Transfer = async (target, signal, maxBytes) => {
  const address = await attachmentAddress(target.hostname, signal);
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: address, port: 443, servername: target.hostname, rejectUnauthorized: true,
      checkServerIdentity: (_, certificate) => checkServerIdentity(target.hostname, certificate),
      path: target.pathname + target.search, method: "GET", agent: false, signal,
      // Never forward a Byline credential, cookie, or arbitrary caller header.
      headers: { Host: target.host, Accept: "*/*", "Accept-Encoding": "identity" }
    }, (res) => {
      const status = res.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.destroy();
        resolve({ redirect: res.headers.location });
        return;
      }
      if (status !== 200) {
        res.destroy();
        reject(new APIError("Attachment is unavailable or expired. Attach it again.", 400));
        return;
      }
      attachmentBody(res, res.headers, maxBytes).then((data) => resolve({
        data, contentType: res.headers["content-type"], disposition: res.headers["content-disposition"]
      }), (error) => { res.destroy(); reject(error); });
    });
    req.on("error", reject);
    req.end();
  });
};

/** Pins each HTTPS connection to a validated public address. Redirects are
 * independently checked. A single deadline covers DNS, redirects and body. */
export async function downloadMcpFile(file: FileParam, maxBytes = MCP_FILE_MAX_BYTES, send: Transfer = transfer): Promise<DownloadedFile> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let url = attachmentUrl(file.download_url);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      signal.throwIfAborted();
      const result = await send(url, signal, maxBytes);
      if (!("redirect" in result)) return result;
      if (hop === MAX_REDIRECTS) break;
      url = attachmentUrl(new URL(result.redirect, url).href);
    }
    throw new APIError("Attachment redirected too many times.", 400);
  } catch (error) {
    if (error instanceof APIError) throw error;
    // Signed URLs/tokens and raw network errors must never become tool output.
    throw new APIError("Attachment download failed or expired. Attach it again.", signal.aborted ? 504 : 502);
  }
}

const typesByExtension: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", avif: "image/avif", gif: "image/gif",
  heic: "image/heic", heif: "image/heif", pdf: "application/pdf", mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac",
  wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg", webm: "video/webm", txt: "text/plain", csv: "text/csv",
  vtt: "text/vtt", srt: "application/x-subrip", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
};
const aliases: Record<string, string> = { "audio/x-m4a": "audio/mp4", "audio/x-wav": "audio/wav", "audio/webm": "video/webm", "audio/x-aac": "audio/aac", "application/ogg": "audio/ogg", "image/jpg": "image/jpeg" };
const mime = (value?: string) => {
  const type = value?.split(";")[0]?.trim().toLowerCase() ?? "";
  return aliases[type] ?? type;
};
const generic = new Set(["", "application/octet-stream", "binary/octet-stream"]);
const textTypes = new Set(["text/plain", "text/csv", "text/vtt", "application/x-subrip"]);
const extension = (name: string) => extname(name).slice(1).toLowerCase();
function dispositionFilename(value?: string) {
  const utf = value?.match(/(?:^|;)\s*filename\*=UTF-8''([^;]+)/i)?.[1];
  if (utf) {
    try { return decodeURIComponent(utf.trim()); } catch { /* use ordinary filename */ }
  }
  const normal = value?.match(/(?:^|;)\s*filename\s*=\s*(?:"([^"]+)"|([^;]+))/i);
  return normal?.[1] ?? normal?.[2]?.trim();
}
function safeName(value?: string) {
  return (value ?? "").replace(/\\/g, "/").split("/").pop()!.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
}
function validText(buf: Buffer) {
  try { return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(new TextDecoder("utf-8", { fatal: true }).decode(buf)); }
  catch { return false; }
}

/** Determine the real binary type; when the detector cannot identify text,
 * accept only known UTF-8 text formats. Native Payload still validates uploads
 * and owns image processing, filename collisions and file storage. */
export async function payloadFile(file: FileParam, downloaded: DownloadedFile, allowed: readonly string[]) {
  const name = safeName(file.file_name || dispositionFilename(downloaded.disposition));
  const extType = typesByExtension[extension(name)];
  const declared = mime(file.mime_type);
  const header = mime(downloaded.contentType);
  let detected: Awaited<ReturnType<typeof fileTypeFromBuffer>>;
  try { detected = await fileTypeFromBuffer(downloaded.data); }
  catch { throw new APIError("Attachment is invalid or unsupported.", 400); }
  const actual = mime(detected?.mime);
  // Unknown binary containers are rejected rather than trusted by extension.
  const textHint = extType ?? (!generic.has(declared) ? declared : header);
  const type = actual || (textTypes.has(textHint) && validText(downloaded.data) ? textHint : "");
  if (!type || !allowed.includes(type)) throw new APIError("Attachment format is unsupported.", 415);
  const ext = extension(name);
  const keep = typesByExtension[ext] === type;
  const preferred = Object.entries(typesByExtension).find(([, candidate]) => candidate === type)?.[0];
  if (!preferred) throw new APIError("Attachment format is unsupported.", 415);
  const base = name ? (ext ? name.slice(0, -ext.length - 1) : name) : "attachment";
  const finalName = keep ? name : (base.replace(/^\.+$/, "") || "attachment") + "." + preferred;
  return { data: downloaded.data, size: downloaded.data.length, mimetype: type, name: finalName };
}

/** The file_id is stable across a renewed signed download URL. No URL is
 * stored, logged, or included in receipt identity. */
export function fileIdentity({ download_url: _url, ...identity }: FileParam) { return identity; }
