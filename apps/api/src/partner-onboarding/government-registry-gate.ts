/**
 * Thin adapter: maps env flags onto the pure E09 governmentRegistryStatus engine.
 * Live EMS/EDA/MOH stays off until founder sets KX_GOV_REGISTRY_LIVE=true.
 */
import { providerOnboarding } from '@kiorly/engines';
import type { ConnKind } from './steps';

/** Every registry the engine knows (engines 0.14.0 adds the professional syndicates: dentists, pharmacists, nurses, physiotherapists, N-5). */
export type GovernmentRegistry = providerOnboarding.GovernmentRegistry;
export type GovernmentRegistryGate = providerOnboarding.GovernmentRegistryGate;

export function governmentRegistryGate(
  registry: GovernmentRegistry,
  env: NodeJS.ProcessEnv = process.env,
): GovernmentRegistryGate {
  return providerOnboarding.governmentRegistryStatus({
    registry,
    kycWireEnabled: env.KX_WIRE_KYC_LICENCE === 'true',
    liveConfirmedByFounder: env.KX_GOV_REGISTRY_LIVE === 'true',
  });
}

const VERTICAL: Record<ConnKind, providerOnboarding.VerticalKind> = {
  CLINIC: 'CLINIC',
  NURSE: 'NURSE',
  PHARMACY: 'PHARMACY',
  LAB: 'LAB',
  RADIOLOGY: 'RADIOLOGY',
  DENTAL: 'DENTAL',
};

export function governmentRegistriesForKind(kind: string): GovernmentRegistry[] {
  const v = VERTICAL[kind as ConnKind] ?? 'CLINIC';
  return providerOnboarding.defaultRegistriesForVertical(v); // every registry, syndicates included: a human verifies each one; none is live without the founder
}

export function governmentRegistryPanel(kind: string, env: NodeJS.ProcessEnv = process.env) {
  return governmentRegistriesForKind(kind).map((r) => governmentRegistryGate(r, env));
}
