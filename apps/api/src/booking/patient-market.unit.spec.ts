import { asMarketCode, ownerPatientMarket, patientMarketOwnerReadOn, patientMarketStrict, resolvePatientMarket } from './patient-market';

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

describe('owner patient market lookup (W573)', () => {
  const reader = (r: unknown) => ({ resolveSubject: jest.fn(async () => r) });
  const failing = (e: unknown) => ({ resolveSubject: jest.fn(async () => { throw e; }) });
  it('uses the market the owner states for this subject', async () => {
    const r = reader({ exists: true, sub: 's1', market: 'SA' });
    await expect(ownerPatientMarket(r, 's1')).resolves.toBe('SA');
    expect(r.resolveSubject).toHaveBeenCalledWith({ sub: 's1' });
  });
  it('unknown (fail closed) for: no reader, unknown subject, no field (older owner), unusable value, an answer about another subject', async () => {
    await expect(ownerPatientMarket(undefined, 's1')).resolves.toBeUndefined();
    for (const a of [{ exists: false }, null, undefined, { exists: true, sub: 's1' }, { exists: true, sub: 's1', market: 'sa' }, { exists: true, sub: 's1', market: 'SAU' }, { exists: true, sub: 'other', market: 'SA' }, { sub: 's1', market: 'SA' }]) await expect(ownerPatientMarket(reader(a), 's1')).resolves.toBeUndefined();
  });
  it('a non-transport refusal is unknown; a transport failure propagates (retryable 503), never becomes unknown', async () => {
    await expect(ownerPatientMarket(failing({ status: 404, code: 'NOT_FOUND' }), 's1')).resolves.toBeUndefined();
    await expect(ownerPatientMarket(failing({ status: 501, code: 'PORT_OP_NOT_WIRED' }), 's1')).resolves.toBeUndefined();
    await expect(ownerPatientMarket(failing({ status: 503, code: 'PORT_NETWORK' }), 's1')).rejects.toMatchObject({ code: 'PORT_NETWORK' });
  });
  it('on by default; only an explicit false-like value switches the lookup off', () => {
    expect(patientMarketOwnerReadOn({})).toBe(true);
    expect(patientMarketOwnerReadOn({ PROVIDER_PATIENT_MARKET_OWNER_READ: 'garbage' })).toBe(true);
    for (const v of ['false', '0', 'off', ' NO ']) expect(patientMarketOwnerReadOn({ PROVIDER_PATIENT_MARKET_OWNER_READ: v })).toBe(false);
  });
});
