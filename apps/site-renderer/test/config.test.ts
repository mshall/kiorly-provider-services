import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";

describe("renderer configuration", () => {
  it("defaults to disabled with no origin required", () => {
    expect(loadConfig({})).toEqual({ enabled: false, apiOrigin: "", port: 4310, timeoutMs: 5000, checkUpstream: false });
  });
  it("only the exact string true enables", () => {
    for (const v of ["1", "TRUE", "yes", "on", ""]) expect(loadConfig({ PROVIDER_SITES_ENABLED: v }).enabled).toBe(false);
    expect(loadConfig({ PROVIDER_SITES_ENABLED: "true", PROVIDER_API_ORIGIN: "http://provider:4020" })).toMatchObject({ enabled: true, apiOrigin: "http://provider:4020" });
  });
  it("refuses to start enabled without an origin", () => {
    expect(() => loadConfig({ PROVIDER_SITES_ENABLED: "true" })).toThrow(/PROVIDER_API_ORIGIN/);
  });
  it("accepts only a bare origin", () => {
    for (const bad of ["provider:4020", "ftp://x", "http://u:p@x", "http://x/api", "http://x/?a=1", "http://x/#f", "not a url"]) {
      expect(() => loadConfig({ PROVIDER_API_ORIGIN: bad }), bad).toThrow();
    }
    expect(loadConfig({ PROVIDER_API_ORIGIN: "https://provider.internal/" }).apiOrigin).toBe("https://provider.internal");
  });
  it("validates port and timeout", () => {
    expect(() => loadConfig({ PORT: "0" })).toThrow();
    expect(() => loadConfig({ PORT: "abc" })).toThrow();
    expect(() => loadConfig({ UPSTREAM_TIMEOUT_MS: "5" })).toThrow();
    expect(loadConfig({ PORT: "8080", UPSTREAM_TIMEOUT_MS: "2000" })).toMatchObject({ port: 8080, timeoutMs: 2000 });
  });
});
