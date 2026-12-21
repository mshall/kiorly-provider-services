import { PortError } from '@kiorly/platform/service-ports/service-ports-public';

/** Reasons surfaced to callers and to /health/service. Stable codes: the gateway and clients may match on them. */
export const MARKETPLACE_HANDLE_UNAVAILABLE = 'MARKETPLACE_HANDLE_UNAVAILABLE';

const events: Array<{ handle: string; method: string; at: number }> = [];
export const degradedCalls = () => events.length;

/**
 * Stand-in for a marketplace-owned service handle that the marketplace does not serve over a signed port (yet). `deny` methods reject with 503 and a stable code
 * (fail closed: nothing is decided on a guess), `ignore` methods are no-ops (a registration of a callback or a telemetry record that has nowhere to go), `empty` methods answer `{}` (optional enrichment such as growth attribution: the booking proceeds without it).
 */
export function degradedHandle<T extends object>(name: string, methods: Record<string, 'deny' | 'ignore' | 'empty'>): T {
  const out: Record<string, unknown> = {};
  for (const [method, mode] of Object.entries(methods)) {
    out[method] = (..._args: unknown[]) => {
      if (events.length < 1000) events.push({ handle: name, method, at: Date.now() });
      if (mode === 'ignore') return Promise.resolve(undefined);
      if (mode === 'empty') return Promise.resolve({});
      return Promise.reject(new PortError(503, MARKETPLACE_HANDLE_UNAVAILABLE, `${name}.${method} is owned by the marketplace and not reachable from the provider service`));
    };
  }
  return out as T;
}
