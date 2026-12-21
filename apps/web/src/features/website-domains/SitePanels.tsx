import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Globe, Printer } from "lucide-react";
import { toast } from "sonner";
import { fetchAlternates, useAudit, usePublication, useRename, useRequestTransfer, type Site, type Binding } from "@/api/websiteDomains";
import { FormField, SegmentedControl, StatusBanner, StatusChip } from "@/components/kit";
import { LogoMark } from "@/components/Logo";
import { QrImage } from "@/components/QrImage";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime } from "@/lib/format";
import { CopyValue, Section, hostUrl, primaryOf, useErrorText } from "./shared";

/** Included address, rename, publish/unpublish. Publishing never touches the Marketplace listing. */
export function SiteCard({ site, bindings }: { site: Site; bindings: Binding[] }) {
  const { t } = useTranslation();
  const errText = useErrorText();
  const rename = useRename(); const publication = usePublication();
  const [slug, setSlug] = useState(site.slug); const [alts, setAlts] = useState<string[]>([]);
  const included = bindings.find((b) => b.origin === "INCLUDED" && b.state !== "DETACHED");
  const locked = site.publication === "SUSPENDED";
  const published = site.publication === "PUBLISHED";
  const submit = (e: FormEvent) => {
    e.preventDefault(); setAlts([]);
    rename.mutate({ siteId: site.siteId, slug: slug.trim().toLowerCase() }, {
      onSuccess: () => toast.success(t("sd.site.rename")),
      onError: async (err) => { toast.error(errText(err)); try { setAlts((await fetchAlternates(site.siteId, slug)).alternates); } catch { /* alternates are a convenience */ } },
    });
  };
  return (
    <Section title={t("sd.site.heading")} testId="sd-site">
      <div className="flex flex-wrap items-center gap-2">
        <StatusChip tone={published ? "success" : site.publication === "SUSPENDED" ? "danger" : "neutral"} data-testid="sd-publication">{t(`sd.pub.${site.publication}`)}</StatusChip>
        {included && <span className="text-sm text-muted-foreground">{t("sd.site.address")}</span>}
      </div>
      {included && <CopyValue value={hostUrl(included)} label={t("sd.site.address")} />}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={locked || publication.isPending} onClick={() => publication.mutate({ siteId: site.siteId, publication: published ? "UNPUBLISHED" : "PUBLISHED" }, { onError: (e) => toast.error(errText(e)) })} data-testid="sd-publish">{published ? t("sd.pub.unpublish") : t("sd.pub.publish")}</Button>
      </div>
      <p className="text-xs text-muted-foreground">{t("sd.pub.note")}</p>
      <form onSubmit={submit} className="space-y-2 border-t border-border pt-3">
        <FormField label={t("sd.site.slugLabel")} hint={t("sd.site.renameHint")}><Input dir="ltr" value={slug} maxLength={40} onChange={(e) => setSlug(e.target.value)} data-testid="sd-slug" /></FormField>
        <Button type="submit" variant="outline" disabled={rename.isPending || slug.trim().toLowerCase() === site.slug}>{t("sd.site.rename")}</Button>
        {alts.length > 0 && (
          <div role="group" aria-label={t("sd.site.alternatives")} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">{t("sd.site.alternatives")}</span>
            {alts.map((a) => <button key={a} type="button" dir="ltr" className="rounded-full border border-input px-3 py-1 hover:bg-accent" onClick={() => { setSlug(a); setAlts([]); }}>{a}</button>)}
          </div>
        )}
      </form>
    </Section>
  );
}

/** Frame only: no page content exists until the renderer lane ships, and the screen says so. Logo follows the light/dark tokens. */
export function PreviewCard({ site, bindings }: { site: Site; bindings: Binding[] }) {
  const { t } = useTranslation();
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const host = primaryOf(bindings)?.host ?? "";
  return (
    <Section title={t("sd.preview.title")} testId="sd-preview">
      <SegmentedControl label={t("sd.preview.title")} value={device} onChange={setDevice} options={[{ value: "desktop", label: t("sd.preview.desktop") }, { value: "mobile", label: t("sd.preview.mobile") }]} />
      <div className={`mx-auto overflow-hidden rounded-xl border border-border bg-card ${device === "mobile" ? "max-w-[260px]" : "w-full"}`} data-testid={`sd-frame-${device}`}>
        <div className="flex items-center gap-2 border-b border-border bg-muted px-3 py-2"><Globe className="h-4 w-4 text-muted-foreground" aria-hidden="true" /><span dir="ltr" className="truncate text-xs">{host}</span></div>
        <div className="flex min-h-40 flex-col items-center justify-center gap-3 p-6"><LogoMark height={40} title="Kiorly" /><p className="text-center text-sm text-muted-foreground">{site.slug}</p></div>
      </div>
      <p className="text-xs text-muted-foreground">{t("sd.preview.note")}</p>
    </Section>
  );
}

export function QrCard({ bindings }: { bindings: Binding[] }) {
  const { t } = useTranslation();
  const primary = primaryOf(bindings);
  if (!primary) return null;
  return (
    <Section title={t("sd.qr.title")} testId="sd-qr">
      <div className="flex flex-wrap items-center gap-4 print:justify-center">
        <QrImage value={hostUrl(primary)} size={160} alt={`${t("sd.qr.title")}: ${primary.host}`} testId="sd-qr-img" />
        <div className="min-w-0 space-y-2"><p className="text-sm text-muted-foreground">{t("sd.qr.hint")}</p><p dir="ltr" className="break-all text-sm font-medium text-start">{primary.host}</p>
          <Button type="button" variant="outline" className="print:hidden" onClick={() => window.print()}><Printer className="h-4 w-4" aria-hidden="true" />{t("sd.qr.print")}</Button></div>
      </div>
    </Section>
  );
}

export function TransferCard({ siteId, prefill }: { siteId: string; prefill?: string }) {
  const { t } = useTranslation();
  const errText = useErrorText(); const req = useRequestTransfer();
  const [host, setHost] = useState(prefill ?? ""); const [note, setNote] = useState("");
  const submit = (e: FormEvent) => { e.preventDefault(); req.mutate({ siteId, host: host.trim(), note }, { onSuccess: (r) => { toast.success(t("sd.transfer.sent", { host: r.host })); setNote(""); }, onError: (er) => toast.error(errText(er)) }); };
  return (
    <Section title={t("sd.transfer.title")} testId="sd-transfer">
      <p className="text-sm text-muted-foreground">{t("sd.transfer.hint")}</p>
      <form onSubmit={submit} className="space-y-2">
        <FormField label={t("sd.wizard.host")}><Input dir="ltr" value={host} onChange={(e) => setHost(e.target.value)} data-testid="sd-transfer-host" /></FormField>
        <FormField label={t("sd.transfer.note")}><Textarea maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></FormField>
        <Button type="submit" variant="outline" disabled={!host.trim() || req.isPending} data-testid="sd-transfer-send">{t("sd.transfer.send")}</Button>
      </form>
    </Section>
  );
}

export function AuditCard({ siteId }: { siteId: string }) {
  const { t, i18n } = useTranslation();
  const q = useAudit(siteId);
  return (
    <Section title={t("sd.audit.title")} testId="sd-audit">
      {!q.data?.length ? <p className="text-sm text-muted-foreground">{t("sd.audit.none")}</p> : (
        <ul className="divide-y divide-border text-sm">
          {q.data.map((a, i) => (
            <li key={`${a.createdAt}${i}`} className="flex flex-wrap justify-between gap-2 py-1.5"><span className="min-w-0 break-words"><bdi>{a.event}</bdi>{a.host && <> · <bdi dir="ltr">{a.host}</bdi></>}{a.toState && <> → <bdi>{t(`sd.state.${a.toState}`, a.toState)}</bdi></>}</span><time className="text-muted-foreground" dateTime={a.createdAt}>{formatDateTime(a.createdAt, i18n.language)}</time></li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function GuideCard() {
  const { t } = useTranslation();
  return (
    <Section title={t("sd.guide.title")} testId="sd-guide">
      <ul className="list-disc space-y-1.5 ps-5 text-sm text-muted-foreground">
        {["owner", "renewal", "nameservers", "propagation", "lost"].map((k) => <li key={k}>{t(`sd.guide.${k}`)}</li>)}
      </ul>
    </Section>
  );
}

export const Banner = ({ children }: { children: string }) => <StatusBanner tone="info">{children}</StatusBanner>;
