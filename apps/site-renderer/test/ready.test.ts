import { describe, expect, it, vi } from "vitest";
import { readyAnswer, UPSTREAM_READY_PATH } from "../src/ready";
import { loadConfig } from "../src/config";

const base = { enabled: true, apiOrigin: "http://provider:4020", timeoutMs: 500, checkUpstream: true };
const reply = (status: number) => vi.fn(async (..._a: Parameters<typeof fetch>) => new Response(null, { status }));

describe("/readyz upstream probe (AH-C2.b G2, opt in)", () => {
  it("default config: no probe, unchanged answers", async () => {
    const f = reply(503);
    expect(await readyAnswer({ ...base, checkUpstream: false, fetch: f })).toEqual({ status: 200, body: "ready" });
    expect(f).not.toHaveBeenCalled();
    expect(loadConfig({}).checkUpstream).toBe(false);
    for (const v of ["1", "TRUE", "yes", ""]) expect(loadConfig({ READYZ_CHECK_UPSTREAM: v }).checkUpstream).toBe(false);
    expect(loadConfig({ READYZ_CHECK_UPSTREAM: "true" }).checkUpstream).toBe(true);
  });
  it("sites disabled: never probes, even with the probe on", async () => {
    const f = reply(503);
    expect(await readyAnswer({ ...base, enabled: false, fetch: f })).toEqual({ status: 200, body: "ready (sites disabled)" });
    expect(f).not.toHaveBeenCalled();
  });
  it("upstream ready: 200, only the provider readiness path on the one configured origin", async () => {
    const f = reply(200);
    expect((await readyAnswer({ ...base, fetch: f })).status).toBe(200);
    expect(String(f.mock.calls[0]![0])).toBe(`http://provider:4020${UPSTREAM_READY_PATH}`);
  });
  it("negative: upstream 503, 500, redirect status, network error and timeout all answer 503 not ready", async () => {
    for (const s of [503, 500, 302, 404]) expect(await readyAnswer({ ...base, fetch: reply(s) })).toEqual({ status: 503, body: "not ready (upstream)" });
    const boom = vi.fn(async (..._a: Parameters<typeof fetch>): Promise<Response> => { throw new Error("ECONNREFUSED"); });
    expect((await readyAnswer({ ...base, fetch: boom })).status).toBe(503);
    const hang = (_u: unknown, init?: RequestInit) => new Promise<Response>((_, rej) => { init?.signal?.addEventListener("abort", () => rej(new Error("aborted"))); });
    expect((await readyAnswer({ ...base, timeoutMs: 100, fetch: hang as unknown as typeof fetch })).status).toBe(503);
  });
  it("the answer body never carries upstream detail", async () => {
    const f = vi.fn(async (..._a: Parameters<typeof fetch>) => new Response("internal db password secret", { status: 500 }));
    expect((await readyAnswer({ ...base, fetch: f })).body).toBe("not ready (upstream)");
  });
});
