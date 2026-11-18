import {exitFixture,exitStart} from '../tests/exit-fixture';
import {pilotFixture} from '../tests/pilot-fixture';
import {transferFixture} from '../tests/transfer-fixture';
import {operationCaseFixture,operationCorrectionFixture} from '../tests/operation-case-fixture';
import {OperationCases,CashRefunds} from '@salon/business';
import {softwareRefundFixture} from '../tests/software-refund-fixture';
import {chinaDay,addDays} from '../packages/business/src/subscription-core';
import {installLegacyTradingFixtures} from '../tests/legacy-trading-fixture';
import {PaymentResolutions,CashSettlement} from '@salon/business';
import {mixedFixture} from '../tests/mixed-fixture';
import {purchaseFixture} from '../tests/channel-purchases-fixture';
import {AlipayPay,WechatPay} from '@salon/business';
import {AlipayProtocolFixture} from '../tests/alipay-pay-fixture';
import setupDatabase from '../tests/global-setup';
import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { Onboarding } from '@salon/business';
import { DevelopmentWechatLogin } from '../apps/api/src/wechat';
import { createServer } from 'vite';
import { connectDatabase } from '@salon/db';
import { provisionAdmin } from '../packages/business/src/provision-admin';
import { createApplication } from '../apps/api/src/app';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { ownerProxyPath } from '../apps/owner-web/vite.config';
import { seedOwnerReports } from '../tests/e2e/owner-fixtures';
import {WechatProtocolFixture,wechatTestAppId} from '../tests/wechat-pay-fixture';

installLegacyTradingFixtures();
const stopDatabase = await setupDatabase();
const shutdownToken = randomBytes(32).toString('hex');
await writeFile('.local/e2e-database.json', JSON.stringify({ directory: process.env.TEST_DATABASE_DIR, shutdownToken }));
await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!, 'e2e@test.local', 'e2e-password-for-tests-only');
await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!, 'support-e2e@test.local', 'support-e2e-password-only', 'support');
const connection = connectDatabase(process.env.TEST_DATABASE_URL!);
const encryptionKey = randomBytes(32).toString('hex');
const onboarding = new Onboarding({ db: connection.db, encryptionKey, wechat: new DevelopmentWechatLogin(),customerWechat:new DevelopmentWechatLogin('customer') });
const adminToken = (await onboarding.loginAdmin('e2e@test.local', 'e2e-password-for-tests-only')).token;
await seedOwnerReports(connection.db, onboarding, adminToken);
const demoStore = await onboarding.createStore(adminToken, { requestId: randomUUID(), name: '权限验收店', address: '西安市验收路18号', contactName: '测试店主', contactPhone: '13800000009' });
const owner = await onboarding.loginMerchant('access-e2e-owner');
await onboarding.acceptOwnerInvitation(owner.token, (await onboarding.createOwnerInvitation(adminToken, demoStore.id)).code);
const secondStore = await onboarding.createStore(adminToken, { requestId: randomUUID(), name: '切换验收店', address: '西安市验收路19号', contactName: '测试店主', contactPhone: '13800000009' });
await onboarding.acceptOwnerInvitation(owner.token, (await onboarding.createOwnerInvitation(adminToken, secondStore.id)).code);
const fixtures = new Pool({ connectionString: process.env.TEST_ADMIN_DATABASE_URL! });
await fixtures.query('INSERT INTO members(id,store_id,display_name) VALUES($1,$2,$3),($4,$2,$5)', [randomUUID(),demoStore.id,'授权范围内会员',randomUUID(),'范围外会员']);
await fixtures.end();
// Deliberately isolated protocol fixture. Main runtime never imports this gateway,
// identity mapping, completion endpoint or its generated signing materials.
const wechatFixture=new WechatProtocolFixture(),wechatStore=await onboarding.createStore(adminToken,{requestId:randomUUID(),name:'微信协议浏览器测试店',address:'西安市协议验收路16号',contactName:'测试店主',contactPhone:'13800000001'}),wechatOwner=await onboarding.loginMerchant('t16-browser-owner');
await onboarding.acceptOwnerInvitation(wechatOwner.token,(await onboarding.createOwnerInvitation(adminToken,wechatStore.id)).code);
const protocolCustomer=await onboarding.loginCustomer('t16-browser-payer'),protocolActor=await onboarding.authenticate(protocolCustomer.token,'customer'),identityFixture=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL!});
try{await identityFixture.query("INSERT INTO auth_identities(id,user_id,provider,app_id,subject_id) VALUES($1,$2,'wechat',$3,$4)",[randomUUID(),protocolActor.userId,wechatTestAppId,'t16-browser-openid']);}finally{await identityFixture.end();}
await writeFile('.local/e2e-wechat.json',JSON.stringify({storeId:wechatStore.id,ownerIdentity:'t16-browser-owner',customerIdentity:'t16-browser-payer'}));
const alipayFixture=new AlipayProtocolFixture(),alipayStore=await onboarding.createStore(adminToken,{requestId:randomUUID(),name:'支付宝协议浏览器测试店',address:'西安市协议验收路17号',contactName:'测试店主',contactPhone:'13800000001'}),alipayOwner=await onboarding.loginMerchant('t17-browser-owner');
await onboarding.acceptOwnerInvitation(alipayOwner.token,(await onboarding.createOwnerInvitation(adminToken,alipayStore.id)).code);
await writeFile('.local/e2e-alipay.json',JSON.stringify({storeId:alipayStore.id,ownerIdentity:'t17-browser-owner'}));
const channelWx=await purchaseFixture(connection.db,encryptionKey,adminToken,'wechat','stored_value',{identity:'t18-browser-wechat',reference:'WX-prepay',subMerchantId:'1900000218'}),channelAli=await purchaseFixture(connection.db,encryptionKey,adminToken,'alipay','punch_card',{identity:'t18-browser-alipay',reference:'ALI-prepay',sellerId:'2088000000000018'});
const t18Identities=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL!});try{for(const s of [channelWx,channelAli]){const actor=await s.onboarding.authenticate(s.customer,'customer');await t18Identities.query("INSERT INTO auth_identities(id,user_id,provider,app_id,subject_id) VALUES($1,$2,'development','development-customer',$3)",[randomUUID(),actor.userId,s.customerIdentity]);}}finally{await t18Identities.end();}
await writeFile('.local/e2e-channel-purchases.json',JSON.stringify({wechat:{storeId:channelWx.store.id,ownerIdentity:channelWx.ownerIdentity,customerIdentity:channelWx.customerIdentity,purchase:channelWx.p},alipay:{storeId:channelAli.store.id,ownerIdentity:channelAli.ownerIdentity,customerIdentity:channelAli.customerIdentity,purchase:channelAli.p}}));
const mixedCases=await Promise.all((['cash','external','wechat','alipay'] as const).map(async(method)=>mixedFixture(connection.db,encryptionKey,adminToken,method,{identity:'t19-browser-'+method,reference:method==='wechat'?'WX-mixed':'ALI-mixed-'+method,subMerchantId:'1900000219',sellerId:'2088000000000019'})));
const t19Ids=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL!});try{for(const m of mixedCases){const actor=await m.onboarding.authenticate(m.customer,'customer');await t19Ids.query("INSERT INTO auth_identities(id,user_id,provider,app_id,subject_id) VALUES($1,$2,'development','development-customer',$3)",[randomUUID(),actor.userId,m.customerIdentity]);}}finally{await t19Ids.end();}
await writeFile('.local/e2e-mixed.json',JSON.stringify(Object.fromEntries(mixedCases.map(m=>[m.input.method,{storeId:m.store.id,storeName:m.store.name,ownerIdentity:m.ownerIdentity,customerIdentity:m.customerIdentity,order:m.o,member:m.member}]))));
const t20Cases:{kind:'mixed'|'service'|'purchase';s:Awaited<ReturnType<typeof mixedFixture>>|Awaited<ReturnType<typeof purchaseFixture>>;sourceId:string;rootId:string}[]=[];
for(const kind of ['mixed','service','purchase'] as const){
 const s=kind==='purchase'?await purchaseFixture(connection.db,encryptionKey,adminToken,'alipay','stored_value',{storeName:'T20购卡未决协议测试店',identity:'t20-browser-'+kind,reference:'ALI-t20-'+kind,sellerId:'2088000000000023'}):await mixedFixture(connection.db,encryptionKey,adminToken,'alipay',{storeName:kind==='mixed'?'T20混合未决协议测试店':'T20服务未决协议测试店',identity:'t20-browser-'+kind,reference:'ALI-t20-'+kind,sellerId:kind==='mixed'?'2088000000000021':'2088000000000022'});
 s.wxOptions.profiles[0].reference='WX-t20-'+kind;
 s.wxOptions.profiles[0].subMerchantId=kind==='mixed'?'1900000221':kind==='service'?'1900000222':'1900000223';
 await s.payments.configure(adminToken,s.store.id,{...s.config,requestId:randomUUID(),channel:'wechat',status:'wechat',merchantReference:s.wxOptions.profiles[0].reference,purpose:kind==='purchase'?'stored_value':'service',prepayVerified:kind==='purchase'?true:undefined});
 let sourceId:string,rootId:string;
 if(kind==='mixed'&&'mixed' in s){const m=await s.prepare();await s.mixed.confirm(s.customer,s.store.id,m.id,{requestId:randomUUID(),confirmationCode:m.confirmationCode!,snapshotHash:m.snapshotHash,accepted:true});sourceId=(await s.payments.createMixed(s.owner,s.store.id,m.id,{requestId:randomUUID()})).id;rootId=s.o.id;}
 else if(kind==='service'&&'o' in s){sourceId=(await s.payments.create(s.owner,s.store.id,s.o.id,{requestId:randomUUID(),channel:'alipay',purpose:'service',expectedPricingVersion:s.o.pricingVersion,amountFen:s.o.totalFen,serviceOccurredAt:new Date().toISOString()})).id;rootId=s.o.id;}
 else{sourceId=(await s.create()).id;rootId=s.p.id;}
 t20Cases.push({kind,s,sourceId,rootId});
}
const t20Ids=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL!});try{for(const {s} of t20Cases){const actor=await s.onboarding.authenticate(s.customer,'customer');await t20Ids.query("INSERT INTO auth_identities(id,user_id,provider,app_id,subject_id) VALUES($1,$2,'development','development-customer',$3)",[randomUUID(),actor.userId,s.customerIdentity]);}}finally{await t20Ids.end();}
await writeFile('.local/e2e-resolutions.json',JSON.stringify(Object.fromEntries(t20Cases.map(({kind,s,sourceId,rootId})=>[kind,{storeId:s.store.id,storeName:s.store.name,ownerIdentity:s.ownerIdentity,customerIdentity:s.customerIdentity,rootId,sourceId}]))));
const t21Cases:{kind:'mixed'|'card'|'fund'|'cash';s:Omit<Awaited<ReturnType<typeof purchaseFixture>>,'input'>;targetId:string;rootId:string}[]=[];
for(const [index,kind] of (['mixed','card','fund','cash'] as const).entries()){
 const settings={storeName:'T21'+({mixed:'混合原路退款',card:'渠道退卡',fund:'重复款退款',cash:'现金补款退款'}[kind])+'协议测试店',identity:'t21-browser-'+kind,reference:(kind==='card'?'WX':'ALI')+'-t21-'+kind,subMerchantId:'19000003'+String(index+21),sellerId:'20880000000000'+String(index+31)};
 const f=kind==='card'?await purchaseFixture(connection.db,encryptionKey,adminToken,'wechat','stored_value',settings):await mixedFixture(connection.db,encryptionKey,adminToken,kind==='cash'?'cash':'alipay',settings);
 f.wxOptions.profiles[0].reference='WX-t21-'+kind;f.aliOptions.profiles[0].reference='ALI-t21-'+kind;
 let rootId:string,targetId:string;
 if(kind==='card'){const a=await f.create();await f.payments.customerStart(f.customer,{requestId:randomUUID(),paymentCode:a.paymentCode!,accepted:true});f.wx.succeed(a.id.replaceAll('-',''));const n=f.wx.notification(a.id.replaceAll('-',''));await f.payments.wechatCallback(n.raw,n.headers);rootId=f.p.id;targetId=a.id;}
 else if('mixed' in f){rootId=f.o.id;
  if(kind==='fund'){const a=await f.payments.create(f.owner,f.store.id,f.o.id,{requestId:randomUUID(),purpose:'service',channel:'alipay',expectedPricingVersion:f.o.pricingVersion,amountFen:f.o.totalFen,serviceOccurredAt:new Date().toISOString()});await f.payments.command(f.owner,f.store.id,a.id,'close',randomUUID());await new CashSettlement({db:connection.db,onboarding:f.onboarding}).settleCash(f.owner,f.store.id,f.o.id,{requestId:randomUUID(),expectedPricingVersion:f.o.pricingVersion,amountFen:f.o.totalFen,cashReceived:true,serviceOccurredAt:new Date().toISOString()});f.ali.succeed(a.id.replaceAll('-',''));await f.payments.alipayCallback(f.ali.notification(a.id.replaceAll('-','')));targetId=(await new PaymentResolutions({db:connection.db,onboarding:f.onboarding,payments:f.payments,mixed:f.mixed,purchases:f.purchases}).get(f.owner,f.store.id,f.o.id)).funds[0].id;}
  else{const m=await f.prepare();await f.mixed.confirm(f.customer,f.store.id,m.id,{requestId:randomUUID(),confirmationCode:m.confirmationCode!,snapshotHash:m.snapshotHash,accepted:true});if(kind==='cash')await f.mixed.receive(f.owner,f.store.id,m.id,{requestId:randomUUID(),amountFen:'3000',received:true,receivedAt:new Date().toISOString(),evidence:'原混合方案已核对，实际收到三十元现金补款'});else{const a=await f.payments.createMixed(f.owner,f.store.id,m.id,{requestId:randomUUID()});f.ali.succeed(a.id.replaceAll('-',''));await f.payments.alipayCallback(f.ali.notification(a.id.replaceAll('-','')));}targetId=f.o.id;}
 }else throw new Error('missing T21 fixture');
 t21Cases.push({kind,s:f,targetId,rootId});
}
const t21Ids=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL!});try{for(const {s:f} of t21Cases){const actor=await f.onboarding.authenticate(f.customer,'customer');await t21Ids.query("INSERT INTO auth_identities(id,user_id,provider,app_id,subject_id) VALUES($1,$2,'development','development-customer',$3)",[randomUUID(),actor.userId,f.customerIdentity]);}}finally{await t21Ids.end();}
await writeFile('.local/e2e-refunds.json',JSON.stringify(Object.fromEntries(t21Cases.map(({kind,s:f,targetId,rootId})=>[kind,{storeId:f.store.id,storeName:f.store.name,ownerIdentity:f.ownerIdentity,customerIdentity:f.customerIdentity,targetId,rootId}]))));
const channelWechatOptions=wechatFixture.options(wechatStore.id);channelWechatOptions.profiles.push(...channelWx.wxOptions.profiles);
const channelAlipayOptions=alipayFixture.options(alipayStore.id);channelAlipayOptions.profiles.push(...channelAli.aliOptions.profiles);channelAlipayOptions.request=(input,init)=>new URLSearchParams(String(init?.body)).get('app_auth_token')===channelAli.ali.token?channelAli.ali.request(input,init):alipayFixture.request(input,init);
channelWechatOptions.profiles.push(...mixedCases.find(m=>m.input.method==='wechat')!.wxOptions.profiles);
const mixedAli=mixedCases.find(m=>m.input.method==='alipay')!;channelAlipayOptions.profiles.push(...mixedAli.aliOptions.profiles);
const previousAliRequest=channelAlipayOptions.request!;channelAlipayOptions.request=(input,init)=>new URLSearchParams(String(init?.body)).get('app_auth_token')===mixedAli.ali.token?mixedAli.ali.request(input,init):previousAliRequest(input,init);
for(const {s} of t20Cases){channelWechatOptions.profiles.push(...s.wxOptions.profiles);channelAlipayOptions.profiles.push(...s.aliOptions.profiles);}
const previousResolutionRequest=channelAlipayOptions.request!;channelAlipayOptions.request=(input,init)=>{const token=new URLSearchParams(String(init?.body)).get('app_auth_token'),f=t20Cases.find(v=>v.s.ali.token===token);return f?f.s.ali.request(input,init):previousResolutionRequest(input,init);};
for(const {s:f} of t21Cases){channelWechatOptions.profiles.push(...f.wxOptions.profiles);channelAlipayOptions.profiles.push(...f.aliOptions.profiles);}
const priorRefundWechat=channelWechatOptions.request!,priorRefundAlipay=channelAlipayOptions.request!;
channelWechatOptions.request=(input,init)=>{const u=new URL(String(input)),sub=init?.body?JSON.parse(String(init.body)).sub_mchid:u.searchParams.get('sub_mchid'),f=t21Cases.find(v=>v.s.wxOptions.profiles[0].subMerchantId===sub);return f?f.s.wx.request(input,init):priorRefundWechat(input,init);};
channelAlipayOptions.request=(input,init)=>{const token=new URLSearchParams(String(init?.body)).get('app_auth_token'),f=t21Cases.find(v=>v.s.ali.token===token);return f?f.s.ali.request(input,init):priorRefundAlipay(input,init);};
const api = await createApplication({alipay:new AlipayPay(channelAlipayOptions),wechatPay:new WechatPay(channelWechatOptions),simulationEnabled:true, db: connection.db, encryptionKey, mode: 'development', adminOrigin: 'http://127.0.0.1:5183', ownerOrigin: 'http://127.0.0.1:5184', loginRateLimit: 200 });
api.getHttpAdapter().post('/__test_wechat',async(req,res)=>{
 if(req.headers['x-test-shutdown']!==shutdownToken){res.status(404).end();return;}
 const {action,attemptId}=req.body||{};
 if(action==='reset'){wechatFixture.unreachable=false;wechatFixture.badSignature=false;wechatFixture.closeUnknown=false;wechatFixture.loseQueriesAfterCreate=false;wechatFixture.createBehavior='pending';}
 else if(action==='lose-response'){wechatFixture.createBehavior='pending_timeout';wechatFixture.loseQueriesAfterCreate=true;}
 else if((action==='paid'||action==='paid-no-callback')&&typeof attemptId==='string'&&/^[0-9a-f-]{36}$/.test(attemptId)){
  const id=attemptId.replaceAll('-','');wechatFixture.succeed(id);if(action==='paid'){const n=wechatFixture.notification(id),headers=new Headers(n.headers);headers.set('Content-Type','application/json');const result=await fetch('http://127.0.0.1:3110/api/payments/wechat/callback',{method:'POST',headers,body:n.raw.toString()});if(result.status!==204){res.status(500).json({error:'protocol callback rejected'});return;}}
 }else{res.status(400).end();return;}
 res.json({ok:true});
});
api.getHttpAdapter().post('/__test_alipay',async(req,res)=>{
 if(req.headers['x-test-shutdown']!==shutdownToken){res.status(404).end();return;}
 const {action,attemptId}=req.body||{};
 if(action==='reset'){alipayFixture.unreachable=false;alipayFixture.badSignature=false;alipayFixture.closeUnknown=false;alipayFixture.createBehavior='pending';alipayFixture.loseQueriesAfterCreate=false;}
 else if(action==='lose-response'){alipayFixture.createBehavior='pending_timeout';alipayFixture.loseQueriesAfterCreate=true;}
 else if(action==='paid'&&typeof attemptId==='string'&&/^[0-9a-f-]{36}$/.test(attemptId)){
  const id=attemptId.replaceAll('-','');alipayFixture.succeed(id);const r=await fetch('http://127.0.0.1:3110/api/payments/alipay/callback',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:alipayFixture.notification(id).toString()});if(r.status!==200||await r.text()!=='success'){res.status(500).json({error:'protocol callback rejected'});return;}
 }else{res.status(400).end();return;}
 res.json({ok:true});
});
api.getHttpAdapter().post('/__test_channel_purchases',async(req,res)=>{
 if(req.headers['x-test-shutdown']!==shutdownToken){res.status(404).end();return;}
 const {action,channel,attemptId}=req.body||{},fixture=channel==='wechat'?wechatFixture:channelAli.ali;
 if(action==='paid'&&typeof attemptId==='string'&&/^[0-9a-f-]{36}$/.test(attemptId)){const id=attemptId.replaceAll('-','');fixture.succeed(id);let r:Response;if(channel==='wechat'){const n=wechatFixture.notification(id),headers=new Headers(n.headers);headers.set('content-type','application/json');r=await fetch('http://127.0.0.1:3110/api/payments/wechat/callback',{method:'POST',headers,body:n.raw.toString()});}else r=await fetch('http://127.0.0.1:3110/api/payments/alipay/callback',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:channelAli.ali.notification(id).toString()});if(!r.ok){res.status(500).json({error:'protocol notification rejected'});return;}}
 else{res.status(400).end();return;}res.json({ok:true});
});
api.getHttpAdapter().post('/__test_mixed',async(req,res)=>{
 if(req.headers['x-test-shutdown']!==shutdownToken){res.status(404).end();return;}
 const {channel,attemptId,action}=req.body||{};if(!['wechat','alipay'].includes(channel)||typeof attemptId!=='string'||!/^[a-f0-9-]{36}$/.test(attemptId)){res.status(400).end();return;}
 const provider=channel==='wechat'?wechatFixture:mixedAli.ali;
 if(action==='unknown'){provider.unreachable=true;res.json({ok:true});return;}if(action==='reset'){provider.unreachable=false;res.json({ok:true});return;}
 if(action!=='paid'){res.status(400).end();return;}const id=attemptId.replaceAll('-','');provider.succeed(id);let r:Response;
 if(channel==='wechat'){const n=wechatFixture.notification(id),headers=new Headers(n.headers);headers.set('content-type','application/json');r=await fetch('http://127.0.0.1:3110/api/payments/wechat/callback',{method:'POST',headers,body:n.raw.toString()});}
 else r=await fetch('http://127.0.0.1:3110/api/payments/alipay/callback',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:mixedAli.ali.notification(id).toString()});
 res.status(r.ok?200:500).json({ok:r.ok});
});
api.getHttpAdapter().post('/__test_resolutions',async(req,res)=>{
 if(req.headers['x-test-shutdown']!==shutdownToken){res.status(404).end();return;}
 const {kind,channel,attemptId,action}=req.body||{},f=t20Cases.find(v=>v.kind===kind);
 if(!f||!['wechat','alipay'].includes(channel)||typeof attemptId!=='string'||!/^[a-f0-9-]{36}$/.test(attemptId)){res.status(400).end();return;}
 const provider=channel==='wechat'?wechatFixture:f.s.ali;
 if(action==='unknown'){provider.unreachable=true;res.json({ok:true});return;}if(action==='reset'){provider.unreachable=false;res.json({ok:true});return;}
 if(action!=='paid'){res.status(400).end();return;}const id=attemptId.replaceAll('-','');provider.succeed(id);let r:Response;
 if(channel==='wechat'){const n=wechatFixture.notification(id),headers=new Headers(n.headers);headers.set('content-type','application/json');r=await fetch('http://127.0.0.1:3110/api/payments/wechat/callback',{method:'POST',headers,body:n.raw.toString()});}
 else r=await fetch('http://127.0.0.1:3110/api/payments/alipay/callback',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:f.s.ali.notification(id).toString()});
 res.status(r.ok?200:500).json({ok:r.ok});
});
api.getHttpAdapter().post('/__test_refunds',async(req,res)=>{
 if(req.headers['x-test-shutdown']!==shutdownToken){res.status(404).end();return;}
 const {kind,action,itemId}=req.body||{},f=t21Cases.find(v=>v.kind===kind);if(!f){res.status(400).end();return;}
 if(action==='processing'){f.s.wx.refundBehavior='processing';f.s.ali.refundBehavior='processing';}
 else if(action==='failure'){f.s.ali.refundBehavior='failure';}
 else if(action==='success'){f.s.wx.refundBehavior='success';f.s.ali.refundBehavior='success';if(typeof itemId==='string'){const id=itemId.replaceAll('-',''),wx=f.s.wx.refunds.get(id),ali=f.s.ali.refunds.get(id);if(wx)wx.status='SUCCESS';if(ali)ali.refund_status='REFUND_SUCCESS';}}
 else{res.status(400).end();return;}res.json({ok:true});
});
api.getHttpAdapter().post('/__test_shutdown', async (req, res) => {
  if (req.headers['x-test-shutdown'] !== shutdownToken) { res.status(404).end(); return; }
  await ownerWeb.close(); await web.close(); await connection.pool.end(); await stopDatabase();
  res.json({ ok: true });
});
const t25Cases=[];
for(const kind of ['fulfillment','closure'] as const){const f=await mixedFixture(connection.db,encryptionKey,adminToken,'cash',{storeName:kind==='fulfillment'?'到期旧权益履约验收店':'停业履约通知验收店',identity:'t25-browser-'+kind,principal:'5000'});const pool=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});try{if(kind==='fulfillment')await pool.query("UPDATE subscription_periods SET start_day=(clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date-30,end_day=(clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date WHERE store_id=$1 AND kind='trial'",[f.store.id]);const actor=await f.onboarding.authenticate(f.customer,'customer');await pool.query("INSERT INTO auth_identities(id,user_id,provider,app_id,subject_id) VALUES($1,$2,'development','development-customer',$3)",[randomUUID(),actor.userId,f.customerIdentity]);}finally{await pool.end();}t25Cases.push([kind,{storeId:f.store.id,storeName:f.store.name,ownerIdentity:f.ownerIdentity,customerIdentity:f.customerIdentity,member:f.member,service:f.service,staff:f.o.serviceStaff}]);}
await writeFile('.local/e2e-operations.json',JSON.stringify(Object.fromEntries(t25Cases)));
const t26Cases=[];
for(const kind of ['request','payment','zero'] as const){const f=await softwareRefundFixture(connection.db,encryptionKey,adminToken,{name:'T26'+({request:'店主退款申请验收店',payment:'平台实际退费验收店',zero:'零元赠期终止验收店'}[kind]),identity:'t26-browser-'+kind,years:kind==='request'?2:1,trial:kind==='request',paidDay:kind==='zero'?addDays(chinaDay(new Date()),-400):kind==='request'?chinaDay(new Date()):undefined});if(kind==='zero')await f.sub.grantFree(adminToken,f.store.id,{requestId:randomUUID(),expectedVersion:f.paid.version,kind:'gift',orderId:f.paid.orders[0].id,days:7,approvalReference:'T26浏览器零元赠期来源0001',evidence:'仅本地隔离数据库测试，原付费已用尽后独立赠期'});const refund=kind==='payment'?await f.request():undefined;t26Cases.push([kind,{storeId:f.store.id,storeName:f.store.name,ownerIdentity:f.identity,account:f.account,refundId:refund?.id,amountFen:refund?.amountFen}]);}
await writeFile('.local/e2e-software-refunds.json',JSON.stringify(Object.fromEntries(t26Cases)));
const t27Entry=await operationCaseFixture(connection.db,encryptionKey,adminToken,{identity:'t27-browser-entry',name:'T27顾客投诉浏览器验收店'});
const t27Comp=await operationCaseFixture(connection.db,encryptionKey,adminToken,{identity:'t27-browser-compensation',name:'T27独立补偿浏览器验收店'});let t27CompCase=await t27Comp.create('owner');t27CompCase=await t27Comp.cases.event(t27Comp.owner,t27Comp.store.id,t27CompCase.id,{requestId:randomUUID(),expectedVersion:1,action:'reply',message:'店主已经回应质量问题，补偿单独留证不代替原退款',evidence:'原顾客说明与补偿依据已核对，仍保留原交易查询'},'owner');
const t27Abnormal=await mixedFixture(connection.db,encryptionKey,adminToken,'cash',{storeName:'T27退款异常浏览器验收店',identity:'t27-browser-abnormal'});await new CashSettlement({db:connection.db,onboarding:t27Abnormal.onboarding}).settleCash(t27Abnormal.owner,t27Abnormal.store.id,t27Abnormal.o.id,{requestId:randomUUID(),expectedPricingVersion:t27Abnormal.o.pricingVersion,amountFen:t27Abnormal.o.totalFen,cashReceived:true,serviceOccurredAt:new Date().toISOString()});
const t27Refund=await new CashRefunds({db:connection.db,onboarding:t27Abnormal.onboarding}).request(t27Abnormal.owner,t27Abnormal.store.id,t27Abnormal.o.id,{requestId:randomUUID(),kind:'refund',reason:'原现金退款待核验，保留原款与处理进展'},true),t27Case=await new OperationCases({db:connection.db,onboarding:t27Abnormal.onboarding,encryptionKey}).create(t27Abnormal.owner,t27Abnormal.store.id,{requestId:randomUUID(),kind:'refund_exception',title:'原现金退款未知待跟进',description:'原现金退款尚未退妥，门店须核验原权利人与实际退款凭据',sourceKind:'cash_refund',sourceId:t27Refund.id},'owner');
const t27Pool=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});try{await t27Pool.query("UPDATE operation_cases SET first_response_due_at=clock_timestamp()-interval '1 second' WHERE id=$1",[t27Case.id]);}finally{await t27Pool.end();}
await writeFile('.local/e2e-operation-cases.json',JSON.stringify({entry:{storeId:t27Entry.store.id,storeName:t27Entry.store.name,ownerIdentity:t27Entry.identity,customerIdentity:t27Entry.customerIdentity},abnormal:{storeId:t27Abnormal.store.id,storeName:t27Abnormal.store.name,ownerIdentity:t27Abnormal.ownerIdentity,caseId:t27Case.id},compensation:{storeId:t27Comp.store.id,storeName:t27Comp.store.name,ownerIdentity:t27Comp.identity,caseId:t27CompCase.id},correction:await operationCorrectionFixture(connection.db,encryptionKey,adminToken)}));
const t28Transfer=await transferFixture(connection.db,encryptionKey,adminToken,'stored_value','t28-browser-transfer');
const t28Handover=await transferFixture(connection.db,encryptionKey,adminToken,'stored_value','t28-browser-handover');
const t28Info=(s:typeof t28Transfer)=>({storeId:s.store.id,storeName:s.store.name,ownerIdentity:s.ownerIdentity,lotId:s.lotId,toMemberId:s.toMember.id,toCustomer:s.toCustomer});
await writeFile('.local/e2e-transfers.json',JSON.stringify({transfer:t28Info(t28Transfer),handover:t28Info(t28Handover)}));
const t29Entry=await exitFixture(connection.db,encryptionKey,adminToken,'t29-browser-entry');
const t29Grant=await exitFixture(connection.db,encryptionKey,adminToken,'t29-browser-grant');
const t29Overdue=await exitFixture(connection.db,encryptionKey,adminToken,'t29-browser-overdue');
const t29GrantCase=await t29Grant.exits.start(t29Grant.owner,t29Grant.store.id,{requestId:randomUUID(),...exitStart},'owner');
const t29OverdueCase=await t29Overdue.exits.start(t29Overdue.owner,t29Overdue.store.id,{requestId:randomUUID(),...exitStart},'owner');
const t29Pool=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});try{await t29Pool.query("UPDATE exit_cases SET start_day=(clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date-90,deadline_day=(clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date,started_at=clock_timestamp()-interval '90 days' WHERE id=$1",[t29OverdueCase.case.id]);}finally{await t29Pool.end();}
const t29Info=(s:typeof t29Entry)=>({storeId:s.store.id,storeName:s.store.name,ownerIdentity:s.ownerIdentity,lotId:s.lotId,memberId:s.member.id,memberNo:s.member.memberNo,toMemberId:s.toMember.id,toMemberNo:s.toMember.memberNo,customer:s.customer});
await writeFile('.local/e2e-exits.json',JSON.stringify({entry:t29Info(t29Entry),grant:{...t29Info(t29Grant),caseId:t29GrantCase.case.id},overdue:{...t29Info(t29Overdue),caseId:t29OverdueCase.case.id},adminId:(await onboarding.authenticate(adminToken,'platform')).userId}));
const t31Entry=await pilotFixture(connection.db,encryptionKey,adminToken,'t31-browser-entry');
const t31Daily=await pilotFixture(connection.db,encryptionKey,adminToken,'t31-browser-daily');
await t31Daily.ready(addDays(chinaDay(new Date()),-14));
const t31Day=addDays(chinaDay(new Date()),-1),t31Order=await t31Daily.consumption(t31Daily.member.id,t31Daily.customer,t31Day);
const t31Info=(s:typeof t31Entry)=>({storeId:s.store.id,storeName:s.store.name,ownerIdentity:s.ownerIdentity});
await writeFile('.local/e2e-pilots.json',JSON.stringify({entry:t31Info(t31Entry),daily:{...t31Info(t31Daily),day:t31Day,orderId:t31Order}}));
await api.listen(3110, '127.0.0.1');
const web = await createServer({ configFile: 'apps/admin-web/vite.config.ts', server: { port: 5183, proxy: { '/api': 'http://127.0.0.1:3110' } },
  define: { API_BASE_URL: JSON.stringify('/api'), DEV_LOGIN: 'true' },
  resolve: { alias: { '@tarojs/components': resolve('tests/e2e/preview/taro-components.tsx'), '@tarojs/taro': resolve('tests/e2e/preview/taro.ts') } },
  plugins: [{ name: 'test-only-merchant-preview', configureServer(server) {
    for (const kind of ['merchant', 'customer']) server.middlewares.use('/'+kind+'-preview', async (_req,res) => {
      const source = '/@fs/' + resolve('tests/e2e/preview/'+kind+'.tsx').replaceAll('\\','/');
      const html = await server.transformIndexHtml('/merchant-preview', `<html><head><title>商家交互验收</title><style>body{margin:0;background:#f3f5ee;font-family:sans-serif}#root{width:750px;zoom:.52}button{cursor:pointer}input{box-sizing:border-box;width:100%}.page{box-sizing:border-box}.brand-name,.brand-caption,.title,.subtitle,.body-text,.note,.card-title,.eyebrow{display:block}</style></head><body><div id="root"></div><script type="module" src="${source}"></script></body></html>`);
      res.setHeader('Content-Type','text/html; charset=utf-8'); res.end(html);
    });
  } }],
});
await web.listen();
const ownerWeb = await createServer({ configFile: 'apps/owner-web/vite.config.ts', server: { port: 5184, proxy: { [ownerProxyPath]: 'http://127.0.0.1:3110' } } });
await ownerWeb.listen();
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await ownerWeb.close(); await web.close(); await api.close(); await connection.pool.end(); await stopDatabase();
  process.exit(0);
}
process.once('SIGINT', () => void stop()); process.once('SIGTERM', () => void stop());
