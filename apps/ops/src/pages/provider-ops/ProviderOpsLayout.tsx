import { NavLink, Outlet } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ShieldAlert, Workflow } from "lucide-react";
import { useSummary } from "@/api/providerOps";
import { PageHeader, StatusChip } from "@/components/kit";
import { cn } from "@/lib/utils";

/** OB-15 / OB-21: one header, three modules (the exception inbox, provisioning runs, enterprise onboarding). Each is its own route. */
const TABS = [{ key: "inbox", to: "/provider-ops" }, { key: "provisioning", to: "/provider-ops/provisioning" }, { key: "enterprise", to: "/provider-ops/enterprise" }] as const;

export default function ProviderOpsLayout() {
  const { t } = useTranslation(); const s = useSummary();
  return (
    <div data-testid="provider-ops">
      <PageHeader title={t("pops.title")} hint={t("pops.hint")} icon={<Workflow />}
        badge={s.data ? <span className="flex flex-wrap gap-1.5"><StatusChip tone="brand" data-testid="pops-open">{t("pops.openCount", { count: s.data.totals.open })}</StatusChip>{s.data.totals.breached > 0 && <StatusChip tone="danger" data-testid="pops-breached">{t("pops.breachedCount", { count: s.data.totals.breached })}</StatusChip>}</span> : undefined} />
      {s.data && !s.data.enabled && (
        <p role="status" className="mb-4 flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm" data-testid="pops-flag-off"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />{t("pops.flagOff")}</p>
      )}
      <nav aria-label={t("pops.modules")} className="-mx-1 mb-5 overflow-x-auto px-1">
        <ul className="flex min-w-max gap-1 border-b">
          {TABS.map((x) => (
            <li key={x.key}>
              <NavLink end={x.key === "inbox"} to={x.to} data-testid={`pops-tab-${x.key}`}
                className={({ isActive }) => cn("inline-flex min-h-11 items-center border-b-2 px-3 text-sm font-medium transition-colors", isActive ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
                {t(`pops.tabs.${x.key}`)}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <Outlet />
    </div>
  );
}
