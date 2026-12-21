import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { ApiError } from "@/api/errors";
import { useAppearance, useLaunchAbandon, useOfferings, useLaunchAssist, useLaunchRuns, useLaunchStart, useLaunchStep, type Blocker, type LaunchView, type ProductKey } from "@/api/myWebsite";
import { Stepper } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { BlockerList, Card, selectCls, useErrorText } from "./shared";

const PRODUCTS: ProductKey[] = ["CLINIC", "PHARMACY", "LAB", "DENTAL", "RADIOLOGY", "NURSING"];
const secs = (ms: number) => Math.round(ms / 1000);

/** Five-step quick launch. Timing is stamped by the server; the page only shows it. Offerings come from the product: the page never invents one. */
export function LaunchCard({ siteId, defaultProduct }: { siteId: string; defaultProduct?: ProductKey }) {
  const { t, i18n } = useTranslation(); const errText = useErrorText();
  const start = useLaunchStart(); const stepM = useLaunchStep(); const assist = useLaunchAssist(); const abandon = useLaunchAbandon();
  const app = useAppearance(siteId); const runs = useLaunchRuns(siteId);
  const [product, setProduct] = useState<ProductKey>(defaultProduct ?? "CLINIC");
  const [view, setView] = useState<LaunchView | null>(null);
  const off = useOfferings(siteId, view?.run.product ?? "");
  const offerings = (off.data?.offerings ?? []).map((o) => ({ ref: o.ref, label: o.label[i18n.language] ?? Object.values(o.label)[0] ?? o.ref }));
  const [blockers, setBlockers] = useState<Blocker[]>([]);
  const [palette, setPalette] = useState(""); const [template, setTemplate] = useState(""); const [picked, setPicked] = useState<string[]>([]); const [confirmed, setConfirmed] = useState(false);
  const step = view?.currentStep ?? null; const idx = step ? view!.steps.indexOf(step) : 5;
  const run = (input: Record<string, unknown> = {}) => {
    if (!view || !step) return; setBlockers([]);
    stepM.mutate({ siteId, runId: view.run.runId, step, input }, {
      onSuccess: (v) => setView({ ...v, preview: v.preview ?? view.preview }),
      onError: (e) => { const b = e instanceof ApiError ? (e.details?.blockers as Blocker[] | undefined) : undefined; if (b?.length) setBlockers(b); else toast.error(errText(e)); },
    });
  };
  if (!view) {
    const s = runs.data?.summary;
    return (
      <Card id="launch" title={t("mw.launch.heading")}>
        <p className="text-sm text-muted-foreground">{t("mw.launch.hint")}</p>
        <label className="block space-y-1 text-sm"><span>{t("mw.launch.product")}</span>
          <select className={selectCls} value={product} onChange={(e) => setProduct(e.target.value as ProductKey)} data-testid="mw-launch-product">{PRODUCTS.map((p) => <option key={p} value={p}>{t(`mw.product.${p}`)}</option>)}</select></label>
        <Button type="button" disabled={start.isPending} onClick={() => start.mutate({ siteId, product, cohort: "STAFF" }, { onSuccess: setView, onError: (e) => toast.error(errText(e)) })} data-testid="mw-launch-start">{t("mw.launch.start")}</Button>
        {s && s.published > 0 && <p className="text-xs text-muted-foreground">{t("mw.launch.summary", { published: s.published, within: s.withinTarget, note: s.note })}</p>}
      </Card>
    );
  }
  const r = view.report;
  if (view.run.state === "PUBLISHED") return <Card id="launch" title={t("mw.launch.heading")}><p className="text-sm font-medium" data-testid="mw-launch-done">{t("mw.launch.done")}</p><p className="text-sm text-muted-foreground" data-testid="mw-launch-timing">{t("mw.launch.elapsed", { s: secs(r.elapsedMs), a: secs(r.activeMs) })} · {r.withinTarget ? t("mw.launch.within") : t("mw.launch.over")}</p></Card>;
  if (view.run.state === "ABANDONED") return null;
  return (
    <Card id="launch" title={t("mw.launch.heading")}>
      <Stepper steps={view.steps.map((s) => t(`mw.launch.steps.${s}`))} current={Math.min(idx, 4)} label={t("mw.launch.heading")} />
      <h3 className="text-sm font-medium" data-testid="mw-launch-step">{t("mw.launch.step", { n: idx + 1 })}: {step ? t(`mw.launch.steps.${step}`) : ""}</h3>
      {step === "BRAND" && app.data && (
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="space-y-1 text-sm"><span>{t("mw.launch.template")}</span><select className={selectCls} value={template} onChange={(e) => setTemplate(e.target.value)}><option value="">-</option>{app.data.templates.filter((x) => app.data!.allowedTemplates.includes(x.id)).map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></label>
          <label className="space-y-1 text-sm"><span>{t("mw.launch.palette")}</span><select className={selectCls} value={palette} onChange={(e) => setPalette(e.target.value)}><option value="">-</option>{app.data.palettes.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></label>
        </div>
      )}
      {step === "OFFERINGS" && (offerings?.length ? <fieldset className="space-y-1"><legend className="text-sm">{t("mw.launch.offerings")}</legend>{offerings.map((o) => <label key={o.ref} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={picked.includes(o.ref)} onChange={(e) => setPicked(e.target.checked ? [...picked, o.ref] : picked.filter((x) => x !== o.ref))} />{o.label}</label>)}</fieldset> : <p className="text-sm text-muted-foreground">{t("mw.launch.noOfferings")}</p>)}
      {step === "URL" && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} data-testid="mw-launch-confirm" />{t("mw.launch.confirmUrl")}</label>}
      {step === "PREVIEW_PUBLISH" && view.preview && <a className="text-sm underline" href={view.preview.path} target="_blank" rel="noreferrer noopener" data-testid="mw-launch-preview">{t("mw.launch.preview")}</a>}
      {blockers.length > 0 && <BlockerList blockers={blockers} />}
      <div className="flex flex-wrap gap-2">
        {step === "PREVIEW_PUBLISH" ? (<>
          {!view.preview && <Button type="button" variant="outline" disabled={stepM.isPending} onClick={() => run()} data-testid="mw-launch-previewbtn">{t("mw.launch.preview")}</Button>}
          <Button type="button" disabled={stepM.isPending || !view.preview} onClick={() => run({ publish: true })} data-testid="mw-launch-publish">{t("mw.launch.publish")}</Button>
        </>) : <Button type="button" disabled={stepM.isPending} onClick={() => run(step === "BRAND" ? { templateId: template || undefined, paletteId: palette || undefined } : step === "OFFERINGS" ? { refs: picked } : step === "URL" ? { confirm: confirmed } : {})} data-testid="mw-launch-next">{t("mw.launch.next")}</Button>}
        <Button type="button" variant="ghost" onClick={() => assist.mutate({ siteId, runId: view.run.runId })}>{t("mw.launch.help")}</Button>
        <Button type="button" variant="ghost" onClick={() => abandon.mutate({ siteId, runId: view.run.runId }, { onSuccess: () => setView(null) })}>{t("mw.launch.abandon")}</Button>
      </div>
      <p className="text-xs text-muted-foreground">{t("mw.launch.elapsed", { s: secs(r.elapsedMs), a: secs(r.activeMs) })}</p>
    </Card>
  );
}
