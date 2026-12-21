import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, CheckCircle2, CircleDashed, Eye, FileUp, Loader2, ShieldCheck, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusBanner, StatusChip, type Tone } from "@/components/kit";
import { ApiError } from "@/api/errors";
import { cn } from "@/lib/utils";
import { documentUrl, fileToBase64, MAX_BYTES, useSave, useUpload, type Draft, type Question, type StepKey } from "./api";

export const errText = (t: (k: string) => string, e: unknown) => t(`apply.err.${e instanceof ApiError && e.code ? e.code : "generic"}`);

/** Step bar with the percentage and the remaining steps (announced politely; the bar is a real progressbar). */
export function ProgressHeader({ d, current, onStep }: { d: Draft; current: StepKey; onStep: (s: StepKey) => void }) {
  const { t } = useTranslation();
  const left = d.progress.remaining.length;
  return (
    <div className="kx-card space-y-3 p-4 sm:p-5" data-testid="apply-progress">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="font-semibold">{t("apply.progress.percent", { percent: d.progress.percent })}</span>
        <span className="text-muted-foreground" aria-live="polite">{t("apply.progress.remaining", { count: left })}</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label={t("apply.progress.label")} aria-valuenow={d.progress.percent} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full rounded-full bg-linear-to-r from-primary to-ocean transition-[width] duration-500" style={{ width: `${d.progress.percent}%` }} />
      </div>
      <ol className="relative flex gap-1.5 overflow-x-auto pb-1" aria-label={t("apply.progress.label")}>
        {d.progress.steps.map((s, i) => (
          <li key={s.key} className="shrink-0">
            <button type="button" onClick={() => onStep(s.key)} disabled={s.key === "ACCOUNT"} aria-current={current === s.key ? "step" : undefined} data-testid={`step-${s.key}`}
              className={cn("inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                current === s.key ? "border-primary bg-primary text-primary-foreground" : s.done ? "border-success/40 bg-success-soft text-foreground" : "bg-card text-muted-foreground hover:border-primary/60")}>
              {s.done ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <span className="kx-label-num" aria-hidden="true">{i + 1}</span>}
              {t(`apply.step.${s.key}`)}
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Autosaving question form: saves 700 ms after the last change, shows "Saving / Saved / Not saved" and field errors from the server. */
export function QuestionForm({ d, section, assistId }: { d: Draft; section: Question["section"]; assistId?: string }) {
  const { t } = useTranslation();
  const save = useSave(d.draftId, assistId);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(d.answers).map(([k, v]) => [k, String(v)])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [state, setState] = useState<"idle" | "saving" | "saved" | "failed" | "conflict">("idle");
  const pending = useRef<Record<string, string>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const version = useRef(d.version);
  useEffect(() => { version.current = d.version; }, [d.version]); // the latest server version for the next compare-and-set
  const qs = d.plan.questions.filter((q) => q.section === section);

  const inflight = useRef(false);
  /** One save at a time (compare-and-set on the latest version); invalid fields are shown and the valid ones in the same batch are saved again on their own. */
  const flush = () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (inflight.current) { timer.current = setTimeout(flush, 250); return; }
    const answers = pending.current; pending.current = {};
    if (!Object.keys(answers).length) return;
    inflight.current = true; setState("saving");
    save.mutate({ version: version.current, answers }, {
      onSuccess: (dd) => { version.current = dd.version; setState("saved"); setErrors((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !(k in answers)))); },
      onError: (e) => {
        if (e instanceof ApiError && e.code === "VERSION_CONFLICT") {
          const fresh = (e.details?.draft as { version?: number } | undefined)?.version;
          if (typeof fresh === "number") version.current = fresh;
          pending.current = { ...answers, ...pending.current }; setState("conflict"); timer.current = setTimeout(flush, 250); return;
        }
        const list = ((e instanceof ApiError ? e.details?.errors : undefined) ?? []) as { key: string; code: string }[];
        setErrors((cur) => ({ ...cur, ...Object.fromEntries(list.map((x) => [x.key, x.code])) }));
        const bad = new Set(list.map((x) => x.key));
        const good = Object.fromEntries(Object.entries(answers).filter(([k]) => !bad.has(k)));
        setState("failed");
        if (list.length && Object.keys(good).length) { pending.current = { ...good, ...pending.current }; timer.current = setTimeout(flush, 50); }
      },
      onSettled: () => { inflight.current = false; },
    });
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const change = (k: string, v: string) => {
    setValues((c) => ({ ...c, [k]: v })); pending.current[k] = v;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 700);
  };

  return (
    <section className="kx-card space-y-4 p-5 sm:p-6" aria-labelledby={`sec-${section}`} data-testid={`questions-${section}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div><h2 id={`sec-${section}`} className="text-lg font-semibold">{t(`apply.section.${section}`)}</h2><p className="text-sm text-muted-foreground">{t(`apply.section.${section}_hint`)}</p></div>
        <p className="text-xs text-muted-foreground" aria-live="polite" data-testid="save-state">{state === "saving" ? t("apply.save.saving") : state === "saved" ? t("apply.save.saved") : state === "failed" ? t("apply.save.failed") : state === "conflict" ? t("apply.save.conflict") : ""}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {qs.map((q) => {
          const id = `q-${q.key}`; const err = errors[q.key];
          const common = { id, "aria-invalid": err ? true : undefined, "aria-describedby": err ? `${id}-err` : undefined, disabled: !d.editable, "data-testid": id,
            className: cn("h-11 w-full rounded-lg border bg-background px-3 text-base outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60", err && "border-destructive") };
          return (
            <div key={q.key} className="space-y-1.5">
              <label htmlFor={id} className="text-sm font-medium">{t(`apply.q.${q.key}`)}{q.required ? <span className="text-destructive" aria-hidden="true"> *</span> : <span className="text-muted-foreground"> ({t("apply.common.optional")})</span>}</label>
              {q.type === "select" ? (
                <select {...common} value={values[q.key] ?? ""} onChange={(e) => { change(q.key, e.target.value); }} onBlur={flush} required={q.required}>
                  <option value="">{t("apply.common.choose")}</option>
                  {q.options!.map((o) => <option key={o} value={o}>{t(q.key === "governorate" ? `apply.gov.${o}` : `apply.opt.${o}`)}</option>)}
                </select>
              ) : (
                <input {...common} type={q.type === "date" ? "date" : q.type === "number" ? "number" : "text"} inputMode={q.type === "number" ? "numeric" : undefined} dir={q.key.endsWith("_ar") ? "rtl" : q.key.endsWith("_en") || q.type !== "text" ? "ltr" : "auto"}
                  value={values[q.key] ?? ""} maxLength={q.maxLength} min={q.type === "number" ? q.min : undefined} max={q.type === "number" ? q.max : undefined} required={q.required}
                  onChange={(e) => change(q.key, e.target.value)} onBlur={flush} />
              )}
              {err && <p id={`${id}-err`} className="text-sm text-destructive" role="alert">{t(`apply.err.${err}`)}</p>}
            </div>
          );
        })}
      </div>
    </section>
  );
}

const DOC_TONE: Record<string, Tone> = { MISSING: "neutral", UPLOADED: "info", IN_REVIEW: "info", ACCEPTED: "success", NEEDS_REPLACEMENT: "warning", EXPIRED: "danger" };

/** One document row: state, upload or replace (client checks size first; the server sniffs, scans and decides). */
function DocumentRow({ d, doc, assistId }: { d: Draft; doc: Draft["documents"][number]; assistId?: string }) {
  const { t } = useTranslation();
  const up = useUpload(d.draftId, assistId);
  const input = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const pick = async (f?: File) => {
    if (!f) return; setErr(null);
    if (f.size > MAX_BYTES) { setErr(t("apply.err.FILE_TOO_LARGE")); return; }
    up.mutate({ taskKey: doc.key, fileName: f.name, mimeType: f.type || "application/octet-stream", contentBase64: await fileToBase64(f) }, { onError: (e) => setErr(errText(t, e)) });
    if (input.current) input.current.value = "";
  };
  const id = `doc-${doc.key}`;
  return (
    <li className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between" data-testid={id}>
      <div className="min-w-0 space-y-1">
        <p className="font-medium">{t(`apply.doc.${doc.key}`)} {doc.required && <span className="text-xs text-muted-foreground">· {t("apply.documents.requiredMark")}</span>}</p>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <StatusChip tone={DOC_TONE[doc.state] ?? "neutral"} data-testid={`${id}-state`}>{t(`apply.docState.${doc.state}`)}</StatusChip>
          {doc.file && <span className="truncate text-muted-foreground"><bdi>{doc.file.name}</bdi></span>}
          {doc.file?.byAssistant && <span className="text-muted-foreground">· {t("apply.documents.byAssistant")}</span>}
          {doc.evidenceOnly && <span className="text-muted-foreground">· {t("apply.documents.evidenceOnly")}</span>}
        </div>
        {err && <p className="text-sm text-destructive" role="alert" data-testid={`${id}-error`}>{err}</p>}
      </div>
      <div className="flex shrink-0 gap-2">
        {doc.file && <Button asChild variant="ghost" size="sm" className="h-11"><a href={documentUrl(d.draftId, doc.file.id)} target="_blank" rel="noreferrer"><Eye className="h-4 w-4" aria-hidden="true" />{t("apply.documents.view")}</a></Button>}
        {doc.canUpload && (
          <>
            <input ref={input} id={`${id}-file`} type="file" accept="application/pdf,image/jpeg,image/png,image/heic,image/heif,.pdf,.jpg,.jpeg,.png,.heic" className="sr-only" tabIndex={-1} aria-label={`${doc.file ? t("apply.documents.replace") : t("apply.documents.upload")}: ${t(`apply.doc.${doc.key}`)}`} onChange={(e) => void pick(e.target.files?.[0])} data-testid={`${id}-input`} />
            <Button variant={doc.file ? "outline" : "default"} size="sm" className="h-11" disabled={up.isPending} onClick={() => input.current?.click()} aria-label={`${doc.file ? t("apply.documents.replace") : t("apply.documents.upload")}: ${t(`apply.doc.${doc.key}`)}`}>
              {up.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <FileUp className="h-4 w-4" aria-hidden="true" />}{up.isPending ? t("apply.documents.uploading") : doc.file ? t("apply.documents.replace") : t("apply.documents.upload")}
            </Button>
          </>
        )}
      </div>
    </li>
  );
}

export function DocumentsStep({ d, assistId }: { d: Draft; assistId?: string }) {
  const { t } = useTranslation();
  return (
    <section className="kx-card space-y-2 p-5 sm:p-6" aria-labelledby="docs-title" data-testid="documents">
      <h2 id="docs-title" className="text-lg font-semibold">{t("apply.documents.title")}</h2>
      <p className="flex items-start gap-1.5 text-sm text-muted-foreground"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />{t("apply.documents.hint")}</p>
      <ul className="divide-y">{d.documents.map((doc) => <DocumentRow key={doc.key} d={d} doc={doc} assistId={assistId} />)}</ul>
    </section>
  );
}

const CRED_ICON = { CONFIRMED: CheckCircle2, CHECKING: Loader2, WAITING: CircleDashed, NOT_CONFIRMED: TriangleAlert, LAPSED: TriangleAlert } as const;
export function CredentialChecks({ d }: { d: Draft }) {
  const { t } = useTranslation();
  if (!d.credentials.length) return null;
  return (
    <section className="kx-card space-y-2 p-5 sm:p-6" aria-labelledby="checks-title" data-testid="credential-checks">
      <h2 id="checks-title" className="text-lg font-semibold">{t("apply.status.checks")}</h2>
      <p className="text-sm text-muted-foreground">{t("apply.status.checksHint")}</p>
      <ul className="divide-y">
        {d.credentials.map((c) => { const I = CRED_ICON[c.state]; return (
          <li key={c.key} className="flex items-center justify-between gap-3 py-3 text-sm">
            <span>{t(`apply.cred.${c.key}`)}</span>
            <span className="inline-flex items-center gap-1.5 text-muted-foreground"><I className={cn("h-4 w-4", c.state === "CONFIRMED" && "text-success", c.state === "NOT_CONFIRMED" && "text-warning")} aria-hidden="true" />{t(`apply.credState.${c.state}`)}</span>
          </li>
        ); })}
      </ul>
    </section>
  );
}

export function FixtureNote({ d }: { d: Draft }) {
  const { t } = useTranslation();
  return d.application && d.application.verificationMode !== "PRODUCTION" ? <StatusBanner tone="neutral" icon={<ShieldCheck />} data-testid="fixture-note"><p>{t("apply.status.fixture")}</p></StatusBanner> : null;
}
