import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ShieldAlert } from "lucide-react";
import { useAuth } from "@/auth/AuthProvider";
import { useAgents, useCase, useCatalogue, useOpsActions, type CaseDetail } from "@/api/providerOps";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { StatusChip } from "@/components/kit";
import { Mono, Panel, Table } from "@/pages/pay-control/shared";
import { caseTone, Code, NativeSelect, OpsError, priorityTone, riskTone, SlaBadge, when } from "./common";

/**
 * One case: why it is open (reason codes, evidence references, risk), the SLA and escalation, who has it, the application it belongs to (status, tasks, closed gates), what
 * can resolve it (an action that needs a checker is proposed and waits for a second person; the proposer cannot approve it), provider messages (templates through the
 * MessagingHub; the console never shows the address) and the full history.
 */
export default function CasePage() {
  const { id = "" } = useParams(); const { t, i18n } = useTranslation();
  const c = useCase(id);
  return (
    <div className="grid gap-5" data-testid="pops-case">
      <Link to="/provider-ops" className="inline-flex w-fit items-center gap-1 text-sm text-primary underline-offset-4 hover:underline"><ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />{t("pops.back")}</Link>
      <Panel id="case" title={c.data ? `${t(`pops.queue.${c.data.queue}`)} · ${c.data.id}` : t("pops.case")} q={[c]}>
        {c.data && <CaseBody c={c.data} lang={i18n.language} />}
      </Panel>
    </div>
  );
}

function CaseBody({ c, lang }: { c: CaseDetail; lang: string }) {
  const { t } = useTranslation();
  const open = !["RESOLVED", "CANCELLED"].includes(c.status);
  return (
    <div className="grid gap-5">
      <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4" data-testid="pops-case-facts">
        <Fact k={t("pops.col.status")}><StatusChip tone={caseTone(c.status)} data-testid="pops-case-status">{t(`pops.status.${c.status}`)}</StatusChip></Fact>
        <Fact k={t("pops.col.priority")}><StatusChip tone={priorityTone(c.priority)}>{c.priority}</StatusChip></Fact>
        <Fact k={t("pops.col.sla")}><span className="flex flex-wrap items-center gap-2"><SlaBadge sla={c.sla} /><span className="text-xs text-muted-foreground">{when(c.sla.dueAt, lang)}</span></span></Fact>
        <Fact k={t("pops.escalation")}>{c.escalationLevel ? <StatusChip tone={c.escalationLevel >= 2 ? "danger" : "warning"}>{t(`pops.level.${c.escalationLevel}`)}</StatusChip> : t("pops.level.0")}</Fact>
        <Fact k={t("pops.requiredAction")}><span data-testid="pops-required-action">{t(`pops.action.${c.requiredAction}`, { defaultValue: c.requiredAction })}</span></Fact>
        <Fact k={t("pops.risk")}><StatusChip tone={riskTone(c.riskTier)}>{t(`pops.riskTier.${c.riskTier}`, { defaultValue: c.riskTier })}</StatusChip></Fact>
        <Fact k={t("pops.skillLabel")}>{t(`pops.skill.${c.skill}`)}</Fact>
        <Fact k={t("pops.source")}>{t(`pops.sourceKind.${c.source}`, { defaultValue: c.source })}</Fact>
        <Fact k={t("pops.col.reasons")} wide><ul className="grid gap-1" data-testid="pops-reasons">{c.reasonCodes.map((r) => <li key={r}><Code ns="reason" code={r} /></li>)}</ul></Fact>
        <Fact k={t("pops.evidence")} wide>{c.evidenceRefs.length ? <ul className="grid gap-1">{c.evidenceRefs.map((e) => <li key={e}><Mono>{e}</Mono></li>)}</ul> : <span className="text-muted-foreground">{t("pops.none")}</span>}</Fact>
      </dl>

      {open && <Assignment c={c} />}
      {c.status === "AWAITING_APPROVAL" && c.proposal && <Approval c={c} lang={lang} />}
      {open && c.status !== "AWAITING_APPROVAL" && <Resolve c={c} />}
      {open && <Message c={c} />}
      {c.application && <ApplicationBox c={c} />}
      {open && <Note c={c} />}

      <section aria-labelledby="pops-history-h" className="grid gap-2">
        <h3 id="pops-history-h" className="text-sm font-semibold">{t("pops.history")}</h3>
        <ol className="grid gap-2 border-s ps-4" data-testid="pops-history">
          {c.events.map((e) => (
            <li key={e.id} className="text-sm">
              <span className="font-medium">{t(`pops.event.${e.kind}`, { defaultValue: e.kind })}</span> <span className="text-xs text-muted-foreground">· <Mono>{e.actor}</Mono> · {when(e.at, lang)}</span>
              <EventData d={e.data} />
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

const Fact = ({ k, children, wide }: { k: string; children: ReactNode; wide?: boolean }) => <div className={wide ? "sm:col-span-2" : undefined}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="mt-1">{children}</dd></div>;

function EventData({ d }: { d: Record<string, unknown> }) {
  const { t } = useTranslation();
  const bits: string[] = [];
  if (typeof d.action === "string") bits.push(t(`pops.do.${d.action}`, { defaultValue: d.action }));
  if (typeof d.assignee === "string") bits.push(d.assignee);
  if (typeof d.template === "string") bits.push(t(`pops.template.${d.template}`, { defaultValue: d.template }));
  if (typeof d.text === "string") bits.push(d.text);
  if (typeof d.level === "number") bits.push(t(`pops.level.${d.level}`));
  if (Array.isArray(d.path)) bits.push((d.path as string[]).map((s) => t(`pops.appStatus.${s}`, { defaultValue: s })).join(" → "));
  if (typeof d.code === "string") bits.push(t(`pops.errors.${d.code}`, { defaultValue: d.code }));
  return bits.length ? <p className="mt-0.5 text-xs text-muted-foreground">{bits.join(" · ")}</p> : null;
}

function Assignment({ c }: { c: CaseDetail }) {
  const { t } = useTranslation(); const act = useOpsActions(); const agents = useAgents(); const me = useAuth().user?.sub;
  const [to, setTo] = useState("");
  const skilled = (agents.data ?? []).filter((a) => a.active && a.skills.includes(c.skill));
  return (
    <section aria-labelledby="pops-assign-h" className="grid gap-2 rounded-lg border p-3">
      <h3 id="pops-assign-h" className="text-sm font-semibold">{t("pops.assignee")}: {c.assignee ? <Mono>{c.assignee}</Mono> : <span className="font-normal text-muted-foreground">{t("pops.cases.unassigned")}</span>}</h3>
      <div className="flex flex-wrap items-end gap-2">
        {c.assignee !== me && <Button size="sm" onClick={() => act.claim.mutate(c.id)} disabled={act.claim.isPending} data-testid="pops-claim">{t("pops.claim")}</Button>}
        <NativeSelect id="pops-assign-to" label={t("pops.assignTo")} value={to} onChange={(e) => setTo(e.target.value)} data-testid="pops-assign-to">
          <option value="">{t("pops.autoRoute")}</option>
          {skilled.map((a) => <option key={a.sub} value={a.sub}>{t("pops.agentLoad", { sub: a.sub, open: a.open, max: a.maxOpen })}</option>)}
        </NativeSelect>
        <Button size="sm" variant="outline" onClick={() => act.assign.mutate({ id: c.id, assignee: to })} disabled={act.assign.isPending} data-testid="pops-assign">{t("pops.assign")}</Button>
      </div>
      <OpsError error={act.claim.error ?? act.assign.error} />
    </section>
  );
}

function Approval({ c, lang }: { c: CaseDetail; lang: string }) {
  const { t } = useTranslation(); const act = useOpsActions(); const me = useAuth().user?.sub;
  const [reason, setReason] = useState("");
  const p = c.proposal!; const mine = p.by === me;
  return (
    <section aria-labelledby="pops-approval-h" className="grid gap-2 rounded-lg border border-warning/50 bg-warning/5 p-3" data-testid="pops-approval">
      <h3 id="pops-approval-h" className="flex items-center gap-2 text-sm font-semibold"><ShieldAlert className="h-4 w-4 text-warning" aria-hidden="true" />{t("pops.approval.title")}</h3>
      <p className="text-sm">{t("pops.approval.body", { action: t(`pops.do.${p.action}`), by: p.by, at: when(p.at, lang) })}</p>
      {mine ? <p className="text-sm text-muted-foreground" data-testid="pops-own-proposal">{t("pops.approval.own")}</p> : (
        <div className="flex flex-wrap items-end gap-2">
          <Button size="sm" onClick={() => act.approve.mutate(c.id)} disabled={act.approve.isPending} data-testid="pops-approve">{t("pops.approval.approve")}</Button>
          <div className="grid min-w-[14rem] flex-1 gap-1"><label htmlFor="pops-reject-reason" className="text-xs text-muted-foreground">{t("pops.approval.reason")}</label><Input id="pops-reject-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} /></div>
          <Button size="sm" variant="outline" onClick={() => act.rejectProposal.mutate({ id: c.id, reason })} disabled={!reason.trim() || act.rejectProposal.isPending} data-testid="pops-reject-proposal">{t("pops.approval.reject")}</Button>
        </div>
      )}
      <OpsError error={act.approve.error ?? act.rejectProposal.error} />
    </section>
  );
}

function Resolve({ c }: { c: CaseDetail }) {
  const { t } = useTranslation(); const act = useOpsActions(); const cat = useCatalogue();
  const [action, setAction] = useState(c.allowedActions[0]?.action ?? "");
  const [taskKey, setTaskKey] = useState(c.subjectKey); const [expiresOn, setExpiresOn] = useState(""); const [template, setTemplate] = useState(""); const [locale, setLocale] = useState("ar");
  const checker = c.allowedActions.find((a) => a.action === action)?.needsChecker;
  const needsTask = action === "VERIFY_TASK" || action === "REJECT_TASK";
  const submit = (e: FormEvent) => { e.preventDefault(); act.resolve.mutate({ id: c.id, action, params: { ...(needsTask && taskKey ? { taskKey } : {}), ...(expiresOn ? { expiresOn } : {}), ...(action === "REQUEST_PROVIDER_ACTION" ? { ...(template ? { template } : {}), locale } : {}) } }); };
  const r = act.resolve.data;
  return (
    <section aria-labelledby="pops-resolve-h" className="grid gap-3 rounded-lg border p-3">
      <h3 id="pops-resolve-h" className="text-sm font-semibold">{t("pops.resolve.title")}</h3>
      <form className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4" onSubmit={submit}>
        <NativeSelect id="pops-action" label={t("pops.resolve.action")} value={action} onChange={(e) => setAction(e.target.value)} data-testid="pops-action">
          {c.allowedActions.map((a) => <option key={a.action} value={a.action}>{t(`pops.do.${a.action}`)}{a.needsChecker ? ` · ${t("pops.resolve.checkerShort")}` : ""}</option>)}
        </NativeSelect>
        {needsTask && (
          <NativeSelect id="pops-task" label={t("pops.resolve.task")} value={taskKey} onChange={(e) => setTaskKey(e.target.value)} data-testid="pops-task">
            <option value="">-</option>
            {(c.application?.tasks ?? []).map((x) => <option key={x.taskKey} value={x.taskKey}>{t(`pops.task.${x.taskKey}`, { defaultValue: x.taskKey })} ({t(`pops.taskStatus.${x.status}`, { defaultValue: x.status })})</option>)}
          </NativeSelect>
        )}
        {action === "VERIFY_TASK" && <div className="grid gap-1"><label htmlFor="pops-expires" className="text-xs font-medium text-muted-foreground">{t("pops.resolve.expiresOn")}</label><Input id="pops-expires" type="date" dir="ltr" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} /></div>}
        {action === "REQUEST_PROVIDER_ACTION" && (
          <>
            <NativeSelect id="pops-template" label={t("pops.message.template")} value={template} onChange={(e) => setTemplate(e.target.value)}>
              <option value="">{t("pops.message.default")}</option>
              {(cat.data?.messageTemplates ?? []).map((x) => <option key={x} value={x}>{t(`pops.template.${x}`)}</option>)}
            </NativeSelect>
            <NativeSelect id="pops-locale" label={t("pops.message.locale")} value={locale} onChange={(e) => setLocale(e.target.value)}><option value="ar">العربية</option><option value="en">English</option></NativeSelect>
          </>
        )}
        <div className="flex flex-wrap items-end gap-2 sm:col-span-2 lg:col-span-4">
          <Button type="submit" disabled={!action || (needsTask && !taskKey) || act.resolve.isPending} data-testid="pops-resolve">{checker ? t("pops.resolve.propose") : t("pops.resolve.apply")}</Button>
          {checker && <p className="text-xs text-muted-foreground" data-testid="pops-checker-note">{t("pops.resolve.checker")}</p>}
        </div>
      </form>
      <OpsError error={act.resolve.error} />
      {r && <p role="status" className="text-sm" data-testid="pops-resolve-result">{t(`pops.outcome.${r.outcome}`, { defaultValue: r.outcome })}</p>}
    </section>
  );
}

function Message({ c }: { c: CaseDetail }) {
  const { t } = useTranslation(); const act = useOpsActions(); const cat = useCatalogue();
  const [template, setTemplate] = useState("UNDER_REVIEW"); const [locale, setLocale] = useState("ar");
  return (
    <section aria-labelledby="pops-msg-h" className="grid gap-2 rounded-lg border p-3">
      <h3 id="pops-msg-h" className="text-sm font-semibold">{t("pops.message.title")}</h3>
      {!c.providerContact ? <p className="text-sm text-muted-foreground" data-testid="pops-no-contact">{t("pops.message.noContact")}</p> : (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); act.message.mutate({ id: c.id, template, locale }); }}>
          <NativeSelect id="pops-msg-template" label={t("pops.message.template")} value={template} onChange={(e) => setTemplate(e.target.value)} data-testid="pops-msg-template">
            {(cat.data?.messageTemplates ?? []).map((x) => <option key={x} value={x}>{t(`pops.template.${x}`)}</option>)}
          </NativeSelect>
          <NativeSelect id="pops-msg-locale" label={t("pops.message.locale")} value={locale} onChange={(e) => setLocale(e.target.value)}><option value="ar">العربية</option><option value="en">English</option></NativeSelect>
          <Button type="submit" variant="outline" disabled={act.message.isPending} data-testid="pops-send-message">{t("pops.message.send")}</Button>
        </form>
      )}
      <p className="text-xs text-muted-foreground">{t("pops.message.hub")}</p>
      <OpsError error={act.message.error} />
      {act.message.isSuccess && <p role="status" className="text-sm text-success" data-testid="pops-message-sent">{t("pops.message.sent")}</p>}
    </section>
  );
}

function Note({ c }: { c: CaseDetail }) {
  const { t } = useTranslation(); const act = useOpsActions(); const [text, setText] = useState("");
  return (
    <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); act.note.mutate({ id: c.id, text }, { onSuccess: () => setText("") }); }}>
      <label htmlFor="pops-note" className="text-sm font-semibold">{t("pops.note.title")}</label>
      <Textarea id="pops-note" value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} data-testid="pops-note" />
      <p className="text-xs text-muted-foreground">{t("pops.note.hint")}</p>
      <div><Button type="submit" size="sm" variant="outline" disabled={!text.trim() || act.note.isPending} data-testid="pops-add-note">{t("pops.note.add")}</Button></div>
      <OpsError error={act.note.error} />
    </form>
  );
}

function ApplicationBox({ c }: { c: CaseDetail }) {
  const { t } = useTranslation(); const a = c.application!;
  const closed = (c.activation?.gates ?? []).filter((g) => !g.open);
  return (
    <section aria-labelledby="pops-app-h" className="grid gap-3" data-testid="pops-application">
      <h3 id="pops-app-h" className="text-sm font-semibold">{t("pops.app.title")} <Mono>{a.applicationId}</Mono></h3>
      <p className="flex flex-wrap gap-2 text-sm">
        <StatusChip tone="brand" data-testid="pops-app-status">{t(`pops.appStatus.${a.status}`, { defaultValue: a.status })}</StatusChip>
        <StatusChip tone={a.verificationMode === "PRODUCTION" ? "success" : "warning"}>{t(`pops.mode.${a.verificationMode}`, { defaultValue: a.verificationMode })}</StatusChip>
        <span className="text-muted-foreground">{a.verticals.map((v) => t(`pops.vertical.${v}`, { defaultValue: v })).join(" · ")}</span>
      </p>
      <Table caption={t("pops.app.tasks")} testid="pops-tasks" head={[t("pops.app.task"), t("pops.app.kind"), t("pops.col.status"), t("pops.app.source"), t("pops.app.expires")]}
        rows={a.tasks.map((x) => [<Code key="k" ns="task" code={x.taskKey} />, t(`pops.taskKind.${x.kind}`, { defaultValue: x.kind }), <StatusChip key="s" tone={x.status === "VERIFIED" ? "success" : ["REJECTED", "UNVERIFIED", "INCONCLUSIVE"].includes(x.status) ? "danger" : "neutral"}>{t(`pops.taskStatus.${x.status}`, { defaultValue: x.status })}</StatusChip>, x.verificationSource, x.expiresOn ?? "-"])} />
      {closed.length > 0 && (
        <div className="text-sm"><p className="text-xs text-muted-foreground">{t("pops.app.closedGates")}</p>
          <ul className="mt-1 grid gap-1">{closed.map((g) => <li key={g.gate}><span className="font-medium">{t(`pops.gate.${g.gate}`, { defaultValue: g.gate })}</span>: <span className="text-xs">{g.blockedBy.map((b) => t(`pops.gateReason.${b}`, { defaultValue: b })).join(", ")}</span></li>)}</ul>
        </div>
      )}
    </section>
  );
}
