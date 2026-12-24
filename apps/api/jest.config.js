// Memory: the integration project needs --experimental-vm-modules (Nest 12 is ESM), and Node retains every test file's vm context
// (module graph of AppModule + generated Prisma client, ~35-90 MB per file) for the life of the process even after app.close().
// ~110 files in one --runInBand process therefore exceed the default ~4.5 GB heap and reach ~4.8 GB with multi-second event-loop stalls; `npm run test:integration`
// (scripts/test-integration.mjs) runs the files as INTEGRATION_SHARDS (default 4) sequential processes of ~27 files, each far below that, with --max-old-space-size=8192 as headroom.
// A single process (INTEGRATION_SHARDS=1) with a lower limit ends in a V8 out-of-memory crash, not a test failure.
const base = {
  preset: "ts-jest",
  testEnvironment: "node",
  transform: { "^.+\\.ts$": ["ts-jest", { diagnostics: false }] },
  moduleFileExtensions: ["ts", "js", "json"],
  rootDir: ".",
};
module.exports = {
  // Same order on every machine (see test/path-sequencer.cjs); `--shard=i/N` slices this order.
  testSequencer: require("path").join(__dirname, "test", "path-sequencer.cjs"),
  // Root timeout applies to hooks under --selectProjects; project-only overrides were still
  // aborting beforeEach reset() at 30s late in the full suite (growth-landing-edit).
  testTimeout: 120000,
  maxWorkers: 1,
  projects: [
    { ...base, displayName: "unit", testMatch: ["<rootDir>/src/**/*.unit.spec.ts"], testTimeout: 30000 },
    {
      ...base,
      displayName: "integration",
      testTimeout: 120000,
      testMatch: ["<rootDir>/test/**/*.int.spec.ts"],
      setupFiles: ["<rootDir>/test/env-setup.ts"],
      globalSetup: "<rootDir>/test/global-setup.ts",
      globalTeardown: "<rootDir>/test/global-teardown.ts",
    },
    // private-stack E2E (test/e2e): needs a running Passport dev IdP (E2E_PASSPORT_URL) and listens on E2E_KIORLY_PORT; run with `npm run test:e2e:private`
    {
      ...base,
      displayName: "e2e",
      testMatch: ["<rootDir>/test/e2e/**/*.e2e.spec.ts"],
      setupFiles: ["<rootDir>/test/env-setup.ts"],
      globalSetup: "<rootDir>/test/global-setup.ts",
      globalTeardown: "<rootDir>/test/global-teardown.ts",
    },
  ],
};
