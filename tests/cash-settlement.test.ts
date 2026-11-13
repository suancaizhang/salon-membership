import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { Onboarding, StoreAccess, ServiceOrders, CashSettlement } from '@salon/business';
import { connectDatabase } from '@salon/db';
import { provisionAdmin } from '../packages/business/src/provision-admin';
import { Pool } from 'pg';
import { sql } from 'drizzle-orm';
import { withPrincipal } from '@salon/db';
import { migrate } from '../packages/db/src/migrate';

let connection:ReturnType<typeof connectDatabase>;
let onboarding:Onboarding;let access:StoreAccess;let orders:ServiceOrders;let cash:CashSettlement;let admin:string;
let now=new Date('2026-11-12T15:58:00.000Z');
beforeAll(async()=>{
  connection=connectDatabase(process.env.TEST_DATABASE_URL!);
  onboarding=new Onboarding({db:connection.db,encryptionKey:randomBytes(32).toString('hex'),
    wechat:{exchange:async code=>({provider:'development',appId:'cash-merchant',subjectId:code})},
    customerWechat:{exchange:async code=>({provider:'development',appId:'cash-customer',subjectId:code})},
  });
  access=new StoreAccess({db:connection.db,onboarding});
  orders=new ServiceOrders({db:connection.db,onboarding,now:()=>new Date(now)});
  cash=new CashSettlement({db:connection.db,onboarding,now:()=>new Date(now)});
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!,'cash@test.local','cash-test-password-only');
  admin=(await onboarding.loginAdmin('cash@test.local','cash-test-password-only')).token;
});
afterAll(async()=>{await connection?.pool.end();});
async function setupOrder() {
  now=new Date('2026-11-12T15:58:00.000Z');
  const store=await onboarding.createStore(admin,{requestId:randomUUID(),name:'现金结算测试店',address:'西安市测试路22号',contactName:'店主',contactPhone:'13800000001'});
  const owner=(await onboarding.loginMerchant(randomUUID())).token;
  await onboarding.acceptOwnerInvitation(owner,(await onboarding.createOwnerInvitation(admin,store.id)).code);
  const cashier=(await onboarding.loginMerchant(randomUUID())).token;
  await access.acceptCashier(cashier,(await access.inviteCashier(owner,store.id)).code);
  const service=await orders.publishService(owner,store.id,{requestId:randomUUID(),serviceId:randomUUID(),expectedVersion:0,name:'洗剪吹',priceFen:'5800',active:true});
  const staff=await orders.saveServiceStaff(owner,store.id,{requestId:randomUUID(),staffId:randomUUID(),expectedVersion:0,name:'小林师傅',active:true});
  const order=await orders.createWalkIn(cashier,store.id,{requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:service.id,serviceVersion:1,quantity:1}]});
  return {store,owner,cashier,order};
}
const command=()=>({requestId:randomUUID(),amountFen:'5800',cashReceived:true as const,serviceOccurredAt:'2026-11-12T15:59:00.000Z'});

it('收银确认收妥现金后订单完成，凭证保留原服务与金额，同一命令重试返回原凭证',async()=>{
  const {store,owner,cashier,order}=await setupOrder();
  now=new Date('2026-11-12T16:01:00.000Z');
  const input=command();
  const receipt=await cash.settleCash(cashier,store.id,order.id,input);
  expect(receipt).toMatchObject({storeId:store.id,storeName:'现金结算测试店',orderId:order.id,amountFen:'5800',method:'cash',source:'manual_confirmation',reconciliationStatus:'unreconciled',serviceOccurredAt:'2026-11-12T15:59:00.000Z',bookedAt:'2026-11-12T16:01:00.000Z',serviceDay:'2026-11-12',bookedDay:'2026-11-13',items:[{name:'洗剪吹',unitPriceFen:'5800',quantity:1,lineTotalFen:'5800'}]});
  expect(await cash.settleCash(cashier,store.id,order.id,input)).toEqual(receipt);
  expect(await cash.getReceipt(owner,store.id,receipt.id)).toEqual(receipt);
  expect(await orders.getOrder(cashier,store.id,order.id)).toMatchObject({status:'completed',cashReceiptId:receipt.id,serviceOccurredAt:input.serviceOccurredAt,completedAt:receipt.bookedAt});
  expect((await access.listAudit(owner,store.id)).filter(e=>e.action==='cash.received')).toHaveLength(1);
});

it('按上海业务日分别汇总服务消费与现金实收，跨午夜收款不混入同一天且草稿不计入消费',async()=>{
  const {store,owner,cashier,order}=await setupOrder();
  expect(await cash.getDailySummary(owner,store.id,'2026-11-12')).toMatchObject({cash:{amountFen:'0',receiptCount:0},service:{amountFen:'0',orderCount:0,quantity:0}});
  now=new Date('2026-11-12T16:01:00.000Z');
  await cash.settleCash(cashier,store.id,order.id,command());
  await expect(cash.getDailySummary(cashier,store.id,'2026-11-12')).rejects.toMatchObject({code:'STORE_FORBIDDEN'});
  expect(await cash.getDailySummary(owner,store.id,'2026-11-12')).toMatchObject({businessDay:'2026-11-12',timeZone:'Asia/Shanghai',cash:{amountFen:'0',receiptCount:0,reconciliationStatus:'unreconciled'},service:{amountFen:'5800',orderCount:1,quantity:1}});
  expect(await cash.getDailySummary(owner,store.id,'2026-11-13')).toMatchObject({cash:{amountFen:'5800',receiptCount:1,source:'manual_confirmation',reconciliationStatus:'unreconciled'},service:{amountFen:'0',orderCount:0,quantity:0}});
  expect(await cash.getDailySummary(owner,store.id,'2026-11-14')).toMatchObject({cash:{amountFen:'0'},service:{amountFen:'0'}});
});

it('并发相同命令只收一笔，不同请求也不能再次结算同一单，载荷冲突拒绝',async()=>{
  const {store,owner,cashier,order}=await setupOrder();now=new Date('2026-11-12T16:01:00.000Z');
  const input=command();
  const [first,second]=await Promise.all([cash.settleCash(cashier,store.id,order.id,input),cash.settleCash(cashier,store.id,order.id,input)]);
  expect(first).toEqual(second);
  await expect(cash.settleCash(owner,store.id,order.id,{...input,requestId:randomUUID()})).rejects.toMatchObject({code:'ORDER_ALREADY_SETTLED'});
  await expect(cash.settleCash(cashier,store.id,order.id,{...input,amountFen:'5900'})).rejects.toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
  expect(await cash.settleCash(cashier,store.id,order.id,{...input,serviceOccurredAt:'2026-11-12T23:59:00+08:00'})).toEqual(first);
  expect(await cash.getDailySummary(owner,store.id,'2026-11-13')).toMatchObject({cash:{amountFen:'5800',receiptCount:1}});
  expect((await access.listAudit(owner,store.id)).filter(e=>e.action==='cash.received')).toHaveLength(1);
});

it('金额不符、未确认实收或服务时间在未来时不结算，已保存订单不重新套用当前价格',async()=>{
  const {store,owner,cashier,order}=await setupOrder();now=new Date('2026-11-12T16:01:00.000Z');
  const input=command();
  await expect(cash.settleCash(cashier,store.id,order.id,{...input,amountFen:'1'})).rejects.toMatchObject({code:'CASH_AMOUNT_MISMATCH'});
  await expect(cash.settleCash(cashier,store.id,order.id,{...input,cashReceived:false as unknown as true})).rejects.toMatchObject({name:'ZodError'});
  await expect(cash.settleCash(cashier,store.id,order.id,{...input,serviceOccurredAt:'2026-11-13T16:01:00Z'})).rejects.toMatchObject({code:'INVALID_SERVICE_TIME'});
  expect(await orders.getOrder(owner,store.id,order.id)).toMatchObject({status:'draft',cashReceiptId:null});
  expect(await cash.getDailySummary(owner,store.id,'2026-11-13')).toMatchObject({cash:{amountFen:'0'},service:{amountFen:'0'}});
  const service=(await orders.listServices(owner,store.id))[0];
  await orders.publishService(owner,store.id,{requestId:randomUUID(),serviceId:service.id,expectedVersion:1,name:'新服务',priceFen:'6800',active:false});
  const person=(await orders.listServiceStaff(owner,store.id))[0];
  await orders.saveServiceStaff(owner,store.id,{requestId:randomUUID(),staffId:person.id,expectedVersion:1,name:'新姓名',active:false});
  const receipt=await cash.settleCash(cashier,store.id,order.id,input);
  expect(receipt).toMatchObject({amountFen:'5800',serviceStaff:{name:'小林师傅'},items:[{name:'洗剪吹',unitPriceFen:'5800'}]});
});

it('订单完成写入失败时现金事实、状态和审计一起回滚，原命令可安全重试',async()=>{
  const {store,owner,cashier,order}=await setupOrder();now=new Date('2026-11-12T16:01:00.000Z');const input=command();
  const fixture=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL!});
  try {
    await fixture.query("CREATE FUNCTION t04_test_fail_completion() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='completed' THEN RAISE EXCEPTION 'test storage failure'; END IF; RETURN NEW; END $$");
    await fixture.query('CREATE TRIGGER t04_test_fail_completion BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION t04_test_fail_completion()');
    await expect(cash.settleCash(cashier,store.id,order.id,input)).rejects.toBeDefined();
    expect(await orders.getOrder(owner,store.id,order.id)).toMatchObject({status:'draft',cashReceiptId:null});
    expect(await cash.getDailySummary(owner,store.id,'2026-11-13')).toMatchObject({cash:{amountFen:'0',receiptCount:0}});
    expect((await access.listAudit(owner,store.id)).filter(e=>e.action==='cash.received')).toEqual([]);
  } finally {
    await fixture.query('DROP TRIGGER IF EXISTS t04_test_fail_completion ON orders');
    await fixture.query('DROP FUNCTION IF EXISTS t04_test_fail_completion()');await fixture.end();
  }
  await cash.settleCash(cashier,store.id,order.id,input);
  expect(await cash.getDailySummary(owner,store.id,'2026-11-13')).toMatchObject({cash:{amountFen:'5800',receiptCount:1}});
});

it('跨店凭证、日结和现金命令拒绝，顾客平台身份与已离职员工不能收款',async()=>{
  const a=await setupOrder();const b=await setupOrder();now=new Date('2026-11-12T16:01:00.000Z');
  const receipt=await cash.settleCash(a.cashier,a.store.id,a.order.id,command());
  await expect(cash.getReceipt(b.owner,b.store.id,receipt.id)).rejects.toMatchObject({code:'RECEIPT_NOT_FOUND'});
  await expect(cash.getDailySummary(a.owner,b.store.id,'2026-11-13')).rejects.toMatchObject({code:'STORE_FORBIDDEN'});
  await expect(cash.settleCash(a.cashier,b.store.id,b.order.id,command())).rejects.toMatchObject({code:'STORE_FORBIDDEN'});
  await expect(cash.settleCash(b.cashier,b.store.id,a.order.id,command())).rejects.toMatchObject({code:'ORDER_NOT_FOUND'});
  const customer=(await onboarding.loginCustomer(randomUUID())).token;
  for(const token of [admin,customer]) await expect(cash.settleCash(token,b.store.id,b.order.id,command())).rejects.toMatchObject({code:'UNAUTHENTICATED'});
  const employee=(await access.listStaff(b.owner,b.store.id)).find(s=>s.role==='cashier')!;
  await access.disableStaff(b.owner,b.store.id,employee.id);
  await expect(cash.settleCash(b.cashier,b.store.id,b.order.id,command())).rejects.toMatchObject({code:'STORE_FORBIDDEN'});
  await migrate(process.env.TEST_ADMIN_DATABASE_URL!);
  expect(await cash.getReceipt(a.owner,a.store.id,receipt.id)).toEqual(receipt);
});

it('数据库不允许单独提交收款事实，运行账号不能修改凭证或订单金额，RLS不泄漏现金记录',async()=>{
  const {store,owner,cashier,order}=await setupOrder();now=new Date('2026-11-12T16:01:00.000Z');
  const actor=await onboarding.authenticate(owner,'merchant');
  await expect(withPrincipal(connection.db,actor,async tx=>{
    await tx.execute(sql`SELECT set_config('app.store_id',${store.id},true)`);
    await tx.execute(sql`INSERT INTO cash_entries(id,store_id,order_id,receipt_number,request_id,request_hash,amount_fen,store_name,confirmed_by,service_occurred_at,booked_at)
      VALUES(${randomUUID()},${store.id},${order.id},${randomUUID()},${randomUUID()},'test',5800,'测试店',${actor.userId},'2026-11-12T15:59:00Z','2026-11-12T16:01:00Z')`);
  })).rejects.toMatchObject({cause:{code:'23514'}});
  expect(await cash.getDailySummary(owner,store.id,'2026-11-13')).toMatchObject({cash:{amountFen:'0'}});
  const receipt=await cash.settleCash(cashier,store.id,order.id,command());
  for(const principal of [actor,await onboarding.authenticate(admin,'platform')]) await withPrincipal(connection.db,principal,async tx=>{
    expect((await tx.execute(sql`SELECT id FROM cash_entries`)).rows).toEqual([]);
  });
  expect((await connection.pool.query('SELECT id FROM cash_entries')).rows).toEqual([]);
  await expect(connection.db.execute(sql`UPDATE cash_entries SET amount_fen=1 WHERE id=${receipt.id}`)).rejects.toMatchObject({cause:{code:'42501'}});
  expect((await connection.db.execute(sql`UPDATE orders SET total_fen=1 WHERE id=${order.id}`)).rowCount).toBe(0);
  const item=order.items[0];
  await expect(withPrincipal(connection.db,actor,async tx=>{
    await tx.execute(sql`SELECT set_config('app.store_id',${store.id},true)`);
    await tx.execute(sql`INSERT INTO order_items(id,store_id,order_id,line_number,service_id,service_version,service_name,unit_price_fen,quantity,line_total_fen)
      VALUES(${randomUUID()},${store.id},${order.id},2,${item.serviceId},${item.serviceVersion},${item.name},5800,1,5800)`);
  })).rejects.toMatchObject({cause:{code:'42501'}});
});

it('不同命令并发结算同一单仍只有一笔，上海零点边界与多份数量不重复统计',async()=>{
  const {store,owner,cashier,order}=await setupOrder();now=new Date('2026-11-12T16:01:00.000Z');
  const results=await Promise.allSettled([cash.settleCash(cashier,store.id,order.id,command()),cash.settleCash(owner,store.id,order.id,command())]);
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  expect(results.find(r=>r.status==='rejected')).toMatchObject({reason:{code:'ORDER_ALREADY_SETTLED'}});
  const service=(await orders.listServices(owner,store.id))[0];const person=(await orders.listServiceStaff(owner,store.id))[0];
  const next=await orders.createWalkIn(cashier,store.id,{requestId:randomUUID(),serviceStaffId:person.id,items:[{serviceId:service.id,serviceVersion:1,quantity:2}]});
  await cash.settleCash(cashier,store.id,next.id,{...command(),amountFen:'11600',serviceOccurredAt:'2026-11-12T16:00:00.000Z'});
  expect(await cash.getDailySummary(owner,store.id,'2026-11-12')).toMatchObject({cash:{amountFen:'0'},service:{amountFen:'5800',orderCount:1,quantity:1}});
  expect(await cash.getDailySummary(owner,store.id,'2026-11-13')).toMatchObject({cash:{amountFen:'17400',receiptCount:2},service:{amountFen:'11600',orderCount:1,quantity:2}});
});

