import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { MemberIdentity, MemberRecovery, Onboarding, StoreAccess } from '@salon/business';
import { connectDatabase, withPrincipal } from '@salon/db';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { provisionAdmin } from '../packages/business/src/provision-admin';
import { migrate } from '../packages/db/src/migrate';

let connection: ReturnType<typeof connectDatabase>, onboarding: Onboarding, members: MemberIdentity, recoveries: MemberRecovery, access: StoreAccess, admin: string;
const encryptionKey=randomBytes(32).toString('hex');
beforeAll(async()=>{
  connection=connectDatabase(process.env.TEST_DATABASE_URL!);
  onboarding=new Onboarding({db:connection.db,encryptionKey,wechat:{exchange:async code=>({provider:'development',appId:'recovery-merchant',subjectId:code})},customerWechat:{exchange:async code=>({provider:'development',appId:'recovery-customer',subjectId:code})}});
  members=new MemberIdentity({db:connection.db,onboarding,encryptionKey});recoveries=new MemberRecovery({db:connection.db,onboarding,encryptionKey});access=new StoreAccess({db:connection.db,onboarding});
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!,'recovery@test.local','recovery-test-password');admin=(await onboarding.loginAdmin('recovery@test.local','recovery-test-password')).token;
});
afterAll(async()=>{await connection?.pool.end();});
async function setup(){
  const store=await onboarding.createStore(admin,{requestId:randomUUID(),name:'账户恢复测试店',address:'西安市恢复路18号',contactName:'店主',contactPhone:'13800000001'});
  const owner=(await onboarding.loginMerchant(randomUUID())).token;await onboarding.acceptOwnerInvitation(owner,(await onboarding.createOwnerInvitation(admin,store.id)).code);
  const cashier=(await onboarding.loginMerchant(randomUUID())).token;await access.acceptCashier(cashier,(await access.inviteCashier(owner,store.id)).code);
  const oldCustomer=(await onboarding.loginCustomer(randomUUID())).token;const target=(await onboarding.loginCustomer(randomUUID())).token;
  const member=await members.create(cashier,store.id,{requestId:randomUUID(),displayName:'原会员陈女士',phone:'13800000007'});
  await members.enterStore(oldCustomer,{requestId:randomUUID(),storeId:store.id});const claim=await members.requestClaim(oldCustomer,store.id,{requestId:randomUUID(),memberNo:member.memberNo});
  await members.decideClaim(owner,store.id,claim.id,{requestId:randomUUID(),outcome:'approved',memberId:member.id,verificationCode:claim.verificationCode!,identityVerified:true,reason:'核对原始会员卡与本人申请'});
  await members.enterStore(target,{requestId:randomUUID(),storeId:store.id});return {store,owner,cashier,oldCustomer,target,member,claim};
}
const application=(memberNo:string)=>({requestId:randomUUID(),memberNo,newPhone:'13900000009',reason:'原微信已无法使用，请核验恢复到本账号'});
const restore=(bindingId:string,code:string)=>({requestId:randomUUID(),outcome:'restored' as const,expectedBindingId:bindingId,verificationCode:code,identityVerified:true as const,originalOwnershipVerified:true as const,verificationMethod:'in_person_documents' as const,evidence:'已核对原纸质会员卡、历次消费凭据及本次目标账号申请',reason:'证据核验充分，恢复原会员到本次账号'});

it('目标账号申请恢复不暴露原档案且不改变原绑定，同命令可重试，号码加密并拒绝身份混用',async()=>{
  const s=await setup();const input=application(s.member.memberNo);const result=await recoveries.request(s.target,s.store.id,input);
  expect(result).toMatchObject({memberNo:s.member.memberNo,newPhoneMasked:'139****0009',status:'pending',verificationCode:expect.stringMatching(/^[A-F0-9]{8}$/)});
  expect(JSON.stringify(result)).not.toContain(s.member.id);expect(JSON.stringify(result)).not.toContain('原会员陈女士');expect(JSON.stringify(result)).not.toContain(input.newPhone);
  expect(await recoveries.request(s.target,s.store.id,input)).toEqual(result);
  await expect(recoveries.request(s.target,s.store.id,{...input,newPhone:'13900000008'})).rejects.toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
  expect((await recoveries.listCustomer(s.target,s.store.id)).items).toEqual([result]);expect((await recoveries.listCustomer(s.oldCustomer,s.store.id)).items).toEqual([]);
  expect((await members.getMembership(s.oldCustomer,s.store.id)).member?.id).toBe(s.member.id);expect((await members.getMembership(s.target,s.store.id)).member).toBeNull();
  for(const token of [s.owner,s.cashier,admin])await expect(recoveries.request(token,s.store.id,input)).rejects.toMatchObject({code:'UNAUTHENTICATED'});
  const fixture=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL!});try{const row=(await fixture.query('SELECT * FROM member_recovery_requests WHERE id=$1',[result.id])).rows[0];expect(JSON.stringify(row)).not.toContain(input.newPhone);expect(row.new_phone_encrypted).toMatch(/^v1:/);}finally{await fixture.end();}
});

it('换微信并改号只撤销旧绑定和追加继任/联系方式，原会员及原认领不改写；同账号也能按原会员改号',async()=>{
  const s=await setup();const fixture=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL!});
  try{
    const original=(await fixture.query('SELECT * FROM members WHERE id=$1',[s.member.id])).rows[0];
    const request=await recoveries.request(s.target,s.store.id,application(s.member.memberNo));const before=await recoveries.getCase(s.owner,s.store.id,request.id);
    expect(before.member?.id).toBe(s.member.id);expect(before.activeBinding).not.toBeNull();expect(JSON.stringify(before)).not.toContain(request.verificationCode);
    const input={requestId:randomUUID(),outcome:'restored' as const,expectedBindingId:before.activeBinding!.id,verificationCode:request.verificationCode!,identityVerified:true as const,originalOwnershipVerified:true as const,verificationMethod:'in_person_documents' as const,evidence:'核对原纸质会员卡、历次消费凭据与本人恢复申请',reason:'原微信不可用，已核验恢复到当前账号'};
    const result=await recoveries.decide(s.owner,s.store.id,request.id,input);expect(result.outcome).toBe('restored');expect(await recoveries.decide(s.owner,s.store.id,request.id,input)).toEqual(result);
    const old=await members.getMembership(s.oldCustomer,s.store.id);expect(old.member).toBeNull();expect(old.claims[0].decision?.outcome).toBe('approved');expect(old.revokedBindings).toEqual([expect.objectContaining({id:input.expectedBindingId,reason:input.reason})]);
    expect((await members.getMembership(s.target,s.store.id)).member).toMatchObject({id:s.member.id,memberNo:s.member.memberNo,phoneMasked:'139****0009'});
    const after=await recoveries.getCase(s.owner,s.store.id,request.id);expect(after.bindings).toHaveLength(2);expect(after.activeBinding).toMatchObject({parentBindingId:input.expectedBindingId});expect(after.bindings.find(b=>b.id===input.expectedBindingId)).toMatchObject({revokedAt:result.decidedAt,revocationReason:input.reason});
    expect((await members.list(s.owner,s.store.id,{phone:'13800000007'})).items).toEqual([]);expect((await members.list(s.owner,s.store.id,{phone:'13900000009'})).items[0].id).toBe(s.member.id);
    expect((await fixture.query('SELECT * FROM members WHERE id=$1',[s.member.id])).rows[0]).toEqual(original);
    const same=await recoveries.request(s.target,s.store.id,{...application(s.member.memberNo),newPhone:'13700000006',reason:'本人换了手机号，请保留原会员'});const snapshot=await recoveries.getCase(s.owner,s.store.id,same.id);
    await recoveries.decide(s.owner,s.store.id,same.id,{...input,requestId:randomUUID(),expectedBindingId:snapshot.activeBinding!.id,verificationCode:same.verificationCode!});
    expect((await members.getMembership(s.target,s.store.id)).member).toMatchObject({id:s.member.id,phoneMasked:'137****0006'});
    expect((await recoveries.getCase(s.owner,s.store.id,same.id)).contacts.map(c=>c.phoneMasked)).toEqual(['138****0007','139****0009','137****0006']);
  }finally{await fixture.end();}
});

it('证据不足只转争议保护不覆盖归属，不能靠拒绝或另一案件解保护；同案补证后恢复',async()=>{
  const s=await setup();const request=await recoveries.request(s.target,s.store.id,application(s.member.memberNo));const before=await recoveries.getCase(s.owner,s.store.id,request.id);
  const protect={requestId:randomUUID(),outcome:'protected' as const,expectedBindingId:before.activeBinding!.id,reason:'原账号不可用，现有原始凭据不足，转人工核验'};
  const event=await recoveries.decide(s.owner,s.store.id,request.id,protect);expect(event.outcome).toBe('protected');expect(await recoveries.decide(s.owner,s.store.id,request.id,protect)).toEqual(event);
  const current=await recoveries.getCase(s.owner,s.store.id,request.id);expect(current.status).toBe('protected');expect(current.holdActive).toBe(true);expect(current.activeBinding?.id).toBe(before.activeBinding!.id);expect(current.contacts).toEqual(before.contacts);
  expect(await members.getMembership(s.oldCustomer,s.store.id)).toMatchObject({member:null,identityProtection:{message:expect.stringContaining('争议保护')}});expect((await members.getMembership(s.target,s.store.id)).member).toBeNull();
  const protectedActor=await onboarding.authenticate(s.oldCustomer,'customer');await withPrincipal(connection.db,protectedActor,async tx=>{expect((await tx.execute(sql`SELECT id FROM members`)).rows).toEqual([]);});
  await expect(recoveries.decide(s.owner,s.store.id,request.id,{requestId:randomUUID(),outcome:'rejected',expectedBindingId:before.activeBinding!.id,reason:'证据不足，直接关闭恢复申请'})).rejects.toMatchObject({code:'PROTECTION_REQUIRES_VERIFICATION'});
  const later=new MemberRecovery({db:connection.db,onboarding,encryptionKey,now:()=>new Date('2030-01-01T00:00:00Z')});expect((await later.listCustomer(s.target,s.store.id)).items[0].status).toBe('protected');
  const another=(await onboarding.loginCustomer(randomUUID())).token;await members.enterStore(another,{requestId:randomUUID(),storeId:s.store.id});const other=await recoveries.request(another,s.store.id,application(s.member.memberNo));
  const approve={requestId:randomUUID(),outcome:'restored' as const,expectedBindingId:before.activeBinding!.id,verificationCode:other.verificationCode!,identityVerified:true as const,originalOwnershipVerified:true as const,verificationMethod:'in_person_documents' as const,evidence:'当面核验原纸质会员卡及历次消费凭据',reason:'核验恢复到本次申请账号'};
  await expect(recoveries.decide(s.owner,s.store.id,other.id,approve)).rejects.toMatchObject({code:'MEMBER_IDENTITY_PROTECTED'});
  await recoveries.decide(s.owner,s.store.id,request.id,{...approve,requestId:randomUUID(),verificationCode:request.verificationCode!});expect((await recoveries.getCase(s.owner,s.store.id,request.id)).holdActive).toBe(false);expect((await members.getMembership(s.target,s.store.id)).member?.id).toBe(s.member.id);
});

it('受保护案件仅在核实维持旧归属且留依据后才拒绝解保护，拒绝不会撤销旧绑定',async()=>{
  const s=await setup();const request=await recoveries.request(s.target,s.store.id,application(s.member.memberNo));const before=await recoveries.getCase(s.owner,s.store.id,request.id);
  await recoveries.decide(s.owner,s.store.id,request.id,{requestId:randomUUID(),outcome:'protected',expectedBindingId:before.activeBinding!.id,reason:'双方归属有争议，先保护会员记录'});
  await recoveries.decide(s.owner,s.store.id,request.id,{requestId:randomUUID(),outcome:'rejected',expectedBindingId:before.activeBinding!.id,originalOwnershipVerified:true,evidence:'已联系原持有人并核对历次原始消费凭据，确认维持原归属',reason:'核验原持有人后维持原绑定，拒绝本次恢复'});
  const result=await recoveries.getCase(s.owner,s.store.id,request.id);expect(result.status).toBe('rejected');expect(result.holdActive).toBe(false);expect(result.activeBinding?.id).toBe(before.activeBinding!.id);expect(result.bindings).toHaveLength(1);expect((await members.getMembership(s.oldCustomer,s.store.id)).member?.id).toBe(s.member.id);expect((await members.getMembership(s.target,s.store.id)).member).toBeNull();
});

it('收银凭顾客出示的恢复编号与核验码只追加现场线索，不获得处理权限或变更绑定',async()=>{
  const s=await setup();const request=await recoveries.request(s.target,s.store.id,application(s.member.memberNo));const before=await recoveries.getCase(s.owner,s.store.id,request.id);
  const input={requestId:randomUUID(),verificationCode:request.verificationCode!,note:'现场看到顾客原纸质会员卡，已请店主核验原归属'};
  const result=await recoveries.addFieldNote(s.cashier,s.store.id,request.id,input);expect(await recoveries.addFieldNote(s.cashier,s.store.id,request.id,input)).toEqual(result);
  const after=await recoveries.getCase(s.owner,s.store.id,request.id);expect(after.notes).toEqual([result]);expect(after.activeBinding).toEqual(before.activeBinding);expect(after.status).toBe('pending');
  await expect(recoveries.getCase(s.cashier,s.store.id,request.id)).rejects.toMatchObject({code:'STORE_NOT_FOUND'});
  await expect(recoveries.addFieldNote(s.cashier,s.store.id,request.id,{...input,note:'改变同一请求的现场说明内容'})).rejects.toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
});

it('同命令并发只恢复一次，不同案件争抢及陈旧绑定版本不能覆盖最新归属',async()=>{
  const s=await setup();const a=await recoveries.request(s.target,s.store.id,application(s.member.memberNo));const original=await recoveries.getCase(s.owner,s.store.id,a.id);const input=restore(original.activeBinding!.id,a.verificationCode!);
  const pair=await Promise.all([recoveries.decide(s.owner,s.store.id,a.id,input),recoveries.decide(s.owner,s.store.id,a.id,input)]);expect(pair[0]).toEqual(pair[1]);
  await expect(recoveries.decide(s.owner,s.store.id,a.id,{...input,reason:'修改原请求的核验原因内容'})).rejects.toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
  await expect(recoveries.decide(s.owner,s.store.id,a.id,{...input,requestId:randomUUID()})).rejects.toMatchObject({code:'RECOVERY_ALREADY_DECIDED'});
  const another=(await onboarding.loginCustomer(randomUUID())).token;await members.enterStore(another,{requestId:randomUUID(),storeId:s.store.id});const b=await recoveries.request(another,s.store.id,application(s.member.memberNo));
  await expect(recoveries.decide(s.owner,s.store.id,b.id,restore(original.activeBinding!.id,b.verificationCode!))).rejects.toMatchObject({code:'RECOVERY_BINDING_CHANGED'});
  expect((await members.getMembership(s.target,s.store.id)).member?.id).toBe(s.member.id);expect((await members.getMembership(another,s.store.id)).member).toBeNull();expect((await recoveries.getCase(s.owner,s.store.id,a.id)).bindings).toHaveLength(2);
});

it('目标已有本店其他会员、无实际变更或证据确认字段错误时不合并、不迁移；跨店和撤权拒绝',async()=>{
  const s=await setup();const other=await members.create(s.owner,s.store.id,{requestId:randomUUID(),phone:'13700000008'});const claim=await members.requestClaim(s.target,s.store.id,{requestId:randomUUID(),memberNo:other.memberNo});await members.decideClaim(s.owner,s.store.id,claim.id,{requestId:randomUUID(),outcome:'approved',memberId:other.id,verificationCode:claim.verificationCode!,identityVerified:true,reason:'核对目标账号原有独立会员凭据'});
  const request=await recoveries.request(s.target,s.store.id,application(s.member.memberNo));const original=await recoveries.getCase(s.owner,s.store.id,request.id);const input=restore(original.activeBinding!.id,request.verificationCode!);
  await expect(recoveries.decide(s.owner,s.store.id,request.id,input)).rejects.toMatchObject({code:'TARGET_ALREADY_BOUND'});
  await expect(recoveries.decide(s.owner,s.store.id,request.id,{...input,identityVerified:false as unknown as true})).rejects.toMatchObject({name:'ZodError'});
  const wrongCode=(input.verificationCode[0]==='A'?'B':'A')+input.verificationCode.slice(1);await expect(recoveries.decide(s.owner,s.store.id,request.id,{...input,verificationCode:wrongCode})).rejects.toMatchObject({code:'RECOVERY_CODE_MISMATCH'});
  const same=await recoveries.request(s.oldCustomer,s.store.id,{requestId:randomUUID(),memberNo:s.member.memberNo,reason:'原账号与手机号都没有变化'});await expect(recoveries.decide(s.owner,s.store.id,same.id,restore(original.activeBinding!.id,same.verificationCode!))).rejects.toMatchObject({code:'NO_RECOVERY_CHANGE'});
  const foreign=await setup();await expect(recoveries.getCase(foreign.owner,s.store.id,request.id)).rejects.toMatchObject({code:'STORE_NOT_FOUND'});await expect(recoveries.getCase(foreign.owner,foreign.store.id,request.id)).rejects.toMatchObject({code:'RECOVERY_NOT_FOUND'});
  await expect(recoveries.addFieldNote(foreign.cashier,foreign.store.id,request.id,{requestId:randomUUID(),verificationCode:request.verificationCode!,note:'跨店不能补充现场线索'})).rejects.toMatchObject({code:'RECOVERY_NOT_FOUND'});
  const staff=(await access.listStaff(s.owner,s.store.id)).find(x=>x.role==='cashier')!;await access.disableStaff(s.owner,s.store.id,staff.id);await expect(recoveries.addFieldNote(s.cashier,s.store.id,request.id,{requestId:randomUUID(),verificationCode:request.verificationCode!,note:'离职员工不能操作恢复线索'})).rejects.toMatchObject({code:'STORE_FORBIDDEN'});
  expect((await members.getMembership(s.oldCustomer,s.store.id)).member?.id).toBe(s.member.id);expect((await members.getMembership(s.target,s.store.id)).member?.id).toBe(other.id);
});

it('恢复审计失败时撤销、继任与新号码全部回滚，原命令可重试；旧记录及迁移可重放',async()=>{
  const s=await setup();const request=await recoveries.request(s.target,s.store.id,application(s.member.memberNo));const before=await recoveries.getCase(s.owner,s.store.id,request.id);const input=restore(before.activeBinding!.id,request.verificationCode!);const fixture=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL!});
  try{await fixture.query("CREATE FUNCTION t08_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='member.recovery_restored' THEN RAISE EXCEPTION 'test failure'; END IF; RETURN NEW; END $$");await fixture.query('CREATE TRIGGER t08_fail_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION t08_fail_audit()');await expect(recoveries.decide(s.owner,s.store.id,request.id,input)).rejects.toBeDefined();
    expect(await recoveries.getCase(s.owner,s.store.id,request.id)).toEqual(before);expect((await members.getMembership(s.oldCustomer,s.store.id)).member?.id).toBe(s.member.id);
  }finally{await fixture.query('DROP TRIGGER IF EXISTS t08_fail_audit ON audit_logs');await fixture.query('DROP FUNCTION IF EXISTS t08_fail_audit()');await fixture.end();}
  await recoveries.decide(s.owner,s.store.id,request.id,input);const after=await recoveries.getCase(s.owner,s.store.id,request.id);await migrate(process.env.TEST_ADMIN_DATABASE_URL!);expect(await recoveries.getCase(s.owner,s.store.id,request.id)).toEqual(after);
});

it('数据库拒绝单独批准或任意修改绑定身份，撤销后旧会话RLS不可读移交会员或目标账号核验记录',async()=>{
  const s=await setup();const request=await recoveries.request(s.target,s.store.id,application(s.member.memberNo));const before=await recoveries.getCase(s.owner,s.store.id,request.id);const input=restore(before.activeBinding!.id,request.verificationCode!);const owner=await onboarding.authenticate(s.owner,'merchant');const target=await onboarding.authenticate(s.target,'customer');
  await expect(withPrincipal(connection.db,owner,async tx=>{await tx.execute(sql`SELECT set_config('app.store_id',${s.store.id},true)`);await tx.execute(sql`INSERT INTO member_recovery_events(id,store_id,recovery_id,customer_id,member_id,expected_binding_id,request_id,request_hash,outcome,identity_verified,original_ownership_verified,verification_method,evidence,reason,decided_by,decided_at)
    VALUES(${randomUUID()},${s.store.id},${request.id},${target.userId},${s.member.id},${before.activeBinding!.id},${randomUUID()},'test','restored',true,true,'in_person_documents','真实数据库原子性核验测试依据','不能单独提交恢复决定',${owner.userId},now())`);})).rejects.toMatchObject({cause:{code:'23514'}});
  await expect(connection.pool.query('UPDATE member_bindings SET customer_id=$1',[target.userId])).rejects.toMatchObject({code:'42501'});
  await recoveries.decide(s.owner,s.store.id,request.id,input);const old=await onboarding.authenticate(s.oldCustomer,'customer');await withPrincipal(connection.db,old,async tx=>{expect((await tx.execute(sql`SELECT id FROM members`)).rows).toEqual([]);expect((await tx.execute(sql`SELECT id FROM member_recovery_events`)).rows).toEqual([]);});
  for(const table of ['member_recovery_requests','member_recovery_events','member_bindings','member_contact_versions','member_recovery_field_notes'])await expect(connection.pool.query(`DELETE FROM ${table}`)).rejects.toMatchObject({code:'42501'});
});

it('不同恢复案件并发处理同一原绑定只成功一个，另一个保留待核验而非覆盖继任者',async()=>{
  const s=await setup();const a=await recoveries.request(s.target,s.store.id,application(s.member.memberNo));const other=(await onboarding.loginCustomer(randomUUID())).token;await members.enterStore(other,{requestId:randomUUID(),storeId:s.store.id});const b=await recoveries.request(other,s.store.id,application(s.member.memberNo));const original=await recoveries.getCase(s.owner,s.store.id,a.id);
  const results=await Promise.allSettled([a,b].map(r=>recoveries.decide(s.owner,s.store.id,r.id,restore(original.activeBinding!.id,r.verificationCode!))));expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(results.find(r=>r.status==='rejected')).toMatchObject({reason:{code:'RECOVERY_BINDING_CHANGED'}});
  expect((await recoveries.listOwner(s.owner,s.store.id)).items.map(r=>r.status).sort()).toEqual(['pending','restored']);expect((await recoveries.getCase(s.owner,s.store.id,a.id)).bindings).toHaveLength(2);
});

it('移交一店会员不注销旧账号会话，也不影响该账号在另一店的原会员关系',async()=>{
  const s=await setup();const b=await setup();const otherMember=await members.create(b.owner,b.store.id,{requestId:randomUUID(),displayName:'另一店原会员',phone:'13700000008'});await members.enterStore(s.oldCustomer,{requestId:randomUUID(),storeId:b.store.id});const claim=await members.requestClaim(s.oldCustomer,b.store.id,{requestId:randomUUID(),memberNo:otherMember.memberNo});await members.decideClaim(b.owner,b.store.id,claim.id,{requestId:randomUUID(),outcome:'approved',memberId:otherMember.id,verificationCode:claim.verificationCode!,identityVerified:true,reason:'核对另一门店的原始会员凭据'});
  const request=await recoveries.request(s.target,s.store.id,application(s.member.memberNo));const detail=await recoveries.getCase(s.owner,s.store.id,request.id);await recoveries.decide(s.owner,s.store.id,request.id,restore(detail.activeBinding!.id,request.verificationCode!));
  expect((await members.getMembership(s.oldCustomer,s.store.id)).member).toBeNull();expect((await members.getMembership(s.oldCustomer,b.store.id)).member?.id).toBe(otherMember.id);expect(await onboarding.authenticate(s.oldCustomer,'customer')).toMatchObject({client:'customer'});
});
