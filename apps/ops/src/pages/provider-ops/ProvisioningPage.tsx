import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOpsActions, useProvMetrics, useRuns, useTemplates, type Run } from "@/api/providerOps";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatCard, StatusChip } from "@/components/kit";
import { Mono, Panel, Table } from "@/pages/pay-control/shared";
import { OpsError, runTone, when } from "./common";

/**
 * OB-21 provisioning: what the runs are doing (by status, the steps that fail most), the versioned templates per vertical, every run with its steps (attempts, the product's
 * reference for what a step created, the error code), and the two operator actions: start an application that is in PROVISIONING, retry one that stopped or was compensated.
 */
export default function ProvisioningPage() {
  const { t, i18n } = useTranslation(); const m = useProvMetrics(); const tpl = useTemplates(); const act = useOpsActions();
  const [filter, setFilter] = useState(""); const [appId, setAppId] = useState("");
  const runs = useRuns(filter.trim() || undefined);
  const by = m.data?.runsByStatus ?? {};
  const result = act.startProvisioning.data ?? act.retryProvisioning.data;
  return (
    <div className="grid gap-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="prov-metrics">
        <StatCard label={t("pops.prov.succeeded")} value={by.SUCCEEDED ?? 0} tone="ok" />
        <StatCard label={t("pops.prov.running")} value={(by.RUNNING ?? 0) + (by.PENDING ?? 0)} />
        <StatCard label={t("pops.prov.retryable")} value={by.FAILED_RETRYABLE ?? 0} tone={by.FAILED_RETRYABLE ? "warn" : undefined} />
        <StatCard label={t("pops.prov.compensated")} value={(by.COMPENSATED ?? 0) + (by.COMPENSATING ?? 0)} tone={by.COMPENSATING ? "danger" : undefined} />
      </div>
      {m.data && <p className="text-xs text-muted-foreground" data-testid="prov-port">{t("pops.prov.port", { mode: m.data.port })}</p>}

      <Panel id="prov-actions" title={t("pops.prov.actions")} hint={t("pops.prov.actionsHint")}>
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => e.preventDefault()}>
          <div className="grid min-w-[16rem] flex-1 gap-1"><label htmlFor="prov-app" className="text-xs font-medium text-muted-foreground">{t("pops.prov.application")}</label><Input id="prov-app" dir="ltr" value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="pap_…" data-testid="prov-app" /></div>
          <Button type="button" disabled={!appId.trim() || act.startProvisioning.isPending} onClick={() => act.startProvisioning.mutate(appId.trim())} data-testid="prov-start">{t("pops.prov.start")}</Button>
          <Button type="button" variant="outline" disabled={!appId.trim() || act.retryProvisioning.isPending} onClick={() => act.retryProvisioning.mutate(appId.trim())} data-testid="prov-retry">{t("pops.prov.retry")}</Button>
        </form>
        <OpsError error={act.startProvisioning.error ?? act.retryProvisioning.error} />
        {result && <p role="status" className="text-sm" data-testid="prov-result">{t(`pops.runStatus.${result.status}`, { defaultValue: result.status })}</p>}
      </Panel>

      <Panel id="prov-runs" title={t("pops.prov.runs")} q={[runs]}
        actions={<div className="grid gap-1"><label htmlFor="prov-filter" className="sr-only">{t("pops.prov.filter")}</label><Input id="prov-filter" dir="ltr" className="h-9 w-56" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t("pops.prov.filter")} data-testid="prov-filter" /></div>}>
        {(runs.data ?? []).length === 0 ? <p className="text-sm text-muted-foreground">{t("pops.prov.noRuns")}</p> : (
          <ul className="grid gap-3" data-testid="prov-run-list">{(runs.data ?? []).map((r) => <RunCard key={r.id} r={r} lang={i18n.language} />)}</ul>
        )}
      </Panel>

      <Panel id="prov-templates" title={t("pops.prov.templates")} hint={t("pops.prov.templatesHint")} q={[tpl]}>
        <Table caption={t("pops.prov.templates")} testid="prov-templates" head={[t("pops.prov.vertical"), t("pops.prov.version"), t("pops.prov.steps"), t("pops.prov.hash")]}
          rows={(tpl.data ?? []).map((x) => [t(`pops.vertical.${x.vertical}`, { defaultValue: x.vertical }), `v${x.version}`, <span key="s" className="text-xs">{x.steps.map((s) => t(`pops.step.${s.key}`, { defaultValue: s.key })).join(" → ")}</span>, <Mono key="h">{x.hash.slice(0, 12)}</Mono>])} />
      </Panel>
    </div>
  );
}

function RunCard({ r, lang }: { r: Run; lang: string }) {
  const { t } = useTranslation();
  return (
    <li className="rounded-lg border p-3" data-testid="prov-run">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusChip tone={runTone(r.status)} data-testid="prov-run-status">{t(`pops.runStatus.${r.status}`, { defaultValue: r.status })}</StatusChip>
        <span className="font-medium">{t(`pops.vertical.${r.vertical}`, { defaultValue: r.vertical })}</span>
        <span className="text-xs text-muted-foreground">{t("pops.prov.attempt", { n: r.attempt })} · v{r.template.version} · {when(r.createdAt, lang)}</span>
        <Mono>{r.applicationId}</Mono>
        {r.errorCode && <span className="text-xs text-destructive" dir="ltr">{r.errorCode}</span>}
      </div>
      <ol className="mt-2 flex flex-wrap gap-1.5" aria-label={t("pops.prov.steps")}>
        {r.steps.map((s) => <li key={s.key}><StatusChip tone={runTone(s.status)} dot={false} title={s.lastError ?? s.externalRef ?? undefined}>{t(`pops.step.${s.key}`, { defaultValue: s.key })}{s.attempts > 1 ? ` ×${s.attempts}` : ""}<span className="sr-only">: {t(`pops.runStatus.${s.status}`, { defaultValue: s.status })}</span></StatusChip></li>)}
      </ol>
    </li>
  );
}
