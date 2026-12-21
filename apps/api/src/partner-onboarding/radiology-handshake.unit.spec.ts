import { radiologyPassportHandshake } from './radiology-handshake';

describe('radiologyPassportHandshake', () => {
  it('returns WARN by default (live Passport not wired)', () => {
    const r = radiologyPassportHandshake({});
    expect(r.status).toBe('WARN');
    expect(r.code).toBe('RADIOLOGY_PASSPORT_HANDSHAKE');
  });

  it('returns simulated PASSED only when KX_RADIOLOGY_HANDSHAKE=simulated', () => {
    const r = radiologyPassportHandshake({ KX_RADIOLOGY_HANDSHAKE: 'simulated' });
    expect(r.status).toBe('PASSED');
    expect(r.code).toBe('RADIOLOGY_PASSPORT_SIMULATED');
    expect(r.detail.decisionRequired).toBe(true);
  });
});
