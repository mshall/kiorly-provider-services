/** Pure builders for the error report and the assurance (reconciliation) report. Ids, counts and codes only: never row values, names or file names. */
export interface ErrorRow { type: string; severity: string; status: string; entity?: string; table?: string; sourceRow?: string; field?: string; resolution?: string }

const COLUMNS: Array<[keyof ErrorRow, string]> = [['severity', 'severity / الخطورة'], ['type', 'type / النوع'], ['status', 'status / الحالة'], ['entity', 'entity / الكيان'], ['table', 'table / الجدول'], ['sourceRow', 'source row / صف المصدر'], ['field', 'field / الحقل'], ['resolution', 'resolution / المعالجة']];

/** CSV cell: quoted, and formula triggers neutralised so a hostile source value cannot execute in a spreadsheet. */
export const csvCell = (v: unknown): string => { const s = String(v ?? ''); return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`; };

/** UTF-8 with BOM so Excel opens the Arabic headers correctly. */
export const errorCsv = (rows: ErrorRow[]): string => '\uFEFF' + [COLUMNS.map(([, h]) => csvCell(h)), ...rows.map((r) => COLUMNS.map(([k]) => csvCell(r[k])))].map((c) => c.join(',')).join('\r\n') + '\r\n';

export interface ReconcileInput {
  entities: string[];
  sourceRows: Array<{ entity: string | null; rows: number }>;
  planned: Record<string, number>;
  committed: Record<string, number>;
  status: string;
}
export interface EntityReconciliation { entity: string; sourceRows: number | null; planned: number; excluded: number | null; committed: number; matchesPlan: boolean | null }

/** Documents come from files, not table rows, so their source count is unknown here (null, never invented). `matchesPlan` only means something once committed. */
export function reconcile(i: ReconcileInput): EntityReconciliation[] {
  return i.entities.map((entity) => {
    const rows = i.sourceRows.filter((r) => r.entity === entity);
    const sourceRows = entity === 'documents' || !rows.length ? null : rows.reduce((n, r) => n + r.rows, 0);
    const planned = i.planned[entity] ?? 0; const committed = i.committed[entity] ?? 0;
    return { entity, sourceRows, planned, excluded: sourceRows === null ? null : sourceRows - planned, committed, matchesPlan: i.status === 'COMMITTED' ? committed === planned : null };
  });
}
