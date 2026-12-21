import { Injectable, Inject } from '@nestjs/common';
import { MARKETPLACE_OWNED_READS, type MarketplaceOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { cfg } from '@kiorly/platform/common/config';
import { decryptField } from '@kiorly/platform/common/crypto';
import { signKiorlyRequest } from '@kiorly/platform/common/hmac';
import { outboundFetch } from '@kiorly/platform/common/outbound-http';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { Answers, FormTemplateView, PlanView, Programme, ProviderTarget, Slot, VerticalProduct } from './vertical-core';
import { FamilyViewFacts, FormDue, HoldFacts, ProviderFacts, ServiceFacts, VerticalPort, VerticalPortError } from './verticals.port';

/** Contract path prefix of the verticals API (contracts 1.56.0 openapi/kiorly-verticals.v1, servers `/vertical/v1`). */
import { VERTICAL_API_PATH } from '@kiorly/platform/common/vertical-api-path';
export { VERTICAL_API_PATH };
type Conn = { base: string; clientKey: string; clientSecret: string };

/**
 * Real adapter (VERTICALS_MODE=real): HMAC-signed calls (X-Kiorly-Client-Key, timestamp, nonce, signature; the marketplace scheme) to `/vertical/v1` on the product
 * that owns the organisation. Dental and Radiology: the partner registration of that kind (its base URL and client key, secrets decrypted only here). Nurse and Physio:
 * Kiorly Clinic (KIORLY_BASE_URL host, KIORLY_CLIENT_KEY). Routes marked PROPOSED in the port are the 1.57.0 additions requested of the coordinator; until a product
 * serves them they answer 404 and the patient app shows the provider as unavailable. Tested against a stub server only; not verified against a live product.
 */
@Injectable()
export class HttpVerticalAdapter implements VerticalPort {
  constructor(private readonly prisma: PrismaService, @Inject(MARKETPLACE_OWNED_READS) private readonly marketOwned: MarketplaceOwnedReads) {}

  private clinic(): Conn {
    const c = cfg();
    const origin = (() => { try { return new URL(c.kiorlyBaseUrl).origin; } catch { return ''; } })();
    return { base: `${origin}${VERTICAL_API_PATH}`, clientKey: c.kiorlyClientKey, clientSecret: c.kiorlyClientSecret };
  }
  private async registration(kind: 'DENTAL' | 'RADIOLOGY', id: string): Promise<Conn> {
    const r = await this.marketOwned.partnerRegistration.findUnique({ where: { id } });
    if (!r || r.kind !== kind || !r.active || !r.baseUrl) throw new VerticalPortError('PROVIDER_NOT_REGISTERED', 'the provider is not registered', false, 404);
    return { base: `${r.baseUrl.replace(/\/+$/, '')}${VERTICAL_API_PATH}`, clientKey: r.clientKey, clientSecret: decryptField(r.clientSecretEnc) };
  }
  private async conn(t: ProviderTarget): Promise<Conn> {
    if (t.product === 'NURSE' || t.product === 'PHYSIO') return this.clinic();
    if (!t.registrationId) throw new VerticalPortError('PROVIDER_NOT_REGISTERED', 'the provider is not registered', false, 404);
    return this.registration(t.product, t.registrationId);
  }
  private async call<T>(c: Conn, method: 'GET' | 'POST' | 'DELETE', path: string, opts: { query?: Record<string, string>; body?: unknown; orgRef?: string; key?: string } = {}): Promise<T> {
    if (!c.base.startsWith('http') || !c.clientKey || !c.clientSecret) throw new VerticalPortError('NOT_CONFIGURED', 'the provider connection is not configured', true);
    const url = `${c.base}${path}${opts.query ? '?' + new URLSearchParams(opts.query).toString() : ''}`;
    const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const signed = signKiorlyRequest({ clientKey: c.clientKey, clientSecret: c.clientSecret, method, path: new URL(url).pathname, body });
    const headers: Record<string, string> = { ...signed.headers, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(opts.orgRef ? { 'x-kiorly-org-ref': opts.orgRef } : {}), ...(opts.key ? { 'idempotency-key': opts.key } : {}) };
    let res: Response;
    try { res = await outboundFetch(url, { method, headers, body, signal: AbortSignal.timeout(8000) }); }
    catch { throw new VerticalPortError('UNREACHABLE', 'provider unreachable', true); }
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (res.status >= 500 || res.status === 429) throw new VerticalPortError('UNREACHABLE', `provider answered ${res.status}`, true, res.status);
    if (res.status >= 400) {
      const code = typeof json?.code === 'string' && /^[A-Z][A-Z0-9_]{2,60}$/.test(json.code) ? json.code : `HTTP_${res.status}`;
      const details: Record<string, unknown> = {};
      if (typeof json?.key === 'string') details.key = json.key;
      if (typeof json?.scope === 'string') details.scope = json.scope;
      throw new VerticalPortError(code, typeof json?.message === 'string' ? json.message.slice(0, 200) : code, false, res.status, details);
    }
    return json as T;
  }

  async providers(product: VerticalProduct): Promise<ProviderFacts[]> {
    if (product === 'NURSE' || product === 'PHYSIO') return ((await this.call<{ items: ProviderFacts[] }>(this.clinic(), 'GET', '/providers', { query: { product } }))?.items ?? []).map((p) => ({ ...p, product, registrationId: null }));
    const regs = await this.marketOwned.partnerRegistration.findMany({ where: { kind: product, active: true }, orderBy: { createdAt: 'asc' } });
    const out: ProviderFacts[] = [];
    for (const r of regs) {
      try { out.push(...((await this.call<{ items: ProviderFacts[] }>(await this.registration(product, r.id), 'GET', '/providers', { query: { product } }))?.items ?? []).map((p) => ({ ...p, product, registrationId: r.id }))); }
      catch (e) { if (!(e instanceof VerticalPortError)) throw e; } // one deployment down never hides the others
    }
    return out;
  }
  async services(t: ProviderTarget) { return (await this.call<{ items: ServiceFacts[] }>(await this.conn(t), 'GET', '/services', { orgRef: t.orgRef }))?.items ?? []; }
  async slots(t: ProviderTarget, serviceRef: string, from: string, to: string) { return (await this.call<{ items: Slot[] }>(await this.conn(t), 'GET', '/slots', { orgRef: t.orgRef, query: { serviceRef, from, to } }))?.items ?? []; }
  async createHold(t: ProviderTarget, b: { holdRef: string; serviceRef: string; startsAt: string; endsAt: string; clinicianRef?: string; patientRef: string; channel: string }) {
    return this.call<HoldFacts>(await this.conn(t), 'POST', '/holds', { orgRef: t.orgRef, body: { holdRef: b.holdRef, product: t.product, orgRef: t.orgRef, serviceRef: b.serviceRef, startsAt: b.startsAt, endsAt: b.endsAt, channel: b.channel, patientRef: b.patientRef, ...(b.clinicianRef ? { clinicianRef: b.clinicianRef } : {}) } });
  }
  async confirmHold(t: ProviderTarget, holdId: string) { return this.call<HoldFacts>(await this.conn(t), 'POST', `/holds/${encodeURIComponent(holdId)}/confirm`, { orgRef: t.orgRef }); }
  async releaseHold(t: ProviderTarget, holdId: string) { await this.call(await this.conn(t), 'DELETE', `/holds/${encodeURIComponent(holdId)}`, { orgRef: t.orgRef }); }
  async formsDue(t: ProviderTarget, patientRef: string) { return (await this.call<{ items: FormDue[] }>(await this.conn(t), 'GET', `/patients/${encodeURIComponent(patientRef)}/forms-due`, { orgRef: t.orgRef }))?.items ?? []; }
  async formTemplate(t: ProviderTarget, templateRef: string) { return this.call<FormTemplateView>(await this.conn(t), 'GET', `/forms/templates/${encodeURIComponent(templateRef)}`, { orgRef: t.orgRef }); }
  async submitForm(t: ProviderTarget, templateRef: string, b: { version: number; patientRef: string; answers: Answers; signedName?: string; wordingSha256: string; channel: string; submittedAt: string }) {
    return this.call<{ submissionId: string; answersSha256: string }>(await this.conn(t), 'POST', `/forms/templates/${encodeURIComponent(templateRef)}/submissions`, { orgRef: t.orgRef, body: { templateRef, ...b } });
  }
  async plans(t: ProviderTarget, patientRef: string) { return (await this.call<{ items: PlanView[] }>(await this.conn(t), 'GET', `/patients/${encodeURIComponent(patientRef)}/plans`, { orgRef: t.orgRef }))?.items ?? []; }
  async acceptPlan(t: ProviderTarget, planRef: string, b: { planVersion: number; estimateSha256: string; acceptedAt: string; patientRef: string }) { await this.call(await this.conn(t), 'POST', `/plans/${encodeURIComponent(planRef)}/acceptance`, { orgRef: t.orgRef, body: b }); }
  async programmes(t: ProviderTarget, patientRef: string) { return (await this.call<{ items: Programme[] }>(await this.conn(t), 'GET', `/patients/${encodeURIComponent(patientRef)}/programmes`, { orgRef: t.orgRef }))?.items ?? []; }
  async logAdherence(t: ProviderTarget, programmeRef: string, b: { patientRef: string; date: string; exerciseRef: string; done: number; tickRef: string }) { await this.call(await this.conn(t), 'POST', `/programmes/${encodeURIComponent(programmeRef)}/adherence`, { orgRef: t.orgRef, body: b, key: b.tickRef }); }
  async familyView(t: ProviderTarget, patientRef: string, grantRef: string) { return this.call<FamilyViewFacts>(await this.conn(t), 'GET', `/patients/${encodeURIComponent(patientRef)}/family-view`, { orgRef: t.orgRef, query: { grantRef } }); }
}
