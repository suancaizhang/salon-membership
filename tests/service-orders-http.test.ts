import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { connectDatabase } from '@salon/db';
import { Onboarding, StoreAccess } from '@salon/business';
import { provisionAdmin } from '../packages/business/src/provision-admin';
import { createApplication } from '../apps/api/src/app';
import { DevelopmentWechatLogin } from '../apps/api/src/wechat';

let connection:ReturnType<typeof connectDatabase>;
let app:Awaited<ReturnType<typeof createApplication>>;
let base:string;let owner:string;let cashier:string;let storeId:string;
beforeAll(async()=>{
  connection=connectDatabase(process.env.TEST_DATABASE_URL!);
  const encryptionKey=randomBytes(32).toString('hex');
  const onboarding=new Onboarding({db:connection.db,encryptionKey,wechat:new DevelopmentWechatLogin()});
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!,'orders-http@test.local','orders-http-password-only');
  const admin=(await onboarding.loginAdmin('orders-http@test.local','orders-http-password-only')).token;
  storeId=(await onboarding.createStore(admin,{requestId:randomUUID(),name:'开单 HTTP 测试店',address:'西安市测试路21号',contactName:'店主',contactPhone:'13800000001'})).id;
  owner=(await onboarding.loginMerchant('http-service-owner')).token;
  await onboarding.acceptOwnerInvitation(owner,(await onboarding.createOwnerInvitation(admin,storeId)).code);
  cashier=(await onboarding.loginMerchant('http-service-cashier')).token;
  const access=new StoreAccess({db:connection.db,onboarding});
  await access.acceptCashier(cashier,(await access.inviteCashier(owner,storeId)).code);
  app=await createApplication({db:connection.db,encryptionKey,mode:'development',adminOrigin:'http://127.0.0.1:5173'});
  await app.listen(0,'127.0.0.1');base=await app.getUrl();
});
afterAll(async()=>{await app?.close();await connection?.pool.end();});
const request=(path:string,token:string,body?:unknown)=>fetch(base+'/api/merchant/stores/'+storeId+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:body===undefined?undefined:JSON.stringify(body)});

it('HTTP 店主配置后收银开单，客户端不能伪造价格或发布售价',async()=>{
  const serviceInput={requestId:randomUUID(),serviceId:randomUUID(),expectedVersion:0,name:'精剪',priceFen:'8800',active:true};
  expect((await request('/services',owner,serviceInput)).status).toBe(201);
  const staff=await (await request('/service-staff',owner,{requestId:randomUUID(),staffId:randomUUID(),expectedVersion:0,name:'张师傅',active:true})).json();
  expect(await (await request('/services',cashier)).json()).toMatchObject([{name:'精剪',priceFen:'8800'}]);
  expect((await request('/services',cashier,{...serviceInput,requestId:randomUUID(),expectedVersion:1,priceFen:'1'})).status).toBe(403);
  const command={requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:serviceInput.serviceId,serviceVersion:1,quantity:1}]};
  expect((await request('/orders',cashier,{...command,totalFen:'1'})).status).toBe(400);
  expect((await request('/orders',cashier,{...command,items:[{...command.items[0],priceFen:'1'}]})).status).toBe(400);
  const created=await request('/orders',cashier,command);expect(created.status).toBe(201);
  const order=await created.json();expect(order).toMatchObject({totalFen:'8800',status:'draft'});
  expect(await (await request('/orders/'+order.id,cashier)).json()).toEqual(order);
  expect(await (await request('/orders',cashier)).json()).toEqual([order]);
});

it('HTTP 确认现金、读取凭证与基础日结，重试不多收且拒绝伪造记账日期',async()=>{
  const service={requestId:randomUUID(),serviceId:randomUUID(),expectedVersion:0,name:'现金验收精剪',priceFen:'5800',active:true};
  await request('/services',owner,service);
  const staff=await(await request('/service-staff',owner,{requestId:randomUUID(),staffId:randomUUID(),expectedVersion:0,name:'现金验收师傅',active:true})).json();
  const order=await(await request('/orders',cashier,{requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:service.serviceId,serviceVersion:1,quantity:1}]})).json();
  const input={requestId:randomUUID(),amountFen:'5800',cashReceived:true,serviceOccurredAt:new Date(Date.now()-60_000).toISOString()};
  const path='/orders/'+order.id+'/cash-settlement';
  const response=await request(path,cashier,input);
  expect(response.status).toBe(200);
  const receipt=await response.json();expect(receipt).toMatchObject({orderId:order.id,amountFen:'5800',source:'manual_confirmation',reconciliationStatus:'unreconciled'});
  expect(await(await request(path,cashier,input)).json()).toEqual(receipt);
  expect(await(await request('/cash-receipts/'+receipt.id,cashier)).json()).toEqual(receipt);
  expect(await(await request('/orders/'+order.id,cashier)).json()).toMatchObject({status:'completed',cashReceiptId:receipt.id});
  expect(await(await request('/daily-summary/'+receipt.bookedDay,owner)).json()).toMatchObject({cash:{amountFen:'5800',receiptCount:1}});
  expect(await(await request('/daily-summary/'+receipt.serviceDay,owner)).json()).toMatchObject({service:{amountFen:'5800',orderCount:1}});
  expect((await request('/daily-summary/'+receipt.bookedDay,cashier)).status).toBe(403);
  expect((await request(path,cashier,{...input,bookedAt:'2000-01-01T00:00:00Z'})).status).toBe(400);
  expect((await request(path,cashier,{...input,cashReceived:false})).status).toBe(400);
  expect((await request(path,cashier,{...input,amountFen:'1'})).status).toBe(409);
  expect((await request('/daily-summary/2026-02-30',owner)).status).toBe(400);
});

it('HTTP 店主批准改价免单，收银只能按批准版本完成，外部补录拒绝离线权益字段',async()=>{
  const service={requestId:randomUUID(),serviceId:randomUUID(),expectedVersion:0,name:'T05精剪',priceFen:'5800',active:true};await request('/services',owner,service);
  const staff=await(await request('/service-staff',owner,{requestId:randomUUID(),staffId:randomUUID(),expectedVersion:0,name:'T05师傅',active:true})).json();
  const make=async()=> (await request('/orders',cashier,{requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:service.serviceId,serviceVersion:1,quantity:1}]})).json();
  const order=await make();const approval={requestId:randomUUID(),expectedPricingVersion:1,amountFen:'0',reason:'店主补偿免单'};
  expect((await request(`/orders/${order.id}/price-approval`,cashier,approval)).status).toBe(403);
  expect((await request(`/orders/${order.id}/price-approval`,owner,approval)).status).toBe(200);
  const occurred=new Date(Date.now()-60_000).toISOString();
  const receipt=await(await request(`/orders/${order.id}/waiver-completion`,cashier,{requestId:randomUUID(),expectedPricingVersion:2,serviceOccurredAt:occurred})).json();
  expect(receipt).toMatchObject({amountFen:'0',method:'waiver'});
  const next=await make();const external={requestId:randomUUID(),expectedPricingVersion:1,amountFen:'5800',received:true,externalChannel:'wechat',businessReference:randomUUID(),receivedAt:occurred,serviceOccurredAt:occurred};
  expect((await request(`/orders/${next.id}/external-receipt`,cashier,{...external,memberId:randomUUID(),benefitAmountFen:'5800'})).status).toBe(400);
  const recorded=await request(`/orders/${next.id}/external-receipt`,cashier,external);expect(recorded.status).toBe(200);
  expect(await recorded.json()).toMatchObject({method:'external',source:'manual_confirmation',reconciliationStatus:'unreconciled',businessReference:external.businessReference});
});
