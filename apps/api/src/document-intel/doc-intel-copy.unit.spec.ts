import { documentEngine as de } from '@kiorly/engines';
import { DOC_INTEL_COPY, docIntelCopy } from './doc-intel-copy';

describe('document intelligence copy', () => {
  const locales = ['en', 'ar', 'fr', 'es'] as const;
  it('has every notice key in every language, non-empty', () => {
    for (const k of Object.values(de.NOTICE_KEYS)) for (const l of locales) expect(DOC_INTEL_COPY[k]![l].length).toBeGreaterThan(20);
  });
  it('never claims verification, authenticity, approval or a real read of a fixture', () => {
    const banned = /\b(is verified|has been verified|verified successfully|is genuine|is authentic|is approved|has been approved|identity confirmed)\b/i;
    // the extraction notice names these things only to say it does not do them ("not a check that ... is genuine"); every other notice must not use them at all
    for (const k of Object.values(de.NOTICE_KEYS).filter((x) => x !== de.NOTICE_KEYS.extractionOnly)) for (const l of locales) expect(DOC_INTEL_COPY[k]![l]).not.toMatch(banned);
    expect(DOC_INTEL_COPY[de.NOTICE_KEYS.extractionOnly]!.en).toMatch(/not a check that the document is genuine/);
    expect(DOC_INTEL_COPY[de.NOTICE_KEYS.extractionOnly]!.en).toMatch(/not a check/);
    expect(DOC_INTEL_COPY[de.NOTICE_KEYS.fixture]!.en).toMatch(/TEST DATA ONLY/);
    expect(DOC_INTEL_COPY[de.NOTICE_KEYS.unavailable]!.en).toMatch(/Nothing was read/);
  });
  it('falls back to English for an unknown locale and to empty only for an unknown key', () => {
    expect(docIntelCopy(de.NOTICE_KEYS.unavailable, 'de')).toBe(DOC_INTEL_COPY[de.NOTICE_KEYS.unavailable]!.en); expect(docIntelCopy('nope', 'en')).toBe('');
  });
});
