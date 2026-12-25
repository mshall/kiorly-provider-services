import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { vaultSharingBlocked } from './nurse-lab-consent';

const FIX = join(process.cwd(), '..', '..', 'vendor', 'kiorly-contracts', 'fixtures', 'consent-revoked-scope-v1');
const fixture = (name: string) => JSON.parse(readFileSync(join(FIX, name), 'utf8'));

describe('D09 wave 5 — consent.revoked-scope.v1 consumer (fail closed)', () => {
  it('not-revoked fixture: sharing is allowed', async () => {
    await expect(vaultSharingBlocked(async () => fixture('not-revoked.json'), ['s1'])).resolves.toBe(false);
  });
  it('revoked fixture: sharing is blocked', async () => {
    await expect(vaultSharingBlocked(async () => fixture('revoked.json'), ['s1'])).resolves.toBe(true);
  });
  it('owner-unavailable fixture (503 shape): blocked', async () => {
    await expect(vaultSharingBlocked(async () => fixture('owner-unavailable.json'), ['s1'])).resolves.toBe(true);
  });
  it('owner throws: blocked', async () => {
    await expect(vaultSharingBlocked(async () => { throw new Error('down'); }, ['s1'])).resolves.toBe(true);
  });
  it('malformed answer: blocked', async () => {
    await expect(vaultSharingBlocked(async () => ({ revoked: 'no' }), ['s1'])).resolves.toBe(true);
  });
  it('more than 10 subs: blocked without calling the owner (never truncated)', async () => {
    const read = jest.fn(async () => fixture('not-revoked.json'));
    await expect(vaultSharingBlocked(read, Array.from({ length: 11 }, (_, i) => `s${i}`))).resolves.toBe(true);
    expect(read).not.toHaveBeenCalled();
  });
  it('no subs: not blocked and the owner is not called', async () => {
    const read = jest.fn(async () => fixture('revoked.json'));
    await expect(vaultSharingBlocked(read, [])).resolves.toBe(false);
    expect(read).not.toHaveBeenCalled();
  });
  it('passes the contract input shape', async () => {
    const read = jest.fn(async () => fixture('not-revoked.json'));
    await vaultSharingBlocked(read, ['s1', 's2']);
    expect(read).toHaveBeenCalledWith({ subs: ['s1', 's2'], scope: 'LAB_RESULTS' });
  });
});
