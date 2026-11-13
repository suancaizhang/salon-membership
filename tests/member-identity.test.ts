import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { MemberIdentity, Onboarding, StoreAccess } from '@salon/business';
import { connectDatabase, withPrincipal } from '@salon/db';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { provisionAdmin } from '../packages/business/src/provision-admin';
import { migrate } from '../packages/db/src/migrate';

let connection: ReturnType<typeof connectDatabase>, onboarding: Onboarding, members: MemberIdentity, access: StoreAccess, admin: string;
const encryptionKey = randomBytes(32).toString('hex');
beforeAll(async () => {
  connection = connectDatabase(process.env.TEST_DATABASE_URL!);
  onboarding = new Onboarding({ db: connection.db, encryptionKey,
    wechat: { exchange: async code => ({ provider: 'development', appId: 'member-merchant', subjectId: code }) },
    customerWechat: { exchange: async code => ({ provider: 'development', appId: 'member-customer', subjectId: code }) } });
  members = new MemberIdentity({ db: connection.db, onboarding, encryptionKey }); access = new StoreAccess({ db: connection.db, onboarding });
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!, 'members@test.local', 'members-test-password');
  admin = (await onboarding.loginAdmin('members@test.local', 'members-test-password')).token;
});
afterAll(async () => { await connection?.pool.end(); });
async function setup() {
  const store = await onboarding.createStore(admin, { requestId: randomUUID(), name: '会员核验测试店', address: '西安市会员路18号', contactName: '店主', contactPhone: '13800000001' });
  const owner = (await onboarding.loginMerchant(randomUUID())).token;
  await onboarding.acceptOwnerInvitation(owner, (await onboarding.createOwnerInvitation(admin, store.id)).code);
  const cashier = (await onboarding.loginMerchant(randomUUID())).token;
  await access.acceptCashier(cashier, (await access.inviteCashier(owner, store.id)).code);
  const customer = (await onboarding.loginCustomer(randomUUID())).token;
  return { store, owner, cashier, customer };
}
const registration = (phone: string | null = '13800000007') => ({ requestId: randomUUID(), displayName: '陈女士', phone });

it('现场可无手机号建档，重复手机号独立编号且可查；原命令重试与跨店隔离，不存手机号明文', async () => {
  const s = await setup(); const input = registration();
  const a = await members.create(s.cashier, s.store.id, input);
  expect(a).toMatchObject({ displayName: '陈女士', phoneMasked: '138****0007', source: 'merchant_mini', duplicatePhoneCount: 1 });
  expect(await members.create(s.cashier, s.store.id, input)).toEqual(a);
  await expect(members.create(s.cashier, s.store.id, { ...input, phone: '13900000007' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  const b = await members.create(s.owner, s.store.id, registration(), true); expect(b.memberNo).not.toBe(a.memberNo);
  expect((await members.list(s.owner, s.store.id, { phone: input.phone! }, true)).items).toEqual(expect.arrayContaining([expect.objectContaining({ id: a.id, duplicatePhoneCount: 2 }), expect.objectContaining({ id: b.id })]));
  const without = await members.create(s.cashier, s.store.id, { requestId: randomUUID() }); expect(without.phoneMasked).toBeNull();
  expect((await members.list(s.cashier, s.store.id, { memberNo: without.memberNo })).items).toHaveLength(1);
  const foreign = await setup(); expect((await members.list(foreign.owner, foreign.store.id, { phone: input.phone! })).items).toEqual([]);
  await expect(members.list(s.customer, s.store.id)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  await expect(members.create(s.cashier, s.store.id, registration(), true)).rejects.toMatchObject({ code: 'STORE_NOT_FOUND' });
  const fixture = new Pool({ connectionString: process.env.TEST_ADMIN_DATABASE_URL! });
  try { const row = (await fixture.query('SELECT * FROM members WHERE id=$1', [a.id])).rows[0]; expect(JSON.stringify(row)).not.toContain(input.phone); expect(row.phone_encrypted).toMatch(/^v1:/); expect(row.phone_lookup).toHaveLength(64); }
  finally { await fixture.end(); }
});

it('进入门店记录首次来源及当前访问，重试旧进入命令不切回旧店；未核验申请不泄露候选档案', async () => {
  const a = await setup(); const b = await setup();
  const hidden = await members.create(a.owner, a.store.id, registration());
  await members.create(a.owner, a.store.id, registration());
  const enterA = { requestId: randomUUID(), storeId: a.store.id };
  expect(await members.enterStore(a.customer, enterA)).toMatchObject({ firstStoreId: a.store.id, currentStoreId: a.store.id });
  const input = { requestId: randomUUID(), phone: '13800000007' };
  const claim = await members.requestClaim(a.customer, a.store.id, input);
  expect(claim).toMatchObject({ storeId: a.store.id, phoneMasked: '138****0007', decision: null, verificationCode: expect.stringMatching(/^[A-F0-9]{8}$/) });
  expect(JSON.stringify(claim)).not.toContain(hidden.id); expect(JSON.stringify(claim)).not.toContain('陈女士');
  expect(await members.requestClaim(a.customer, a.store.id, input)).toEqual(claim);
  await expect(members.requestClaim(a.customer, a.store.id, { ...input, phone: '13900000007' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  expect(await members.getMembership(a.customer, a.store.id)).toMatchObject({ member: null, claims: [claim] });
  expect(await members.enterStore(a.customer, { requestId: randomUUID(), storeId: b.store.id })).toMatchObject({ firstStoreId: a.store.id, currentStoreId: b.store.id });
  expect(await members.enterStore(a.customer, enterA)).toMatchObject({ firstStoreId: a.store.id, currentStoreId: b.store.id });
  expect((await members.getContext(a.customer)).stores.map(s => s.id)).toEqual(expect.arrayContaining([a.store.id, b.store.id]));
  await expect(members.enterStore(a.customer, { requestId: randomUUID(), storeId: randomUUID() })).rejects.toMatchObject({ code: 'STORE_NOT_FOUND' });
  await expect(members.enterStore(a.owner, enterA)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  await expect(members.requestClaim(b.customer, a.store.id, input)).rejects.toMatchObject({ code: 'STORE_NOT_ENTERED' });
});

it('店主核对顾客本次核验码与依据后选定重号档案绑定；顾客只见本人，拒绝留因后可重新申请', async () => {
  const s = await setup(); const a = await members.create(s.cashier, s.store.id, registration()); const b = await members.create(s.cashier, s.store.id, registration());
  await members.enterStore(s.customer, { requestId: randomUUID(), storeId: s.store.id });
  const claim = await members.requestClaim(s.customer, s.store.id, { requestId: randomUUID(), phone: '13800000007' });
  const ownerList = await members.listClaims(s.owner, s.store.id);
  expect(ownerList.items[0].candidates.map(m => m.id)).toEqual(expect.arrayContaining([a.id,b.id]));
  expect(JSON.stringify(ownerList)).not.toContain(claim.verificationCode);
  const input = { requestId: randomUUID(), outcome: 'approved' as const, memberId: b.id, verificationCode: claim.verificationCode!, identityVerified: true as const, reason: '已核对本人手机申请及原纸质消费凭据' };
  await expect(members.decideClaim(s.cashier, s.store.id, claim.id, input)).rejects.toMatchObject({ code: 'STORE_NOT_FOUND' });
  await expect(members.decideClaim(s.owner, s.store.id, claim.id, { ...input, verificationCode: '00000000' })).rejects.toMatchObject({ code: 'CLAIM_CODE_MISMATCH' });
  const decision = await members.decideClaim(s.owner, s.store.id, claim.id, input); expect(decision.outcome).toBe('approved');
  expect(await members.decideClaim(s.owner, s.store.id, claim.id, input)).toEqual(decision);
  expect(await members.getMembership(s.customer, s.store.id)).toMatchObject({ member: { id: b.id, memberNo: b.memberNo }, claims: [{ decision, verificationCode: null }] });
  const other = (await onboarding.loginCustomer(randomUUID())).token;
  expect(await members.getMembership(other, s.store.id)).toMatchObject({ member: null, claims: [] });
  await members.enterStore(other, { requestId: randomUUID(), storeId: s.store.id });
  const retry = await members.requestClaim(other, s.store.id, { requestId: randomUUID(), memberNo: a.memberNo });
  const rejected = await members.decideClaim(s.owner, s.store.id, retry.id, { requestId: randomUUID(), outcome: 'rejected', reason: '现有核验资料不足，请携凭据到店' });
  expect((await members.getMembership(other, s.store.id)).claims[0].decision).toEqual(rejected);
  const noPhone = await members.create(s.owner, s.store.id, registration(null));
  const again = await members.requestClaim(other, s.store.id, { requestId: randomUUID(), memberNo: noPhone.memberNo });
  await members.decideClaim(s.owner, s.store.id, again.id, { ...input, requestId: randomUUID(), memberId: noPhone.id, verificationCode: again.verificationCode! });
  expect((await members.getMembership(other, s.store.id)).member?.id).toBe(noPhone.id);
});

it('同请求并发核验只有一个绑定；不同顾客争抢、重复改判和原请求载荷冲突都不能覆盖原归属', async () => {
  const s = await setup(); const member = await members.create(s.owner, s.store.id, registration());
  const another = (await onboarding.loginCustomer(randomUUID())).token;
  async function apply(token: string) { await members.enterStore(token, { requestId: randomUUID(), storeId: s.store.id }); return members.requestClaim(token, s.store.id, { requestId: randomUUID(), phone: '13800000007' }); }
  const a = await apply(s.customer); const b = await apply(another);
  const input = { requestId: randomUUID(), outcome: 'approved' as const, memberId: member.id, verificationCode: a.verificationCode!, identityVerified: true as const, reason: '核对本次申请与原消费凭证' };
  const [first, second] = await Promise.all([members.decideClaim(s.owner, s.store.id, a.id, input), members.decideClaim(s.owner, s.store.id, a.id, input)]); expect(first).toEqual(second);
  await expect(members.decideClaim(s.owner, s.store.id, b.id, { ...input, requestId: randomUUID(), verificationCode: b.verificationCode! })).rejects.toMatchObject({ code: 'MEMBER_ALREADY_BOUND' });
  await expect(members.decideClaim(s.owner, s.store.id, a.id, { requestId: randomUUID(), outcome: 'rejected', reason: '不能覆盖已完成的核验' })).rejects.toMatchObject({ code: 'CLAIM_ALREADY_DECIDED' });
  await expect(members.decideClaim(s.owner, s.store.id, a.id, { ...input, reason: '改变原核验依据内容' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  expect((await members.getMembership(s.customer, s.store.id)).member?.id).toBe(member.id);
  expect((await members.getMembership(another, s.store.id)).member).toBeNull();
  const audit = await access.listAudit(s.owner, s.store.id); expect(audit.filter(e => e.action === 'member.claim_approved')).toHaveLength(1);
});

it('绑定或审计故障全事务回滚，原命令可重试；错误档案、跨店、撤权和不同身份拒绝', async () => {
  const s = await setup(); const foreign = await setup(); const member = await members.create(s.owner, s.store.id, registration(null));
  await members.enterStore(s.customer, { requestId: randomUUID(), storeId: s.store.id });
  const claim = await members.requestClaim(s.customer, s.store.id, { requestId: randomUUID(), memberNo: member.memberNo });
  const input = { requestId: randomUUID(), outcome: 'approved' as const, memberId: member.id, verificationCode: claim.verificationCode!, identityVerified: true as const, reason: '核对申请屏幕和原纸质会员卡' };
  const wrong = await members.create(s.owner, s.store.id, registration(null));
  await expect(members.decideClaim(s.owner, s.store.id, claim.id, { ...input, memberId: wrong.id })).rejects.toMatchObject({ code: 'CLAIM_MEMBER_MISMATCH' });
  await expect(members.decideClaim(foreign.owner, s.store.id, claim.id, input)).rejects.toMatchObject({ code: 'STORE_NOT_FOUND' });
  await expect(members.decideClaim(foreign.owner, foreign.store.id, claim.id, input)).rejects.toMatchObject({ code: 'CLAIM_NOT_FOUND' });
  for (const token of [s.customer, admin]) await expect(members.listClaims(token, s.store.id)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  const fixture = new Pool({ connectionString: process.env.TEST_ADMIN_DATABASE_URL! });
  try {
    await fixture.query("CREATE FUNCTION t07_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='member.claim_approved' THEN RAISE EXCEPTION 'test failure'; END IF; RETURN NEW; END $$");
    await fixture.query('CREATE TRIGGER t07_fail_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION t07_fail_audit()');
    await expect(members.decideClaim(s.owner, s.store.id, claim.id, input)).rejects.toBeDefined();
    expect(await members.getMembership(s.customer, s.store.id)).toMatchObject({ member: null, claims: [{ decision: null }] });
  } finally { await fixture.query('DROP TRIGGER IF EXISTS t07_fail_audit ON audit_logs'); await fixture.query('DROP FUNCTION IF EXISTS t07_fail_audit()'); await fixture.end(); }
  await members.decideClaim(s.owner, s.store.id, claim.id, input);
  const employee = (await access.listStaff(s.owner, s.store.id)).find(x => x.role === 'cashier')!;
  await access.disableStaff(s.owner, s.store.id, employee.id);
  await expect(members.create(s.cashier, s.store.id, registration())).rejects.toMatchObject({ code: 'STORE_FORBIDDEN' });
});

it('RLS让顾客只读已核验本人档案，平台无全量权限；决定和绑定不可改删，首次来源不可改写', async () => {
  const s = await setup(); const member = await members.create(s.owner, s.store.id, registration());
  await members.create(s.owner, s.store.id, registration()); await members.enterStore(s.customer, { requestId: randomUUID(), storeId: s.store.id });
  const claim = await members.requestClaim(s.customer, s.store.id, { requestId: randomUUID(), phone: '13800000007' });
  const actor = await onboarding.authenticate(s.customer, 'customer');
  await withPrincipal(connection.db, actor, async tx => { expect((await tx.execute(sql`SELECT id FROM members`)).rows).toEqual([]); expect((await tx.execute(sql`SELECT id FROM stores`)).rows).toEqual([]); });
  await members.decideClaim(s.owner, s.store.id, claim.id, { requestId: randomUUID(), outcome: 'approved', memberId: member.id, verificationCode: claim.verificationCode!, identityVerified: true, reason: '核对顾客申请及原消费凭证' });
  await withPrincipal(connection.db, actor, async tx => { expect((await tx.execute(sql`SELECT id FROM members`)).rows).toEqual([{ id: member.id }]); });
  for (const token of [admin, s.cashier]) {
    const principal = await onboarding.authenticate(token, token === admin ? 'platform' : 'merchant');
    await withPrincipal(connection.db, principal, async tx => { expect((await tx.execute(sql`SELECT id FROM member_claims`)).rows).toEqual([]); expect((await tx.execute(sql`SELECT id FROM member_bindings`)).rows).toEqual([]); });
  }
  for (const table of ['members','member_claims','member_claim_decisions','member_bindings','customer_store_entries']) {
    await expect(connection.pool.query(`DELETE FROM ${table}`)).rejects.toMatchObject({ code: '42501' });
  }
  await expect(withPrincipal(connection.db, actor, tx => tx.execute(sql`UPDATE customer_profiles SET first_store_id=${randomUUID()} WHERE user_id=${actor.userId}`))).rejects.toMatchObject({ cause: { code: '42501' } });
  const saved = await members.getMembership(s.customer, s.store.id); await migrate(process.env.TEST_ADMIN_DATABASE_URL!); expect(await members.getMembership(s.customer, s.store.id)).toEqual(saved);
});

it('数据库不允许单独提交批准决定；申请、决定及绑定的门店/会员/顾客外键一致', async () => {
  const s=await setup();const member=await members.create(s.owner,s.store.id,registration());await members.enterStore(s.customer,{requestId:randomUUID(),storeId:s.store.id});const claim=await members.requestClaim(s.customer,s.store.id,{requestId:randomUUID(),phone:'13800000007'});
  const owner=await onboarding.authenticate(s.owner,'merchant');const customer=await onboarding.authenticate(s.customer,'customer');
  await expect(withPrincipal(connection.db,owner,async tx=>{
    await tx.execute(sql`SELECT set_config('app.store_id',${s.store.id},true)`);
    await tx.execute(sql`INSERT INTO member_claim_decisions(id,store_id,claim_id,customer_id,request_id,request_hash,outcome,member_id,identity_verified,reason,decided_by,decided_at)
      VALUES(${randomUUID()},${s.store.id},${claim.id},${customer.userId},${randomUUID()},'test','approved',${member.id},true,'数据库事务一致性演练',${owner.userId},now())`);
  })).rejects.toMatchObject({cause:{code:'23514'}});
  expect((await members.getMembership(s.customer,s.store.id)).member).toBeNull();expect((await members.listClaims(s.owner,s.store.id)).items[0].decision).toBeNull();
});

it('不同命令并发争抢同一档案只有一方成功，未被绑定的一方仍可查看待核验申请', async () => {
  const s=await setup();const member=await members.create(s.owner,s.store.id,registration());const other=(await onboarding.loginCustomer(randomUUID())).token;
  const claims=[];for(const token of [s.customer,other]){await members.enterStore(token,{requestId:randomUUID(),storeId:s.store.id});claims.push(await members.requestClaim(token,s.store.id,{requestId:randomUUID(),phone:'13800000007'}));}
  const results=await Promise.allSettled(claims.map(c=>members.decideClaim(s.owner,s.store.id,c.id,{requestId:randomUUID(),outcome:'approved',memberId:member.id,verificationCode:c.verificationCode!,identityVerified:true,reason:'并发核对现场申请及原会员凭据'})));
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(results.find(r=>r.status==='rejected')).toMatchObject({reason:{code:'MEMBER_ALREADY_BOUND'}});
  const owned=await Promise.all([s.customer,other].map(token=>members.getMembership(token,s.store.id)));expect(owned.filter(x=>x.member)).toHaveLength(1);expect(owned.find(x=>!x.member)?.claims[0].decision).toBeNull();
});
