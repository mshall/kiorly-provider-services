import { createHash } from 'node:crypto';
import type { Port } from './templates';

export interface StepContext { runId: string; applicationId: string; orgRef: string; vertical: string; operatingMode: string; idempotencyKey: string }
export class StepError extends Error { constructor(readonly code: string, readonly retryable: boolean) { super(code); } }

/**
 * OB-21 product port. `apply` must be idempotent per idempotencyKey (a retry after a timeout answers the same ref) and `compensate` must undo exactly
 * what `apply` created. Real adapters are the products' setup APIs (Clinic onboarding-progress.provision, Lab onboard-org, Dental onboarding, Radiology
 * setup, Passport orgs and workspaces, Kiorly Pay merchant): providers stay MOCK until each product exposes a signed provisioning endpoint.
 */
export interface ProvisioningPort {
  readonly mode: 'mock' | 'real';
  apply(port: Port, step: string, ctx: StepContext): Promise<{ ref: string }>;
  compensate(port: Port, step: string, ref: string, ctx: StepContext): Promise<void>;
}
export const PROVISIONING_PORT = Symbol('PROVISIONING_PORT');

export type Fault = { step: string; mode: 'RETRYABLE' | 'FATAL' | 'COMPENSATION'; times: number };

/**
 * Mock port: deterministic refs, an in-memory register of what exists (so a test can prove no orphan is left) and armed faults for FIXTURE runs only
 * (the service refuses to arm faults when verification is PRODUCTION).
 */
export class MockProvisioningPort implements ProvisioningPort {
  readonly mode = 'mock' as const;
  readonly live = new Map<string, { port: Port; step: string; applicationId: string; vertical: string }>();
  private readonly faults = new Map<string, Fault>(); // key: applicationId|vertical
  private readonly calls = new Map<string, string>(); // idempotencyKey -> ref

  arm(applicationId: string, vertical: string, f: Fault) { this.faults.set(`${applicationId}|${vertical}`, { ...f }); }
  liveFor(applicationId: string) { return [...this.live.values()].filter((x) => x.applicationId === applicationId); }

  async apply(port: Port, step: string, ctx: StepContext) {
    const prior = this.calls.get(ctx.idempotencyKey);
    if (prior) return { ref: prior };
    const f = this.faults.get(`${ctx.applicationId}|${ctx.vertical}`);
    if (f && f.step === step && f.mode !== 'COMPENSATION' && f.times > 0) { f.times--; throw new StepError(f.mode === 'RETRYABLE' ? 'PRODUCT_UNAVAILABLE' : 'PRODUCT_REFUSED', f.mode === 'RETRYABLE'); }
    const ref = `mock_${port.toLowerCase()}_${step.toLowerCase()}_${createHash('sha256').update(`${ctx.applicationId}|${ctx.vertical}|${step}`).digest('hex').slice(0, 10)}`;
    this.calls.set(ctx.idempotencyKey, ref);
    this.live.set(ref, { port, step, applicationId: ctx.applicationId, vertical: ctx.vertical });
    return { ref };
  }

  async compensate(_port: Port, step: string, ref: string, ctx: StepContext) {
    const f = this.faults.get(`${ctx.applicationId}|${ctx.vertical}`);
    if (f && f.mode === 'COMPENSATION' && f.step === step && f.times > 0) { f.times--; throw new StepError('COMPENSATION_FAILED', true); }
    this.live.delete(ref);
    for (const [k, v] of this.calls) if (v === ref) this.calls.delete(k);
  }
}
