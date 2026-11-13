import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { CashTopups, CashSettlement, MemberIdentity, MemberRecovery, Onboarding, PurchaseAgreements, ServiceOrders, StoreAccess } from '@salon/business';
import { connectDatabase, withPrincipal } from '@salon/db';
import { type PublishOfferInput } from '@salon/contracts';
import {formatTopupReceipt} from '@salon/contracts/voucher';
import { DevelopmentWechatLogin } from '../apps/api/src/wechat';
import { provisionAdmin } from '../packages/business/src/provision-admin';
import { migrate } from '../packages/db/src/migrate';
import { sql } from 'drizzle-orm';

let connection: ReturnType<typeof connectDatabase>, onboarding: Onboarding, access: StoreAccess, members: MemberIdentity, recoveries: MemberRecovery, orders: ServiceOrders, purchases: PurchaseAgreements, topups: CashTopups, cash: CashSettlement, admin: string;
beforeAll(async()=>{
  connection=connectDatabase(process.env.TEST_DATABASE_URL!);const encryptionKey=randomBytes(32).toString('hex');
  onboarding=new Onboarding({db:connection.db,encryptionKey,wechat:new DevelopmentWechatLogin(),customerWechat:new DevelopmentWechatLogin('customer')});
  access=new StoreAccess({db:connection.db,onboarding});members=new MemberIdentity({db:connection.db,onboarding,encryptionKey});recoveries=new MemberRecovery({db:connection.db,onboarding,encryptionKey});orders=new ServiceOrders({db:connection.db,onboarding});purchases=new PurchaseAgreements({db:connection.db,onboarding});topups=new CashTopups({db:connection.db,onboarding});cash=new CashSettlement({db:connection.db,onboarding});
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!,'t10@test.local','t10-test-password');admin=(await onboarding.loginAdmin('t10@test.local','t10-test-password')).token;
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
async function confirmed(s:Awaited<ReturnType<typeof setup>>){const p=await s.create();await purchases.confirmOffline(s.cashier,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash,identityVerified:true,customerAccepted:true,evidence:'核验原会员卡，顾客已阅并签字留存纸面约定T10'});return p;}
it('500+100现金收妥才同事务发放独立本金赠额批次及流水，原命令重试不重复',async()=>{
 const s=await setup();const p=await confirmed(s);const r=await topups.reserve(s.cashier,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash});
 expect(r.status).toBe('awaiting_cash');expect(await topups.memberBenefits(s.owner,s.store.id,s.member.id)).toMatchObject({principalFen:'0',bonusFen:'0',reservedPrincipalFen:'50000',lots:[]});
 const input={requestId:randomUUID(),amountFen:'50000',cashReceived:true as const,receivedAt:new Date().toISOString()};const [paid,retried]=await Promise.all([topups.receive(s.cashier,s.store.id,r.id,input),topups.receive(s.cashier,s.store.id,r.id,input)]);expect(paid).toEqual(retried);expect(paid).toMatchObject({status:'issued',result:{principalFen:'50000',bonusFen:'10000'}});expect(await topups.receive(s.cashier,s.store.id,r.id,input)).toEqual(paid);
 expect(await topups.customerBenefits(s.customer,s.store.id)).toMatchObject({principalFen:'50000',bonusFen:'10000',reservedPrincipalFen:'0',version:1,lots:[{principalFen:'50000',bonusFen:'10000',remainingPrincipalFen:'50000',remainingBonusFen:'10000',purchaseId:p.id}]});
});
it('未确认约定、非本人角色、金额不符或未明确收妥不能充值，未来及预占前时间拒绝',async()=>{
 const s=await setup();const p=await s.create();const cmd={requestId:randomUUID(),snapshotHash:p.snapshotHash};
 await expect(topups.reserve(s.owner,s.store.id,p.id,cmd)).rejects.toMatchObject({code:'AGREEMENT_REQUIRED'});
 await expect(topups.reserve(s.customer,s.store.id,p.id,cmd)).rejects.toMatchObject({code:'UNAUTHENTICATED'});
 const q=await confirmed(s);const r=await topups.reserve(s.owner,s.store.id,q.id,{...cmd,requestId:randomUUID(),snapshotHash:q.snapshotHash});const input={requestId:randomUUID(),amountFen:'50000',cashReceived:true as const,receivedAt:new Date().toISOString()};
 await expect(topups.receive(s.cashier,s.store.id,r.id,{...input,cashReceived:false} as never)).rejects.toBeDefined();
 await expect(topups.receive(s.cashier,s.store.id,r.id,{...input,amountFen:'49999'})).rejects.toMatchObject({code:'TOPUP_AMOUNT_MISMATCH'});
 await expect(topups.receive(s.cashier,s.store.id,r.id,{...input,receivedAt:'2099-01-01T00:00:00Z'})).rejects.toMatchObject({code:'INVALID_TOPUP_TIME'});
 await expect(topups.receive(s.cashier,s.store.id,r.id,{...input,receivedAt:'2000-01-01T00:00:00Z'})).rejects.toMatchObject({code:'INVALID_TOPUP_TIME'});
 expect(await topups.memberBenefits(s.owner,s.store.id,s.member.id)).toMatchObject({principalFen:'0',bonusFen:'0',version:0,lots:[]});
});
it('3000元包括在途储值和次卡本金，并发两单只允许一单通过，发放转换预占不重复占额',async()=>{
 const s=await setup();const records=[];
 for(let i=0;i<5;i++){const p=await confirmed(s);records.push(await topups.reserve(s.owner,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash}));}
 const punch=await purchases.publishOffer(s.owner,s.store.id,{...s.input,offerId:randomUUID(),requestId:randomUUID(),name:'次卡限额样本',kind:'punch_card',priceFen:'50000',bonusFen:'0',totalUses:10});
 const p=await purchases.createPurchase(s.owner,s.store.id,{requestId:randomUUID(),memberId:s.member.id,offerId:punch.id,offerVersion:1});await purchases.confirmOffline(s.owner,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash,identityVerified:true,customerAccepted:true,evidence:'本人核验纸面次卡约定，签字凭证已留存'});
 const q=await confirmed(s);const attempts=await Promise.allSettled([topups.reserve(s.owner,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash}),topups.reserve(s.cashier,s.store.id,q.id,{requestId:randomUUID(),snapshotHash:q.snapshotHash})]);
 expect(attempts.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(attempts.find(r=>r.status==='rejected')).toMatchObject({reason:{code:'PREPAY_LIMIT_EXCEEDED'}});
 await topups.receive(s.cashier,s.store.id,records[0].id,{requestId:randomUUID(),amountFen:'50000',cashReceived:true,receivedAt:new Date().toISOString()});
 expect(await topups.memberBenefits(s.owner,s.store.id,s.member.id)).toMatchObject({principalFen:'50000',bonusFen:'10000',reservedPrincipalFen:'250000'});
 const next=await confirmed(s);await expect(topups.reserve(s.owner,s.store.id,next.id,{requestId:randomUUID(),snapshotHash:next.snapshotHash})).rejects.toMatchObject({code:'PREPAY_LIMIT_EXCEEDED'});
});
it('未收现金取消只释放本单预占，重复/竞争收款与取消不能双结，已发放不得取消',async()=>{
 const s=await setup();const p=await confirmed(s);const input={requestId:randomUUID(),snapshotHash:p.snapshotHash};const [a,b]=await Promise.all([topups.reserve(s.owner,s.store.id,p.id,input),topups.reserve(s.owner,s.store.id,p.id,input)]);expect(a).toEqual(b);
 await expect(topups.reserve(s.owner,s.store.id,p.id,{...input,snapshotHash:'0'.repeat(64)})).rejects.toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
 const cancel={requestId:randomUUID(),cashNotReceived:true as const,reason:'顾客尚未交现金，现场核对后取消本次充值'};const c=await topups.cancel(s.cashier,s.store.id,a.id,cancel);expect(await topups.cancel(s.cashier,s.store.id,a.id,cancel)).toEqual(c);expect(formatTopupReceipt(c)).toContain('约定本金：500.00元');expect(formatTopupReceipt(c)).not.toContain('实付本金');expect(formatTopupReceipt(c)).toContain('未发放本金与赠额');
 expect(await topups.memberBenefits(s.owner,s.store.id,s.member.id)).toMatchObject({reservedPrincipalFen:'0',principalFen:'0'});
 await expect(topups.receive(s.owner,s.store.id,a.id,{requestId:randomUUID(),amountFen:'50000',cashReceived:true,receivedAt:new Date().toISOString()})).rejects.toMatchObject({code:'PREPAY_CLOSED'});
 await expect(topups.reserve(s.owner,s.store.id,p.id,{...input,requestId:randomUUID()})).rejects.toMatchObject({code:'PREPAY_ALREADY_EXISTS'});
 const q=await confirmed(s);const r=await topups.reserve(s.owner,s.store.id,q.id,{requestId:randomUUID(),snapshotHash:q.snapshotHash});const outcomes=await Promise.allSettled([topups.receive(s.owner,s.store.id,r.id,{requestId:randomUUID(),amountFen:'50000',cashReceived:true,receivedAt:new Date().toISOString()}),topups.cancel(s.cashier,s.store.id,r.id,{...cancel,requestId:randomUUID()})]);expect(outcomes.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(outcomes.find(r=>r.status==='rejected')).toMatchObject({reason:{code:'PREPAY_CLOSED'}});
});
it('历史本金未知拒绝新购，收银撤权及跨店访问立即拒绝',async()=>{
 const s=await setup();const p=await confirmed(s);const r=await topups.reserve(s.owner,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash});const fixture=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL!});try{await fixture.query('UPDATE benefit_accounts SET principal_known=false WHERE store_id=$1 AND member_id=$2',[s.store.id,s.member.id]);}finally{await fixture.end();}
 const q=await confirmed(s);await expect(topups.reserve(s.owner,s.store.id,q.id,{requestId:randomUUID(),snapshotHash:q.snapshotHash})).rejects.toMatchObject({code:'PRINCIPAL_UNKNOWN'});
 await expect(topups.receive(s.owner,s.store.id,r.id,{requestId:randomUUID(),amountFen:'50000',cashReceived:true,receivedAt:new Date().toISOString()})).rejects.toMatchObject({code:'PRINCIPAL_UNKNOWN'});
 const f=await setup();await expect(topups.get(f.owner,s.store.id,r.id,true)).rejects.toMatchObject({code:'STORE_NOT_FOUND'});await expect(topups.get(f.owner,f.store.id,r.id)).rejects.toMatchObject({code:'PREPAY_NOT_FOUND'});
 const staff=(await access.listStaff(s.owner,s.store.id)).find(x=>x.role==='cashier')!;await access.disableStaff(s.owner,s.store.id,staff.id);await expect(topups.list(s.cashier,s.store.id)).rejects.toMatchObject({code:'STORE_FORBIDDEN'});
});
it('争议保护阻断预占及发放但允许核实未收现金后取消，换绑后旧账号不可读余额',async()=>{
 const s=await setup();const p=await confirmed(s);const r=await topups.reserve(s.owner,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash});const q=await confirmed(s);const paid=await topups.reserve(s.owner,s.store.id,q.id,{requestId:randomUUID(),snapshotHash:q.snapshotHash});await topups.receive(s.owner,s.store.id,paid.id,{requestId:randomUUID(),amountFen:'50000',cashReceived:true,receivedAt:new Date().toISOString()});
 const next=await confirmed(s);const target=(await onboarding.loginCustomer(randomUUID())).token;await members.enterStore(target,{requestId:randomUUID(),storeId:s.store.id});const recovery=await recoveries.request(target,s.store.id,{requestId:randomUUID(),memberNo:s.member.memberNo,reason:'原账号无法使用，申请核验恢复'});const detail=await recoveries.getCase(s.owner,s.store.id,recovery.id);
 await recoveries.decide(s.owner,s.store.id,recovery.id,{requestId:randomUUID(),outcome:'protected',expectedBindingId:detail.activeBinding!.id,reason:'原归属证据不足，先进入争议保护'});
 expect(await topups.customerBenefits(s.customer,s.store.id)).toBeNull();await expect(topups.reserve(s.owner,s.store.id,next.id,{requestId:randomUUID(),snapshotHash:next.snapshotHash})).rejects.toMatchObject({code:'MEMBER_IDENTITY_PROTECTED'});
 await expect(topups.receive(s.owner,s.store.id,r.id,{requestId:randomUUID(),amountFen:'50000',cashReceived:true,receivedAt:new Date().toISOString()})).rejects.toMatchObject({code:'MEMBER_IDENTITY_PROTECTED'});
 await recoveries.decide(s.owner,s.store.id,recovery.id,{requestId:randomUUID(),outcome:'restored',expectedBindingId:detail.activeBinding!.id,verificationCode:recovery.verificationCode!,identityVerified:true,originalOwnershipVerified:true,verificationMethod:'in_person_documents',evidence:'当面核对原纸质会员卡和原始消费凭据及本次目标申请',reason:'原归属证据补齐，恢复原会员'});
 expect(await topups.customerBenefits(s.customer,s.store.id)).toBeNull();expect(await topups.customerBenefits(target,s.store.id)).toMatchObject({principalFen:'50000'});
 await expect(topups.receive(s.owner,s.store.id,r.id,{requestId:randomUUID(),amountFen:'50000',cashReceived:true,receivedAt:new Date().toISOString()})).rejects.toMatchObject({code:'PREPAY_IDENTITY_CHANGED'});
 await topups.cancel(s.owner,s.store.id,r.id,{requestId:randomUUID(),cashNotReceived:true,reason:'已核实原预占尚未收取现金，取消后重新核验约定'});
});
it('日结分开充值实收和权益发放，不把赠额或充值算服务消费，上海跨日收款可追溯',async()=>{
 const s=await setup();let at=new Date('2026-11-11T15:59:00Z');const module=new CashTopups({db:connection.db,onboarding,now:()=>at});const p=await confirmed(s);const r=await module.reserve(s.owner,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash});at=new Date('2026-11-12T16:01:00Z');await module.receive(s.owner,s.store.id,r.id,{requestId:randomUUID(),amountFen:'50000',cashReceived:true,receivedAt:'2026-11-11T16:00:00Z'});
 expect(await cash.getDailySummary(s.owner,s.store.id,'2026-11-12')).toMatchObject({topups:{amountFen:'50000',count:1,bookedAmountFen:'0'},service:{amountFen:'0'}});
 expect(await cash.getDailySummary(s.owner,s.store.id,'2026-11-13')).toMatchObject({topups:{amountFen:'0',bookedAmountFen:'50000',principalIssuedFen:'50000',bonusIssuedFen:'10000'},cashNetFen:'50000'});
});
it('审计失败全部回滚且原请求可重试，数据库拒绝单独入账、改写流水，迁移可重放',async()=>{
 const s=await setup();const p=await confirmed(s);const r=await topups.reserve(s.owner,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash});const fixture=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL!});const cmd={requestId:randomUUID(),amountFen:'50000',cashReceived:true as const,receivedAt:new Date().toISOString()};
 try{await fixture.query("CREATE FUNCTION t10_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='topup.received' THEN RAISE EXCEPTION 'test failure'; END IF; RETURN NEW; END $$");await fixture.query('CREATE TRIGGER t10_fail_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION t10_fail_audit()');await expect(topups.receive(s.owner,s.store.id,r.id,cmd)).rejects.toBeDefined();expect(await topups.memberBenefits(s.owner,s.store.id,s.member.id)).toMatchObject({principalFen:'0',reservedPrincipalFen:'50000',lots:[]});}
 finally{await fixture.query('DROP TRIGGER IF EXISTS t10_fail_audit ON audit_logs');await fixture.query('DROP FUNCTION IF EXISTS t10_fail_audit()');await fixture.end();}
 await topups.receive(s.owner,s.store.id,r.id,cmd);const actor=await onboarding.authenticate(s.owner,'merchant');
 await expect(withPrincipal(connection.db,actor,async tx=>{await tx.execute(sql`SELECT set_config('app.store_id',${s.store.id},true),set_config('app.store_role','owner',true)`);await tx.execute(sql`UPDATE benefit_accounts SET principal_fen=1 WHERE store_id=${s.store.id} AND member_id=${s.member.id}`);})).rejects.toBeDefined();
 await expect(withPrincipal(connection.db,actor,tx=>tx.execute(sql`DELETE FROM benefit_entries WHERE store_id=${s.store.id}`))).rejects.toBeDefined();
 const q=await confirmed(s),next=await topups.reserve(s.owner,s.store.id,q.id,{requestId:randomUUID(),snapshotHash:q.snapshotHash});
 await expect(withPrincipal(connection.db,actor,async tx=>{await tx.execute(sql`SELECT set_config('app.store_id',${s.store.id},true),set_config('app.store_role','owner',true)`);const fake=randomUUID();await tx.execute(sql`INSERT INTO prepay_closures(id,store_id,member_id,reservation_id,kind,amount_fen,principal_fen,bonus_fen,lot_id,received_at,booked_at,reason,request_id,request_hash,confirmed_by) VALUES(${fake},${s.store.id},${s.member.id},${next.id},'issued',50000,50000,10000,${fake},now(),now(),'单独伪造收款不应提交',${randomUUID()},'fake',${actor.userId})`);})).rejects.toBeDefined();
 expect((await topups.get(s.owner,s.store.id,next.id)).status).toBe('awaiting_cash');await migrate(process.env.TEST_ADMIN_DATABASE_URL!);expect(await topups.memberBenefits(s.owner,s.store.id,s.member.id)).toMatchObject({principalFen:'50000',version:1});
});
