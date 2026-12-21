import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Globe } from "lucide-react";
import { ApiError } from "@/api/errors";
import { useDraft, useMySites, useOverview } from "@/api/myWebsite";
import { useMyOrganizations } from "@/api/websiteDomains";
import { FormField, PageHeader } from "@/components/kit";
import { CardSkeleton, EmptyState, ErrorState } from "@/components/states";
import { ProNav, useNamed } from "@/features/professional/shared";
import { AppearanceCard, ControlsCard, PagesCard } from "./EditorCards";
import { LaunchCard } from "./LaunchCard";
import { OverviewCard } from "./OverviewCard";
import { AccessCard, HistoryCard, PublishCard } from "./PublishCards";
import { canEdit, selectCls } from "./shared";

function Workspace({ siteId }: { siteId: string }) {
  const { t } = useTranslation();
  const ov = useOverview(siteId); const dr = useDraft(siteId);
  if (ov.isLoading) return <CardSkeleton rows={3} />;
  if (ov.error instanceof ApiError && ov.error.isFeatureDisabled) return <EmptyState title={t("mw.title")} hint={t("mw.disabled")} />;
  if (ov.error || !ov.data) return <ErrorState error={ov.error} onRetry={() => void ov.refetch()} />;
  const o = ov.data; const roles = o.you.roles; const draft = dr.data?.draft ?? null; const editable = canEdit(roles);
  return (
    <div className="space-y-4">
      <OverviewCard o={o} />
      {editable && o.publicationState !== "LIVE" && <LaunchCard siteId={siteId} />}
      <AppearanceCard siteId={siteId} draft={draft} editable={editable} />
      <PagesCard siteId={siteId} draft={draft} editable={editable} />
      <ControlsCard siteId={siteId} draft={draft} editable={editable} />
      <PublishCard siteId={siteId} o={o} draft={draft} roles={roles} />
      <HistoryCard siteId={siteId} roles={roles} />
      <AccessCard siteId={siteId} roles={roles} />
    </div>
  );
}

function Sites({ organizationId }: { organizationId: string }) {
  const { t } = useTranslation();
  const q = useMySites(organizationId); const [chosen, setChosen] = useState("");
  if (q.isLoading) return <CardSkeleton rows={2} />;
  if (q.error instanceof ApiError && q.error.isFeatureDisabled) return <EmptyState title={t("mw.title")} hint={t("mw.disabled")} />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const sites = q.data.sites; const id = chosen || sites[0]?.siteId || "";
  if (!id) return <EmptyState title={t("mw.title")} hint={t("mw.site.none")} action={<Link className="underline" to="/pro/website">{t("mw.site.create")}</Link>} />;
  return (
    <>
      {sites.length > 1 && <FormField label={t("mw.site.pick")}><select className={selectCls} value={id} onChange={(e) => setChosen(e.target.value)} data-testid="mw-site">{sites.map((s) => <option key={s.siteId} value={s.siteId}>{s.slug}</option>)}</select></FormField>}
      <Workspace key={id} siteId={id} />
    </>
  );
}

/** Business -> My Website. Needs PROVIDER_SITES_ENABLED; while it is off the API answers FEATURE_DISABLED and this page says so. What you see and can press follows your role on the site. */
export default function MyWebsitePage() {
  const { t } = useTranslation(); const named = useNamed();
  const orgs = useMyOrganizations(); const [chosen, setChosen] = useState("");
  const list = orgs.data?.organizations; const orgId = chosen || list?.[0]?.id || "";
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={t("mw.title")} hint={t("mw.hint")} icon={<Globe />} />
      <ProNav />
      {orgs.isLoading ? <CardSkeleton rows={2} /> : orgs.error ? <ErrorState error={orgs.error} onRetry={() => void orgs.refetch()} /> : !list?.length ? <EmptyState title={t("mw.title")} hint={t("mw.org.none")} /> : (
        <>
          {list.length > 1 && <FormField label={t("sd.org.label")}><select className={selectCls} value={orgId} onChange={(e) => setChosen(e.target.value)} data-testid="mw-org">{list.map((o) => <option key={o.id} value={o.id}>{named(o.nameEn, o.nameAr)}</option>)}</select></FormField>}
          {orgId && <Sites key={orgId} organizationId={orgId} />}
        </>
      )}
    </div>
  );
}
