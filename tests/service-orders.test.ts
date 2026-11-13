import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { Onboarding, StoreAccess, ServiceOrders } from '@salon/business';
import { connectDatabase } from '@salon/db';
import { provisionAdmin } from '../packages/business/src/provision-admin';
import { sql } from 'drizzle-orm';
import { withPrincipal } from '@salon/db';
import { migrate } from '../packages/db/src/migrate';
import { Pool } from 'pg';

let connection: ReturnType<typeof connectDatabase>;
let onboarding: Onboarding;
let access: StoreAccess;
let orders: ServiceOrders;
let admin: string;
beforeAll(async () => {
  connection = connectDatabase(process.env.TEST_DATABASE_URL!);
  onboarding = new Onboarding({ db: connection.db, encryptionKey: randomBytes(32).toString('hex'),
    wechat: { exchange: async code => ({provider:'development',appId:'orders-merchant',subjectId:code}) },
    customerWechat: { exchange: async code => ({provider:'development',appId:'orders-customer',subjectId:code}) },
  });
  access = new StoreAccess({db:connection.db,onboarding});
  orders = new ServiceOrders({db:connection.db,onboarding});
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!,'orders@test.local','orders-test-password-only');
  admin = (await onboarding.loginAdmin('orders@test.local','orders-test-password-only')).token;
});
afterAll(async () => { await connection?.pool.end(); });
async function storeSetup() {
  const store = await onboarding.createStore(admin,{requestId:randomUUID(),name:'服务开单测试店',address:'西安市测试路20号',contactName:'店主',contactPhone:'13800000008'});
  const owner = (await onboarding.loginMerchant(randomUUID())).token;
  await onboarding.acceptOwnerInvitation(owner,(await onboarding.createOwnerInvitation(admin,store.id)).code);
  const cashier = (await onboarding.loginMerchant(randomUUID())).token;
  await access.acceptCashier(cashier,(await access.inviteCashier(owner,store.id)).code);
  return {store,owner,cashier};
}
const serviceInput = () => ({requestId:randomUUID(),serviceId:randomUUID(),expectedVersion:0,name:'洗剪吹',priceFen:'5800',active:true});
const staffInput = () => ({requestId:randomUUID(),staffId:randomUUID(),expectedVersion:0,name:'小林师傅',active:true});

it('店主发布服务后收银可读取默认售价，收银不能发布或修改价格',async()=>{
  const {store,owner,cashier}=await storeSetup();
  const input=serviceInput();
  const service=await orders.publishService(owner,store.id,input);
  expect(service).toMatchObject({id:input.serviceId,name:'洗剪吹',priceFen:'5800',version:1,active:true});
  expect(await orders.listServices(cashier,store.id)).toEqual([service]);
  await expect(orders.publishService(cashier,store.id,{...input,requestId:randomUUID(),expectedVersion:1,priceFen:'1'})).rejects.toMatchObject({code:'STORE_FORBIDDEN'});
});

it('收银开散客单保存原服务和价格，服务更新、人员改名离职后历史快照仍可查',async()=>{
  const {store,owner,cashier}=await storeSetup();
  const service=await orders.publishService(owner,store.id,serviceInput());
  const staff=await orders.saveServiceStaff(owner,store.id,staffInput());
  const order=await orders.createWalkIn(cashier,store.id,{requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:service.id,serviceVersion:1,quantity:2}]});
  expect(order).toMatchObject({status:'draft',customerType:'walk_in',totalFen:'11600',serviceStaff:{id:staff.id,name:'小林师傅'},items:[{serviceId:service.id,serviceVersion:1,name:'洗剪吹',unitPriceFen:'5800',quantity:2,lineTotalFen:'11600'}]});
  await orders.publishService(owner,store.id,{requestId:randomUUID(),serviceId:service.id,expectedVersion:1,name:'新洗剪吹',priceFen:'6800',active:true});
  await orders.saveServiceStaff(owner,store.id,{requestId:randomUUID(),staffId:staff.id,expectedVersion:1,name:'林师傅',active:false});
  expect(await orders.getOrder(cashier,store.id,order.id)).toEqual(order);
  expect(await orders.listOrders(owner,store.id)).toContainEqual(order);
  expect(await orders.listServiceStaff(cashier,store.id)).toContainEqual(expect.objectContaining({id:staff.id,name:'林师傅',active:false}));
  await expect(orders.createWalkIn(cashier,store.id,{requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:service.id,serviceVersion:2,quantity:1}]})).rejects.toMatchObject({code:'SERVICE_STAFF_UNAVAILABLE'});
});

it('并发开单重试只生成一单，配置变化后同请求仍返回原单，冲突载荷拒绝',async()=>{
  const {store,owner,cashier}=await storeSetup();
  const input=serviceInput();
  const [service,retry]=await Promise.all([orders.publishService(owner,store.id,input),orders.publishService(owner,store.id,input)]);
  expect(retry).toEqual(service);
  const staffInputValue=staffInput();
  const staff=await orders.saveServiceStaff(owner,store.id,staffInputValue);
  expect(await orders.saveServiceStaff(owner,store.id,staffInputValue)).toEqual(staff);
  const command={requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:service.id,serviceVersion:1,quantity:1}]};
  const [first,second]=await Promise.all([orders.createWalkIn(cashier,store.id,command),orders.createWalkIn(cashier,store.id,command)]);
  expect(first).toEqual(second);
  await orders.publishService(owner,store.id,{...input,requestId:randomUUID(),expectedVersion:1,priceFen:'9900',active:false});
  await orders.saveServiceStaff(owner,store.id,{...staffInputValue,requestId:randomUUID(),expectedVersion:1,active:false});
  expect(await orders.createWalkIn(cashier,store.id,command)).toEqual(first);
  expect(await orders.listOrders(cashier,store.id)).toEqual([first]);
  await expect(orders.createWalkIn(cashier,store.id,{...command,items:[{...command.items[0],quantity:2}]})).rejects.toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
  expect((await access.listAudit(owner,store.id)).filter(e=>e.action==='order.walk_in_created')).toHaveLength(1);
});

it('旧价格版本、下架服务及越权人员不能开单，拒绝后没有半张订单',async()=>{
  const {store,owner,cashier}=await storeSetup();
  const input=serviceInput();const service=await orders.publishService(owner,store.id,input);
  const staff=await orders.saveServiceStaff(owner,store.id,staffInput());
  const command={requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:service.id,serviceVersion:1,quantity:1}]};
  await orders.publishService(owner,store.id,{...input,requestId:randomUUID(),expectedVersion:1,priceFen:'6900'});
  await expect(orders.createWalkIn(cashier,store.id,command)).rejects.toMatchObject({code:'SERVICE_CHANGED'});
  const updated={...command,items:[{...command.items[0],serviceVersion:2}]};
  await expect(orders.createWalkIn(cashier,store.id,{...updated,items:[...updated.items,{serviceId:randomUUID(),serviceVersion:1,quantity:1}]})).rejects.toMatchObject({code:'SERVICE_UNAVAILABLE'});
  expect(await orders.listOrders(owner,store.id)).toEqual([]);
  await orders.createWalkIn(cashier,store.id,updated);
  const person=(await access.listStaff(owner,store.id)).find(s=>s.role==='cashier')!;
  await access.disableStaff(owner,store.id,person.id);
  await expect(orders.createWalkIn(cashier,store.id,{...updated,requestId:randomUUID()})).rejects.toMatchObject({code:'STORE_FORBIDDEN'});
  await expect(orders.listOrders(cashier,store.id)).rejects.toMatchObject({code:'STORE_FORBIDDEN'});
});

it('跨店服务、人员和订单隔离，顾客与平台角色不能使用商家开单动作',async()=>{
  const a=await storeSetup();const b=await storeSetup();
  const service=await orders.publishService(a.owner,a.store.id,serviceInput());
  const staff=await orders.saveServiceStaff(a.owner,a.store.id,staffInput());
  const otherStaff=await orders.saveServiceStaff(b.owner,b.store.id,staffInput());
  const command={requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:service.id,serviceVersion:1,quantity:1}]};
  const order=await orders.createWalkIn(a.cashier,a.store.id,command);
  await expect(orders.listServices(a.cashier,b.store.id)).rejects.toMatchObject({code:'STORE_FORBIDDEN'});
  await expect(orders.publishService(a.owner,b.store.id,serviceInput())).rejects.toMatchObject({code:'STORE_FORBIDDEN'});
  await expect(orders.saveServiceStaff(a.cashier,a.store.id,staffInput())).rejects.toMatchObject({code:'STORE_FORBIDDEN'});
  await expect(orders.createWalkIn(b.cashier,b.store.id,command)).rejects.toMatchObject({code:'SERVICE_STAFF_UNAVAILABLE'});
  await expect(orders.createWalkIn(b.cashier,b.store.id,{...command,serviceStaffId:otherStaff.id})).rejects.toMatchObject({code:'SERVICE_UNAVAILABLE'});
  await expect(orders.getOrder(b.cashier,b.store.id,order.id)).rejects.toMatchObject({code:'ORDER_NOT_FOUND'});
  const customer=(await onboarding.loginCustomer(randomUUID())).token;
  for(const token of [admin,customer]) await expect(orders.createWalkIn(token,a.store.id,command)).rejects.toMatchObject({code:'UNAUTHENTICATED'});
  await migrate(process.env.TEST_ADMIN_DATABASE_URL!);
  expect(await orders.getOrder(a.owner,a.store.id,order.id)).toEqual(order);
  for(const actor of [await onboarding.authenticate(admin,'platform'),await onboarding.authenticate(a.owner,'merchant')]) await withPrincipal(connection.db,actor,async tx=>{
    expect((await tx.execute(sql`SELECT id FROM orders`)).rows).toEqual([]);
    expect((await tx.execute(sql`SELECT id FROM service_staff`)).rows).toEqual([]);
  });
  expect((await connection.pool.query('SELECT id FROM orders')).rows).toEqual([]);
});

it('两个店主同时更新相同服务版本只发布一次，过时编辑不能覆盖新版本',async()=>{
  const {store,owner}=await storeSetup();const input=serviceInput();
  await orders.publishService(owner,store.id,input);
  const results=await Promise.allSettled([
    orders.publishService(owner,store.id,{...input,requestId:randomUUID(),expectedVersion:1,priceFen:'6800'}),
    orders.publishService(owner,store.id,{...input,requestId:randomUUID(),expectedVersion:1,priceFen:'7800'}),
  ]);
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  expect(results.find(r=>r.status==='rejected')).toMatchObject({reason:{code:'SERVICE_VERSION_CONFLICT'}});
  expect((await orders.listServices(owner,store.id))[0].version).toBe(2);
  await expect(orders.publishService(owner,store.id,{...input,name:'改写旧请求'})).rejects.toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
});

it('数据库中途拒绝订单明细时整单回滚，原请求可重新提交且不留下重复审计',async()=>{
  const {store,owner,cashier}=await storeSetup();
  const one=await orders.publishService(owner,store.id,serviceInput());
  const two=await orders.publishService(owner,store.id,{...serviceInput(),name:'T03回滚故障服务'});
  const staff=await orders.saveServiceStaff(owner,store.id,staffInput());
  const command={requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:one.id,serviceVersion:1,quantity:1},{serviceId:two.id,serviceVersion:1,quantity:1}]};
  // Failure injection at the agreed PostgreSQL seam, not a mocked internal collaborator.
  const fixture=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL!});
  try {
    await fixture.query("CREATE FUNCTION t03_test_reject_item() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.service_name='T03回滚故障服务' THEN RAISE EXCEPTION 'test storage failure'; END IF; RETURN NEW; END $$");
    await fixture.query('CREATE TRIGGER t03_test_reject_item BEFORE INSERT ON order_items FOR EACH ROW EXECUTE FUNCTION t03_test_reject_item()');
    await expect(orders.createWalkIn(cashier,store.id,command)).rejects.toBeDefined();
    expect(await orders.listOrders(owner,store.id)).toEqual([]);
    expect((await access.listAudit(owner,store.id)).filter(e=>e.action==='order.walk_in_created')).toEqual([]);
  } finally {
    await fixture.query('DROP TRIGGER IF EXISTS t03_test_reject_item ON order_items');
    await fixture.query('DROP FUNCTION IF EXISTS t03_test_reject_item()');
    await fixture.end();
  }
  expect(await orders.createWalkIn(cashier,store.id,command)).toMatchObject({totalFen:'11600'});
  expect(await orders.listOrders(owner,store.id)).toHaveLength(1);
});

it('RLS 限定选中门店且快照不可改写，数据库外键拒绝跨店服务挂接订单',async()=>{
  const a=await storeSetup();const b=await storeSetup();
  const service=await orders.publishService(a.owner,a.store.id,serviceInput());
  const otherService=await orders.publishService(b.owner,b.store.id,serviceInput());
  const staff=await orders.saveServiceStaff(a.owner,a.store.id,staffInput());
  const order=await orders.createWalkIn(a.cashier,a.store.id,{requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:service.id,serviceVersion:1,quantity:1}]});
  const actor=await onboarding.authenticate(a.owner,'merchant');
  await withPrincipal(connection.db,actor,async tx=>{
    await tx.execute(sql`SELECT set_config('app.store_id',${a.store.id},true)`);
    expect((await tx.execute(sql`SELECT id FROM services`)).rows).toEqual([{id:service.id}]);
    expect((await tx.execute(sql`SELECT id FROM orders`)).rows).toEqual([{id:order.id}]);
  });
  await expect(withPrincipal(connection.db,actor,async tx=>{
    await tx.execute(sql`SELECT set_config('app.store_id',${a.store.id},true)`);
    await tx.execute(sql`INSERT INTO order_items(id,store_id,order_id,line_number,service_id,service_version,service_name,unit_price_fen,quantity,line_total_fen)
      VALUES(${randomUUID()},${a.store.id},${order.id},2,${otherService.id},1,'外店服务',5800,1,5800)`);
  })).rejects.toMatchObject({cause:{code:'23503'}});
  await expect(connection.db.execute(sql`UPDATE order_items SET unit_price_fen=1`)).rejects.toMatchObject({cause:{code:'42501'}});
  await expect(connection.db.execute(sql`UPDATE service_versions SET name='改写快照'`)).rejects.toMatchObject({cause:{code:'42501'}});
});
