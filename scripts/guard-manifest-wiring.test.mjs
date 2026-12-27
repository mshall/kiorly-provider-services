// AH-D4 slices 2-3: wiring contract of the CI step and the weekly refresh workflow (static, offline).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const rd = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const ci = rd(".github/workflows/ci.yml");
const refresh = rd(".github/workflows/guard-manifest-refresh.yml");
const noCopies = ci.slice(ci.indexOf("\n  no-copies:"), ci.indexOf("\n  typecheck:"));

test("no-copies runs the guard from the committed manifest (no CI-time marketplace fetch)", () => {
  const calls = noCopies.split("\n").filter((l) => /^\s*run: .*duplicate-guard\.mjs(?!\.test)/.test(l));
  assert.equal(calls.length, 1, "exactly one guard invocation");
  assert.match(calls[0], /--manifest scripts\/ratchet\/marketplace-manifest\.json/);
  assert.ok(!/DUP_GUARD_REPO|DUP_GUARD_MAIN_REF|kiorly-marketplace/.test(noCopies), "no marketplace remote in the no-copies job");
  assert.ok(!/--update-baseline|--init-baseline/.test(noCopies), "CI never rewrites the baseline");
  assert.ok(noCopies.includes("RATCHET_BASE_REF"), "PR base comparison (ceiling cannot rise) is kept");
  assert.ok(noCopies.includes("node scripts/duplicate-manifest.test.mjs"), "parity test stays in CI");
});

test("refresh workflow: weekly schedule, verify with exit code, manifest-only scope, no baseline/backlog writes", () => {
  assert.match(refresh, /schedule:\s*\n\s*- cron: '[^']+ \* \* 1'/, "weekly cron");
  assert.ok(refresh.includes("duplicate-manifest.mjs --verify --exit-code"));
  assert.ok(refresh.includes('"$changed" != "scripts/ratchet/marketplace-manifest.json"'), "scope check: manifest only");
  assert.ok(!/--update-baseline|--init-baseline/.test(refresh), "never touches the baseline");
  assert.ok(!/pull_request:|push:/.test(refresh), "only schedule and manual dispatch");
  assert.ok(!/\bsecrets\./.test(refresh), "default token only, no secret");
  assert.ok(!/--force|push -f|--force-with-lease/.test(refresh), "no force push");
  assert.ok(refresh.includes("gh workflow run ci.yml"), "the PR head gets the full ci (GITHUB_TOKEN PRs do not trigger pull_request)");
});

test("refresh workflow permissions are job-scoped, top level is read-only", () => {
  assert.match(refresh, /^permissions:\n  contents: read\n/m);
  assert.ok(!/id-token|deployments|packages:/.test(refresh));
});
