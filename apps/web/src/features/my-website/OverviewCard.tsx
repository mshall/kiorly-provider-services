import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { Overview } from "@/api/myWebsite";
import { StatusChip } from "@/components/kit";
import { QrImage } from "@/components/QrImage";
import { formatDateTime } from "@/lib/format";
import { StateChip } from "@/features/website-domains/shared";
import type { DomainState } from "@/api/websiteDomains";
import { BlockerList, Card } from "./shared";

export function OverviewCard({ o }: { o: Overview }) {
  const { t, i18n } = useTranslation();
  const live = o.publicationState === "LIVE";
  return (
    <>
      <Card id="overview" title={t("mw.overview.heading")}>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip tone={live ? "success" : o.publicationState === "SUSPENDED" ? "danger" : "neutral"} data-testid="mw-state">{t(`mw.state.${o.publicationState}`)}</StatusChip>
          {o.live && <span className="text-sm text-muted-foreground">{t("mw.overview.live", { n: o.live.revisionNumber })}</span>}
          <span className="text-sm text-muted-foreground">{t("mw.site.roles")}: {o.you.roles.map((r) => t(`mw.role.${r}`)).join(", ")}</span>
        </div>
        {o.url && <div className="space-y-1"><div className="text-sm text-muted-foreground">{t("mw.overview.url")}</div><code dir="ltr" className="block select-all break-all rounded bg-muted px-2 py-1 text-xs text-start" data-testid="mw-url">{o.url}</code>{!live && <p className="text-xs text-muted-foreground">{t("mw.overview.notPublic")}</p>}</div>}
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div><dt className="text-muted-foreground">{t("mw.overview.lastRelease")}</dt><dd>{o.lastRelease?.publishedAt ? `#${o.lastRelease.number} · ${formatDateTime(o.lastRelease.publishedAt, i18n.language)}` : t("mw.overview.never")}</dd></div>
          <div><dt className="text-muted-foreground">{t("mw.overview.draft")}</dt><dd>{o.draft ? t("mw.overview.changes", { count: o.draft.changeCount }) : t("mw.overview.noDraft")}</dd></div>
        </dl>
        {o.draft?.staleBase && <p className="text-sm text-amber-700 dark:text-amber-400">{t("mw.overview.staleBase")}</p>}
        <div className="text-sm"><span className="text-muted-foreground">{t("mw.overview.health")}: </span>
          {o.health.registryPending ? t("mw.overview.registryPending") : o.health.degradedDomains.length ? t("mw.overview.degraded", { hosts: o.health.degradedDomains.join(", ") }) : t("mw.overview.healthy")}</div>
        <div className="text-sm"><span className="text-muted-foreground">{t("mw.overview.metrics")}: </span>{o.metrics.available ? "" : t("mw.overview.metricsNone")}</div>
        {o.readiness && (o.readiness.ready ? <p className="text-sm text-emerald-700 dark:text-emerald-400" data-testid="mw-ready">{t("mw.overview.ready")}</p> : <div className="space-y-1"><h3 className="text-sm font-medium">{t("mw.overview.blockers")}</h3><BlockerList blockers={[...o.readiness.blockers, ...o.readiness.issues.map((i) => ({ code: i.code, path: i.path }))]} /></div>)}
      </Card>
      {o.shareAssets && live && (
        <Card id="share" title={t("mw.overview.share")}>
          <div className="flex flex-wrap items-center gap-4"><QrImage value={o.shareAssets.qrPayload} size={120} alt={t("mw.overview.qr")} testId="mw-qr" />{o.shareAssets.whatsappLink && <a className="underline" dir="ltr" href={o.shareAssets.whatsappLink} rel="noreferrer noopener" target="_blank">{t("mw.overview.whatsapp")}</a>}</div>
        </Card>
      )}
      <Card id="domains" title={t("mw.domains.heading")}>
        {o.domains.length === 0 ? <p className="text-sm text-muted-foreground">{t("mw.domains.none")}</p> : (
          <ul className="space-y-1 text-sm">{o.domains.map((d) => <li key={d.host} className="flex flex-wrap items-center gap-2"><code dir="ltr" className="text-xs">{d.host}</code><StateChip state={d.state as DomainState} />{d.isPrimary && <span className="text-xs text-muted-foreground">{t("mw.domains.primary")}</span>}</li>)}</ul>
        )}
        <Link className="text-sm underline" to="/pro/website">{t("mw.domains.manage")}</Link>
      </Card>
    </>
  );
}
