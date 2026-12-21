import { analysePartnerDocument } from './document-intelligence';

describe('analysePartnerDocument (E09 fixture)', () => {
  it('flags blur and requires a human decision', () => {
    const r = analysePartnerDocument({
      documentRef: 'd1',
      mimeType: 'image/jpeg',
      byteLength: 900,
      label: 'licence#blur',
    });
    expect(r.decisionRequired).toBe(true);
    expect(r.advisory).toBe(true);
    expect(r.recommendation).toBe('REPLACE');
    expect(r.quality).toBe('BLUR');
  });

  it('ACCEPT still requires a human for a clean fixture licence', () => {
    const r = analysePartnerDocument({
      documentRef: 'd2',
      mimeType: 'application/pdf',
      byteLength: 40_000,
      label: 'pharmacy-licence.pdf',
    });
    expect(r.decisionRequired).toBe(true);
    expect(['ACCEPT', 'REVIEW']).toContain(r.recommendation);
  });
});
