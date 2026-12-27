/**
 * V6-B11. A call-to-action label that is a stand-in, not words for a patient: nothing but punctuation, a template slot or an authoring token. The provider page
 * leaves such a button out (the journey's own product buttons are unaffected). Deliberately narrow and whole-string: real wording must never be caught.
 * "TODO" is matched in capitals only, because "Todo" is an ordinary Spanish word.
 */
const TOKEN = /^(?:t\.?b\.?[da]\.?|x{3,}|lorem\b.*|placeholder|cta|button|label|button (?:text|label)|your (?:text|label|button)(?: here)?|(?:text|title|label) here)[\s.!:…-]*$/i;
const SLOT = /\{\{|\}\}|\$\{|^\[.*\]$|^<.*>$/;

export function isPlaceholderLabel(label: string): boolean {
  const s = label.trim();
  return !/[\p{L}\p{N}]/u.test(s) || /^TODO\b/.test(s) || TOKEN.test(s) || SLOT.test(s);
}
