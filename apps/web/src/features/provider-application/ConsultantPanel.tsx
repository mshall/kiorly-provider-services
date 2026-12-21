import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ListChecks, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CardSkeleton } from "@/components/states";
import { StatusBanner, StatusChip } from "@/components/kit";
import { useConsultant, useDecideProposal, type ChecklistItem, type StepKey } from "./api";

const labelOf = (t: (k: string) => string, i: ChecklistItem) => ("key" in i ? t(i.kind === "UPLOAD" || i.kind === "REPLACE" ? `apply.doc.${i.key}` : `apply.q.${i.key}`) : "");
const stepOf = (i: ChecklistItem): StepKey | null => (i.kind === "ANSWER" || i.kind === "FIX_ANSWER" ? i.step : i.kind === "UPLOAD" || i.kind === "REPLACE" ? "DOCUMENTS" : i.kind === "SUBMIT" ? "REVIEW" : i.kind === "CHOOSE_SETUP" ? "SETUP" : null);

/**
 * OB-35: the next steps. With the consultant flag OFF (default) the deterministic checklist; ON, the applicant may also ask, and a suggestion changes
 * nothing until they press "Use this". Decisions on documents and licences always stay with Kiorly people.
 */
export function ConsultantPanel({ draftId, version, assistId, onGo }: { draftId: string; version: number; assistId?: string; onGo: (s: StepKey) => void }) {
  const { t } = useTranslation();
  const { q, ask } = useConsultant(draftId, version, assistId);
  const decide = useDecideProposal(draftId);
  const [msg, setMsg] = useState("");
  if (q.isLoading) return <CardSkeleton rows={1} />;
  if (!q.data) return null;
  const a = ask.data ?? q.data;
  const ai = a.source === "AI" || (q.data.source === "AI");
  return (
    <section className="kx-card space-y-3 p-5 sm:p-6" aria-labelledby="next-title" data-testid="consultant">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="next-title" className="flex items-center gap-2 text-lg font-semibold"><ListChecks className="h-5 w-5 text-primary" aria-hidden="true" />{t("apply.consultant.title")}</h2>
        {ai && <StatusChip tone="brand" dot={false}><Sparkles className="h-3 w-3" aria-hidden="true" />{t("apply.consultant.aiBadge")}</StatusChip>}
      </div>
      <p className="text-sm text-muted-foreground">{t("apply.consultant.hint")}</p>
      <ol className="space-y-1.5" data-testid="checklist">
        {a.checklist.map((i, n) => { const s = stepOf(i); const text = t(`apply.consultant.item.${i.kind}`, { label: labelOf(t, i), status: i.kind === "WAIT" ? t(`apply.appStatus.${i.status}`) : "" }); return (
          <li key={n} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm">
            <span>{text}</span>{s && <Button variant="ghost" size="sm" className="h-11 shrink-0" onClick={() => onGo(s)}>{t("apply.common.next")}</Button>}
          </li>
        ); })}
      </ol>
      {a.refused && <StatusBanner tone="neutral" role="status"><p>{t("apply.consultant.refused")}</p></StatusBanner>}
      {a.reply && <p className="rounded-lg bg-muted/60 p-3 text-sm" aria-live="polite" data-testid="consultant-reply">{t(`apply.${a.reply.key}`)}</p>}
      {a.proposals.map((p) => (
        <div key={p.proposalId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/40 p-3 text-sm" data-testid="proposal">
          <span><b>{t("apply.consultant.suggestion")}</b> · {t(`apply.q.${p.key}`)}: <bdi>{p.value}</bdi></span>
          {!assistId && <span className="flex gap-2"><Button size="sm" className="h-11" onClick={() => decide.mutate({ proposalId: p.proposalId, apply: true })} data-testid="proposal-apply">{t("apply.consultant.apply")}</Button><Button size="sm" variant="ghost" className="h-11" onClick={() => decide.mutate({ proposalId: p.proposalId, apply: false })}>{t("apply.consultant.discard")}</Button></span>}
        </div>
      ))}
      {ai && !assistId && (
        <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (msg.trim()) ask.mutate(msg.trim(), { onSuccess: () => setMsg("") }); }}>
          <label htmlFor="consultant-ask" className="sr-only">{t("apply.consultant.ask")}</label>
          <input id="consultant-ask" value={msg} onChange={(e) => setMsg(e.target.value.slice(0, 500))} placeholder={t("apply.consultant.ask")} className="h-11 min-w-0 flex-1 rounded-lg border bg-background px-3" aria-describedby="consultant-ai-hint" />
          <Button type="submit" disabled={!msg.trim() || ask.isPending}>{t("apply.consultant.send")}</Button>
          <p id="consultant-ai-hint" className="w-full text-xs text-muted-foreground">{t("apply.consultant.aiHint")}</p>
        </form>
      )}
    </section>
  );
}
