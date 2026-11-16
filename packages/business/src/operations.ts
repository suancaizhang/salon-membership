import {randomUUID} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {withPrincipal,type Database,type Principal,type Transaction} from '@salon/db';
import {operationInput,type StorePolicy,type OperationNotice,type FinancialExport} from '@salon/contracts';
import {BusinessError,type Onboarding} from './index';
import {inMerchantStore} from './merchant-store';
import {digest} from './crypto';
export function operationError(error:unknown):BusinessError|undefined{
 const e=error as {code?:string;cause?:{code?:string}};
 if(e?.code==='P0025'||e?.cause?.code==='P0025')return new BusinessError('OPERATION_BLOCKED','当前门店模式不允许此操作。履约新单须关联本店既有权益；停业或风险限制下请通过退款、查账和导出处理。',409);
}
export class StoreOperations{
 constructor(private readonly options:{db:Database;onboarding:Onboarding}){}
 private async admin<T>(token:string,s:string,fn:(tx:Transaction,a:Principal)=>Promise<T>){const a=await this.options.onboarding.authenticate(token,'platform');if(a.platformRole!=='admin')throw new BusinessError('FORBIDDEN','仅平台管理员可核验经营状态',403);return withPrincipal(this.options.db,a,async tx=>{await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${s},2))`);if(!(await tx.execute(sql`SELECT id FROM stores WHERE id=${s}`)).rows.length)throw new BusinessError('STORE_NOT_FOUND','门店不存在',404);return fn(tx,a);});}
 private scope<T>(token:string,s:string,platform:boolean,owner:boolean,fn:(tx:Transaction,a:Principal)=>Promise<T>){return platform?this.admin(token,s,fn):inMerchantStore(this.options,token,s,owner,fn);}
 private async read(tx:Transaction,s:string):Promise<StorePolicy>{return(await tx.execute<{p:StorePolicy}>(sql`SELECT salon_read_store_policy(${s}) AS p`)).rows[0].p;}
 async get(token:string,s:string,platform=false,owner=false){return this.scope(token,s,platform,owner,tx=>this.read(tx,s));}
 async record(token:string,s:string,raw:unknown,platform=false){const input=operationInput.parse(raw);return this.scope(token,s,platform,true,async(tx,a)=>{
  if(!platform&&input.status!=='closed')throw new BusinessError('FORBIDDEN','店主可报告停业；恢复营业或解除风险须平台核验',403);
  const hash=digest(JSON.stringify({actor:a.userId,...input}));const old=(await tx.execute<{request_hash:string}>(sql`SELECT request_hash FROM store_operation_events WHERE store_id=${s} AND request_id=${input.requestId}`)).rows[0];
  if(old){if(old.request_hash!==hash)throw new BusinessError('IDEMPOTENCY_CONFLICT','此请求编号已用于不同经营状态',409);return this.read(tx,s);}
  const current=await this.read(tx,s);if(current.version!==input.expectedVersion)throw new BusinessError('OPERATION_VERSION_CONFLICT','经营状态已更新，请刷新后核验',409);
  await tx.execute(sql`INSERT INTO store_operation_events(store_id,version,status,reason,contact,notice,request_id,request_hash,recorded_by,source) VALUES(${s},${current.version+1},${input.status},${input.reason},${input.contact},${input.notice},${input.requestId},${hash},${a.userId},${platform?'platform':'owner'})`);
  await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${s},${a.userId},'operation.recorded',${s})`);return this.read(tx,s);
 });}
 async notice(token:string,s:string):Promise<OperationNotice>{const actor=await this.options.onboarding.authenticate(token,'customer');return withPrincipal(this.options.db,actor,async tx=>(await tx.execute<{p:OperationNotice}>(sql`SELECT salon_operation_notice(${s}) AS p`)).rows[0].p);}
 async export(token:string,s:string):Promise<FinancialExport>{return inMerchantStore(this.options,token,s,true,async(tx,a)=>{
  // Both views are read under the store transaction lock; no contacts or identity proofs.
  const rows=(await tx.execute<{kind:string;id:string;source_id:string;member_id:string|null;amount:string;bonus:string;unknown:string;uses:string|null;state:string;at:string}>(sql`
   SELECT 'order' AS kind,id,id AS source_id,member_id,total_fen::text AS amount,'0' AS bonus,'0' AS unknown,NULL::text AS uses,status AS state,opened_at::text AS at FROM orders WHERE store_id=${s}
   UNION ALL SELECT kind,id,COALESCE(issuance_receipt_id,opening_row_id),member_id,remaining_principal_fen::text,remaining_bonus_fen::text,remaining_unknown_fen::text,remaining_uses::text,CASE WHEN return_closed_id IS NOT NULL THEN 'returned' WHEN return_lock_id IS NOT NULL THEN 'return_processing' ELSE 'active' END,issued_at::text FROM benefit_lots WHERE store_id=${s}
   UNION ALL SELECT '收款/'||method||COALESCE('/'||external_channel,''),id,order_id,NULL,amount_fen::text,'0','0',NULL,'received',received_at::text FROM cash_entries WHERE store_id=${s}
   UNION ALL SELECT '预付/'||funding_mode,id,reservation_id,member_id,amount_fen::text,bonus_fen::text,'0',NULL,kind,booked_at::text FROM prepay_closures WHERE store_id=${s}
   UNION ALL SELECT '混合补差/'||method||COALESCE('/'||external_channel,''),id,order_id,NULL,amount_fen::text,'0','0',NULL,'received',received_at::text FROM mixed_manual_payments WHERE store_id=${s}
   UNION ALL SELECT '支付请求/'||channel||'/'||mode,id,COALESCE(order_id,purchase_id),NULL,amount_fen::text,'0','0',NULL,state,created_at::text FROM payment_attempts WHERE store_id=${s}
   UNION ALL SELECT '渠道实收/'||channel||'/'||mode,id,attempt_id,NULL,amount_fen::text,'0','0',NULL,'received',paid_at::text FROM payment_fund_records WHERE store_id=${s}
   UNION ALL SELECT '现金退款/'||kind,id,receipt_id,NULL,amount_fen::text,'0','0',NULL,CASE WHEN cash_returned THEN 'returned' ELSE 'correction' END,booked_at::text FROM cash_refunds WHERE store_id=${s}
   UNION ALL SELECT '退款申请/'||kind,id,target_id,member_id,amount_fen::text,'0','0',NULL,'requested',created_at::text FROM channel_refund_cases WHERE store_id=${s}
   UNION ALL SELECT '渠道退款/'||method,id,case_id,NULL,amount_fen::text,'0','0',NULL,state||'/'||application_state,COALESCE(booked_at,submitted_at)::text FROM channel_refund_items WHERE store_id=${s}
   UNION ALL SELECT '现金退卡',id,lot_id,member_id,amount_fen::text,cancelled_bonus_fen::text,'0',cancelled_uses::text,'returned',booked_at::text FROM card_return_receipts WHERE store_id=${s}
   UNION ALL SELECT '权益流水/'||kind,id,lot_id,member_id,principal_fen::text,bonus_fen::text,unknown_fen::text,uses_delta::text,'recorded',created_at::text FROM benefit_entries WHERE store_id=${s}
   UNION ALL SELECT '独立补偿/'||payer||'/'||kind,id,case_id,NULL,amount_fen::text,'0','0',NULL,'actual_delivered',occurred_at::text FROM compensation_records WHERE store_id=${s}
   ORDER BY kind,id LIMIT 10001`)).rows;
  if(rows.length>10000)throw new BusinessError('EXPORT_TOO_LARGE','超过本次一万条导出上限，请联系平台分批导出',409);
  const cell=(v:unknown)=>{const t=String(v??'');return '"'+(/^[=+\-@\t\r]/.test(t)?"'"+t:t).replaceAll('"','""')+'"';};
  const header=['类型','编号','关联原单或来源编号','会员编号','金额或本金（分）','赠额（分）','待核实额（分）','次数','状态','记录时间'];
  const csv='\uFEFF'+[header,...rows.map(r=>[r.kind,r.id,r.source_id,r.member_id,r.amount,r.bonus,r.unknown,r.uses,r.state,r.at])].map(r=>r.map(cell).join(',')).join('\r\n')+'\r\n';
  await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${s},${a.userId},'operation.financial_exported',${s})`);
  return {filename:'门店权益与交易-'+s+'.csv',csv,rowCount:rows.length};
 });}
}
