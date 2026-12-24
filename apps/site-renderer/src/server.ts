import { createServer, type IncomingMessage } from "node:http";
import { loadConfig } from "./config";
import { handleProviderSite } from "./handler";
import { readyAnswer } from "./ready";
import { isJourneyPath, JOURNEY_BODY_LIMIT } from "./journey/proxy";

/**
 * Standalone entry of the provider-site renderer (`npm run build` -> dist/server.cjs). It serves only behind the platform ingress, which signs the visitor's host.
 * Health: `/healthz` (liveness) and `/readyz` (configuration valid) answer only requests WITHOUT the ingress host header, so a provider site can never be shadowed
 * by them and a visitor path never reaches them. `/healthz` never calls an upstream; `/readyz` calls the provider API readiness only when READYZ_CHECK_UPSTREAM=true (default off, see ready.ts).
 */
const cfg = loadConfig(process.env);
const EDGE_HOST = "x-kiorly-edge-host";
const health = (res: import("node:http").ServerResponse, body: string) => res.writeHead(200, { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" }).end(body);

/** The body of a journey call. Past the limit nothing more is kept (the handler then answers 413); `requestTimeout` bounds how long it is drained. */
async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    if (size > JOURNEY_BODY_LIMIT) continue;
    size += (chunk as Buffer).length;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const server = createServer((req, res) => {
  const path = (req.url ?? "/").split("?")[0];
  if (req.headers[EDGE_HOST] === undefined && (req.method === "GET" || req.method === "HEAD")) {
    if (path === "/healthz") { health(res, "ok"); return; }
    if (path === "/readyz") {
      void readyAnswer(cfg).then((a) => { res.writeHead(a.status, { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" }).end(req.method === "HEAD" ? undefined : a.body); });
      return;
    }
  }
  const url = req.url ?? "/";
  void (req.method === "POST" && isJourneyPath(url) ? readBody(req) : Promise.resolve(undefined))
    .then((body) => handleProviderSite({ method: req.method ?? "GET", url, headers: req.headers, body, remoteAddress: req.socket.remoteAddress }, { enabled: cfg.enabled, apiOrigin: cfg.apiOrigin, timeoutMs: cfg.timeoutMs }))
    .then((out) => { res.writeHead(out.status, out.headers).end(out.body); })
    .catch(() => { res.writeHead(503, { "cache-control": "no-store" }).end(); });
});
server.headersTimeout = 10_000;
server.requestTimeout = 15_000;
server.maxHeadersCount = 64;
server.listen(cfg.port, () => { console.log(JSON.stringify({ msg: "provider-site renderer listening", port: cfg.port, enabled: cfg.enabled })); });
for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); });
