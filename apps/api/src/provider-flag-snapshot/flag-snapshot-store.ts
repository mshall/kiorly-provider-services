/**
 * Persistence for the provider's last-known-good flag snapshot.
 *
 * The provider's Prisma schema is derived from the marketplace schema (generated, not edited here), so the LKG
 * cache is a small atomic JSON file on the provider's own persistent volume instead of a new table. The store is
 * deliberately a two-method leaf interface: a verified record is written only after HMAC validation, and the
 * consumer re-verifies the persisted signature on every boot (a tampered file is ignored, never trusted).
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export const CACHE_SCHEMA_VERSION = 1 as const;

export type StoredFlagSnapshot = {
  schemaVersion: typeof CACHE_SCHEMA_VERSION;
  product: string;
  etag: string | null;
  /** The signed snapshot payload exactly as received from the control plane. */
  payload: unknown;
  /** ISO time of the last successful contact (200 or 304) - the age anchor for staleness bounds. */
  fetchedAt: string;
  lastAttemptAt: string;
  lastError: string | null;
};

export interface FlagSnapshotStore {
  /** Returns the persisted record, or null when there is none. Throws on an unreadable/corrupt record. */
  load(): Promise<StoredFlagSnapshot | null>;
  /** Replaces the persisted record atomically. */
  save(record: StoredFlagSnapshot): Promise<void>;
}

/** Cache file path: KIORLY_FLAGS_CACHE_FILE or `<cwd>/.cache/provider-flag-snapshot.json`. */
export function flagSnapshotCacheFile(env: Record<string, string | undefined> = process.env): string {
  const configured = env.KIORLY_FLAGS_CACHE_FILE?.trim();
  return configured ? resolve(configured) : resolve(process.cwd(), '.cache', 'provider-flag-snapshot.json');
}

/** In-memory store for tests and embedders; production uses {@link FileFlagSnapshotStore}. */
export class MemoryFlagSnapshotStore implements FlagSnapshotStore {
  private record: StoredFlagSnapshot | null = null;

  async load(): Promise<StoredFlagSnapshot | null> {
    return this.record ? (JSON.parse(JSON.stringify(this.record)) as StoredFlagSnapshot) : null;
  }

  async save(record: StoredFlagSnapshot): Promise<void> {
    this.record = JSON.parse(JSON.stringify(record)) as StoredFlagSnapshot;
  }
}

/**
 * Atomic file store: writes a mode-0600 temp file in the same directory and renames it over the target, so a crash
 * during a refresh leaves the previous last-known-good copy intact. The record never carries secrets or PHI: it is
 * the signed flag snapshot (keys, classes, OFF scopes, gate bits) plus timestamps and a sanitized error string.
 */
export class FileFlagSnapshotStore implements FlagSnapshotStore {
  constructor(readonly filePath: string) {}

  async load(): Promise<StoredFlagSnapshot | null> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw new Error('flag snapshot cache is unreadable');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('flag snapshot cache is not valid JSON');
    }
    if (!isStoredFlagSnapshot(parsed)) throw new Error('flag snapshot cache has an unexpected shape');
    return parsed;
  }

  async save(record: StoredFlagSnapshot): Promise<void> {
    const dir = dirname(this.filePath);
    await mkdir(dir, { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(tmp, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
      await rename(tmp, this.filePath);
    } catch {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw new Error('flag snapshot cache could not be written');
    }
  }
}

function isStoredFlagSnapshot(value: unknown): value is StoredFlagSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  if (r.schemaVersion !== CACHE_SCHEMA_VERSION) return false;
  if (typeof r.product !== 'string' || !r.product) return false;
  if (r.etag !== null && typeof r.etag !== 'string') return false;
  if (r.payload === null || typeof r.payload !== 'object') return false;
  if (typeof r.fetchedAt !== 'string' || Number.isNaN(Date.parse(r.fetchedAt))) return false;
  if (typeof r.lastAttemptAt !== 'string' || Number.isNaN(Date.parse(r.lastAttemptAt))) return false;
  if (r.lastError !== null && typeof r.lastError !== 'string') return false;
  return true;
}
