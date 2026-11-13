import {randomUUID} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {withPrincipal,type Database} from '@salon/db';
import {createBenefitRefundInput,completeBenefitRefundInput,cancelBenefitRefundInput,type CreateBenefitRefundInput,type CompleteBenefitRefundInput,type CancelBenefitRefundInput,type BenefitRefundSnapshot,type BenefitRefundPart,type StoredValueSnapshot} from '@salon/contracts';
import {BusinessError,type Onboarding} from './index';
import {inMerchantStore} from './merchant-store';
import {assertMemberIdentityAvailable} from './member-identity-state';
import {digest} from './crypto';
import {readBenefitRefunds} from './benefit-refund-records';
export class BenefitRefunds {
 constructor(private readonly options:{db:Database;onboarding:Onboarding}){}
 async create(token:string,s:string,receiptId:string,raw:CreateBenefitRefundInput){const input=createBenefitRefundInput.parse(raw);return inMerchantStore({...this.options,concealStore:true},token,s,true,async(tx,actor)=>{
  const hash=digest(JSON.stringify({actor:actor.userId,receiptId,...input})),old=(await tx.execute<{id:string;request_hash:string}>(sql`SELECT id,request_hash FROM benefit_refund_requests WHERE store_id=${s} AND request_id=${input.requestId}`)).rows[0];
  if(old){if(old.request_hash!==hash)throw new BusinessError('IDEMPOTENCY_CONFLICT','请求编号已用于不同的权益恢复',409);return (await readBenefitRefunds(tx,s,undefined,old.id)).items[0];}
  const source=(await tx.execute<{member_id:string;benefit_kind:string;subject_version:number;snapshot:StoredValueSnapshot}>(sql`SELECT p.member_id,p.benefit_kind,p.subject_version,p.snapshot FROM stored_value_receipts r JOIN stored_value_plans p ON p.store_id=r.store_id AND p.id=r.id WHERE r.store_id=${s} AND r.id=${receiptId}`)).rows[0];
  if(!source||source.benefit_kind!==input.kind)throw new BusinessError('BENEFIT_RECEIPT_NOT_FOUND','本店对应类型的原消费凭证不存在',404);
  await assertMemberIdentityAvailable(tx,s,source.member_id);
  const version=(await tx.execute<{version:number}>(sql`SELECT max(version)::integer AS version FROM store_subject_versions WHERE store_id=${s}`)).rows[0].version;if(version!==source.subject_version)throw new BusinessError('BENEFIT_REFUND_CHANGED','经营主体已变化，须核验原权益交接后处理',409);
  const pending=(await tx.execute(sql`SELECT f.id FROM benefit_refund_requests f WHERE f.store_id=${s} AND f.receipt_id=${receiptId} AND NOT EXISTS(SELECT 1 FROM benefit_refund_results r WHERE r.store_id=f.store_id AND r.id=f.id)`)).rows[0];if(pending)throw new BusinessError('BENEFIT_REFUND_IN_PROGRESS','此消费有待处理恢复单，请先处理或取消原单',409);
  const parts:BenefitRefundPart[]=[];
  if(input.kind==='stored_value'){
   const rows=(await tx.execute<{id:string;lot_id:string;line_number:number;start:string;end:string;principal_fen:string;bonus_fen:string}>(sql`SELECT a.id,a.lot_id,a.line_number,lower(part.r)::text AS start,upper(part.r)::text AS end,l.principal_fen,l.bonus_fen FROM benefit_allocations a JOIN benefit_lots l ON l.store_id=a.store_id AND l.id=a.lot_id CROSS JOIN LATERAL unnest(int8multirange(int8range(a.start_fen,a.end_fen,'[)'))-COALESCE((SELECT range_agg(int8range(b.start_fen,b.end_fen,'[)')) FROM benefit_restoration_parts b WHERE b.store_id=a.store_id AND b.allocation_id=a.id),'{}'::int8multirange)) AS part(r) WHERE a.store_id=${s} AND a.settlement_id=${receiptId} ORDER BY a.line_number,l.issued_at,l.id,a.start_fen,a.id,lower(part.r)`)).rows;
   let due=BigInt(input.amountFen);for(const r of rows){if(!due)break;const start=BigInt(r.start),length=BigInt(r.end)-start,take=due<length?due:length,end=start+take,P=BigInt(r.principal_fen),T=P+BigInt(r.bonus_fen),principal=end*P/T-start*P/T;parts.push({allocationId:r.id,lotId:r.lot_id,lineNumber:r.line_number,startFen:start.toString(),endFen:end.toString(),principalFen:principal.toString(),bonusFen:(take-principal).toString()});due-=take;}
   if(due>0n)throw new BusinessError('BENEFIT_REFUND_EXCEEDS','恢复金额超过该原消费尚未恢复金额',409);
  }else{
   const rows=(await tx.execute<{id:string;card_id:string;ordinal:number;principal_fen:string}>(sql`SELECT * FROM punch_card_claims WHERE store_id=${s} AND receipt_id=${receiptId} AND reversal_id IS NULL AND restoration_id IS NULL ORDER BY ordinal LIMIT ${input.uses}`)).rows;
   if(rows.length!==input.uses)throw new BusinessError('BENEFIT_REFUND_EXCEEDS','恢复次数超过原核销尚未恢复次数',409);
   for(const r of rows)parts.push({claimId:r.id,lotId:r.card_id,ordinal:r.ordinal,principalFen:r.principal_fen,bonusFen:'0'});
  }
  const binding=(await tx.execute<{id:string|null}>(sql`SELECT salon_purchase_binding_id(${s},${source.member_id}) AS id`)).rows[0].id;
  const snapshot:BenefitRefundSnapshot={kind:input.kind,receiptId,memberId:source.member_id,memberName:source.snapshot.member.name,memberNo:source.snapshot.member.number,storeName:source.snapshot.subject.storeName,bindingId:binding,subjectVersion:source.subject_version,principalFen:parts.reduce((n,p)=>n+BigInt(p.principalFen),0n).toString(),bonusFen:parts.reduce((n,p)=>n+BigInt(p.bonusFen),0n).toString(),uses:input.kind==='punch_card'?input.uses:0,parts,reason:input.reason,evidence:input.evidence};
  const id=randomUUID();await tx.execute(sql`INSERT INTO benefit_refund_requests VALUES(${id},${s},${receiptId},${source.member_id},${JSON.stringify(snapshot)}::jsonb,${digest(JSON.stringify(snapshot))},${input.requestId},${hash},${actor.userId},statement_timestamp())`);await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${s},${actor.userId},'benefit_refund.created',${id})`);return (await readBenefitRefunds(tx,s,undefined,id)).items[0];
 });}
 private fail(e:unknown):never{const error=e as {cause?:{message?:string};message?:string},code=error.cause?.message||error.message||'';const messages:Record<string,string>={BENEFIT_REFUND_NOT_FOUND:'恢复单不存在或无权访问',BENEFIT_REFUND_CLOSED:'此恢复单已处理，请查原记录',BENEFIT_REFUND_CHANGED:'原可恢复明细、归属或主体已变化，请取消原单并重新核验',MEMBER_IDENTITY_PROTECTED:'会员存在争议保护，核验完成前不能恢复权益',IDEMPOTENCY_CONFLICT:'请求编号已用于不同的权益恢复'};if(messages[code])throw new BusinessError(code,messages[code],code==='BENEFIT_REFUND_NOT_FOUND'?404:409);throw e;}
 async complete(token:string,s:string,id:string,raw:CompleteBenefitRefundInput){const input=completeBenefitRefundInput.parse(raw);try{return await inMerchantStore({...this.options,concealStore:true},token,s,true,async(tx,actor)=>{await tx.execute(sql`SELECT salon_finish_benefit_refund(${s},${id},${input.requestId},${digest(JSON.stringify({actor:actor.userId,id,...input}))},${input.snapshotHash},'completed','')`);return (await readBenefitRefunds(tx,s,undefined,id)).items[0];});}catch(e){this.fail(e);}}
 async cancel(token:string,s:string,id:string,raw:CancelBenefitRefundInput){const input=cancelBenefitRefundInput.parse(raw);try{return await inMerchantStore({...this.options,concealStore:true},token,s,true,async(tx,actor)=>{await tx.execute(sql`SELECT salon_finish_benefit_refund(${s},${id},${input.requestId},${digest(JSON.stringify({actor:actor.userId,id,...input}))},'','cancelled',${input.reason})`);return (await readBenefitRefunds(tx,s,undefined,id)).items[0];});}catch(e){this.fail(e);}}
 async list(token:string,s:string){return inMerchantStore({...this.options,concealStore:true},token,s,true,tx=>readBenefitRefunds(tx,s));}
 async get(token:string,s:string,id:string){return inMerchantStore({...this.options,concealStore:true},token,s,true,async tx=>{const r=(await readBenefitRefunds(tx,s,undefined,id)).items[0];if(!r)throw new BusinessError('BENEFIT_REFUND_NOT_FOUND','恢复单不存在或无权访问',404);return r;});}
 async customerGet(token:string,s:string,id:string){const actor=await this.options.onboarding.authenticate(token,'customer');return withPrincipal(this.options.db,actor,async tx=>{await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${s},2)),set_config('app.store_id',${s},true)`);const r=(await readBenefitRefunds(tx,s,undefined,id)).items[0];if(!r)throw new BusinessError('BENEFIT_REFUND_NOT_FOUND','恢复单不存在或无权访问',404);return r;});}
}
