import { PRODUCTS, contrast, type Issue, type ProductKey, type SiteModel } from '../site-model';

/**
 * V6-C appearance catalogue: the ONLY templates, palettes and font pairs a provider can pick. Pure, no I/O.
 * Templates are components of the founder-licensed premium component kit (licence reference below); a provider can neither upload code nor reference a template that is not listed.
 * Free-form colours are allowed only when they keep the accessibility contrast the engine already requires (text on surface 4.5:1) and a visible primary on surface (3:1).
 */
export const LICENSE_REF = 'kiorly-premium-components';
export interface TemplateDef { id: string; label: string; products: readonly ProductKey[] | 'ALL'; license: typeof LICENSE_REF; sectionTypes: readonly string[]; previews: readonly ('mobile' | 'desktop')[] }
const SECTIONS_ALL = ['HERO', 'TEXT', 'SERVICES', 'TEAM', 'BRANCHES', 'HOURS', 'CONTACT', 'FAQ', 'GALLERY', 'CTA', 'MODULE'] as const;
const perProduct = (p: ProductKey): TemplateDef[] => [
  { id: `tpl-${p.toLowerCase()}-v1`, label: `${p.charAt(0)}${p.slice(1).toLowerCase()} classic`, products: [p], license: LICENSE_REF, sectionTypes: SECTIONS_ALL, previews: ['mobile', 'desktop'] },
  { id: `tpl-${p.toLowerCase()}-calm-v1`, label: `${p.charAt(0)}${p.slice(1).toLowerCase()} calm`, products: [p], license: LICENSE_REF, sectionTypes: SECTIONS_ALL, previews: ['mobile', 'desktop'] },
];
export const TEMPLATES: readonly TemplateDef[] = [
  ...PRODUCTS.flatMap(perProduct),
  { id: 'tpl-center-v1', label: 'Multi-service center', products: 'ALL', license: LICENSE_REF, sectionTypes: SECTIONS_ALL, previews: ['mobile', 'desktop'] },
];
export interface PaletteDef { id: string; label: string; primary: string; accent: string; surface: string; text: string }
export const PALETTES: readonly PaletteDef[] = [
  { id: 'pal-ocean', label: 'Ocean', primary: '#1D4ED8', accent: '#0F766E', surface: '#FFFFFF', text: '#0F172A' },
  { id: 'pal-forest', label: 'Forest', primary: '#166534', accent: '#B45309', surface: '#FFFFFF', text: '#14201A' },
  { id: 'pal-plum', label: 'Plum', primary: '#6B21A8', accent: '#BE123C', surface: '#FFFFFF', text: '#1E1B2E' },
  { id: 'pal-slate', label: 'Slate', primary: '#334155', accent: '#0369A1', surface: '#F8FAFC', text: '#0F172A' },
  { id: 'pal-sand', label: 'Sand', primary: '#9A3412', accent: '#1D4ED8', surface: '#FFFBEB', text: '#292524' },
  { id: 'pal-night', label: 'Night', primary: '#93C5FD', accent: '#5EEAD4', surface: '#0F172A', text: '#F1F5F9' },
];
export interface FontPairDef { id: string; label: string; arabic: boolean }
export const FONT_PAIRS: readonly FontPairDef[] = [
  { id: 'fp-system-v1', label: 'System', arabic: true },
  { id: 'fp-humanist-v1', label: 'Humanist', arabic: true },
  { id: 'fp-modern-v1', label: 'Modern', arabic: false },
];
export const RADII = ['NONE', 'SM', 'MD', 'LG'] as const;

export const catalog = () => ({ templates: TEMPLATES, palettes: PALETTES, fontPairs: FONT_PAIRS, radii: RADII, license: LICENSE_REF, customPalette: { rule: 'text on surface at least 4.5:1, primary on surface at least 3:1' } });

const enabledProducts = (m: SiteModel): ProductKey[] => m.products.filter((p) => p.enabled).map((p) => p.product);
/** Issues with the appearance of a model. Used when the provider edits it AND as a publish prerequisite, so a model that bypassed the editor still cannot publish an unapproved component. */
export function checkAppearance(m: SiteModel): Issue[] {
  const out: Issue[] = [];
  const t = TEMPLATES.find((x) => x.id === m.theme.templateId);
  if (!t) out.push({ path: '$.theme.templateId', code: 'TEMPLATE_NOT_APPROVED' });
  else if (t.products !== 'ALL') { const on = enabledProducts(m); if (on.some((p) => !(t.products as readonly ProductKey[]).includes(p))) out.push({ path: '$.theme.templateId', code: 'TEMPLATE_NOT_FOR_PRODUCT' }); }
  const f = FONT_PAIRS.find((x) => x.id === m.theme.fontPairId);
  if (!f) out.push({ path: '$.theme.fontPairId', code: 'FONT_NOT_APPROVED' });
  else if (m.locales.includes('ar') && !f.arabic) out.push({ path: '$.theme.fontPairId', code: 'FONT_LACKS_ARABIC' });
  if (contrast(m.theme.palette.primary, m.theme.palette.surface) < 3) out.push({ path: '$.theme.palette.primary', code: 'LOW_CONTRAST', detail: 'primary on surface must reach 3:1' });
  if (t) for (const [i, p] of m.pages.entries()) for (const [j, s] of p.sections.entries()) if (!t.sectionTypes.includes(s.type)) out.push({ path: `$.pages[${i}].sections[${j}].type`, code: 'SECTION_NOT_IN_TEMPLATE' });
  return out;
}
/** Templates a given set of enabled products may use. */
export const templatesFor = (products: readonly ProductKey[]): TemplateDef[] => TEMPLATES.filter((t) => t.products === 'ALL' || products.every((p) => (t.products as readonly ProductKey[]).includes(p)));
