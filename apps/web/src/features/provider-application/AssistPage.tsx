import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LifeBuoy, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CardSkeleton, ErrorState } from "@/components/states";
import { PageHeader, StatusBanner } from "@/components/kit";
import { formatDateTime } from "@/lib/format";
import { useAssistedDraft, useMyAssists, useRedeem } from "./api";
import { ApplicationWorkspace } from "./ApplyPage";
import { errText } from "./parts";

function Assisted({ draftId, assistId }: { draftId: string; assistId: string }) {
  const q = useAssistedDraft(draftId, assistId);
  if (q.isLoading) return <CardSkeleton rows={3} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <ApplicationWorkspace d={q.data!} assistId={assistId} />;
}

/** `/apply/assist`: Kiorly support redeems an applicant's help code and helps as themselves (never as the applicant). */
export default function AssistPage() {
  const { t, i18n } = useTranslation();
  const redeem = useRedeem();
  const mine = useMyAssists();
  const [code, setCode] = useState("");
  const [open, setOpen] = useState<{ draftId: string; assistId: string } | null>(null);
  return (
    <div className="mx-auto max-w-3xl space-y-6 pb-10" data-testid="assist-page">
      <PageHeader title={t("apply.staff.title")} hint={t("apply.staff.hint")} icon={<LifeBuoy />} />
      {open ? <Assisted {...open} /> : (<>
        <form className="kx-card flex flex-wrap items-end gap-3 p-5" onSubmit={(e) => { e.preventDefault(); redeem.mutate(code, { onSuccess: (g) => { setOpen({ draftId: g.draftId, assistId: g.assistId }); void mine.refetch(); } }); }}>
          <div className="space-y-1.5"><label htmlFor="assist-code" className="text-sm font-medium">{t("apply.staff.code")}</label>
            <input id="assist-code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={8} autoComplete="off" dir="ltr" className="kx-label-num h-11 w-44 rounded-lg border bg-background px-3 text-lg tracking-[0.25em]" data-testid="assist-code-input" /></div>
          <Button type="submit" size="lg" disabled={code.length !== 8 || redeem.isPending} data-testid="assist-redeem">{t("apply.staff.redeem")}</Button>
          {redeem.error && <StatusBanner tone="danger" icon={<TriangleAlert />} role="alert" className="w-full"><p>{errText(t, redeem.error)}</p></StatusBanner>}
        </form>
        {!!mine.data?.length && (
          <section className="kx-card space-y-2 p-5"><h2 className="text-lg font-semibold">{t("apply.staff.helping")}</h2>
            <ul className="divide-y">{mine.data.map((g) => <li key={g.assistId} className="flex items-center justify-between gap-3 py-3 text-sm"><span className="kx-label-num" dir="ltr">{g.draftId}</span><span className="text-muted-foreground">{formatDateTime(g.expiresAt, i18n.language)}</span><Button size="sm" className="h-11" onClick={() => setOpen({ draftId: g.draftId, assistId: g.assistId })}>{t("apply.staff.open")}</Button></li>)}</ul>
          </section>
        )}
      </>)}
    </div>
  );
}
