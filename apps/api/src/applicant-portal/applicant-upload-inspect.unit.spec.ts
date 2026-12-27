import { inspectApplicantUpload, MAX_PDF_PAGES } from './applicant-upload-inspect';

/** Synthetic bytes only. */
const pdf = (body = '') => Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n${body}\ntrailer<<>>\n%%EOF`, 'latin1');
const png = (w: number, h: number) => { const b = Buffer.alloc(33); Buffer.from('89504e470d0a1a0a', 'hex').copy(b); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
const jpeg = (w: number, h: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xc0, 0x00, 0x0b, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);

describe('inspectApplicantUpload', () => {
  it('accepts ordinary documents', () => {
    expect(inspectApplicantUpload(pdf('2 0 obj<</Type/Page>>endobj'), 'pdf')).toBeNull();
    expect(inspectApplicantUpload(png(3000, 4000), 'png')).toBeNull();
    expect(inspectApplicantUpload(jpeg(4000, 3000), 'jpeg')).toBeNull();
    expect(inspectApplicantUpload(Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(64, 1)]), 'png')).toBeNull(); // unreadable size: left to the scanner
  });
  it('refuses decompression bombs: an image whose header states an absurd size', () => {
    expect(inspectApplicantUpload(png(65000, 65000), 'png')).toBe('IMAGE_TOO_LARGE');
    expect(inspectApplicantUpload(png(20001, 10), 'png')).toBe('IMAGE_TOO_LARGE');
    expect(inspectApplicantUpload(jpeg(30000, 30000), 'jpeg')).toBe('IMAGE_TOO_LARGE');
    expect(inspectApplicantUpload(png(0, 5), 'png')).toBe('MALFORMED');
  });
  it('refuses PDF active content, too many pages and a PDF without an end marker', () => {
    for (const a of ['/JavaScript', '/JS (app.alert(1))', '/Launch', '/EmbeddedFile', '/OpenAction', '/RichMedia']) expect(inspectApplicantUpload(pdf(`<</S${a}>>`), 'pdf')).toBe('ACTIVE_CONTENT');
    expect(inspectApplicantUpload(pdf('<</Type/Page>>'.repeat(MAX_PDF_PAGES + 1)), 'pdf')).toBe('PDF_TOO_MANY_PAGES');
    expect(inspectApplicantUpload(pdf('<</Type/Pages>>'.repeat(80)), 'pdf')).toBeNull(); // /Pages nodes are not pages
    expect(inspectApplicantUpload(Buffer.from('%PDF-1.4 truncated'), 'pdf')).toBe('MALFORMED');
  });
  it('refuses a script hidden inside an image or a PDF (polyglot)', () => {
    expect(inspectApplicantUpload(Buffer.concat([png(10, 10), Buffer.from('<script>alert(1)</script>')]), 'png')).toBe('POLYGLOT');
    expect(inspectApplicantUpload(Buffer.concat([jpeg(10, 10), Buffer.from('<?php system($_GET[0]); ?>')]), 'jpeg')).toBe('POLYGLOT');
    expect(inspectApplicantUpload(pdf('<html><body>x</body></html>'), 'pdf')).toBe('POLYGLOT');
  });
});
