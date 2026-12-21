import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { cfg } from '@kiorly/platform/common/config';
import { ApiError, badRequest } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { CommsAdminService, CommsService } from '@kiorly/platform/comms/comms-public';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { cohortOf, decideNudge, DEFAULT_CONFIG, PURPOSE, TEMPLATE_TEXT, detectSignals, effectiveness, healthScore, SIGNALS, TEMPLATE_OF, type AppSnapshot, type SignalKind, type SuccessConfig } from './provider-success-core';

export const SUCCESS_FLAG = 'kiorly.provider_success';
export const NUDGE_FLAG = 'kiorly.provider_success_nudges';
const MARKET = 'EG';
const DAY = 86_400_000;
const ORG_RE = /^[A-Za-z0-9_.:-]{2,128}$/;

/**
 * OB-36 provider success after activation. A daily evaluation detects setup gaps per provider organisation (counts and step keys only), keeps one open signal
 * per (organisation, signal, source) and resolves it when the gap closes. Treatment signals may be nudged through the single communication layer (CommsService
 * -> MessagingHub, purpose MARKETING with basis OPTED_IN) only with recorded consent, under the opt-out and the frequency caps, behind kiorly.provider_success_nudges
 * (launch-locked). A deterministic holdout is never nudged, so the resolution rates of nudged and holdout signals show whether nudges help.
 */
@Injectable()
export class ProviderSuccessService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('provider-success');
  private timer?: NodeJS.Timeout;
  readonly config: SuccessConfig = { ...DEFAULT_CONFIG, holdoutPct: Number(process.env.PROVIDER_SUCCESS_HOLDOUT_PCT ?? DEFAULT_CONFIG.holdoutPct) };
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService, private readonly comms: CommsService, private readonly commsAdmin: CommsAdminService) {}
  onModuleInit() { if (cfg().jobsEnabled) { this.timer = setInterval(() => void this.evaluate().catch((e) => this.log.warn(`evaluate: ${(e as Error).message}`)), 24 * 3600_000); this.timer.unref(); } }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async snapshots() {
    const apps = (await this.prisma.providerApplication.findMany({ where: { status: { notIn: ['REJECTED', 'WITHDRAWN', 'EXPIRED'] } }, select: { record: true } })).map((r) => {
      const x = r.record as unknown as AppSnapshot & { applicationId: string };
      return { applicationId: x.applicationId, orgRef: x.orgRef, verticals: x.verticals ?? [], status: x.status, lastActivityAt: x.lastActivityAt, restrictedCapabilities: x.restrictedCapabilities ?? [], facts: x.facts ?? {} };
    });
    const connections = await this.prisma.partnerConnection.findMany({ where: { status: { notIn: ['REJECTED'] } }, select: { id: true, kind: true, orgRef: true, status: true, updatedAt: true, readiness: true, name: true, verification: true } });
    const listings = (await this.prisma.provider.findMany({ where: { tenantId: { not: null }, status: { in: ['LIVE', 'PAUSED'] } }, select: { id: true, tenantId: true, status: true, raw: true, nextSlotAt: true, slotIndexedAt: true } }))
      .map((p) => ({ id: p.id, orgRef: p.tenantId!, status: p.status, hasFees: (((p.raw as { provider?: { fees?: unknown[] } } | null)?.provider?.fees) ?? []).length > 0, nextSlotAt: p.nextSlotAt, slotIndexedAt: p.slotIndexedAt }));
    return { apps, connections, listings };
  }

  /** One evaluation: open new signals, refresh or resolve existing ones, then nudge the treatment signals that may be nudged. Idempotent; safe to run again. */
  async evaluate(now = new Date()) {
    if (!(await this.flags.isEnabled(SUCCESS_FLAG, { market: MARKET }))) return { skipped: 'FLAG_OFF' as const };
    const snap = await this.snapshots();
    const detected = detectSignals({ ...snap, now, cfg: this.config });
    const openRows = await this.prisma.providerSuccessSignal.findMany({ where: { resolvedAt: null } });
    const key = (s: { orgRef: string; signal: string; sourceRef: string }) => `${s.orgRef}|${s.signal}|${s.sourceRef}`;
    const openByKey = new Map(openRows.map((r) => [key(r), r]));
    const detectedKeys = new Set(detected.map(key));
    let opened = 0; let resolved = 0;
    for (const d of detected) {
      const ex = openByKey.get(key(d));
      if (ex) { await this.prisma.providerSuccessSignal.update({ where: { id: ex.id }, data: { lastSeenAt: now, detail: d.detail } }); continue; }
      const r = await this.prisma.providerSuccessSignal.createMany({ skipDuplicates: true, data: [{ id: newId('kx_pss'), orgRef: d.orgRef, product: d.product, signal: d.signal, source: d.source, sourceRef: d.sourceRef, cohort: cohortOf(d.orgRef, d.signal, this.config.holdoutPct), detail: d.detail, firstSeenAt: now, lastSeenAt: now }] });
      opened += r.count;
    }
    for (const r of openRows) if (!detectedKeys.has(key(r))) { await this.prisma.providerSuccessSignal.update({ where: { id: r.id }, data: { resolvedAt: now } }); resolved++; }
    const nudges = (await this.flags.isEnabled(NUDGE_FLAG, { market: MARKET })) ? await this.nudgeAll(now, snap.connections) : { sent: 0, skipped: 0, refused: 0, flag: 'OFF' };
    await this.prisma.auditLog.create({ data: { actor: 'system', action: 'provider_success.evaluate', resource: 'ProviderSuccessSignal', metadata: { detected: detected.length, opened, resolved, nudges } as object } });
    return { detected: detected.length, opened, resolved, nudges };
  }

  private async nudgeAll(now: Date, connections: Array<{ orgRef: string; name: string; verification: unknown }>) {
    const open = await this.prisma.providerSuccessSignal.findMany({ where: { resolvedAt: null }, orderBy: { firstSeenAt: 'asc' } });
    const prefs = new Map((await this.prisma.providerSuccessPreference.findMany({ where: { orgRef: { in: [...new Set(open.map((s) => s.orgRef))] } } })).map((p) => [p.orgRef, p]));
    let sent = 0; let skipped = 0; let refused = 0;
    for (const s of open) {
      // the address is the organisation's RECORDED WhatsApp opt-in (OB-13: number, evidence, who recorded it); nothing is sent to an address without one
      const conn = connections.map((c) => ({ ...c, optIn: (c.verification as { whatsappOptIn?: { number?: string; evidenceRef?: string } } | null)?.whatsappOptIn })).find((c) => c.orgRef === s.orgRef && typeof c.optIn?.number === 'string');
      const p = prefs.get(s.orgRef);
      const last = await this.prisma.providerSuccessNudge.findFirst({ where: { orgRef: s.orgRef, signal: s.signal, status: 'SENT' }, orderBy: { createdAt: 'desc' } });
      const sentLast30Days = await this.prisma.providerSuccessNudge.count({ where: { orgRef: s.orgRef, status: 'SENT', createdAt: { gte: new Date(now.getTime() - 30 * DAY) } } });
      const decision = decideNudge({ cohort: s.cohort, consent: !!p?.consent, optedOut: !!p?.optedOutAt, hasContact: !!conn, lastForSignal: last?.createdAt ?? null, sentLast30Days, now, cfg: this.config });
      const templateKey = TEMPLATE_OF[s.signal as SignalKind];
      if (!decision.send) {
        // one skip row per signal and reason (not one per day): the log shows why without growing every evaluation
        const seen = await this.prisma.providerSuccessNudge.findFirst({ where: { signalId: s.id, status: decision.status } });
        if (!seen) await this.prisma.providerSuccessNudge.create({ data: { id: newId('kx_psn'), signalId: s.id, orgRef: s.orgRef, signal: s.signal, templateKey, status: decision.status, reason: decision.reason } });
        skipped++; continue;
      }
      try {
        const r = await this.comms.request('kiorly', undefined, {
          idempotencyKey: `ob36-${s.id}-${s.nudges + 1}`, orgId: s.orgRef, market: MARKET, purpose: PURPOSE, templateKey, locale: 'ar',
          recipient: { ref: `org:${s.orgRef}`, kind: 'STAFF', phone: conn!.optIn!.number }, consent: { basis: 'OPTED_IN', consentRef: `provider-success-pref:${s.orgRef}` },
          variables: { org: conn!.name.slice(0, 80) }, correlationId: s.id,
        });
        const status = String(r.body.status);
        if (status === 'SUPPRESSED' || status === 'DEDUPED') throw new ApiError(409, `HUB_${status}`, 'The hub suppressed the message');
        await this.prisma.providerSuccessNudge.create({ data: { id: newId('kx_psn'), signalId: s.id, orgRef: s.orgRef, signal: s.signal, templateKey, status: 'SENT', communicationId: String(r.body.communicationId ?? '') || null } });
        await this.prisma.providerSuccessSignal.update({ where: { id: s.id }, data: { nudges: { increment: 1 } } });
        sent++;
      } catch (e) {
        const code = e instanceof ApiError ? String((e.getResponse() as { code?: string })?.code ?? 'HUB_ERROR') : 'HUB_ERROR';
        await this.prisma.providerSuccessNudge.create({ data: { id: newId('kx_psn'), signalId: s.id, orgRef: s.orgRef, signal: s.signal, templateKey, status: 'HUB_REFUSED', reason: code.slice(0, 60) } });
        refused++;
      }
    }
    return { sent, skipped, refused, flag: 'ON' };
  }

  // ── reads for ops ───────────────────────────────────────────────────────────────────────────────────────────────────────────
  async overview() {
    await this.flags.assertEnabled(SUCCESS_FLAG, { market: MARKET });
    const open = await this.prisma.providerSuccessSignal.findMany({ where: { resolvedAt: null }, orderBy: { firstSeenAt: 'asc' } });
    const names = new Map((await this.prisma.partnerConnection.findMany({ where: { orgRef: { in: [...new Set(open.map((s) => s.orgRef))] } }, select: { orgRef: true, name: true, nameAr: true } })).map((c) => [c.orgRef, c]));
    const prefs = new Map((await this.prisma.providerSuccessPreference.findMany({ where: { orgRef: { in: [...new Set(open.map((s) => s.orgRef))] } } })).map((p) => [p.orgRef, p]));
    const orgs = [...new Set(open.map((s) => s.orgRef))].map((orgRef) => {
      const mine = open.filter((s) => s.orgRef === orgRef); const p = prefs.get(orgRef);
      return { orgRef, name: names.get(orgRef)?.name ?? null, nameAr: names.get(orgRef)?.nameAr ?? null, product: mine[0]!.product, healthScore: healthScore(mine), consent: !!p?.consent, optedOut: !!p?.optedOutAt,
        signals: mine.map((s) => ({ id: s.id, signal: s.signal, source: s.source, cohort: s.cohort, firstSeenAt: s.firstSeenAt, nudges: s.nudges, detail: s.detail })) };
    }).sort((a, b) => a.healthScore - b.healthScore);
    const bySignal = SIGNALS.map((k) => ({ signal: k, open: open.filter((s) => s.signal === k).length }));
    const nudges = await this.prisma.providerSuccessNudge.groupBy({ by: ['status'], where: { createdAt: { gte: new Date(Date.now() - 30 * DAY) } }, _count: true });
    return { config: this.config, nudgesEnabled: await this.flags.isEnabled(NUDGE_FLAG, { market: MARKET }), bySignal, nudges30d: nudges.map((n) => ({ status: n.status, count: n._count })), organisations: orgs };
  }

  async effectiveness(now = new Date()) {
    await this.flags.assertEnabled(SUCCESS_FLAG, { market: MARKET });
    const since = new Date(now.getTime() - 180 * DAY);
    const rows = await this.prisma.providerSuccessSignal.findMany({ where: { firstSeenAt: { gte: since } }, select: { id: true, signal: true, cohort: true, firstSeenAt: true, resolvedAt: true } });
    const sent = new Map((await this.prisma.providerSuccessNudge.groupBy({ by: ['signalId'], where: { status: 'SENT', signalId: { in: rows.map((r) => r.id) } }, _count: true })).map((g) => [g.signalId, g._count]));
    return effectiveness(rows.map((r) => ({ ...r, sent: sent.get(r.id) ?? 0 })), now, this.config);
  }

  /** Proposes the missing hub templates (one per signal) through the hub's maker-checker; a different super admin approves them on the comms page. */
  async proposeTemplates(actor: string) {
    const out: Array<{ key: string; status: string }> = [];
    for (const [signal, text] of Object.entries(TEMPLATE_TEXT)) {
      const key = TEMPLATE_OF[signal as SignalKind];
      const existing = await this.prisma.commsTemplate.findFirst({ where: { key, status: { in: ['ACTIVE', 'PENDING'] } } });
      if (existing) { out.push({ key, status: existing.status }); continue; }
      const row = await this.commsAdmin.proposeTemplate(actor, { key, ...text });
      out.push({ key, status: row.status });
    }
    return { templates: out };
  }

  /** Records the organisation's choice. Consent needs its source (who gave it, how); an opt-out wins over consent and stops nudges at once. */
  async setPreference(actor: string, orgRef: string, b: { consent?: unknown; source?: unknown; optOut?: unknown }) {
    if (!ORG_RE.test(orgRef)) throw badRequest('INVALID_ORG_REF', 'orgRef is invalid');
    const source = typeof b.source === 'string' ? b.source.trim().slice(0, 200) : '';
    if (b.consent === true && source.length < 5) throw badRequest('CONSENT_SOURCE_REQUIRED', 'Say how the organisation agreed (who and how)');
    const now = new Date();
    const data = { ...(typeof b.consent === 'boolean' ? { consent: b.consent, consentSource: b.consent ? source : null, consentAt: b.consent ? now : null } : {}), ...(b.optOut === true ? { optedOutAt: now } : b.optOut === false ? { optedOutAt: null } : {}), updatedBy: actor };
    const p = await this.prisma.providerSuccessPreference.upsert({ where: { orgRef }, create: { orgRef, ...data }, update: data });
    await this.prisma.auditLog.create({ data: { actor, action: 'provider_success.preference', resource: 'ProviderSuccessPreference', resourceId: orgRef, metadata: { consent: p.consent, optedOut: !!p.optedOutAt, source: p.consentSource } } });
    return { orgRef, consent: p.consent, optedOut: !!p.optedOutAt, consentAt: p.consentAt };
  }
}
