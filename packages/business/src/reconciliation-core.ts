import type {BillAccount,BillRow,BankFact,BillComparison,ReconciliationIssue,ReconciliationIssueKind} from '@salon/contracts';
import {digest} from './crypto';

const identity=(r:BillRow|BankFact)=>JSON.stringify([r.kind,r.transactionId,r.kind==='refund'?r.refundNumber:null]);
function group<T extends BillRow | BankFact>(groups: Map<string, T[]>, entry: T) {
 const key = identity(entry);
 const entries = groups.get(key);
 if (entries) entries.push(entry);
 else groups.set(key, [entry]);
}

export function compareBill(rows:BillRow[],facts:BankFact[],accountKey:BillAccount['key']):BillComparison{
 const result:BillComparison={matched:0,matchedPaymentFen:'0',matchedRefundRequestFen:'0',billPaymentFen:'0',billRefundRequestFen:'0',feeFen:'0',feesComplete:true,merchantIncomeFen:'0',issues:[]};
 const billGroups=new Map<string,BillRow[]>(),localGroups=new Map<string,BankFact[]>(),used=new Set<string>();
 const issue=(kind:ReconciliationIssueKind,message:string,bills:BillRow[],locals:BankFact[])=>{
  const billLines=bills.map(r=>r.line).sort((a,b)=>a-b),factIds=locals.map(f=>f.id).sort();
  const entry = bills[0] ?? locals[0];
  const transaction = entry ? identity(entry) : null;
  const key = digest(JSON.stringify({accountKey,kind,transaction,billLines,factIds}));
  const item:ReconciliationIssue={key,kind,message,billLines,factIds,amountFen:bills[0]?.amountFen||locals[0]?.amountFen||null,attemptId:locals.length===1?locals[0].attemptId:null,caseId:locals.length===1?locals[0].caseId:null};result.issues.push(item);
 };
 for(const f of facts)group(localGroups,f);
 for(const r of rows){
  const total=r.kind==='payment'?'billPaymentFen':'billRefundRequestFen';result[total]=(BigInt(result[total])+BigInt(r.amountFen)).toString();
  if(r.merchantIncomeFen===null)result.merchantIncomeFen=null;else if(result.merchantIncomeFen!==null)result.merchantIncomeFen=(BigInt(result.merchantIncomeFen)+BigInt(r.merchantIncomeFen)).toString();
  if(r.feeFen===null)result.feesComplete=false;else result.feeFen=(BigInt(result.feeFen)+BigInt(r.feeFen)).toString();
  if(r.kind==='refund'&&!r.refundNumber){issue('ambiguous_refund','账单退款缺少可定位的原退款请求号，不能仅凭金额猜配',[r],[]);continue;}
  group(billGroups,r);
 }
 for(const [key,bills] of billGroups){const locals=localGroups.get(key)||[];
  for(const f of locals)used.add(f.id);
  if(bills.length>1){issue('bill_duplicate','账单同一交易或退款标识出现重复，不能重复计为已匹配',bills,locals);continue;}
  if(locals.length>1){issue('local_duplicate','本地同一资金标识重复，须核实原记录',bills,locals);continue;}
  const r=bills[0],f=locals[0];if(!f){issue('bill_only','账单有此笔资金，本地尚无对应可信记录',[r],[]);continue;}
  if(r.orderNumber!==f.orderNumber){issue('reference_mismatch','原商户订单号不一致',[r],[f]);continue;}
  if(r.occurredDay!==(r.dateBasis==='refund_requested'?f.requestedDay:f.occurredDay)&&!(r.kind==='refund'&&f.state!=='succeeded'&&r.dateBasis==='occurred')){issue('date_mismatch','原资金实际发生日与账单业务日不一致',[r],[f]);continue;}
  if(BigInt(r.amountFen)!==BigInt(f.amountFen)){issue('amount_mismatch',`账单金额${r.amountFen}分与本地${f.amountFen}分不一致`,[r],[f]);continue;}
  result.matched++;const total=r.kind==='payment'?'matchedPaymentFen':'matchedRefundRequestFen';result[total]=(BigInt(result[total])+BigInt(r.amountFen)).toString();
  if(r.kind==='refund'&&f.state!=='succeeded')issue('refund_unresolved','原退款申请资料可对应，最终退妥仍须可信查询或通知核实',[r],[f]);
  else if(!f.applied)issue('unapplied','资金事实已匹配，但本地履约或权益应用仍待核实',[r],[f]);
 }
 for(const [key,locals] of localGroups){if(locals.every(f=>used.has(f.id)))continue;
  if(locals.length>1&&!billGroups.has(key))issue('local_duplicate','本地同一资金标识重复，账单中未找到唯一对应项',[],locals);
  else for(const f of locals)if(!used.has(f.id))issue('local_only','本地有可信资金记录，账单尚无对应项',[],[f]);
 }
 if(!result.feesComplete)issue('fee_unavailable','账单手续费资料不完整，须取得完整原账单后核对',[],[]);
 return result;
}
