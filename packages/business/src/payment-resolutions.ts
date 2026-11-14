import {sql} from 'drizzle-orm';
import type {Database,Transaction} from '@salon/db';
import {resolutionInput,fundCaseInput,abandonDraftInput,type PaymentAttempt,type PaymentWorkItem,type PaymentWorklist,type PaymentFund,type ResolutionRecord,type FundCaseEvent,type SupplementMethod} from '@salon/contracts';
import {BusinessError,type Onboarding} from './index';
import {inMerchantStore} from './merchant-store';
import {digest} from './crypto';
import type {Payments} from './payments';
import type {MixedSettlements} from './mixed-settlements';
import type {PurchaseAgreements} from './purchase-agreements';
interface Options {db:Database;onboarding:Onboarding;payments:Payments;mixed:MixedSettlements;purchases:PurchaseAgreements}
type Source={id:string;order_id:string|null;purchase_id:string|null;reservation_id:string|null;mixed_id:string|null;pricing_version:number;service_occurred_at:string;amount_fen:string;mode:PaymentAttempt['mode'];purpose:PaymentAttempt['purpose']};
type Command={id:string;state:ResolutionRecord['state'];attempt_id:string;request_hash:string;created_by:string};
const iso=(v:string)=>new Date(v).toISOString();
export class PaymentResolutions {
 constructor(private readonly options:Options){}
 private merchant<T>(t:string,s:string,owner:boolean,fn:Parameters<typeof inMerchantStore<T>>[4]){return inMerchantStore({...this.options,concealStore:owner},t,s,owner,fn);}
 private fail(e:unknown):never{
  const v=e as {cause?:{message?:string};message?:string},code=v.cause?.message||v.message||'';
  const messages:Record<string,string>={RESOLUTION_NOT_FOUND:'未决记录不存在或无权访问',RESOLUTION_CHANGED:'原单或当前付款方案已变化，请刷新核实',RESOLUTION_UNPAID_REQUIRED:'存在收款或原笔尚未确认关闭，保留原方案及冻结',UNAPPLIED_FUNDS:'原流程存在已收未应用款，请先处理该笔资金，不能再次收款',FUND_CASE_CHANGED:'资金应用或处理版本已变化，请刷新核对',FUND_CASE_FORBIDDEN:'仅店主可登记资金处理及待退记录',IDEMPOTENCY_CONFLICT:'此请求号已用于不同处理'};
  if(messages[code])throw new BusinessError(code,messages[code],code==='RESOLUTION_NOT_FOUND'?404:code==='FUND_CASE_FORBIDDEN'?403:409);throw e;
 }
 private async source(tx:Transaction,s:string,id:string){const r=(await tx.execute<Source>(sql`SELECT * FROM payment_attempts WHERE store_id=${s} AND id=${id}`)).rows[0];if(!r)throw new BusinessError('RESOLUTION_NOT_FOUND','未决支付不存在或无权访问',404);return r;}
 private async root(tx:Transaction,id:string){return (await tx.execute<{id:string}>(sql`SELECT salon_payment_resolution_root(${id}) AS id`)).rows[0].id;}
 private async view(tx:Transaction,s:string,rootId:string):Promise<PaymentWorkItem>{
  const rows=(await tx.execute<Source>(sql`SELECT a.* FROM payment_attempts a WHERE a.store_id=${s} AND salon_payment_resolution_root(a.id)=${rootId} ORDER BY a.created_at,a.id`)).rows;
  if(!rows.length&&!(await tx.execute(sql`SELECT id FROM orders WHERE store_id=${s} AND id=${rootId}`)).rows.length)throw new BusinessError('RESOLUTION_NOT_FOUND','原流程不存在或无权访问',404);
  const kind=!rows.length||rows[0].order_id?'service':'purchase';
  const attempts=await Promise.all(rows.map(a=>this.options.payments.readInTransaction(tx,s,a.id)));
  const decisions=(await tx.execute<{id:string;attempt_id:string;action:'switch'|'abandon';method:string|null;reason:string;state:ResolutionRecord['state'];message:string|null;created_at:string;updated_at:string;replacement_attempt_id:string|null;replacement_mixed_id:string|null;replacement_purchase_id:string|null}>(sql`SELECT c.*,l.replacement_attempt_id,l.replacement_mixed_id,l.replacement_purchase_id FROM payment_resolution_commands c LEFT JOIN payment_resolution_links l ON l.command_id=c.id WHERE c.store_id=${s} AND (c.order_id=${rootId} OR c.attempt_id IN (SELECT id FROM payment_attempts WHERE store_id=${s} AND salon_payment_resolution_root(id)=${rootId})) ORDER BY c.created_at DESC,c.id DESC`)).rows.map(c=>({id:c.id,attemptId:c.attempt_id,action:c.action,method:c.method,reason:c.reason,state:c.state,message:c.message,createdAt:iso(c.created_at),updatedAt:iso(c.updated_at),replacementAttemptId:c.replacement_attempt_id,replacementMixedId:c.replacement_mixed_id,replacementPurchaseId:c.replacement_purchase_id}));
  let pricingVersion:number|null=null,currentAttemptId:string|null=null,orderStatus:PaymentWorkItem['orderStatus']=null,title='',totalFen='0',targetId=rootId,mixed:PaymentWorkItem['mixed']=null,purchase:PaymentWorkItem['purchase']=null,settled=false,waiting=false;
  if(kind==='service'){
   const o=(await tx.execute<{status:NonNullable<PaymentWorkItem['orderStatus']>;total_fen:string;pricing_version:number;payment_attempt_id:string|null;mixed_plan_id:string|null;names:string}>(sql`SELECT o.*,(SELECT string_agg(service_name,'、' ORDER BY line_number) FROM order_items WHERE store_id=o.store_id AND order_id=o.id) AS names FROM orders o WHERE o.store_id=${s} AND o.id=${rootId}`)).rows[0];
   if(!o)throw new BusinessError('RESOLUTION_NOT_FOUND','服务单不可访问',404);orderStatus=o.status;pricingVersion=o.pricing_version;title=o.names;totalFen=o.total_fen;settled=o.status==='completed';currentAttemptId=o.payment_attempt_id;
   if(o.mixed_plan_id){mixed=await this.options.mixed.readInTransaction(tx,s,o.mixed_plan_id);if(mixed.state!=='cancelled'){currentAttemptId=mixed.paymentAttemptId;waiting=!['completed','cancelled'].includes(mixed.state);}}
  }else{
   const newest=decisions.find(d=>d.replacementPurchaseId)?.replacementPurchaseId||rootId;targetId=newest;purchase=await this.options.purchases.readInTransaction(tx,s,newest);title=purchase.memberName+' · '+purchase.snapshot.offer.name;totalFen=purchase.snapshot.offer.priceFen;
   const r=(await tx.execute<{payment_attempt_id:string|null;closed:string|null}>(sql`SELECT r.payment_attempt_id,c.kind AS closed FROM prepay_reservations r LEFT JOIN prepay_closures c ON c.store_id=r.store_id AND c.reservation_id=r.id WHERE r.store_id=${s} AND r.purchase_id=${newest}`)).rows[0];currentAttemptId=r?.payment_attempt_id||null;settled=r?.closed==='issued';waiting=!r?.closed;
  }
  const rawFunds=(await tx.execute<{id:string;attempt_id:string;channel:PaymentFund['channel'];mode:PaymentAttempt['mode'];provider_transaction_id:string;amount_fen:string;paid_at:string;booked_at:string;applied:boolean;refunded:string;outstanding:string;events:FundCaseEvent[]}>(sql`SELECT f.*,salon_fund_applied(f.id) AS applied,salon_fund_refunded(f.id)::text AS refunded,salon_fund_outstanding(f.id)::text AS outstanding,COALESCE((SELECT jsonb_agg(jsonb_build_object('version',e.version,'status',e.status,'evidence',e.evidence,'recordedAt',e.recorded_at,'recordedBy',e.recorded_by) ORDER BY e.version) FROM payment_fund_case_events e WHERE e.store_id=f.store_id AND e.fund_id=f.id),'[]'::jsonb) AS events FROM payment_fund_records f WHERE f.store_id=${s} AND f.root_id=${rootId} ORDER BY f.booked_at,f.id`)).rows;
  const funds:PaymentFund[]=rawFunds.map(f=>{const events=f.events.map(e=>({...e,recordedAt:iso(e.recordedAt)})),latest=events.at(-1);return {id:f.id,attemptId:f.attempt_id,channel:f.channel,mode:f.mode,providerTransactionId:f.provider_transaction_id,amountFen:f.amount_fen,refundedFen:f.refunded,outstandingFen:f.outstanding,paidAt:iso(f.paid_at),bookedAt:iso(f.booked_at),applied:f.applied,classification:f.applied?'applied':settled||rawFunds.some(v=>v.applied)?'duplicate':decisions.some(v=>v.state==='applied'&&v.attemptId===f.attempt_id)?'late':'unapplied',caseVersion:latest?.version||0,caseStatus:latest?.status||null,events};});
  const active=attempts.find(a=>a.id===currentAttemptId),retired=decisions.some(d=>d.state==='applied'&&d.attemptId===currentAttemptId),unapplied=funds.filter(f=>!f.applied&&f.outstandingFen!=='0');
  const displayFunds=attempts.some(a=>a.mode!=='simulation')?funds.filter(f=>f.mode!=='simulation'):funds;
  const canAbandonDraft=kind==='service'&&orderStatus==='draft'&&!funds.some(f=>f.outstandingFen!=='0')&&(mixed?.state==='cancelled'||BigInt(mixed?.receivedSupplementFen||'0')===0n)&&attempts.every(a=>['closed','failed'].includes(a.state));
  const open=orderStatus==='draft'||unapplied.length>0||waiting||attempts.some(a=>!decisions.some(d=>d.state==='applied'&&d.attemptId===a.id)&&['created','pending','unknown','review'].includes(a.state));
  return {rootId,kind,title,targetId,orderStatus,pricingVersion,canAbandonDraft,totalFen,currentAttemptId,attempts,funds,decisions,mixed,purchase,receivedFen:displayFunds.reduce((v,f)=>v+BigInt(f.amountFen),0n).toString(),unappliedFen:displayFunds.filter(f=>!f.applied).reduce((v,f)=>v+BigInt(f.outstandingFen||f.amountFen),0n).toString(),duplicateCount:displayFunds.filter(f=>f.classification==='duplicate').length,open,canResolve:!!active&&!retired&&!funds.length&&!settled&&(kind==='service'?orderStatus==='draft':waiting)};
 }
 async get(t:string,s:string,root:string,owner=false){try{return await this.merchant(t,s,owner,async tx=>{const candidate=(await tx.execute<{id:string}>(sql`SELECT salon_payment_resolution_root(id) AS id FROM payment_attempts WHERE store_id=${s} AND id=${root} UNION ALL SELECT order_id AS id FROM mixed_settlements WHERE store_id=${s} AND id=${root} UNION ALL SELECT salon_purchase_resolution_root(${s},id) AS id FROM purchase_orders WHERE store_id=${s} AND id=${root} LIMIT 1`)).rows[0]?.id;return this.view(tx,s,candidate||root);});}catch(e){this.fail(e);}}
 async list(t:string,s:string,owner=false):Promise<PaymentWorklist>{return this.merchant(t,s,owner,async tx=>{
  const roots=(await tx.execute<{id:string}>(sql`WITH roots AS (SELECT salon_payment_resolution_root(a.id) AS id FROM payment_attempts a WHERE a.store_id=${s} UNION SELECT id FROM orders WHERE store_id=${s} AND status='draft') SELECT r.id FROM roots r ORDER BY EXISTS(SELECT 1 FROM payment_fund_records f WHERE f.store_id=${s} AND f.root_id=r.id AND NOT salon_fund_applied(f.id) AND salon_fund_outstanding(f.id)>0) DESC,EXISTS(SELECT 1 FROM payment_attempts a WHERE a.store_id=${s} AND salon_payment_resolution_root(a.id)=r.id AND a.state IN ('created','pending','unknown','review')) DESC,COALESCE((SELECT max(a.created_at) FROM payment_attempts a WHERE a.store_id=${s} AND salon_payment_resolution_root(a.id)=r.id),(SELECT opened_at FROM orders WHERE store_id=${s} AND id=r.id)) DESC,r.id LIMIT 101`)).rows;
  const items=await Promise.all(roots.slice(0,100).map(v=>this.view(tx,s,v.id)));return {items:items.filter(v=>v.open),hasMore:roots.length>100,limit:100};
 });}
 async resolve(t:string,s:string,aid:string,raw:unknown,owner=false):Promise<PaymentWorkItem>{
  const input=resolutionInput.parse(raw);let rootId='';
  const body=await this.merchant(t,s,owner,async(tx,actor)=>{
   const source=await this.source(tx,s,aid);rootId=await this.root(tx,aid);const b={...input,requestHash:digest(JSON.stringify({actor:actor.userId,aid,input}))};
   await tx.execute(sql`SELECT salon_resolution_command(${s},${aid},'begin',${JSON.stringify(b)}::jsonb)`);
   const c=(await tx.execute<Command>(sql`SELECT * FROM payment_resolution_commands WHERE store_id=${s} AND id=${input.requestId}`)).rows[0];
   if(c.state!=='applied'&&input.action==='switch'){
    if(!source.mixed_id&&!['wechat','alipay'].includes(input.method!))throw new BusinessError('RESOLUTION_METHOD_UNAVAILABLE','整单服务与购卡切换请选择微信或支付宝；补款支持四种方式',409);
    if(input.method==='wechat'||input.method==='alipay')await this.options.payments.assertSwitchChannel(tx,s,input.method,source.mode,source.purpose);
   }
   return {source,c,b};
  }).catch(e=>this.fail(e));
  if(body.c.state==='applied'){
   const v=await this.get(t,s,rootId,owner),d=v.decisions.find(x=>x.id===input.requestId);if(d?.replacementAttemptId)await this.options.payments.dispatch(t,s,await this.options.payments.get(t,s,d.replacementAttemptId,owner),owner);return this.get(t,s,rootId,owner);
  }
  const blocked=async(message:string)=>{await this.merchant(t,s,owner,tx=>tx.execute(sql`SELECT salon_resolution_command(${s},${aid},'blocked',${JSON.stringify({...body.b,message})}::jsonb)`));return this.get(t,s,rootId,owner);};
  try{
   let a=await this.options.payments.command(t,s,aid,'query',input.requestId,owner);
   if(a.receiptId||a.state==='succeeded')return blocked('原笔已确认收到款，继续核实原方案；没有释放占用或另收款。');
   if(!['closed','failed'].includes(a.state))a=await this.options.payments.command(t,s,aid,'close',input.requestId,owner);
   if(a.receiptId||!['closed','failed'].includes(a.state))return blocked('原渠道尚未确认未付款并关闭；保留原方案、限额及储值冻结，请重试核实原请求。');
  }catch(e){if([401,403,404].includes((e as BusinessError).status))throw e;return blocked('原笔查单或关闭结果未能核实，保留原方案与占用。');}
  let dispatch:PaymentAttempt|undefined;
  try{await this.merchant(t,s,owner,async(tx,actor)=>{
   const c=(await tx.execute<Command>(sql`SELECT * FROM payment_resolution_commands WHERE store_id=${s} AND id=${input.requestId}`)).rows[0];if(c.state==='applied')return;
   if(input.action==='switch'&&(input.method==='wechat'||input.method==='alipay'))await this.options.payments.assertSwitchChannel(tx,s,input.method,body.source.mode,body.source.purpose);
   await tx.execute(sql`SELECT salon_resolution_command(${s},${aid},'authorize',${JSON.stringify(body.b)}::jsonb)`);
   const source=await this.source(tx,s,aid);const result:{attemptId?:string;mixedId?:string;purchaseId?:string}={};
   if(source.mixed_id){const cancel={requestId:input.requestId,noSupplementReceived:true,reason:input.reason};await tx.execute(sql`SELECT salon_mixed_command(${s},${source.mixed_id},'cancel',${JSON.stringify({...cancel,requestHash:digest(JSON.stringify({actor:actor.userId,id:source.mixed_id,op:'cancel',input:cancel}))})}::jsonb)`);}
   if(source.reservation_id)await this.options.payments.cancelPurchaseInTransaction(tx,actor,s,source.reservation_id,{requestId:input.requestId,verifiedUnpaid:true,reason:input.reason});
   if(input.action==='switch'){
    if(source.mixed_id){const old=await this.options.mixed.readInTransaction(tx,s,source.mixed_id);result.mixedId=(await this.options.mixed.prepareInTransaction(tx,actor,s,source.order_id!,{requestId:input.requestId,memberId:old.memberId,expectedPricingVersion:old.snapshot.order.pricingVersion,serviceOccurredAt:old.snapshot.order.serviceOccurredAt,method:input.method as SupplementMethod})).id;}
    else if(source.purchase_id){const old=await this.options.purchases.readInTransaction(tx,s,source.purchase_id);result.purchaseId=(await this.options.purchases.createInTransaction(tx,actor,s,{requestId:input.requestId,memberId:old.memberId,offerId:old.snapshot.offer.id,offerVersion:old.snapshot.offer.version})).id;}
    else{dispatch=await this.options.payments.createInTransaction(tx,actor,s,source.order_id!,{requestId:input.requestId,purpose:'service',channel:input.method as 'wechat'|'alipay',expectedPricingVersion:source.pricing_version,amountFen:source.amount_fen,serviceOccurredAt:iso(source.service_occurred_at)});result.attemptId=dispatch.id;}
   }
   await tx.execute(sql`SELECT salon_resolution_command(${s},${aid},'finish',${JSON.stringify({...body.b,...result})}::jsonb)`);
  });}catch(e){try{this.fail(e);}catch(problem){if(problem instanceof BusinessError&&problem.status===409)return blocked(problem.message+'；原释放与重建事务未提交。');throw problem;}}
  if(!dispatch){const v=await this.get(t,s,rootId,owner),next=v.decisions.find(d=>d.id===input.requestId)?.replacementAttemptId;if(next)dispatch=await this.options.payments.get(t,s,next,owner);}
  if(dispatch)await this.options.payments.dispatch(t,s,dispatch,owner);return this.get(t,s,rootId,owner);
 }
 async abandonDraft(t:string,s:string,oid:string,raw:unknown,owner=false){const input=abandonDraftInput.parse(raw);try{return await this.merchant(t,s,owner,async(tx,actor)=>{await tx.execute(sql`SELECT salon_abandon_draft_order(${s},${oid},${JSON.stringify({...input,requestHash:digest(JSON.stringify({actor:actor.userId,oid,input}))})}::jsonb)`);return this.view(tx,s,oid);});}catch(e){this.fail(e);}}
 async recordCase(t:string,s:string,fid:string,raw:unknown,owner=false){const input=fundCaseInput.parse(raw);try{return await this.merchant(t,s,owner,async(tx,actor,role)=>{
  if(role!=='owner')throw new BusinessError('FUND_CASE_FORBIDDEN','仅店主可登记资金处理与待退记录',403);
  await tx.execute(sql`SELECT salon_record_fund_case(${s},${fid},${JSON.stringify({...input,requestHash:digest(JSON.stringify({actor:actor.userId,fid,input}))})}::jsonb)`);
  const f=(await tx.execute<{root_id:string}>(sql`SELECT root_id FROM payment_fund_records WHERE store_id=${s} AND id=${fid}`)).rows[0];return this.view(tx,s,f.root_id);
 });}catch(e){this.fail(e);}}
}
