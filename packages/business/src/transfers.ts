import {createDecipheriv,randomUUID} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {withPrincipal,type Database,type Principal,type Transaction} from '@salon/db';
import {transferQuoteInput,completeTransferInput,subjectChangeInput,acceptSubjectLotInput,type TransferQuote,type TransferList,type SubjectHandover,type StoreSubject} from '@salon/contracts';
import {BusinessError,type Onboarding} from './index';
import {inMerchantStore} from './merchant-store';
import {digest,encryptContact} from './crypto';

export function transferError(error:unknown):BusinessError|undefined {
 const e=error as {code?:string;message?:string;cause?:{code?:string;message?:string}},v=e?.cause||e;
 if(v?.code!=='P0028')return;
 const code=v.message||'',messages:Record<string,string>={TRANSFER_NOT_FOUND:'权益、会员或交接记录不存在或无权访问',TRANSFER_FORBIDDEN:'仅平台管理员可核验经营主体交接',TRANSFER_REQUEST_CONFLICT:'原请求编号已用于不同转让或交接资料',TRANSFER_CHANGED:'权益、归属、账户或经营主体已变化，请重新预览核对',TRANSFER_IDENTITY_PROTECTED:'双方会员存在归属争议保护，请先核验原案件',TRANSFER_BUSY:'目标存在待确认消费、补款冻结或退款占用，请先处理原单',TRANSFER_EMPTY:'该批次或次卡已无可转让的剩余权益',TRANSFER_LIMIT:'转入后已知本金与待付预占超过本店3000元上限',TRANSFER_SUBJECT_UNVERIFIED:'原权益尚未核验当前经营主体的承接，请先办理交接',TRANSFER_INVALID:'请完整核验双方身份、同意与通知依据',SUBJECT_HANDOVER_REQUIRED:'经营主体变更须由平台核验交接，请使用主体交接入口',TRANSFER_MANUAL_REQUIRED:'原权益已转让，请通过投诉与退款案件人工核实权利人、原约定及收款路径，不自动恢复或原路退付'};
 return new BusinessError(code,messages[code]||'请核实转让与主体交接资料',code==='TRANSFER_FORBIDDEN'?403:code==='TRANSFER_NOT_FOUND'?404:409);
}
type Client='owner'|'platform'|'customer';
export class BenefitTransfers {
 constructor(private readonly options:{db:Database;onboarding:Onboarding;encryptionKey:string}){}
 private decrypt<T>(cipher:string):T {const [,iv,tag,data]=cipher.split(':'),d=createDecipheriv('aes-256-gcm',Buffer.from(this.options.encryptionKey,'hex'),Buffer.from(iv,'hex'));d.setAuthTag(Buffer.from(tag,'hex'));return JSON.parse(Buffer.concat([d.update(Buffer.from(data,'hex')),d.final()]).toString('utf8')) as T;}
 private async scope<T>(token:string,s:string,client:Client,fn:(tx:Transaction,a:Principal)=>Promise<T>):Promise<T>{try{
  if(client==='owner')return await inMerchantStore({...this.options,concealStore:true},token,s,true,fn);
  const a=await this.options.onboarding.authenticate(token,client);
  if(client==='platform'&&a.platformRole!=='admin')throw new BusinessError('FORBIDDEN','仅平台管理员可核验经营主体交接',403);
  return await withPrincipal(this.options.db,a,async tx=>{await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${s},2)),set_config('app.store_id',${s},true)`);if(client==='platform'&&!(await tx.execute(sql`SELECT id FROM stores WHERE id=${s}`)).rows.length)throw new BusinessError('STORE_NOT_FOUND','门店不存在',404);return fn(tx,a);});
 }catch(e){throw transferError(e)||e;}}
 private offset(v:number){if(!Number.isInteger(v)||v<0||v>10000)throw new BusinessError('INVALID_OFFSET','请核实列表页码',400);}
 private async readTransfers(tx:Transaction,s:string,customer:boolean,offset=0):Promise<TransferList>{
  const rows=(await tx.execute<{id:string;lot_id:string;from_member_id:string;quote:TransferQuote;evidence_encrypted:string;created_at:string;direction:'in'|'out'|'store'}>(sql`SELECT t.*,CASE WHEN current_setting('app.client',true)<>'customer' THEN 'store' WHEN EXISTS(SELECT 1 FROM member_bindings b WHERE b.store_id=t.store_id AND b.member_id=t.from_member_id AND b.customer_id=nullif(current_setting('app.user_id',true),'')::uuid AND b.revoked_at IS NULL) THEN 'out' ELSE 'in' END AS direction FROM benefit_transfers t WHERE store_id=${s} ORDER BY created_at DESC,id DESC LIMIT 51 OFFSET ${offset}`)).rows;
  return {items:rows.slice(0,50).map(r=>({id:r.id,lotId:r.lot_id,direction:r.direction,createdAt:new Date(r.created_at).toISOString(),quote:customer?null:r.quote,principalFen:r.quote.principalFen,bonusFen:r.quote.bonusFen,unknownFen:r.quote.unknownFen,uses:r.quote.uses,...customer?{}:this.decrypt<{identityEvidence:string;consentEvidence:string;noticeEvidence:string}>(r.evidence_encrypted)})),offset,hasMore:rows.length>50};
 }
 async list(token:string,s:string,client:'owner'|'customer',offset=0){this.offset(offset);return this.scope(token,s,client,tx=>this.readTransfers(tx,s,client==='customer',offset));}
 quote(token:string,s:string,raw:unknown){const b=transferQuoteInput.parse(raw);return this.scope(token,s,'owner',async tx=>(await tx.execute<{q:TransferQuote}>(sql`SELECT salon_transfer_quote(${s},${b.lotId},${b.toMemberId}) AS q`)).rows[0].q);}
 complete(token:string,s:string,raw:unknown){const b=completeTransferInput.parse(raw);return this.scope(token,s,'owner',async(tx,a)=>{const {identityEvidence,consentEvidence,noticeEvidence,...fields}=b,body={...fields,requestHash:digest(JSON.stringify({actor:a.userId,b})),encrypted:encryptContact(JSON.stringify({identityEvidence,consentEvidence,noticeEvidence}),this.options.encryptionKey)};const id=(await tx.execute<{id:string}>(sql`SELECT salon_complete_transfer(${s},${JSON.stringify(body)}::jsonb) AS id`)).rows[0].id;return {id,...await this.readTransfers(tx,s,false)};});}
 private async readSubjects(tx:Transaction,s:string,offset=0):Promise<SubjectHandover>{
  const current=(await tx.execute<{details:StoreSubject|null}>(sql`SELECT salon_handover_current(${s}) AS details`)).rows[0].details;
  const rows=(await tx.execute<{id:string;from_version:number;to_version:number;original:StoreSubject;current_subject:StoreSubject;receiving_entity:string;debt_bearer:string;evidence_encrypted:string;created_at:string}>(sql`SELECT * FROM subject_changes WHERE store_id=${s} ORDER BY to_version DESC LIMIT 51 OFFSET ${offset}`)).rows;
  const acceptances=(await tx.execute<{id:string;change_id:string;lot_id:string;member_id:string;subject_version:number;created_at:string;evidence_encrypted:string}>(sql`SELECT * FROM subject_lot_acceptances WHERE store_id=${s} ORDER BY created_at DESC,id DESC LIMIT 51 OFFSET ${offset}`)).rows;
  return {current,changes:rows.slice(0,50).map(r=>({id:r.id,fromVersion:r.from_version,toVersion:r.to_version,original:r.original,current:r.current_subject,receivingEntity:r.receiving_entity,debtBearer:r.debt_bearer,createdAt:new Date(r.created_at).toISOString(),...this.decrypt<{verificationEvidence:string;noticePlan:string;refundArrangement:string}>(r.evidence_encrypted)})),acceptances:acceptances.slice(0,50).map(r=>({id:r.id,changeId:r.change_id,lotId:r.lot_id,memberId:r.member_id,subjectVersion:r.subject_version,createdAt:new Date(r.created_at).toISOString(),...this.decrypt<{consentEvidence:string;noticeEvidence:string;debtEvidence:string}>(r.evidence_encrypted)})),hasMore:rows.length>50||acceptances.length>50,offset};
 }
 subjects(token:string,s:string,client:'owner'|'platform',offset=0){this.offset(offset);return this.scope(token,s,client,tx=>this.readSubjects(tx,s,offset));}
 publishSubject(token:string,s:string,raw:unknown){const b=subjectChangeInput.parse(raw);return this.scope(token,s,'platform',async(tx,a)=>{const {verificationEvidence,noticePlan,refundArrangement,...fields}=b,body={...fields,requestHash:digest(JSON.stringify({actor:a.userId,b})),encrypted:encryptContact(JSON.stringify({verificationEvidence,noticePlan,refundArrangement}),this.options.encryptionKey)};const id=(await tx.execute<{id:string}>(sql`SELECT salon_subject_handover(${s},${JSON.stringify(body)}::jsonb) AS id`)).rows[0].id;return {id,...await this.readSubjects(tx,s)};});}
 acceptSubject(token:string,s:string,raw:unknown){const b=acceptSubjectLotInput.parse(raw);return this.scope(token,s,'platform',async(tx,a)=>{const {consentEvidence,noticeEvidence,debtEvidence,...fields}=b,body={...fields,requestHash:digest(JSON.stringify({actor:a.userId,b})),encrypted:encryptContact(JSON.stringify({consentEvidence,noticeEvidence,debtEvidence}),this.options.encryptionKey)};const id=(await tx.execute<{id:string}>(sql`SELECT salon_accept_subject_lot(${s},${JSON.stringify(body)}::jsonb) AS id`)).rows[0].id;return {id,...await this.readSubjects(tx,s)};});}
 subjectTarget(token:string,s:string,id:string){return this.scope(token,s,'platform',async tx=>{
  const r=(await tx.execute<{target:{lotId:string;memberId:string;memberName:string;memberNo:string;accountVersion:number;principalFen:string;bonusFen:string;unknownFen:string;uses:number}|null}>(sql`SELECT salon_handover_target(${s},${id}) AS target`)).rows[0].target;
  if(!r)throw new BusinessError('TRANSFER_NOT_FOUND','权益不存在或无权访问',404);return r;
 });}
 async customerSubjects(token:string,s:string){return this.scope(token,s,'customer',async(tx,a)=>{
  const rows=(await tx.execute<{lot_id:string;subject_version:number;created_at:string}>(sql`SELECT lot_id,subject_version,created_at FROM subject_lot_acceptances WHERE store_id=${s} ORDER BY created_at DESC,id DESC LIMIT 100`)).rows;
  await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${s},${a.userId},'subject.acceptance_viewed',${s})`);
  return {items:rows.map(r=>({lotId:r.lot_id,subjectVersion:r.subject_version,createdAt:new Date(r.created_at).toISOString()}))};
 });}
}
