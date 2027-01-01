// AH-C2 N5 (W546): the group-wide copy / verify / replay tool. Unit tests always run. The database tests run when GROUP_SYNC_TEST_PG is set to an ADMIN url of a throwaway Postgres
// (they create and remove their own databases). Synthetic rows only. FIXTURE_TESTED. The same suites are then run against MUTATED copies of the tool (kill-mutation checks): every
// mutant of the comparison logic, the identity guard, the write guard, the verification and the dry-run default must make a suite fail, otherwise the suite does not prove that behaviour.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as real from './provider-group-sync.mjs';

const SELF = fileURLToPath(new URL('./provider-group-sync.mjs', import.meta.url));
const at = (hh) => `2026-12-25 ${hh}:00:00`;
const TS = 'timestamp(3) without time zone';
const spec = (o = {}) => ({ name: 'Parent', pk: ['id'], cols: ['id', 'orgRef', 'name', 'createdAt', 'updatedAt'], types: { id: 'text', orgRef: 'text', name: 'text', createdAt: TS, updatedAt: TS }, pgTypes: { id: 'text', orgRef: 'text', name: 'text', createdAt: TS, updatedAt: TS }, version: true, identity: ['orgRef', 'createdAt'], insertOnly: false, missingInTarget: [], seqs: [], ...o });
const row = (o = {}) => ({ id: 'p1', orgRef: 'org_a', name: 'secret-name', createdAt: at('08'), updatedAt: at('10'), ...o });

/** W621 (AH-C2 closure, class A): the six `Provider` rows of TEST that differ at the same version in `nextSlotAt`, `slotIndexedAt` and `syncedAt` only. Pure, synthetic values. */
export function providerUnitChecks(m) {
  const unit = { stamp: 'slotIndexedAt', values: ['nextSlotAt'] };
  const cols = ['id', 'name', 'status', 'sourceVersion', 'nextSlotAt', 'slotIndexedAt', 'syncedAt'];
  const types = Object.fromEntries(cols.map((c) => [c, ['nextSlotAt', 'slotIndexedAt', 'syncedAt'].includes(c) ? TS : 'text']));
  const pv = spec({ name: 'Provider', cols, types, pgTypes: types, version: false, identity: [], touch: ['syncedAt'], units: [unit] });
  const P = (o = {}) => ({ id: 'p1', name: 'n', status: 'ACTIVE', sourceVersion: '7', nextSlotAt: at('12'), slotIndexedAt: at('09'), syncedAt: at('09'), ...o });
  const one = (s, t, sp = pv) => m.classifyTable(sp, [s], [t]).rows[0];
  const unitOf = (r) => ({ nextSlotAt: r.nextSlotAt, slotIndexedAt: r.slotIndexedAt });
  const NULLS = { slotIndexedAt: null, nextSlotAt: null };
  const apply = (s, t) => { const r = one(s, t); return r.outcome === 'TOUCH' ? { ...t, ...Object.fromEntries(r.columns.map((c) => [c, ({ ...s, ...(r.columns.includes('slotIndexedAt') ? m.resolveUnit(unit, s, t) : {}) })[c]])) } : t; };

  // Provider nextSlotAt and slotIndexedAt differ, no other column: TOUCH, later slotIndexedAt side wins as a unit
  const src = P({ nextSlotAt: at('15'), slotIndexedAt: at('11') }); const tgt = P();
  assert.equal(one(src, tgt).outcome, 'TOUCH'); assert.deepEqual(one(src, tgt).columns.slice().sort(), ['nextSlotAt', 'slotIndexedAt']);
  assert.deepEqual(m.resolveUnit(unit, src, tgt), { slotIndexedAt: at('11'), nextSlotAt: at('15') }, 'the later slotIndexedAt is the source: both values come from the source');
  assert.equal(one(tgt, src).outcome, 'KEPT_TARGET_NEWER', 'the target holds the later slotIndexedAt: nothing is written');
  assert.deepEqual(m.resolveUnit(unit, tgt, src), { slotIndexedAt: at('11'), nextSlotAt: at('15') }, 'the winner is the same whichever side is called the source');
  // Provider nextSlotAt differs with equal slotIndexedAt: NULL pair
  const eq = one(P({ nextSlotAt: at('15') }), P());
  assert.equal(eq.outcome, 'TOUCH'); assert.deepEqual(m.resolveUnit(unit, P({ nextSlotAt: at('15') }), P()), NULLS);
  assert.equal(one(P({ nextSlotAt: at('15') }), P(NULLS)).outcome, 'KEPT_TARGET_NEWER', 'a target that already holds the NULL pair needs no write (second run)');
  // Provider either slotIndexedAt null: NULL pair
  for (const [s, t] of [[P({ slotIndexedAt: null, nextSlotAt: at('15') }), P()], [P({ nextSlotAt: at('15') }), P({ slotIndexedAt: null })], [P({ slotIndexedAt: null, nextSlotAt: at('15') }), P({ slotIndexedAt: null })]]) {
    assert.deepEqual(m.resolveUnit(unit, s, t), NULLS, 'a missing stamp on either side gives the NULL pair, never a half pair');
  }
  assert.equal(one(P({ slotIndexedAt: null, nextSlotAt: at('15') }), P()).outcome, 'TOUCH', 'the source null stamp is written as the NULL pair into a target that holds a pair');
  // Provider nextSlotAt alone is never taken per column
  const mixed = { source: P({ nextSlotAt: at('20'), slotIndexedAt: at('08') }), target: P({ nextSlotAt: at('12'), slotIndexedAt: at('09') }) };
  assert.equal(one(mixed.source, mixed.target).outcome, 'KEPT_TARGET_NEWER', 'a later nextSlotAt on the side with the earlier slotIndexedAt is not taken');
  assert.deepEqual(m.resolveUnit(unit, mixed.source, mixed.target), unitOf(mixed.target));
  assert.deepEqual(m.resolveUnit(unit, mixed.target, mixed.source), unitOf(mixed.target));
  const mixed2 = { source: P({ nextSlotAt: at('08'), slotIndexedAt: at('11') }), target: P({ nextSlotAt: at('12'), slotIndexedAt: at('09') }) };
  assert.deepEqual(m.resolveUnit(unit, mixed2.source, mixed2.target), unitOf(mixed2.source), 'an earlier nextSlotAt that belongs to the later slotIndexedAt wins with it');
  // refusals: any other differing column keeps the row a conflict (class B, C and D are never resolved by this rule)
  for (const [k, v] of [['status', 'RESTRICTED'], ['sourceVersion', '8'], ['name', 'other']]) {
    const r = one(P({ nextSlotAt: at('15'), slotIndexedAt: at('11'), [k]: v }), P());
    assert.equal(r.outcome, 'SAME_VERSION_DIFFERENT', `nextSlotAt plus ${k} differing stays SAME_VERSION_DIFFERENT`); assert.ok(r.columns.includes(k));
    assert.equal(one(P({ nextSlotAt: at('15'), [k]: v }), P()).outcome, 'SAME_VERSION_DIFFERENT', `${k} with an equal slotIndexedAt`);
  }
  assert.equal(one(P({ status: 'RESTRICTED' }), P()).outcome, 'SAME_VERSION_DIFFERENT', 'status alone');
  assert.equal(one(P({ slotIndexedAt: at('11'), nextSlotAt: at('15') }), P(), { ...pv, units: [] }).outcome, 'SAME_VERSION_DIFFERENT', 'a table without the unit has no unit rule');
  assert.equal(one(P({ slotIndexedAt: at('11') }), P(), { ...pv, cols: cols.filter((c) => c !== 'nextSlotAt'), types: { ...types, nextSlotAt: undefined }, units: [] }).outcome, 'SAME_VERSION_DIFFERENT', 'slotIndexedAt is no longer a per-column touch');
  // syncedAt keeps the later stamp, next to the unit
  const both = one(P({ nextSlotAt: at('15'), slotIndexedAt: at('11'), syncedAt: at('11') }), P());
  assert.equal(both.outcome, 'TOUCH'); assert.deepEqual(both.columns.slice().sort(), ['nextSlotAt', 'slotIndexedAt', 'syncedAt']);
  assert.equal(one(P({ nextSlotAt: at('15'), slotIndexedAt: at('11'), syncedAt: at('08') }), P()).columns.includes('syncedAt'), false, 'an earlier source syncedAt is not written');
  assert.deepEqual(one(P({ syncedAt: at('11') }), P()).columns, ['syncedAt']);
  assert.equal(one(P({ syncedAt: at('08') }), P()).outcome, 'KEPT_TARGET_NEWER');
  // the six TEST row shapes (class A of W603): every one resolves, none is a conflict, and a second run changes nothing
  const shapes = [
    ['next, index, synced; source later', P({ nextSlotAt: at('15'), slotIndexedAt: at('11'), syncedAt: at('11') }), P()],
    ['next, index, synced; target later', P(), P({ nextSlotAt: at('15'), slotIndexedAt: at('11'), syncedAt: at('11') })],
    ['next, index; source later', P({ nextSlotAt: at('15'), slotIndexedAt: at('11') }), P()],
    ['next, synced; index equal', P({ nextSlotAt: at('15'), syncedAt: at('11') }), P()],
    ['next only; index equal', P({ nextSlotAt: at('15') }), P()],
    ['next, index; target index null', P({ nextSlotAt: at('15'), slotIndexedAt: at('11') }), P({ slotIndexedAt: null })],
  ];
  const plan = m.classifyTable(pv, shapes.map(([, s], i) => ({ ...s, id: `r${i}` })), shapes.map(([, , t], i) => ({ ...t, id: `r${i}` })));
  assert.equal(plan.conflicts, 0, 'the six rows are no conflict'); assert.equal(plan.counts.SAME_VERSION_DIFFERENT, 0); assert.equal(plan.counts.TOUCH + plan.counts.KEPT_TARGET_NEWER, 6);
  for (const [name, s, t] of shapes) {
    const after = apply(s, t); const again = one(s, after);
    assert.ok(['SAME', 'KEPT_TARGET_NEWER'].includes(again.outcome), `second run changes nothing: ${name} (${again.outcome})`);
    assert.equal((after.nextSlotAt == null), (after.slotIndexedAt == null), `${name}: the pair is never half written`);
  }
  // apply writes the unit in one statement, guarded by the planned target values, and a second run is UP_TO_DATE (no TOUCH left)
  const [usql, uparams] = m.touchSql(pv, ['slotIndexedAt', 'nextSlotAt', 'syncedAt'], P({ nextSlotAt: at('15'), slotIndexedAt: at('11'), syncedAt: at('11') }), P());
  assert.match(usql, /^UPDATE "Provider" SET "slotIndexedAt" = \$1::[^,]+, "nextSlotAt" = \$2::[^,]+, "syncedAt" = \$3::/); assert.equal((usql.match(/UPDATE/g) ?? []).length, 1, 'one statement');
  assert.match(usql, /"Provider"\."slotIndexedAt" IS NOT DISTINCT FROM \$\d+::/); assert.match(usql, /"Provider"\."nextSlotAt" IS NOT DISTINCT FROM \$\d+::/);
  assert.ok(!/name|status|sourceVersion/.test(usql), 'only the unit and the stamp are written');
  assert.deepEqual(uparams.slice(0, 3), [at('11'), at('15'), at('11')]);
  const [nsql, nparams] = m.touchSql(pv, ['slotIndexedAt', 'nextSlotAt'], P({ nextSlotAt: at('15') }), P());
  assert.deepEqual(nparams.slice(0, 2), [null, null], 'the NULL pair is written as one unit'); assert.ok(!/syncedAt/.test(nsql));
  assert.throws(() => m.touchSql(pv, ['slotIndexedAt', 'nextSlotAt'], P(), undefined), 'a unit write needs the planned target row for its guard');
}

/**
 * T8-a (AH-C2 criterion 8): the orphan check. Pure, synthetic catalog fixture: the foreign keys come from the PostgreSQL catalog rows, never from a hard-coded list,
 * and every count query returns a count only. Throws on the first failure.
 */
export function orphanLogicChecks(m) {
  const catalog = [
    { name: 'Line_order_fkey', child: 'Line', parent: 'OrderLine', child_columns: ['orderId', 'sku'], parent_columns: ['orderId', 'sku'] },
    { name: 'Outside_parent_fkey', child: 'Outside', parent: 'Parent', child_columns: ['parentId'], parent_columns: ['id'] },
    { name: 'Child_parentId_fkey', child: 'Child', parent: 'Parent', child_columns: ['parentId'], parent_columns: ['id'] },
    { name: 'Node_parentId_fkey', child: 'Node', parent: 'Node', child_columns: ['parentId'], parent_columns: ['id'] },
    { name: 'Child_other_fkey', child: 'Child', parent: 'Other', child_columns: ['otherId'], parent_columns: ['id'] },
    { name: 'Event_parentId_fkey', child: 'Event', parent: 'Parent', child_columns: ['parentId'], parent_columns: ['id'] },
    { name: 'Child_nodeId_fkey', child: 'Child', parent: 'Node', child_columns: ['nodeId'], parent_columns: ['id'] },
  ];
  const names = ['Parent', 'Child', 'Event', 'Line', 'OrderLine', 'Node'];
  const shape = (f) => [f.child, f.parent, f.columns, f.parentColumns];
  const fks = m.groupForeignKeys(catalog, names);
  assert.deepEqual(fks.map(shape), [
    ['Child', 'Node', ['nodeId'], ['id']],
    ['Child', 'Parent', ['parentId'], ['id']],
    ['Event', 'Parent', ['parentId'], ['id']],
    ['Line', 'OrderLine', ['orderId', 'sku'], ['orderId', 'sku']],
    ['Node', 'Node', ['parentId'], ['id']],
  ], 'only foreign keys whose child AND parent are both in the selected group; deterministic order (child, parent, columns, constraint)');
  assert.equal(new Set(fks.map((f) => f.name)).size, fks.length, 'each catalog foreign key appears once');
  assert.deepEqual(m.groupForeignKeys([...catalog].reverse(), names).map(shape), fks.map(shape), 'the catalog row order does not change the report order');
  assert.deepEqual(m.groupForeignKeys(catalog, []), [], 'an empty group has no foreign keys');
  assert.deepEqual(m.groupForeignKeys(catalog, ['Child']), [], 'the child side alone does not put a foreign key in the group');
  assert.deepEqual(m.groupForeignKeys(catalog, ['Parent']), [], 'the parent side alone does not put a foreign key in the group');
  assert.deepEqual(m.groupForeignKeys([{ name: 'Market_line_fkey', child: 'MarketLine', parent: 'MarketOrder', child_columns: ['orderId'], parent_columns: ['id'] }], ['MarketLine', 'MarketOrder']).map(shape), [['MarketLine', 'MarketOrder', ['orderId'], ['id']]], 'any other group works: the list is not Provider-shaped');

  // One count statement per foreign key: quoted identifiers, every referencing column non-null (MATCH SIMPLE), no matching parent row.
  const sql = m.orphanSql(fks[1]);
  assert.equal(sql, 'SELECT count(*)::int AS n FROM "Child" c WHERE c."parentId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Parent" p WHERE p."id" = c."parentId")');
  const comp = m.orphanSql(fks[3]);
  assert.match(comp, /c\."orderId" IS NOT NULL AND c\."sku" IS NOT NULL/);
  assert.match(comp, /p\."orderId" = c\."orderId" AND p\."sku" = c\."sku"/);
  const self = m.orphanSql(fks[4]);
  assert.match(self, /FROM "Node" c WHERE c\."parentId" IS NOT NULL AND NOT EXISTS \(SELECT 1 FROM "Node" p WHERE p\."id" = c\."parentId"\)/);
  for (const s of [sql, comp, self]) {
    assert.equal((s.match(/count\(\*\)/g) ?? []).length, 1, 'exactly one count');
    assert.ok(!/select\s+(c\.)?\*|::text|LIMIT|OFFSET/i.test(s), 'counts only: no row columns and no row listing');
  }
  const weird = m.orphanSql({ name: 'W', child: 'Weird"Table', parent: 'Par ent', columns: ['col"umn'], parentColumns: ['id'] });
  assert.match(weird, /FROM "Weird""Table" c/); assert.match(weird, /p\."id" = c\."col""umn"/);
  assert.throws(() => m.orphanSql({ name: 'Broken', child: 'Child', parent: 'Parent', columns: ['a', 'b'], parentColumns: ['id'] }), 'a catalog row with different column counts is refused, never guessed');
  assert.throws(() => m.orphanSql({ name: 'NoColumns', child: 'Child', parent: 'Parent', columns: [], parentColumns: [] }), 'a foreign key without columns is refused');

  // a selected table that does not exist in the checked database is reported by name only, sorted, once
  assert.deepEqual(m.missingTables(['Parent', 'Child'], ['Parent', 'Child', 'Other']), [], 'all selected tables present');
  assert.deepEqual(m.missingTables(['Zeta', 'Parent', 'Alpha', 'Zeta'], ['Parent']), ['Alpha', 'Zeta'], 'unknown names only, sorted, no duplicates');
  assert.deepEqual(m.missingTables(['Parent'], []), ['Parent']);

  // The catalog query itself is the source of the list: pg_constraint and its column arrays, no table names baked in.
  assert.equal(typeof m.FK_CATALOG_SQL, 'string');
  for (const token of ['pg_constraint', 'pg_class', 'pg_attribute', "'f'", 'conkey', 'confkey', 'public']) assert.ok(m.FK_CATALOG_SQL.includes(token), `the catalog query reads ${token}`);
  assert.ok(!/"(Child|Parent|Provider|VerticalBooking)"/.test(m.FK_CATALOG_SQL), 'no table name is hard-coded in the catalog query');
}

/** Pure logic checks (no database). Throws on the first failure. */
export function logicChecks(m) {
  const one = (s, t, opt, sp = spec()) => m.classifyTable(sp, [s], t, opt).rows[0];
  const base = row();
  assert.equal(one(base, []).outcome, 'INSERT');
  assert.equal(one(base, [base]).outcome, 'SAME');
  // newer-wins: strictly newer updates, older is kept, equal-but-different is a conflict (never overwritten)
  const u = one(row({ name: 'other', updatedAt: at('11') }), [base]); assert.equal(u.outcome, 'UPDATE'); assert.deepEqual(u.columns, ['name', 'updatedAt']);
  assert.equal(one(base, [row({ name: 'other', updatedAt: at('11') })]).outcome, 'KEPT_TARGET_NEWER');
  assert.equal(one(row({ name: 'other' }), [base]).outcome, 'SAME_VERSION_DIFFERENT');
  assert.equal(m.classifyTable(spec(), [row({ name: 'other' })], [base]).conflicts, 1);
  // a row never changes tenant: any identity column difference is IDENTITY_MISMATCH even when the source is newer
  for (const [k, v] of [['orgRef', 'org_b'], ['createdAt', at('09')]]) {
    const r = one(row({ [k]: v, updatedAt: at('12') }), [base]);
    assert.equal(r.outcome, 'IDENTITY_MISMATCH', `identity column ${k}`); assert.deepEqual(r.columns.filter((c) => c === k), [k]);
  }
  // a table without a version column: equal rows are SAME, a differing row is ambiguous, a kernel (insert-only) table keeps the target row
  const nv = spec({ name: 'Event', cols: ['id', 'kind', 'createdAt'], types: { id: 'text', kind: 'text', createdAt: TS }, version: false, identity: ['createdAt'] });
  assert.equal(one({ id: 'e1', kind: 'a', createdAt: at('08') }, [{ id: 'e1', kind: 'b', createdAt: at('08') }], undefined, nv).outcome, 'SAME_VERSION_DIFFERENT');
  assert.equal(one({ id: 'e1', kind: 'a', createdAt: at('08') }, [{ id: 'e1', kind: 'a', createdAt: at('08') }], undefined, nv).outcome, 'SAME');
  assert.equal(one({ id: 'e1', kind: 'a', createdAt: at('08') }, [{ id: 'e1', kind: 'b', createdAt: at('08') }], undefined, { ...nv, insertOnly: true }).outcome, 'KEPT_TARGET_NEWER');
  // a terminal state going back, a backup that misses an old row, a column the target lacks
  const vb = spec({ name: 'VerticalBooking', cols: ['id', 'status', 'updatedAt'], types: { id: 'text', status: 'text', updatedAt: TS }, identity: [] });
  assert.equal(one({ id: 'v', status: 'HELD', updatedAt: at('12') }, [{ id: 'v', status: 'CONFIRMED', updatedAt: at('11') }], undefined, vb).outcome, 'STATE_REGRESSION');
  assert.equal(one({ id: 'v', status: 'CONFIRMED', updatedAt: at('12') }, [{ id: 'v', status: 'HELD', updatedAt: at('11') }], undefined, vb).outcome, 'UPDATE');
  assert.equal(one({ id: 'v', status: 'HELD', updatedAt: at('12') }, [{ id: 'v', status: 'CONFIRMED', updatedAt: at('11') }], undefined, spec({ name: 'Other' })).outcome, 'UPDATE', 'the state guard belongs to the named table only');
  const since = m.tsMs(at('11'));
  assert.equal(one(base, [], { since }).outcome, 'BACKUP_GAP');
  assert.equal(one(row({ updatedAt: at('12') }), [], { since }).outcome, 'INSERT');
  assert.equal(one(base, [], { since }, nv).outcome, 'INSERT', 'a table without a version has no backup gap');
  assert.equal(one(base, [base], undefined, spec({ missingInTarget: ['note'] })).outcome, 'COLUMN_MISSING_IN_TARGET');
  // W549: columns the owner stamps without moving updatedAt (TOUCH): later wins per column, earlier or equal is kept, any other column at the same version stays a conflict
  const tp = spec({ name: 'Provider', cols: ['id', 'name', 'syncedAt', 'updatedAt'], types: { id: 'text', name: 'text', syncedAt: TS, updatedAt: TS }, identity: [], touch: ['syncedAt'], pgTypes: { id: 'text', name: 'text', syncedAt: TS, updatedAt: TS } });
  const pr = (o = {}) => ({ id: 'q1', name: 'n', syncedAt: at('09'), updatedAt: at('10'), ...o });
  assert.equal(one(pr({ syncedAt: at('11') }), [pr()], undefined, tp).outcome, 'TOUCH');
  assert.deepEqual(one(pr({ syncedAt: at('11') }), [pr()], undefined, tp).columns, ['syncedAt']);
  assert.equal(one(pr({ syncedAt: at('11') }), [pr({ syncedAt: null })], undefined, tp).outcome, 'TOUCH', 'a missing stamp is earlier than any stamp');
  assert.equal(one(pr({ syncedAt: at('08') }), [pr()], undefined, tp).outcome, 'KEPT_TARGET_NEWER');
  assert.equal(one(pr({ syncedAt: null }), [pr()], undefined, tp).outcome, 'KEPT_TARGET_NEWER', 'a missing source stamp never erases one');
  assert.equal(one(pr({ syncedAt: at('11'), name: 'other' }), [pr()], undefined, tp).outcome, 'SAME_VERSION_DIFFERENT', 'another column at the same version is still ambiguous');
  assert.equal(one(pr({ syncedAt: at('11') }), [pr()], undefined, { ...tp, touch: [] }).outcome, 'SAME_VERSION_DIFFERENT', 'a table that is not listed has no touch columns');
  // the real Provider table has NO updatedAt: the same rule applies without a version
  const tn = { ...tp, version: false, cols: ['id', 'name', 'syncedAt'], types: { id: 'text', name: 'text', syncedAt: TS } };
  const pn = (o = {}) => ({ id: 'q1', name: 'n', syncedAt: at('09'), ...o });
  assert.equal(one(pn({ syncedAt: at('11') }), [pn()], undefined, tn).outcome, 'TOUCH'); assert.equal(one(pn({ syncedAt: at('08') }), [pn()], undefined, tn).outcome, 'KEPT_TARGET_NEWER');
  assert.equal(one(pn({ name: 'x' }), [pn()], undefined, tn).outcome, 'SAME_VERSION_DIFFERENT');
  assert.doesNotMatch(m.touchSql(tn, ['syncedAt'], pn({ syncedAt: at('11') }))[0], /updatedAt/, 'no version column, no version guard');
  // W621: syncedAt alone is a per-column stamp; the index pair (nextSlotAt, slotIndexedAt) is ONE unit and is never a per-column touch
  assert.deepEqual(m.TOUCH_COLUMNS, { Provider: ['syncedAt'] });
  assert.deepEqual(m.UNIT_COLUMNS, { Provider: [{ stamp: 'slotIndexedAt', values: ['nextSlotAt'] }] });
  providerUnitChecks(m);
  const [tsql, tparams] = m.touchSql(tp, ['syncedAt'], pr({ syncedAt: at('11') }));
  assert.match(tsql, /^UPDATE "Provider" SET "syncedAt" = \$1::/); assert.match(tsql, /"Provider"\."updatedAt" = \$3::/); assert.match(tsql, /"Provider"\."syncedAt" IS NULL OR "Provider"\."syncedAt" < \$4::/); assert.equal(tparams.length, 4);
  assert.ok(!/name/.test(tsql), 'only the touch columns are written');
  // determinism: shuffled input, same output and digest; no value appears in a plan
  const a = row({ id: 'p1', updatedAt: at('12') }); const b = row({ id: 'p2', updatedAt: at('12') }); const d = row({ id: 'p3', updatedAt: at('12') });
  assert.deepEqual(m.classifyTable(spec(), [d, a, b], []).rows.map((r) => r.id), ['p1', 'p2', 'p3']);
  const pl = (rows) => [{ spec: spec(), plan: m.classifyTable(spec(), rows, []), versions: new Map(rows.map((r) => [r.id, r.updatedAt])) }];
  assert.equal(m.planDigest(pl([d, a, b])), m.planDigest(pl([a, b, d])));
  assert.notEqual(m.planDigest(pl([a])), m.planDigest(pl([a, b])));
  assert.ok(!JSON.stringify(m.classifyTable(spec(), [row({ name: 'secret-name', updatedAt: at('12') })], [base])).includes('secret-name'));
  // table digest: order independent, sensitive to every column and to NULL versus empty text
  assert.equal(m.tableDigest(spec(), [a, b]), m.tableDigest(spec(), [b, a]));
  for (const c of ['orgRef', 'name', 'updatedAt']) assert.notEqual(m.tableDigest(spec(), [a]), m.tableDigest(spec(), [{ ...a, [c]: 'zz' }]), `digest sees ${c}`);
  assert.notEqual(m.tableDigest(spec(), [{ ...a, name: null }]), m.tableDigest(spec(), [{ ...a, name: '' }]));
  // timestamp texts of different precision compare as times, not as strings
  assert.equal(m.tsMs('2026-12-25 10:00:00.5') > m.tsMs('2026-12-25 10:00:00'), true);
  assert.equal(m.tsMs('2026-12-25 10:00:00.5') < m.tsMs('2026-12-25 10:00:01'), true);
  assert.equal(one(row({ updatedAt: '2026-12-25 10:00:00.5', name: 'x' }), [row({ updatedAt: '2026-12-25 10:00:00' })]).outcome, 'UPDATE');
  // foreign-key order: parents first, then by name; a cycle does not hang
  assert.deepEqual(m.fkOrder(['Child', 'Event', 'Parent'], [['Child', 'Parent'], ['Event', 'Parent']]), ['Parent', 'Child', 'Event']);
  assert.deepEqual(m.fkOrder(['B', 'A'], []), ['A', 'B']);
  assert.deepEqual(m.fkOrder(['B', 'A'], [['A', 'B'], ['B', 'A']]), ['A', 'B']);
  // T8-a: orphan check (catalog-driven foreign-key list, count statements, counts only)
  orphanLogicChecks(m);
  // the write statement carries the guards
  const sql = m.applySql(spec());
  assert.match(sql, /ON CONFLICT \("id"\) DO UPDATE SET "name" = EXCLUDED\."name", "updatedAt" = EXCLUDED\."updatedAt"/);
  assert.match(sql, /"Parent"\."updatedAt" < EXCLUDED\."updatedAt"/); assert.match(sql, /"Parent"\."orgRef" IS NOT DISTINCT FROM EXCLUDED\."orgRef"/);
  assert.match(sql, /OVERRIDING SYSTEM VALUE/); assert.ok(!/"orgRef" = EXCLUDED/.test(sql), 'an identity column is never in SET');
  assert.match(m.applySql(vb), /NOT \("VerticalBooking"\."status" IN \('CONFIRMED', 'EXPIRED', 'RELEASED'\) AND EXCLUDED\."status" = 'HELD'\)/);
  assert.match(m.applySql(nv), /DO NOTHING$/); assert.match(m.applySql({ ...spec(), insertOnly: true }), /DO NOTHING$/);
  assert.deepEqual(m.IDENTITY_NAMES, ['sub', 'dependantId', 'ownerSub', 'organizationId', 'orgRef', 'orgId', 'clinicId', 'tenantId', 'createdAt']);
  assert.deepEqual(Object.keys(m.STATE_GUARDS), ['VerticalBooking']);
  // table list: group from the map, kernel only on request, explicit list
  const map = () => ({ A: 'PROVIDER', B: 'PROVIDER', C: 'PLATFORM', K: 'ALL' });
  assert.deepEqual(m.resolveTables({ map: 'x', group: 'PROVIDER' }, map).names, ['A', 'B']);
  assert.deepEqual(m.resolveTables({ map: 'x', group: 'PROVIDER', kernel: true }, map).names, ['A', 'B', 'K']);
  assert.equal(m.resolveTables({ map: 'x', kernel: true }, map).kernel.has('K'), true);
  assert.deepEqual(m.resolveTables({ tables: 'Z,Y,Z' }).names, ['Y', 'Z']);
  // W549: excluded tables leave the list (group, kernel and explicit), and the count is reported
  assert.deepEqual(m.resolveTables({ map: 'x', group: 'PROVIDER', kernel: true, exclude: 'B,K' }, map).names, ['A']);
  assert.equal(m.resolveTables({ map: 'x', kernel: true, exclude: 'K' }, map).kernel.has('K'), false);
  assert.deepEqual(m.resolveTables({ tables: 'Z,Y,X', exclude: 'Y' }).names, ['X', 'Z']);
  assert.deepEqual(m.resolveTables({ map: 'x', exclude: 'B,A' }, map).excluded, ['A', 'B']);
}

test('logic: newer-wins classification, identity guard, conflicts, digests, foreign-key order, write statement', () => logicChecks(real));

/** Argument and refusal checks (no connection is made by the real tool). */
export async function mainChecks(real) {
  const out = []; const log = (s) => out.push(s);
  const env = { SYNC_SOURCE_URL: 'postgresql://u:p@127.0.0.1:1/a', SYNC_TARGET_URL: 'postgresql://u:p@127.0.0.1:1/b' };
  assert.equal(await real.main([], {}, log), 2);
  assert.equal(await real.main(['copy', '--tables', 'A'], {}, log), 2);
  assert.equal(await real.main(['copy'], env, log), 2, 'a table list is required');
  assert.equal(await real.main(['copy', '--tables', 'A', '--bogus'], env, log), 2);
  assert.equal(await real.main(['replay', '--tables', 'A'], env, log), 2, 'replay needs the cutover time');
  assert.equal(await real.main(['copy', '--tables', 'A', '--since', at('10')], env, log), 2, '--since belongs to replay');
  assert.equal(await real.main(['replay', '--tables', 'A', '--since', 'not-a-time'], env, log), 2);
  assert.equal(await real.main(['verify', '--tables', 'A', '--apply'], env, log), 2);
  assert.equal(await real.main(['verify', '--tables', 'A', '--mode', 'other'], env, log), 2);
  // W549: the freeze time belongs to copy and verify, the cutover time to replay and verify covered; never both; both must be times
  assert.equal(await real.main(['replay', '--tables', 'A', '--since', at('10'), '--as-of', at('09')], env, log), 2, '--as-of does not belong to replay');
  assert.equal(await real.main(['copy', '--tables', 'A', '--as-of', 'not-a-time'], env, log), 2);
  assert.equal(await real.main(['verify', '--tables', 'A', '--since', at('10')], env, log), 2, '--since on verify needs --mode covered');
  assert.equal(await real.main(['verify', '--tables', 'A', '--mode', 'covered', '--as-of', at('09'), '--since', at('10')], env, log), 2, '--as-of and --since exclude each other');
  const same = { SYNC_SOURCE_URL: 'postgresql://u:p@127.0.0.1:1/shared', SYNC_TARGET_URL: 'postgresql://u:p@127.0.0.1:1/shared' };
  assert.equal(await real.main(['copy', '--tables', 'A', '--apply', '--confirm-target', 'shared'], same, log), 4);
  assert.match(out.at(-1), /SAME_DATABASE/);
  assert.ok(!out.join('\n').includes('u:p'), 'no connection string is printed');
  // T8-a: orphans is read-only, takes a table list and the database to check (SYNC_TARGET_URL), and no write / time / mode flag belongs to it
  assert.equal(await real.main(['orphans'], env, log), 2, 'orphans needs a table list');
  assert.equal(await real.main(['orphans', '--tables', 'A', '--apply'], env, log), 2);
  assert.equal(await real.main(['orphans', '--tables', 'A', '--confirm-target', 'b'], env, log), 2);
  assert.equal(await real.main(['orphans', '--tables', 'A', '--mode', 'covered'], env, log), 2);
  assert.equal(await real.main(['orphans', '--tables', 'A', '--since', at('10')], env, log), 2);
  assert.equal(await real.main(['orphans', '--tables', 'A', '--as-of', at('10')], env, log), 2);
  assert.equal(await real.main(['orphans', '--tables', 'A'], {}, log), 2, 'the database to check is required');
  assert.equal(await real.main(['orphans', '--tables', 'A', '--bogus'], env, log), 2);
  // D4: a selection that resolves to 0 tables never passes silently (wrong map path or group), and an unreadable map is refused too
  const MAP = 'apps/api/boundaries/generated/model-databases.json';
  const zero = await real.main(['verify', '--map', 'wrong.json', '--group', 'NOPE'], env, log, () => ({ A: 'PROVIDER', K: 'ALL' }));
  assert.equal(zero, 2, 'a group that selects 0 tables exits 2');
  const msg = out[out.length - 1]; assert.ok(msg.includes(MAP) && msg.includes('NOPE'), `the message names the map path and the group: ${msg}`);
  assert.equal(await real.main(['verify', '--map', MAP, '--group', 'PROVIDER', '--exclude', 'A'], env, log, () => ({ A: 'PROVIDER' })), 2, 'excluding everything is 0 tables');
  assert.equal(await real.main(['verify', '--map', MAP], env, log, () => ({})), 2, 'an empty map exits 2');
  assert.equal(await real.main(['verify', '--tables', ','], env, log), 2, 'an empty explicit list exits 2');
  assert.equal(await real.main(['verify', '--map', '/nonexistent/model-databases.json'], env, log), 2, 'a missing map file exits 2');
  assert.match(out[out.length - 1], /cannot read the table list/);
  // D4 follow-up: an unreadable or malformed map names the right map and the path tried; a value flag with no value is a usage error
  for (const [label, rd] of [['missing', () => { throw new Error('ENOENT: no such file'); }], ['malformed', () => { throw new SyntaxError('Unexpected token'); }], ['null', () => null]]) {
    assert.equal(await real.main(['verify', '--map', 'tried/x.json'], env, log, rd), 2, `${label} map exits 2`);
    const m = out[out.length - 1]; assert.ok(m.includes(MAP) && m.includes('tried/x.json'), `${label} map: the message names the right map and the path tried: ${m}`);
  }
  for (const f of ['--group', '--exclude', '--since', '--as-of', '--confirm-target', '--map', '--tables', '--mode']) {
    assert.equal(await real.main(['verify', '--map', MAP, f], env, log, () => ({ A: 'PROVIDER' })), 2, `${f} with no value exits 2`);
    assert.match(out[out.length - 1], /usage/, `${f} with no value prints the usage`);
  }
  assert.equal(await real.main(['verify', '--map', MAP, '--group', '--kernel'], env, log, () => ({ A: 'PROVIDER' })), 2, 'a flag is not taken as the value of --group');
}

test('main: usage, missing input, same database refused, flags that belong to other commands (no connection is made)', () => mainChecks(real));

const ADMIN = process.env.GROUP_SYNC_TEST_PG;
const dbTest = ADMIN ? test : test.skip;
const T = '"createdAt" TIMESTAMP(3) NOT NULL DEFAULT \'2026-12-25 08:00:00\'';
const U = '"updatedAt" TIMESTAMP(3) NOT NULL';
const DDL = `
CREATE TABLE "Parent" ("id" TEXT PRIMARY KEY, "orgRef" TEXT NOT NULL, "name" TEXT NOT NULL, ${T}, ${U});
CREATE TABLE "Child" ("id" TEXT PRIMARY KEY, "parentId" TEXT NOT NULL REFERENCES "Parent"("id"), "orgRef" TEXT NOT NULL, "qty" INT NOT NULL, "amount" NUMERIC(20,6), "meta" JSONB, "tags" TEXT[], ${T}, ${U});
CREATE TABLE "Event" ("id" TEXT PRIMARY KEY, "parentId" TEXT NOT NULL REFERENCES "Parent"("id"), "kind" TEXT NOT NULL, ${T});
CREATE TABLE "Counter" ("id" INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, "label" TEXT NOT NULL, ${U});
CREATE TABLE "OutboxEvent" ("id" TEXT PRIMARY KEY, "aggregateType" TEXT NOT NULL, "status" TEXT NOT NULL, ${T});
CREATE TABLE "VerticalBooking" ("id" TEXT PRIMARY KEY, "sub" TEXT NOT NULL, "orgRef" TEXT NOT NULL, "holdRef" TEXT NOT NULL UNIQUE, "status" TEXT NOT NULL, ${T}, ${U});
CREATE TABLE "Other" ("id" TEXT PRIMARY KEY);`;
const TABLES = ['Parent', 'Child', 'Event', 'Counter', 'OutboxEvent', 'VerticalBooking'];

/** Database checks against a REAL PostgreSQL. `m` is the module under test (the real tool or a mutant). Throws on the first failure. */
export async function dbChecks(m, admin) {
  const { default: pg } = await import('pg');
  const stamp = `${process.pid}_${Math.random().toString(36).slice(2, 8)}`; const P = `gs_plat_${stamp}`; const Q = `gs_prov_${stamp}`;
  const urlOf = (db) => { const u = new URL(admin); u.pathname = `/${db}`; return u.toString(); };
  const root = new pg.Client({ connectionString: admin }); await root.connect();
  await root.query(`CREATE DATABASE "${P}"`); await root.query(`CREATE DATABASE "${Q}"`);
  const plat = new pg.Client({ connectionString: urlOf(P) }); const prov = new pg.Client({ connectionString: urlOf(Q) });
  await plat.connect(); await prov.connect();
  const dir = mkdtempSync(join(tmpdir(), 'gs-')); const mapFile = join(dir, 'map.json');
  writeFileSync(mapFile, JSON.stringify({ Parent: 'PROVIDER', Child: 'PROVIDER', Event: 'PROVIDER', Counter: 'PROVIDER', VerticalBooking: 'PROVIDER', OutboxEvent: 'ALL', Other: 'PLATFORM' }));
  try {
    await plat.query(DDL); await prov.query(DDL);
    // fixture writes bypass the user triggers (replica role) so that the source guard below never gets in the way of the fixtures
    const fx = async (c, sql, params) => { await c.query("SET session_replication_role = 'replica'"); try { return await c.query(sql, params); } finally { await c.query("SET session_replication_role = 'origin'"); } };
    const guardSource = async (c) => { await c.query(`CREATE OR REPLACE FUNCTION no_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'the source was written'; END $$`); for (const t of TABLES) await c.query(`CREATE OR REPLACE TRIGGER no_write BEFORE INSERT OR UPDATE OR DELETE ON "${t}" FOR EACH STATEMENT EXECUTE FUNCTION no_write()`); };
    const unguard = async (c) => { for (const t of TABLES) await c.query(`DROP TRIGGER IF EXISTS no_write ON "${t}"`); };
    const snap = async (c) => { const r = []; for (const t of [...TABLES, 'Other']) r.push((await c.query(`SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS d FROM "${t}" x`)).rows[0].d); return r.join(','); };
    const count = async (c, t) => (await c.query(`SELECT count(*)::int AS n FROM "${t}"`)).rows[0].n;
    const out = []; const log = (s) => { try { out.push(JSON.parse(s)); } catch { out.push({ text: s }); } }; const last = () => out.at(-1);
    const run = (cmd, extra, env) => m.main([cmd, '--map', mapFile, ...extra], env, log);
    const envCopy = { SYNC_SOURCE_URL: urlOf(P), SYNC_TARGET_URL: urlOf(Q), KX_ENV: 'test' };
    const envBack = { SYNC_SOURCE_URL: urlOf(Q), SYNC_TARGET_URL: urlOf(P), KX_ENV: 'test' };

    // ---- the platform database: the owner of the data before the cutover
    await fx(plat, `INSERT INTO "Parent" VALUES ('p1','org_a','secret-name-1','2026-12-25 08:00:00','2026-12-25 09:00:00'), ('p2','org_b','secret-name-2','2026-12-25 08:00:00','2026-12-25 09:00:00')`);
    await fx(plat, `INSERT INTO "Child" VALUES ('c1','p1','org_a',5,12.500000,'{"k":[1,2]}','{a,b}','2026-12-25 08:00:00','2026-12-25 09:00:00'), ('c2','p2','org_b',7,NULL,NULL,NULL,'2026-12-25 08:00:00','2026-12-25 09:00:00')`);
    await fx(plat, `INSERT INTO "Event" VALUES ('e1','p1','created','2026-12-25 08:30:00')`);
    await fx(plat, `INSERT INTO "Counter" ("label","updatedAt") VALUES ('one','2026-12-25 09:00:00'), ('two','2026-12-25 09:00:00'), ('three','2026-12-25 09:00:00')`);
    await fx(plat, `INSERT INTO "OutboxEvent" VALUES ('o1','Parent','PENDING','2026-12-25 08:00:00'), ('o2','Wallet','PENDING','2026-12-25 08:00:00')`);
    await fx(plat, `INSERT INTO "VerticalBooking" VALUES ('v1','sub_a','org_a','hold_1','CONFIRMED','2026-12-25 08:00:00','2026-12-25 11:00:00')`);
    await fx(plat, `INSERT INTO "Other" VALUES ('x1')`);
    await guardSource(plat); // any write to the SOURCE raises: a tool that writes the source fails here, not silently
    const platBefore = await snap(plat); const provBefore = await snap(prov);

    // ---- COPY: dry-run default, refusals, then one confirmed write
    assert.equal(await run('copy', ['--kernel'], envCopy), 0);
    assert.equal(last().status, 'PLANNED'); assert.equal(last().dryRun, true); assert.equal(last().counts.INSERT, 10, 'every owned row is planned, the outbox row of another aggregate is not');
    const digest = last().digest; assert.deepEqual(await snap(prov), provBefore);
    assert.ok(!/secret-name|org_a|org_b/.test(JSON.stringify(last())), 'no value is printed');
    assert.equal(await run('copy', ['--kernel'], envCopy), 0); assert.equal(last().digest, digest, 'deterministic');
    assert.equal(await run('copy', ['--kernel', '--apply'], { ...envCopy, KX_ENV: undefined }), 4); assert.equal(last().reason, 'ENVIRONMENT_NOT_AUTHORISED');
    for (const bad of ['live', 'prod', 'TEST']) { assert.equal(await run('copy', ['--apply', '--confirm-target', Q], { ...envCopy, KX_ENV: bad }), 4); assert.equal(last().reason, 'ENVIRONMENT_NOT_AUTHORISED', bad); }
    assert.equal(await run('copy', ['--apply'], envCopy), 4); assert.equal(last().reason, 'WRITE_NOT_CONFIRMED');
    assert.equal(await run('copy', ['--apply', '--confirm-target', P], envCopy), 4); assert.equal(last().reason, 'WRITE_NOT_CONFIRMED');
    assert.equal(await run('copy', ['--apply', '--confirm-target', Q], { ...envCopy, SYNC_TARGET_URL: urlOf(P) }), 4); assert.equal(last().reason, 'SAME_DATABASE');
    assert.deepEqual(await snap(prov), provBefore); assert.deepEqual(await snap(plat), platBefore);
    await plat.query('CREATE TABLE "Extra" ("id" TEXT PRIMARY KEY)');
    assert.equal(await m.main(['copy', '--tables', 'Extra'], envCopy, log), 4); assert.equal(last().reason, 'TARGET_TABLE_MISSING'); await plat.query('DROP TABLE "Extra"');
    assert.equal(await run('copy', ['--kernel', '--apply', '--confirm-target', Q], envCopy), 0);
    assert.equal(last().status, 'APPLIED'); assert.equal(last().written, 10); assert.equal(await count(prov, 'OutboxEvent'), 1, 'only the outbox rows of this group move'); assert.equal(await count(prov, 'Other'), 0, 'a table of another owner never moves');
    assert.deepEqual(await snap(plat), platBefore, 'the source is unchanged');
    assert.equal(await run('copy', ['--kernel', '--apply', '--confirm-target', Q], envCopy), 0); assert.equal(last().status, 'UP_TO_DATE'); assert.equal(last().written, 0);
    assert.equal(await run('verify', ['--kernel', '--mode', 'equal'], envCopy), 0); assert.equal(last().status, 'VERIFIED');
    assert.equal((await prov.query(`INSERT INTO "Counter" ("label","updatedAt") VALUES ('probe','2026-12-25 13:00:00') RETURNING "id"`)).rows[0].id, 4, 'the identity sequence continues after the copied rows');
    await prov.query(`DELETE FROM "Counter" WHERE "id" = 4`);
    // verification sees a column that changed without a version, and a missing row; a second copy repairs the missing row
    await prov.query(`UPDATE "Child" SET "qty" = 99 WHERE "id" = 'c1'`);
    assert.equal(await run('verify', ['--mode', 'equal'], envCopy), 5); assert.equal(last().status, 'MISMATCH'); assert.equal(last().bad[0].table, 'Child');
    await prov.query(`UPDATE "Child" SET "qty" = 5 WHERE "id" = 'c1'`);
    await prov.query(`DELETE FROM "Child" WHERE "id" = 'c2'`);
    assert.equal(await run('verify', ['--mode', 'equal'], envCopy), 5); assert.deepEqual(last().bad[0].missing, ['c2']);
    assert.equal(await run('copy', ['--apply', '--confirm-target', Q], envCopy), 0); assert.equal(last().written, 1);
    assert.equal(await run('verify', ['--mode', 'equal'], envCopy), 0);
    await unguard(plat);

    // ---- the Provider writes after the cutover (T0 = 12:00), the platform side also changes one row
    const T0 = '2026-12-25T12:00:00Z';
    await prov.query(`UPDATE "Parent" SET "name" = 'secret-new-p1', "updatedAt" = '2026-12-25 13:00:00' WHERE "id" = 'p1'`);          // newer in the Provider: UPDATE
    await prov.query(`INSERT INTO "Parent" VALUES ('p3','org_a','secret-p3','2026-12-25 12:30:00','2026-12-25 13:00:00')`);        // new parent
    await prov.query(`INSERT INTO "Child" VALUES ('a_child3','p3','org_a',1,NULL,'{"n":1}','{x}','2026-12-25 12:30:00','2026-12-25 13:00:00')`); // a child whose id sorts before its parent's table: foreign-key order
    await prov.query(`INSERT INTO "Event" VALUES ('e2','p3','after','2026-12-25 12:31:00')`);
    await prov.query(`INSERT INTO "VerticalBooking" VALUES ('v2','sub_b','org_a','hold_2','HELD','2026-12-25 12:40:00','2026-12-25 12:40:00')`);
    await prov.query(`INSERT INTO "Counter" ("label","updatedAt") VALUES ('five','2026-12-25 13:00:00')`);
    await plat.query(`UPDATE "Parent" SET "name" = 'platform-later', "updatedAt" = '2026-12-25 14:00:00' WHERE "id" = 'p2'`);       // the platform copy is newer than the Provider's p2: kept
    await guardSource(prov);
    const platMid = await snap(plat); const provMid = await snap(prov);

    // ---- REPLAY: dry run, the cutover time is required, a confirmed write, idempotence, verification
    assert.equal(await run('replay', [], envBack), 2);
    assert.equal(await run('replay', ['--since', T0], envBack), 0); assert.equal(last().status, 'PLANNED'); assert.equal(last().dryRun, true);
    assert.equal(last().counts.INSERT, 5); assert.equal(last().counts.UPDATE, 1); assert.equal(last().counts.KEPT_TARGET_NEWER, 1); assert.equal(last().counts.SAME, 7);
    assert.ok(!/secret-|org_a|org_b/.test(JSON.stringify(last())), 'no value is printed'); assert.deepEqual(await snap(plat), platMid);
    assert.equal(await run('replay', ['--since', T0, '--apply'], envBack), 4); assert.equal(last().reason, 'WRITE_NOT_CONFIRMED');
    assert.equal(await run('replay', ['--since', T0, '--apply', '--confirm-target', Q], envBack), 4); assert.equal(last().reason, 'WRITE_NOT_CONFIRMED'); assert.deepEqual(await snap(plat), platMid);
    assert.equal(await run('replay', ['--since', T0, '--apply', '--confirm-target', P], { ...envBack, KX_ENV: 'live' }), 4); assert.equal(last().reason, 'ENVIRONMENT_NOT_AUTHORISED');
    assert.equal(await run('replay', ['--since', T0, '--apply', '--confirm-target', P], { ...envBack, KX_ENV: 'live', GROUP_SYNC_LIVE_GATE_RECORD: 'recorded' }), 0, 'a LIVE write needs the recorded gate and then works'); assert.equal(last().written, 6);
    // (the line above proved the gate record is honoured on this scratch pair; put the platform side back to the state before it, then run the TEST path)
    await plat.query(`DELETE FROM "Event" WHERE "id" = 'e2'`); await plat.query(`DELETE FROM "Child" WHERE "id" = 'a_child3'`); await plat.query(`DELETE FROM "VerticalBooking" WHERE "id" = 'v2'`); await plat.query(`DELETE FROM "Counter" WHERE "label" = 'five'`); await plat.query(`DELETE FROM "Parent" WHERE "id" = 'p3'`);
    await plat.query(`UPDATE "Parent" SET "name" = 'secret-name-1', "updatedAt" = '2026-12-25 09:00:00' WHERE "id" = 'p1'`);
    assert.equal(await run('replay', ['--since', T0, '--apply', '--confirm-target', P], envBack), 0);
    assert.equal(last().status, 'APPLIED'); assert.equal(last().written, 6);
    const g = async (sql) => (await plat.query(sql)).rows;
    assert.deepEqual(await g(`SELECT "name","orgRef" FROM "Parent" WHERE "id" IN ('p1','p2','p3') ORDER BY "id"`), [{ name: 'secret-new-p1', orgRef: 'org_a' }, { name: 'platform-later', orgRef: 'org_b' }, { name: 'secret-p3', orgRef: 'org_a' }]);
    assert.equal((await g(`SELECT "qty","amount"::text AS a,"meta"::text AS m,"tags"::text AS t FROM "Child" WHERE "id" = 'a_child3'`))[0].m, '{"n": 1}');
    assert.equal(await count(plat, 'Event'), 2); assert.equal(await count(plat, 'VerticalBooking'), 2);
    assert.deepEqual(await snap(prov), provMid, 'the Provider database is never written by a replay');
    assert.equal((await plat.query(`INSERT INTO "Counter" ("label","updatedAt") VALUES ('six','2026-12-25 15:00:00') RETURNING "id"`)).rows[0].id, 6, 'the platform sequence moved past the replayed row');
    await plat.query(`DELETE FROM "Counter" WHERE "id" = 6`);
    assert.equal(await run('replay', ['--since', T0, '--apply', '--confirm-target', P], envBack), 0); assert.equal(last().status, 'UP_TO_DATE'); assert.equal(last().written, 0);
    assert.equal(await run('verify', ['--mode', 'covered'], envBack), 0); assert.equal(last().status, 'VERIFIED');
    await plat.query(`DELETE FROM "Child" WHERE "id" = 'a_child3'`);
    assert.equal(await run('verify', ['--mode', 'covered'], envBack), 5); assert.equal(last().bad[0].table, 'Child');
    assert.equal(await run('replay', ['--since', T0, '--apply', '--confirm-target', P], envBack), 0); assert.equal(last().written, 1);

    // ---- conflicts: each one is reported by id and column names, exit 3, and NOTHING is written (not even the valid rows of the same plan)
    await prov.query("SET session_replication_role = 'replica'"); // fixtures on the guarded source from here on
    const provNow = async () => snap(prov);
    const conflict = async (name, fixture, undo, expect, extra = [], env = envBack) => {
      await fixture();
      try {
        const before = await snap(plat); const provSnap = await provNow();
        assert.equal(await run('replay', ['--since', T0, ...extra], env), 3, `${name} (plan)`); const plan = last();
        assert.equal(await run('replay', ['--since', T0, '--apply', '--confirm-target', P, ...extra], env), 3, `${name} (apply)`);
        assert.ok(['CONFLICTS', 'ABORTED'].includes(last().status), name); assert.equal(last().applied ?? 0, 0);
        assert.deepEqual(await snap(plat), before, `${name}: nothing written`); assert.deepEqual(await provNow(), provSnap);
        expect(plan, last());
      } finally { await undo(); }
    };
    const findRow = (plan, table, outcome) => plan.tablesWithChanges.find((t) => t.table === table).rows.find((r) => r.outcome === outcome);
    await conflict('tenant change', () => prov.query(`UPDATE "Parent" SET "orgRef" = 'org_b', "updatedAt" = '2026-12-25 15:00:00' WHERE "id" = 'p1'`), () => prov.query(`UPDATE "Parent" SET "orgRef" = 'org_a', "updatedAt" = '2026-12-25 13:00:00' WHERE "id" = 'p1'`),
      (plan) => { const r = findRow(plan, 'Parent', 'IDENTITY_MISMATCH'); assert.equal(r.outcome, 'IDENTITY_MISMATCH'); assert.deepEqual(r.columns, ['orgRef']); });
    await conflict('same version, different content', () => prov.query(`UPDATE "Parent" SET "name" = 'secret-other', "updatedAt" = '2026-12-25 14:00:00' WHERE "id" = 'p2'`), () => prov.query(`UPDATE "Parent" SET "name" = 'secret-name-2', "updatedAt" = '2026-12-25 09:00:00' WHERE "id" = 'p2'`),
      (plan) => { const r = findRow(plan, 'Parent', 'SAME_VERSION_DIFFERENT'); assert.equal(r.outcome, 'SAME_VERSION_DIFFERENT'); assert.deepEqual(r.columns, ['name']); });
    await conflict('terminal state back to HELD', async () => { await plat.query(`UPDATE "VerticalBooking" SET "status" = 'RELEASED', "updatedAt" = '2026-12-25 12:45:00' WHERE "id" = 'v2'`); await prov.query(`UPDATE "VerticalBooking" SET "updatedAt" = '2026-12-25 12:50:00' WHERE "id" = 'v2'`); },
      async () => { await plat.query(`UPDATE "VerticalBooking" SET "status" = 'HELD', "updatedAt" = '2026-12-25 12:40:00' WHERE "id" = 'v2'`); await prov.query(`UPDATE "VerticalBooking" SET "updatedAt" = '2026-12-25 12:40:00' WHERE "id" = 'v2'`); },
      (plan) => { const r = findRow(plan, 'VerticalBooking', 'STATE_REGRESSION'); assert.equal(r.outcome, 'STATE_REGRESSION'); assert.deepEqual(r.columns, ['status']); });
    await conflict('a row older than the cutover is missing', () => prov.query(`INSERT INTO "Parent" VALUES ('p5','org_a','secret-p5','2026-12-25 07:00:00','2026-12-25 09:00:00')`), () => prov.query(`DELETE FROM "Parent" WHERE "id" = 'p5'`),
      (plan) => { const r = findRow(plan, 'Parent', 'BACKUP_GAP'); assert.equal(r.outcome, 'BACKUP_GAP'); assert.equal(r.id, 'p5'); });
    await conflict('append-only row with different content', () => prov.query(`UPDATE "Event" SET "kind" = 'changed' WHERE "id" = 'e1'`), () => prov.query(`UPDATE "Event" SET "kind" = 'created' WHERE "id" = 'e1'`),
      (plan) => { const r = findRow(plan, 'Event', 'SAME_VERSION_DIFFERENT'); assert.equal(r.outcome, 'SAME_VERSION_DIFFERENT'); assert.deepEqual(r.columns, ['kind']); });
    await conflict('the Provider table has a column the target lacks', () => prov.query(`ALTER TABLE "Event" ADD COLUMN "note" TEXT`), () => prov.query(`ALTER TABLE "Event" DROP COLUMN "note"`),
      (plan) => { const r = findRow(plan, 'Event', 'COLUMN_MISSING_IN_TARGET'); assert.equal(r.outcome, 'COLUMN_MISSING_IN_TARGET'); assert.deepEqual(r.columns, ['note']); });
    // a unique violation aborts the whole transaction, even for the valid rows of the same plan
    await plat.query(`INSERT INTO "VerticalBooking" VALUES ('v8','sub_y','org_a','hold_p_only','HELD','2026-12-25 12:00:00','2026-12-25 12:00:00')`); // a platform-only booking holds the reference
    await prov.query(`INSERT INTO "Parent" VALUES ('p6','org_a','secret-p6','2026-12-25 12:30:00','2026-12-25 13:00:00')`);
    await prov.query(`INSERT INTO "VerticalBooking" VALUES ('v9','sub_z','org_a','hold_p_only','HELD','2026-12-25 12:41:00','2026-12-25 12:41:00')`);
    {
      const before = await snap(plat);
      assert.equal(await run('replay', ['--since', T0, '--apply', '--confirm-target', P], envBack), 3);
      assert.equal(last().status, 'ABORTED'); assert.equal(last().reason, 'UNIQUE_VIOLATION'); assert.equal(typeof last().constraint, 'string'); assert.deepEqual(await snap(plat), before, 'the valid row p6 was rolled back too');
      await prov.query(`DELETE FROM "VerticalBooking" WHERE "id" = 'v9'`); await plat.query(`DELETE FROM "VerticalBooking" WHERE "id" = 'v8'`);
      const before2 = await snap(plat);
      // a foreign key violation (the parent is not part of this run) aborts as well
      await prov.query(`INSERT INTO "Child" VALUES ('c9','p6','org_a',1,NULL,NULL,NULL,'2026-12-25 12:30:00','2026-12-25 13:00:00')`);
      assert.equal(await m.main(['replay', '--tables', 'Child', '--since', T0, '--apply', '--confirm-target', P], envBack, log), 3);
      assert.equal(last().reason, 'FOREIGN_KEY_VIOLATION'); assert.deepEqual(await snap(plat), before2);
      await prov.query(`DELETE FROM "Child" WHERE "id" = 'c9'`);
      // the target changes under the run (a trigger swallows one insert, like a concurrent writer would): everything rolls back
      await plat.query(`CREATE FUNCTION swallow() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."id" = 'e_race' THEN RETURN NULL; END IF; RETURN NEW; END $$`);
      await plat.query(`CREATE TRIGGER swallow BEFORE INSERT ON "Event" FOR EACH ROW EXECUTE FUNCTION swallow()`);
      await prov.query(`INSERT INTO "Event" VALUES ('e_race','p6','race','2026-12-25 12:50:00')`);
      assert.equal(await run('replay', ['--since', T0, '--apply', '--confirm-target', P], envBack), 3);
      assert.equal(last().status, 'ABORTED'); assert.equal(last().reason, 'TARGET_CHANGED'); assert.deepEqual(await snap(plat), before2);
      await plat.query('DROP TRIGGER swallow ON "Event"'); await prov.query(`DELETE FROM "Event" WHERE "id" = 'e_race'`); await prov.query(`DELETE FROM "Parent" WHERE "id" = 'p6'`);
    }

    // ---- kernel table: insert-only. A differing outbox row is kept, never a conflict, and never copied back over
    await prov.query(`UPDATE "OutboxEvent" SET "status" = 'SENT' WHERE "id" = 'o1'`);
    assert.equal(await run('replay', ['--since', T0, '--kernel'], envBack), 0); assert.equal(last().counts.KEPT_TARGET_NEWER >= 1, true);
    assert.equal(await run('copy', ['--kernel'], envCopy), 0, 'the same difference in the copy direction is no conflict either');
    await prov.query(`UPDATE "OutboxEvent" SET "status" = 'PENDING' WHERE "id" = 'o1'`);

    // ---- the guards of the write statement itself (the last line of defence when the target changed after the plan)
    const sp = spec({ name: 'VerticalBooking', cols: ['id', 'sub', 'orgRef', 'holdRef', 'status', 'createdAt', 'updatedAt'], identity: ['sub', 'orgRef', 'createdAt'] });
    sp.types = Object.fromEntries(sp.cols.map((c) => [c, c.endsWith('At') ? TS : 'text'])); sp.pgTypes = sp.types;
    const sql = (id, sub, status, upd) => plat.query(m.applySql(sp), [id, sub, 'org_a', `hold_${id}`, status, at('08'), upd]).then((r) => r.rowCount);
    await fx(plat, `INSERT INTO "VerticalBooking" VALUES ('g1','sub_a','org_a','hold_g1','CONFIRMED','2026-12-25 08:00:00','2026-12-25 11:00:00')`);
    assert.equal(await sql('g1', 'sub_a', 'CONFIRMED', at('10')), 0, 'an older version never overwrites');
    assert.equal(await sql('g1', 'sub_a', 'CONFIRMED', at('11')), 0, 'the same version never overwrites');
    assert.equal(await sql('g1', 'sub_other', 'CONFIRMED', at('15')), 0, 'a newer row of another tenant never overwrites');
    assert.equal(await sql('g1', 'sub_a', 'HELD', at('15')), 0, 'a terminal state never goes back to HELD');
    assert.equal(await sql('g1', 'sub_a', 'RELEASED', at('15')), 1, 'a newer version of the same tenant is written');
  } finally {
    await plat.end(); await prov.end(); rmSync(dir, { recursive: true, force: true });
    await root.query(`DROP DATABASE IF EXISTS "${P}" WITH (FORCE)`); await root.query(`DROP DATABASE IF EXISTS "${Q}" WITH (FORCE)`); await root.end();
  }
}


/**
 * W549: the freeze-time and cutover-time windows of the kernel tables, and the table exclusion. Its own tiny database pair: `KvState` is a kernel table WITH a version (the shared
 * `svcport` nonces that the other services keep writing), `NewOnly` exists only in the Provider database (the tables created by the Provider migrations, absent from `platform`).
 */
export async function kernelChecks(m, admin) {
  const { default: pg } = await import('pg');
  const stamp = `${process.pid}_${Math.random().toString(36).slice(2, 8)}`; const P = `gk_plat_${stamp}`; const Q = `gk_prov_${stamp}`;
  const urlOf = (db) => { const u = new URL(admin); u.pathname = `/${db}`; return u.toString(); };
  const root = new pg.Client({ connectionString: admin }); await root.connect();
  await root.query(`CREATE DATABASE "${P}"`); await root.query(`CREATE DATABASE "${Q}"`);
  const plat = new pg.Client({ connectionString: urlOf(P) }); const prov = new pg.Client({ connectionString: urlOf(Q) });
  await plat.connect(); await prov.connect();
  const dir = mkdtempSync(join(tmpdir(), 'gk-')); const mapFile = join(dir, 'map.json');
  writeFileSync(mapFile, JSON.stringify({ Parent: 'PROVIDER', Provider: 'PROVIDER', NewOnly: 'PROVIDER', KvState: 'ALL' }));
  const KDDL = `CREATE TABLE "KvState" ("key" TEXT PRIMARY KEY, "value" JSONB NOT NULL, ${U}); CREATE TABLE "Provider" ("id" TEXT PRIMARY KEY, "name" TEXT NOT NULL, "syncedAt" TIMESTAMP(3), "nextSlotAt" TIMESTAMP(3), "slotIndexedAt" TIMESTAMP(3)); CREATE TABLE "Parent" ("id" TEXT PRIMARY KEY, "orgRef" TEXT NOT NULL, "name" TEXT NOT NULL, ${T}, ${U});`;
  try {
    await plat.query(KDDL); await prov.query(`${KDDL} CREATE TABLE "NewOnly" ("id" TEXT PRIMARY KEY)`);
    const out = []; const log = (s) => { try { out.push(JSON.parse(s)); } catch { out.push({ text: s }); } }; const last = () => out.at(-1);
    const run = (cmd, extra, env) => m.main([cmd, '--map', mapFile, '--kernel', ...extra], env, log);
    const envCopy = { SYNC_SOURCE_URL: urlOf(P), SYNC_TARGET_URL: urlOf(Q), KX_ENV: 'test' };
    const envBack = { SYNC_SOURCE_URL: urlOf(Q), SYNC_TARGET_URL: urlOf(P), KX_ENV: 'test' };
    const kv = (c, key, val, upd) => c.query(`INSERT INTO "KvState" VALUES ($1, $2::jsonb, $3) ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = EXCLUDED."updatedAt"`, [key, JSON.stringify(val), upd]);
    const keys = async (c) => (await c.query(`SELECT "key" FROM "KvState" ORDER BY 1`)).rows.map((r) => r.key);
    const FREEZE = '2026-12-25T10:00:00Z'; const T0 = '2026-12-25T12:00:00Z';

    // ---- the platform before the freeze: one Provider key, two nonces of the other services
    await kv(plat, 'own.key', { v: 1 }, '2026-12-25 09:00:00'); await kv(plat, 'svc:a', { n: 1 }, '2026-12-25 09:00:00'); await kv(plat, 'svc:b', { n: 2 }, '2026-12-25 09:00:00');
    await plat.query(`INSERT INTO "Parent" VALUES ('p1','org_a','secret-name','2026-12-25 08:00:00','2026-12-25 09:00:00')`);
    assert.equal(await run('copy', ['--as-of', FREEZE], envCopy), 0); assert.equal(last().status, 'PLANNED'); assert.equal(last().counts.INSERT, 4); assert.equal(last().asOf, FREEZE); assert.equal(last().sourceAbsent, 1, 'a table only the Provider has is absent from the source, not an error');
    assert.equal(await run('copy', ['--as-of', FREEZE, '--apply', '--confirm-target', Q], envCopy), 0); assert.equal(last().written, 4);
    assert.equal(await run('verify', ['--mode', 'equal', '--as-of', FREEZE], envCopy), 0); assert.equal(last().status, 'VERIFIED');
    // ---- after the freeze the other services keep writing: a nonce is updated, a new one appears
    await kv(plat, 'svc:a', { n: 9 }, '2026-12-25 11:00:00'); await kv(plat, 'svc:c', { n: 3 }, '2026-12-25 11:00:00');
    assert.equal(await run('verify', ['--mode', 'equal'], envCopy), 5, 'without the freeze time the churn of other services fails the check'); assert.equal(last().bad[0].table, 'KvState');
    assert.equal(await run('verify', ['--mode', 'equal', '--as-of', FREEZE], envCopy), 0, 'with the freeze time it is covered'); assert.equal(last().status, 'VERIFIED');
    assert.equal(await run('copy', ['--as-of', FREEZE, '--apply', '--confirm-target', Q], envCopy), 0); assert.equal(last().status, 'UP_TO_DATE', 'rows newer than the freeze are not copied');
    assert.deepEqual(await keys(prov), ['own.key', 'svc:a', 'svc:b']);
    // a Provider key written just before the freeze is part of the final delta; one just after is not
    await kv(plat, 'own.key', { v: 2 }, '2026-12-25 09:59:59'); await kv(plat, 'late.key', { v: 1 }, '2026-12-25 10:00:01');
    assert.equal(await run('verify', ['--mode', 'equal', '--as-of', FREEZE], envCopy), 5, 'a change before the freeze that is not copied yet fails the check'); assert.equal(last().bad[0].table, 'KvState');
    assert.equal(await run('copy', ['--as-of', FREEZE, '--apply', '--confirm-target', Q], envCopy), 0); assert.equal(last().written, 1);
    assert.equal(await run('verify', ['--mode', 'equal', '--as-of', FREEZE], envCopy), 0);
    assert.deepEqual(await keys(prov), ['own.key', 'svc:a', 'svc:b'], 'late.key (after the freeze) stays out');
    // flags that do not belong together
    assert.equal(await run('copy', ['--as-of', FREEZE, '--since', T0], envCopy), 2); assert.equal(await run('replay', ['--since', T0, '--as-of', FREEZE], envBack), 2);

    // ---- W549: a column the owner stamps without moving updatedAt (Provider.syncedAt): the later stamp is copied alone, never a conflict, and a newer target stamp is kept
    await plat.query(`INSERT INTO "Provider" VALUES ('q1','n1','2026-12-25 09:00:00'), ('q2','n2','2026-12-25 09:00:00')`);
    await prov.query(`INSERT INTO "Provider" VALUES ('q1','n1','2026-12-25 09:00:00'), ('q2','n2','2026-12-25 09:30:00')`);
    await plat.query(`UPDATE "Provider" SET "syncedAt" = '2026-12-25 09:45:00' WHERE "id" = 'q1'`);
    assert.equal(await run('copy', ['--as-of', FREEZE], envCopy), 0); assert.equal(last().counts.TOUCH, 1); assert.equal(last().counts.KEPT_TARGET_NEWER, 1); assert.equal(last().counts.SAME_VERSION_DIFFERENT, 0);
    assert.equal(await run('verify', ['--mode', 'equal', '--as-of', FREEZE], envCopy), 5); assert.equal(last().bad[0].table, 'Provider');
    assert.equal(await run('copy', ['--as-of', FREEZE, '--apply', '--confirm-target', Q], envCopy), 0); assert.equal(last().written, 1);
    assert.deepEqual((await prov.query(`SELECT "id","name","syncedAt"::text AS s FROM "Provider" ORDER BY 1`)).rows, [{ id: 'q1', name: 'n1', s: '2026-12-25 09:45:00' }, { id: 'q2', name: 'n2', s: '2026-12-25 09:30:00' }]);
    assert.equal(await run('copy', ['--as-of', FREEZE, '--apply', '--confirm-target', Q], envCopy), 0); assert.equal(last().status, 'UP_TO_DATE');
    await plat.query(`UPDATE "Provider" SET "name" = 'changed' WHERE "id" = 'q1'`);
    assert.equal(await run('copy', ['--as-of', FREEZE], envCopy), 3, 'a column that is not a touch column at the same version is a conflict'); assert.equal(last().counts.SAME_VERSION_DIFFERENT, 1);
    await plat.query(`UPDATE "Provider" SET "name" = 'n1' WHERE "id" = 'q1'`);

    // ---- W621 (class A of the six TEST rows): nextSlotAt and slotIndexedAt move as ONE unit, in one statement, the later non-null slotIndexedAt wins both, equal or missing gives the NULL pair, syncedAt keeps the later stamp
    await plat.query(`DELETE FROM "Provider"`); await prov.query(`DELETE FROM "Provider"`);
    const pvRows = async (c) => (await c.query(`SELECT "id","name","syncedAt"::text AS s,"nextSlotAt"::text AS n,"slotIndexedAt"::text AS i FROM "Provider" ORDER BY 1`)).rows;
    const ins = (c, id, name, sync, next, idx) => c.query(`INSERT INTO "Provider" ("id","name","syncedAt","nextSlotAt","slotIndexedAt") VALUES ($1,$2,$3,$4,$5)`, [id, name, sync, next, idx]);
    for (const [id, sync, next, idx] of [['u1', '2026-12-25 09:30:00', '2026-12-25 15:00:00', '2026-12-25 11:00:00'], ['u2', '2026-12-25 09:00:00', '2026-12-25 15:00:00', '2026-12-25 09:00:00'], ['u3', '2026-12-25 09:00:00', '2026-12-25 20:00:00', '2026-12-25 08:00:00'], ['u4', '2026-12-25 09:00:00', '2026-12-25 15:00:00', null]]) await ins(plat, id, 'n', sync, next, idx);
    for (const [id, sync, next, idx] of [['u1', '2026-12-25 09:00:00', '2026-12-25 12:00:00', '2026-12-25 09:00:00'], ['u2', '2026-12-25 09:00:00', '2026-12-25 12:00:00', '2026-12-25 09:00:00'], ['u3', '2026-12-25 09:00:00', '2026-12-25 12:00:00', '2026-12-25 09:00:00'], ['u4', '2026-12-25 09:00:00', '2026-12-25 12:00:00', '2026-12-25 09:00:00']]) await ins(prov, id, 'n', sync, next, idx);
    assert.equal(await run('copy', ['--as-of', FREEZE], envCopy), 0, 'no conflict'); assert.equal(last().counts.TOUCH, 3); assert.equal(last().counts.KEPT_TARGET_NEWER, 1); assert.equal(last().counts.SAME_VERSION_DIFFERENT, 0);
    assert.equal(await run('copy', ['--as-of', FREEZE, '--apply', '--confirm-target', Q], envCopy), 0); assert.equal(last().status, 'APPLIED'); assert.equal(last().written, 3, 'one statement per row');
    assert.deepEqual(await pvRows(prov), [
      { id: 'u1', name: 'n', s: '2026-12-25 09:30:00', n: '2026-12-25 15:00:00', i: '2026-12-25 11:00:00' }, // later slotIndexedAt in the source: both values from the source, and the later syncedAt
      { id: 'u2', name: 'n', s: '2026-12-25 09:00:00', n: null, i: null }, // equal stamps, nextSlotAt differs: the NULL pair
      { id: 'u3', name: 'n', s: '2026-12-25 09:00:00', n: '2026-12-25 12:00:00', i: '2026-12-25 09:00:00' }, // the target holds the later slotIndexedAt: kept, the source nextSlotAt is never taken alone
      { id: 'u4', name: 'n', s: '2026-12-25 09:00:00', n: null, i: null }, // a missing source stamp: the NULL pair
    ]);
    assert.equal(await run('copy', ['--as-of', FREEZE, '--apply', '--confirm-target', Q], envCopy), 0); assert.equal(last().status, 'UP_TO_DATE', 'a second run changes nothing'); assert.equal(last().written, 0);
    // any other differing column is still a conflict and nothing is written
    const pvBefore = await pvRows(prov);
    await plat.query(`UPDATE "Provider" SET "name" = 'changed', "nextSlotAt" = '2026-12-25 18:00:00' WHERE "id" = 'u1'`);
    assert.equal(await run('copy', ['--as-of', FREEZE], envCopy), 3, 'nextSlotAt plus another column is a conflict'); assert.equal(last().counts.SAME_VERSION_DIFFERENT, 1);
    assert.equal(await run('copy', ['--as-of', FREEZE, '--apply', '--confirm-target', Q], envCopy), 3); assert.equal(last().applied, 0); assert.deepEqual(await pvRows(prov), pvBefore);
    // the guarded write: a target row that changed after the plan is not overwritten by the unit statement
    const ts3 = 'timestamp(3) without time zone'; const pvSpec = { name: 'Provider', pk: ['id'], version: false, units: [{ stamp: 'slotIndexedAt', values: ['nextSlotAt'] }], pgTypes: { id: 'text', nextSlotAt: ts3, slotIndexedAt: ts3, syncedAt: ts3 } };
    const planned = { id: 'u2', nextSlotAt: null, slotIndexedAt: null }; const [gsql, gparams] = m.touchSql(pvSpec, ['slotIndexedAt', 'nextSlotAt'], { id: 'u2', nextSlotAt: '2026-12-25 15:00:00', slotIndexedAt: '2026-12-25 11:00:00' }, { ...planned, nextSlotAt: '2026-12-25 12:00:00', slotIndexedAt: '2026-12-25 09:00:00' });
    assert.equal((await prov.query(gsql, gparams)).rowCount, 0, 'the target pair is now NULL, not the planned pair: no row is written');
    assert.deepEqual((await pvRows(prov)).find((r) => r.id === 'u2'), { id: 'u2', name: 'n', s: '2026-12-25 09:00:00', n: null, i: null });
    await plat.query(`DELETE FROM "Provider"`); await prov.query(`DELETE FROM "Provider"`);

    // ---- CP-08a (V7 9b gate): the six class-A rows in the ROLLBACK direction (source = the Provider database, target = platform): the replay dry run exits 0 with 0 SAME_VERSION_DIFFERENT, the apply repairs all six, a second run is UP_TO_DATE
    for (let i = 1; i <= 6; i++) {
      await ins(plat, `a${i}`, 'n', '2026-12-25 10:00:00', '2026-12-25 11:00:00', '2026-12-25 08:00:00');
      await ins(prov, `a${i}`, 'n', `2026-12-25 10:0${i}:00`, '2026-12-25 12:00:00', `2026-12-25 09:0${i}:00`);
    }
    // a seventh row of the OTHER shape: the platform copy holds the later slotIndexedAt and syncedAt, so the Provider side must not overwrite it (KEPT_TARGET_NEWER, never a conflict)
    await ins(plat, 'a7', 'n', '2026-12-25 10:30:00', '2026-12-25 12:00:00', '2026-12-25 09:30:00');
    await ins(prov, 'a7', 'n', '2026-12-25 10:00:00', '2026-12-25 11:00:00', '2026-12-25 08:00:00');
    assert.equal(await run('replay', ['--since', T0, '--tables', 'Provider'], envBack), 0, 'replay dry run exits 0'); assert.equal(last().status, 'PLANNED');
    const cc = last().counts; assert.equal(cc.TOUCH, 6); assert.equal(cc.KEPT_TARGET_NEWER, 1);
    assert.equal(cc.SAME_VERSION_DIFFERENT + cc.IDENTITY_MISMATCH + cc.STATE_REGRESSION + cc.BACKUP_GAP + cc.COLUMN_MISSING_IN_TARGET, 0, 'no conflict of any kind');
    assert.equal(await run('replay', ['--since', T0, '--tables', 'Provider', '--apply', '--confirm-target', P], envBack), 0); assert.equal(last().status, 'APPLIED'); assert.equal(last().written, 6);
    assert.equal(await run('replay', ['--since', T0, '--tables', 'Provider', '--apply', '--confirm-target', P], envBack), 0); assert.equal(last().status, 'UP_TO_DATE'); assert.equal(last().written, 0);
    assert.deepEqual((await pvRows(plat)).filter((r) => r.id !== 'a7'), (await pvRows(prov)).filter((r) => r.id !== 'a7'), 'after the replay platform equals the Provider copy for the six rows');
    assert.deepEqual((await pvRows(plat)).find((r) => r.id === 'a7'), { id: 'a7', name: 'n', s: '2026-12-25 10:30:00', n: '2026-12-25 12:00:00', i: '2026-12-25 09:30:00' }, 'the newer platform row is kept untouched');
    await plat.query(`DELETE FROM "Provider"`); await prov.query(`DELETE FROM "Provider"`);

    // ---- the Provider writes after the cutover, the platform purges an expired nonce and does not have the Provider-only table
    await kv(prov, 'new.key', { v: 1 }, '2026-12-25 13:00:00'); await kv(prov, 'own.key', { v: 3 }, '2026-12-25 13:00:00');
    await prov.query(`INSERT INTO "Parent" VALUES ('p2','org_a','secret-p2','2026-12-25 12:30:00','2026-12-25 13:00:00')`);
    await prov.query(`INSERT INTO "NewOnly" VALUES ('n1')`);
    await plat.query(`DELETE FROM "KvState" WHERE "key" = 'svc:b'`);
    assert.equal(await run('replay', ['--since', T0], envBack), 4); assert.equal(last().reason, 'TARGET_TABLE_MISSING'); assert.equal(last().table, 'NewOnly');
    assert.equal(await run('replay', ['--since', T0, '--exclude', 'NewOnly'], envBack), 0, 'a kernel row older than the cutover that the platform purged is not a backup gap');
    assert.equal(last().status, 'PLANNED'); assert.equal(last().excluded, 1); assert.equal(last().counts.INSERT, 2); assert.equal(last().counts.UPDATE, 1); assert.equal(last().since, T0);
    assert.ok(!/secret-p2/.test(JSON.stringify(last())), 'no value is printed');
    const before = await keys(plat);
    assert.equal(await run('replay', ['--since', T0, '--exclude', 'NewOnly', '--apply', '--confirm-target', P], envBack), 0); assert.equal(last().status, 'APPLIED'); assert.equal(last().written, 3);
    assert.deepEqual(await keys(plat), [...before, 'new.key'].sort(), 'the purged nonce is not resurrected, the new Provider key arrives');
    assert.equal((await plat.query(`SELECT "value"->>'v' AS v FROM "KvState" WHERE "key" = 'own.key'`)).rows[0].v, '3');
    assert.equal(await run('replay', ['--since', T0, '--exclude', 'NewOnly', '--apply', '--confirm-target', P], envBack), 0); assert.equal(last().status, 'UP_TO_DATE');
    assert.equal(await run('verify', ['--mode', 'covered', '--since', T0, '--exclude', 'NewOnly'], envBack), 0); assert.equal(last().status, 'VERIFIED');
    assert.equal(await run('verify', ['--mode', 'covered', '--exclude', 'NewOnly'], envBack), 5, 'without the cutover time the purged nonce is a missing row'); assert.equal(last().bad[0].table, 'KvState');
    await kv(prov, 'late2.key', { v: 1 }, '2026-12-25 14:00:00');
    assert.equal(await run('verify', ['--mode', 'covered', '--since', T0, '--exclude', 'NewOnly'], envBack), 5, 'a Provider write after the cutover that was not replayed fails the check'); assert.equal(last().bad[0].table, 'KvState');
  } finally {
    await plat.end(); await prov.end(); rmSync(dir, { recursive: true, force: true });
    await root.query(`DROP DATABASE IF EXISTS "${P}" WITH (FORCE)`); await root.query(`DROP DATABASE IF EXISTS "${Q}" WITH (FORCE)`); await root.end();
  }
}

/**
 * T8-a (AH-C2 criterion 8): the orphan check against a REAL scratch database (PostgreSQL 18 in CI). The foreign keys come from the catalog of the scratch database: two
 * single-column keys into "Parent" (one NOT NULL, one nullable), one composite key, one self-reference and one key whose child is outside the selected group. Clean
 * fixture: every count is 0, exit 0. Negative control: delete one parent row with the foreign-key triggers bypassed (replica mode) -> exactly 1 orphan reported, exit 5.
 */
export async function orphanDbChecks(m, admin) {
  const { default: pg } = await import('pg');
  const stamp = `${process.pid}_${Math.random().toString(36).slice(2, 8)}`; const Q = `go_orph_${stamp}`;
  const urlOf = (db) => { const u = new URL(admin); u.pathname = `/${db}`; return u.toString(); };
  const root = new pg.Client({ connectionString: admin }); await root.connect();
  await root.query(`CREATE DATABASE "${Q}"`);
  const c = new pg.Client({ connectionString: urlOf(Q) }); await c.connect();
  const dir = mkdtempSync(join(tmpdir(), 'go-')); const mapFile = join(dir, 'map.json');
  writeFileSync(mapFile, JSON.stringify({ Parent: 'PROVIDER', Child: 'PROVIDER', OptionalChild: 'PROVIDER', Node: 'PROVIDER', OrderLine: 'PROVIDER', Line: 'PROVIDER', Outside: 'PLATFORM', Unrelated: 'PLATFORM' }));
  const TABLES = ['Parent', 'Child', 'OptionalChild', 'Node', 'OrderLine', 'Line', 'Outside', 'Unrelated'];
  const DDL = `
    CREATE TABLE "Parent" ("id" TEXT PRIMARY KEY, "orgRef" TEXT NOT NULL, "name" TEXT NOT NULL);
    CREATE TABLE "Child" ("id" TEXT PRIMARY KEY, "parentId" TEXT NOT NULL REFERENCES "Parent"("id"), "qty" INT NOT NULL);
    CREATE TABLE "OptionalChild" ("id" TEXT PRIMARY KEY, "parentId" TEXT REFERENCES "Parent"("id"));
    CREATE TABLE "Node" ("id" TEXT PRIMARY KEY, "parentId" TEXT REFERENCES "Node"("id"));
    CREATE TABLE "OrderLine" ("orderId" TEXT NOT NULL, "sku" TEXT NOT NULL, "qty" INT NOT NULL, PRIMARY KEY ("orderId", "sku"));
    CREATE TABLE "Line" ("id" TEXT PRIMARY KEY, "orderId" TEXT NOT NULL, "sku" TEXT NOT NULL, FOREIGN KEY ("orderId", "sku") REFERENCES "OrderLine"("orderId", "sku"));
    CREATE TABLE "Outside" ("id" TEXT PRIMARY KEY, "parentId" TEXT REFERENCES "Parent"("id"));
    CREATE TABLE "Unrelated" ("id" TEXT PRIMARY KEY);`;
  try {
    await c.query(DDL);
    await c.query(`INSERT INTO "Parent" VALUES ('parent-secret-one','org_a','name-secret-one'), ('parent-secret-two','org_b','name-secret-two')`);
    await c.query(`INSERT INTO "Child" VALUES ('child-orphan-secret-id','parent-secret-one',1), ('child-two','parent-secret-two',2)`);
    await c.query(`INSERT INTO "OptionalChild" VALUES ('optional-one','parent-secret-one'), ('optional-null',NULL)`);
    await c.query(`INSERT INTO "Node" VALUES ('node-root',NULL), ('node-child','node-root')`);
    await c.query(`INSERT INTO "OrderLine" VALUES ('order-1','sku-a',1), ('order-2','sku-b',2)`);
    await c.query(`INSERT INTO "Line" VALUES ('line-1','order-1','sku-a'), ('line-2','order-2','sku-b')`);
    await c.query(`INSERT INTO "Outside" VALUES ('outside-1','parent-secret-two')`);
    const snap = async () => { const r = []; for (const t of TABLES) r.push((await c.query(`SELECT count(*)::int AS n, coalesce(md5(string_agg(x::text, '|' ORDER BY x::text)), '') AS d FROM "${t}" x`)).rows[0]); return JSON.stringify(r); };
    const out = []; const log = (s) => { try { out.push(JSON.parse(s)); } catch { out.push({ text: s }); } }; const last = () => out.at(-1);
    const env = { SYNC_TARGET_URL: urlOf(Q) }; // no SYNC_SOURCE_URL: orphans reads ONE database (the one to check), read only
    const run = (extra = [], e = env) => m.main(['orphans', '--map', mapFile, ...extra], e, log);
    const shape = (r) => [r.child, r.parent, r.columns, r.count];

    // clean fixture: 4 catalog foreign keys between the group tables, 0 orphans
    const before = await snap();
    assert.equal(await run(), 0, 'a clean fixture passes'); assert.equal(last().status, 'CLEAN'); assert.equal(last().command, 'orphans');
    assert.equal(last().tables, 6); assert.equal(last().foreignKeys, 4); assert.equal(last().orphans, 0);
    assert.deepEqual(last().counts.map(shape), [
      ['Child', 'Parent', ['parentId'], 0],
      ['Line', 'OrderLine', ['orderId', 'sku'], 0],
      ['Node', 'Node', ['parentId'], 0],
      ['OptionalChild', 'Parent', ['parentId'], 0],
    ]);
    assert.deepEqual(await snap(), before, 'the check is read only');
    const cleanText = JSON.stringify(last()); assert.ok(!/secret|child-orphan|child-two|node-root|org_a|org_b/.test(cleanText), 'counts only: no row value and no row id is printed');
    assert.equal(await run(['--apply']), 2, '--apply does not belong to orphans'); assert.equal(await run(['--confirm-target', Q]), 2); assert.equal(await run(['--mode', 'covered']), 2);
    assert.equal(await m.main(['orphans', '--map', mapFile], {}, log), 2, 'the database to check is required');
    assert.equal(await run(['--kernel']), 0, '--kernel simply adds the ALL tables to the selected group'); assert.equal(last().orphans, 0);

    // negative control: delete ONE parent row that ONE child references (FK triggers bypassed with the replica role)
    await c.query("SET session_replication_role = 'replica'");
    assert.equal((await c.query(`DELETE FROM "Parent" WHERE "id" = 'parent-secret-two'`)).rowCount, 1);
    assert.equal(await run(), 5, 'a seeded parent deletion makes orphans exit 5'); assert.equal(last().status, 'ORPHANS');
    assert.equal(last().orphans, 1, 'exactly one orphan is reported'); assert.equal(last().foreignKeys, 4);
    assert.deepEqual(last().counts.map(shape), [
      ['Child', 'Parent', ['parentId'], 1],
      ['Line', 'OrderLine', ['orderId', 'sku'], 0],
      ['Node', 'Node', ['parentId'], 0],
      ['OptionalChild', 'Parent', ['parentId'], 0],
    ]);
    const badText = JSON.stringify(last()); assert.ok(!/secret|child-orphan|child-two|node-root|org_a|org_b/.test(badText), 'the failure prints the count only, never the orphan row');
    // only foreign keys between two tables of the group: with the child alone selected, its key is not in the group
    assert.equal(await run(['--tables', 'Child']), 0); assert.equal(last().status, 'CLEAN'); assert.equal(last().foreignKeys, 0); assert.equal(last().orphans, 0);
    assert.equal(await run(['--exclude', 'Child']), 0, 'excluding the child table leaves no orphan it could report'); assert.equal(last().foreignKeys, 3); assert.equal(last().orphans, 0);

    // restore the parent, then the composite key negative control: delete ONE OrderLine, its Line row (two columns) becomes the only orphan
    await c.query(`INSERT INTO "Parent" VALUES ('parent-secret-two','org_b','name-secret-two')`);
    assert.equal(await run(), 0); assert.equal(last().orphans, 0);
    assert.equal((await c.query(`DELETE FROM "OrderLine" WHERE "orderId" = 'order-2' AND "sku" = 'sku-b'`)).rowCount, 1);
    assert.equal(await run(), 5); assert.equal(last().orphans, 1); assert.equal(last().counts.find((x) => x.child === 'Line').count, 1, 'a composite key is matched on both columns');
    assert.equal(last().counts.find((x) => x.child === 'Child').count, 0);
    await c.query(`INSERT INTO "OrderLine" VALUES ('order-2','sku-b',2)`);
    assert.equal(await run(), 0);

    // self-referencing key: delete ONE root node, its child becomes the only orphan
    assert.equal((await c.query(`DELETE FROM "Node" WHERE "id" = 'node-root'`)).rowCount, 1);
    assert.equal(await run(), 5); assert.equal(last().orphans, 1); assert.equal(last().counts.find((x) => x.child === 'Node').count, 1, 'a self-referencing foreign key is counted too');
    await c.query(`INSERT INTO "Node" VALUES ('node-root',NULL)`);
    assert.equal(await run(), 0, 'the restored fixture is clean again');
    // a typo'd or missing table is refused (exit 4), never a CLEAN check with fewer foreign keys; the message lists the unknown names only
    out.length = 0;
    assert.equal(await run(['--tables', 'Parent,Chlid,Nodee']), 4, 'an unknown table is refused'); assert.equal(last().status, 'REFUSED'); assert.equal(last().reason, 'TARGET_TABLE_MISSING');
    assert.deepEqual(last().tables, ['Chlid', 'Nodee'], 'only the unknown names are listed'); assert.ok(!/secret|org_a|org_b|Parent/.test(JSON.stringify(last())), 'no row value and no known table name in the refusal');
    assert.ok(!out.some((x) => x.status === 'CLEAN'), 'no CLEAN line is printed for an unknown table');
    assert.equal(await run(['--tables', 'Parent,Child']), 0, 'known tables are unchanged'); assert.equal(last().status, 'CLEAN'); assert.equal(last().foreignKeys, 1);
    // the nullable key of OptionalChild stays NULL in one row and is never an orphan (MATCH SIMPLE: any NULL means no reference)
    assert.equal((await c.query(`SELECT count(*)::int AS n FROM "OptionalChild" WHERE "parentId" IS NULL`)).rows[0].n, 1);
  } finally {
    await c.end(); rmSync(dir, { recursive: true, force: true });
    await root.query(`DROP DATABASE IF EXISTS "${Q}" WITH (FORCE)`); await root.end();
  }
}

dbTest('database: orphans reads the foreign keys from the catalog, counts only, 0 on a clean fixture and exit 5 with exactly 1 on a seeded parent deletion', async () => orphanDbChecks(real, ADMIN));

dbTest('database: kernel tables honour the freeze time (--as-of) and the cutover time (--since), a Provider-only table is excluded from a replay', async () => kernelChecks(real, ADMIN));

dbTest('database: dry-run default, confirmed write only, copy, verify, newer-wins replay, identity guard, idempotence, conflicts write nothing, the source is never written', async () => dbChecks(real, ADMIN));

/**
 * Kill-mutation checks. Each mutant changes ONE thing in a copy of the tool; its suite must FAIL. `once` makes sure the text exists exactly once, so a refactor of the tool cannot
 * turn a mutant into a no-op that "survives" or "dies" for the wrong reason.
 */
const MUTANTS = [
  // comparison logic (no database needed)
  ['logic', 'older source overwrites (sv < tv becomes sv > tv)', 'if (sv < tv) return', 'if (sv > tv) return'],
  ['logic', 'equal versions are kept instead of conflicting', 'if (sv === tv) return', 'if (false) return'],
  ['logic', 'equal version counted as older (sv < tv becomes sv <= tv)', 'if (sv < tv) return', 'if (sv <= tv) return'],
  ['logic', 'identity change allowed', 'if (ident.length) return', 'if (false) return'],
  ['logic', 'a table without a version overwrites', 'if (!spec.version) return', 'if (false) return'],
  ['logic', 'insert-only tables conflict', 'if (spec.insertOnly) return', 'if (false) return'],
  ['logic', 'state regression allowed', 'if (guard && guard.terminal.includes(t[guard.column]) && s[guard.column] === guard.initial) return', 'if (false) return'],
  ['logic', 'backup gap ignored', 'sv <= opt.since', 'false'],
  ['logic', 'a missing target column is ignored', 'if (spec.missingInTarget?.length) return', 'if (false) return'],
  ['logic', 'rows no longer sorted (non deterministic)', '[...source].sort((x, y) => cmp(keyOf(spec, x), keyOf(spec, y))).map', '[...source].map'],
  ['logic', 'versions compared as text', 'const sv = spec.version ? tsMs(s[VERSION]) : NaN;', 'const sv = spec.version ? String(s[VERSION]) : NaN;'],
  ['logic', 'identity list loses orgRef', "'organizationId', 'orgRef', 'orgId'", "'organizationId', 'orgId'"],
  ['logic', 'identity list loses createdAt', "'tenantId', 'createdAt']", "'tenantId']"],
  ['logic', 'the state guard applies to every table', 'const guard = STATE_GUARDS[spec.name];\n  const rows', 'const guard = STATE_GUARDS.VerticalBooking;\n  const rows'],
  ['logic', 'the digest ignores the last column', 'spec.cols.map((c) => (r[c] == null', 'spec.cols.slice(0, -1).map((c) => (r[c] == null'],
  ['logic', 'the digest treats NULL as empty', "(r[c] == null ? '\\u0002' : r[c])", "(r[c] == null ? '' : r[c])"],
  ['logic', 'the digest depends on the row order', 'for (const r of [...rows].sort((x, y) => cmp(keyOf(spec, x), keyOf(spec, y)))) h.update', 'for (const r of rows) h.update'],
  ['logic', 'foreign-key order ignores the edges', 'if (set.has(child) && set.has(parent) && child !== parent) deps', 'if (false) deps'],
  ['logic', 'foreign-key order picks the last ready table', 'out.push(ready[0]); left.delete(ready[0]);', 'out.push(ready.at(-1)); left.delete(ready.at(-1));'],
  ['logic', 'the SQL no longer guards the version', '`${t}.${q(VERSION)} < EXCLUDED.${q(VERSION)}`', '`TRUE`'],
  ['logic', 'the SQL no longer guards the identity', '...spec.identity.map((c) => `${t}.${q(c)} IS NOT DISTINCT FROM EXCLUDED.${q(c)}`)', '...[]'],
  ['logic', 'the SQL no longer guards the state', 'if (guard) where.push', 'if (false) where.push'],
  ['logic', 'identity columns are overwritten', 'const mutable = cols.filter((c) => !spec.pk.includes(c) && !spec.identity.includes(c));', 'const mutable = cols.filter((c) => !spec.pk.includes(c));'],
  ['logic', 'identity columns of the generated key are refused', ' OVERRIDING SYSTEM VALUE', ''],
  ['logic', 'replay does not need the cutover time', "if (o.cmd === 'replay' && o.since === undefined)", 'if (false)'],
  ['logic', 'a touch difference is a conflict again', "if ((touch.length || units.length) && diff.every((c) => touch.includes(c) || units.some((u) => unitCols(u).includes(c))) && (!spec.version || sv === tv)) {", 'if (false) {'],
  ['logic', 'any difference counts as a touch', 'diff.every((c) => touch.includes(c) || units.some((u) => unitCols(u).includes(c)))', 'diff.some((c) => touch.includes(c) || units.some((u) => unitCols(u).includes(c)))'],
  // W621: the index unit (Provider nextSlotAt and slotIndexedAt)
  ['logic', 'W621 unit: the winning side is swapped (the earlier slotIndexedAt wins)', 'tsMs(s[u.stamp]) > tsMs(t[u.stamp]) ? s : t', 'tsMs(s[u.stamp]) > tsMs(t[u.stamp]) ? t : s'],
  ['logic', 'W621 unit: nextSlotAt is taken per column (the later nextSlotAt wins on its own)', 'cols.map((c) => [c, w[c] ?? null])', 'cols.map((c) => [c, (c === u.stamp ? w : (tsMs(s[c]) > tsMs(t[c]) ? s : t))[c] ?? null])'],
  ['logic', 'W621 unit: equal or missing stamps take the source instead of the NULL pair', 'return Object.fromEntries(cols.map((c) => [c, null]));', 'return Object.fromEntries(cols.map((c) => [c, s[c] ?? null]));'],
  ['logic', 'W621 unit: a missing stamp on one side still picks a winner', 'if (s[u.stamp] != null && t[u.stamp] != null && tsMs(s[u.stamp]) !== tsMs(t[u.stamp]))', 'if (tsMs(s[u.stamp]) !== tsMs(t[u.stamp]))'],
  ['logic', 'W621 unit: only the stamp moves, the value column is left behind', 'return unitCols(u).some((c) => !sameValue(spec, c, want[c], t[c])) ? unitCols(u) : []', 'return unitCols(u).some((c) => !sameValue(spec, c, want[c], t[c])) ? [u.stamp] : []'],
  ['logic', 'W621 unit: a result equal to the target is still written (second run never UP_TO_DATE)', 'return unitCols(u).some((c) => !sameValue(spec, c, want[c], t[c])) ? unitCols(u) : []', 'return unitCols(u)'],
  ['logic', 'W621 unit: the unit write has no planned-target guard', 'for (const c of inUnit) where.push(`${t}.${q(c)} IS NOT DISTINCT FROM ${p(target[c] ?? null, spec.pgTypes[c])}`);', ''],
  ['logic', 'W621 unit: the write ignores the resolved values and copies the source', 'for (const u of units) Object.assign(vals, resolveUnit(u, row, target));', ''],
  ['db', 'W621 unit: the unit is not part of the rule (every unit difference is a conflict)', "units: (UNIT_COLUMNS[name] ?? []).filter((u) => unitCols(u).every((n) => names.includes(n)))", "units: []"],
  ['logic', 'W621 unit: slotIndexedAt becomes a per-column touch again', "{ Provider: ['syncedAt'] }", "{ Provider: ['slotIndexedAt', 'syncedAt'] }"],
  ['logic', 'an earlier stamp overwrites', 'tsMs(s[c]) > tsMs(t[c])', 'tsMs(s[c]) !== tsMs(t[c])'],
  ['logic', 'the touch update ignores the version', 'if (spec.version) where.push(`${t}.${q(VERSION)} = ${p(row[VERSION], spec.pgTypes[VERSION])}`);', ''],
  ['logic', 'the exclusion is ignored', 'const keep = (names) => names.filter((n) => !skip.has(n));', 'const keep = (names) => names;'],
  ['logic', '--as-of and --since may be combined', 'if (o.asOf !== undefined && o.since !== undefined)', 'if (false)'],
  ['logic', '--since is accepted on verify equal', "(o.cmd === 'verify' && o.mode === 'covered')", "o.cmd === 'verify'"],
  ['logic', 'the kernel flag is ignored', "const kernel = o.kernel ? keep(Object.entries(map)", "const kernel = false ? keep(Object.entries(map)"],
  // write path and verification (need the database)
  ['db', 'the freeze time filter is dropped', 'if (spec.kernel && spec.version && o.asOf !== undefined) {', 'if (false) {'],
  ['db', 'the freeze time filter keeps the newer rows', '`"updatedAt" <= $${params.length}::timestamptz`', '`"updatedAt" > $${params.length}::timestamptz`'],
  ['db', 'the cutover time filter is dropped', 'if (spec.kernel && spec.version && o.since !== undefined) {', 'if (false) {'],
  ['db', 'the cutover time filter keeps the older rows', '`"updatedAt" > $${params.length}::timestamptz`', '`"updatedAt" <= $${params.length}::timestamptz`'],
  ['db', 'the environment is not checked', "if (env.KX_ENV !== 'test' && !(env.KX_ENV === 'live' && env.GROUP_SYNC_LIVE_GATE_RECORD))", 'if (false)'],
  ['db', 'a LIVE write needs no recorded gate', "!(env.KX_ENV === 'live' && env.GROUP_SYNC_LIVE_GATE_RECORD)", "!(env.KX_ENV === 'live')"],
  ['db', 'the write is not confirmed by name', 'if (o.confirm !== dbName(dst))', 'if (false)'],
  ['db', 'copy or replay write without --apply', 'if (!o.apply) {', 'if (false) {'],
  ['db', 'conflicts do not stop the write', "if (conflicts) { log(JSON.stringify({ status: 'CONFLICTS', applied: 0", "if (false) { log(JSON.stringify({ status: 'CONFLICTS', applied: 0"],
  ['db', 'the same database is allowed', 'if (dbKey(src) === dbKey(dst))', 'if (false)'],
  ['db', 'a missing target table is ignored', 'if (!td) {', 'if (false) {'],
  ['db', 'the source session is not made read only', "await a.query('SET default_transaction_read_only = on');", ''],
  ['db', 'a target change during the run is not detected', 'if (written !== wanted)', 'if (false)'],
  ['db', 'sequences are not moved', 'if (pos > cur && pos >= 1n)', 'if (false)'],
  ['db', 'the outbox filter is dropped', "spec.name === 'OutboxEvent' && spec.cols.includes('aggregateType')", "spec.name === 'NoSuchTable'"],
  ['db', 'kernel tables are not insert-only', 'insertOnly: tables.kernel.has(name) && !version', 'insertOnly: false'],
  ['db', 'verify never fails', 'return bad.length ? 5 : 0;', 'return 0;'],
  ['db', 'verify equal does not compare digests', 'if (sd !== td || p.source.length !== p.target.length) {', 'if (p.source.length !== p.target.length) {'],
  ['db', 'verify covered accepts a missing row', "const miss = p.plan.rows.filter((r) => r.outcome !== 'SAME' && r.outcome !== 'KEPT_TARGET_NEWER');", "const miss = p.plan.rows.filter((r) => r.outcome !== 'SAME' && r.outcome !== 'KEPT_TARGET_NEWER' && r.outcome !== 'INSERT');"],
  ['db', 'rows are read with a Date round trip (the server text is not kept)', "`${q(x)}::text AS ${q(x)}`", "`${q(x)} AS ${q(x)}`"],
  // T8-a: the orphan check (catalog-driven foreign keys, counts only, exit 5 when the total is not 0)
  ['logic', 'T8-a orphan: a foreign key to a parent outside the group is counted', 'catalog.filter((f) => group.has(f.child) && group.has(f.parent))', 'catalog.filter((f) => group.has(f.child))'],
  ['logic', 'T8-a orphan: a foreign key from a child outside the group is counted', 'catalog.filter((f) => group.has(f.child) && group.has(f.parent))', 'catalog.filter((f) => group.has(f.parent))'],
  ['logic', 'T8-a orphan: the foreign-key order follows the catalog (not deterministic)', '.sort((x, y) => cmp(x.child, y.child) || cmp(x.parent, y.parent) || cmp(x.columns.join(SEP), y.columns.join(SEP)) || cmp(x.name, y.name));', ';'],
  ['logic', 'T8-a orphan: only the first referencing column must be non-null', "const present = fk.columns.map((c) => `c.${q(c)} IS NOT NULL`).join(' AND ');", "const present = fk.columns.slice(0, 1).map((c) => `c.${q(c)} IS NOT NULL`).join(' AND ');"],
  ['logic', 'T8-a orphan: a composite key matches on its first column only', "const match = fk.columns.map((c, i) => `p.${q(fk.parentColumns[i])} = c.${q(c)}`).join(' AND ');", "const match = fk.columns.slice(0, 1).map((c, i) => `p.${q(fk.parentColumns[i])} = c.${q(c)}`).join(' AND ');"],
  ['logic', 'T8-a orphan: a mismatched catalog key is accepted', "if (!fk.columns?.length || fk.columns.length !== fk.parentColumns?.length) throw new Error(`foreign key ${fk.name ?? ''} has no complete column pairs`);", ''],
  ['logic', 'T8-a orphan: orphans accepts --apply', 'if (o.cmd === \'orphans\' && (o.apply || o.confirm || o.asOf !== undefined || o.since !== undefined || o.mode !== \'equal\'))', 'if (false)'],
  ['logic', 'T8-a orphan: an unknown table is never listed as missing', 'return [...new Set(names)].filter((n) => !have.has(n)).sort();', 'return [];'],
  ['orphan', 'T8-a orphan: an unknown selected table is not refused', 'if (unknown.length) {', 'if (false) {'],
  ['orphan', 'T8-a orphan: the scan reports CLEAN and exits 0 with orphans present', 'return orphans ? 5 : 0;', 'return 0;'],
  ['orphan', 'T8-a orphan: the scan never adds up the per-key counts', 'const orphans = counts.reduce((n, x) => n + x.count, 0);', 'const orphans = 0;'],
  ['orphan', 'T8-a orphan: the catalog query reads the wrong constraint type', "WHERE con.contype = 'f'", "WHERE con.contype = 'p'"],
];

async function mutant(from, to) {
  const src = readFileSync(SELF, 'utf8');
  const n = src.split(from).length - 1;
  assert.equal(n, 1, `the mutation target must occur exactly once (found ${n}): ${from}`);
  const file = fileURLToPath(new URL(`./.mut-group-sync-${process.pid}-${Math.random().toString(36).slice(2, 8)}.mjs`, import.meta.url));
  writeFileSync(file, src.replace(from, () => to));
  try { return { mod: await import(pathToFileURL(file).href), file }; } catch (e) { rmSync(file, { force: true }); throw e; }
}

for (const [kind, name, from, to] of MUTANTS) {
  const t = (kind === 'db' || kind === 'orphan') && !ADMIN ? test.skip : test;
  t(`mutant killed (${kind}): ${name}`, async () => {
    const { mod, file } = await mutant(from, to);
    try {
      let survived = false;
      try { logicChecks(mod); await mainChecks(mod); if (kind === 'db') { await dbChecks(mod, ADMIN); await kernelChecks(mod, ADMIN); } if (kind === 'orphan') await orphanDbChecks(mod, ADMIN); survived = true; } catch { /* the suite failed: the mutant is killed */ }
      assert.equal(survived, false, `mutant survived: ${name}`);
    } finally { rmSync(file, { force: true }); }
  });
}
