import {createDecipheriv} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {withPrincipal,type Database,type Transaction,type Principal} from '@salon/db';
import {pilotGateCodes,pilotCreateInput,pilotGateInput,pilotReviewInput,pilotOrderInput,pilotDailyInput,pilotIssueInput,pilotIssueEventInput,pilotCommercialInput,pilotActionInput,type PilotView,type PilotMetrics,type PilotDayStats,type PilotOrders} from '@salon/contracts';
import {BusinessError,type Onboarding} from './index';
import {inMerchantStore} from './merchant-store';
import {digest,encryptContact} from './crypto';
import {chinaDay} from './subscription-core';

export function pilotError(error:unknown):BusinessError|undefined{
 const e=error as {code?:string;message?:string;cause?:{code?:string;message?:string}},v=e?.cause||e;if(v?.code!=='P0031')return;
 const code=v.message||'',messages:Record<string,string>={PILOT_FORBIDDEN:'仅本店店主或平台管理员可执行当前试点操作',PILOT_NOT_FOUND:'本店尚未创建试点记录',PILOT_CHANGED:'试点版本已变化，请刷新核对后重新提交',PILOT_REQUEST_CONFLICT:'原请求号已用于其他试点操作，请先核实原笔',PILOT_CLOSED:'本轮观察已结束，后续问题可另行记录或暂停复核',PILOT_ENVIRONMENT:'当前运行环境不能修改另一环境的试点记录',PILOT_REVIEW:'请由另一位管理员核验最新待审材料，不能自审或重复审核',PILOT_INVALID:'请核实期限、材料和操作范围',PILOT_NOT_READY:'准入审核、店主确认、经营状态或账目核验尚未完成',PILOT_CHANNELS:'微信和支付宝各用途尚未全部核验开通',PILOT_ORDER:'订单不在观察范围，或属于模拟资金、恢复/撤销/退款记录',PILOT_DAY:'只能核对已完整结束的观察日期，请核对状态及日期',PILOT_UNCLASSIFIED:'当日尚有消费未区分业务与训练，请先逐笔核对',PILOT_DENOMINATOR:'实际消费总数不能小于系统业务记录数',PILOT_PAYMENT:'请关联本店已到账的一年699元软件订单，并由店主核验本人付款',PILOT_NOT_PASSED:'观察时长、样本、覆盖率、独立操作、账目或付款验证尚未全部达标',PILOT_LIMIT:'观察数据超过本轮有界处理范围，请联系支持人员'};
 return new BusinessError(code,messages[code]||'试点操作未完成，请刷新核实',code==='PILOT_FORBIDDEN'?403:409);
}
interface Options{db:Database;onboarding:Onboarding;encryptionKey:string;now?:()=>Date;liveEnabled?:boolean}
type Client='owner'|'platform';
interface ProgramRow extends Record<string,unknown>{id:string;environment:'sandbox'|'live';version:number;state:NonNullable<PilotView['program']>['state'];support_encrypted:string;owner_confirmed_by:string|null;start_day:string|null;end_day:string|null}
export class PilotPrograms{
 constructor(private readonly options:Options){}
 private now(){return this.options.now?.()||new Date();}
 private decrypt(cipher:string){const [,iv,tag,data]=cipher.split(':'),d=createDecipheriv('aes-256-gcm',Buffer.from(this.options.encryptionKey,'hex'),Buffer.from(iv,'hex'));d.setAuthTag(Buffer.from(tag,'hex'));return Buffer.concat([d.update(Buffer.from(data,'hex')),d.final()]).toString('utf8');}
 private async scope<T>(token:string,s:string,client:Client,fn:(tx:Transaction,a:Principal)=>Promise<T>){try{
  if(client==='owner')return await inMerchantStore({...this.options,concealStore:true},token,s,true,fn);
  const a=await this.options.onboarding.authenticate(token,'platform');if(a.platformRole!=='admin')throw new BusinessError('FORBIDDEN','仅平台管理员可审核首店试点',403);
  return await withPrincipal(this.options.db,a,async tx=>{await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${s},2)),set_config('app.store_id',${s},true)`);if(!(await tx.execute(sql`SELECT id FROM stores WHERE id=${s}`)).rows.length)throw new BusinessError('STORE_NOT_FOUND','门店不存在',404);return fn(tx,a);});
 }catch(e){throw pilotError(e)||e;}}
 private async view(tx:Transaction,s:string,a:Principal):Promise<PilotView>{
  const p=(await tx.execute<ProgramRow>(sql`SELECT *,start_day::text,end_day::text FROM pilot_programs WHERE store_id=${s}`)).rows[0];
  if(!p)return {environment:this.options.liveEnabled?'live':'sandbox',runtimeLiveEnabled:!!this.options.liveEnabled,program:null,gates:[],days:[],issues:[],metrics:null,events:[],softwareOrders:[],commercialOrderId:null};
  const raw=(await tx.execute<{v:PilotMetrics & {_dayStats:Record<string,PilotDayStats>}}>(sql`SELECT salon_pilot_summary(${s},${this.now().toISOString()}::timestamptz) AS v`)).rows[0].v,{_dayStats,...metrics}=raw;
  const evidence=(await tx.execute<{id:string;code:typeof pilotGateCodes[number];valid_through:string;content_encrypted:string;submitted_by:string;outcome:string|null;review_encrypted:string|null}>(sql`SELECT DISTINCT ON(e.code) e.*,e.valid_through::text,r.outcome,r.content_encrypted AS review_encrypted FROM pilot_evidence e LEFT JOIN pilot_reviews r ON r.evidence_id=e.id WHERE e.store_id=${s} ORDER BY e.code,e.version DESC`)).rows;
  const gates=pilotGateCodes.map(code=>{const e=evidence.find(e=>e.code===code);return {code,id:e?.id||null,validThrough:e?.valid_through||null,status:!e?'missing':e.valid_through<chinaDay(this.now())?'expired':e.outcome==='verified'?'verified':e.outcome==='rejected'?'rejected':'submitted',evidence:e?this.decrypt(e.content_encrypted):null,review:e?.review_encrypted?this.decrypt(e.review_encrypted):null,canReview:!!e&&!e.outcome&&e.submitted_by!==a.userId&&a.client==='platform'} as PilotView['gates'][number];});
  const reports=(await tx.execute<{day:string;actual_total:number;stats:PilotDayStats;owner_independent:boolean;cashier_independent:boolean;platform_minutes:number;support_minutes:number;cost_fen:string;version:number;content_encrypted:string}>(sql`SELECT DISTINCT ON(r.day) r.*,r.day::text,r.cost_fen::text FROM pilot_day_reports r WHERE r.store_id=${s} ORDER BY r.day,r.version DESC`)).rows;
  const days=reports.map(r=>({day:r.day,actualTotal:r.actual_total,recorded:_dayStats[r.day]?.orders||0,ownerIndependent:r.owner_independent,cashierIndependent:r.cashier_independent,platformMinutes:r.platform_minutes,supportMinutes:r.support_minutes,costFen:r.cost_fen,stale:JSON.stringify(r.stats)!==JSON.stringify(_dayStats[r.day]),revision:r.version,evidence:this.decrypt(r.content_encrypted)}));
  const issues=(await tx.execute<{id:string;title:string;severity:'blocking'|'note';status:'open'|'resolved';content_encrypted:string}>(sql`SELECT i.*,e.status,e.content_encrypted FROM pilot_issues i JOIN LATERAL(SELECT * FROM pilot_issue_events WHERE issue_id=i.id ORDER BY version DESC LIMIT 1) e ON true WHERE i.store_id=${s} ORDER BY i.created_at,i.id LIMIT 101`)).rows;
  const events=(await tx.execute<{kind:string;created_at:string;content_encrypted:string}>(sql`SELECT kind,created_at,content_encrypted FROM pilot_events WHERE store_id=${s} ORDER BY version DESC LIMIT 100`)).rows;
  const softwareOrders=(await tx.execute<{id:string;amountFen:string;day:string}>(sql`SELECT id,amount_fen::text AS "amountFen",payment_day::text AS day FROM subscription_orders WHERE store_id=${s} AND years=1 AND amount_fen=69900 ORDER BY recorded_at DESC LIMIT 100`)).rows;
  const commercial=(await tx.execute<{order_id:string}>(sql`SELECT order_id FROM pilot_commercial WHERE store_id=${s} ORDER BY version DESC LIMIT 1`)).rows[0];
  const support=JSON.parse(this.decrypt(p.support_encrypted)) as {supportName:string;supportContact:string;supportHours:string};
  return {environment:p.environment,runtimeLiveEnabled:!!this.options.liveEnabled,program:{id:p.id,version:p.version,state:p.state,...support,ownerConfirmed:!!p.owner_confirmed_by,startDay:p.start_day,endDay:p.end_day},gates,days,issues:issues.map(i=>({id:i.id,title:i.title,severity:i.severity,status:i.status,evidence:this.decrypt(i.content_encrypted)})),metrics,events:events.map(e=>({kind:e.kind,at:new Date(e.created_at).toISOString(),message:this.decrypt(e.content_encrypted)})),softwareOrders,commercialOrderId:commercial?.order_id||null};
 }
 get(token:string,s:string,client:Client){return this.scope(token,s,client,(tx,a)=>this.view(tx,s,a));}
 private mutate(token:string,s:string,client:Client,op:string,input:{requestId:string;expectedVersion:number;evidence:string},validate?:(tx:Transaction)=>Promise<void>){return this.scope(token,s,client,async(tx,a)=>{
  if(validate)await validate(tx);
  const {evidence,...rest}=input,body={...rest,encrypted:encryptContact(evidence,this.options.encryptionKey),requestHash:digest(JSON.stringify({actor:a.userId,s,op,input}))};
  if(op==='create'){const support=body as typeof body & {supportName?:string;supportContact?:string;supportHours?:string;supportEncrypted?:string};support.supportEncrypted=encryptContact(JSON.stringify({supportName:support.supportName,supportContact:support.supportContact,supportHours:support.supportHours}),this.options.encryptionKey);delete support.supportName;delete support.supportContact;delete support.supportHours;}
  await tx.execute(sql`SELECT salon_pilot_command(${s},${op},${JSON.stringify(body)}::jsonb,${this.now().toISOString()}::timestamptz,${this.options.liveEnabled?'live':'sandbox'})`);return this.view(tx,s,a);
 });}
 create(t:string,s:string,b:unknown){return this.mutate(t,s,'platform','create',pilotCreateInput.parse(b));}
 evidence(t:string,s:string,b:unknown,c:Client){return this.mutate(t,s,c,'evidence',pilotGateInput.parse(b));}
 review(t:string,s:string,b:unknown){return this.mutate(t,s,'platform','review',pilotReviewInput.parse(b));}
 classify(t:string,s:string,b:unknown){return this.mutate(t,s,'owner','classify',pilotOrderInput.parse(b));}
 daily(t:string,s:string,b:unknown){return this.mutate(t,s,'owner','daily',pilotDailyInput.parse(b));}
 issue(t:string,s:string,b:unknown,c:Client){return this.mutate(t,s,c,'issue',pilotIssueInput.parse(b));}
 issueEvent(t:string,s:string,b:unknown,c:Client){return this.mutate(t,s,c,'issue_event',pilotIssueEventInput.parse(b));}
 commercial(t:string,s:string,b:unknown){const v=pilotCommercialInput.parse(b);return this.mutate(t,s,'owner','commercial',v,async tx=>{const row=(await tx.execute<{details_encrypted:string}>(sql`SELECT details_encrypted FROM subscription_orders WHERE store_id=${s} AND id=${v.orderId}`)).rows[0];if(!row||JSON.parse(this.decrypt(row.details_encrypted)).source!=='owner_payment')throw new BusinessError('PILOT_PAYMENT','原软件到账记录不是店主本人付款，不能以代付或确认文字替代',409);});}
 action(t:string,s:string,b:unknown,c:Client){const input=pilotActionInput.parse(b);return this.mutate(t,s,c,input.action,input);}
 orders(token:string,s:string,day:string,client:Client,offset=0):Promise<PilotOrders>{if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isInteger(offset)||offset<0||offset>10000)throw new BusinessError('VALIDATION_ERROR','请核实日期和页码',400);return this.scope(token,s,client,async tx=>{const v=(await tx.execute<{v:PilotOrders['items']}>(sql`SELECT salon_pilot_orders(${s},${day}::date,${offset}) AS v`)).rows[0].v;return {day,offset,hasMore:v.length>50,items:v.slice(0,50)};});}
}
