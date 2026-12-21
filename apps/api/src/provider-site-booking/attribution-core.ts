/**
 * V5-F: booking channel and commercial attribution for provider sites. PURE (no Nest, no Prisma).
 * The channel is derived ONLY from how the request entered, as established by the server (verified host resolution, a legacy slug lookup, or the Marketplace app session).
 * Query strings, referrers, headers and body fields can add a campaign tag. They can never change the channel, the commercial source or the commission.
 */
import { MX_BOOKING_SOURCES, type MxBookingSource } from '@kiorly/platform/commissions/commissions-public';

export const DIRECT_SOURCE: MxBookingSource = 'KIORLY_DIRECT';
export const MARKETPLACE_SOURCE: MxBookingSource = MX_BOOKING_SOURCES.find((s) => s !== 'KIORLY_DIRECT') as MxBookingSource;

export const CHANNELS = ['DIRECT_SUBDOMAIN', 'DIRECT_CUSTOM_DOMAIN', 'DIRECT_LEGACY_LINK', 'MARKETPLACE'] as const;
export type SiteChannel = (typeof CHANNELS)[number];

/** Trusted, server-established entry. `host` and `siteId` come from the V5-A resolver, never from a request parameter. */
export type TrustedEntry =
  | { via: 'SITE_HOST'; host: string; siteId: string; branchId: string | null; hostOrigin: 'INCLUDED' | 'CUSTOM' }
  | { via: 'LEGACY_LINK'; siteId: string; branchId: string | null; legacyPath: string }
  | { via: 'MARKETPLACE'; siteId: string; branchId: string | null; listingId: string; listingActive: boolean };

export interface DirectAgreement { version: string; contracted: boolean; percentBps: number }
export interface MarketplaceAgreement { version: string }

export interface AttributionInput {
  entry: TrustedEntry;
  /** Untrusted. Only used for the campaign tag. */
  untrusted?: Record<string, unknown>;
  direct: DirectAgreement;
  marketplace: MarketplaceAgreement | null;
}

export interface Attribution {
  channel: SiteChannel;
  commercialSource: MxBookingSource;
  siteId: string;
  branchId: string | null;
  /** The host the patient used at booking. Never rewritten when the domain changes later. */
  hostAtBooking: string | null;
  campaign: Record<string, string>;
  agreementVersion: string;
  /** Direct is 0 unless a contract says otherwise. Marketplace uses its own rule set (this value is null: the commission engine decides). */
  directCommissionBps: number | null;
}

export type AttributionOutcome = { ok: true; attribution: Attribution } | { ok: false; code: 'MARKETPLACE_NOT_LISTED' | 'MARKETPLACE_AGREEMENT_MISSING' | 'ENTRY_INVALID' };

const CAMPAIGN_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'qr'] as const;
const CAMPAIGN_VALUE = /^[A-Za-z0-9._~\-]{1,64}$/;
/** Only a short allow-list of marketing keys survives, each as a plain token. Anything else (channel, source, commission, ref, token, URL, email) is dropped. */
export function sanitizeCampaign(raw: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const k of CAMPAIGN_KEYS) {
    const v = raw[k];
    const s = Array.isArray(v) ? v[0] : v;
    if (typeof s === 'string' && CAMPAIGN_VALUE.test(s)) out[k] = s;
  }
  return out;
}

export function decideAttribution(i: AttributionInput): AttributionOutcome {
  const e = i.entry;
  if (!e || !e.siteId) return { ok: false, code: 'ENTRY_INVALID' };
  const campaign = sanitizeCampaign(i.untrusted);
  if (e.via === 'MARKETPLACE') {
    if (!e.listingActive) return { ok: false, code: 'MARKETPLACE_NOT_LISTED' };
    if (!i.marketplace) return { ok: false, code: 'MARKETPLACE_AGREEMENT_MISSING' };
    return { ok: true, attribution: { channel: 'MARKETPLACE', commercialSource: MARKETPLACE_SOURCE, siteId: e.siteId, branchId: e.branchId, hostAtBooking: null, campaign, agreementVersion: i.marketplace.version, directCommissionBps: null } };
  }
  const bps = i.direct.contracted ? Math.max(0, Math.min(10_000, Math.trunc(i.direct.percentBps))) : 0;
  const channel: SiteChannel = e.via === 'LEGACY_LINK' ? 'DIRECT_LEGACY_LINK' : e.hostOrigin === 'CUSTOM' ? 'DIRECT_CUSTOM_DOMAIN' : 'DIRECT_SUBDOMAIN';
  return { ok: true, attribution: { channel, commercialSource: DIRECT_SOURCE, siteId: e.siteId, branchId: e.branchId, hostAtBooking: e.via === 'SITE_HOST' ? e.host : null, campaign, agreementVersion: i.direct.version, directCommissionBps: bps } };
}

/** Attribution is written once per booking. Domain change, rename, primary switch, refund and re-booking never rewrite it. */
export function attributionMutationAllowed(existing: Attribution | null, proposed: Attribution): boolean {
  if (!existing) return true;
  return existing.channel === proposed.channel && existing.commercialSource === proposed.commercialSource && existing.siteId === proposed.siteId
    && existing.hostAtBooking === proposed.hostAtBooking && existing.agreementVersion === proposed.agreementVersion;
}
