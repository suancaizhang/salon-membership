import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { Onboarding, StoreAccess, OwnerManagement, ServiceOrders, CashSettlement, OrderAdjustments } from '@salon/business';
import { connectDatabase, withPrincipal } from '@salon/db';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { migrate } from '../packages/db/src/migrate';
import { provisionAdmin } from '../packages/business/src/provision-admin';

let connection: ReturnType<typeof connectDatabase>;
let onboarding: Onboarding;
let access: StoreAccess;
let management: OwnerManagement;
let admin: string;
const now = () => new Date('2026-11-12T16:01:00.000Z');
const serviceTime = '2026-11-12T15:59:00.000Z';
beforeAll(async () => {
  connection = connectDatabase(process.env.TEST_DATABASE_URL!);
  onboarding = new Onboarding({ db: connection.db, encryptionKey: randomBytes(32).toString('hex'),
    wechat: { exchange: async code => ({ provider: 'development', appId: 'owner-tests', subjectId: code }) } });
  access = new StoreAccess({ db: connection.db, onboarding });
  management = new OwnerManagement({ db: connection.db, onboarding, now });
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!, 'owner-tests@test.local', 'owner-test-password');
  admin = (await onboarding.loginAdmin('owner-tests@test.local', 'owner-test-password')).token;
});

async function orderFor(token: string, storeId: string) {
  const orders = new ServiceOrders({ db: connection.db, onboarding, now });
  const service = await orders.publishService(token, storeId, { requestId: randomUUID(), serviceId: randomUUID(), expectedVersion: 0, name: '洗剪吹', priceFen: '5800', active: true });
  const staff = await orders.saveServiceStaff(token, storeId, { requestId: randomUUID(), staffId: randomUUID(), expectedVersion: 0, name: '小林', active: true });
  return orders.createWalkIn(token, storeId, { requestId: randomUUID(), serviceStaffId: staff.id, items: [{ serviceId: service.id, serviceVersion: 1, quantity: 1 }] });
}

it('店主管理日结沿用现金、服务、免单和外部款跨日口径，跨店与收银统一不可见', async () => {
  const owner = (await onboarding.loginMerchant(randomUUID())).token;
  const store = await storeFor(owner);
  const cash = new CashSettlement({ db: connection.db, onboarding, now });
  const adjustments = new OrderAdjustments({ db: connection.db, onboarding, now });
  const cashOrder = await orderFor(owner, store.id);
  await cash.settleCash(owner, store.id, cashOrder.id, { requestId: randomUUID(), amountFen: '5800', cashReceived: true, serviceOccurredAt: serviceTime });
  const external = await orderFor(owner, store.id);
  await adjustments.approvePrice(owner, store.id, external.id, { requestId: randomUUID(), expectedPricingVersion: 1, amountFen: '4800', reason: '老客优惠' });
  await cash.recordExternal(owner, store.id, external.id, { requestId: randomUUID(), expectedPricingVersion: 2, amountFen: '4800', received: true, externalChannel: 'wechat', businessReference: randomUUID(), receivedAt: serviceTime, serviceOccurredAt: serviceTime });
  const waiver = await orderFor(owner, store.id);
  await adjustments.approvePrice(owner, store.id, waiver.id, { requestId: randomUUID(), expectedPricingVersion: 1, amountFen: '0', reason: '服务补偿' });
  await adjustments.completeWaiver(owner, store.id, waiver.id, { requestId: randomUUID(), expectedPricingVersion: 2, serviceOccurredAt: serviceTime });
  await orderFor(owner, store.id); // Drafts must not inflate service totals.
  expect(await management.getDailySummary(owner, store.id, '2026-11-12')).toMatchObject({
    cash: { amountFen: '0' }, service: { amountFen: '10600', orderCount: 3, quantity: 3 },
    external: { amountFen: '4800' }, externalBooked: { amountFen: '0' }, waived: { orderCount: 1, originalAmountFen: '5800' },
  });
  expect(await management.getDailySummary(owner, store.id, '2026-11-13')).toEqual(await cash.getDailySummary(owner, store.id, '2026-11-13'));
  expect(await management.getDailySummary(owner, store.id, '2026-11-13')).toMatchObject({ cash: { amountFen: '5800', reconciliationStatus: 'unreconciled' }, externalBooked: { amountFen: '4800' }, service: { amountFen: '0' } });
  const cashier = (await onboarding.loginMerchant(randomUUID())).token;
  await access.acceptCashier(cashier, (await access.inviteCashier(owner, store.id)).code);
  await expect(management.getDailySummary(cashier, store.id, '2026-11-13')).rejects.toMatchObject({ code: 'STORE_NOT_FOUND', status: 404 });
  await expect(management.getDailySummary(owner, randomUUID(), '2026-11-13')).rejects.toMatchObject({ code: 'STORE_NOT_FOUND', status: 404 });
  await expect(management.getDailySummary('', store.id, '2026-11-13')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
});
afterAll(async () => { await connection?.pool.end(); });
async function storeFor(token: string) {
  const store = await onboarding.createStore(admin, { requestId: randomUUID(), name: '店主管理验收店', address: '西安市测试路28号', contactName: '店主', contactPhone: '13800000001' });
  await onboarding.acceptOwnerInvitation(token, (await onboarding.createOwnerInvitation(admin, store.id)).code);
  return { ...store, ownerAssigned: true };
}

it('店主管理列表只返回本人有效店主门店，不混入本人任收银或他人门店', async () => {
  const owner = (await onboarding.loginMerchant(randomUUID())).token;
  const other = (await onboarding.loginMerchant(randomUUID())).token;
  expect(await management.listStores(owner)).toEqual([]);
  const owned = await storeFor(owner);
  const cashierStore = await storeFor(other);
  await access.acceptCashier(owner, (await access.inviteCashier(other, cashierStore.id)).code);
  await storeFor(other);
  expect(await management.listStores(owner)).toEqual([owned]);
  await expect(management.listStores('')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  await expect(management.listStores(admin)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
});

it('批准列表保留改价与免单的每个版本，按稳定顺序返回最近100条并说明截断', async () => {
  const owner = (await onboarding.loginMerchant(randomUUID())).token;
  const store = await storeFor(owner);
  const order = await orderFor(owner, store.id);
  const adjustments = new OrderAdjustments({ db: connection.db, onboarding, now });
  expect(await management.listPriceApprovals(owner, store.id)).toEqual({ storeId: store.id, items: [], limit: 100, hasMore: false });
  const approve = (version: number, amountFen: string) => adjustments.approvePrice(owner, store.id, order.id, { requestId: randomUUID(), expectedPricingVersion: version, amountFen, reason: '历史批准依据' });
  await approve(1, '4800');
  await approve(2, '0');
  expect((await management.listPriceApprovals(owner, store.id)).items).toMatchObject([
    { orderId: order.id, version: 3, kind: 'waiver', originalTotalFen: '5800', previousTotalFen: '4800', approvedTotalFen: '0', reason: '历史批准依据' },
    { orderId: order.id, version: 2, kind: 'price_change', originalTotalFen: '5800', previousTotalFen: '5800', approvedTotalFen: '4800' },
  ]);
  for (let version = 3; version <= 102; version++) await approve(version, '4800');
  const result = await management.listPriceApprovals(owner, store.id);
  expect(result).toMatchObject({ limit: 100, hasMore: true });
  expect(result.items).toHaveLength(100);
  expect(result.items[0]).toMatchObject({ version: 103, approvedTotalFen: '4800' });
  expect(result.items[99]).toMatchObject({ version: 4 });
  const other = (await onboarding.loginMerchant(randomUUID())).token;
  await access.acceptCashier(other, (await access.inviteCashier(owner, store.id)).code);
  await expect(management.listPriceApprovals(other, store.id)).rejects.toMatchObject({ code: 'STORE_NOT_FOUND', status: 404 });
  await expect(management.listPriceApprovals(owner, randomUUID())).rejects.toMatchObject({ code: 'STORE_NOT_FOUND', status: 404 });
  await expect(management.listPriceApprovals('', store.id)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
});

it('有实际订单、批准和收款后重放迁移，管理结果及旧凭证不变，运行账号继续受RLS约束', async () => {
  const owner = (await onboarding.loginMerchant(randomUUID())).token;
  const store = await storeFor(owner);
  const order = await orderFor(owner, store.id);
  const adjustments = new OrderAdjustments({ db: connection.db, onboarding, now });
  const cash = new CashSettlement({ db: connection.db, onboarding, now });
  await adjustments.approvePrice(owner, store.id, order.id, { requestId: randomUUID(), expectedPricingVersion: 1, amountFen: '4800', reason: '迁移重放样本' });
  const receipt = await cash.settleCash(owner, store.id, order.id, { requestId: randomUUID(), expectedPricingVersion: 2, amountFen: '4800', cashReceived: true, serviceOccurredAt: serviceTime });
  const approvals = await management.listPriceApprovals(owner, store.id);
  const summary = await management.getDailySummary(owner, store.id, '2026-11-13');
  await migrate(process.env.TEST_ADMIN_DATABASE_URL!);
  await migrate(process.env.TEST_ADMIN_DATABASE_URL!);
  expect(await management.listStores(owner)).toEqual([store]);
  expect(await management.listPriceApprovals(owner, store.id)).toEqual(approvals);
  expect(await management.getDailySummary(owner, store.id, '2026-11-13')).toEqual(summary);
  expect(await cash.getReceipt(owner, store.id, receipt.id)).toEqual(receipt);
  const other = (await onboarding.loginMerchant(randomUUID())).token;
  const otherStore = await storeFor(other);
  const otherOrder = await orderFor(other, otherStore.id);
  const actor = await onboarding.authenticate(owner, 'merchant');
  await withPrincipal(connection.db, actor, async tx => {
    await tx.execute(sql`SELECT set_config('app.store_id', ${store.id}, true),set_config('app.store_role','owner',true)`);
    expect((await tx.execute(sql`SELECT id FROM orders WHERE id=${otherOrder.id}`)).rows).toEqual([]);
    expect((await tx.execute(sql`SELECT current_setting('app.platform_admin') AS elevated`)).rows).toEqual([{ elevated: 'false' }]);
  });
  expect((await connection.pool.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user')).rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
  expect((await connection.pool.query('SELECT id FROM orders')).rows).toEqual([]);
});

it('门店授权停用和用户停用立即作用于旧管理会话', async () => {
  const owner = (await onboarding.loginMerchant(randomUUID())).token;
  const store = await storeFor(owner);
  const actor = await onboarding.authenticate(owner, 'merchant');
  const fixtures = new Pool({ connectionString: process.env.TEST_ADMIN_DATABASE_URL! });
  try {
    await fixtures.query("UPDATE store_staff SET status='disabled' WHERE store_id=$1 AND user_id=$2", [store.id, actor.userId]);
    expect(await management.listStores(owner)).toEqual([]);
    await expect(management.getDailySummary(owner, store.id, '2026-11-13')).rejects.toMatchObject({ code: 'STORE_NOT_FOUND' });
    await expect(management.listPriceApprovals(owner, store.id)).rejects.toMatchObject({ code: 'STORE_NOT_FOUND' });
    await fixtures.query("UPDATE users SET status='disabled' WHERE id=$1", [actor.userId]);
    await expect(management.listStores(owner)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  } finally { await fixtures.end(); }
});
