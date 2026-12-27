import { PATIENT_HANDOFF_ROUTE, type I18nText, type Locale, type Offering, type ProductKey, type PublicProjection, type Section } from '../provider-sites/provider-sites-public';

/**
 * V6-J section 12: the public routes of a unified or single-product site, composed from the LIVE projection (nothing is stored). Pure.
 * One page per live product (`/clinics`, `/lab`, ...), `/doctors` and `/branches` only when the owner selected something public for them.
 * A product page shows only what the owner already selected on visible sections AND that product itself still offers: it never blends products.
 */
type Labels = Readonly<Record<Locale, string>>;
export const PRODUCT_LABEL: Readonly<Record<ProductKey, Labels>> = {
  CLINIC: { en: 'Clinics', ar: 'العيادات', fr: 'Cliniques', es: 'Clínicas' },
  DENTAL: { en: 'Dental', ar: 'الأسنان', fr: 'Dentaire', es: 'Odontología' },
  LAB: { en: 'Laboratory', ar: 'المعمل', fr: 'Laboratoire', es: 'Laboratorio' },
  RADIOLOGY: { en: 'Radiology', ar: 'الأشعة', fr: 'Radiologie', es: 'Radiología' },
  PHARMACY: { en: 'Pharmacy', ar: 'الصيدلية', fr: 'Pharmacie', es: 'Farmacia' },
  NURSING: { en: 'Home nursing', ar: 'التمريض المنزلي', fr: 'Soins à domicile', es: 'Enfermería a domicilio' },
};
const DOCTORS: Labels = { en: 'Doctors', ar: 'الأطباء', fr: 'Médecins', es: 'Médicos' };
const BRANCHES: Labels = { en: 'Branches', ar: 'الفروع', fr: 'Sites', es: 'Sucursales' };
const SELLER: Readonly<Record<Locale, (n: string) => string>> = { en: (n) => `Provided by ${n}`, ar: (n) => `مقدم الخدمة: ${n}`, fr: (n) => `Service fourni par ${n}`, es: (n) => `Servicio prestado por ${n}` };

const pick = (locales: readonly Locale[], l: Labels): I18nText => Object.fromEntries(locales.map((x) => [x, l[x]]));

type Page = PublicProjection['pages'][number];

export function composeRoutes(p: PublicProjection, offerings: readonly Offering[], seller: I18nText | null): PublicProjection {
  const sections = p.pages.flatMap((pg) => pg.sections);
  const selected = (type: Section['type']) => [...new Set(sections.filter((s) => s.type === type).flatMap((s) => s.refs ?? []))];
  const offered = new Map(offerings.map((o) => [o.ref, o.product]));
  const taken = new Set(p.pages.map((pg) => pg.slug));
  const out: Page[] = [];
  const add = (slug: string, title: I18nText, body: Section[]) => {
    if (taken.has(slug)) return;
    taken.add(slug);
    out.push({ pageId: `pg-route-${slug}`, slug, titleI18n: title, sections: [{ sectionId: `sc-route-${slug}`, type: 'HERO', titleI18n: title }, ...body] });
  };
  // the legal seller is shown on every product page, before anything can be chosen
  const sellerLine: I18nText | null = seller ? Object.fromEntries(p.locales.filter((l) => !!seller[l]?.trim()).map((l) => [l, SELLER[l](seller[l]!.trim())])) : null;

  for (const prod of p.products) {
    const slug = prod.routePrefix.slice(1);
    const refs = selected('SERVICES').filter((r) => offered.get(r) === prod.product);
    const cta = sections.find((s) => s.type === 'CTA' && !!s.moduleRef && prod.moduleRefs.includes(s.moduleRef));
    add(slug, pick(p.locales, PRODUCT_LABEL[prod.product]), [
      ...(sellerLine ? [{ sectionId: `sc-seller-${slug}`, type: 'TEXT' as const, bodyI18n: sellerLine }] : []),
      ...(refs.length ? [{ sectionId: `sc-services-${slug}`, type: 'SERVICES' as const, refs }] : []),
      ...(cta ? [{ ...cta, sectionId: `sc-cta-${slug}` }] : []),
    ]);
  }
  // one profile per practitioner reference, whatever number of sections or branches list them
  const team = selected('TEAM').filter((r) => offered.has(r));
  if (team.length) add('doctors', pick(p.locales, DOCTORS), [{ sectionId: 'sc-team-doctors', type: 'TEAM', refs: team }]);
  const branches = selected('BRANCHES').filter((r) => offered.has(r));
  if (branches.length) add('branches', pick(p.locales, BRANCHES), [{ sectionId: 'sc-list-branches', type: 'BRANCHES', refs: branches }]);
  return { ...p, pages: [...p.pages, ...out] };
}

const PATIENT_PATH = new RegExp(`^/(ar|en|fr|es)${PATIENT_HANDOFF_ROUTE}/?$`);
export const isPatientPath = (path: string): boolean => PATIENT_PATH.test(path);

/** `/patient` goes to ONE trusted origin from server configuration. Nothing from the request is carried over. */
export function patientTarget(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash ? u.toString() : null;
  } catch { return null; }
}
