import { createServer } from "node:http";
import { loadConfig } from "./config";
import { handleProviderSite } from "./handler";

/**
 * Standalone entry of the provider-site renderer (`npm run build` -> dist/server.cjs). It serves only behind the platform ingress, which signs the visitor's host.
 * Health: `/healthz` (liveness) and `/readyz` (configuration valid) answer only requests WITHOUT the ingress host header, so a provider site can never be shadowed
 * by them and a visitor path never reaches them. No call to any upstream is made by a health check.
 */
const cfg = loadConfig(process.env);
const EDGE_HOST = "x-kiorly-edge-host";
const health = (res: import("node:http").ServerResponse, body: string) => res.writeHead(200, { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" }).end(body);

const server = createServer((req, res) => {
  const path = (req.url ?? "/").split("?")[0];
  if (req.headers[EDGE_HOST] === undefined && (req.method === "GET" || req.method === "HEAD")) {
    if (path === "/healthz") { health(res, "ok"); return; }
    if (path === "/readyz") { health(res, cfg.enabled ? "ready" : "ready (sites disabled)"); return; }
  }
  void handleProviderSite({ method: req.method ?? "GET", url: req.url ?? "/", headers: req.headers }, { enabled: cfg.enabled, apiOrigin: cfg.apiOrigin, timeoutMs: cfg.timeoutMs })
    .then((out) => { res.writeHead(out.status, out.headers).end(out.body); })
    .catch(() => { res.writeHead(503, { "cache-control": "no-store" }).end(); });
});
server.headersTimeout = 10_000;
server.requestTimeout = 15_000;
server.maxHeadersCount = 64;
server.listen(cfg.port, () => { console.log(JSON.stringify({ msg: "provider-site renderer listening", port: cfg.port, enabled: cfg.enabled })); });
for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); });
