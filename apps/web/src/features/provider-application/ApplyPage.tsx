import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { BadgeCheck, Building2, CheckCircle2, ClipboardList, Copy, LifeBuoy, ShieldCheck, Stethoscope, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CardSkeleton, ErrorState } from "@/components/states";
import { PageHeader, StatusBanner, StatusChip } from "@/components/kit";
import { useAuth } from "@/auth/AuthProvider";
import { FeatureGate } from "@/hooks/useFeature";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ENTERPRISE, ORG_TYPES, useApplicantMe, useAssistCode, useCreateApplication, useResubmit, useRevokeAssist, useSave, useStart, useSubmit, useWithdraw, VERTICALS, type Draft, type Mode, type Setup, type StepKey, type Vertical } from "./api";
import { CredentialChecks, DocumentsStep, errText, FixtureNote, ProgressHeader, QuestionForm } from "./parts";
import { ConsultantPanel } from "./ConsultantPanel";

const choice = (on: boolean) => cn("flex min-h-14 w-full items-start gap-3 rounded-xl border p-4 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", on ? "border-primary bg-primary/5 ring-1 ring-primary" : "bg-card hover:border-primary/60");

/** Step 2: what the applicant offers (fixed once the application exists). Saved as it is chosen. */
function SetupStep({ d, onDone }: { d: Draft; onDone: () => void }) {
  const { t } = useTranslation();
  const save = useSave(d.draftId);
  const create = useCreateApplication(d.draftId);
  const [s, setS] = useState<Setup>({ market: "EG", ...d.setup });
  const [err, setErr] = useState<string | null>(null);
  const locked = !!d.application;
  const set = (patch: Partial<Setup>) => {
    const next = { ...s, ...patch };
    if (patch.providerType) { next.organizationType = patch.providerType === "PROFESSIONAL" ? "INDEPENDENT_PROFESSIONAL" : undefined; next.verticals = []; if (patch.providerType === "PROFESSIONAL" && next.mode === "D") next.mode = undefined; }
    if (patch.mode === "D" && next.organizationType && !ENTERPRISE.includes(next.organizationType)) next.organizationType = undefined;
    setS(next); setErr(null);
    save.mutate({ version: d.version, setup: next }, { onError: (e) => setErr(errText(t, e)) });
  };
  const toggleV = (v: Vertical) => set({ verticals: s.providerType === "PROFESSIONAL" ? [v] : s.verticals?.includes(v) ? s.verticals.filter((x) => x !== v) : [...(s.verticals ?? []), v] });
  const orgs = s.providerType ? ORG_TYPES[s.providerType].filter((o) => s.mode !== "D" || ENTERPRISE.includes(o)) : [];
  const complete = !!(s.providerType && s.organizationType && s.verticals?.length && s.mode);
  return (
    <section className="kx-card space-y-6 p-5 sm:p-6" aria-labelledby="setup-title" data-testid="setup">
      <div><h2 id="setup-title" className="text-lg font-semibold">{t("apply.setup.title")}</h2><p className="text-sm text-muted-foreground">{t(locked ? "apply.setup.locked" : "apply.setup.hint")}</p></div>
      <fieldset className="space-y-2" disabled={locked}>
        <legend className="text-sm font-semibold">{t("apply.setup.market")}</legend>
        <p className="text-sm"><StatusChip tone="brand" dot={false}>{t("apply.setup.EG")}</StatusChip></p>
      </fieldset>
      <fieldset className="space-y-2" disabled={locked}>
        <legend className="text-sm font-semibold">{t("apply.setup.providerType")}</legend>
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("apply.setup.providerType")}>
          {(["PROFESSIONAL", "ORGANISATION"] as const).map((p) => { const I = p === "PROFESSIONAL" ? Stethoscope : Building2; return (
            <button key={p} type="button" role="radio" aria-checked={s.providerType === p} className={choice(s.providerType === p)} onClick={() => set({ providerType: p })} data-testid={`type-${p}`}>
              <I className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" /><span><span className="block font-semibold">{t(`apply.setup.${p}`)}</span><span className="text-sm text-muted-foreground">{t(`apply.setup.${p}_hint`)}</span></span>
            </button>
          ); })}
        </div>
      </fieldset>
      {s.providerType && (
        <fieldset className="space-y-2" disabled={locked}>
          <legend className="text-sm font-semibold">{t("apply.setup.mode")}</legend>
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("apply.setup.mode")}>
            {(["A", "B", "C", "D"] as Mode[]).filter((m) => m !== "D" || s.providerType === "ORGANISATION").map((m) => (
              <button key={m} type="button" role="radio" aria-checked={s.mode === m} className={choice(s.mode === m)} onClick={() => set({ mode: m })} data-testid={`mode-${m}`}>
                <span><span className="block font-semibold">{t(`apply.mode.${m}`)}</span><span className="text-sm text-muted-foreground">{t(`apply.mode.${m}_hint`)}</span></span>
              </button>
            ))}
          </div>
        </fieldset>
      )}
      {s.providerType === "ORGANISATION" && (
        <div className="space-y-1.5">
          <label htmlFor="org-type" className="text-sm font-semibold">{t("apply.setup.orgType")}</label>
          <select id="org-type" disabled={locked} value={s.organizationType ?? ""} onChange={(e) => set({ organizationType: e.target.value || undefined })} className="h-11 w-full rounded-lg border bg-background px-3 sm:max-w-sm" data-testid="org-type">
            <option value="">{t("apply.common.choose")}</option>
            {orgs.map((o) => <option key={o} value={o}>{t(`apply.orgType.${o}`)}</option>)}
          </select>
        </div>
      )}
      {s.providerType && (
        <fieldset className="space-y-2" disabled={locked}>
          <legend className="text-sm font-semibold">{t("apply.setup.verticals")} <span className="font-normal text-muted-foreground">· {t(s.providerType === "PROFESSIONAL" ? "apply.setup.verticalsOne" : "apply.setup.verticalsMany")}</span></legend>
          <div className="flex flex-wrap gap-2">
            {VERTICALS.map((v) => { const on = !!s.verticals?.includes(v); return (
              <button key={v} type="button" aria-pressed={on} onClick={() => toggleV(v)} data-testid={`vertical-${v}`}
                className={cn("inline-flex min-h-11 items-center gap-1.5 rounded-full border px-4 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", on ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:border-primary/60")}>
                {on && <CheckCircle2 className="h-4 w-4" aria-hidden="true" />}{t(`apply.vertical.${v}`)}
              </button>
            ); })}
          </div>
        </fieldset>
      )}
      {err && <StatusBanner tone="danger" icon={<TriangleAlert />} role="alert"><p>{err}</p></StatusBanner>}
      {!locked && <Button size="lg" disabled={!complete || create.isPending || save.isPending} onClick={() => create.mutate(undefined, { onSuccess: onDone, onError: (e) => setErr(errText(t, e)) })} data-testid="setup-continue">{t("apply.setup.create")}</Button>}
    </section>
  );
}

/** Review: what is still missing, the declaration, and send (applicant only). */
function ReviewStep({ d }: { d: Draft }) {
  const { t } = useTranslation();
  const submit = useSubmit(d.draftId);
  const [agree, setAgree] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const missingDocs = d.documents.filter((x) => x.required && ["MISSING", "NEEDS_REPLACEMENT", "EXPIRED"].includes(x.state));
  const missingQs = d.plan.questions.filter((q) => q.required && (d.answers[q.key] === undefined || String(d.answers[q.key]).trim() === ""));
  const ready = !missingDocs.length && !missingQs.length;
  return (
    <section className="kx-card space-y-4 p-5 sm:p-6" aria-labelledby="review-title" data-testid="review">
      <h2 id="review-title" className="text-lg font-semibold">{t("apply.review.title")}</h2>
      {ready ? <StatusBanner tone="success" icon={<CheckCircle2 />}><p>{t("apply.review.ready")}</p></StatusBanner> : (
        <StatusBanner tone="warning" icon={<ClipboardList />} title={t("apply.review.missing")} data-testid="review-missing">
          <ul className="list-disc ps-5">{missingQs.map((q) => <li key={q.key}>{t(`apply.q.${q.key}`)}</li>)}{missingDocs.map((x) => <li key={x.key}>{t(`apply.doc.${x.key}`)}</li>)}</ul>
        </StatusBanner>
      )}
      <label className="flex items-start gap-3 rounded-xl border p-4 text-sm" htmlFor="declaration">
        <Checkbox id="declaration" checked={agree} onCheckedChange={(v) => setAgree(v === true)} className="mt-0.5" data-testid="declaration" />
        <span>{t("apply.review.declaration")}</span>
      </label>
      {err && <StatusBanner tone="danger" icon={<TriangleAlert />} role="alert"><p>{err}</p></StatusBanner>}
      <Button size="lg" disabled={!ready || !agree || submit.isPending} onClick={() => submit.mutate(undefined, { onError: (e) => setErr(errText(t, e)) })} data-testid="submit">{t("apply.review.submit")}</Button>
    </section>
  );
}

/** Assisted onboarding: a one-time code the applicant reads to Kiorly support; the people helping now; stop. */
function AssistPanel({ d }: { d: Draft }) {
  const { t, i18n } = useTranslation();
  const code = useAssistCode(d.draftId);
  const revoke = useRevokeAssist(d.draftId);
  return (
    <section className="kx-card space-y-3 p-5 sm:p-6" aria-labelledby="assist-title" data-testid="assist">
      <h2 id="assist-title" className="flex items-center gap-2 text-lg font-semibold"><LifeBuoy className="h-5 w-5 text-ocean" aria-hidden="true" />{t("apply.assist.title")}</h2>
      <p className="text-sm text-muted-foreground">{t("apply.assist.hint")}</p>
      {code.data ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl bg-muted/60 p-4" aria-live="polite">
          <span className="text-sm">{t("apply.assist.code")}</span>
          <code className="kx-label-num rounded-lg bg-card px-3 py-1.5 text-xl font-bold tracking-[0.3em]" dir="ltr" data-testid="assist-code">{code.data.code}</code>
          <Button variant="ghost" size="sm" className="h-11" onClick={() => void navigator.clipboard?.writeText(code.data!.code)} aria-label={t("apply.assist.code")}><Copy className="h-4 w-4" aria-hidden="true" /></Button>
          <span className="text-xs text-muted-foreground">{t("apply.assist.codeExpires")}</span>
        </div>
      ) : <Button variant="outline" onClick={() => code.mutate()} disabled={code.isPending} data-testid="assist-get">{t("apply.assist.getCode")}</Button>}
      {d.assistants.length > 0 && (
        <div className="space-y-2"><p className="text-sm font-semibold">{t("apply.assist.helpers")}</p>
          <ul className="space-y-2">{d.assistants.map((a) => (
            <li key={a.assistId} className="flex items-center justify-between gap-3 rounded-lg border p-3 text-sm"><span><bdi>{a.name}</bdi> · <span className="text-muted-foreground">{formatDateTime(a.until, i18n.language)}</span></span>
              <Button variant="outline" size="sm" className="h-11" onClick={() => revoke.mutate(a.assistId)} data-testid="assist-stop">{t("apply.assist.stop")}</Button></li>
          ))}</ul>
        </div>
      )}
    </section>
  );
}

/** After sending: plain status, what Kiorly needs (correction loop), the checks, the timeline, withdraw. */
function StatusView({ d }: { d: Draft }) {
  const { t, i18n } = useTranslation();
  const resubmit = useResubmit(d.draftId);
  const withdraw = useWithdraw(d.draftId);
  const [confirm, setConfirm] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const app = d.application!;
  const asked = app.status === "AWAITING_PROVIDER_ACTION";
  const rejected = app.status === "REJECTED";
  return (
    <div className="space-y-5" data-testid="status">
      <section className="kx-card flex flex-wrap items-center gap-4 p-5 sm:p-6">
        <BadgeCheck className="h-10 w-10 text-primary" aria-hidden="true" />
        <div className="min-w-0 flex-1"><h2 className="text-lg font-semibold">{t("apply.status.title")}</h2><p className="text-sm text-muted-foreground">{formatDateTime(app.updatedAt, i18n.language)}</p></div>
        <StatusChip tone={asked ? "warning" : app.status === "ACTIVATED" ? "success" : app.status === "REJECTED" ? "danger" : "info"} data-testid="app-status">{t(`apply.appStatus.${app.status}`)}</StatusChip>
      </section>
      <FixtureNote d={d} />
      {asked && (
        <StatusBanner tone="warning" icon={<TriangleAlert />} title={t("apply.status.needs")} data-testid="needs-changes">
          {d.correctionReason && <p className="font-medium" data-testid="correction-reason">{d.correctionReason}</p>}
          {d.needsFromYou.length > 0 && <><p>{t("apply.status.needsList")}</p><ul className="list-disc ps-5">{d.needsFromYou.map((k) => <li key={k}>{t(`apply.doc.${k}`)}</li>)}</ul></>}
        </StatusBanner>
      )}
      {rejected && d.rejection && (
        <StatusBanner tone="danger" icon={<TriangleAlert />} title={t("apply.status.rejectedTitle")} data-testid="rejection-reason">
          <p className="font-medium" data-testid="rejection-message">{t(`apply.rejection.${d.rejection.reasonCode}`)}</p>
          {d.rejection.missingRequirements.length > 0 && <><p>{t("apply.status.rejectedNeedsList")}</p><ul className="list-disc ps-5" data-testid="rejection-missing">{d.rejection.missingRequirements.map((r) => <li key={`${r.kind}:${r.key}`} data-state={r.state}>{t(`apply.${r.kind === "DOCUMENT" ? "doc" : "cred"}.${r.key}`, { defaultValue: r.key })}</li>)}</ul></>}
        </StatusBanner>
      )}
      {d.editable && <DocumentsStep d={d} />}
      {asked && (<>
        {err && <StatusBanner tone="danger" icon={<TriangleAlert />} role="alert"><p>{err}</p></StatusBanner>}
        <Button size="lg" disabled={d.needsFromYou.length > 0 || resubmit.isPending} onClick={() => resubmit.mutate(undefined, { onError: (e) => setErr(errText(t, e)) })} data-testid="resubmit">{t("apply.status.resubmit")}</Button>
      </>)}
      <CredentialChecks d={d} />
      <section className="kx-card space-y-2 p-5 sm:p-6" aria-labelledby="tl-title">
        <h2 id="tl-title" className="text-lg font-semibold">{t("apply.status.timeline")}</h2>
        <ol className="space-y-2 border-s-2 border-primary/30 ps-4" data-testid="timeline">{d.timeline.map((e, i) => <li key={i} className="text-sm"><span className="font-medium">{t(`apply.appStatus.${e.status}`)}</span> <span className="text-muted-foreground">· {formatDateTime(e.at, i18n.language)}</span></li>)}</ol>
      </section>
      {d.role === "OWNER" && !["REJECTED", "WITHDRAWN", "ACTIVATED"].includes(app.status) && <AssistPanel d={d} />}
      {d.role === "OWNER" && !["REJECTED", "WITHDRAWN", "ACTIVATED", "EXPIRED"].includes(app.status) && <Button variant="ghost" className="text-destructive" onClick={() => setConfirm(true)} data-testid="withdraw">{t("apply.status.withdraw")}</Button>}
      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent>
          <DialogHeader><DialogTitle>{t("apply.status.withdrawTitle")}</DialogTitle><DialogDescription>{t("apply.status.withdrawBody")}</DialogDescription></DialogHeader>
          <DialogFooter><Button variant="outline" onClick={() => setConfirm(false)}>{t("apply.status.cancel")}</Button><Button variant="destructive" disabled={withdraw.isPending} onClick={() => withdraw.mutate(undefined, { onSuccess: () => setConfirm(false) })} data-testid="withdraw-confirm">{t("apply.status.withdrawConfirm")}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** The wizard for one draft (owner, or an assistant via `assistId`). Before sending: steps; after: status. */
export function ApplicationWorkspace({ d, assistId }: { d: Draft; assistId?: string }) {
  const { t } = useTranslation();
  const sent = !!d.application && !["DRAFT", "AWAITING_SUBMISSION"].includes(d.application.status);
  const [step, setStep] = useState<StepKey>(d.progress.next === "ACCOUNT" || !d.progress.next ? "SETUP" : d.progress.next);
  const order: StepKey[] = ["SETUP", "ORGANISATION", "CREDENTIALS", "DOCUMENTS", "REVIEW"];
  const i = order.indexOf(step);
  const canGo = (s: StepKey) => s === "SETUP" || !!d.application;
  return (
    <div className="space-y-5">
      {assistId && <StatusBanner tone="info" icon={<LifeBuoy />} data-testid="assist-banner"><p>{t("apply.staff.banner")}</p></StatusBanner>}
      {sent ? <StatusView d={d} /> : (<>
        <ProgressHeader d={d} current={step} onStep={(s) => canGo(s) && setStep(s)} />
        {step === "SETUP" && <SetupStep d={d} onDone={() => setStep("ORGANISATION")} />}
        {step === "ORGANISATION" && d.application && <QuestionForm key={`o-${d.draftId}`} d={d} section="ORGANISATION" assistId={assistId} />}
        {step === "CREDENTIALS" && d.application && <QuestionForm key={`c-${d.draftId}`} d={d} section="CREDENTIALS" assistId={assistId} />}
        {step === "DOCUMENTS" && d.application && <DocumentsStep d={d} assistId={assistId} />}
        {step === "REVIEW" && d.application && (assistId ? <StatusBanner tone="neutral" icon={<ShieldCheck />}><p>{t("apply.staff.banner")}</p></StatusBanner> : <ReviewStep d={d} />)}
        {d.application && (
          <div className="flex justify-between gap-3">
            <Button variant="outline" disabled={i <= 0} onClick={() => setStep(order[i - 1])} data-testid="back">{t("apply.common.back")}</Button>
            {i < order.length - 1 && <Button onClick={() => setStep(order[i + 1])} data-testid="next">{t("apply.common.next")}</Button>}
          </div>
        )}
        {d.application && <ConsultantPanel draftId={d.draftId} version={d.version} assistId={assistId} onGo={(s) => canGo(s) && setStep(s)} />}
        {!assistId && d.application && <AssistPanel d={d} />}
      </>)}
    </div>
  );
}

function Portal() {
  const { t, i18n } = useTranslation();
  const me = useApplicantMe();
  const start = useStart();
  if (me.isLoading) return <CardSkeleton rows={3} />;
  if (me.error) return <ErrorState error={me.error} onRetry={() => void me.refetch()} />;
  const m = me.data!;
  if (!m.account.verified) return <StatusBanner tone="warning" icon={<TriangleAlert />} data-testid="not-verified"><p>{t("apply.account.notVerified")}</p></StatusBanner>;
  if (!m.draft) return (
    <section className="kx-card space-y-4 p-6 text-center" data-testid="apply-start">
      <p className="flex items-center justify-center gap-2 text-sm text-success"><ShieldCheck className="h-4 w-4" aria-hidden="true" />{t("apply.account.verified")}</p>
      <Button size="lg" onClick={() => start.mutate(i18n.language.startsWith("ar") ? "ar" : "en")} disabled={start.isPending} data-testid="apply-begin">{t("apply.landing.start")}</Button>
      {start.error && <p role="alert" className="text-sm text-destructive">{errText(t, start.error)}</p>}
    </section>
  );
  return <ApplicationWorkspace d={m.draft} />;
}

/** `/apply`: the public landing (sign in to apply) and, once signed in, the applicant's application. */
export default function ApplyPage() {
  const { t } = useTranslation();
  const { status } = useAuth();
  return (
    <div className="mx-auto max-w-3xl space-y-6 pb-10" data-testid="apply-page">
      <PageHeader title={t("apply.title")} icon={<Building2 />} />
      {status !== "signedIn" ? (
        <section className="kx-card space-y-4 overflow-hidden p-0" data-testid="apply-landing">
          <div className="space-y-3 bg-linear-to-br from-primary/10 via-ocean/5 to-transparent p-6">
            <h2 className="text-2xl leading-tight">{t("apply.landing.title")}</h2>
            <p className="text-muted-foreground">{t("apply.landing.body")}</p>
          </div>
          <ul className="space-y-2 px-6">{(["p1", "p2", "p3"] as const).map((k) => <li key={k} className="flex items-start gap-2 text-sm"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />{t(`apply.landing.${k}`)}</li>)}</ul>
          <div className="p-6 pt-2"><Button asChild size="lg"><Link to="/signin?returnTo=%2Fapply" data-testid="apply-signin">{t("apply.landing.signIn")}</Link></Button></div>
        </section>
      ) : <FeatureGate flag="kiorly.provider_applicant_portal"><Portal /></FeatureGate>}
    </div>
  );
}
