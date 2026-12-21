/**
 * Radiology Passport handshake outcome for partner run-checks.
 * Production G-XP-01 client-credentials ping is not live — use KX_RADIOLOGY_HANDSHAKE=simulated for fixture PASSED.
 */
export type RadiologyHandshakeResult = {
  status: 'PASSED' | 'WARN';
  code: 'RADIOLOGY_PASSPORT_SIMULATED' | 'RADIOLOGY_PASSPORT_HANDSHAKE';
  detail: Record<string, unknown>;
};

export function radiologyPassportHandshake(env: NodeJS.ProcessEnv = process.env): RadiologyHandshakeResult {
  if (env.KX_RADIOLOGY_HANDSHAKE === 'simulated') {
    return {
      status: 'PASSED',
      code: 'RADIOLOGY_PASSPORT_SIMULATED',
      detail: { mode: 'SIMULATED', decisionRequired: true },
    };
  }
  return {
    status: 'WARN',
    code: 'RADIOLOGY_PASSPORT_HANDSHAKE',
    detail: { note: 'Use Passport client-credentials ping when G-XP-01 is live' },
  };
}

/**
 * DEF-OB-03: a Kiorly Dental practice connects through the Dental Connect intake (signed), not through the Kiorly Clinic, so its checks never ping the
 * Clinic. Until a Dental Connect ping exists the handshake is WARN (the signed intake is the proof of origin); KX_DENTAL_HANDSHAKE=simulated gives a
 * fixture PASSED (never production).
 */
export type DentalHandshakeResult = Omit<RadiologyHandshakeResult, 'code'> & { code: 'DENTAL_CONNECT_SIMULATED' | 'DENTAL_CONNECT_HANDSHAKE' };
export function dentalConnectHandshake(env: NodeJS.ProcessEnv = process.env): DentalHandshakeResult {
  if (env.KX_DENTAL_HANDSHAKE === 'simulated') return { status: 'PASSED', code: 'DENTAL_CONNECT_SIMULATED', detail: { mode: 'SIMULATED', decisionRequired: true } };
  return { status: 'WARN', code: 'DENTAL_CONNECT_HANDSHAKE', detail: { note: 'Signed Dental Connect intake verified; a live Dental Connect ping is not built yet' } };
}
