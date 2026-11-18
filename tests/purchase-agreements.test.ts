import {verifiedSubjectChangeFixture} from './transfer-fixture';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { MemberIdentity, MemberRecovery, Onboarding, PurchaseAgreements, ServiceOrders, StoreAccess } from '@salon/business';
import { connectDatabase, withPrincipal } from '@salon/db';
import { formatPurchaseVoucher, type PublishOfferInput } from '@salon/contracts';
import { DevelopmentWechatLogin } from '../apps/api/src/wechat';
import { provisionAdmin } from '../packages/business/src/provision-admin';
import { migrate } from '../packages/db/src/migrate';
import { sql } from 'drizzle-orm';

let handoverKey:string;
let connection: ReturnType<typeof connectDatabase>, onboarding: Onboarding, access: StoreAccess, members: MemberIdentity, recoveries: MemberRecovery, orders: ServiceOrders, purchases: PurchaseAgreements, admin: string;
beforeAll(async()=>{
  connection=connectDatabase(process.env.TEST_DATABASE_URL!);const encryptionKey=randomBytes(32).toString('hex');handoverKey=encryptionKey;
  onboarding=new Onboarding({db:connection.db,encryptionKey,wechat:new DevelopmentWechatLogin(),customerWechat:new DevelopmentWechatLogin('customer')});
  access=new StoreAccess({db:connection.db,onboarding});members=new MemberIdentity({db:connection.db,onboarding,encryptionKey});recoveries=new MemberRecovery({db:connection.db,onboarding,encryptionKey});orders=new ServiceOrders({db:connection.db,onboarding});purchases=new PurchaseAgreements({db:connection.db,onboarding});
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!,'t09@test.local','t09-test-password');admin=(await onboarding.loginAdmin('t09@test.local','t09-test-password')).token;
});
afterAll(async()=>{await connection?.pool.end();});
async function setup(bound=true){
  const store=await onboarding.createStore(admin,{requestId:randomUUID(),name:'套餐测试店',address:'西安市套餐路18号',contactName:'店主',contactPhone:'13800000001'});
  const owner=(await onboarding.loginMerchant(randomUUID())).token;await onboarding.acceptOwnerInvitation(owner,(await onboarding.createOwnerInvitation(admin,store.id)).code);
  const cashier=(await onboarding.loginMerchant(randomUUID())).token;await access.acceptCashier(cashier,(await access.inviteCashier(owner,store.id)).code);
  const member=await members.create(owner,store.id,{requestId:randomUUID(),displayName:'套餐会员',phone:'13800000007'},true);
  const customer=(await onboarding.loginCustomer(randomUUID())).token;await members.enterStore(customer,{requestId:randomUUID(),storeId:store.id});
  if(bound){const claim=await members.requestClaim(customer,store.id,{requestId:randomUUID(),memberNo:member.memberNo});await members.decideClaim(owner,store.id,claim.id,{requestId:randomUUID(),outcome:'approved',memberId:member.id,verificationCode:claim.verificationCode!,identityVerified:true,reason:'核对本人本次申请与原会员卡'});}
  const service=await orders.publishService(owner,store.id,{requestId:randomUUID(),serviceId:randomUUID(),expectedVersion:0,name:'洗剪吹',priceFen:'5800',active:true});
  const subject=await purchases.publishSubject(owner,store.id,{requestId:randomUUID(),expectedVersion:0,legalName:'青禾测试经营主体',registrationNo:'TEST-ONLY-001',businessAddress:'西安市套餐路18号'});
  const input: PublishOfferInput={requestId:randomUUID(),offerId:randomUUID(),expectedVersion:0,subjectVersion:subject.version,name:'充500送100',kind:'stored_value',priceFen:'50000',bonusFen:'10000',totalUses:null,services:[{serviceId:service.id,serviceVersion:service.version}],refundRule:'退还未消费本金并取消剩余赠额，按原批次记录核算',agreementText:'仅本店服务可用，无自动失效日期',active:true};
  const offer=await purchases.publishOffer(owner,store.id,input);
  const create=()=>purchases.createPurchase(cashier,store.id,{requestId:randomUUID(),memberId:member.id,offerId:offer.id,offerVersion:offer.version});
  return {store,owner,cashier,member,customer,service,subject,offer,input,create};
}
it('店主发布主体与两类套餐版本，收银不可改配置，版本冲突与不同载荷重试拒绝',async()=>{
  const s=await setup();expect(s.offer).toMatchObject({version:1,priceFen:'50000',bonusFen:'10000',services:[{name:'洗剪吹',priceFen:'5800',serviceVersion:1}]});
  await expect(purchases.publishOffer(s.cashier,s.store.id,{...s.input,requestId:randomUUID()})).rejects.toMatchObject({code:'STORE_NOT_FOUND'});
  expect(await purchases.publishOffer(s.owner,s.store.id,s.input)).toEqual(s.offer);
  await expect(purchases.publishOffer(s.owner,s.store.id,{...s.input,name:'篡改套餐'})).rejects.toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
  const edit={...s.input,requestId:randomUUID(),expectedVersion:1,name:'新版套餐'};const results=await Promise.allSettled([purchases.publishOffer(s.owner,s.store.id,edit),purchases.publishOffer(s.owner,s.store.id,{...edit,requestId:randomUUID()})]);
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(results.find(r=>r.status==='rejected')).toMatchObject({reason:{code:'OFFER_VERSION_CONFLICT'}});
  const punch=await purchases.publishOffer(s.owner,s.store.id,{...s.input,requestId:randomUUID(),offerId:randomUUID(),kind:'punch_card',name:'洗剪吹十次',priceFen:'30000',bonusFen:'0',totalUses:10});expect(punch.totalUses).toBe(10);
  await expect(purchases.publishOffer(s.owner,s.store.id,{...s.input,requestId:randomUUID(),offerId:randomUUID(),priceFen:'100001'})).rejects.toBeDefined();
  await expect(purchases.publishOffer(s.owner,s.store.id,{...s.input,requestId:randomUUID(),offerId:randomUUID(),kind:'punch_card',totalUses:10,bonusFen:'100'})).rejects.toBeDefined();
});
it('购买锁定主体、套餐、适用服务与退款约定；新版配置不改旧单，旧服务变化要求重发套餐',async()=>{
  const s=await setup();const purchase=await s.create();expect(purchase.status).toBe('awaiting_confirmation');expect(purchase.snapshot.subject.legalName).toBe('青禾测试经营主体');
  await verifiedSubjectChangeFixture(connection.db,onboarding,handoverKey,admin,s.store.id,{requestId:randomUUID(),expectedVersion:1,legalName:'新版经营主体',registrationNo:'TEST-ONLY-002',businessAddress:'西安市新址18号'});
  await expect(s.create()).rejects.toMatchObject({code:'OFFER_SUBJECT_CHANGED'});
  await orders.publishService(s.owner,s.store.id,{requestId:randomUUID(),serviceId:s.service.id,expectedVersion:1,name:'新版洗剪吹',priceFen:'6800',active:true});
  await expect(purchases.publishOffer(s.owner,s.store.id,{...s.input,requestId:randomUUID(),expectedVersion:1,subjectVersion:2})).rejects.toMatchObject({code:'SERVICE_CHANGED'});
  await purchases.publishOffer(s.owner,s.store.id,{...s.input,requestId:randomUUID(),expectedVersion:1,subjectVersion:2,priceFen:'60000',services:[{serviceId:s.service.id,serviceVersion:2}]});
  expect(await purchases.getPurchase(s.owner,s.store.id,purchase.id)).toEqual(purchase);expect(purchase.snapshot.offer.priceFen).toBe('50000');expect(purchase.snapshot.offer.services[0].priceFen).toBe('5800');
  expect(formatPurchaseVoucher(purchase)).toContain('500.00');expect(formatPurchaseVoucher(purchase)).toContain(s.input.refundRule);
});
it('线上只由当前核验会员确认，不开放顾客创建购买；其他顾客与跨店记录不可见',async()=>{
  const s=await setup();const p=await s.create();const stranger=(await onboarding.loginCustomer(randomUUID())).token;
  await expect(purchases.createPurchase(s.customer,s.store.id,{requestId:randomUUID(),memberId:s.member.id,offerId:s.offer.id,offerVersion:1})).rejects.toMatchObject({code:'UNAUTHENTICATED'});
  expect((await purchases.listCustomer(stranger,s.store.id)).items).toEqual([]);
  await expect(purchases.confirmCustomer(stranger,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash,accepted:true})).rejects.toMatchObject({code:'PURCHASE_NOT_FOUND'});
  await expect(purchases.confirmCustomer(s.customer,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:'0'.repeat(64),accepted:true})).rejects.toMatchObject({code:'AGREEMENT_CHANGED'});
  const result=await purchases.confirmCustomer(s.customer,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash,accepted:true});expect(result.status).toBe('agreement_confirmed');expect(result.confirmation?.mode).toBe('online');
  const foreign=await setup();await expect(purchases.getPurchase(foreign.owner,s.store.id,p.id,true)).rejects.toMatchObject({code:'STORE_NOT_FOUND'});await expect(purchases.getPurchase(foreign.owner,foreign.store.id,p.id)).rejects.toMatchObject({code:'PURCHASE_NOT_FOUND'});
});
it('无微信绑定的会员可线下核验并留顾客确认依据；不得以点击代替凭据',async()=>{
  const s=await setup(false);const p=await s.create();const command={requestId:randomUUID(),snapshotHash:p.snapshotHash,identityVerified:true as const,customerAccepted:true as const,evidence:'顾客已阅并签字的纸面约定 XY-001，凭据保存在本店'};
  await expect(purchases.confirmOffline(s.cashier,s.store.id,p.id,{...command,evidence:'无'})).rejects.toBeDefined();
  const result=await purchases.confirmOffline(s.cashier,s.store.id,p.id,command);expect(result.confirmation).toMatchObject({mode:'offline',evidence:command.evidence});expect(await purchases.confirmOffline(s.cashier,s.store.id,p.id,command)).toEqual(result);
  await expect(purchases.confirmOffline(s.cashier,s.store.id,p.id,{...command,evidence:'不同凭据不能重复使用同一请求编号'})).rejects.toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
  expect((await purchases.listCustomer(s.customer,s.store.id)).items).toEqual([]);
});
it('开单及确认并发重试仅产生一条事实，过时或下架套餐不能新开单，撤权立即拒绝',async()=>{
  const s=await setup();const input={requestId:randomUUID(),memberId:s.member.id,offerId:s.offer.id,offerVersion:1};const [a,b]=await Promise.all([purchases.createPurchase(s.cashier,s.store.id,input),purchases.createPurchase(s.cashier,s.store.id,input)]);expect(a).toEqual(b);
  const command={requestId:randomUUID(),snapshotHash:a.snapshotHash,accepted:true as const};const confirmations=await Promise.all([purchases.confirmCustomer(s.customer,s.store.id,a.id,command),purchases.confirmCustomer(s.customer,s.store.id,a.id,command)]);expect(confirmations[0]).toEqual(confirmations[1]);
  await expect(purchases.confirmCustomer(s.customer,s.store.id,a.id,{...command,requestId:randomUUID()})).rejects.toMatchObject({code:'PURCHASE_ALREADY_CONFIRMED'});
  await purchases.publishOffer(s.owner,s.store.id,{...s.input,requestId:randomUUID(),expectedVersion:1,active:false});await expect(s.create()).rejects.toMatchObject({code:'OFFER_UNAVAILABLE'});
  const staff=(await access.listStaff(s.owner,s.store.id)).find(x=>x.role==='cashier')!;await access.disableStaff(s.owner,s.store.id,staff.id);await expect(purchases.listPurchases(s.cashier,s.store.id)).rejects.toMatchObject({code:'STORE_FORBIDDEN'});
});
it('争议保护阻断新购与确认，创建后换绑不能套用原约定确认，旧账号不再读移交记录',async()=>{
  const s=await setup();const p=await s.create();const target=(await onboarding.loginCustomer(randomUUID())).token;await members.enterStore(target,{requestId:randomUUID(),storeId:s.store.id});
  const recovery=await recoveries.request(target,s.store.id,{requestId:randomUUID(),memberNo:s.member.memberNo,reason:'原账号不可用，申请恢复'});const detail=await recoveries.getCase(s.owner,s.store.id,recovery.id);
  await recoveries.decide(s.owner,s.store.id,recovery.id,{requestId:randomUUID(),outcome:'protected',expectedBindingId:detail.activeBinding!.id,reason:'证据不足先保护原会员归属'});
  await expect(s.create()).rejects.toMatchObject({code:'MEMBER_IDENTITY_PROTECTED'});expect((await purchases.listCustomer(s.customer,s.store.id)).items).toEqual([]);
  await expect(purchases.confirmOffline(s.owner,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash,identityVerified:true,customerAccepted:true,evidence:'即使填写现场依据也不能绕过争议保护'})).rejects.toMatchObject({code:'MEMBER_IDENTITY_PROTECTED'});
  await recoveries.decide(s.owner,s.store.id,recovery.id,{requestId:randomUUID(),outcome:'restored',expectedBindingId:detail.activeBinding!.id,verificationCode:recovery.verificationCode!,identityVerified:true,originalOwnershipVerified:true,verificationMethod:'in_person_documents',evidence:'当面核对原纸质会员卡及历次消费凭据和目标本次申请',reason:'补齐证据后恢复原会员'});
  expect((await purchases.listCustomer(s.customer,s.store.id)).items).toEqual([]);expect((await purchases.listCustomer(target,s.store.id)).items[0].id).toBe(p.id);
  await expect(purchases.confirmCustomer(target,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash,accepted:true})).rejects.toMatchObject({code:'PURCHASE_BINDING_CHANGED'});
});
it('审计中途失败整体回滚，迁移重放和RLS保证历史不可修改且无跨店挂接',async()=>{
  const s=await setup();const p=await s.create();const fixture=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL!});const command={requestId:randomUUID(),snapshotHash:p.snapshotHash,accepted:true as const};
  try{await fixture.query("CREATE FUNCTION t09_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='purchase.confirmed' THEN RAISE EXCEPTION 'test failure'; END IF; RETURN NEW; END $$");await fixture.query('CREATE TRIGGER t09_fail_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION t09_fail_audit()');await expect(purchases.confirmCustomer(s.customer,s.store.id,p.id,command)).rejects.toBeDefined();expect((await purchases.getPurchase(s.owner,s.store.id,p.id)).confirmation).toBeNull();}
  finally{await fixture.query('DROP TRIGGER IF EXISTS t09_fail_audit ON audit_logs');await fixture.query('DROP FUNCTION IF EXISTS t09_fail_audit()');await fixture.end();}
  await purchases.confirmCustomer(s.customer,s.store.id,p.id,command);await migrate(process.env.TEST_ADMIN_DATABASE_URL!);
  const actor=await onboarding.authenticate(s.owner,'merchant');await expect(withPrincipal(connection.db,actor,tx=>tx.execute(sql`UPDATE purchase_orders SET snapshot='{}'::jsonb WHERE id=${p.id}`))).rejects.toBeDefined();
  expect((await purchases.getPurchase(s.owner,s.store.id,p.id)).status).toBe('agreement_confirmed');
});

it('最小绑定版本查询不泄露目标账号，伪造临时人员表也不能取得其他门店绑定',async()=>{
 const s=await setup();const foreign=await setup();const actor=await onboarding.authenticate(s.cashier,'merchant');
 await withPrincipal(connection.db,actor,async tx=>{
   await tx.execute(sql`SELECT set_config('app.store_id',${s.store.id},true),set_config('app.store_role','cashier',true)`);
   expect((await tx.execute(sql`SELECT * FROM member_bindings WHERE store_id=${s.store.id}`)).rows).toEqual([]);
   expect((await tx.execute<{id:string|null}>(sql`SELECT salon_purchase_binding_id(${s.store.id},${s.member.id}) AS id`)).rows[0].id).toBeTruthy();
   await tx.execute(sql`CREATE TEMP TABLE store_staff(store_id uuid,user_id uuid,status text,role text) ON COMMIT DROP`);
   await tx.execute(sql`INSERT INTO pg_temp.store_staff VALUES(${foreign.store.id},${actor.userId},'active','owner')`);
   await tx.execute(sql`SELECT set_config('app.store_id',${foreign.store.id},true),set_config('app.store_role','owner',true)`);
   expect((await tx.execute<{id:string|null}>(sql`SELECT salon_purchase_binding_id(${foreign.store.id},${foreign.member.id}) AS id`)).rows[0].id).toBeNull();
 });
});
