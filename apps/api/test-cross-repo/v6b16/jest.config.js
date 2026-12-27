// Cross-repository qualification: NOT part of `npm test` or CI (it needs the Clinic and Lab checkouts built next to this one). Run it with ./run.sh.
module.exports = {
  preset: 'ts-jest', testEnvironment: 'node', transform: { '^.+\\.ts$': ['ts-jest', { diagnostics: false }] }, moduleFileExtensions: ['ts', 'js', 'json'],
  rootDir: '../..', testMatch: ['<rootDir>/test-cross-repo/v6b16/*.xspec.ts'], testTimeout: 180000, maxWorkers: 1,
  setupFiles: ['<rootDir>/test/env-setup.ts'], globalSetup: '<rootDir>/test/global-setup.ts', globalTeardown: '<rootDir>/test/global-teardown.ts',
};
