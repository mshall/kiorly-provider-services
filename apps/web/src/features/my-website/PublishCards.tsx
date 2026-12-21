import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useAccess, useDiscard, useGrant, useHistory, usePolicy, usePreviewLink, usePublish, useReview, useRevoke, useRollback, useSubmit, useUnpublish, type Draft, type Overview, type SiteRole } from "@/api/myWebsite";
import { FormField } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatDateTime } from "@/lib/format";
import { Card, canPublish, canReview, selectCls, useErrorText } from "./shared";

export function PublishCard({ siteId, o, draft, roles }: { siteId: string; o: Overview; draft: Draft | null; roles: readonly SiteRole[] }) {
  const { t } = useTranslation(); const errText = useErrorText();
  const publish = usePublish(); const submit = useSubmit(); const review = useReview(); const discard = useDiscard(); const preview = usePreviewLink(); const unpublish = useUnpublish();
  const [link, setLink] = useState<string | null>(null); const [confirmOff, setConfirmOff] = useState(false);
  const fail = { onError: (e: unknown) => toast.error(errText(e)) };
  const ready = !!o.readiness?.ready;
  return (
    <Card id="publish" title={t("mw.publish.heading")}>
      {draft ? (<>
        <h3 className="text-sm font-medium">{t("mw.publish.compare")}</h3>
        {o.draft?.changes.length ? <ul className="space-y-0.5 text-xs" data-testid="mw-changes">{o.draft.changes.map((c) => <li key={c.path}><code dir="ltr">{c.path}</code> {t(`mw.publish.${c.change === "ADDED" ? "added" : c.change === "REMOVED" ? "removed" : "changed"}`)}</li>)}</ul> : <p className="text-sm text-muted-foreground">{t("mw.publish.noChanges")}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => preview.mutate({ siteId, revisionId: draft.revisionId }, { ...fail, onSuccess: (r) => setLink(r.path) })} data-testid="mw-preview">{t("mw.publish.previewLink")}</Button>
          {draft.state === "DRAFT" && <Button type="button" variant="outline" onClick={() => submit.mutate({ siteId, revisionId: draft.revisionId, expectedVersion: draft.version }, fail)}>{t("mw.publish.submit")}</Button>}
          {draft.state === "IN_REVIEW" && canReview(roles) && <><Button type="button" variant="outline" onClick={() => review.mutate({ siteId, revisionId: draft.revisionId, expectedVersion: draft.version, decision: "APPROVE" }, fail)}>{t("mw.publish.approve")}</Button><Button type="button" variant="outline" onClick={() => review.mutate({ siteId, revisionId: draft.revisionId, expectedVersion: draft.version, decision: "REJECT" }, fail)}>{t("mw.publish.reject")}</Button></>}
          {canPublish(roles) && <Button type="button" disabled={!ready || publish.isPending} onClick={() => publish.mutate({ siteId, revisionId: draft.revisionId }, { ...fail, onSuccess: () => toast.success(t("mw.publish.published")) })} data-testid="mw-publish">{t("mw.publish.publish")}</Button>}
          <Button type="button" variant="ghost" onClick={() => discard.mutate({ siteId, revisionId: draft.revisionId, expectedVersion: draft.version }, fail)}>{t("mw.publish.discard")}</Button>
        </div>
        {link && <p className="text-xs"><a className="underline" href={link} target="_blank" rel="noreferrer noopener" data-testid="mw-preview-link">{t("mw.publish.previewLink")}</a> · {t("mw.publish.previewNote")}</p>}
      </>) : <p className="text-sm text-muted-foreground">{t("mw.overview.noDraft")}</p>}
      <p className="text-xs text-muted-foreground">{t("mw.publish.scheduled")}</p>
      {o.publicationState === "LIVE" && canPublish(roles) && (
        <div className="space-y-1 border-t border-border pt-3">
          <p className="text-xs text-muted-foreground">{t("mw.publish.unpublishNote")}</p>
          {confirmOff ? <Button type="button" variant="destructive" onClick={() => unpublish.mutate({ siteId }, { ...fail, onSuccess: () => setConfirmOff(false) })} data-testid="mw-unpublish-confirm">{t("mw.publish.unpublish")}</Button> : <Button type="button" variant="outline" onClick={() => setConfirmOff(true)} data-testid="mw-unpublish">{t("mw.publish.unpublish")}</Button>}
        </div>
      )}
    </Card>
  );
}

export function HistoryCard({ siteId, roles }: { siteId: string; roles: readonly SiteRole[] }) {
  const { t, i18n } = useTranslation(); const errText = useErrorText(); const h = useHistory(siteId); const rollback = useRollback();
  const rows = (h.data?.revisions ?? []).filter((r) => r.publishedAt);
  return (
    <Card id="history" title={t("mw.publish.history")}>
      <p className="text-xs text-muted-foreground">{t("mw.publish.rollbackNote")}</p>
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">{t("mw.publish.noHistory")}</p> : (
        <ul className="space-y-1 text-sm" data-testid="mw-history">{rows.map((r) => (
          <li key={r.revisionId} className="flex flex-wrap items-center justify-between gap-2"><span>#{r.number} · {r.state} · {r.publishedAt ? formatDateTime(r.publishedAt, i18n.language) : ""}</span>
            {canPublish(roles) && r.number !== h.data?.live?.revisionNumber && <Button type="button" size="sm" variant="outline" disabled={rollback.isPending} onClick={() => rollback.mutate({ siteId, toNumber: r.number }, { onError: (e) => toast.error(errText(e)) })}>{t("mw.publish.rollback")}</Button>}</li>
        ))}</ul>
      )}
    </Card>
  );
}

export function AccessCard({ siteId, roles }: { siteId: string; roles: readonly SiteRole[] }) {
  const { t } = useTranslation(); const errText = useErrorText(); const q = useAccess(siteId); const grant = useGrant(); const revoke = useRevoke(); const policy = usePolicy();
  const [sub, setSub] = useState(""); const [preset, setPreset] = useState("FRONT_DESK");
  const owner = roles.includes("OWNER");
  if (!q.data) return null;
  const fail = { onError: (e: unknown) => toast.error(errText(e)) };
  return (
    <Card id="access" title={t("mw.access.heading")}>
      <p className="text-sm text-muted-foreground">{t("mw.access.hint")}</p>
      {owner ? (<>
        {q.data.grants.length === 0 ? <p className="text-sm text-muted-foreground">{t("mw.access.none")}</p> : <ul className="space-y-1 text-sm">{q.data.grants.map((g) => <li key={g.sub} className="flex flex-wrap items-center justify-between gap-2"><span><code dir="ltr" className="text-xs">{g.sub}</code> · {g.roles.map((r) => t(`mw.role.${r}`)).join(", ")}</span><Button type="button" size="sm" variant="ghost" onClick={() => revoke.mutate({ siteId, sub: g.sub }, fail)}>{t("mw.access.revoke")}</Button></li>)}</ul>}
        <form className="grid gap-2 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); grant.mutate({ siteId, sub: sub.trim(), preset }, { ...fail, onSuccess: () => setSub("") }); }}>
          <FormField label={t("mw.access.member")}><Input dir="ltr" value={sub} onChange={(e) => setSub(e.target.value)} data-testid="mw-grant-sub" /></FormField>
          <FormField label={t("mw.access.preset")}><select className={selectCls} value={preset} onChange={(e) => setPreset(e.target.value)}>{Object.keys(q.data.presets).map((p) => <option key={p} value={p}>{t(`mw.access.${p}`, { defaultValue: p })}</option>)}</select></FormField>
          <div className="flex items-end"><Button type="submit" disabled={!sub.trim() || grant.isPending}>{t("mw.access.grant")}</Button></div>
        </form>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={q.data.policy.separationOfDuties} onChange={(e) => policy.mutate({ siteId, separationOfDuties: e.target.checked }, fail)} data-testid="mw-sod" />{t("mw.access.sod")}</label>
        <p className="text-xs text-muted-foreground">{t("mw.access.sodHint")}</p>
      </>) : <p className="text-xs text-muted-foreground">{t("mw.access.ownerOnly")}</p>}
    </Card>
  );
}
