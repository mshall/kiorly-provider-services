import { csvCell, errorCsv, reconcile } from './reports';

describe('import reports', () => {
  it('neutralises spreadsheet formulas and quotes', () => {
    for (const bad of ['=HYPERLINK("x")', '+1', '-1', '@x', '\tx']) expect(csvCell(bad).startsWith(`"'`)).toBe(true);
    expect(csvCell('a"b')).toBe('"a""b"');
    expect(errorCsv([{ type: 'INVALID_VALUE', severity: 'BLOCKER', status: 'OPEN', sourceRow: '=cmd|1' }])).toContain(`"'=cmd|1"`);
  });

  it('never invents a source count and only judges the plan once committed', () => {
    const input = { entities: ['patients', 'documents', 'visits'], sourceRows: [{ entity: 'patients', rows: 10 }], planned: { patients: 8, documents: 2 }, committed: { patients: 7, documents: 2 } };
    expect(reconcile({ ...input, status: 'COMMITTED' })).toEqual([
      { entity: 'patients', sourceRows: 10, planned: 8, excluded: 2, committed: 7, matchesPlan: false },
      { entity: 'documents', sourceRows: null, planned: 2, excluded: null, committed: 2, matchesPlan: true },
      { entity: 'visits', sourceRows: null, planned: 0, excluded: null, committed: 0, matchesPlan: true },
    ]);
    expect(reconcile({ ...input, status: 'READY' }).every((e) => e.matchesPlan === null)).toBe(true);
  });
});
