import type { ReactNode, SelectHTMLAttributes } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "@/api/errors";
import type { Sla } from "@/api/providerOps";
import { StatusChip, type Tone } from "@/components/kit";
import { cn } from "@/lib/utils";

export const priorityTone = (p: string): Tone => (p === "P1" ? "danger" : p === "P2" ? "warning" : p === "P3" ? "info" : "neutral");
export const caseTone = (s: string): Tone => (s === "RESOLVED" ? "success" : s === "CANCELLED" ? "neutral" : s === "AWAITING_APPROVAL" ? "warning" : s === "WAITING_PROVIDER" ? "info" : "brand");
export const runTone = (s: string): Tone => (s === "SUCCEEDED" || s === "DONE" || s === "COMPLETED" || s === "SUBMITTED" || s === "APPROVED" ? "success" : s === "COMPENSATED" || s === "SKIPPED" ? "neutral" : s.startsWith("FAILED") || s === "COMPENSATING" || s === "REJECTED" || s === "PARTIAL" ? "danger" : "warning");
export const riskTone = (r: string): Tone => (r === "BLOCK" || r === "HIGH" ? "danger" : r === "MEDIUM" ? "warning" : "neutral");

/** Codes stay codes on the wire; the console says them in words where it knows them and shows the code otherwise (never hides it). */
export function Code({ ns, code }: { ns: string; code: string }) {
  const { t } = useTranslation();
  const [head, ...rest] = code.split(":");
  const label = t(`pops.${ns}.${head}`, { defaultValue: "" });
  return label ? <span>{label}{rest.length ? <span className="font-mono text-xs" dir="ltr"> {rest.join(":")}</span> : null}</span> : <span className="font-mono text-xs" dir="ltr">{code}</span>;
}

export function SlaBadge({ sla }: { sla: Sla }) {
  const { t } = useTranslation();
  if (sla.paused) return <StatusChip tone="info" data-testid="sla-paused">{t("pops.sla.paused")}</StatusChip>;
  if (sla.breached) return <StatusChip tone="danger" data-testid="sla-breached">{t("pops.sla.breached")}</StatusChip>;
  const m = sla.minutesLeft ?? 0;
  const text = m >= 1440 ? t("pops.sla.days", { count: Math.floor(m / 1440) }) : m >= 60 ? t("pops.sla.hours", { count: Math.floor(m / 60) }) : t("pops.sla.minutes", { count: Math.max(m, 0) });
  return <StatusChip tone={m < 120 ? "warning" : "neutral"} data-testid="sla-left">{text}</StatusChip>;
}

export function OpsError({ error }: { error: unknown }) {
  const { t } = useTranslation();
  if (!error) return null;
  const code = error instanceof ApiError ? error.code : "ERROR";
  return <p role="alert" className="text-sm text-destructive" data-testid="ops-error">{t(`pops.errors.${code}`, { defaultValue: t("pops.errors.generic", { code }) })}</p>;
}

export function NativeSelect({ label, id, children, className, ...rest }: { label: string; id: string; children: ReactNode } & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className={cn("grid gap-1", className)}>
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">{label}</label>
      <select id={id} className="h-10 min-w-0 rounded-md border border-input bg-background px-3 text-sm" {...rest}>{children}</select>
    </div>
  );
}

export const when = (iso: string | null | undefined, lang: string) => (iso ? new Date(iso).toLocaleString(lang === "ar" ? "ar-EG" : "en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Cairo" }) : "-");

/** Reads a chosen file as base64 for the roster upload (the API quarantines and scans it). */
export function fileToBase64(f: File): Promise<string> {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] ?? ""); r.onerror = () => rej(r.error); r.readAsDataURL(f); });
}
