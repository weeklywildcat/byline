import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { sendWebhook } from "../src/mcp/webhooks";

const { lookup, request } = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup }));
vi.mock("node:https", () => ({ request }));

function transport(status: number, body = "") {
  const socket = new EventEmitter();
  const res = Object.assign(new EventEmitter(), { statusCode: status, destroy: vi.fn((error?: Error) => { if (error) res.emit("error", error); }) });
  const req = Object.assign(new EventEmitter(), {
    destroyed: false,
    destroy: vi.fn((error: Error) => { req.destroyed = true; req.emit("error", error); }),
    end: vi.fn()
  });
  request.mockImplementation((options, respond) => {
    expect(options.hostname).toBe("receiver.example.test");
    expect(options.servername).toBe("receiver.example.test");
    expect(options.autoSelectFamily).toBe(true);
    options.lookup("receiver.example.test", { all: true }, (error: Error | null, addresses: unknown) => {
      expect(error).toBeNull();
      expect(addresses).toEqual([{ address: "8.8.8.8", family: 4 }, { address: "2606:4700::1111", family: 6 }]);
    });
    req.end.mockImplementation(() => {
      respond(res);
      if (res.listenerCount("data")) {
        res.emit("data", Buffer.from(body));
        res.emit("end");
      }
    });
    queueMicrotask(() => { req.emit("socket", socket); socket.emit("secureConnect"); });
    return req;
  });
  lookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }, { address: "2606:4700::1111", family: 6 }]);
  return { req, res };
}
const url = "https://receiver.example.test/callback";
describe("MCP webhook transport", () => {
  it("pins all vetted addresses and ignores oversized delivery response bodies", async () => {
    const { req, res } = transport(410, "x".repeat(8192));
    await expect(sendWebhook(url, {}, "{}")).resolves.toEqual({ status: 410, body: "" });
    expect(req.end).toHaveBeenCalledExactlyOnceWith("{}");
    expect(res.destroy).toHaveBeenCalledOnce();
    expect(res.listenerCount("data")).toBe(0);
  });
  it("keeps the verification body bounded", async () => {
    transport(200, "x".repeat(8192));
    await expect(sendWebhook(url, {}, "{}", { readBody: true })).rejects.toThrow("Callback response too large");
  });
  it("does not transmit when authorization changes during connection setup", async () => {
    const { req } = transport(200);
    await expect(sendWebhook(url, {}, "{}", { beforeSend: async () => false })).rejects.toThrow("Callback no longer authorized");
    expect(req.end).not.toHaveBeenCalled();
  });
  it("refuses mixed public and private DNS results before opening a socket", async () => {
    request.mockClear();
    lookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }, { address: "127.0.0.1", family: 4 }]);
    await expect(sendWebhook(url, {}, "{}")).rejects.toThrow("Unsafe callback address");
    expect(request).not.toHaveBeenCalled();
  });
});
