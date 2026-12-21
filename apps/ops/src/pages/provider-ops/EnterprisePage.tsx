import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ShieldAlert } from "lucide-react";
import { useAuth } from "@/auth/AuthProvider";
import { useEnterprise, useEnterprises, useOpsActions, useReport, type RosterResult } from "@/api/providerOps";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusChip } from "@/components/kit";
import { Mono, Panel, Table } from "@/pages/pay-control/shared";
import { Code, fileToBase64, OpsError, runTone, when } from "./common";

/** OB-21 Mode D: enterprise onboardings (a parent application with branches, professionals and member organisations from a roster). */
export function EnterpriseListPage() {
  const { t, i18n } = useTranslation(); const list = useEnterprises(); const act = useOpsActions();
  const [parent, setParent] = useState(""); const [label, setLabel] = useState("");
  return (
    <div className="grid gap-5">
      <Panel id="ent-new" title={t("pops.ent.new")} hint={t("pops.ent.newHint")}>
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); act.createEnterprise.mutate({ parentApplicationId: parent.trim(), label: label.trim() || undefined }); }}>
          <div className="grid min-w-[14rem] flex-1 gap-1"><label htmlFor="ent-parent" className="text-xs font-medium text-muted-foreground">{t("pops.ent.parent")}</label><Input id="ent-parent" dir="ltr" required value={parent} onChange={(e) => setParent(e.target.value)} placeholder="pap_…" data-testid="ent-parent" /></div>
          <div className="grid min-w-[14rem] flex-1 gap-1"><label htmlFor="ent-label" className="text-xs font-medium text-muted-foreground">{t("pops.ent.label")}</label><Input id="ent-label" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={160} /></div>
          <Button type="submit" disabled={!parent.trim() || act.createEnterprise.isPending} data-testid="ent-create">{t("pops.ent.create")}</Button>
        </form>
        <OpsError error={act.createEnterprise.error} />
        {act.createEnterprise.data && <p role="status" className="text-sm"><Link className="text-primary underline" to={`/provider-ops/enterprise/${act.createEnterprise.data.id}`} data-testid="ent-created">{t("pops.ent.openNew")}</Link></p>}
      </Panel>
      <Panel id="ent-list" title={t("pops.ent.list")} q={[list]}>
        <Table caption={t("pops.ent.list")} testid="ent-table" head={[t("pops.ent.labelCol"), t("pops.ent.parent"), t("pops.col.status"), t("pops.ent.created"), ""]}
          rows={(list.data ?? []).map((e) => [e.label ?? <Mono key="l">{e.id}</Mono>, <Mono key="p">{e.parentApplicationId}</Mono>, <StatusChip key="s" tone={runTone(e.status)}>{t(`pops.entStatus.${e.status}`, { defaultValue: e.status })}</StatusChip>, when(e.createdAt, i18n.language),
            <Link key="o" to={`/provider-ops/enterprise/${encodeURIComponent(e.id)}`} aria-label={`${t("pops.openCase")} ${e.label ?? e.id}`} className="text-sm font-medium text-primary underline-offset-4 hover:underline">{t("pops.openCase")}</Link>])} />
      </Panel>
    </div>
  );
}

/**
 * One enterprise onboarding: upload the roster (it goes through the import quarantine and scanner), read the dry-run (each unit, the parent evidence it reuses and why the
 * rest is not reused), then the two-person rule (a different super admin approves the exact report hash), run it (a partial failure retries only the failed units) and
 * provision the units that reached provisioning.
 */
export function EnterpriseDetailPage() {
  const { id = "" } = useParams(); const { t } = useTranslation(); const me = useAuth().user?.sub;
  const e = useEnterprise(id); const act = useOpsActions();
  const hasUnits = (e.data?.units.length ?? 0) > 0;
  const rep = useReport(id, hasUnits);
  const [roster, setRoster] = useState<RosterResult | null>(null); const [reason, setReason] = useState("");
  const upload = async (f: File | undefined) => { if (!f) return; const contentBase64 = await fileToBase64(f); act.roster.mutate({ id, name: f.name, contentBase64 }, { onSuccess: setRoster }); };
  const d = e.data; const st = d?.status;
  const maker = !!me && (d?.createdBy === me || d?.requestedBy === me);
  return (
    <div className="grid gap-5" data-testid="ent-detail">
      <Link to="/provider-ops/enterprise" className="inline-flex w-fit items-center gap-1 text-sm text-primary underline-offset-4 hover:underline"><ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />{t("pops.ent.back")}</Link>
      <Panel id="ent" title={d?.label ?? id} q={[e]}>
        {d && (
          <div className="grid gap-4">
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <StatusChip tone={runTone(d.status)} data-testid="ent-status">{t(`pops.entStatus.${d.status}`, { defaultValue: d.status })}</StatusChip>
              <span className="text-muted-foreground">{t("pops.ent.parent")}: <Mono>{d.parentApplicationId}</Mono></span>
              {Object.entries(d.counts).map(([k, n]) => <StatusChip key={k} tone={runTone(k)} dot={false}>{t(`pops.unitStatus.${k}`, { defaultValue: k })}: {n}</StatusChip>)}
            </p>
            {["DRAFT", "REJECTED", "AWAITING_APPROVAL"].includes(st ?? "") && (
              <div className="grid gap-2 rounded-lg border p-3">
                <label htmlFor="ent-roster" className="text-sm font-semibold">{t("pops.ent.roster")}</label>
                <p className="text-xs text-muted-foreground">{t("pops.ent.rosterHint")}</p>
                <input id="ent-roster" type="file" accept=".csv,.xlsx" className="text-sm" onChange={(ev) => void upload(ev.target.files?.[0])} data-testid="ent-roster" />
                <OpsError error={act.roster.error} />
                {roster && (
                  <div role="status" className="text-sm" data-testid="ent-roster-result">
                    <p>{t("pops.ent.rosterOk", { count: roster.units })}</p>
                    {roster.errors.length > 0 && <ul className="mt-1 list-disc ps-5 text-destructive" data-testid="ent-roster-errors">{roster.errors.map((x, i) => <li key={i}>{t("pops.ent.rowError", { row: x.row })} <Code ns="rosterError" code={x.code} /></li>)}</ul>}
                  </div>
                )}
              </div>
            )}
            <div className="flex flex-wrap items-end gap-2">
              {(st === "DRAFT" || st === "REJECTED") && <Button onClick={() => act.request.mutate(id)} disabled={!hasUnits || act.request.isPending} data-testid="ent-request">{t("pops.ent.request")}</Button>}
              {st === "AWAITING_APPROVAL" && (maker ? <p className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="ent-own"><ShieldAlert className="h-4 w-4" aria-hidden="true" />{t("pops.ent.ownRequest")}</p> : (
                <>
                  <Button onClick={() => rep.data && act.approveEnterprise.mutate({ id, reportHash: rep.data.reportHash })} disabled={!rep.data || act.approveEnterprise.isPending} data-testid="ent-approve">{t("pops.ent.approve")}</Button>
                  <div className="grid min-w-[12rem] gap-1"><label htmlFor="ent-reject-reason" className="text-xs text-muted-foreground">{t("pops.approval.reason")}</label><Input id="ent-reject-reason" value={reason} onChange={(ev) => setReason(ev.target.value)} maxLength={300} /></div>
                  <Button variant="outline" onClick={() => act.rejectEnterprise.mutate({ id, reason })} disabled={!reason.trim()} data-testid="ent-reject">{t("pops.ent.reject")}</Button>
                </>
              ))}
              {(st === "APPROVED" || st === "PARTIAL") && <Button onClick={() => act.execute.mutate(id)} disabled={act.execute.isPending} data-testid="ent-execute">{st === "PARTIAL" ? t("pops.ent.retryFailed") : t("pops.ent.execute")}</Button>}
              {(st === "COMPLETED" || st === "PARTIAL") && <Button variant="outline" onClick={() => act.provision.mutate(id)} disabled={act.provision.isPending} data-testid="ent-provision">{t("pops.ent.provision")}</Button>}
            </div>
            <OpsError error={act.request.error ?? act.approveEnterprise.error ?? act.rejectEnterprise.error ?? act.execute.error ?? act.provision.error} />
            {act.execute.data && <p role="status" className="text-sm" data-testid="ent-run">{t("pops.ent.runResult", act.execute.data.run)}</p>}
          </div>
        )}
      </Panel>
      {rep.data && (
        <Panel id="ent-report" title={t("pops.ent.report")} hint={t("pops.ent.reportHint", { version: rep.data.policy.version })}>
          <p className="text-xs text-muted-foreground">{t("pops.ent.reportHash")} <Mono>{rep.data.reportHash.slice(0, 16)}</Mono> · {t("pops.ent.counsel")}</p>
          <Table caption={t("pops.ent.report")} testid="ent-report" head={[t("pops.ent.unit"), t("pops.ent.kind"), t("pops.ent.verticals"), t("pops.ent.reused"), t("pops.ent.notReused")]}
            rows={rep.data.units.map((u) => [<Mono key="u">{u.unitRef}</Mono>, t(`pops.unitKind.${u.kind}`), u.verticals.map((v) => t(`pops.vertical.${v}`, { defaultValue: v })).join(", "),
              <span key="r" className="text-xs">{u.reuse.length ? u.reuse.map((k) => t(`pops.task.${k}`, { defaultValue: k })).join(", ") : t("pops.none")}</span>,
              <span key="n" className="text-xs text-muted-foreground">{u.notReused.length} {t("pops.ent.tasks")}</span>])} />
        </Panel>
      )}
      {d && d.units.length > 0 && (
        <Panel id="ent-units" title={t("pops.ent.units")}>
          <Table caption={t("pops.ent.units")} testid="ent-units" head={[t("pops.ent.unit"), t("pops.ent.kind"), t("pops.col.status"), t("pops.ent.application"), t("pops.ent.inherited"), t("pops.ent.attempts")]}
            rows={d.units.map((u) => [<Mono key="u">{u.unitRef}</Mono>, t(`pops.unitKind.${u.kind}`), <span key="s"><StatusChip tone={runTone(u.status)}>{t(`pops.unitStatus.${u.status}`, { defaultValue: u.status })}</StatusChip>{u.errorCode && <span className="ms-1 text-xs text-destructive"><Code ns="errors" code={u.errorCode} /></span>}</span>,
              u.applicationId ? <Mono key="a">{u.applicationId}</Mono> : "-", String(u.inherited.length), String(u.attempts)])} />
        </Panel>
      )}
    </div>
  );
}
