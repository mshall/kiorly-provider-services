import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { ApiError } from "@/api/errors";
import { StatusChip, type Tone } from "@/components/kit";
import { Button } from "@/components/ui/button";
import type { Binding, DomainState } from "@/api/websiteDomains";

export const STATE_TONE: Record<DomainState, Tone> = {
  REQUESTED: "neutral", PENDING_PROOF: "warning", PENDING_ROUTING: "warning", TLS_PENDING: "info", READY: "info", ACTIVE: "success", DEGRADED: "warning", SUSPENDED: "danger", DETACHED: "neutral", QUARANTINED: "danger",
};

export function StateChip({ state }: { state: DomainState }) {
  const { t } = useTranslation();
  return <StatusChip tone={STATE_TONE[state] ?? "neutral"}>{t(`sd.state.${state}`, state)}</StatusChip>;
}

/** Maps a failed call to one plain sentence. The server's code decides; nothing from the response body is shown raw. */
export function useErrorText() {
  const { t } = useTranslation();
  return (e: unknown) => (e instanceof ApiError && t(`sd.err.${e.code}`, { defaultValue: "" })) || t("sd.err.default");
}

export function Section({ title, children, testId, actions }: { title: string; children: ReactNode; testId?: string; actions?: ReactNode }) {
  return (
    <section className="kx-card space-y-3 p-4 sm:p-5" aria-label={title} data-testid={testId}>
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-base font-semibold">{title}</h2>{actions}</div>
      {children}
    </section>
  );
}

/** A DNS value the owner must copy exactly: always left-to-right, selectable, with a copy button. */
export function CopyValue({ value, label }: { value: string; label: string }) {
  const { t } = useTranslation();
  const [done, setDone] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(value); setDone(true); toast.success(t("sd.site.copied")); setTimeout(() => setDone(false), 1500); } catch { toast.error(t("sd.err.default")); }
  };
  return (
    <span className="flex min-w-0 items-center gap-2">
      <code dir="ltr" className="min-w-0 flex-1 select-all break-all rounded bg-muted px-2 py-1 text-xs text-start">{value}</code>
      <Button type="button" size="sm" variant="outline" onClick={() => void copy()} aria-label={`${t("sd.wizard.copy")}: ${label}`}><Copy className="h-4 w-4" aria-hidden="true" /><span className="sr-only sm:not-sr-only">{done ? "✓" : t("sd.wizard.copy")}</span></Button>
    </span>
  );
}

export const hostUrl = (b: Pick<Binding, "host">) => `https://${b.host}`;
export const primaryOf = (bindings: Binding[]) => bindings.find((b) => b.isPrimary && (b.state === "ACTIVE" || b.state === "DEGRADED")) ?? bindings.find((b) => b.origin === "INCLUDED" && b.state !== "DETACHED") ?? null;
