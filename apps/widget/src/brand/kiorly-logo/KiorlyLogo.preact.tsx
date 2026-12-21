// <KiorlyLogo /> for Preact (embeddable booking widget). Light or dark only; same model and geometry as the React component.
import type { JSX } from "preact";
import { buildLogo, colorOf, resolveProduct, wordmarkStroke, type KiorlyBrandProduct, type KiorlyLogoSize, type KiorlyLogoVariant, type Piece } from "./model";

export interface KiorlyLogoProps { product?: KiorlyBrandProduct | string; theme?: "light" | "dark"; variant?: KiorlyLogoVariant; size?: KiorlyLogoSize; decorative?: boolean; title?: string; lang?: "en" | "ar"; class?: string; style?: string }
function draw(p: Piece, i: number, color: string): JSX.Element {
  const { tag, ...a } = p.shape; const at: Record<string, string> = { ...a };
  if (p.kind === "stroke" && (p.role === "wordmark" || p.role === "accent")) at["stroke-width"] = wordmarkStroke["stroke-width"];
  const paint = p.kind === "fill" ? { fill: color } : { fill: "none", stroke: color, "stroke-linecap": "round", "stroke-linejoin": "round" };
  const Tag = tag as "rect"; return <Tag key={i} {...(at as any)} {...(paint as any)} />;
}
export function KiorlyLogo({ product, theme = "light", variant = "full", size = "md", decorative = false, title, lang = "en", class: cls, style }: KiorlyLogoProps) {
  const m = buildLogo({ product: resolveProduct(product as string), theme, variant, size, lang });
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox={m.viewBox} width={+m.width.toFixed(2)} height={m.height} class={cls} style={style} role={decorative ? undefined : "img"} aria-label={decorative ? undefined : title ?? m.label} aria-hidden={decorative ? true : undefined} focusable="false">
      {m.pieces.map((p, i) => draw(p, i, colorOf(m, p.role)))}
    </svg>
  );
}
