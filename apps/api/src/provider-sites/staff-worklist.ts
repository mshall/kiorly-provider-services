import type { ProductKey } from './site-model';

/**
 * V6-B03: the shared shape of a site request as STAFF see it. It carries references and states only: no patient name, phone, address, care need or document, so a list of
 * requests can be shown, cached in a browser tab and audited without holding health or contact data. The product system remains the place where the person is identified.
 */
export const STAFF_ACTIONS = ['START_REVIEW', 'CONFIRM', 'DECLINE', 'CANCEL'] as const;
export type StaffAction = (typeof STAFF_ACTIONS)[number];
/** Why an action is missing, or where the work really happens. Stable codes; the UI has the words. */
export type StaffNote = 'CANCEL_IN_CLINIC' | 'AWAITING_CLINIC' | 'ACT_IN_PHARMACY' | 'ACT_IN_LAB' | 'CHECKS_IN_RADIOLOGY' | 'DEPOSIT_UNPAID' | 'MAY_BE_STALE';

export interface StaffRequestRow {
  requestId: string; correlationId: string; siteId: string; organizationId: string; branchId: string | null; product: ProductKey; kind: string;
  request: string; payment: string; fulfillment: string;
  startsAt: string | null; holdExpiresAt: string | null; createdAt: string; updatedAt: string;
  actions: StaffAction[]; note: StaffNote | null;
}

export class StaffWorklistError extends Error {
  constructor(readonly code: 'FORBIDDEN' | 'REQUEST_NOT_FOUND' | 'INPUT_INVALID' | 'INVALID_TRANSITION' | 'IN_PROGRESS' | 'IDEMPOTENCY_MISMATCH' | 'CONCURRENT_UPDATE' | 'DEPOSIT_REQUIRED', message: string = code) { super(message); }
}
