import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Globe } from "lucide-react";
import { toast } from "sonner";
import { ApiError } from "@/api/errors";
import { useMyOrganizations, useProvision, useSites } from "@/api/websiteDomains";
import { FormField, PageHeader } from "@/components/kit";
import { CardSkeleton, EmptyState, ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProNav, useNamed } from "@/features/professional/shared";
import { ConnectWizard } from "./ConnectWizard";
import { DomainsCard } from "./DomainsCard";
import { AuditCard, GuideCard, PreviewCard, QrCard, SiteCard, TransferCard } from "./SitePanels";
import { Section, useErrorText } from "./shared";

function Create({ organizationId }: { organizationId: string }) {
  const { t } = useTranslation(); const errText = useErrorText(); const provision = useProvision();
  const [slug, setSlug] = useState("");
  return (
    <Section title={t("sd.site.heading")} testId="sd-create">
      <p className="text-sm text-muted-foreground">{t("sd.site.none")}</p>
      <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); provision.mutate({ organizationId, slug: slug.trim().toLowerCase() }, { onError: (er) => toast.error(errText(er)) }); }}>
        <FormField label={t("sd.site.slugLabel")}><Input dir="ltr" value={slug} maxLength={40} onChange={(e) => setSlug(e.target.value)} data-testid="sd-create-slug" /></FormField>
        <Button type="submit" disabled={!slug.trim() || provision.isPending} data-testid="sd-create-go">{t("sd.site.create")}</Button>
      </form>
    </Section>
  );
}

function Workspace({ organizationId }: { organizationId: string }) {
  const { t } = useTranslation();
  const q = useSites(organizationId);
  const [wizard, setWizard] = useState<{ open: boolean; bindingId: string | null }>({ open: false, bindingId: null });
  const [transferHost, setTransferHost] = useState<string | undefined>();
  if (q.isLoading) return <CardSkeleton rows={3} />;
  if (q.error instanceof ApiError && q.error.isFeatureDisabled) return <EmptyState title={t("sd.title")} hint={t("sd.disabled")} />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const first = q.data.sites[0];
  if (!first) return <Create organizationId={organizationId} />;
  const { site, bindings } = first;
  const binding = bindings.find((b) => b.bindingId === wizard.bindingId) ?? null;
  return (
    <div className="space-y-4">
      <SiteCard key={`${site.siteId}${site.slug}`} site={site} bindings={bindings} />
      <DomainsCard site={site} bindings={bindings} onConnect={() => setWizard({ open: true, bindingId: null })} onSetup={(id) => setWizard({ open: true, bindingId: id })} />
      {wizard.open && <ConnectWizard site={site} binding={binding} onPick={(id) => setWizard({ open: true, bindingId: id })} onClose={() => setWizard({ open: false, bindingId: null })} onNeedTransfer={setTransferHost} />}
      <div className="grid gap-4 md:grid-cols-2"><PreviewCard site={site} bindings={bindings} /><QrCard bindings={bindings} /></div>
      <GuideCard />
      <TransferCard key={transferHost ?? ""} siteId={site.siteId} prefill={transferHost} />
      <AuditCard siteId={site.siteId} />
    </div>
  );
}

/** Business -> Settings -> Website & Domains. Needs the platform switch PROVIDER_DOMAINS_ENABLED; while it is off the API answers FEATURE_DISABLED and this page says so. */
export default function WebsiteDomainsPage() {
  const { t } = useTranslation();
  const named = useNamed();
  const orgs = useMyOrganizations();
  const [chosen, setChosen] = useState("");
  const list = orgs.data?.organizations;
  const orgId = chosen || list?.[0]?.id || "";
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={t("sd.title")} hint={t("sd.hint")} icon={<Globe />} />
      <ProNav />
      {orgs.isLoading ? <CardSkeleton rows={2} /> : orgs.error ? <ErrorState error={orgs.error} onRetry={() => void orgs.refetch()} /> : !list?.length ? <EmptyState title={t("sd.title")} hint={t("sd.org.none")} /> : (
        <>
          {(list?.length ?? 0) > 1 && (
            <FormField label={t("sd.org.label")}>
              <select className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={orgId} onChange={(e) => setChosen(e.target.value)} data-testid="sd-org">
                {list?.map((o) => <option key={o.id} value={o.id}>{named(o.nameEn, o.nameAr)}</option>)}
              </select>
            </FormField>
          )}
          {orgId && <Workspace key={orgId} organizationId={orgId} />}
        </>
      )}
    </div>
  );
}
