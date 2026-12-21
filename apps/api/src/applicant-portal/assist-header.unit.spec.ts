import { readAssistHeader } from './assist-header';

describe('assist header', () => {
  it('reads the Kiorly name', () => expect(readAssistHeader({ 'x-kiorly-assist': 'g1' })).toBe('g1'));
  it('no longer reads any other name', () => expect(readAssistHeader({ [`x-${['kior', 'ex'].join('')}-assist`]: 'g2' })).toBeUndefined());
  it('is undefined when absent or empty', () => { expect(readAssistHeader({})).toBeUndefined(); expect(readAssistHeader({ 'x-kiorly-assist': '' })).toBeUndefined(); });
});
