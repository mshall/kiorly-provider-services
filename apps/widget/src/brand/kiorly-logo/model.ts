// Framework-free KIORLY logo model. Geometry comes ONLY from generated.ts (parsed from the founder SVGs); this file picks colours.
// Rule (founder): per product, only the accent bars and the "ly" wordmark take the product accent. Everything else is fixed.
import { PRODUCT_IDS, REGISTRY, SHAPES, type KiorlyProductId } from "./generated";

export type KiorlyBrandProduct = KiorlyProductId;
export type KiorlyLogoTheme = "light" | "dark" | "auto";
export type KiorlyLogoVariant = "full" | "icon" | "badge" | "monochrome";
export type KiorlyLogoSize = "xs" | "sm" | "md" | "lg" | "xl" | number;
/** Rendered height in px for the full lockup / icon. The full lockup falls back to the icon below ICON_BELOW px (wordmark unreadable). */
export const SIZE_HEIGHT = { xs: 16, sm: 24, md: 32, lg: 48, xl: 72 } as const;
export const ICON_BELOW = 28;
export const CORAL = REGISTRY.brand.coral;

export function resolveProduct(id?: string): KiorlyProductId {
  if (!id) return "core";
  const a = (REGISTRY.aliases as Record<string, string>)[id] ?? id;
  return (PRODUCT_IDS as readonly string[]).includes(a) ? (a as KiorlyProductId) : "core"; // unknown ids never reach colours: no arbitrary strings
}
export interface LogoColors { primary: string; wordmark: string; accent: string; coral: string }
export function colorsFor(product: KiorlyProductId, theme: "light" | "dark"): LogoColors {
  const p = REGISTRY.products[product];
  return { primary: REGISTRY.brand.indigo[theme], wordmark: REGISTRY.brand.wordmark[theme], accent: p.accent[theme], coral: CORAL };
}
export function labelFor(product: KiorlyProductId, lang: "en" | "ar" = "en"): string { const p = REGISTRY.products[product]; return lang === "ar" ? p.nameAr : p.name; }

export type Shape = { tag: string; [k: string]: string };
export interface Piece { shape: Shape; role: "primary" | "accent" | "wordmark" | "coral"; kind: "fill" | "stroke" }
const WM = SHAPES.logo.wordmarkStroke;
/** Ordered drawable pieces; `role` says which colour applies, `kind` fill vs stroke. Order and attributes mirror the founder SVG. */
export function pieces(which: "logo" | "icon"): Piece[] {
  const S = SHAPES[which] as typeof SHAPES.logo;
  const out: Piece[] = [];
  for (const s of S.primaryBars) out.push({ shape: s as Shape, role: "primary", kind: "fill" });
  for (const s of S.accentBars) out.push({ shape: s as Shape, role: "accent", kind: "fill" });
  out.push({ shape: S.pulse as unknown as Shape, role: "coral", kind: "stroke" });
  if (which === "logo") {
    out.push({ shape: S.divider as unknown as Shape, role: "coral", kind: "stroke" });
    for (const s of S.kior) out.push({ shape: s as Shape, role: "wordmark", kind: "stroke" });
    out.push({ shape: S.dot as unknown as Shape, role: "coral", kind: "fill" });
    for (const s of S.ly) out.push({ shape: s as Shape, role: "accent", kind: "stroke" });
  }
  return out;
}
export const wordmarkStroke = WM;
export interface LogoModel { viewBox: string; width: number; height: number; which: "logo" | "icon"; badge: boolean; mono: boolean; pieces: Piece[]; colors: LogoColors; label: string }
export function buildLogo(o: { product?: string; theme: "light" | "dark"; variant?: KiorlyLogoVariant; size?: KiorlyLogoSize; lang?: "en" | "ar" }): LogoModel {
  const product = resolveProduct(o.product); const variant = o.variant ?? "full";
  const h = typeof o.size === "number" ? o.size : SIZE_HEIGHT[o.size ?? "md"];
  const which: "logo" | "icon" = variant === "full" && h >= ICON_BELOW ? "logo" : variant === "monochrome" && h >= ICON_BELOW ? "logo" : "icon";
  const [, , w, vh] = (SHAPES[which].viewBox).split(" ").map(Number);
  return { viewBox: SHAPES[which].viewBox, width: (h * w) / vh, height: h, which, badge: variant === "badge", mono: variant === "monochrome", pieces: pieces(which), colors: colorsFor(product, o.theme), label: labelFor(product, o.lang) };
}
export const colorOf = (m: LogoModel, role: Piece["role"]) => (m.mono ? "currentColor" : m.colors[role]);
export const BADGE = { size: 80, rx: 18 } as const; // proposed launcher container for the icon (founder picks the final treatment)
