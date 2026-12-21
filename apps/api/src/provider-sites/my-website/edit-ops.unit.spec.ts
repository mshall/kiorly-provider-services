import { applyOps, EditError, MAX_OPS } from './edit-ops';
import { presetModel, validateSiteModel } from '../site-model';

const base = () => presetModel('CLINIC', { organizationId: 'orgA', displayNameI18n: { en: 'Sample', ar: 'عينة' } });
const codes = (m: unknown) => validateSiteModel(m).map((i) => i.code);
describe('typed edit operations', () => {
  it('applies page, section, contact and theme operations to a copy and leaves the original untouched', () => {
    const m = base();
    const n = applyOps(m, [
      { op: 'upsertPage', pageId: 'pg-about', slug: 'about', titleI18n: { en: 'About', ar: 'عنا' } },
      { op: 'upsertSection', pageId: 'pg-about', section: { type: 'TEXT', bodyI18n: { en: 'We are a small clinic.' } } },
      { op: 'setContact', phone: '+201000000001' },
      { op: 'setTheme', paletteId: 'pal-forest' },
    ]);
    expect(m.pages).toHaveLength(1); expect(n.pages).toHaveLength(2); expect(n.pages[1].sections[0].sectionId).toMatch(/^sc-/); expect(n.theme.palette.primary).toBe('#166534');
    expect(codes(n)).toEqual([]);
  });
  it('reorders sections and removes them', () => {
    const n = applyOps(base(), [{ op: 'moveSection', pageId: 'pg-home', sectionId: 'sc-cta', toIndex: 0 }]);
    expect(n.pages[0].sections.map((s) => s.sectionId)).toEqual(['sc-cta', 'sc-hero']);
    expect(applyOps(n, [{ op: 'removeSection', pageId: 'pg-home', sectionId: 'sc-hero' }]).pages[0].sections).toHaveLength(1);
  });
  it('rejects unknown operations, unknown keys, too many operations and empty lists', () => {
    const m = base();
    expect(() => applyOps(m, [{ op: 'runScript', code: 'x' }])).toThrow(EditError);
    expect(() => applyOps(m, [{ op: 'setContact', phone: '+201000000001', html: '<b>x</b>' }])).toThrow(/not an editable field/);
    expect(() => applyOps(m, [])).toThrow(EditError);
    expect(() => applyOps(m, Array.from({ length: MAX_OPS + 1 }, () => ({ op: 'setContact' })))).toThrow(EditError);
  });
  it('markup and scripts that pass the operation layer are rejected by the model validator', () => {
    const n = applyOps(base(), [{ op: 'upsertSection', pageId: 'pg-home', section: { type: 'TEXT', bodyI18n: { en: 'hello <script>alert(1)</script>' } } }, { op: 'setContact', mapUrl: 'javascript:alert(1)' }]);
    expect(codes(n)).toEqual(expect.arrayContaining(['UNSAFE_MARKUP', 'URL_NOT_HTTPS']));
    const m = applyOps(base(), [{ op: 'upsertSection', pageId: 'pg-home', section: { type: 'TEXT', html: '<img onerror=x>' } }]);
    expect(codes(m)).toContain('UNKNOWN_FIELD');
  });
  it('field visibility only accepts model paths and cannot touch the prototype', () => {
    expect(() => applyOps(base(), [{ op: 'setFieldVisibility', path: '__proto__', visibility: 'HIDE' }])).toThrow(/BAD_PATH|path/);
    const n = applyOps(base(), [{ op: 'setFieldVisibility', path: '$.contact.phone', visibility: 'HIDE' }]); expect(n.fieldVisibility['$.contact.phone']).toBe('HIDE');
    expect(applyOps(n, [{ op: 'setFieldVisibility', path: '$.contact.phone', visibility: 'PUBLISH' }]).fieldVisibility).toEqual({});
  });
  it('booking and order controls: valid ones pass; amounts, wrong delivery and out-of-range values do not', () => {
    const ok = { acceptMode: 'REQUEST', leadTimeMinutes: 120, maxAdvanceDays: 30, pickup: true, delivery: false, deliveryAreaRefs: [], paymentMethodRefs: ['pm-card'], cancellationRuleRef: 'cr-24h', promotionRefs: [], showPublishedReviews: false };
    expect(codes(applyOps(base(), [{ op: 'setControls', product: 'CLINIC', controls: ok }]))).toEqual([]);
    expect(codes(applyOps(base(), [{ op: 'setControls', product: 'CLINIC', controls: { ...ok, delivery: true } }]))).toContain('DELIVERY_NOT_FOR_PRODUCT');
    expect(codes(applyOps(base(), [{ op: 'setControls', product: 'CLINIC', controls: { ...ok, leadTimeMinutes: -1 } }]))).toContain('OUT_OF_RANGE');
    expect(codes(applyOps(base(), [{ op: 'setControls', product: 'CLINIC', controls: { ...ok, price: 100 } }]))).toContain('FORBIDDEN_FIELD');
    expect(() => applyOps(base(), [{ op: 'setControls', product: 'PHARMACY', controls: ok }])).toThrow(/PRODUCT_NOT_ACTIVE|product/);
  });
});
