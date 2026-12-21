import { createHash } from 'node:crypto';

/**
 * OB-21 provisioning templates: versioned, per vertical, reviewed in code (a new version is a new entry; a run pins the version and hash it started with,
 * so a retry never changes template under a half-built tenant). A step names the product port that performs it and whether it applies to the operating
 * mode. Steps that create something have a compensation (the port undoes it); read-only steps do not.
 */
export type Port = 'PASSPORT' | 'PRODUCT' | 'PAY' | 'MARKETPLACE';
/** Kiorly spelling; a record that still carries the engine's legacy spelling is normalised in stepsFor (TODO-REMOVE 2027-03-31). */
export type Mode = 'KIORLY_STANDALONE' | 'KIORLY_MARKETPLACE' | 'COMBINED';
export interface StepDef { key: string; port: Port; modes?: Mode[]; compensable: boolean }
export interface Template { vertical: string; version: number; steps: StepDef[]; note: string }

const MARKET: Mode[] = ['KIORLY_MARKETPLACE', 'COMBINED'];
const SAAS: Mode[] = ['KIORLY_STANDALONE', 'COMBINED'];
const common = (setup: StepDef[]): StepDef[] => [
  { key: 'PASSPORT_ORGANISATION', port: 'PASSPORT', compensable: true },
  { key: 'PRODUCT_TENANT', port: 'PRODUCT', modes: SAAS, compensable: true },
  { key: 'BRANCHES', port: 'PRODUCT', modes: SAAS, compensable: true },
  ...setup,
  { key: 'STAFF_INVITES', port: 'PASSPORT', compensable: true },
  { key: 'PAY_MERCHANT', port: 'PAY', modes: MARKET, compensable: true },
  { key: 'MARKETPLACE_LISTING', port: 'MARKETPLACE', modes: MARKET, compensable: true },
  { key: 'WORKSPACE_LINK', port: 'PASSPORT', compensable: true },
];

export const TEMPLATES: Template[] = [
  { vertical: 'CLINIC', version: 1, note: 'Clinic ON-04 setup plan: schedule, services, fees', steps: common([{ key: 'SETUP_PLAN', port: 'PRODUCT', modes: SAAS, compensable: true }]) },
  { vertical: 'NURSE', version: 1, note: 'Nurse edition on the Clinic runtime: home-visit services', steps: common([{ key: 'SETUP_PLAN', port: 'PRODUCT', modes: SAAS, compensable: true }]) },
  { vertical: 'PHYSIO', version: 1, note: 'Physio edition on the Clinic runtime: session packages', steps: common([{ key: 'SETUP_PLAN', port: 'PRODUCT', modes: SAAS, compensable: true }]) },
  { vertical: 'DENTAL', version: 1, note: 'Kiorly Dental: chairs, charting defaults (dental.enabled stays per practice, ADR-095)', steps: common([{ key: 'SETUP_PLAN', port: 'PRODUCT', modes: SAAS, compensable: true }, { key: 'CHAIRS', port: 'PRODUCT', modes: SAAS, compensable: true }]) },
  { vertical: 'PHARMACY', version: 1, note: 'Kiorly Pharmacy setup-plan: inventory locations and formulary seed', steps: common([{ key: 'SETUP_PLAN', port: 'PRODUCT', modes: SAAS, compensable: true }, { key: 'INVENTORY_LOCATIONS', port: 'PRODUCT', modes: SAAS, compensable: true }]) },
  { vertical: 'LAB', version: 1, note: 'Kiorly Lab onboard-org: test catalogue and sample points', steps: common([{ key: 'SETUP_PLAN', port: 'PRODUCT', modes: SAAS, compensable: true }, { key: 'TEST_CATALOGUE', port: 'PRODUCT', modes: SAAS, compensable: true }]) },
  { vertical: 'RADIOLOGY', version: 1, note: 'Kiorly Radiology setup: modalities and worklist', steps: common([{ key: 'SETUP_PLAN', port: 'PRODUCT', modes: SAAS, compensable: true }, { key: 'MODALITIES', port: 'PRODUCT', modes: SAAS, compensable: true }]) },
];

export const templateHash = (t: Template) => createHash('sha256').update(JSON.stringify({ v: t.vertical, n: t.version, s: t.steps })).digest('hex');

/** The template for a vertical: a pinned version, or the newest. Unknown vertical or version: undefined (the caller fails closed). */
export function templateFor(vertical: string, version?: number): Template | undefined {
  const all = TEMPLATES.filter((t) => t.vertical === vertical).sort((a, b) => b.version - a.version);
  return version === undefined ? all[0] : all.find((t) => t.version === version);
}

/** The steps a run executes for an operating mode (a step outside its modes is SKIPPED, kept in the run for the record). */
export const stepsFor = (t: Template, mode: Mode | string) => t.steps.map((s, i) => ({ ...s, ord: i, applies: !s.modes || s.modes.includes(mode as Mode) }));
