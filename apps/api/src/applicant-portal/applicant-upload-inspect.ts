/**
 * Applicant document content checks (OB-14, W345), pure and run BEFORE the malware scan. The type is already sniffed from the bytes by `sniff`;
 * this adds the bounds and active-content refusals a scanner cannot be relied on for: decompression bombs (image pixel count), PDF page count,
 * PDF active content (JavaScript, launch actions, embedded files, auto-open actions) and script markers hidden inside an image or PDF (polyglots).
 */
export const MAX_IMAGE_PIXELS = 100_000_000; // 100 MP: a phone photo is 12 to 50 MP
export const MAX_IMAGE_SIDE = 20_000;
export const MAX_PDF_PAGES = 50;

export type UploadRefusal = 'IMAGE_TOO_LARGE' | 'PDF_TOO_MANY_PAGES' | 'ACTIVE_CONTENT' | 'POLYGLOT' | 'MALFORMED';

const PDF_ACTIVE = /\/(JavaScript|JS|Launch|EmbeddedFile|OpenAction|RichMedia|XFA)\b/;
const SCRIPT_MARKERS = [/<script[\s>]/i, /<\?php/i, /<%@|<%=/, /<!doctype\s+html/i, /<html[\s>]/i, /javascript:/i];

function pngSize(b: Buffer): { w: number; h: number } | null {
  if (b.length < 24 || b.subarray(12, 16).toString('latin1') !== 'IHDR') return null;
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

/** JPEG: walk the segments to the first start-of-frame marker (SOF0..SOF15 except DHT, JPG, DAC). */
function jpegSize(b: Buffer): { w: number; h: number } | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1]!;
    if (m === 0xff) { i++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    const len = b.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    if (len < 2) return null;
    i += 2 + len;
  }
  return null;
}

/** HEIC dimensions live in a nested `ispe` box: found by scanning for the box type. */
function heicSize(b: Buffer): { w: number; h: number } | null {
  const at = b.subarray(0, Math.min(b.length, 1 << 20)).indexOf('ispe', 0, 'latin1');
  if (at < 0 || at + 16 > b.length) return null;
  return { w: b.readUInt32BE(at + 8), h: b.readUInt32BE(at + 12) };
}

/** Returns the refusal reason, or null when the content is acceptable. `type` is the sniffed type. */
export function inspectApplicantUpload(buf: Buffer, type: string): UploadRefusal | null {
  if (type === 'pdf') {
    const text = buf.subarray(0, Math.min(buf.length, 5_000_000)).toString('latin1');
    if (!text.includes('%%EOF')) return 'MALFORMED';
    if (PDF_ACTIVE.test(text)) return 'ACTIVE_CONTENT';
    const pages = (text.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
    if (pages > MAX_PDF_PAGES) return 'PDF_TOO_MANY_PAGES';
  } else {
    const size = type === 'png' ? pngSize(buf) : type === 'jpeg' ? jpegSize(buf) : type === 'heic' ? heicSize(buf) : null;
    // a header whose size cannot be read is left to the type check and the scanner; a header that states an absurd size is refused (decompression bomb)
    if (size && (!size.w || !size.h)) return 'MALFORMED';
    if (size && (size.w > MAX_IMAGE_SIDE || size.h > MAX_IMAGE_SIDE || size.w * size.h > MAX_IMAGE_PIXELS)) return 'IMAGE_TOO_LARGE';
  }
  const head = buf.subarray(0, Math.min(buf.length, 1_000_000)).toString('latin1');
  if (SCRIPT_MARKERS.some((re) => re.test(head))) return 'POLYGLOT';
  return null;
}
