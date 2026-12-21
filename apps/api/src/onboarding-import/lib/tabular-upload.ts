import { decodeText } from './encoding';
import { parseCsv, type ParsedTable } from './csv';
import { scanUpload, type MalwareScanner } from './file-scan';
import { parseXlsx } from './xlsx';

export type TabularUpload = { ok: true; sha256: string; size: number; tables: ParsedTable[]; encodingIssues: string[] } | { ok: false; sha256: string; size: number; reason: string };

/**
 * The import pipeline's front half for any tabular upload (patient data batches and the OB-21 enterprise roster share it): strict base64, quarantine
 * scan (magic-byte type sniffing, size limits, malware adapter), encoding detection, CSV or XLSX parsing. SQL dumps are refused here (rosters are tables).
 */
export async function readTabularUpload(name: string, contentBase64: string, scanner: MalwareScanner): Promise<TabularUpload> {
  const compact = String(contentBase64 ?? '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 === 1) return { ok: false, sha256: '', size: 0, reason: 'BAD_BASE64' };
  const bytes = Buffer.from(compact, 'base64');
  const safeName = String(name ?? '').replace(/[\\/\0]/g, '_').slice(0, 200);
  const v = await scanUpload(safeName, bytes, scanner);
  if (!v.ok) return { ok: false, sha256: v.sha256, size: bytes.length, reason: v.reason };
  const base = safeName.replace(/\.[^.]+$/, '');
  try {
    if (v.cls === 'CSV') { const d = decodeText(bytes); return { ok: true, sha256: v.sha256, size: bytes.length, tables: [parseCsv(d.text, base)], encodingIssues: d.issues }; }
    if (v.cls === 'XLSX') return { ok: true, sha256: v.sha256, size: bytes.length, tables: parseXlsx(bytes, base), encodingIssues: [] };
  } catch { return { ok: false, sha256: v.sha256, size: bytes.length, reason: 'UNPARSEABLE' }; }
  return { ok: false, sha256: v.sha256, size: bytes.length, reason: 'TYPE_NOT_ALLOWED' };
}
