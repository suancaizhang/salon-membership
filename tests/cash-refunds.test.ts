import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { CashRefunds, CashSettlement, Onboarding, OrderAdjustments, ServiceOrders, StoreAccess } from '@salon/business';
import { connectDatabase, withPrincipal } from '@salon/db';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { provisionAdmin } from '../packages/business/src/provision-admin';
import { migrate } from '../packages/db/src/migrate';

let connection: ReturnType<typeof connectDatabase>;
let onboarding: Onboarding, orders: ServiceOrders, cash: CashSettlement, refunds: CashRefunds, access: StoreAccess;
let admin: string;
let now = new Date('2026-11-12T15:59:00Z');
beforeAll(async () => {
  connection = connectDatabase(process.env.TEST_DATABASE_URL!);
  onboarding = new Onboarding({ db: connection.db, encryptionKey: randomBytes(32).toString('hex'),
    wechat: { exchange: async code => ({ provider: 'development', appId: 'refund-tests', subjectId: code }) },
    customerWechat: { exchange: async code => ({ provider: 'development', appId: 'refund-customer', subjectId: code }) } });
  const options = { db: connection.db, onboarding, now: () => new Date(now) };
  orders = new ServiceOrders(options); cash = new CashSettlement(options); refunds = new CashRefunds(options); access = new StoreAccess(options);
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!, 'refund@test.local', 'refund-test-password');
  admin = (await onboarding.loginAdmin('refund@test.local', 'refund-test-password')).token;
});
afterAll(async () => { await connection?.pool.end(); });
async function setup() {
  now = new Date('2026-11-12T15:59:00Z');
  const store = await onboarding.createStore(admin, { requestId: randomUUID(), name: '现金退款测试店', address: '西安市退款路88号', contactName: '店主', contactPhone: '13800000001' });
  const owner = (await onboarding.loginMerchant(randomUUID())).token;
  await onboarding.acceptOwnerInvitation(owner, (await onboarding.createOwnerInvitation(admin, store.id)).code);
  const cashier = (await onboarding.loginMerchant(randomUUID())).token;
  await access.acceptCashier(cashier, (await access.inviteCashier(owner, store.id)).code);
  const service = await orders.publishService(owner, store.id, { requestId: randomUUID(), serviceId: randomUUID(), expectedVersion: 0, name: '洗剪吹', priceFen: '5800', active: true });
  const staff = await orders.saveServiceStaff(owner, store.id, { requestId: randomUUID(), staffId: randomUUID(), expectedVersion: 0, name: '小林', active: true });
  const create = () => orders.createWalkIn(cashier, store.id, { requestId: randomUUID(), serviceStaffId: staff.id, items: [{ serviceId: service.id, serviceVersion: 1, quantity: 1 }] });
  const order = await create();
  const receipt = await cash.settleCash(cashier, store.id, order.id, { requestId: randomUUID(), amountFen: '5800', cashReceived: true, serviceOccurredAt: now.toISOString() });
  return { store, owner, cashier, order, receipt, create };
}
const application = () => ({ requestId: randomUUID(), kind: 'refund' as const, reason: '顾客取消整单服务' });
const completion = () => ({ requestId: randomUUID(), kind: 'refund' as const, cashReturned: true as const, evidence: '顾客签收现金退款单 TK-001', occurredAt: now.toISOString() });

it('收银申请只追加待办，同命令和重复申请返回同一记录且不产生现金支出', async () => {
  const s = await setup(); const input = application();
  const result = await refunds.request(s.cashier, s.store.id, s.order.id, input);
  expect(result).toMatchObject({ orderId: s.order.id, receiptId: s.receipt.id, kind: 'refund', reason: input.reason, completion: null });
  expect(await refunds.request(s.cashier, s.store.id, s.order.id, input)).toEqual(result);
  expect(await refunds.request(s.owner, s.store.id, s.order.id, application())).toEqual(result);
  await expect(refunds.request(s.cashier, s.store.id, s.order.id, { ...input, reason: '修改原因' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  expect(await refunds.getForOrder(s.cashier, s.store.id, s.order.id)).toEqual(result);
  expect(await cash.getReceipt(s.owner, s.store.id, s.receipt.id)).toEqual(s.receipt);
  expect(await cash.getDailySummary(s.owner, s.store.id, '2026-11-12')).toMatchObject({ cash: { amountFen: '5800' } });
  expect((await access.listAudit(s.owner, s.store.id)).filter(e => e.action === 'cash_refund.requested')).toHaveLength(1);
});

it('店主留存实际退款依据后追加唯一退款事实，原现金凭证和订单快照保留', async () => {
  const s = await setup(); const original = await orders.getOrder(s.owner, s.store.id, s.order.id);
  const applicationResult = await refunds.request(s.cashier, s.store.id, s.order.id, application());
  now = new Date('2026-11-13T16:01:00Z');
  const input = completion();
  const result = await refunds.complete(s.owner, s.store.id, applicationResult.id, input);
  expect(result.completion).toMatchObject({ amountFen: '5800', kind: 'refund', evidence: input.evidence, occurredAt: input.occurredAt, bookedAt: now.toISOString(), occurredDay: '2026-11-14', bookedDay: '2026-11-14' });
  expect(await refunds.getForOrder(s.cashier, s.store.id, s.order.id)).toEqual(result);
  expect(await cash.getReceipt(s.owner, s.store.id, s.receipt.id)).toEqual(s.receipt);
  expect(await orders.getOrder(s.owner, s.store.id, s.order.id)).toEqual(original);
  expect((await access.listAudit(s.owner, s.store.id)).filter(e => e.action === 'cash_refund.completed')).toHaveLength(1);
});

it('并发同命令只退一笔，不同命令不能重复完成，原命令规范时间重试且载荷变化报冲突', async () => {
  const s = await setup(); const applicationResult = await refunds.request(s.cashier, s.store.id, s.order.id, application());
  const input = completion();
  const [a, b] = await Promise.all([refunds.complete(s.owner, s.store.id, applicationResult.id, input), refunds.complete(s.owner, s.store.id, applicationResult.id, input)]);
  expect(a).toEqual(b);
  expect(await refunds.complete(s.owner, s.store.id, applicationResult.id, { ...input, occurredAt: '2026-11-12T23:59:00+08:00' })).toEqual(a);
  await expect(refunds.complete(s.owner, s.store.id, applicationResult.id, completion())).rejects.toMatchObject({ code: 'REFUND_ALREADY_COMPLETED' });
  await expect(refunds.complete(s.owner, s.store.id, applicationResult.id, { ...input, evidence: '另一份凭据的内容' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  expect((await access.listAudit(s.owner, s.store.id)).filter(e => e.action === 'cash_refund.completed')).toHaveLength(1);
});

it('审计写入失败则退款一起回滚，保留待办可用原命令重试', async () => {
  const s = await setup(); const applicationResult = await refunds.request(s.cashier, s.store.id, s.order.id, application()); const input = completion();
  const fixture = new Pool({ connectionString: process.env.TEST_ADMIN_DATABASE_URL! });
  try {
    await fixture.query("CREATE FUNCTION t06_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='cash_refund.completed' THEN RAISE EXCEPTION 'test write failure'; END IF; RETURN NEW; END $$");
    await fixture.query('CREATE TRIGGER t06_fail_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION t06_fail_audit()');
    await expect(refunds.complete(s.owner, s.store.id, applicationResult.id, input)).rejects.toBeDefined();
    expect((await refunds.getForOrder(s.owner, s.store.id, s.order.id))?.completion).toBeNull();
  } finally {
    await fixture.query('DROP TRIGGER IF EXISTS t06_fail_audit ON audit_logs');
    await fixture.query('DROP FUNCTION IF EXISTS t06_fail_audit()'); await fixture.end();
  }
  expect((await refunds.complete(s.owner, s.store.id, applicationResult.id, input)).completion?.amountFen).toBe('5800');
});

it('跨日实际退款和晚补记账分别追溯，原日收款消费不改写，退款日可回查原凭证', async () => {
  const s = await setup(); const pending = await refunds.request(s.cashier, s.store.id, s.order.id, application());
  now = new Date('2026-11-13T16:01:00Z');
  await refunds.complete(s.owner, s.store.id, pending.id, { ...completion(), occurredAt: '2026-11-12T16:00:00Z' });
  expect(await cash.getDailySummary(s.owner, s.store.id, '2026-11-12')).toMatchObject({ cash: { amountFen: '5800' }, service: { amountFen: '5800' }, refunds: { amountFen: '0', count: 0 }, cashNetFen: '5800' });
  expect(await cash.getDailySummary(s.owner, s.store.id, '2026-11-13')).toMatchObject({ refunds: { amountFen: '5800', count: 1 }, refundBooked: { amountFen: '0', count: 0 }, cashNetFen: '0' });
  expect(await cash.getDailySummary(s.owner, s.store.id, '2026-11-14')).toMatchObject({ refunds: { amountFen: '0' }, refundBooked: { amountFen: '5800', count: 1 }, cashNetFen: '-5800' });
  for (const day of ['2026-11-13', '2026-11-14']) {
    const list = await refunds.listForOwner(s.owner, s.store.id, day);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ receipt: s.receipt, request: { id: pending.id, completion: { amountFen: '5800' } } });
  }
});

it('不同请求不能把已有现金退款申请静默改成错误登记撤销', async () => {
  const s = await setup(); await refunds.request(s.cashier, s.store.id, s.order.id, application());
  await expect(refunds.request(s.owner, s.store.id, s.order.id, { ...application(), kind: 'correction', reason: '实际没有收到现金' })).rejects.toMatchObject({ code: 'REFUND_ALREADY_REQUESTED' });
});

it('错误登记撤销只调整记账现金，不虚构现金退款；按批准后的实收处理且原快照不变', async () => {
  const s = await setup(); const next = await s.create();
  const adjustments = new OrderAdjustments({ db: connection.db, onboarding });
  await adjustments.approvePrice(s.owner, s.store.id, next.id, { requestId: randomUUID(), expectedPricingVersion: 1, amountFen: '4800', reason: '老客优惠' });
  await cash.settleCash(s.cashier, s.store.id, next.id, { requestId: randomUUID(), expectedPricingVersion: 2, amountFen: '4800', cashReceived: true, serviceOccurredAt: now.toISOString() });
  const pending = await refunds.request(s.cashier, s.store.id, next.id, { ...application(), kind: 'correction', reason: '误点现金收款，顾客没有交付现金' });
  const input = { requestId: randomUUID(), kind: 'correction' as const, noCashCollected: true as const, evidence: '现场核实与店主签字记录 CX-01', occurredAt: now.toISOString() };
  const result = await refunds.complete(s.owner, s.store.id, pending.id, input);
  expect(result.completion).toMatchObject({ kind: 'correction', amountFen: '4800' });
  expect(await cash.getDailySummary(s.owner, s.store.id, '2026-11-12')).toMatchObject({ cash: { amountFen: '10600' }, refunds: { amountFen: '0' }, refundBooked: { amountFen: '0' }, corrections: { amountFen: '4800', count: 1 }, cashNetFen: '5800' });
  expect(await orders.getOrder(s.owner, s.store.id, next.id)).toMatchObject({ status: 'completed', originalTotalFen: '5800', totalFen: '4800' });
});

it('跨店、收银完成、撤权及平台顾客身份拒绝；草稿外部款免单不能申请现金退款', async () => {
  const s = await setup(); const b = await setup(); const pending = await refunds.request(s.cashier, s.store.id, s.order.id, application());
  for (const token of [s.cashier, b.owner]) await expect(refunds.complete(token, s.store.id, pending.id, completion())).rejects.toMatchObject({ code: 'STORE_NOT_FOUND' });
  await expect(refunds.complete(b.owner, b.store.id, pending.id, completion())).rejects.toMatchObject({ code: 'REFUND_NOT_FOUND' });
  await expect(refunds.listForOwner(b.owner, s.store.id)).rejects.toMatchObject({ code: 'STORE_NOT_FOUND' });
  await expect(refunds.getForOrder(b.cashier, b.store.id, s.order.id)).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' });
  const customer = (await onboarding.loginCustomer(randomUUID())).token;
  for (const token of [admin, customer]) await expect(refunds.request(token, s.store.id, s.order.id, application())).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  const draft = await s.create();
  await expect(refunds.request(s.owner, s.store.id, draft.id, application())).rejects.toMatchObject({ code: 'CASH_ORDER_NOT_FOUND' });
  await cash.recordExternal(s.owner, s.store.id, draft.id, { requestId: randomUUID(), expectedPricingVersion: 1, amountFen: '5800', received: true, externalChannel: 'wechat', businessReference: randomUUID(), serviceOccurredAt: now.toISOString(), receivedAt: now.toISOString() });
  await expect(refunds.request(s.owner, s.store.id, draft.id, application())).rejects.toMatchObject({ code: 'CASH_ORDER_NOT_FOUND' });
  const waiver = await s.create(); const adjustments = new OrderAdjustments({ db: connection.db, onboarding });
  await adjustments.approvePrice(s.owner, s.store.id, waiver.id, { requestId: randomUUID(), expectedPricingVersion: 1, amountFen: '0', reason: '体验补偿' });
  await adjustments.completeWaiver(s.owner, s.store.id, waiver.id, { requestId: randomUUID(), expectedPricingVersion: 2, serviceOccurredAt: now.toISOString() });
  await expect(refunds.request(s.owner, s.store.id, waiver.id, application())).rejects.toMatchObject({ code: 'CASH_ORDER_NOT_FOUND' });
  const employee = (await access.listStaff(s.owner, s.store.id)).find(e => e.role === 'cashier')!;
  await access.disableStaff(s.owner, s.store.id, employee.id);
  await expect(refunds.getForOrder(s.cashier, s.store.id, s.order.id)).rejects.toMatchObject({ code: 'STORE_FORBIDDEN' });
});

it('确认字段、发生时间和金额不可伪造；不同命令并发只能完成一次，RLS隔离且不可改删事实', async () => {
  const s = await setup(); const pending = await refunds.request(s.cashier, s.store.id, s.order.id, application()); const input = completion();
  for (const bad of [{ ...input, cashReturned: false }, { ...input, amountFen: '1' }, { ...input, evidence: '' }]) await expect(refunds.complete(s.owner, s.store.id, pending.id, bad as typeof input)).rejects.toMatchObject({ name: 'ZodError' });
  for (const occurredAt of ['2026-11-12T15:58:59Z', '2026-11-12T16:00:00Z']) await expect(refunds.complete(s.owner, s.store.id, pending.id, { ...input, occurredAt })).rejects.toMatchObject({ code: 'INVALID_REFUND_TIME' });
  const results = await Promise.allSettled([refunds.complete(s.owner, s.store.id, pending.id, input), refunds.complete(s.owner, s.store.id, pending.id, completion())]);
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect(results.find(r => r.status === 'rejected')).toMatchObject({ reason: { code: 'REFUND_ALREADY_COMPLETED' } });
  const saved = await refunds.getForOrder(s.owner, s.store.id, s.order.id);
  for (const table of ['cash_refund_requests', 'cash_refunds']) {
    expect((await connection.pool.query(`SELECT id FROM ${table}`)).rows).toEqual([]);
    await expect(connection.pool.query(`DELETE FROM ${table}`)).rejects.toMatchObject({ code: '42501' });
    await expect(connection.pool.query(`UPDATE ${table} SET request_hash='bad'`)).rejects.toMatchObject({ code: '42501' });
  }
  const actor = await onboarding.authenticate(s.owner, 'merchant');
  await withPrincipal(connection.db, actor, async tx => { expect((await tx.execute(sql`SELECT id FROM cash_refunds`)).rows).toEqual([]); });
  await migrate(process.env.TEST_ADMIN_DATABASE_URL!);
  expect(await refunds.getForOrder(s.owner, s.store.id, s.order.id)).toEqual(saved);
});

it('数据库直接写入也拒绝超原实收及收银完成，真实原额写入保留同凭证唯一约束', async () => {
  const s = await setup(); const pending = await refunds.request(s.cashier, s.store.id, s.order.id, application());
  for (const [token, amount] of [[s.owner, '5801'], [s.cashier, '5800']]) {
    const actor = await onboarding.authenticate(token, 'merchant');
    await expect(withPrincipal(connection.db, actor, async tx => {
      await tx.execute(sql`SELECT set_config('app.store_id',${s.store.id},true)`);
      await tx.execute(sql`INSERT INTO cash_refunds(id,store_id,order_id,receipt_id,application_id,kind,request_id,request_hash,receipt_number,amount_fen,evidence,cash_returned,no_cash_collected,confirmed_by,occurred_at,booked_at)
        VALUES(${randomUUID()},${s.store.id},${s.order.id},${s.receipt.id},${pending.id},'refund',${randomUUID()},'test',${randomUUID()},${amount},'数据库越权演练凭据',true,false,${actor.userId},${now.toISOString()},${now.toISOString()})`);
    })).rejects.toMatchObject({ cause: { code: '42501' } });
  }
  expect((await refunds.getForOrder(s.owner, s.store.id, s.order.id))?.completion).toBeNull();
});
