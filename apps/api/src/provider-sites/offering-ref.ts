import { createHash } from 'node:crypto';
import type { I18nText } from './site-model';

/**
 * A site model stores an offering by a short id (`[A-Za-z0-9_-]{3,64}`); adapter refs are longer and use separators, so a binding publishes this stable, opaque digest of
 * what it offers. It carries no price, no tenant id and nothing readable. The same parts always give the same ref.
 */
export const offeringRef = (prefix: 'cl' | 'lb' | 'dn' | 'ph' | 'nu', ...parts: readonly string[]): string => `${prefix}-${createHash('sha256').update(JSON.stringify(parts)).digest('base64url').slice(0, 32)}`;

/** Union of the languages the sources really wrote, first non-empty text wins. Never translates and never copies one language into another. */
export function sourceLabel(...sources: ReadonlyArray<Readonly<Record<string, string | null | undefined>>>): I18nText {
  const out: Record<string, string> = {};
  for (const s of sources) for (const l of ['ar', 'en', 'fr', 'es']) { const v = s[l]?.trim(); if (v && !out[l]) out[l] = v; }
  return out as I18nText;
}
