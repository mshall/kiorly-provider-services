import { useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/auth/AuthProvider";
import { useCases, useOpsActions, useSummary } from "@/api/providerOps";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatCard, StatusChip } from "@/components/kit";
import { cn } from "@/lib/utils";
import { Mono, Panel, Table } from "@/pages/pay-control/shared";
import { caseTone, Code, NativeSelect, OpsError, priorityTone, SlaBadge } from "./common";

/**
 * The single exception inbox (mandate §26): totals, one tile per queue (open, breached, escalated, unassigned), then the cases ordered by priority and SLA. Detection and the
 * SLA timers run on their own every few minutes; the two buttons run them now. Everything a person does to a case happens on the case page.
 */
export default function InboxPage() {
  const { t } = useTranslation(); const me = useAuth().user?.sub ?? "";
  const s = useSummary(); const act = useOpsActions();
  const [queue, setQueue] = useState(""); const [status, setStatus] = useState("OPEN_ALL"); const [who, setWho] = useState(""); const [breached, setBreached] = useState(false); const [search, setSearch] = useState("");
  const cases = useCases({ queue, status, assignee: who === "mine" ? me : who === "none" ? "none" : "", breached: breached ? "true" : "", q: search.trim() });
  const tot = s.data?.totals;
  return (
    <div className="grid gap-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6" data-testid="pops-totals">
        <StatCard label={t("pops.totals.open")} value={tot?.open ?? "-"} />
        <StatCard label={t("pops.totals.breached")} value={tot?.breached ?? "-"} tone={tot?.breached ? "danger" : undefined} />
        <StatCard label={t("pops.totals.escalated")} value={tot?.escalated ?? "-"} tone={tot?.escalated ? "warn" : undefined} />
        <StatCard label={t("pops.totals.unassigned")} value={tot?.unassigned ?? "-"} />
        <StatCard label={t("pops.totals.mine")} value={tot?.mine ?? "-"} />
        <StatCard label={t("pops.totals.awaitingApproval")} value={tot?.awaitingApproval ?? "-"} />
      </div>

      <Panel id="queues" title={t("pops.queues.title")} hint={t("pops.queues.hint")} q={[s]}
        actions={<><Button size="sm" variant="outline" onClick={() => act.sync.mutate({})} disabled={act.sync.isPending} data-testid="pops-sync">{t("pops.sync")}</Button><Button size="sm" variant="outline" onClick={() => act.sweep.mutate()} disabled={act.sweep.isPending} data-testid="pops-sweep">{t("pops.sweep")}</Button></>}>
        <OpsError error={act.sync.error ?? act.sweep.error} />
        {act.sync.data ? <p role="status" className="text-sm text-muted-foreground" data-testid="pops-sync-result">{t("pops.syncResult", act.sync.data as Record<string, number>)}</p> : null}
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5" data-testid="pops-queue-tiles">
          {(s.data?.queues ?? []).map((x) => (
            <li key={x.queue}>
              <button type="button" onClick={() => setQueue(queue === x.queue ? "" : x.queue)} aria-pressed={queue === x.queue} data-testid={`pops-queue-${x.queue}`}
                className={cn("flex h-full w-full flex-col items-start gap-1 rounded-lg border p-3 text-start transition-colors hover:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", queue === x.queue && "border-primary bg-primary/5")}>
                <span className="text-sm font-medium">{t(`pops.queue.${x.queue}`)}</span>
                <span className="text-xs text-muted-foreground">{t(`pops.skill.${x.skill}`)}</span>
                <span className="mt-1 flex flex-wrap gap-1">
                  <StatusChip tone={x.open ? "brand" : "neutral"}>{t("pops.tile.open", { count: x.open })}</StatusChip>
                  {x.breached > 0 && <StatusChip tone="danger">{t("pops.tile.breached", { count: x.breached })}</StatusChip>}
                  {x.unassigned > 0 && <StatusChip tone="warning">{t("pops.tile.unassigned", { count: x.unassigned })}</StatusChip>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel id="cases" title={queue ? t(`pops.queue.${queue}`) : t("pops.cases.title")} hint={t("pops.cases.hint")} q={[cases]}>
        <form className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4" onSubmit={(e) => e.preventDefault()} role="search" aria-label={t("pops.cases.filters")}>
          <NativeSelect id="pops-status" label={t("pops.cases.status")} value={status} onChange={(e) => setStatus(e.target.value)} data-testid="pops-filter-status">
            {["OPEN_ALL", "OPEN", "IN_PROGRESS", "WAITING_PROVIDER", "AWAITING_APPROVAL", "RESOLVED", "CANCELLED", "ALL"].map((x) => <option key={x} value={x}>{t(`pops.status.${x}`)}</option>)}
          </NativeSelect>
          <NativeSelect id="pops-who" label={t("pops.cases.assignee")} value={who} onChange={(e) => setWho(e.target.value)} data-testid="pops-filter-who">
            <option value="">{t("pops.cases.anyone")}</option><option value="mine">{t("pops.cases.mine")}</option><option value="none">{t("pops.cases.unassigned")}</option>
          </NativeSelect>
          <div className="grid gap-1"><label htmlFor="pops-search" className="text-xs font-medium text-muted-foreground">{t("pops.cases.search")}</label><Input id="pops-search" dir="ltr" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="pap_… / org_…" data-testid="pops-search" /></div>
          <label className="flex min-h-10 items-center gap-2 self-end text-sm"><input type="checkbox" className="h-4 w-4" checked={breached} onChange={(e) => setBreached(e.target.checked)} data-testid="pops-filter-breached" />{t("pops.cases.breachedOnly")}</label>
        </form>
        <Table caption={t("pops.cases.title")} testid="pops-cases"
          head={[t("pops.col.priority"), t("pops.col.queue"), t("pops.col.subject"), t("pops.col.reasons"), t("pops.col.sla"), t("pops.col.assignee"), t("pops.col.status"), ""]}
          rows={(cases.data ?? []).map((c) => [
            <StatusChip key="p" tone={priorityTone(c.priority)}>{c.priority}</StatusChip>,
            <span key="q">{t(`pops.queue.${c.queue}`)}{c.escalationLevel >= 2 && <StatusChip tone="danger" className="ms-1">{t("pops.escalated", { level: c.escalationLevel })}</StatusChip>}</span>,
            <span key="s" className="grid"><Mono>{c.applicationId ?? c.orgRef}</Mono>{c.subjectKey && <span className="text-xs text-muted-foreground"><Code ns="task" code={c.subjectKey} /></span>}</span>,
            <span key="r" className="grid gap-0.5 text-xs">{c.reasonCodes.slice(0, 2).map((r) => <Code key={r} ns="reason" code={r} />)}{c.reasonCodes.length > 2 && <span className="text-muted-foreground">{t("pops.more", { count: c.reasonCodes.length - 2 })}</span>}</span>,
            <SlaBadge key="sla" sla={c.sla} />,
            c.assignee ? <Mono key="a">{c.assignee}</Mono> : <span key="a" className="text-xs text-muted-foreground">{t("pops.cases.unassigned")}</span>,
            <StatusChip key="st" tone={caseTone(c.status)}>{t(`pops.status.${c.status}`)}</StatusChip>,
            <Link key="o" to={`/provider-ops/cases/${encodeURIComponent(c.id)}`} aria-label={`${t("pops.openCase")} ${c.id}`} className="text-sm font-medium text-primary underline-offset-4 hover:underline" data-testid="pops-open-case">{t("pops.openCase")}</Link>,
          ])} />
      </Panel>
    </div>
  );
}
