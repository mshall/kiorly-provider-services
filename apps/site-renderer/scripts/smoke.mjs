#!/usr/bin/env node
// Boot smoke of the BUILT renderer (dist/server.cjs): health, a published-snapshot render from a fixture served by a stand-in
// provider-services, the fail-closed paths, and "Marketplace unreachable": this process is given no Marketplace origin at all, and it keeps serving health and
// answers a clean 503 when its only upstream is gone. No network beyond loopback, no secrets, no database.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixture = fs.readFileSync(path.join(APP, "test/fixtures/render-answer.json"), "utf8");
const edge = { "x-kiorly-edge-host": "dr-sample.sites.example", "x-kiorly-edge-id": "smoke", "x-kiorly-edge-ts": "1", "x-kiorly-edge-sig": "smoke-not-a-real-signature" };

const seen = [];
const upstream = createServer((req, res) => {
  seen.push({ url: req.url, method: req.method, headers: req.headers, edgeHost: req.headers["x-kiorly-edge-host"], host: req.headers.host });
  res.writeHead(200, { "content-type": "application/json", "cache-control": "public, max-age=60", "x-kiorly-cache-key": "k1" }).end(fixture);
});
const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(s.address().port)));
const upPort = await listen(upstream);

const free = await (async () => { const s = createServer(); const p = await listen(s); await new Promise((r) => s.close(r)); return p; })();
function boot(env) {
  const p = spawn(process.execPath, [path.join(APP, "dist/server.cjs")], { env: { PATH: process.env.PATH, ...env }, stdio: ["ignore", "pipe", "inherit"] });
  return new Promise((resolve, reject) => {
    p.once("exit", (c) => reject(new Error(`renderer exited early (${c})`)));
    p.stdout.on("data", (d) => { if (String(d).includes("listening")) resolve(p); });
  });
}
const get = (port, p, headers = {}) => fetch(`http://127.0.0.1:${port}${p}`, { headers, redirect: "manual" });

let failed = 0;
const step = async (name, fn) => { try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}: ${e.message}`); } };

const on = await boot({ PORT: String(free), PROVIDER_SITES_ENABLED: "true", PROVIDER_API_ORIGIN: `http://127.0.0.1:${upPort}`, UPSTREAM_TIMEOUT_MS: "1500" });
await step("GET /healthz is 200", async () => { const r = await get(free, "/healthz"); assert.equal(r.status, 200); assert.equal(await r.text(), "ok"); });
await step("GET /readyz is 200", async () => assert.equal((await get(free, "/readyz")).status, 200));
await step("snapshot render with the stand-in provider API", async () => {
  const r = await get(free, "/en", edge);
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /<title>Sample Clinic<\/title>/);
  assert.match(html, /Welcome/);
  assert.match(r.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  assert.equal(r.headers.get("cache-control"), "public, max-age=60");
  assert.equal(r.headers.get("x-kiorly-cache-key"), "k1");
});
await step("only the signed edge headers and the raw path reach the upstream", async () => {
  const last = seen.at(-1);
  assert.equal(last.edgeHost, edge["x-kiorly-edge-host"]);
  assert.match(last.url, /^\/api\/v1\/public\/provider-sites\/page\?path=%2Fen$/);
});
await step("a site request without ingress headers is refused (421), never served", async () => assert.equal((await get(free, "/en")).status, 421));
await step("a health path on a provider host is the provider's path, not the health check", async () => {
  const n = seen.length;
  const r = await get(free, "/healthz", edge);
  assert.equal(seen.length, n + 1);
  assert.notEqual(await r.text(), "ok");
});
await step("POST is refused (405)", async () => assert.equal((await fetch(`http://127.0.0.1:${free}/en`, { method: "POST", headers: edge })).status, 405));
await step("the built page allows exactly its inline journey script by hash", async () => {
  const r = await get(free, "/en", edge);
  const script = /<script>([\s\S]*)<\/script><\/body>/.exec(await r.text())?.[1];
  assert.ok(script, "no inline script");
  new Function("window", script); // parses as it is served
  assert.match(r.headers.get("content-security-policy") ?? "", new RegExp(`script-src 'sha256-${createHash("sha256").update(script).digest("base64").replace(/[+]/g, "\\+")}'`));
});
await step("a journey POST is passed on with its own headers and one client address", async () => {
  const r = await fetch(`http://127.0.0.1:${free}/api/v1/public/provider-sites/journey/session`, {
    method: "POST", body: "{}", headers: { ...edge, "content-type": "application/json", "idempotency-key": "smoke-key-1", cookie: "a=b", "x-forwarded-for": "6.6.6.6, 203.0.113.7" },
  });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const last = seen.at(-1);
  assert.equal(last.method, "POST");
  assert.equal(last.headers["x-forwarded-for"], "203.0.113.7");
  assert.equal(last.headers["idempotency-key"], "smoke-key-1");
  assert.equal(last.headers.cookie, undefined);
});
await step("an oversized journey body is answered 413, nothing sent upstream", async () => {
  const n = seen.length;
  const r = await fetch(`http://127.0.0.1:${free}/api/v1/public/provider-sites/journey/session`, { method: "POST", body: "x".repeat(200_000), headers: { ...edge, "content-type": "application/json" } });
  assert.equal(r.status, 413);
  assert.equal(seen.length, n);
});
await new Promise((r) => upstream.close(r));
await step("provider API unreachable: clean 503, no content, health still 200 (no Marketplace dependency)", async () => {
  const r = await get(free, "/en", edge);
  assert.equal(r.status, 503);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.doesNotMatch(await r.text(), /Sample Clinic/);
  assert.equal((await get(free, "/healthz")).status, 200);
});
on.kill("SIGTERM");

const off = await boot({ PORT: String(free) });
await step("switch off (default): empty 404, ready, no upstream configured", async () => {
  assert.equal((await get(free, "/readyz")).status, 200);
  const r = await get(free, "/en", edge);
  assert.equal(r.status, 404);
  assert.equal(r.headers.get("cache-control"), "no-store");
});
off.kill("SIGTERM");

await step("enabled without PROVIDER_API_ORIGIN refuses to start", async () => {
  const code = await new Promise((r) => { const p = spawn(process.execPath, [path.join(APP, "dist/server.cjs")], { env: { PATH: process.env.PATH, PROVIDER_SITES_ENABLED: "true" }, stdio: "ignore" }); p.once("exit", r); });
  assert.notEqual(code, 0);
});
if (failed) { console.error(`${failed} smoke step(s) failed`); process.exit(1); }
console.log("smoke passed");
