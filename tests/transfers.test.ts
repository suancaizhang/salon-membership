import {beforeAll,afterAll,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {sql} from 'drizzle-orm';
import {connectDatabase,withPrincipal} from '@salon/db';
import {Onboarding,BenefitRefunds,CardReturns,MemberImports,MemberRecovery,BenefitTransfers} from '@salon/business';
import {IMPORT_HEADERS} from '@salon/contracts';
import {provisionAdmin} from '../packages/business/src/provision-admin';
import {DevelopmentWechatLogin} from '../apps/api/src/wechat';
import {transferFixture,transferEvidence,handoverEvidence} from './transfer-fixture';
import {mixedFixture} from './mixed-fixture';
let c:ReturnType<typeof connectDatabase>,admin:string;const key=Buffer.alloc(32,28).toString('hex');
beforeAll(async()=>{c=connectDatabase(process.env.TEST_DATABASE_URL!);await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!,'t28@test.local','t28-password-only');admin=(await new Onboarding({db:c.db,encryptionKey:key,wechat:new DevelopmentWechatLogin()}).loginAdmin('t28@test.local','t28-password-only')).token;});
afterAll(async()=>{await c?.pool.end();});
async function query(q:string,values:unknown[]=[]){const p=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL!});try{return await p.query(q,values);}finally{await p.end();}}
const setup=(kind:'stored_value'|'punch_card'='stored_value')=>transferFixture(c.db,key,admin,kind);
type S=Awaited<ReturnType<typeof setup>>;
const quote=(s:S,target=s.toMember.id)=>s.transfers.quote(s.owner,s.store.id,{lotId:s.lotId,toMemberId:target});
async function transfer(s:S,target=s.toMember.id){const q=await quote(s,target),b={lotId:s.lotId,toMemberId:target,requestId:randomUUID(),quoteHash:q.hash,...transferEvidence};return {q,b,result:await s.transfers.complete(s.owner,s.store.id,b)};}
async function consume(s:S,member=s.member.id,customer=s.customer){const o=await s.order(),p=await s.value.prepare(s.owner,s.store.id,o.id,{requestId:randomUUID(),memberId:member,expectedPricingVersion:o.pricingVersion,serviceOccurredAt:new Date().toISOString()});await s.value.confirm(customer,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash,confirmationCode:p.confirmationCode!,accepted:true});return p;}
it('部分消费后整批转让保留原坐标与购买，接收方消费及新消费恢复，原消费转人工',async()=>{
 const s=await setup(),first=await consume(s),before=await s.topups.memberBenefits(s.owner,s.store.id,s.member.id),t=await transfer(s);
 expect(t.q).toMatchObject({principalFen:before.principalFen,bonusFen:before.bonusFen});expect(await s.topups.customerBenefits(s.customer,s.store.id)).toMatchObject({principalFen:'0',lots:[]});
 const received=await s.topups.customerBenefits(s.toCustomer,s.store.id);expect(received?.lots[0]).toMatchObject({id:s.lotId,principalFen:'10000',bonusFen:'2000',remainingPrincipalFen:before.principalFen});
 const original=await s.purchases.getPurchase(s.owner,s.store.id,s.p.id);expect(original.memberId).toBe(s.member.id);
 const second=await consume(s,s.toMember.id,s.toCustomer);expect(second.snapshot.member.id).toBe(s.toMember.id);expect(second.snapshot.allocations[0].startFen).toBe('5800');
 const refunds=new BenefitRefunds({db:c.db,onboarding:s.onboarding}),input={requestId:randomUUID(),kind:'stored_value' as const,amountFen:'5800',reason:'核验接收方转让后本次真实消费进行原构成恢复',evidence:'核对接收方本人、原消费凭证及原权益坐标',ownershipVerified:true as const};
 const r=await refunds.create(s.owner,s.store.id,second.id,input);await refunds.complete(s.owner,s.store.id,r.id,{requestId:randomUUID(),snapshotHash:r.snapshotHash,noCashRefund:true});
 await expect(refunds.create(s.owner,s.store.id,first.id,{...input,requestId:randomUUID()})).rejects.toMatchObject({code:'TRANSFER_MANUAL_REQUIRED'});
 expect((await query('SELECT member_id FROM benefit_allocations WHERE settlement_id=$1',[first.id])).rows[0].member_id).toBe(s.member.id);
});
it('次卡整份转让保持原序号、分值与整数次数，接收方核销和撤销原新消费',async()=>{
 const s=await setup('punch_card');const o=await s.order(),p=await s.cards.prepare(s.owner,s.store.id,o.id,{requestId:randomUUID(),memberId:s.member.id,cardId:s.lotId,expectedPricingVersion:o.pricingVersion,serviceOccurredAt:new Date().toISOString()});await s.value.confirm(s.customer,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash,confirmationCode:p.confirmationCode!,accepted:true});
 const t=await transfer(s);expect(t.q).toMatchObject({principalFen:'67',uses:2});const next=await s.order(),n=await s.cards.prepare(s.owner,s.store.id,next.id,{requestId:randomUUID(),memberId:s.toMember.id,cardId:s.lotId,expectedPricingVersion:next.pricingVersion,serviceOccurredAt:new Date().toISOString()});expect(n.snapshot.card?.units).toEqual([{ordinal:2,principalFen:'33'}]);await s.value.confirm(s.toCustomer,s.store.id,n.id,{requestId:randomUUID(),snapshotHash:n.snapshotHash,confirmationCode:n.confirmationCode!,accepted:true});
 await s.cards.reverse(s.owner,s.store.id,n.id,{requestId:randomUUID(),noCashRefund:true,reason:'核实本次为接收方新发生的错误核销',evidence:'原新核销和本人归属均已核验，恢复原序号'});
 await expect(s.cards.reverse(s.owner,s.store.id,p.id,{requestId:randomUUID(),noCashRefund:true,reason:'转让前历史核销转人工处理',evidence:'原次卡已转让，不能自动恢复到任意持有人'})).rejects.toMatchObject({code:'TRANSFER_MANUAL_REQUIRED'});
});
it('预览后新增待确认消费阻止提交，取消原消费后须重新核验原请求',async()=>{
 const s=await setup(),q=await quote(s),o=await s.order(),p=await s.value.prepare(s.owner,s.store.id,o.id,{requestId:randomUUID(),memberId:s.member.id,expectedPricingVersion:o.pricingVersion,serviceOccurredAt:new Date().toISOString()});
 const b={requestId:randomUUID(),lotId:s.lotId,toMemberId:s.toMember.id,quoteHash:q.hash,...transferEvidence};await expect(s.transfers.complete(s.owner,s.store.id,b)).rejects.toMatchObject({code:'TRANSFER_BUSY'});
 await s.value.cancel(s.owner,s.store.id,p.id,{requestId:randomUUID(),reason:'取消未确认消费，重新办理整份权益转让'});await s.transfers.complete(s.owner,s.store.id,b);
});
it('活动混合冻结、未冻结退卡申请、待恢复单均阻止转让',async()=>{
 const s=await setup(),returns=new CardReturns({db:c.db,onboarding:s.onboarding});await returns.record(s.owner,s.store.id,s.lotId,{requestId:randomUUID(),reason:'顾客先申请核对退卡，不自动冻结全部权益',evidence:'本人和原凭据已核验，等待店主开始处理',ownershipVerified:true});await expect(quote(s)).rejects.toMatchObject({code:'TRANSFER_BUSY'});
 const t=await setup(),p=await consume(t),r=new BenefitRefunds({db:c.db,onboarding:t.onboarding});await r.create(t.owner,t.store.id,p.id,{requestId:randomUUID(),kind:'stored_value',amountFen:'100',reason:'申请恢复原消费的一部分留待核验',evidence:'本人原消费和恢复明细均已核验留存',ownershipVerified:true});await expect(quote(t)).rejects.toMatchObject({code:'TRANSFER_BUSY'});
});
it('原请求幂等、载荷冲突、并发与再转让形成完整链且本金赠额守恒',async()=>{
 const s=await setup(),q=await quote(s),b={lotId:s.lotId,toMemberId:s.toMember.id,requestId:randomUUID(),quoteHash:q.hash,...transferEvidence};const rs=await Promise.all([s.transfers.complete(s.owner,s.store.id,b),s.transfers.complete(s.owner,s.store.id,b)]);expect(rs[0].id).toBe(rs[1].id);
 await expect(s.transfers.complete(s.owner,s.store.id,{...b,noticeEvidence:'同编号修改了原通知内容，必须拒绝'})).rejects.toMatchObject({code:'TRANSFER_REQUEST_CONFLICT'});
 const back=await transfer(s,s.member.id);expect(back.q.previousTransferId).toBe(rs[0].id);expect(await s.topups.memberBenefits(s.owner,s.store.id,s.member.id)).toMatchObject({principalFen:'10000',bonusFen:'2000'});expect(await s.topups.memberBenefits(s.owner,s.store.id,s.toMember.id)).toMatchObject({principalFen:'0',bonusFen:'0'});
 const totals=(await query('SELECT sum(principal_fen)::text AS p,sum(bonus_fen)::text AS g,count(*)::int AS n FROM benefit_entries WHERE transfer_id IS NOT NULL AND store_id=$1',[s.store.id])).rows[0];expect(totals).toEqual({p:'0',g:'0',n:4});
});
it('双方归属保护、跨店、收银及拆分金融字段均被拒绝',async()=>{
 const s=await setup(),other=await setup();await expect(s.transfers.quote(s.owner,s.store.id,{lotId:s.lotId,toMemberId:other.member.id})).rejects.toMatchObject({code:'TRANSFER_NOT_FOUND'});await expect(s.transfers.quote(s.cashier,s.store.id,{lotId:s.lotId,toMemberId:s.toMember.id})).rejects.toMatchObject({code:'STORE_NOT_FOUND'});
 expect(()=>s.transfers.complete(s.owner,s.store.id,{requestId:randomUUID(),lotId:s.lotId,toMemberId:s.toMember.id,quoteHash:'0'.repeat(64),...transferEvidence,amountFen:'1'})).toThrow();
 const recovery=new MemberRecovery({db:c.db,onboarding:s.onboarding,encryptionKey:key}),stranger=(await s.onboarding.loginCustomer(randomUUID())).token;
 await s.members.enterStore(stranger,{requestId:randomUUID(),storeId:s.store.id});const r=await recovery.request(stranger,s.store.id,{requestId:randomUUID(),memberNo:s.toMember.memberNo,newPhone:'13900000009',reason:'接收方归属有争议，需要原始凭据核验'}),v=await recovery.getCase(s.owner,s.store.id,r.id);
 await recovery.decide(s.owner,s.store.id,r.id,{requestId:randomUUID(),outcome:'protected',expectedBindingId:v.activeBinding!.id,reason:'先保护接收方权益，待原始凭据核验'});await expect(quote(s)).rejects.toMatchObject({code:'TRANSFER_IDENTITY_PROTECTED'});
});
it('顾客只见本人转入转出摘要、不暴露另一方身份及核验材料，旧原购买仍受权限限制',async()=>{
 const s=await setup();await transfer(s);const outgoing=await s.transfers.list(s.customer,s.store.id,'customer'),incoming=await s.transfers.list(s.toCustomer,s.store.id,'customer');expect(outgoing.items[0]).toMatchObject({direction:'out',quote:null});expect(incoming.items[0]).toMatchObject({direction:'in',quote:null});expect(JSON.stringify(incoming)).not.toContain(s.member.id);expect(JSON.stringify(incoming)).not.toContain('identityEvidence');
 const stranger=(await s.onboarding.loginCustomer(randomUUID())).token;expect((await s.transfers.list(stranger,s.store.id,'customer')).items).toEqual([]);
});
it('主体只能由管理员核验，新旧主体快照保留，逐批同意后恢复旧权益履约',async()=>{
 const s=await setup();await expect(s.purchases.publishSubject(s.owner,s.store.id,{requestId:randomUUID(),expectedVersion:1,legalName:'未经平台核验新经营者',registrationNo:'T28-UNVERIFIED',businessAddress:'原门店实际地址'})).rejects.toMatchObject({code:'SUBJECT_HANDOVER_REQUIRED'});
 const b={requestId:randomUUID(),expectedVersion:1,legalName:'T28经核验新经营主体',registrationNo:'T28-NEW',businessAddress:'西安市新经营主体原址',...handoverEvidence};const change=await s.transfers.publishSubject(admin,s.store.id,b);expect((await s.transfers.publishSubject(admin,s.store.id,b)).id).toBe(change.id);await expect(consume(s)).rejects.toMatchObject({code:'STORED_INSUFFICIENT'});await expect(quote(s)).rejects.toMatchObject({code:'TRANSFER_SUBJECT_UNVERIFIED'});
 const a=await s.topups.memberBenefits(s.owner,s.store.id,s.member.id),accept={requestId:randomUUID(),changeId:change.id,lotId:s.lotId,expectedMemberId:s.member.id,expectedAccountVersion:a.version,consentEvidence:'持有人已阅读新主体承接范围及原约定并书面同意',noticeEvidence:'已通知当前持有人，新旧责任方与退款处理联系人均明确',debtEvidence:'原新主体已签署该批次完整剩余权益的承接依据',holderVerified:true as const,holderAccepted:true as const};
 await expect(s.transfers.acceptSubject(s.owner,s.store.id,accept)).rejects.toMatchObject({code:'UNAUTHENTICATED'});await s.transfers.acceptSubject(admin,s.store.id,accept);const p=await consume(s);expect(p.snapshot.subject.version).toBe(2);expect((await s.purchases.getPurchase(s.owner,s.store.id,s.p.id)).snapshot.subject.version).toBe(1);
 const t=await transfer(s);expect(t.q).toMatchObject({originalSubjectVersion:1,subjectVersion:2});
});
it('转让后购卡退款不得机械退款，审计失败整个转让回滚，运行角色不能改持有人',async()=>{
 const s=await setup(),a=await s.onboarding.authenticate(s.owner,'merchant');await expect(withPrincipal(c.db,a,async tx=>{await tx.execute(sql`SELECT set_config('app.store_id',${s.store.id},true),set_config('app.store_role','owner',true)`);await tx.execute(sql`UPDATE benefit_lots SET member_id=${s.toMember.id} WHERE id=${s.lotId}`);})).rejects.toThrow();
 const q=await quote(s),b={requestId:randomUUID(),lotId:s.lotId,toMemberId:s.toMember.id,quoteHash:q.hash,...transferEvidence};
 await query(`CREATE FUNCTION t28_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.store_id='${s.store.id}'::uuid AND NEW.action='benefit.transferred' THEN RAISE EXCEPTION 'audit unavailable';END IF;RETURN NEW;END $$; CREATE TRIGGER t28_fail_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION t28_fail_audit()`);
 try{await expect(s.transfers.complete(s.owner,s.store.id,b)).rejects.toThrow();expect((await s.transfers.list(s.owner,s.store.id,'owner')).items).toEqual([]);expect(await s.topups.memberBenefits(s.owner,s.store.id,s.member.id)).toMatchObject({principalFen:'10000',bonusFen:'2000'});}finally{await query('DROP TRIGGER t28_fail_audit ON audit_logs;DROP FUNCTION t28_fail_audit()');}
 await s.transfers.complete(s.owner,s.store.id,b);await expect(new CardReturns({db:c.db,onboarding:s.onboarding}).record(s.owner,s.store.id,s.lotId,{requestId:randomUUID(),reason:'转让后核验原付款权利及退款接收路径',evidence:'不得机械退给原付款人，也不任意付给新持有人',ownershipVerified:true})).rejects.toMatchObject({code:'TRANSFER_MANUAL_REQUIRED'});
});
it('历史待核实余额完整转让仍为未知，不变成本金、赠额或退款基准',async()=>{
 const s=await setup(),imports=new MemberImports({db:c.db,onboarding:s.onboarding,encryptionKey:key});
 const row=['1','OLD-T28','LOT-UNKNOWN','历史待核实会员','13800000009','待核实余额','0','0','0','0','60','','',s.service.id,'原约定尚待核验，不能推断原本金','旧台账未知余额专项样本','',''];
 const csv=[Array.from(IMPORT_HEADERS),row].map(r=>r.map(v=>'"'+v+'"').join(',')).join('\r\n');const u=await imports.upload(s.owner,s.store.id,{requestId:randomUUID(),csv}),r=await imports.review(s.owner,s.store.id,u.id,{openingDay:'2026-01-01',subjectVersion:1,evidence:'店主核对原台账余额待核实，保留未知分类',resolutions:[{memberKey:u.rows[0].memberKey,memberId:null,identityVerified:true,reason:'核对旧台账与本人，独立建档不叠加到现有会员'}]}),p=await imports.confirm(s.owner,s.store.id,u.id,{requestId:randomUUID(),reviewHash:r.reviewHash!,totalsAccepted:true});
 const lotId=p.postings[0].lotId,q=await s.transfers.quote(s.owner,s.store.id,{lotId,toMemberId:s.toMember.id});expect(q).toMatchObject({principalFen:'0',bonusFen:'0',unknownFen:'6000'});await s.transfers.complete(s.owner,s.store.id,{requestId:randomUUID(),lotId,toMemberId:s.toMember.id,quoteHash:q.hash,...transferEvidence});expect(await s.topups.customerBenefits(s.toCustomer,s.store.id)).toMatchObject({principalFen:'0',bonusFen:'0',unknownFen:'6000',principalKnown:false});
});
it('两笔不同请求并发只能转出一次，旧预览不可套用到下一段转让',async()=>{
 const s=await setup(),q=await quote(s),b={lotId:s.lotId,toMemberId:s.toMember.id,quoteHash:q.hash,...transferEvidence};const result=await Promise.allSettled([s.transfers.complete(s.owner,s.store.id,{...b,requestId:randomUUID()}),s.transfers.complete(s.owner,s.store.id,{...b,requestId:randomUUID()})]);expect(result.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect((await s.transfers.list(s.owner,s.store.id,'owner')).items).toHaveLength(1);
});
it('实际混合补款冻结阻止转让，不释放原冻结或重新收款',async()=>{
 const s=await mixedFixture(c.db,key,admin,'cash'),m=await s.prepare(),to=await s.members.create(s.owner,s.store.id,{requestId:randomUUID(),displayName:'冻结接收方',phone:'13800000008'},true),transfers=new BenefitTransfers({db:c.db,onboarding:s.onboarding,encryptionKey:key});
 await expect(transfers.quote(s.owner,s.store.id,{lotId:s.lotId,toMemberId:to.id})).rejects.toMatchObject({code:'TRANSFER_BUSY'});expect((await s.mixed.get(s.owner,s.store.id,m.id)).state).toBe('awaiting_confirmation');expect(await s.topups.memberBenefits(s.owner,s.store.id,s.member.id)).toMatchObject({principalFen:'5000',mixedFrozenPrincipalFen:'5000'});
});
it('接收方合并本金与待付预占不得绕过3000元限额',async()=>{
 const s=await setup();async function buy(priceFen:string,paid=true){const offer=await s.purchases.publishOffer(s.owner,s.store.id,{requestId:randomUUID(),offerId:randomUUID(),expectedVersion:0,subjectVersion:1,name:'接收方本金限额专项样本',kind:'stored_value',priceFen,bonusFen:'0',totalUses:null,services:[{serviceId:s.service.id,serviceVersion:1}],refundRule:'保留原本金分摊及未用剩余本金核验',agreementText:'仅本店原约定服务，无自动失效日期',active:true});const p=await s.purchases.createPurchase(s.owner,s.store.id,{requestId:randomUUID(),memberId:s.toMember.id,offerId:offer.id,offerVersion:1});await s.purchases.confirmOffline(s.owner,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash,identityVerified:true,customerAccepted:true,evidence:'接收方本人核对完整原约定并签字确认'});const r=await s.topups.reserve(s.owner,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash});if(paid)await s.topups.receive(s.owner,s.store.id,r.id,{requestId:randomUUID(),amountFen:priceFen,cashReceived:true,receivedAt:new Date().toISOString()});}
 await buy('100000');await buy('100000');await buy('90000');expect((await quote(s)).principalFen).toBe('10000');await buy('10000',false);await expect(quote(s)).rejects.toMatchObject({code:'TRANSFER_LIMIT'});
});
