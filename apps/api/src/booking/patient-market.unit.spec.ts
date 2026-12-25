import { asMarketCode, patientMarketStrict, resolvePatientMarket } from './patient-market';

describe('patient market resolution (F2)', () => {
  it('owner value wins over the local profile, and an unusable owner value is unknown (never the local default)', () => {
    expect(resolvePatientMarket('SA', 'EG')).toBe('SA');
    expect(resolvePatientMarket('sa', 'EG')).toBeUndefined();
    expect(resolvePatientMarket('', 'EG')).toBeUndefined();
    expect(resolvePatientMarket(undefined, 'EG')).toBe('EG');
    expect(resolvePatientMarket(null, 'AE')).toBe('AE');
  });
  it('unknown when neither exists or the value is not a two-letter upper-case code', () => {
    expect(resolvePatientMarket(undefined, undefined)).toBeUndefined();
    for (const v of ['SAU', 'S', "E'--", 7, {}, ' EG']) expect(asMarketCode(v)).toBeUndefined();
  });
  it('strict by default; only an explicit false-like value restores the old behaviour', () => {
    expect(patientMarketStrict({})).toBe(true);
    expect(patientMarketStrict({ PROVIDER_PATIENT_MARKET_STRICT: 'true' })).toBe(true);
    expect(patientMarketStrict({ PROVIDER_PATIENT_MARKET_STRICT: 'garbage' })).toBe(true);
    for (const v of ['false', '0', 'OFF', ' no ']) expect(patientMarketStrict({ PROVIDER_PATIENT_MARKET_STRICT: v })).toBe(false);
  });
});
