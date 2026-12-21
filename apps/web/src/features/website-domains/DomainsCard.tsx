import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useDetach, useResume, useSetPrimary, type Binding, type Site } from "@/api/websiteDomains";
import { StatusChip } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/format";
import { Section, StateChip, useErrorText } from "./shared";

export function DomainsCard({ site, bindings, onSetup, onConnect }: { site: Site; bindings: Binding[]; onSetup: (id: string) => void; onConnect: () => void }) {
  const { t, i18n } = useTranslation();
  const errText = useErrorText();
  const detach = useDetach(); const resume = useResume(); const primary = useSetPrimary();
  const shown = bindings.filter((b) => b.state !== "DETACHED");
  const when = (v: string | null) => (v ? formatDateTime(v, i18n.language) : t("sd.domains.never"));
  const fail = (e: unknown) => toast.error(errText(e));
  const hasCustom = shown.some((b) => b.origin === "CUSTOM");
  return (
    <Section title={t("sd.domains.title")} testId="sd-domains" actions={<Button type="button" size="sm" onClick={onConnect} data-testid="sd-connect">{t("sd.wizard.title")}</Button>}>
      {!hasCustom && <p className="text-sm text-muted-foreground">{t("sd.domains.none")}</p>}
      <ul className="space-y-3">
        {shown.map((b) => (
          <li key={b.bindingId} className="space-y-2 rounded-lg border border-border p-3" data-testid={`sd-domain-${b.host}`}>
            <div className="flex flex-wrap items-center gap-2"><bdi dir="ltr" className="font-medium">{b.host}</bdi><StateChip state={b.state} />
              <StatusChip tone="neutral" dot={false}>{b.origin === "INCLUDED" ? t("sd.domains.included") : t("sd.domains.custom")}</StatusChip>
              {b.isPrimary && <StatusChip tone="brand" dot={false}>{t("sd.domains.primary")}</StatusChip>}</div>
            {b.origin === "CUSTOM" && (
              <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
                <div><dt className="text-muted-foreground">{t("sd.domains.certificate")}</dt><dd>{t(`sd.tls.${b.tls.state}`, { date: b.tls.notAfter ? formatDateTime(b.tls.notAfter, i18n.language) : "" })}</dd></div>
                <div><dt className="text-muted-foreground">{t("sd.domains.lastCheck")}</dt><dd>{when(b.lastCheckAt)}</dd></div>
                <div><dt className="text-muted-foreground">{t("sd.domains.nextRetry")}</dt><dd>{when(b.nextRetryAt)}</dd></div>
              </dl>
            )}
            {b.origin === "CUSTOM" && (
              <div className="flex flex-wrap gap-2">
                {b.state !== "ACTIVE" && b.state !== "SUSPENDED" && b.state !== "QUARANTINED" && <Button type="button" size="sm" variant="outline" onClick={() => onSetup(b.bindingId)}>{t("sd.domains.details")}</Button>}
                {b.state === "ACTIVE" && !b.isPrimary && <Button type="button" size="sm" variant="outline" onClick={() => primary.mutate({ siteId: site.siteId, bindingId: b.bindingId }, { onError: fail })}>{t("sd.domains.makePrimary")}</Button>}
                {b.state === "SUSPENDED" && <Button type="button" size="sm" variant="outline" onClick={() => resume.mutate({ bindingId: b.bindingId }, { onError: fail })}>{t("sd.domains.resume")}</Button>}
                {b.state !== "QUARANTINED" && <Button type="button" size="sm" variant="outline" onClick={() => { if (window.confirm(t("sd.domains.detachConfirm"))) detach.mutate({ bindingId: b.bindingId }, { onError: fail }); }}>{t("sd.domains.detach")}</Button>}
              </div>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}
