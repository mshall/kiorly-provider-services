import platformSetup, { admin } from '@kiorly/platform/test-kit/global-setup';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { waitForPostgres, assertConsistentTestDatabase, DEFAULT_ADMIN } = require('../../../scripts/pg-ready.cjs') as typeof import('../../../scripts/pg-ready.cjs');

export { admin };

/** The platform setup creates and migrates the throw-away database on the first connection it makes, with no wait and (for the migration) no output. Wait for a real login first, bounded, and refuse a split admin/test address. */
export default async function globalSetup(): Promise<void> {
  if (!process.env.TEST_DATABASE_URL) assertConsistentTestDatabase();
  await waitForPostgres({ url: process.env.TEST_DATABASE_URL || process.env.KX_TEST_ADMIN_URL || DEFAULT_ADMIN });
  await platformSetup();
}
