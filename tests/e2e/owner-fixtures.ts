import { randomUUID } from 'node:crypto';
import { CashSettlement, Onboarding, OrderAdjustments, ServiceOrders, StoreAccess } from '@salon/business';
import type { Database } from '@salon/db';

export async function seedOwnerReports(db: Database, onboarding: Onboarding, admin: string) {
  const owner = (await onboarding.loginMerchant('owner-report')).token;
  const cashier = (await onboarding.loginMerchant('owner-cashier-only')).token;
  const now = () => new Date('2026-11-12T16:01:00Z');
  const orders = new ServiceOrders({ db, onboarding, now });
  const cash = new CashSettlement({ db, onboarding, now });
  const adjustments = new OrderAdjustments({ db, onboarding, now });
  const access = new StoreAccess({ db, onboarding });
  for (const [name, price] of [['青禾 · 城南店', '5800'], ['青禾 · 城北店', '9900']]) {
    const store = await onboarding.createStore(admin, { requestId: randomUUID(), name, address: '西安市日结验收路18号', contactName: '店主', contactPhone: '13800000001' });
    await onboarding.acceptOwnerInvitation(owner, (await onboarding.createOwnerInvitation(admin, store.id)).code);
    await access.acceptCashier(cashier, (await access.inviteCashier(owner, store.id)).code);
    const service = await orders.publishService(owner, store.id, { requestId: randomUUID(), serviceId: randomUUID(), expectedVersion: 0, name: '洗剪吹', priceFen: price, active: true });
    const staff = await orders.saveServiceStaff(owner, store.id, { requestId: randomUUID(), staffId: randomUUID(), expectedVersion: 0, name: '小林', active: true });
    const create = () => orders.createWalkIn(owner, store.id, { requestId: randomUUID(), serviceStaffId: staff.id, items: [{ serviceId: service.id, serviceVersion: 1, quantity: 1 }] });
    const order = await create();
    await cash.settleCash(owner, store.id, order.id, { requestId: randomUUID(), amountFen: price, cashReceived: true, serviceOccurredAt: '2026-11-12T15:59:00Z' });
    if (price === '5800') {
      const external = await create();
      await adjustments.approvePrice(owner, store.id, external.id, { requestId: randomUUID(), expectedPricingVersion: 1, amountFen: '4800', reason: '老客优惠' });
      await cash.recordExternal(owner, store.id, external.id, { requestId: randomUUID(), expectedPricingVersion: 2, amountFen: '4800', received: true, externalChannel: 'wechat', businessReference: randomUUID(), receivedAt: '2026-11-12T15:59:00Z', serviceOccurredAt: '2026-11-12T15:59:00Z' });
      const waiver = await create();
      await adjustments.approvePrice(owner, store.id, waiver.id, { requestId: randomUUID(), expectedPricingVersion: 1, amountFen: '0', reason: '服务体验补偿' });
      await adjustments.completeWaiver(owner, store.id, waiver.id, { requestId: randomUUID(), expectedPricingVersion: 2, serviceOccurredAt: '2026-11-12T15:59:00Z' });
    }
  }
}
