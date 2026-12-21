import { createCtx, TestCtx } from './harness';
import { MockImportTarget } from '../src/onboarding-import/adapters';

/** Depth Master T08/T11: two organisations import at the same time. Each batch commits to its own organisation; rolling one back leaves the other intact; a replayed commit adds nothing; Arabic survives a legacy encoding. */
describe('data import keeps organisations apart (T08, T11)', () => {
  let c: TestCtx; let ops: { Authorization: string }; let sa1: { Authorization: string }; let sa2: { Authorization: string };
  const B = '/api/v1/admin/onboarding/imports';
  const post = (h: { Authorization: string }, p: string, body?: object) => c.http().post(`${B}${p}`).set(h).send(body ?? {});
  const get = (h: { Authorization: string }, p = '') => c.http().get(`${B}${p}`).set(h);
  // windows-1256 bytes for "عيادة" (clinic) and "منى" (a patient), the encoding legacy Arabic Excel exports use
  const cp1256 = (s: string) => Buffer.from([...s].map((ch) => ({ 'ع': 0xda, 'ي': 0xed, 'ا': 0xc7, 'د': 0xcf, 'ة': 0xc9, 'م': 0xe3, 'ن': 0xe4, 'ى': 0xec } as Record<string, number>)[ch] ?? ch.charCodeAt(0)));
  const csv = (tag: string) => Buffer.concat([Buffer.from('id,name,phone\n'), Buffer.from(`${tag}1,`), cp1256('منى'), Buffer.from(',01012345678\n'), Buffer.from(`${tag}2,`), cp1256('عيادة'), Buffer.from(',01123456789\n')]);

  beforeAll(async () => { c = await createCtx({ devMarketGate: false }); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); ops = await c.as('ops_t', { roles: ['ops_admin'] }); sa1 = await c.as('sa_t1', { roles: ['ops_admin', 'super_admin'] }); sa2 = await c.as('sa_t2', { roles: ['ops_admin', 'super_admin'] }); });

  async function prepared(orgId: string, tag: string) {
    const id = (await post(ops, '', { orgId, orgName: `Org ${orgId}` }).expect(201)).body.id as string;
    await post(ops, `/${id}/files`, { name: 'patients.csv', contentBase64: csv(tag).toString('base64') }).expect(201);
    const dry = (await get(ops, `/${id}/dry-run`)).body; expect(dry.canCommit).toBe(true);
    await post(sa1, `/${id}/request-commit`).expect(200); await post(sa2, `/${id}/approve`, { reportHash: dry.reportHash }).expect(200);
    return { id, dry };
  }

  it('two organisations commit independently; rolling one back removes only its own records; a replayed commit adds nothing', async () => {
    const a = await prepared('org_a', 'a'); const b = await prepared('org_b', 'b');
    await post(sa2, `/${a.id}/commit`).expect(200); await post(sa2, `/${b.id}/commit`).expect(200);
    const itemsA = await c.prisma.importCommitItem.findMany({ where: { batchId: a.id } }); const itemsB = await c.prisma.importCommitItem.findMany({ where: { batchId: b.id } });
    expect(itemsA.length).toBe(2); expect(itemsB.length).toBe(2);
    expect(itemsA.every((i) => i.idempotencyKey.startsWith(`imp:${a.id}:`))).toBe(true); expect(itemsB.every((i) => i.idempotencyKey.startsWith(`imp:${b.id}:`))).toBe(true);
    expect(new Set([...itemsA, ...itemsB].map((i) => i.targetId)).size).toBe(4); // the same source ids never collide across organisations

    await post(sa2, `/${a.id}/commit`).expect(409); // replay: refused, nothing added
    expect(await c.prisma.importCommitItem.count({ where: { batchId: a.id } })).toBe(2);

    const target = c.get(MockImportTarget) as MockImportTarget;
    expect(target.committed.get(b.id)?.size).toBe(2);
    await post(sa2, `/${a.id}/rollback`, { reason: 'wrong organisation chosen' }).expect(200);
    expect((await get(ops, `/${a.id}`)).body.status).toBe('ROLLED_BACK'); expect((await get(ops, `/${b.id}`)).body.status).toBe('COMMITTED');
    expect(await c.prisma.importCommitItem.count({ where: { batchId: a.id, status: 'COMMITTED' } })).toBe(0);
    expect(await c.prisma.importCommitItem.count({ where: { batchId: b.id, status: 'COMMITTED' } })).toBe(2);
    expect(target.committed.get(b.id)?.size).toBe(2); expect(target.committed.has(a.id)).toBe(false);
  });

  it('the reports of one batch name only its own organisation and carry no patient values, even for Arabic data', async () => {
    const a = await prepared('org_a', 'a'); await prepared('org_b', 'b'); await post(sa2, `/${a.id}/commit`).expect(200);
    const assurance = (await get(ops, `/${a.id}/assurance-report`).expect(200)).body; const err = (await get(ops, `/${a.id}/error-report`).expect(200)).body;
    const blob = JSON.stringify(assurance) + err.content;
    expect(assurance.orgId).toBe('org_a'); expect(blob).not.toContain('org_b'); expect(blob).not.toContain('01012345678'); expect(blob).not.toContain('منى');
    expect(assurance.entities.find((e: any) => e.entity === 'patients')).toMatchObject({ committed: 2 });
  });

  it('a patient token, no token and a plain ops admin cannot approve, commit or roll back (access boundary)', async () => {
    const a = await prepared('org_a', 'a'); const patient = await c.as('p_t', { roles: ['patient'] });
    for (const act of ['commit', 'rollback', 'approve']) {
      await c.http().post(`${B}/${a.id}/${act}`).send({ reason: 'x', reportHash: 'x' }).expect(401);
      await c.http().post(`${B}/${a.id}/${act}`).set(patient).send({ reason: 'x', reportHash: 'x' }).expect(403);
      await post(ops, `/${a.id}/${act}`, { reason: 'x', reportHash: 'x' }).expect(403);
    }
    expect((await get(ops, `/${a.id}`)).body.status).toBe('APPROVED');
  });
});
