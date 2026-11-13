import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { Onboarding, StoreAccess, ServiceOrders, CashSettlement, OrderAdjustments } from '@salon/business';
import { connectDatabase } from '@salon/db';
import { provisionAdmin } from '../packages/business/src/provision-admin';
import { Pool } from 'pg';
import { sql } from 'drizzle-orm';
import { withPrincipal } from '@salon/db';
import { migrate } from '../packages/db/src/migrate';

let connection:ReturnType<typeof connectDatabase>;let onboarding:Onboarding;let access:StoreAccess;let orders:ServiceOrders;let cash:CashSettlement;let adjustments:OrderAdjustments;let admin:string;
const now=()=>new Date('2026-11-12T16:01:00.000Z');
beforeAll(async()=>{
  connection=connectDatabase(process.env.TEST_DATABASE_URL!);
  onboarding=new Onboarding({db:connection.db,encryptionKey:randomBytes(32).toString('hex'),wechat:{exchange:async code=>({provider:'development',appId:'adjust-merchant',subjectId:code})},customerWechat:{exchange:async code=>({provider:'development',appId:'adjust-customer',subjectId:code})}});
  access=new StoreAccess({db:connection.db,onboarding});orders=new ServiceOrders({db:connection.db,onboarding,now});cash=new CashSettlement({db:connection.db,onboarding,now});adjustments=new OrderAdjustments({db:connection.db,onboarding,now});
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!,'adjust@test.local','adjust-test-password-only');admin=(await onboarding.loginAdmin('adjust@test.local','adjust-test-password-only')).token;
});
afterAll(async()=>{await connection?.pool.end();});
async function setupOrder() {
  const store=await onboarding.createStore(admin,{requestId:randomUUID(),name:'改价免单测试店',address:'西安市测试路23号',contactName:'店主',contactPhone:'13800000001'});
  const owner=(await onboarding.loginMerchant(randomUUID())).token;await onboarding.acceptOwnerInvitation(owner,(await onboarding.createOwnerInvitation(admin,store.id)).code);
  const cashier=(await onboarding.loginMerchant(randomUUID())).token;await access.acceptCashier(cashier,(await access.inviteCashier(owner,store.id)).code);
  const service=await orders.publishService(owner,store.id,{requestId:randomUUID(),serviceId:randomUUID(),expectedVersion:0,name:'洗剪吹',priceFen:'5800',active:true});
  const staff=await orders.saveServiceStaff(owner,store.id,{requestId:randomUUID(),staffId:randomUUID(),expectedVersion:0,name:'小林师傅',active:true});
  const order=await orders.createWalkIn(cashier,store.id,{requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:service.id,serviceVersion:1,quantity:1}]});
  return {store,owner,cashier,order};
}

it('只有店主能批准新应付，保留原价、原因、批准版本，旧收款确认失效',async()=>{
  const {store,owner,cashier,order}=await setupOrder();
  const input={requestId:randomUUID(),expectedPricingVersion:1,amountFen:'4800',reason:'老顾客临时优惠'};
  await expect(adjustments.approvePrice(cashier,store.id,order.id,input)).rejects.toMatchObject({code:'STORE_FORBIDDEN'});
  const approval=await adjustments.approvePrice(owner,store.id,order.id,input);
  expect(approval).toMatchObject({version:2,originalTotalFen:'5800',previousTotalFen:'5800',approvedTotalFen:'4800',reason:'老顾客临时优惠',kind:'price_change'});
  expect(await adjustments.approvePrice(owner,store.id,order.id,input)).toEqual(approval);
  const changed=await orders.getOrder(cashier,store.id,order.id);
  expect(changed).toMatchObject({originalTotalFen:'5800',totalFen:'4800',pricingVersion:2,items:[{unitPriceFen:'5800',lineTotalFen:'5800',payableFen:'4800'}],approvals:[approval]});
  const payment={requestId:randomUUID(),amountFen:'4800',cashReceived:true as const,serviceOccurredAt:'2026-11-12T15:59:00Z'};
  await expect(cash.settleCash(cashier,store.id,order.id,payment)).rejects.toMatchObject({code:'ORDER_PRICE_CHANGED'});
  const receipt=await cash.settleCash(cashier,store.id,order.id,{...payment,expectedPricingVersion:2});
  expect(receipt).toMatchObject({amountFen:'4800',pricingVersion:2,originalTotalFen:'5800',items:[{lineTotalFen:'5800',payableFen:'4800'}]});
});

it('店主批准免单后收银可完成服务，凭证实收为零且现金日结不增加',async()=>{
  const {store,owner,cashier,order}=await setupOrder();
  const input={requestId:randomUUID(),expectedPricingVersion:2,serviceOccurredAt:'2026-11-12T15:59:00Z'};
  await expect(adjustments.completeWaiver(cashier,store.id,order.id,{...input,expectedPricingVersion:1})).rejects.toMatchObject({code:'WAIVER_NOT_APPROVED'});
  await adjustments.approvePrice(owner,store.id,order.id,{requestId:randomUUID(),expectedPricingVersion:1,amountFen:'0',reason:'服务体验补偿免单'});
  const receipt=await adjustments.completeWaiver(cashier,store.id,order.id,input);
  expect(receipt).toMatchObject({method:'waiver',amountFen:'0',originalTotalFen:'5800',source:'owner_approved_waiver',reconciliationStatus:'not_applicable',approvals:[{kind:'waiver',reason:'服务体验补偿免单'}]});
  expect(await adjustments.completeWaiver(cashier,store.id,order.id,input)).toEqual(receipt);
  expect(await cash.getReceipt(owner,store.id,receipt.id)).toEqual(receipt);
  expect(await orders.getOrder(cashier,store.id,order.id)).toMatchObject({status:'completed',totalFen:'0',cashReceiptId:null,waiverReceiptId:receipt.id});
  expect(await cash.getDailySummary(owner,store.id,'2026-11-12')).toMatchObject({cash:{amountFen:'0',receiptCount:0},service:{amountFen:'0',orderCount:1,quantity:1},waived:{orderCount:1,originalAmountFen:'5800'}});
});

it('恢复联网后人工补录外部款，保留实际收款和记账日期，业务凭据跨订单防重',async()=>{
  const {store,owner,cashier,order}=await setupOrder();
  const input={requestId:randomUUID(),expectedPricingVersion:1,amountFen:'5800',received:true as const,externalChannel:'alipay' as const,businessReference:'ALIPAY-OFFLINE-20261112-001',receivedAt:'2026-11-12T15:59:30Z',serviceOccurredAt:'2026-11-12T15:59:00Z'};
  const receipt=await cash.recordExternal(cashier,store.id,order.id,input);
  expect(receipt).toMatchObject({method:'external',source:'manual_confirmation',reconciliationStatus:'unreconciled',businessReference:input.businessReference,externalChannel:'alipay',receivedAt:'2026-11-12T15:59:30.000Z',receivedDay:'2026-11-12',bookedDay:'2026-11-13'});
  expect(await cash.recordExternal(cashier,store.id,order.id,input)).toEqual(receipt);
  const next=await orders.createWalkIn(cashier,store.id,{requestId:randomUUID(),serviceStaffId:order.serviceStaff.id,items:[{serviceId:order.items[0].serviceId,serviceVersion:1,quantity:1}]});
  await expect(cash.recordExternal(cashier,store.id,next.id,{...input,requestId:randomUUID()})).rejects.toMatchObject({code:'BUSINESS_REFERENCE_USED'});
  expect(await cash.getDailySummary(owner,store.id,'2026-11-12')).toMatchObject({cash:{amountFen:'0'},external:{amountFen:'5800',receiptCount:1},externalBooked:{amountFen:'0'},service:{amountFen:'5800'}});
  expect(await cash.getDailySummary(owner,store.id,'2026-11-13')).toMatchObject({cash:{amountFen:'0'},external:{amountFen:'0'},externalBooked:{amountFen:'5800',receiptCount:1}});
});

it('价格分摊用最大余数法守恒，原始行价保留，重复和并发批准不覆盖旧版本',async()=>{
  const {store,owner,cashier,order}=await setupOrder();
  const inputs=[];
  for(let i=0;i<3;i++) {const service=await orders.publishService(owner,store.id,{requestId:randomUUID(),serviceId:randomUUID(),expectedVersion:0,name:'一分服务'+i,priceFen:'1',active:true});inputs.push({serviceId:service.id,serviceVersion:1,quantity:1});}
  const small=await orders.createWalkIn(cashier,store.id,{requestId:randomUUID(),serviceStaffId:order.serviceStaff.id,items:inputs});
  const command={requestId:randomUUID(),expectedPricingVersion:1,amountFen:'2',reason:'两分钱验收'};
  const [a,b]=await Promise.all([adjustments.approvePrice(owner,store.id,small.id,command),adjustments.approvePrice(owner,store.id,small.id,command)]);expect(a).toEqual(b);
  const priced=await orders.getOrder(owner,store.id,small.id);
  expect(priced.items.map(item=>item.payableFen)).toEqual(['1','1','0']);expect(priced.items.map(item=>item.lineTotalFen)).toEqual(['1','1','1']);
  const attempts=await Promise.allSettled([adjustments.approvePrice(owner,store.id,small.id,{...command,requestId:randomUUID(),expectedPricingVersion:2,amountFen:'1'}),adjustments.approvePrice(owner,store.id,small.id,{...command,requestId:randomUUID(),expectedPricingVersion:2,amountFen:'3'})]);
  expect(attempts.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(attempts.find(r=>r.status==='rejected')).toMatchObject({reason:{code:'ORDER_PRICE_CHANGED'}});
  await expect(adjustments.approvePrice(owner,store.id,small.id,{...command,amountFen:'3'})).rejects.toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
});

it('批准后不能使用旧版本确认，结算后不能再次改价；相同金额的新批准同样使旧确认失效',async()=>{
  const {store,owner,cashier,order}=await setupOrder();
  await adjustments.approvePrice(owner,store.id,order.id,{requestId:randomUUID(),expectedPricingVersion:1,amountFen:'5800',reason:'重新确认应付'});
  const payment={requestId:randomUUID(),amountFen:'5800',cashReceived:true as const,serviceOccurredAt:'2026-11-12T15:59:00Z'};
  await expect(cash.settleCash(cashier,store.id,order.id,payment)).rejects.toMatchObject({code:'ORDER_PRICE_CHANGED'});
  await cash.settleCash(cashier,store.id,order.id,{...payment,expectedPricingVersion:2});
  await expect(adjustments.approvePrice(owner,store.id,order.id,{requestId:randomUUID(),expectedPricingVersion:2,amountFen:'0',reason:'已经收款不可改'})).rejects.toMatchObject({code:'ORDER_ALREADY_SETTLED'});
});

it('外部业务凭据并发防重、失败回滚后可重试，补录不能传入会员扣款字段',async()=>{
  const {store,owner,cashier,order}=await setupOrder();
  const next=await orders.createWalkIn(cashier,store.id,{requestId:randomUUID(),serviceStaffId:order.serviceStaff.id,items:[{serviceId:order.items[0].serviceId,serviceVersion:1,quantity:1}]});
  const input={requestId:randomUUID(),expectedPricingVersion:1,amountFen:'5800',received:true as const,externalChannel:'wechat' as const,businessReference:randomUUID(),receivedAt:'2026-11-12T15:59:30Z',serviceOccurredAt:'2026-11-12T15:59:00Z'};
  await expect(cash.recordExternal(cashier,store.id,order.id,{...input,benefitAmountFen:'5800'} as typeof input)).rejects.toMatchObject({name:'ZodError'});
  const fixture=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL!});
  try {
    await fixture.query("CREATE FUNCTION t05_test_fail_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='completed' THEN RAISE EXCEPTION 'test failure'; END IF; RETURN NEW; END $$");
    await fixture.query('CREATE TRIGGER t05_test_fail_receipt BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION t05_test_fail_receipt()');
    await expect(cash.recordExternal(cashier,store.id,order.id,input)).rejects.toBeDefined();
    expect(await orders.getOrder(owner,store.id,order.id)).toMatchObject({status:'draft',cashReceiptId:null});
  } finally {await fixture.query('DROP TRIGGER IF EXISTS t05_test_fail_receipt ON orders');await fixture.query('DROP FUNCTION IF EXISTS t05_test_fail_receipt()');await fixture.end();}
  const result=await Promise.allSettled([cash.recordExternal(cashier,store.id,order.id,input),cash.recordExternal(cashier,store.id,next.id,{...input,requestId:randomUUID()})]);
  expect(result.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(result.find(r=>r.status==='rejected')).toMatchObject({reason:{code:'BUSINESS_REFERENCE_USED'}});
  expect(await cash.getDailySummary(owner,store.id,'2026-11-12')).toMatchObject({external:{amountFen:'5800',receiptCount:1}});
});

it('跨店、顾客、平台及离职员工不可批准或补录，原价和批准记录不可改写',async()=>{
  const a=await setupOrder();const b=await setupOrder();const input={requestId:randomUUID(),expectedPricingVersion:1,amountFen:'0',reason:'权限验收'};
  await expect(adjustments.approvePrice(a.owner,b.store.id,b.order.id,input)).rejects.toMatchObject({code:'STORE_FORBIDDEN'});
  await expect(adjustments.approvePrice(a.owner,a.store.id,b.order.id,input)).rejects.toMatchObject({code:'ORDER_NOT_FOUND'});
  const customer=(await onboarding.loginCustomer(randomUUID())).token;
  for(const token of [admin,customer]) await expect(adjustments.approvePrice(token,a.store.id,a.order.id,input)).rejects.toMatchObject({code:'UNAUTHENTICATED'});
  await adjustments.approvePrice(a.owner,a.store.id,a.order.id,input);
  const person=(await access.listStaff(a.owner,a.store.id)).find(p=>p.role==='cashier')!;await access.disableStaff(a.owner,a.store.id,person.id);
  await expect(adjustments.completeWaiver(a.cashier,a.store.id,a.order.id,{requestId:randomUUID(),expectedPricingVersion:2,serviceOccurredAt:'2026-11-12T15:59:00Z'})).rejects.toMatchObject({code:'STORE_FORBIDDEN'});
  await expect(connection.db.execute(sql`UPDATE order_approvals SET reason='改写原因'`)).rejects.toMatchObject({cause:{code:'42501'}});
  await withPrincipal(connection.db,await onboarding.authenticate(admin,'platform'),async tx=>{expect((await tx.execute(sql`SELECT * FROM order_approvals`)).rows).toEqual([]);});
  await migrate(process.env.TEST_ADMIN_DATABASE_URL!);
  expect(await orders.getOrder(a.owner,a.store.id,a.order.id)).toMatchObject({originalTotalFen:'5800',totalFen:'0',approvals:[{reason:'权限验收'}]});
});

it('批准和免单完成失败时分别整体回滚；数据库拒绝无批准改价和收银直接改价',async()=>{
  const {store,owner,cashier,order}=await setupOrder();
  const actor=await onboarding.authenticate(owner,'merchant');
  await expect(withPrincipal(connection.db,actor,async tx=>{await tx.execute(sql`SELECT set_config('app.store_id',${store.id},true)`);await tx.execute(sql`UPDATE orders SET total_fen=1 WHERE id=${order.id}`);})).rejects.toMatchObject({cause:{code:'23514'}});
  await expect(withPrincipal(connection.db,await onboarding.authenticate(cashier,'merchant'),async tx=>{await tx.execute(sql`SELECT set_config('app.store_id',${store.id},true)`);await tx.execute(sql`UPDATE orders SET total_fen=1,status='completed' WHERE id=${order.id}`);})).rejects.toMatchObject({cause:{code:'42501'}});
  const input={requestId:randomUUID(),expectedPricingVersion:1,amountFen:'0',reason:'原子免单验收'};
  const fixture=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL!});
  try {
    await fixture.query("CREATE FUNCTION t05_test_fail_approval() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END $$");
    await fixture.query('CREATE TRIGGER t05_test_fail_approval BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION t05_test_fail_approval()');
    await expect(adjustments.approvePrice(owner,store.id,order.id,input)).rejects.toBeDefined();
    expect(await orders.getOrder(owner,store.id,order.id)).toMatchObject({totalFen:'5800',pricingVersion:1,approvals:[]});
    await fixture.query('DROP TRIGGER t05_test_fail_approval ON orders');
    await adjustments.approvePrice(owner,store.id,order.id,input);
    await fixture.query('CREATE TRIGGER t05_test_fail_approval BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION t05_test_fail_approval()');
    await expect(adjustments.completeWaiver(cashier,store.id,order.id,{requestId:randomUUID(),expectedPricingVersion:2,serviceOccurredAt:'2026-11-12T15:59:00Z'})).rejects.toBeDefined();
    expect(await orders.getOrder(owner,store.id,order.id)).toMatchObject({status:'draft',waiverReceiptId:null});
    expect(await cash.getDailySummary(owner,store.id,'2026-11-12')).toMatchObject({waived:{orderCount:0},service:{orderCount:0}});
  } finally {await fixture.query('DROP TRIGGER IF EXISTS t05_test_fail_approval ON orders');await fixture.query('DROP FUNCTION IF EXISTS t05_test_fail_approval()');await fixture.end();}
});
