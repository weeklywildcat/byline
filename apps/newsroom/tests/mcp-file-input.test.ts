import { Readable } from "node:stream";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { attachmentAddress, attachmentBody, attachmentUrl, downloadMcpFile, fileIdentity, fileParam, payloadFile } from "../src/mcp/file-input";

const file = { file_id: "file-123", download_url: "https://files.oaiusercontent.com/attachment?secret=token" };

describe("ChatGPT file inputs", () => {
  it("advertises the complete file parameter contract and allows omitted metadata", () => {
    const schema = z.toJSONSchema(fileParam);
    expect(Object.keys(schema.properties!).sort()).toEqual(["download_url", "file_id", "file_name", "mime_type"]);
    expect(schema.required?.sort()).toEqual(["download_url", "file_id"]);
    expect(fileParam.parse(file)).toEqual(file);
    expect(fileParam.safeParse({ ...file, headers: {} }).success).toBe(false);
    expect(fileIdentity(file)).toEqual(fileIdentity({ ...file, download_url: "https://files.oaiusercontent.com/renewed" }));
    expect(JSON.stringify(fileIdentity(file))).not.toContain("token");
  });

  it("allows only HTTPS attachment hosts without credentials, fragments or IP literals", () => {
    expect(attachmentUrl(file.download_url, "").hostname).toBe("files.oaiusercontent.com");
    for (const url of [
      "http://files.oaiusercontent.com/a", "https://files.oaiusercontent.com.evil.test/a",
      "https://oaiusercontent.com@evil.test/a", "https://user@files.oaiusercontent.com/a",
      "https://files.oaiusercontent.com:8443/a", "https://files.oaiusercontent.com/a#secret",
      "https://127.0.0.1/a", "https://[::1]/a", "https://localhost/a", "https://random.blob.core.windows.net/a"
    ]) expect(() => attachmentUrl(url, "")).toThrow();
    expect(attachmentUrl("https://account.blob.core.windows.net/a", "account.blob.core.windows.net").hostname).toBe("account.blob.core.windows.net");
    expect(() => attachmentUrl("https://random.blob.core.windows.net/a", "*.blob.core.windows.net")).toThrow();
  });

  it("rejects empty or mixed private DNS answers before connecting", async () => {
    const signal = new AbortController().signal;
    const publicIp = { address: "8.8.8.8", family: 4 };
    expect(await attachmentAddress("files.oaiusercontent.com", signal, async () => [publicIp])).toBe(publicIp.address);
    for (const addresses of [[], [{ address: "127.0.0.1", family: 4 }], [publicIp, { address: "10.0.0.1", family: 4 }], [{ address: "::ffff:127.0.0.1", family: 6 }]])
      await expect(attachmentAddress("files.oaiusercontent.com", signal, async () => addresses)).rejects.toThrow("Unsafe attachment address");
  });

  it("revalidates redirects and redacts raw download failures", async () => {
    const data = Buffer.from("ok");
    const send = vi.fn(async () => ({ data }));
    const blocked = vi.fn(async () => ({ redirect: "https://127.0.0.1/private" }));
    await expect(downloadMcpFile(file, 10, blocked)).rejects.toThrow("Invalid attachment URL");
    expect(blocked).toHaveBeenCalledTimes(1);
    const redirect = vi.fn(async () => ({ redirect: "/next?secret=other" })).mockResolvedValueOnce({ redirect: "https://evil.test/a" });
    await expect(downloadMcpFile(file, 10, redirect)).rejects.toThrow("Attachment host is not allowed");
    expect(redirect).toHaveBeenCalledTimes(1);
    const allowed = vi.fn<(url: URL) => Promise<{ redirect: string } | { data: Buffer }>>()
      .mockResolvedValueOnce({ redirect: "/next?secret=renewed" }).mockResolvedValueOnce({ data });
    expect(await downloadMcpFile(file, 10, allowed)).toEqual({ data });
    expect(allowed.mock.calls[1]?.[0].href).toBe("https://files.oaiusercontent.com/next?secret=renewed");
    redirect.mockClear();
    await expect(downloadMcpFile(file, 10, redirect)).rejects.toThrow("redirected too many times");
    expect(redirect).toHaveBeenCalledTimes(3);
    send.mockRejectedValueOnce(new Error(file.download_url));
    await expect(downloadMcpFile(file, 10, send)).rejects.toThrow("Attachment download failed or expired");
  });

  it("bounds actual streamed bytes, rejects incomplete and compressed responses", async () => {
    const body = (...chunks: string[]) => Readable.from(chunks.map((s) => Buffer.from(s)));
    expect(await attachmentBody(body("ab", "cd"), { "content-length": "4" }, 4)).toEqual(Buffer.from("abcd"));
    await expect(attachmentBody(body("a"), { "content-length": "5" }, 4)).rejects.toThrow("too large");
    await expect(attachmentBody(body("abc", "de"), {}, 4)).rejects.toThrow("too large");
    await expect(attachmentBody(body("a"), { "content-length": "2" }, 4)).rejects.toThrow("incomplete");
    await expect(attachmentBody(body(), {}, 4)).rejects.toThrow("empty");
    await expect(attachmentBody(body("abc"), { "content-encoding": "gzip" }, 4)).rejects.toThrow("Compressed");
  });

  it("sniffs real bytes, normalizes names and accepts only valid supported formats", async () => {
    const data = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).png().toBuffer();
    expect(await payloadFile(file, { data }, ["image/png"])).toMatchObject({ name: "attachment.png", mimetype: "image/png", size: data.length });
    expect(await payloadFile({ ...file, file_name: "../folder\\picture.txt", mime_type: "text/plain" }, { data }, ["image/png"])).toMatchObject({ name: "picture.png", mimetype: "image/png" });
    await expect(payloadFile({ ...file, file_name: "picture.txt" }, { data }, ["text/plain"])).rejects.toThrow("unsupported");
    const content = Buffer.from("A reporting note.\n");
    expect(await payloadFile(file, { data: content, disposition: "attachment; filename*=UTF-8''Interview%20notes.txt" }, ["text/plain"])).toMatchObject({ name: "Interview notes.txt", mimetype: "text/plain" });
    await expect(payloadFile({ ...file, file_name: "fake.txt" }, { data: Buffer.from([0xff, 0x00, 0x01, 0x02]) }, ["text/plain"])).rejects.toThrow();
    await expect(payloadFile(file, { data: content }, ["text/plain"])).rejects.toThrow("unsupported");
  });
});
