/**
 * W569 (P5 V4 case 2): when the Provider database cannot be reached, answer a typed retryable 503, never 500 INTERNAL_ERROR.
 * Leaf file (no Nest, no Prisma import): duck-typed on the error name, code, errorCode, driver-adapter kind, cause chain and well-known connection messages.
 * Never echoes the database text (host, port, user, SQL) to a caller; the body is static.
 */
export const SERVICE_UNAVAILABLE_CODE = 'SERVICE_UNAVAILABLE';
export const DB_RETRY_AFTER_SEC = 5;

/** Prisma: P1001 cannot reach, P1002 reached but timed out, P1008 operation timed out, P1017 server closed the connection, P2024 connection pool timeout. */
const PRISMA_UNAVAILABLE_CODES = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024']);
/** node-postgres / Node socket codes: refused, reset, timed out, host not found (a down or restarting database). */
const SOCKET_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'EHOSTUNREACH', 'ECONNABORTED']);
/** PostgreSQL SQLSTATE: 57P01 admin shutdown, 57P02 crash shutdown, 57P03 cannot connect now, 53300 too many connections, 08xxx connection exceptions. */
const PG_STATES = new Set(['57P01', '57P02', '57P03', '53300']);
/** Driver adapter error kinds that mean "database not reachable or not accepting connections". */
const ADAPTER_KINDS = new Set(['ConnectionClosed', 'SocketTimeout', 'TooManyConnections', 'DatabaseNotReachable', 'ConnectionError', 'PoolTimeout']);
/** W600: PostgreSQL 55000 (object_not_in_prerequisite_state) has many unrelated meanings; it counts ONLY through the exact server text "... is not currently accepting connections" (ALLOW_CONNECTIONS off), never by its SQLSTATE alone. */
const MESSAGE = /can'?t reach database server|connection terminated|connection (?:refused|reset|closed|timeout)|timeout exceeded when trying to connect|terminating connection due to administrator command|database system is (?:shutting down|starting up|in recovery mode)|server closed the connection unexpectedly|timed out fetching a new connection from the connection pool|remaining connection slots are reserved|is not currently accepting connections/i;

export function isDatabaseUnavailableError(ex: unknown, depth = 0): boolean {
  if (!ex || typeof ex !== 'object' || depth > 5) return false;
  const e = ex as { name?: unknown; code?: unknown; errorCode?: unknown; kind?: unknown; message?: unknown; cause?: unknown; originalCode?: unknown; originalMessage?: unknown; meta?: unknown };
  if (e.name === 'PrismaClientInitializationError') return true; // thrown when the first connection cannot be made
  for (const c of [e.code, e.errorCode, e.originalCode]) {
    if (typeof c !== 'string') continue;
    if (PRISMA_UNAVAILABLE_CODES.has(c) || SOCKET_CODES.has(c) || PG_STATES.has(c) || /^08[0-9A-Z]{3}$/.test(c)) return true;
  }
  if (typeof e.kind === 'string' && ADAPTER_KINDS.has(e.kind)) return true;
  if (e.kind && typeof e.kind === 'object' && ADAPTER_KINDS.has((e.kind as { kind?: string }).kind ?? '')) return true;
  for (const m of [e.message, e.originalMessage]) if (typeof m === 'string' && e.name !== 'HttpException' && MESSAGE.test(m)) return true;
  // W600: Prisma 7 + adapter-pg wraps a driver error as PrismaClientKnownRequestError (e.g. P2010) with no `cause`; the driver error sits in meta.driverAdapterError (and its cause chain).
  const adapterError = e.meta && typeof e.meta === 'object' ? (e.meta as { driverAdapterError?: unknown }).driverAdapterError : undefined;
  if (adapterError && isDatabaseUnavailableError(adapterError, depth + 1)) return true;
  return isDatabaseUnavailableError(e.cause, depth + 1);
}

/** The typed answer: 503, stable code, a static message (no host, port or SQL), and the seconds to wait before a retry. */
export const SERVICE_UNAVAILABLE_BODY = { code: SERVICE_UNAVAILABLE_CODE, message: 'The service is temporarily unavailable, please retry shortly', retryAfterSec: DB_RETRY_AFTER_SEC } as const;
