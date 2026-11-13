import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { withPrincipal, type Database, type Transaction, type Principal } from '@salon/db';
import { requestMemberRecoveryInput, decideMemberRecoveryInput, type CustomerMemberRecovery, type CustomerMemberRecoveries, type RequestMemberRecoveryInput } from '@salon/contracts';
import { BusinessError, type Onboarding } from './index';
import { encryptContact } from './crypto';
import { hashMemberIdentity, memberPhoneLookup, maskMemberPhone, assertMemberIdentityAvailable } from './member-identity-state';
import { inMerchantStore } from './merchant-store';
import type { DecideMemberRecoveryInput, OwnerMemberRecovery, OwnerMemberRecoveries, RecoveryProgressEvent } from '@salon/contracts';
import { addRecoveryFieldNoteInput, type AddRecoveryFieldNoteInput, type RecoveryFieldNote } from '@salon/contracts';
interface RecoveryRow extends Record<string,unknown> { id:string;store_id:string;customer_id:string;request_hash:string;member_no:string;new_phone_encrypted:string|null;new_phone_lookup:string|null;new_phone_masked:string|null;reason:string;submitted_at:string }
interface EventRow extends Record<string,unknown>{id:string;outcome:'protected'|'restored'|'rejected';reason:string;decided_at:string;request_hash:string;evidence:string;decided_by:string;verification_method:string|null}
interface NoteRow extends Record<string,unknown>{id:string;recovery_id:string;note:string;recorded_by:string;recorded_at:string;request_hash:string}
const noteSummary=(r:NoteRow):RecoveryFieldNote=>({id:r.id,recoveryId:r.recovery_id,note:r.note,recordedBy:r.recorded_by,recordedAt:new Date(r.recorded_at).toISOString()});
const eventSummary=(r:EventRow):RecoveryProgressEvent=>({id:r.id,outcome:r.outcome,reason:r.reason,decidedAt:new Date(r.decided_at).toISOString()});
export class MemberRecovery {
  constructor(private readonly options: { db: Database; onboarding: Onboarding; encryptionKey: string; now?: () => Date }) {}
  private hash(value:unknown):string{return hashMemberIdentity(this.options.encryptionKey,value);}
  private now():string{return (this.options.now?.() || new Date()).toISOString();}
  async addFieldNote(token:string,storeId:string,id:string,raw:AddRecoveryFieldNoteInput):Promise<RecoveryFieldNote>{
    const input=addRecoveryFieldNoteInput.parse(raw);const hash=this.hash({id,...input});return inMerchantStore(this.options,token,storeId,false,async(tx,actor)=>{
      const previous=await tx.execute<NoteRow>(sql`SELECT * FROM member_recovery_field_notes WHERE store_id=${storeId} AND request_id=${input.requestId}`);
      if(previous.rows[0]){if(previous.rows[0].request_hash!==hash)throw new BusinessError('IDEMPOTENCY_CONFLICT','请求编号已用于不同的现场线索',409);return noteSummary(previous.rows[0]);}
      if(input.verificationCode!==this.code({id}))throw new BusinessError('RECOVERY_CODE_MISMATCH','请核对顾客本次恢复编号与核验码',409);
      const noteId=randomUUID();const at=this.now();
      try{await tx.execute(sql`INSERT INTO member_recovery_field_notes(id,store_id,recovery_id,request_id,request_hash,note,recorded_by,recorded_at) VALUES(${noteId},${storeId},${id},${input.requestId},${hash},${input.note},${actor.userId},${at})`);}
      catch(err){const code=(err as {cause?:{code?:string}}).cause?.code;if(code==='23503')throw new BusinessError('RECOVERY_NOT_FOUND','恢复申请不存在或不属于本店',404);if(code==='23505')throw new BusinessError('IDEMPOTENCY_CONFLICT','请求编号已用于其他现场线索',409);throw err;}
      await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${storeId},${actor.userId},'member.recovery_field_note',${id})`);
      return {id:noteId,recoveryId:id,note:input.note,recordedBy:actor.userId,recordedAt:at};
    });
  }
  private async events(tx:Transaction,storeId:string,id:string):Promise<EventRow[]>{return (await tx.execute<EventRow>(sql`SELECT * FROM member_recovery_events WHERE store_id=${storeId} AND recovery_id=${id} ORDER BY (outcome='protected') DESC,decided_at,id`)).rows;}
  async decide(token:string,storeId:string,id:string,raw:DecideMemberRecoveryInput):Promise<RecoveryProgressEvent>{
    const input=decideMemberRecoveryInput.parse(raw);const hash=this.hash({id,...input});return inMerchantStore({...this.options,concealStore:true},token,storeId,true,async(tx,actor)=>{
      const row=await this.row(tx,storeId,id);const previous=await tx.execute<EventRow>(sql`SELECT * FROM member_recovery_events WHERE store_id=${storeId} AND request_id=${input.requestId}`);
      if(previous.rows[0]){if(previous.rows[0].request_hash!==hash)throw new BusinessError('IDEMPOTENCY_CONFLICT','请求编号已用于不同的恢复核验',409);return eventSummary(previous.rows[0]);}
      const events=await this.events(tx,storeId,id);if(events.some(e=>e.outcome!=='protected'))throw new BusinessError('RECOVERY_ALREADY_DECIDED','恢复案件已处理，请查询原决定',409);
      const current=await this.detail(tx,row);const binding=current.activeBinding;
      if(input.outcome!=='restored'){
        if((binding?.id || null)!==input.expectedBindingId)throw new BusinessError('RECOVERY_BINDING_CHANGED','原绑定已变化，请刷新并重新核验',409);
        const hold=await tx.execute(sql`SELECT id FROM member_identity_holds WHERE store_id=${storeId} AND recovery_id=${id} AND released_at IS NULL`);
        if(input.outcome==='protected'){
          if(!current.member || !binding)throw new BusinessError('MEMBER_NOT_BOUND','没有可保护的原有效绑定，请核对原会员',409);
          if(events.some(e=>e.outcome==='protected'))throw new BusinessError('RECOVERY_ALREADY_PROTECTED','本案已处于争议保护，请补充核验资料',409);
          await assertMemberIdentityAvailable(tx,storeId,current.member.id,id);
        }else if(hold.rows.length && !input.originalOwnershipVerified)throw new BusinessError('PROTECTION_REQUIRES_VERIFICATION','证据不足不能解除保护；请核实恢复或维持原归属并留充分依据',409);
        const eventId=randomUUID();const at=this.now();
        await tx.execute(sql`INSERT INTO member_recovery_events(id,store_id,recovery_id,customer_id,member_id,expected_binding_id,request_id,request_hash,outcome,identity_verified,original_ownership_verified,verification_method,evidence,reason,decided_by,decided_at)
          VALUES(${eventId},${storeId},${id},${row.customer_id},${current.member?.id || null},${binding?.id || null},${input.requestId},${hash},${input.outcome},false,${input.outcome==='rejected' && input.originalOwnershipVerified},NULL,${input.outcome==='rejected'?input.evidence:''},${input.reason},${actor.userId},${at})`);
        if(input.outcome==='protected')await tx.execute(sql`INSERT INTO member_identity_holds(id,store_id,member_id,recovery_id,protected_event_id,protected_at) VALUES(${randomUUID()},${storeId},${current.member!.id},${id},${eventId},${at})`);
        else await tx.execute(sql`UPDATE member_identity_holds SET released_at=${at},release_event_id=${eventId} WHERE store_id=${storeId} AND recovery_id=${id} AND released_at IS NULL`);
        await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${storeId},${actor.userId},${input.outcome==='protected'?'member.identity_protected':'member.recovery_rejected'},${id})`);
        return {id:eventId,outcome:input.outcome,reason:input.reason,decidedAt:at};
      }
      if(!current.member || !binding)throw new BusinessError('MEMBER_NOT_BOUND','没有可恢复的原有效绑定，请先核对原会员档案',409);
      if(binding.id!==input.expectedBindingId)throw new BusinessError('RECOVERY_BINDING_CHANGED','原绑定已变化，请刷新并重新核验',409);
      await assertMemberIdentityAvailable(tx,storeId,current.member.id,id);
      if(input.verificationCode!==this.code(row))throw new BusinessError('RECOVERY_CODE_MISMATCH','恢复核验码与目标账号本次申请不一致',409);
      const occupied=await tx.execute(sql`SELECT id FROM member_bindings WHERE store_id=${storeId} AND customer_id=${row.customer_id} AND member_id<>${current.member.id} AND revoked_at IS NULL`);
      if(occupied.rows.length)throw new BusinessError('TARGET_ALREADY_BOUND','目标账号已绑定本店其他会员，不能覆盖或合并',409);
      const contact=await tx.execute<{phone_lookup:string|null}>(sql`SELECT phone_lookup FROM member_current_profiles WHERE store_id=${storeId} AND id=${current.member.id}`);
      if(binding.customerId===row.customer_id && (!row.new_phone_lookup || row.new_phone_lookup===contact.rows[0].phone_lookup))throw new BusinessError('NO_RECOVERY_CHANGE','当前账号及联系方式未变化，无需换绑',409);
      const eventId=randomUUID();const at=this.now();
      await tx.execute(sql`INSERT INTO member_recovery_events(id,store_id,recovery_id,customer_id,member_id,expected_binding_id,request_id,request_hash,outcome,identity_verified,original_ownership_verified,verification_method,evidence,reason,decided_by,decided_at)
        VALUES(${eventId},${storeId},${id},${row.customer_id},${current.member.id},${binding.id},${input.requestId},${hash},'restored',true,true,${input.verificationMethod},${input.evidence},${input.reason},${actor.userId},${at})`);
      const revoked=await tx.execute(sql`UPDATE member_bindings SET revoked_at=${at},revoked_by=${actor.userId},revocation_decision_id=${eventId},revocation_reason=${input.reason} WHERE store_id=${storeId} AND id=${binding.id} AND revoked_at IS NULL`);
      if(revoked.rowCount!==1)throw new BusinessError('RECOVERY_BINDING_CHANGED','原绑定已变化，请刷新并重新核验',409);
      await tx.execute(sql`UPDATE member_identity_holds SET released_at=${at},release_event_id=${eventId} WHERE store_id=${storeId} AND recovery_id=${id} AND released_at IS NULL`);
      if(row.new_phone_lookup)await tx.execute(sql`INSERT INTO member_contact_versions(store_id,member_id,version,recovery_id,recovery_event_id,phone_encrypted,phone_lookup,phone_masked,recorded_at)
        SELECT ${storeId},${current.member.id},COALESCE(max(version),0)+1,${id},${eventId},${row.new_phone_encrypted},${row.new_phone_lookup},${row.new_phone_masked},${at} FROM member_contact_versions WHERE store_id=${storeId} AND member_id=${current.member.id}`);
      await tx.execute(sql`INSERT INTO member_bindings(id,store_id,member_id,customer_id,parent_binding_id,recovery_decision_id) VALUES(${randomUUID()},${storeId},${current.member.id},${row.customer_id},${binding.id},${eventId})`);
      await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${storeId},${actor.userId},'member.recovery_restored',${id})`);
      return {id:eventId,outcome:'restored',reason:input.reason,decidedAt:at};
    });
  }
  private async row(tx:Transaction,storeId:string,id:string):Promise<RecoveryRow>{const result=await tx.execute<RecoveryRow>(sql`SELECT * FROM member_recovery_requests WHERE store_id=${storeId} AND id=${id}`);if(!result.rows[0])throw new BusinessError('RECOVERY_NOT_FOUND','恢复申请不存在或无权访问',404);return result.rows[0];}
  private async detail(tx:Transaction,row:RecoveryRow):Promise<OwnerMemberRecovery>{
    const storeId=row.store_id;const memberResult=await tx.execute<{id:string;member_no:string;display_name:string;phone_masked:string|null;created_at:string}>(sql`SELECT * FROM member_current_profiles WHERE store_id=${storeId} AND member_no=${row.member_no}`);const m=memberResult.rows[0];
    const bindings:OwnerMemberRecovery['bindings']=[];const contacts:OwnerMemberRecovery['contacts']=[];let holdActive=false;
    if(m){
      const history=await tx.execute<{id:string;customer_id:string;bound_at:string;parent_binding_id:string|null;revoked_at:string|null;revoked_by:string|null;revocation_reason:string|null}>(sql`SELECT b.*,COALESCE(d.decided_at,e.decided_at) AS bound_at FROM member_bindings b
        LEFT JOIN member_claim_decisions d ON d.store_id=b.store_id AND d.id=b.decision_id LEFT JOIN member_recovery_events e ON e.store_id=b.store_id AND e.id=b.recovery_decision_id WHERE b.store_id=${storeId} AND b.member_id=${m.id} ORDER BY COALESCE(d.decided_at,e.decided_at),b.id`);
      for(const b of history.rows)bindings.push({id:b.id,customerId:b.customer_id,boundAt:new Date(b.bound_at).toISOString(),parentBindingId:b.parent_binding_id,revokedAt:b.revoked_at?new Date(b.revoked_at).toISOString():null,revokedBy:b.revoked_by,revocationReason:b.revocation_reason});
      const original=await tx.execute<{phone_masked:string|null;created_at:string}>(sql`SELECT phone_masked,created_at FROM members WHERE store_id=${storeId} AND id=${m.id}`);
      contacts.push({version:0,phoneMasked:original.rows[0].phone_masked,recordedAt:new Date(original.rows[0].created_at).toISOString(),recoveryId:null});
      const versions=await tx.execute<{version:number;phone_masked:string;recorded_at:string;recovery_id:string}>(sql`SELECT * FROM member_contact_versions WHERE store_id=${storeId} AND member_id=${m.id} ORDER BY version`);
      contacts.push(...versions.rows.map(v=>({version:v.version,phoneMasked:v.phone_masked,recordedAt:new Date(v.recorded_at).toISOString(),recoveryId:v.recovery_id})));
      holdActive=(await tx.execute(sql`SELECT id FROM member_identity_holds WHERE store_id=${storeId} AND member_id=${m.id} AND released_at IS NULL`)).rows.length>0;
    }
    const events=await this.events(tx,storeId,row.id);const summary=await this.summary(tx,row);const {verificationCode:ignored,...base}=summary;void ignored;
    const notes=await tx.execute<NoteRow>(sql`SELECT * FROM member_recovery_field_notes WHERE store_id=${storeId} AND recovery_id=${row.id} ORDER BY recorded_at,id`);
    return {...base,customerId:row.customer_id,member:m?{id:m.id,storeId,memberNo:m.member_no,displayName:m.display_name,phoneMasked:m.phone_masked}:null,bindings,activeBinding:bindings.find(b=>!b.revokedAt) || null,contacts,holdActive,notes:notes.rows.map(noteSummary),events:events.map(e=>({...eventSummary(e),evidence:e.evidence,decidedBy:e.decided_by,verificationMethod:e.verification_method}))};
  }
  async getCase(token:string,storeId:string,id:string):Promise<OwnerMemberRecovery>{return inMerchantStore({...this.options,concealStore:true},token,storeId,true,async tx=>this.detail(tx,await this.row(tx,storeId,id)));}
  async listOwner(token:string,storeId:string):Promise<OwnerMemberRecoveries>{return inMerchantStore({...this.options,concealStore:true},token,storeId,true,async tx=>{
    const result=await tx.execute<RecoveryRow>(sql`SELECT r.* FROM member_recovery_requests r LEFT JOIN member_recovery_events e ON e.store_id=r.store_id AND e.recovery_id=r.id AND e.outcome IN ('restored','rejected') WHERE r.store_id=${storeId} ORDER BY (e.id IS NULL) DESC,r.submitted_at DESC,r.id LIMIT 101`);
    const items=[];for(const row of result.rows.slice(0,100))items.push(await this.detail(tx,row));return {items,limit:100,hasMore:result.rows.length>100};
  });}
  private code(row:Pick<RecoveryRow,'id'>):string{return this.hash({purpose:'member-recovery-code',id:row.id}).slice(0,8).toUpperCase();}
  private async customer<T>(token:string,storeId:string,fn:(tx:Transaction,actor:Principal)=>Promise<T>):Promise<T>{
    const actor=await this.options.onboarding.authenticate(token,'customer');return withPrincipal(this.options.db,actor,async tx=>{
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${actor.userId},3)),pg_advisory_xact_lock(hashtextextended(${storeId},2))`);return fn(tx,actor);
    });
  }
  private async summary(tx:Transaction,row:RecoveryRow):Promise<CustomerMemberRecovery>{const events=await this.events(tx,row.store_id,row.id);const terminal=events.find(e=>e.outcome!=='protected');return {id:row.id,storeId:row.store_id,memberNo:row.member_no,newPhoneMasked:row.new_phone_masked,reason:row.reason,submittedAt:new Date(row.submitted_at).toISOString(),status:terminal?.outcome || (events.length?'protected':'pending'),verificationCode:terminal?null:this.code(row),events:events.map(eventSummary)};}
  async request(token:string,storeId:string,raw:RequestMemberRecoveryInput):Promise<CustomerMemberRecovery>{
    const input=requestMemberRecoveryInput.parse(raw);const hash=this.hash({storeId,...input});return this.customer(token,storeId,async(tx,actor)=>{
      const previous=await tx.execute<RecoveryRow>(sql`SELECT * FROM member_recovery_requests WHERE customer_id=${actor.userId} AND request_id=${input.requestId}`);
      if(previous.rows[0]){if(previous.rows[0].request_hash!==hash)throw new BusinessError('IDEMPOTENCY_CONFLICT','请求编号已用于不同的恢复申请',409);return this.summary(tx,previous.rows[0]);}
      const entered=await tx.execute(sql`SELECT user_id FROM customer_profiles WHERE user_id=${actor.userId} AND current_store_id=${storeId}`);
      if(!entered.rows.length)throw new BusinessError('STORE_NOT_ENTERED','请先进入目标门店再提交恢复申请',409);
      const pending=await tx.execute(sql`SELECT r.id FROM member_recovery_requests r WHERE r.store_id=${storeId} AND r.customer_id=${actor.userId} AND NOT EXISTS(SELECT 1 FROM member_recovery_events e WHERE e.store_id=r.store_id AND e.recovery_id=r.id AND e.outcome IN ('restored','rejected'))`);
      if(pending.rows.length)throw new BusinessError('RECOVERY_PENDING_EXISTS','已有恢复申请，请查询本人进展',409);
      const id=randomUUID();const phone=input.newPhone;
      await tx.execute(sql`INSERT INTO member_recovery_requests(id,store_id,customer_id,request_id,request_hash,member_no,new_phone_encrypted,new_phone_lookup,new_phone_masked,reason,submitted_at)
        VALUES(${id},${storeId},${actor.userId},${input.requestId},${hash},${input.memberNo},${phone?encryptContact(phone,this.options.encryptionKey):null},${phone?memberPhoneLookup(this.options.encryptionKey,storeId,phone):null},${phone?maskMemberPhone(phone):null},${input.reason},${this.now()})`);
      await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${storeId},${actor.userId},'member.recovery_requested',${id})`);
      const result=await tx.execute<RecoveryRow>(sql`SELECT * FROM member_recovery_requests WHERE id=${id}`);return this.summary(tx,result.rows[0]);
    });
  }
  async listCustomer(token:string,storeId:string):Promise<CustomerMemberRecoveries>{return this.customer(token,storeId,async(tx,actor)=>{
    const result=await tx.execute<RecoveryRow>(sql`SELECT * FROM member_recovery_requests WHERE store_id=${storeId} AND customer_id=${actor.userId} ORDER BY submitted_at DESC,id LIMIT 101`);
    return {items:await Promise.all(result.rows.slice(0,100).map(row=>this.summary(tx,row))),limit:100,hasMore:result.rows.length>100};
  });}
}
