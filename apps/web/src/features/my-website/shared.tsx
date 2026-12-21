import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { ApiError } from "@/api/errors";
import type { Blocker, SiteRole } from "@/api/myWebsite";

export function Card({ title, id, children, actions }: { title: string; id: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section id={id} className="kx-card space-y-3 p-4 sm:p-5" aria-label={title} data-testid={`mw-card-${id}`}>
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-base font-semibold">{title}</h2>{actions}</div>
      {children}
    </section>
  );
}
export const selectCls = "h-10 w-full rounded-md border border-input bg-background px-3 text-sm";

/** One plain sentence per failed call; the code decides, the response body is never shown raw. */
export function useErrorText() {
  const { t } = useTranslation();
  return (e: unknown) => (e instanceof ApiError && t(`mw.err.${e.code}`, { defaultValue: "" })) || t("mw.err.default");
}
export const can = (roles: readonly SiteRole[], ...any: SiteRole[]) => roles.some((r) => any.includes(r));
export const canEdit = (roles: readonly SiteRole[]) => can(roles, "OWNER", "AUTHOR", "BRANCH_MANAGER");
export const canPublish = (roles: readonly SiteRole[]) => can(roles, "OWNER", "PUBLISHER");
export const canReview = (roles: readonly SiteRole[]) => can(roles, "OWNER", "REVIEWER");

/** Fix links from the API are keys, not URLs: they map to a page in this app or to a section of this page. */
export function fixHref(link?: string): string {
  if (!link) return "#overview";
  if (link === "profile") return "/pro/profile";
  if (link === "billing") return "/pro/finance";
  if (link === "website-domains") return "/pro/website";
  if (link.startsWith("my-website/appearance")) return "#appearance";
  if (link.startsWith("my-website/products") || link.startsWith("my-website/modules")) return "#controls";
  return "#overview";
}
export function BlockerList({ blockers }: { blockers: Blocker[] }) {
  const { t } = useTranslation();
  return (
    <ul className="space-y-1 text-sm" data-testid="mw-blockers">
      {blockers.map((b, i) => {
        const href = fixHref(b.fixLink);
        return (
          <li key={`${b.code}${b.path ?? ""}${i}`} className="flex flex-wrap items-center gap-2">
            <span>{t(`mw.blocker.${b.code}`, { defaultValue: b.code })}</span>
            {href.startsWith("#") ? <a className="underline" href={href}>{t("mw.overview.fix")}</a> : <Link className="underline" to={href}>{t("mw.overview.fix")}</Link>}
          </li>
        );
      })}
    </ul>
  );
}
