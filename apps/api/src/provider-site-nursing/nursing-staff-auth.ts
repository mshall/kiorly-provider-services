import { GUEST_PREFIX } from './nursing-site-core';
import type { SiteScope, StaffAuthPort } from './nursing-site.ports';

/** The registry's answer to "may this account run the schedule of this organisation (and branch) today?" */
export type ScheduleCheck = (sub: string, organizationId: string, branchId: string | null) => Promise<boolean>;

const nobody = () => ({ roles: new Set<'DISPATCHER' | 'NURSE'>(), staffId: null, branchIds: null });

/**
 * V6-B05: nursing staff roles from the relationship registry, read fresh on every call. Deny by default.
 * DISPATCHER = the registry SCHEDULE permission for the site's organisation and branch (the rule the website worklist applies to every product).
 * NURSE is never granted: nothing links a sign-in account to a nursing staff record (NursingSiteStaff.staffId), so no visit can be proven to be the caller's own.
 * A missing subject or organisation, a guest, or a registry that cannot answer is a refusal.
 */
export function registryStaffAuth(mayRunSchedule: ScheduleCheck): StaffAuthPort {
  return {
    async rolesOf(sub: string, scope: SiteScope) {
      if (!sub || sub.startsWith(GUEST_PREFIX) || !scope.organizationId) return nobody();
      let allowed = false;
      try { allowed = (await mayRunSchedule(sub, scope.organizationId, scope.branchId)) === true; } catch { allowed = false; }
      if (!allowed) return nobody();
      return { roles: new Set<'DISPATCHER' | 'NURSE'>(['DISPATCHER']), staffId: null, branchIds: scope.branchId ? [scope.branchId] : null };
    },
  };
}
