export function waitForPostgres(o?: { url?: string; timeoutMs?: number; intervalMs?: number; attemptTimeoutMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void>; log?: (m: string) => void; probe?: () => Promise<void> }): Promise<{ attempts: number; elapsedMs: number }>;
export function assertConsistentTestDatabase(env?: NodeJS.ProcessEnv): { mode: string; testHostPort: string };
export function maskUrl(raw: string): string;
export function isTransient(e: unknown): boolean;
export const DEFAULT_ADMIN: string;
export function enableServerDiagnostics(url: string, log?: (m: string) => void): Promise<void>;
