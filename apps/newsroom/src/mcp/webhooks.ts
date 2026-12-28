import { createHmac, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request, type RequestOptions } from "node:https";
import { BlockList, isIP, type TcpNetConnectOpts } from "node:net";
import { checkServerIdentity } from "node:tls";
import { secretMatches } from "./config";

const TIMEOUT_MS = 8_000;
const blocked = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]
] as const) blocked.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) {
  blocked.addSubnet(network, prefix, "ipv6");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

export function publicAddress(address: string) {
  const family = isIP(address);
  return family === 4 ? !blocked.check(address, "ipv4") : family === 6 && !address.includes("%") &&
    globalV6.check(address, "ipv6") && !blocked.check(address, "ipv6");
}

export function callbackUrl(value: string): URL {
  const url = new URL(value);
  // DNS names, HTTPS on its default port, no credentials, fragments or IP literals.
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash ||
      isIP(url.hostname.replace(/^\[|\]$/g, "")) || !url.hostname.includes(".")) throw new Error("Invalid callback URL");
  return url;
}

export function signingKey(secret: string) {
  if (!/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret)) throw new Error("Invalid webhook signing secret");
  const encoded = secret.slice(6);
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length < 24 || bytes.length > 64 || bytes.toString("base64").replace(/=+$/, "") !== encoded.replace(/=+$/, "")) {
    throw new Error("Invalid webhook signing secret");
  }
  return bytes;
}

export function signedHeaders(id: string, subscriptionId: string, body: string, secrets: string[], time = new Date()) {
  const timestamp = String(Math.floor(time.getTime() / 1000));
  return {
    "Content-Type": "application/json",
    "webhook-id": id,
    "webhook-timestamp": timestamp,
    "webhook-signature": secrets.map((secret) => "v1," + createHmac("sha256", signingKey(secret)).update(`${id}.${timestamp}.${body}`).digest("base64")).join(" "),
    "X-MCP-Subscription-Id": subscriptionId
  };
}

type WebhookOptions = { readBody?: boolean; beforeSend?: () => Promise<boolean> };
export type WebhookSender = (url: string, headers: Record<string, string>, body: string, options?: WebhookOptions) => Promise<{ status: number; body: string }>;

export const sendWebhook: WebhookSender = async (value, headers, body, options) => {
  const target = callbackUrl(value);
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  // Resolve on EVERY connection, refuse mixed public/private results, then pin
  // the socket to a vetted address. SNI and certificate checks use the DNS name.
  const addresses = await new Promise<Array<{ address: string; family: number }>>((resolve, reject) => {
    const abort = () => reject(new Error("Callback timeout"));
    signal.addEventListener("abort", abort, { once: true });
    lookup(target.hostname, { all: true }).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
  if (!addresses.length || addresses.some(({ address }) => !publicAddress(address))) throw new Error("Unsafe callback address");
  return new Promise((resolve, reject) => {
    const requestOptions: RequestOptions & Pick<TcpNetConnectOpts, "autoSelectFamily" | "autoSelectFamilyAttemptTimeout"> = {
      // Let Node try the vetted TCP addresses within the single deadline. No
      // DNS re-resolution, and no application-level retry after a POST.
      hostname: target.hostname, port: 443, servername: target.hostname, rejectUnauthorized: true,
      autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 250,
      lookup: (_hostname, lookupOptions, callback) => {
        if (lookupOptions.all) callback(null, addresses);
        else {
          const first = addresses[0]!;
          callback(null, first.address, first.family);
        }
      },
      checkServerIdentity: (_, certificate) => checkServerIdentity(target.hostname, certificate),
      path: target.pathname + target.search, method: "POST", agent: false, signal,
      headers: { ...headers, Host: target.host, "Content-Length": Buffer.byteLength(body) }
    };
    const req = request(requestOptions, (res) => {
      res.on("error", reject);
      // Only a successful verification needs a body. Delivery acknowledgement
      // is status-only, including large HTML error pages such as 410 Gone.
      if (!options?.readBody || (res.statusCode ?? 0) < 200 || (res.statusCode ?? 0) >= 300) {
        resolve({ status: res.statusCode ?? 0, body: "" });
        res.destroy();
        return;
      }
      let size = 0;
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 4096) res.destroy(new Error("Callback response too large"));
        else chunks.push(chunk);
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.on("socket", (socket) => {
      socket.once("secureConnect", async () => {
        try {
          if (options?.beforeSend && !await options.beforeSend()) {
            req.destroy(new Error("Callback no longer authorized"));
            return;
          }
          if (!req.destroyed && !signal.aborted) req.end(body);
        } catch (error) {
          req.destroy(error instanceof Error ? error : new Error("Callback authorization failed"));
        }
      });
    });
  });
};

export async function verifyCallback(url: string, secret: string, id: string, send: WebhookSender = sendWebhook) {
  const challenge = randomBytes(32).toString("base64url");
  const body = JSON.stringify({ type: "verification", challenge });
  const response = await send(url, signedHeaders("verify_" + randomBytes(24).toString("hex"), id, body, [secret]), body, { readBody: true });
  if (response.status < 200 || response.status >= 300) return false;
  try {
    const echoed = JSON.parse(response.body)?.challenge;
    return typeof echoed === "string" && secretMatches(challenge, echoed);
  } catch { return false; }
}
