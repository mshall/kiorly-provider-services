import { PALETTES, TEMPLATES, FONT_PAIRS, checkAppearance, templatesFor } from './appearance-catalog';
import { contrast, presetModel, PRODUCTS } from '../site-model';

const seed = { organizationId: 'orgA', displayNameI18n: { en: 'Sample' } };
describe('appearance catalogue (approved licensed components only)', () => {
  it('every approved palette is accessible: text on surface 4.5:1, primary on surface 3:1', () => {
    for (const p of PALETTES) { expect(contrast(p.text, p.surface)).toBeGreaterThanOrEqual(4.5); expect(contrast(p.primary, p.surface)).toBeGreaterThanOrEqual(3); }
  });
  it('every product has its own templates and the preset template of every product is approved', () => {
    for (const p of PRODUCTS) { expect(templatesFor([p]).length).toBeGreaterThanOrEqual(3); expect(checkAppearance(presetModel(p, seed))).toEqual([]); }
  });
  it('a product-specific template is refused for another product, the center template fits all', () => {
    const m = presetModel('CLINIC', seed); m.theme.templateId = 'tpl-pharmacy-v1';
    expect(checkAppearance(m).map((i) => i.code)).toContain('TEMPLATE_NOT_FOR_PRODUCT');
    m.theme.templateId = 'tpl-center-v1'; expect(checkAppearance(m)).toEqual([]);
  });
  it('unknown template and font are refused; an Arabic site needs an Arabic-capable font', () => {
    const m = presetModel('CLINIC', seed); m.theme.templateId = 'tpl-from-the-internet'; m.theme.fontPairId = 'fp-unlicensed';
    expect(checkAppearance(m).map((i) => i.code)).toEqual(expect.arrayContaining(['TEMPLATE_NOT_APPROVED', 'FONT_NOT_APPROVED']));
    const n = presetModel('CLINIC', seed); n.theme.fontPairId = FONT_PAIRS.find((f) => !f.arabic)!.id;
    expect(checkAppearance(n).map((i) => i.code)).toContain('FONT_LACKS_ARABIC');
  });
  it('a pale custom primary is refused', () => { const m = presetModel('CLINIC', seed); m.theme.palette.primary = '#EEEEEE'; expect(checkAppearance(m).map((i) => i.code)).toContain('LOW_CONTRAST'); });
  it('all templates carry the licence reference', () => { expect(TEMPLATES.every((t) => t.license === 'kiorly-premium-components')).toBe(true); });
});
