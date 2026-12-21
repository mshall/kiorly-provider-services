import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { HostKind } from './host-core';

/**
 * V5-A authoritative domain registry: record shapes, lifecycle state machine and ownership challenge. Pure, no I/O.
 * The registry stores minimum routing metadata and nothing clinical. Domain, publication, entitlement and Marketplace eligibility are four
 * independent fields: changing one never edits another.
 */
export type Env = 'local' | 'test' | 'pilot' | 'prod';

export const DOMAIN_STATES = ['REQUESTED', 'PENDING_PROOF', 'PENDING_ROUTING', 'TLS_PENDING', 'READY', 'ACTIVE', 'DEGRADED', 'SUSPENDED', 'DETACHED', 'QUARANTINED'] as const;
export type DomainState = (typeof DOMAIN_STATES)[number];
/** States that hold the hostname (nobody else may claim it). Only DETACHED releases. */
export const HOLDING_STATES: readonly DomainState[] = DOMAIN_STATES.filter((s) => s !== 'DETACHED');
/** States the renderer may serve. DEGRADED still serves (traffic reaches us, the holder is unique and verified); ops sees it flagged. */
export const SERVING_STATES: readonly DomainState[] = ['ACTIVE', 'DEGRADED'];

export type Publication = 'UNPUBLISHED' | 'PUBLISHED' | 'SUSPENDED' | 'WITHDRAWN';
export type CustomDomainEntitlement = 'NONE' | 'ADDON' | 'INCLUDED';
export type EntitlementState = 'ACTIVE' | 'GRACE' | 'LAPSED';
export type MarketplaceEligibility = 'NONE' | 'ELIGIBLE' | 'LISTED' | 'WITHDRAWN';

export interface SiteRecord {
  siteId: string;
  organizationId: string;
  market: string;
  /** Optional branch scope: a branch site serves only that branch's projection. */
  branchId: string | null;
  slug: string;
  publication: Publication;
  /** Bumped on every publish, withdrawal, suspension, reassignment and rollback; part of every cache key. */
  publicationVersion: number;
  entitlement: { state: EntitlementState; customDomain: CustomDomainEntitlement; maxCustomHosts: number; graceUntil: string | null };
  /** Independent of everything above. The registry never reads it to route. */
  marketplace: MarketplaceEligibility;
  createdAt: string;
  updatedAt: string;
}

export interface TlsBinding {
  state: 'NONE' | 'PENDING' | 'ISSUED' | 'FAILED';
  /** Opaque reference to the certificate at the ingress provider. Never key material. */
  certRef: string | null;
  notAfter: string | null;
  lastRenewedAt: string | null;
  lastProbeAt: string | null;
  lastProbeOk: boolean | null;
}
export const NO_TLS: TlsBinding = { state: 'NONE', certRef: null, notAfter: null, lastRenewedAt: null, lastProbeAt: null, lastProbeOk: null };

export interface ChallengeRecord {
  operation: ChallengeOperation;
  env: Env;
  /** Random per challenge; combined with the binding fields inside the proof value. */
  nonce: string;
  issuedAt: string;
  expiresAt: string;
}
export type ChallengeOperation = 'CONNECT' | 'REACTIVATE' | 'TRANSFER' | 'RECHECK';

export interface BindingRecord {
  bindingId: string;
  siteId: string;
  /** Canonical A-label host. Unique among holding bindings. */
  host: string;
  /** INCLUDED = platform subdomain, CUSTOM = provider-owned name. */
  origin: 'INCLUDED' | 'CUSTOM';
  hostKind: HostKind;
  isPrimary: boolean;
  state: DomainState;
  /** Routing target the provider must publish (a stable hostname or address). Safe to show. */
  dnsTarget: string | null;
  challenge: ChallengeRecord | null;
  proofVerifiedAt: string | null;
  lastCheckAt: string | null;
  nextRetryAt: string | null;
  retryCount: number;
  lastError: string | null;
  tls: TlsBinding;
  activatedAt: string | null;
  detachedAt: string | null;
  graceUntil: string | null;
  /** Optimistic concurrency token. */
  version: number;
  createdAt: string;
  updatedAt: string;
}

// ───────────── lifecycle ─────────────
export type DomainEvent =
  | 'ISSUE_CHALLENGE' | 'PROOF_VERIFIED' | 'PROOF_EXPIRED' | 'ROUTING_OK' | 'TLS_ISSUED' | 'ACTIVATE'
  | 'DRIFT_DETECTED' | 'RECOVERED' | 'DEGRADE_TIMEOUT' | 'SUSPEND' | 'RESUME' | 'DETACH' | 'QUARANTINE' | 'RELEASE_QUARANTINE';

/** The one transition table. Anything not listed is refused. */
export const TRANSITIONS: Record<DomainEvent, { from: readonly DomainState[]; to: DomainState }> = {
  ISSUE_CHALLENGE: { from: ['REQUESTED'], to: 'PENDING_PROOF' },
  PROOF_VERIFIED: { from: ['PENDING_PROOF'], to: 'PENDING_ROUTING' },
  PROOF_EXPIRED: { from: ['PENDING_PROOF'], to: 'REQUESTED' },
  ROUTING_OK: { from: ['PENDING_ROUTING'], to: 'TLS_PENDING' },
  TLS_ISSUED: { from: ['TLS_PENDING'], to: 'READY' },
  ACTIVATE: { from: ['READY'], to: 'ACTIVE' },
  DRIFT_DETECTED: { from: ['ACTIVE'], to: 'DEGRADED' },
  RECOVERED: { from: ['DEGRADED'], to: 'ACTIVE' },
  DEGRADE_TIMEOUT: { from: ['DEGRADED'], to: 'SUSPENDED' },
  SUSPEND: { from: ['PENDING_ROUTING', 'TLS_PENDING', 'READY', 'ACTIVE', 'DEGRADED'], to: 'SUSPENDED' },
  /** Resuming never returns straight to ACTIVE: fresh proof is required (a stale domain is never re-pointed without it). */
  RESUME: { from: ['SUSPENDED'], to: 'REQUESTED' },
  DETACH: { from: ['REQUESTED', 'PENDING_PROOF', 'PENDING_ROUTING', 'TLS_PENDING', 'READY', 'ACTIVE', 'DEGRADED', 'SUSPENDED'], to: 'DETACHED' },
  QUARANTINE: { from: ['REQUESTED', 'PENDING_PROOF', 'PENDING_ROUTING', 'TLS_PENDING', 'READY', 'ACTIVE', 'DEGRADED', 'SUSPENDED'], to: 'QUARANTINED' },
  RELEASE_QUARANTINE: { from: ['QUARANTINED'], to: 'DETACHED' },
};
export function transition(state: DomainState, event: DomainEvent): { ok: true; to: DomainState } | { ok: false; reason: 'ILLEGAL_TRANSITION' } {
  const t = TRANSITIONS[event];
  return t.from.includes(state) ? { ok: true, to: t.to } : { ok: false, reason: 'ILLEGAL_TRANSITION' };
}

/** Proof older than this is not "fresh": activation after it needs a new challenge. */
export const FRESH_PROOF_MS = 24 * 3600 * 1000;
export const CHALLENGE_TTL_MS = 72 * 3600 * 1000;
export const GRACE_DEFAULT_DAYS = 14;
export const SLUG_QUARANTINE_DAYS = 90;
/** V7: how long a renamed included slug keeps redirecting to the new one (configurable per environment). */
export const SLUG_REDIRECT_DAYS = 30;
export const MAX_ROUTING_RETRIES = 12;

export type ActivationRefusal = 'NOT_READY' | 'PROOF_STALE' | 'TLS_NOT_ISSUED' | 'TLS_PROBE_FAILED' | 'ENTITLEMENT_REQUIRED' | 'SITE_NOT_PUBLISHED' | 'CUSTOM_HOST_LIMIT';
/** Explicit activation guard. Nothing becomes ACTIVE by routing alone. */
export function activationGuard(b: BindingRecord, site: SiteRecord, activeCustomCount: number, now: Date): { ok: true } | { ok: false; reason: ActivationRefusal } {
  if (b.state !== 'READY') return { ok: false, reason: 'NOT_READY' };
  if (b.origin === 'CUSTOM') {
    if (!b.proofVerifiedAt || now.getTime() - Date.parse(b.proofVerifiedAt) > FRESH_PROOF_MS) return { ok: false, reason: 'PROOF_STALE' };
    if (site.entitlement.customDomain === 'NONE' || site.entitlement.state === 'LAPSED') return { ok: false, reason: 'ENTITLEMENT_REQUIRED' };
    if (activeCustomCount >= site.entitlement.maxCustomHosts) return { ok: false, reason: 'CUSTOM_HOST_LIMIT' };
  }
  if (b.tls.state !== 'ISSUED' || !b.tls.certRef) return { ok: false, reason: 'TLS_NOT_ISSUED' };
  if (b.tls.lastProbeOk !== true) return { ok: false, reason: 'TLS_PROBE_FAILED' };
  if (b.tls.notAfter && Date.parse(b.tls.notAfter) <= now.getTime()) return { ok: false, reason: 'TLS_NOT_ISSUED' };
  if (site.publication === 'SUSPENDED' || site.publication === 'WITHDRAWN') return { ok: false, reason: 'SITE_NOT_PUBLISHED' };
  return { ok: true };
}

/** Bounded retry schedule (seconds): 1m, 2m, 4m ... capped at 1h. */
export function nextRetryAt(retryCount: number, now: Date): string | null {
  if (retryCount >= MAX_ROUTING_RETRIES) return null;
  const s = Math.min(3600, 60 * 2 ** retryCount);
  return new Date(now.getTime() + s * 1000).toISOString();
}

// ───────────── ownership challenge ─────────────
export const CHALLENGE_PREFIX = '_kiorly-challenge';
export const CHALLENGE_VALUE_PREFIX = 'kiorly-verify=';
export const challengeRecordName = (host: string): string => `${CHALLENGE_PREFIX}.${host}`;

export interface ChallengeBinding { organizationId: string; siteId: string; host: string; operation: ChallengeOperation; env: Env; nonce: string; expiresAt: string }
/** The TXT value is an HMAC over every binding field: it is valid for one tenant, one exact host, one operation and one environment, and only until it expires. */
export function proofValue(secret: Buffer | string, b: ChallengeBinding): string {
  const canon = ['v1', b.organizationId, b.siteId, b.host, b.operation, b.env, b.nonce, b.expiresAt].join('|');
  return CHALLENGE_VALUE_PREFIX + createHmac('sha256', secret).update(canon).digest('base64url').slice(0, 43);
}
export function newChallenge(operation: ChallengeOperation, env: Env, now: Date, ttlMs = CHALLENGE_TTL_MS): ChallengeRecord {
  return { operation, env, nonce: randomBytes(18).toString('base64url'), issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + ttlMs).toISOString() };
}
export type ProofResult = { ok: true } | { ok: false; reason: 'NO_CHALLENGE' | 'EXPIRED' | 'NOT_FOUND_IN_TXT' };
/** `observedTxt` are the TXT strings seen at `_kiorly-challenge.<host>`. Unrelated TXT values never match. Constant-time comparison. */
export function verifyProof(secret: Buffer | string, org: string, siteId: string, host: string, challenge: ChallengeRecord | null, observedTxt: readonly string[], now: Date): ProofResult {
  if (!challenge) return { ok: false, reason: 'NO_CHALLENGE' };
  if (Date.parse(challenge.expiresAt) <= now.getTime()) return { ok: false, reason: 'EXPIRED' };
  const want = Buffer.from(proofValue(secret, { organizationId: org, siteId, host, operation: challenge.operation, env: challenge.env, nonce: challenge.nonce, expiresAt: challenge.expiresAt }));
  for (const raw of observedTxt) {
    const got = Buffer.from(raw.trim().replace(/^"|"$/g, ''));
    if (got.length === want.length && timingSafeEqual(got, want)) return { ok: true };
  }
  return { ok: false, reason: 'NOT_FOUND_IN_TXT' };
}

// ───────────── routing evaluation (expected vs observed, safe values only) ─────────────
export interface DnsObservation { cname: readonly string[]; a: readonly string[]; aaaa: readonly string[]; caa: readonly string[] }
export interface RoutingExpectation { cnameTarget: string | null; addresses: readonly string[]; platformAaaa: readonly string[]; caaAllowedIssuers: readonly string[] }
export type RoutingIssue = 'CNAME_AT_APEX' | 'CNAME_MISMATCH' | 'ADDRESS_MISMATCH' | 'NO_RECORDS' | 'STALE_AAAA' | 'CAA_BLOCKS_ISSUER' | 'CONFLICTING_CNAME_AND_ADDRESS';
export interface RoutingVerdict { ok: boolean; issues: RoutingIssue[]; expected: string[]; observed: string[] }
/**
 * Compare what DNS shows with what we expect. Never advises deleting unrelated records: the corrective action for an issue only names the routing records
 * (and CAA when it blocks issuance). MX, SPF, DKIM, DMARC and verification TXT are never in scope.
 */
export function evaluateRouting(hostKind: HostKind, exp: RoutingExpectation, obs: DnsObservation): RoutingVerdict {
  const issues: RoutingIssue[] = [];
  const hasCname = obs.cname.length > 0;
  const hasAddr = obs.a.length > 0 || obs.aaaa.length > 0;
  if (!hasCname && !hasAddr) issues.push('NO_RECORDS');
  if (hasCname && hostKind === 'APEX') issues.push('CNAME_AT_APEX');
  if (hasCname && obs.a.length > 0) issues.push('CONFLICTING_CNAME_AND_ADDRESS');
  if (hasCname && exp.cnameTarget && !obs.cname.map((c) => c.toLowerCase().replace(/\.$/, '')).includes(exp.cnameTarget.toLowerCase())) issues.push('CNAME_MISMATCH');
  if (!hasCname && obs.a.length > 0 && exp.addresses.length && !obs.a.every((x) => exp.addresses.includes(x))) issues.push('ADDRESS_MISMATCH');
  if (obs.aaaa.length > 0 && !hasCname && !obs.aaaa.every((x) => exp.platformAaaa.includes(x))) issues.push('STALE_AAAA');
  if (obs.caa.length > 0) {
    const issuers = obs.caa.map((c) => c.toLowerCase()).filter((c) => /\bissue(wild)?\b/.test(c));
    if (issuers.length > 0 && !exp.caaAllowedIssuers.some((i) => issuers.some((c) => c.includes(i.toLowerCase())))) issues.push('CAA_BLOCKS_ISSUER');
  }
  return {
    ok: issues.length === 0,
    issues,
    expected: [exp.cnameTarget ? `CNAME ${exp.cnameTarget}` : '', ...exp.addresses.map((a) => `A ${a}`)].filter(Boolean),
    observed: [...obs.cname.map((c) => `CNAME ${c}`), ...obs.a.map((a) => `A ${a}`), ...obs.aaaa.map((a) => `AAAA ${a}`)],
  };
}
