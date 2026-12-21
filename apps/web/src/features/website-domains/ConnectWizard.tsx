import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useActivate, useCheckProof, useCheckRouting, useConnect, useInstructions, useSetPrimary, type Binding, type Site, type Verdict } from "@/api/websiteDomains";
import { FormField, Stepper, StatusBanner } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatDateTime } from "@/lib/format";
import { CopyValue, Section, StateChip, useErrorText } from "./shared";

const STEP_OF: Record<string, number> = { REQUESTED: 1, PENDING_PROOF: 1, PENDING_ROUTING: 2, TLS_PENDING: 3, READY: 4, ACTIVE: 5, DEGRADED: 5 };

function Records({ rows }: { rows: Array<{ type: string; name: string; value: string }> }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2">
      {rows.map((r) => (
        <dl key={`${r.type}${r.name}${r.value}`} className="grid gap-2 rounded-lg border border-border p-3 text-sm sm:grid-cols-[5rem_1fr]">
          <dt className="text-muted-foreground">{t("sd.wizard.recordType")}</dt><dd dir="ltr" className="text-start font-medium">{r.type}</dd>
          <dt className="text-muted-foreground">{t("sd.wizard.recordName")}</dt><dd><CopyValue value={r.name} label={t("sd.wizard.recordName")} /></dd>
          <dt className="text-muted-foreground">{t("sd.wizard.recordValue")}</dt><dd><CopyValue value={r.value} label={t("sd.wizard.recordValue")} /></dd>
        </dl>
      ))}
    </div>
  );
}

/** Expected against observed, in plain words, with the corrective action for each finding. */
function VerdictView({ v }: { v: Verdict }) {
  const { t } = useTranslation();
  const list = (items: string[]) => (items.length ? items.map((x) => <li key={x} dir="ltr" className="text-start"><code>{x}</code></li>) : <li>{t("sd.wizard.nothingObserved")}</li>);
  return (
    <div className="space-y-2" data-testid="sd-verdict">
      {v.ok ? <StatusBanner tone="success">{t("sd.wizard.routingOk")}</StatusBanner> : v.issues.map((i) => <StatusBanner key={i} tone="warning">{t(`sd.issue.${i}`, i)}</StatusBanner>)}
      <div className="grid gap-3 text-sm sm:grid-cols-2">
        <div><p className="font-medium">{t("sd.wizard.expected")}</p><ul className="space-y-1">{list(v.expected)}</ul></div>
        <div><p className="font-medium">{t("sd.wizard.observed")}</p><ul className="space-y-1">{list(v.observed)}</ul></div>
      </div>
    </div>
  );
}

/** The six-step wizard. Its position comes from the binding's state in the registry, never from local guesses, so reloading the page or another device resumes at the right step. */
export function ConnectWizard({ site, binding, onPick, onClose, onNeedTransfer }: { site: Site; binding: Binding | null; onPick: (bindingId: string | null) => void; onClose: () => void; onNeedTransfer: (host: string) => void }) {
  const { t, i18n } = useTranslation();
  const errText = useErrorText();
  const [host, setHost] = useState(""); const [sure, setSure] = useState(false);
  // results belong to the binding they were fetched for, so switching binding clears them without an effect
  const [res, setRes] = useState<{ id: string; proof?: string; verdict?: Verdict }>({ id: "" });
  const mine = res.id === (binding?.bindingId ?? "") ? res : { id: "" };
  const proof = mine.proof ?? null; const verdict = mine.verdict ?? null;
  const setProof = (p: string) => setRes((r) => ({ ...(r.id === binding?.bindingId ? r : {}), id: binding?.bindingId ?? "", proof: p }));
  const setVerdict = (v: Verdict) => setRes((r) => ({ ...(r.id === binding?.bindingId ? r : {}), id: binding?.bindingId ?? "", verdict: v }));
  const connect = useConnect(); const checkProof = useCheckProof(); const checkRouting = useCheckRouting(); const activate = useActivate(); const setPrimary = useSetPrimary();
  const ins = useInstructions(binding?.bindingId ?? "");
  const ent = site.entitlement;
  const step = binding ? STEP_OF[binding.state] ?? 1 : 0;
  const steps = t("sd.wizard.steps").split("|");
  const start = (e: FormEvent) => {
    e.preventDefault();
    connect.mutate({ siteId: site.siteId, host: host.trim() }, {
      onSuccess: (r) => onPick(r.bindingId),
      onError: (er) => { toast.error(errText(er)); if ((er as { code?: string }).code === "HOST_TAKEN") onNeedTransfer(host.trim()); },
    });
  };
  const fail = (e: unknown) => toast.error(errText(e));
  return (
    <Section title={t("sd.wizard.title")} testId="sd-wizard" actions={<Button type="button" size="sm" variant="ghost" onClick={onClose}>{t("sd.wizard.close")}</Button>}>
      <Stepper steps={steps} current={Math.min(step, steps.length - 1)} label={t("sd.wizard.title")} />
      {step === 0 && (
        <form onSubmit={start} className="space-y-3">
          <StatusBanner tone={ent.customDomain === "NONE" ? "warning" : "info"} data-testid="sd-entitlement">{t(`sd.wizard.entitlement.${ent.customDomain}`, { count: ent.maxCustomHosts })}</StatusBanner>
          <p className="text-sm text-muted-foreground">{t("sd.wizard.cost")}</p>
          <FormField label={t("sd.wizard.host")} hint={t("sd.wizard.apexTip")}><Input dir="ltr" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={host} onChange={(e) => setHost(e.target.value)} data-testid="sd-host" /></FormField>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={sure} onChange={(e) => setSure(e.target.checked)} data-testid="sd-authority" />{t("sd.wizard.authority")}</label>
          <Button type="submit" disabled={!sure || !host.trim() || ent.customDomain === "NONE" || connect.isPending} data-testid="sd-start">{t("sd.wizard.start")}</Button>
        </form>
      )}
      {binding && ins.data && (
        <div className="space-y-4">
          <p className="flex items-center gap-2 text-sm"><bdi dir="ltr" className="font-medium">{binding.host}</bdi><StateChip state={binding.state} /></p>
          {step <= 1 && (
            <div className="space-y-2" data-testid="sd-step-proof">
              <h3 className="font-medium">{t("sd.wizard.proofTitle")}</h3>
              <p className="text-sm text-muted-foreground">{t("sd.wizard.proofHint", { date: formatDateTime(ins.data.challenge.expiresAt, i18n.language) })}</p>
              <Records rows={[{ type: "TXT", name: ins.data.challenge.name, value: ins.data.challenge.value }]} />
              <Button type="button" variant="outline" disabled={checkProof.isPending} onClick={() => checkProof.mutate({ bindingId: binding.bindingId }, { onSuccess: (r) => setProof(r.proof), onError: fail })} data-testid="sd-check-proof">{t("sd.wizard.checkProof")}</Button>
              {proof && <StatusBanner tone={proof === "VERIFIED" ? "success" : "warning"} data-testid="sd-proof-result">{t(`sd.wizard.proof.${proof}`)}</StatusBanner>}
            </div>
          )}
          {step === 2 && (
            <div className="space-y-2" data-testid="sd-step-routing">
              <h3 className="font-medium">{t("sd.wizard.routingTitle")}</h3>
              <p className="text-sm text-muted-foreground">{t("sd.wizard.routingHint")}</p>
              <Records rows={[ins.data.routing.target ? { type: ins.data.routing.type === "CNAME" ? "CNAME" : "ALIAS/ANAME", name: ins.data.routing.name, value: ins.data.routing.target } : null, ...ins.data.routing.addresses.map((a) => ({ type: "A", name: ins.data.routing.name, value: a }))].filter((r): r is { type: string; name: string; value: string } => !!r)} />
              {ins.data.routing.note && <p className="text-xs text-muted-foreground">{ins.data.routing.note}</p>}
              <Button type="button" variant="outline" disabled={checkRouting.isPending} onClick={() => checkRouting.mutate({ bindingId: binding.bindingId }, { onSuccess: (r) => setVerdict(r.verdict), onError: fail })} data-testid="sd-check-routing">{t("sd.wizard.checkRouting")}</Button>
              {verdict && <VerdictView v={verdict} />}
            </div>
          )}
          {step === 3 && (
            <div className="space-y-2" data-testid="sd-step-tls"><h3 className="font-medium">{t("sd.wizard.tlsTitle")}</h3><p className="text-sm text-muted-foreground">{t("sd.wizard.tlsHint")}</p></div>
          )}
          {step >= 3 && step <= 4 && (
            <dl className="grid gap-1 text-sm sm:grid-cols-2">
              <dt className="text-muted-foreground">{t("sd.domains.certificate")}</dt><dd>{t(`sd.tls.${binding.tls.state}`, { date: binding.tls.notAfter ? formatDateTime(binding.tls.notAfter, i18n.language) : "" })}</dd>
              <dt className="text-muted-foreground">{t("sd.wizard.probeLabel")}</dt><dd>{t(`sd.wizard.probe.${binding.tls.lastProbeOk}`)}</dd>
            </dl>
          )}
          {step === 4 && (
            <div className="space-y-2" data-testid="sd-step-activate"><h3 className="font-medium">{t("sd.wizard.activateTitle")}</h3><p className="text-sm text-muted-foreground">{t("sd.wizard.activateHint")}</p>
              <Button type="button" disabled={activate.isPending} onClick={() => activate.mutate({ bindingId: binding.bindingId }, { onError: fail })} data-testid="sd-activate">{t("sd.wizard.activate")}</Button></div>
          )}
          {step === 5 && (
            <div className="space-y-2" data-testid="sd-step-primary"><p className="text-sm font-medium">{t("sd.wizard.primaryOffer")}</p><p className="text-xs text-muted-foreground">{t("sd.wizard.primaryNote")}</p>
              {!binding.isPrimary && <Button type="button" disabled={setPrimary.isPending} onClick={() => setPrimary.mutate({ siteId: site.siteId, bindingId: binding.bindingId }, { onError: fail })} data-testid="sd-wizard-primary">{t("sd.domains.makePrimary")}</Button>}
            </div>
          )}
          {binding.lastError && <StatusBanner tone="warning">{t("sd.err.default")}</StatusBanner>}
          <p className="text-xs text-muted-foreground">{t("sd.wizard.doNotTouch")}</p>
        </div>
      )}
    </Section>
  );
}
