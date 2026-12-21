import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useAppearance, useEdit, useOpenDraft, type Draft, type ProductControls, type ProductKey } from "@/api/myWebsite";
import { FormField } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, selectCls, useErrorText } from "./shared";

const DEFAULT_CONTROLS: ProductControls = { acceptMode: "REQUEST", leadTimeMinutes: 60, maxAdvanceDays: 30, pickup: false, delivery: false, deliveryAreaRefs: [], paymentMethodRefs: [], cancellationRuleRef: null, promotionRefs: [], showPublishedReviews: false };

/** Everything here sends typed operations; the server rejects markup, scripts and anything outside the approved components. */
export function AppearanceCard({ siteId, draft, editable }: { siteId: string; draft: Draft | null; editable: boolean }) {
  const { t } = useTranslation(); const errText = useErrorText(); const q = useAppearance(siteId); const edit = useEdit(); const open = useOpenDraft();
  const [tpl, setTpl] = useState(""); const [pal, setPal] = useState(""); const [font, setFont] = useState(""); const [radius, setRadius] = useState("");
  const a = q.data;
  if (!a) return null;
  const save = () => {
    if (!draft) return;
    edit.mutate({ siteId, revisionId: draft.revisionId, expectedVersion: draft.version, ops: [{ op: "setTheme", ...(tpl && { templateId: tpl }), ...(pal && { paletteId: pal }), ...(font && { fontPairId: font }), ...(radius && { radius }) }] }, { onError: (e) => toast.error(errText(e)) });
  };
  return (
    <Card id="appearance" title={t("mw.appearance.heading")}>
      <p className="text-sm text-muted-foreground">{t("mw.appearance.hint")}</p>
      {!draft && editable && <Button type="button" variant="outline" onClick={() => open.mutate({ siteId }, { onError: (e) => toast.error(errText(e)) })}>{t("mw.publish.start")}</Button>}
      {draft && editable && (
        <div className="grid gap-2 sm:grid-cols-2">
          <FormField label={t("mw.appearance.template")}><select className={selectCls} value={tpl || a.theme?.templateId || ""} onChange={(e) => setTpl(e.target.value)} data-testid="mw-template">{a.templates.filter((x) => a.allowedTemplates.includes(x.id)).map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></FormField>
          <FormField label={t("mw.appearance.palette")}><select className={selectCls} value={pal} onChange={(e) => setPal(e.target.value)} data-testid="mw-palette"><option value="">-</option>{a.palettes.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></FormField>
          <FormField label={t("mw.appearance.font")}><select className={selectCls} value={font || a.theme?.fontPairId || ""} onChange={(e) => setFont(e.target.value)}>{a.fontPairs.map((x) => <option key={x.id} value={x.id}>{x.label}{x.arabic ? "" : ` (${t("mw.appearance.FONT_LACKS_ARABIC")})`}</option>)}</select></FormField>
          <FormField label={t("mw.appearance.radius")}><select className={selectCls} value={radius || a.theme?.radius || ""} onChange={(e) => setRadius(e.target.value)}>{a.radii.map((x) => <option key={x} value={x}>{x}</option>)}</select></FormField>
          <Button type="button" onClick={save} disabled={edit.isPending} data-testid="mw-appearance-save">{t("mw.appearance.save")}</Button>
        </div>
      )}
      {!draft && !editable && <p className="text-xs text-muted-foreground">{t("mw.appearance.needDraft")}</p>}
    </Card>
  );
}

export function PagesCard({ siteId, draft, editable }: { siteId: string; draft: Draft | null; editable: boolean }) {
  const { t, i18n } = useTranslation(); const errText = useErrorText(); const edit = useEdit();
  const [title, setTitle] = useState(""); const [body, setBody] = useState("");
  const lang = (["ar", "en", "fr", "es"] as const).includes(i18n.language as never) ? i18n.language : "en";
  const send = (ops: unknown[]) => draft && edit.mutate({ siteId, revisionId: draft.revisionId, expectedVersion: draft.version, ops }, { onError: (e) => toast.error(errText(e)), onSuccess: () => { setTitle(""); setBody(""); } });
  const pages = draft?.model.pages ?? [];
  return (
    <Card id="pages" title={t("mw.pages.heading")}>
      <p className="text-sm text-muted-foreground">{t("mw.pages.hint")}</p>
      {pages.length === 0 && <p className="text-sm text-muted-foreground">{t("mw.pages.none")}</p>}
      {pages.map((p) => (
        <div key={p.pageId} className="space-y-1 rounded border border-border p-2 text-sm">
          <div className="font-medium">{p.titleI18n[lang] ?? Object.values(p.titleI18n)[0]} <span className="text-xs text-muted-foreground">{t("mw.pages.sections", { count: p.sections.length })}</span></div>
          <ul>{p.sections.map((s) => <li key={s.sectionId} className="flex items-center justify-between gap-2"><span>{s.type}{s.titleI18n ? ` · ${s.titleI18n[lang] ?? Object.values(s.titleI18n)[0]}` : ""}</span>{editable && <Button type="button" size="sm" variant="ghost" onClick={() => send([{ op: "removeSection", pageId: p.pageId, sectionId: s.sectionId }])}>{t("mw.pages.remove")}</Button>}</li>)}</ul>
        </div>
      ))}
      {editable && draft && pages[0] && (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); send([{ op: "upsertSection", pageId: pages[0].pageId, section: { type: "TEXT", titleI18n: { [lang]: title }, bodyI18n: { [lang]: body } } }]); }}>
          <FormField label={t("mw.pages.addTitle")}><Input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} data-testid="mw-section-title" /></FormField>
          <FormField label={t("mw.pages.addBody")}><Input value={body} maxLength={4000} onChange={(e) => setBody(e.target.value)} data-testid="mw-section-body" /></FormField>
          <Button type="submit" variant="outline" disabled={!title.trim() || !body.trim() || edit.isPending}>{t("mw.pages.add")}</Button>
        </form>
      )}
    </Card>
  );
}

export function ControlsCard({ siteId, draft, editable }: { siteId: string; draft: Draft | null; editable: boolean }) {
  const { t } = useTranslation(); const errText = useErrorText(); const edit = useEdit();
  const products = (draft?.model.products ?? []).filter((p) => p.enabled).map((p) => p.product);
  const [product, setProduct] = useState<ProductKey | "">("");
  const prod = (product || products[0]) as ProductKey | undefined;
  const cur = (prod && draft?.model.controls?.[prod]) || DEFAULT_CONTROLS;
  const [local, setLocal] = useState<Partial<ProductControls>>({});
  if (!draft || !prod) return null;
  const v = { ...cur, ...local };
  const save = () => edit.mutate({ siteId, revisionId: draft.revisionId, expectedVersion: draft.version, ops: [{ op: "setControls", product: prod, controls: v }] }, { onError: (e) => toast.error(errText(e)), onSuccess: () => setLocal({}) });
  const deliveryOk = prod === "PHARMACY" || prod === "LAB" || prod === "NURSING";
  return (
    <Card id="controls" title={t("mw.controls.heading")}>
      <div className="grid gap-2 sm:grid-cols-2">
        {products.length > 1 && <FormField label={t("mw.controls.product")}><select className={selectCls} value={prod} onChange={(e) => { setProduct(e.target.value as ProductKey); setLocal({}); }}>{products.map((p) => <option key={p} value={p}>{t(`mw.product.${p}`)}</option>)}</select></FormField>}
        <FormField label={t("mw.controls.acceptMode")}><select className={selectCls} value={v.acceptMode} disabled={!editable} onChange={(e) => setLocal({ ...local, acceptMode: e.target.value as ProductControls["acceptMode"] })} data-testid="mw-accept">{(["INSTANT", "REQUEST"] as const).map((m) => <option key={m} value={m}>{t(`mw.controls.${m}`)}</option>)}</select></FormField>
        <FormField label={t("mw.controls.leadTime")}><Input type="number" min={0} value={v.leadTimeMinutes} disabled={!editable} onChange={(e) => setLocal({ ...local, leadTimeMinutes: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} data-testid="mw-lead" /></FormField>
        <FormField label={t("mw.controls.maxAdvance")}><Input type="number" min={0} value={v.maxAdvanceDays} disabled={!editable} onChange={(e) => setLocal({ ...local, maxAdvanceDays: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} /></FormField>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.pickup} disabled={!editable} onChange={(e) => setLocal({ ...local, pickup: e.target.checked })} />{t("mw.controls.pickup")}</label>
        {deliveryOk && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.delivery} disabled={!editable} onChange={(e) => setLocal({ ...local, delivery: e.target.checked })} />{t("mw.controls.delivery")}</label>}
      </div>
      <p className="text-xs text-muted-foreground">{t("mw.controls.note")}</p>
      {editable && <Button type="button" onClick={save} disabled={edit.isPending} data-testid="mw-controls-save">{t("mw.controls.save")}</Button>}
    </Card>
  );
}
