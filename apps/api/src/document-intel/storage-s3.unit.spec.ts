import { platform } from '@kiorly/platform';
import { decryptBytes, encryptBytes } from '@kiorly/platform/common/crypto';
import { fakeBlobS3 } from '@kiorly/platform/platform/adapters/object-storage/s3-blob-store.testutil';
import { createS3StorageAdapterFromEnv } from '@kiorly/platform/platform/adapters/object-storage/s3-blob-store';

/**
 * Applicant documents live behind the STORAGE token (applicant portal writes, document intelligence reads). `platform.storageAdapter()` (platform 0.10.0) keeps the
 * local encrypted vault by default and offers the S3-compatible store only when STORAGE_MODE=s3. No real bucket, key or credential is used here: the store is the
 * package's in-memory S3 stand-in and the credentials below are inert test strings.
 */
const S3_ENV = {
  STORAGE_MODE: 's3', OBJECT_STORE_BUCKET: 'kiorly-blobs-test', OBJECT_STORE_REGION: 'eu-central-1', OBJECT_STORE_SSE: 'kms', OBJECT_STORE_SSE_KMS_KEY_ID: 'alias/test-only',
  OBJECT_STORE_KEY_PREFIX: 'applicant-portal', OBJECT_STORE_ACCESS_KEY_ID: 'AKIATESTONLY', OBJECT_STORE_SECRET_ACCESS_KEY: 'test-only-not-a-secret',
} as unknown as NodeJS.ProcessEnv;

describe('STORAGE provider (platform 0.10.0)', () => {
  it('defaults to the local encrypted vault: nothing changes until STORAGE_MODE=s3 is set', () => {
    expect(platform.storageAdapter({ STORAGE_MODE: 'fs' } as never).mode).toBe('local');
    expect(platform.storageAdapter({} as never).mode).toBe('local');
  });

  it('fails closed (no local fallback) when s3 is selected and the configuration is incomplete', async () => {
    const a = platform.storageAdapter({ STORAGE_MODE: 's3' } as never);
    expect(a.mode).toBe('s3');
    await expect(a.put('applicant/pad_1/pdoc_1', Buffer.from('x'))).rejects.toThrow(/NEEDS_HUMAN/);
    await expect(a.get('applicant/pad_1/pdoc_1')).rejects.toThrow(/NEEDS_HUMAN/);
  });

  it('stores applicant documents encrypted under the applicant-portal prefix and reads them back; a missing object is an error, delete is idempotent', async () => {
    const s3 = fakeBlobS3({ bucket: 'kiorly-blobs-test' });
    const adapter = createS3StorageAdapterFromEnv(S3_ENV, { tenant: 'first-segment', encrypt: encryptBytes, decrypt: decryptBytes, fetchFn: s3.fetchFn });
    const plain = Buffer.from('synthetic applicant page bytes (not a real document)');
    const key = 'applicant/pad_1/pdoc_1';
    await adapter.put(key, plain);
    const stored = [...s3.objects.entries()];
    expect(stored).toHaveLength(1);
    expect(stored[0]![0]).toBe('applicant-portal/tenants/applicant/pad_1/pdoc_1');
    expect(stored[0]![1].data.equals(plain)).toBe(false); // application-level encryption before the provider sees the bytes
    expect(stored[0]![1].data.includes(plain)).toBe(false);
    expect((await adapter.get(key)).equals(plain)).toBe(true);
    await adapter.delete(key); await adapter.delete(key);
    await expect(adapter.get(key)).rejects.toThrow();
    expect(s3.objects.size).toBe(0);
  });

  it('refuses a key without a tenant segment', async () => {
    const adapter = createS3StorageAdapterFromEnv(S3_ENV, { tenant: 'first-segment', encrypt: encryptBytes, decrypt: decryptBytes, fetchFn: fakeBlobS3().fetchFn });
    await expect(adapter.put('no-tenant-key', Buffer.from('x'))).rejects.toThrow();
  });
});
