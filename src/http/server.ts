import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Logger } from "../logger.ts";
import type { RawRequest } from "../channel/types.ts";
import type { TextlitService } from "../app/service.ts";

const MAX_BODY_BYTES = 1_000_000; // 1MB — webhook payloads are small

const readRawBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("payload too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });

const makeRawRequest = (req: IncomingMessage, rawBody: string): RawRequest => ({
  rawBody,
  header(name: string): string | undefined {
    const v = req.headers[name.toLowerCase()];
    return Array.isArray(v) ? v[0] : v;
  },
});

const sendJson = (res: ServerResponse, status: number, body: unknown): void => {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json" });
  res.end(payload);
};

// Builds the HTTP server exposing the two Sendblue webhooks plus a health check.
// Uses node:http directly so the exact raw request body is available for
// signature verification (frameworks that re-serialize the body would break it).
export const createHttpServer = (service: TextlitService, logger: Logger): Server =>
  createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    const log = logger.child({ method, path });
    try {
      // Root + /healthz both return 200 so the platform health check (which pings
      // "/") keeps the deployment alive instead of restart-looping on a 404.
      if (method === "GET" && (path === "/" || path === "/healthz")) {
        return sendJson(res, 200, { status: "ok", service: "textlit" });
      }
      if (method === "POST" && path === "/webhooks/sendblue/receive") {
        const raw = await readRawBody(req);
        const out = await service.handleReceive(makeRawRequest(req, raw));
        log.info("receive webhook", { httpStatus: out.status, action: out.body.action ?? out.body.status });
        return sendJson(res, out.status, out.body);
      }
      if (method === "POST" && path === "/webhooks/sendblue/status") {
        const raw = await readRawBody(req);
        const out = await service.handleStatus(makeRawRequest(req, raw));
        return sendJson(res, out.status, out.body);
      }
      sendJson(res, 404, { error: "not found" });
    } catch (err) {
      log.error("request handler error", { err: String(err) });
      if (!res.headersSent) sendJson(res, 500, { error: "internal error" });
    }
  });
