// Ported from kiorly-marketplace apps/web/src/provider-site at 925dac24 (W98, gap G2 bootstrap). The Marketplace copy is removed in the follow-up PR (S3).
import { Button } from "@kiorly/ui-components/react";
import type { I18nText, PageContent, PageSection, PageSeo } from "./contract";
import { JOURNEY_STRINGS } from "./journey/strings";
import { isPlaceholderLabel } from "./placeholder";
import { STRINGS, isUiLocale, type UiLocale } from "./strings";

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PHONE = /^\+[1-9][0-9]{6,14}$/;
const EMAIL = /^[^\s@<>"'?&#]+@[^\s@<>"'?&#]+\.[^\s@<>"'?&#]{2,}$/;
const httpsUrl = (v: string | null): string | null => {
  if (!v) return null;
  try { const u = new URL(v); return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null; } catch { return null; }
};

function contactLinks(c: PageContent["contact"], locale: UiLocale) {
  const t = STRINGS[locale];
  const out: Array<{ key: string; label: string; value: string | null; href: string }> = [];
  if (c.phone && PHONE.test(c.phone)) out.push({ key: "phone", label: t.phone, value: c.phone, href: `tel:${c.phone}` });
  if (c.whatsapp && PHONE.test(c.whatsapp)) out.push({ key: "whatsapp", label: t.whatsapp, value: c.whatsapp, href: `https://wa.me/${c.whatsapp.slice(1)}` });
  if (c.email && EMAIL.test(c.email)) out.push({ key: "email", label: t.email, value: c.email, href: `mailto:${c.email}` });
  const map = httpsUrl(c.mapUrl);
  if (map) out.push({ key: "map", label: t.map, value: null, href: map });
  return out;
}

export function ProviderSitePage({ content, seo, locale, slug }: { content: PageContent; seo: PageSeo; locale: UiLocale; slug: string }) {
  const t = STRINGS[locale];
  // no cross-language fallback: a missing translation is left out, never shown in the other language
  const x = (v: I18nText | undefined): string => v?.[locale]?.trim() ?? "";
  const page = content.pages.find((p) => p.slug === slug)!;
  const contacts = contactLinks(content.contact, locale);
  const nav = content.pages.filter((p) => (p.slug === "" || SLUG.test(p.slug)) && x(p.titleI18n));
  const languages = seo.alternates.flatMap((a) => (isUiLocale(a.hreflang) ? [a.hreflang] : []));
  const path = (l: string, s: string) => `/${l}${s ? `/${s}` : ""}`;

  const section = (s: PageSection, i: number) => {
    const title = x(s.titleI18n);
    const body = x(s.bodyI18n);
    const Heading = s.type === "HERO" ? "h1" : "h2";
    const items = (s.items ?? []).map(x).filter(Boolean);
    const faq = (s.faq ?? []).map((f) => ({ q: x(f.qI18n), a: x(f.aI18n) })).filter((f) => f.q && f.a);
    const label = s.type === "CTA" ? x(s.ctaLabelI18n) : "";
    const cta = label && !isPlaceholderLabel(label) ? label : ""; // V6-B11: a stand-in label is never offered as an action
    if (!title && !body && !items.length && !faq.length && !cta) return null;
    return (
      <section key={i} className="ps-section" data-type={s.type}>
        {title ? <Heading>{title}</Heading> : null}
        {body ? <p className="ps-body">{body}</p> : null}
        {items.length ? <ul className="ps-items">{items.map((v, k) => <li key={k}>{v}</li>)}</ul> : null}
        {faq.map((f, k) => <details key={k}><summary>{f.q}</summary><p className="ps-body">{f.a}</p></details>)}
        {/* The provider's wording ("Book") is promised only by the script, once a journey is open. Until then this is a contact link, or nothing. */}
        {cta ? (
          <Button asChild size="lg">
            {contacts.length ? <a href="#contact" data-ps-cta={cta}>{t.contact}</a> : <a href="#ps-journey" data-ps-cta={cta} hidden>{cta}</a>}
          </Button>
        ) : null}
      </section>
    );
  };

  return (
    <>
      <a className="ps-skip" href="#main">{t.skip}</a>
      <header className="ps-header">
        <a className="ps-name" href={path(locale, "")}>{x(content.name)}</a>
        {nav.length > 1 ? (
          <nav aria-label={t.pages}>
            {nav.map((p) => <a key={p.slug} href={path(locale, p.slug)} aria-current={p.slug === slug ? "page" : undefined}>{x(p.titleI18n)}</a>)}
          </nav>
        ) : null}
        {languages.length > 1 ? (
          <nav aria-label={t.language}>
            {languages.map((l) => <a key={l} href={path(l, slug)} hrefLang={l} lang={l} aria-current={l === locale ? "true" : undefined}>{STRINGS[l].languageName}</a>)}
          </nav>
        ) : null}
      </header>
      <main id="main">
        {page.sections.some((s) => s.type === "HERO" && x(s.titleI18n)) ? null : <h1>{x(page.titleI18n)}</h1>}
        {page.sections.map(section)}
        <section id="ps-journey" className="ps-journey" hidden />
        <noscript><p>{JOURNEY_STRINGS[locale].noScript}</p></noscript>
      </main>
      {contacts.length ? (
        <footer id="contact" className="ps-contact">
          <h2>{t.contact}</h2>
          <ul>
            {contacts.map((c) => (
              <li key={c.key}>
                {c.value ? <span>{c.label}: </span> : null}
                <a href={c.href} rel="noopener noreferrer">{c.value ? <bdi dir="ltr">{c.value}</bdi> : c.label}</a>
              </li>
            ))}
          </ul>
        </footer>
      ) : null}
    </>
  );
}
