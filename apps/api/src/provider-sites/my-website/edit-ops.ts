import { randomUUID } from 'node:crypto';
import { PALETTES } from './appearance-catalog';
import { PRODUCTS, PRODUCT_ROUTE_PREFIX, SECTION_TYPES, type Contact, type I18nText, type Locale, type MediaRef, type Page, type ProductControls, type ProductKey, type Section, type SiteModel, type Theme } from '../site-model';

/**
 * V6-C structured edits. The editor never sends a whole model or markup: it sends a short list of typed operations, each applied to a copy of the draft.
 * The result is then validated by the engine's closed-allowlist validator (no scripts, no unsafe markup, no live prices/stock/clinical fields), so an operation can
 * never smuggle in anything the model does not allow. Unknown operations and unknown keys are rejected here, not ignored.
 */
export const MAX_OPS = 50;
export class EditError extends Error { constructor(public readonly code: string, message: string, public readonly path?: string) { super(message); } }

type O = Record<string, unknown>;
const isObj = (v: unknown): v is O => typeof v === 'object' && v !== null && !Array.isArray(v);
const need = <T>(c: unknown, ok: boolean, code: string, path: string): T => { if (!ok) throw new EditError(code, `${path}: ${code}`, path); return c as T; };
const newId = (prefix: string) => `${prefix}-${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const allow = (o: O, keys: readonly string[], path: string) => { for (const k of Object.keys(o)) if (!keys.includes(k)) throw new EditError('UNKNOWN_FIELD', `${path}.${k}: not an editable field`, `${path}.${k}`); };
const prod = (v: unknown, path: string): ProductKey => need<ProductKey>(v, typeof v === 'string' && (PRODUCTS as readonly string[]).includes(v), 'UNKNOWN_PRODUCT', path);
const str = (v: unknown, path: string): string => need<string>(v, typeof v === 'string', 'NOT_STRING', path);

export const OP_NAMES = ['setTheme', 'setProduct', 'removeProduct', 'setLocales', 'upsertPage', 'removePage', 'upsertSection', 'removeSection', 'moveSection', 'setContact', 'setSeo', 'setFieldVisibility', 'setControls'] as const;
export type OpName = (typeof OP_NAMES)[number];

function page(m: SiteModel, pageId: unknown, path: string): Page {
  const p = m.pages.find((x) => x.pageId === pageId);
  if (!p) throw new EditError('PAGE_NOT_FOUND', `${path}: no such page`, path);
  return p;
}

/** Applies one operation to `m` in place (callers pass a clone). */
export function applyOp(m: SiteModel, raw: unknown, i = 0): void {
  const path = `ops[${i}]`;
  if (!isObj(raw) || typeof raw.op !== 'string' || !(OP_NAMES as readonly string[]).includes(raw.op)) throw new EditError('UNKNOWN_OP', `${path}: unknown operation`, path);
  const { op, ...a } = raw as O & { op: OpName };
  switch (op) {
    case 'setTheme': {
      allow(a, ['templateId', 'paletteId', 'palette', 'fontPairId', 'radius', 'logoMedia'], path);
      if (a.templateId !== undefined) m.theme.templateId = str(a.templateId, `${path}.templateId`);
      if (a.paletteId !== undefined) { const p = PALETTES.find((x) => x.id === a.paletteId); if (!p) throw new EditError('PALETTE_NOT_APPROVED', `${path}.paletteId`, `${path}.paletteId`); m.theme.palette = { primary: p.primary, accent: p.accent, surface: p.surface, text: p.text }; }
      if (a.palette !== undefined) { const p = need<O>(a.palette, isObj(a.palette), 'NOT_OBJECT', `${path}.palette`); allow(p, ['primary', 'accent', 'surface', 'text'], `${path}.palette`); m.theme.palette = { ...m.theme.palette, ...(p as Partial<Theme['palette']>) }; }
      if (a.fontPairId !== undefined) m.theme.fontPairId = str(a.fontPairId, `${path}.fontPairId`);
      if (a.radius !== undefined) m.theme.radius = a.radius as Theme['radius'];
      if (a.logoMedia !== undefined) m.theme.logoMedia = a.logoMedia === null ? null : (a.logoMedia as MediaRef);
      return;
    }
    case 'setProduct': {
      allow(a, ['product', 'enabled', 'visibility', 'moduleRefs'], path);
      const p = prod(a.product, `${path}.product`);
      let act = m.products.find((x) => x.product === p);
      if (!act) { act = { product: p, enabled: false, visibility: 'PUBLIC', routePrefix: PRODUCT_ROUTE_PREFIX[p], moduleRefs: [] }; m.products.push(act); }
      if (a.enabled !== undefined) act.enabled = a.enabled as boolean;
      if (a.visibility !== undefined) act.visibility = a.visibility as 'PUBLIC' | 'HIDDEN';
      if (a.moduleRefs !== undefined) act.moduleRefs = a.moduleRefs as string[];
      return;
    }
    case 'removeProduct': {
      allow(a, ['product'], path); const p = prod(a.product, `${path}.product`);
      m.products = m.products.filter((x) => x.product !== p);
      if (m.controls) delete m.controls[p];
      return;
    }
    case 'setLocales': {
      allow(a, ['locales', 'defaultLocale'], path);
      m.locales = need<Locale[]>(a.locales, Array.isArray(a.locales), 'NOT_ARRAY', `${path}.locales`);
      if (a.defaultLocale !== undefined) m.defaultLocale = a.defaultLocale as Locale;
      return;
    }
    case 'upsertPage': {
      allow(a, ['pageId', 'slug', 'titleI18n', 'visible'], path);
      const existing = a.pageId !== undefined ? m.pages.find((x) => x.pageId === a.pageId) : undefined;
      if (existing) { if (a.slug !== undefined) existing.slug = a.slug as string; if (a.titleI18n !== undefined) existing.titleI18n = a.titleI18n as I18nText; if (a.visible !== undefined) existing.visible = a.visible as boolean; return; }
      m.pages.push({ pageId: (a.pageId as string | undefined) ?? newId('pg'), slug: a.slug as string, titleI18n: (a.titleI18n as I18nText) ?? {}, visible: (a.visible as boolean | undefined) ?? true, sections: [] });
      return;
    }
    case 'removePage': { allow(a, ['pageId'], path); const p = page(m, a.pageId, `${path}.pageId`); m.pages = m.pages.filter((x) => x !== p); return; }
    case 'upsertSection': {
      allow(a, ['pageId', 'section'], path);
      const p = page(m, a.pageId, `${path}.pageId`); const s = need<O>(a.section, isObj(a.section), 'NOT_OBJECT', `${path}.section`);
      if (typeof s.type !== 'string' || !(SECTION_TYPES as readonly string[]).includes(s.type)) throw new EditError('UNKNOWN_SECTION_TYPE', `${path}.section.type`, `${path}.section.type`);
      const sid = (s.sectionId as string | undefined) ?? newId('sc');
      const sec = { ...s, sectionId: sid } as unknown as Section;
      const at = p.sections.findIndex((x) => x.sectionId === sid);
      if (at >= 0) p.sections[at] = sec; else p.sections.push(sec);
      return;
    }
    case 'removeSection': { allow(a, ['pageId', 'sectionId'], path); const p = page(m, a.pageId, `${path}.pageId`); const n = p.sections.length; p.sections = p.sections.filter((x) => x.sectionId !== a.sectionId); if (p.sections.length === n) throw new EditError('SECTION_NOT_FOUND', `${path}.sectionId`, `${path}.sectionId`); return; }
    case 'moveSection': {
      allow(a, ['pageId', 'sectionId', 'toIndex'], path);
      const p = page(m, a.pageId, `${path}.pageId`); const from = p.sections.findIndex((x) => x.sectionId === a.sectionId);
      if (from < 0) throw new EditError('SECTION_NOT_FOUND', `${path}.sectionId`, `${path}.sectionId`);
      const to = need<number>(a.toIndex, Number.isInteger(a.toIndex) && (a.toIndex as number) >= 0 && (a.toIndex as number) < p.sections.length, 'OUT_OF_RANGE', `${path}.toIndex`);
      const [s] = p.sections.splice(from, 1); p.sections.splice(to, 0, s); return;
    }
    case 'setContact': { allow(a, ['phone', 'whatsapp', 'email', 'mapUrl'], path); m.contact = { ...m.contact, ...(a as Partial<Contact>) }; return; }
    case 'setSeo': { allow(a, ['titleI18n', 'descriptionI18n', 'indexing'], path); m.seo = { ...m.seo, ...(a as Partial<SiteModel['seo']>) }; return; }
    case 'setFieldVisibility': {
      allow(a, ['path', 'visibility'], path); const fp = str(a.path, `${path}.path`);
      if (!fp.startsWith('$.') || fp.length > 200) throw new EditError('BAD_PATH', `${path}.path`, `${path}.path`);
      if (a.visibility === 'PUBLISH') delete m.fieldVisibility[fp]; else m.fieldVisibility[fp] = a.visibility as 'HIDE';
      return;
    }
    case 'setControls': {
      allow(a, ['product', 'controls'], path); const p = prod(a.product, `${path}.product`);
      if (!m.products.some((x) => x.product === p)) throw new EditError('PRODUCT_NOT_ACTIVE', `${path}.product`, `${path}.product`);
      m.controls = { ...(m.controls ?? {}), [p]: a.controls === null ? undefined : (a.controls as ProductControls) };
      if (a.controls === null) delete m.controls[p];
      return;
    }
  }
}
/** Applies a list of operations to a copy. All or nothing. */
export function applyOps(model: SiteModel, ops: unknown): SiteModel {
  if (!Array.isArray(ops) || ops.length === 0 || ops.length > MAX_OPS) throw new EditError('BAD_OPS', `ops must be a list of 1 to ${MAX_OPS} operations`, 'ops');
  const m = structuredClone(model);
  ops.forEach((o, i) => applyOp(m, o, i));
  return m;
}
