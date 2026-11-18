import {createDecipheriv,randomUUID} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {withPrincipal,type Database,type Transaction,type Principal} from '@salon/db';
import {exitStartInput,exitEventInput,exitNoticeInput,exitPlanInput,exitGrantInput,exitRevokeInput,exitExportInput,exitRetentionInput,exitRetentionPolicyInput,type ExitCase,type ExitDetail,type ExitList,type ExitLot,type ExitRecipient,type ExitDownload,type CustomerExitNotice} from '@salon/contracts';
import {BusinessError,type Onboarding} from './index';
import {inMerchantStore} from './merchant-store';
import {digest,encryptContact} from './crypto';

export function exitError(error:unknown):BusinessError|undefined{
 const e=error as {code?:string;message?:string;cause?:{code?:string;message?:string}},v=e?.cause||e;if(v?.code!=='P0029')return;
 const code=v.message||'',messages:Record<string,string>={EXIT_NOT_FOUND:'交接案件或会员不存在或无权访问',EXIT_FORBIDDEN:'此操作需要店主专用授权或平台管理员核验',EXIT_REQUEST_CONFLICT:'原请求编号已用于不同交接资料',EXIT_ALREADY_OPEN:'本店已有未完成交接案件，请继续核实原案',EXIT_VERSION_CHANGED:'交接已有新进展，请刷新后核对',EXIT_CLOSED:'交接清单已完成，请查原记录；原权益与退款仍保留',EXIT_CLOSURE_REQUIRED:'请先在经营与履约中核实停业状态',EXIT_INVALID:'请核实完整交接资料、实际时间及24小时内的授权期限',EXIT_RIGHTS_CHANGED:'权益数量、持有人或主体已变化，请重新核对',EXIT_UNRESOLVED:'尚有未通知、未安排权益、退款或争议未结，不能结束交接或以文字代替实际处理',EXIT_EXPORT_DENIED:'没有此范围的有效店主授权或下载权限',EXIT_EXPORT_EXPIRED:'交接文件已到期或已清理，请重新申请授权生成',EXIT_TOO_LARGE:'本批超过5000名会员、10000行或2MB上限，请按试点方案分批交接',EXIT_ROSTER_INCOMPLETE:'通知名单尚未覆盖本店当前会员，请重新同步',EXIT_RETENTION_BLOCKED:'仍有权益、退款、争议、其他交接或未达到经核验保存期限，不能清理联系副本'};
 return new BusinessError(code,messages[code]||'请核对交接资料',code==='EXIT_NOT_FOUND'?404:code==='EXIT_FORBIDDEN'||code==='EXIT_EXPORT_DENIED'?403:code==='EXIT_EXPORT_EXPIRED'?410:409);
}
type Client='owner'|'platform';
type CaseRow={id:string;store_id:string;kind:'closure'|'exit';version:number;status:string;started_at:string;start_day:string;deadline_day:string;contact:string;notice:string;reason:string;plan:string;owner_id:string;platform_user_id:string|null};
export class ExitHandovers{
 constructor(private readonly options:{db:Database;onboarding:Onboarding;encryptionKey:string}){}
 private decrypt(cipher:string){const [,iv,tag,data]=cipher.split(':'),d=createDecipheriv('aes-256-gcm',Buffer.from(this.options.encryptionKey,'hex'),Buffer.from(iv,'hex'));d.setAuthTag(Buffer.from(tag,'hex'));return Buffer.concat([d.update(Buffer.from(data,'hex')),d.final()]).toString('utf8');}
 private encrypted(value:unknown){return encryptContact(JSON.stringify(value),this.options.encryptionKey);}
 private async scope<T>(token:string,s:string,client:Client,fn:(tx:Transaction,a:Principal)=>Promise<T>):Promise<T>{try{
  if(client==='owner')return await inMerchantStore({...this.options,concealStore:true},token,s,true,fn);
  const a=await this.options.onboarding.authenticate(token,'platform');if(a.platformRole!=='admin')throw new BusinessError('FORBIDDEN','仅平台管理员可跟进退出交接',403);
  return await withPrincipal(this.options.db,a,async tx=>{await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${s},2)),set_config('app.store_id',${s},true)`);if(!(await tx.execute(sql`SELECT id FROM stores WHERE id=${s}`)).rows.length)throw new BusinessError('STORE_NOT_FOUND','门店不存在',404);return fn(tx,a);});
 }catch(e){throw exitError(e)||e;}}
 private checkOffset(offset:number){if(!Number.isInteger(offset)||offset<0||offset>10000)throw new BusinessError('INVALID_OFFSET','请核实列表页码',400);}
 private async summary(tx:Transaction,c:CaseRow):Promise<ExitCase>{
  const q=(await tx.execute<{v:ExitCase['summary']}>(sql`SELECT salon_exit_summary(${c.store_id},${c.id}) AS v`)).rows[0].v;
  const events=(await tx.execute<{kind:string;message:string;created_at:string}>(sql`SELECT kind,message,created_at FROM exit_events WHERE case_id=${c.id} ORDER BY created_at,id`)).rows;
  return {id:c.id,storeId:c.store_id,kind:c.kind,version:c.version,status:c.status,startedAt:new Date(c.started_at).toISOString(),startDay:String(c.start_day).slice(0,10),deadlineDay:String(c.deadline_day).slice(0,10),contact:c.contact,notice:c.notice,reason:c.reason,plan:c.plan,ownerId:c.owner_id,platformUserId:c.platform_user_id,summary:q,escalated:events.some(e=>e.kind==='escalated'),events:events.map(e=>({kind:e.kind,message:e.message,createdAt:new Date(e.created_at).toISOString()}))};
 }
 async list(token:string,s:string,client:Client,offset=0):Promise<ExitList>{this.checkOffset(offset);return this.scope(token,s,client,async tx=>{await tx.execute(sql`SELECT salon_exit_tick(${s})`);const rows=(await tx.execute<CaseRow>(sql`SELECT *,start_day::text,deadline_day::text FROM exit_cases WHERE store_id=${s} ORDER BY started_at DESC,id DESC LIMIT 51 OFFSET ${offset}`)).rows;return {items:await Promise.all(rows.slice(0,50).map(c=>this.summary(tx,c))),hasMore:rows.length>50,offset};});}
 private async detail(tx:Transaction,s:string,id:string,owner:boolean,actor:string,offset=0):Promise<ExitDetail>{
  const c=(await tx.execute<CaseRow>(sql`SELECT *,start_day::text,deadline_day::text FROM exit_cases WHERE store_id=${s} AND id=${id}`)).rows[0];if(!c)throw new BusinessError('EXIT_NOT_FOUND','交接案件不存在或无权访问',404);
  const rows=(await tx.execute<{member_id:string;member_no:string;personal_encrypted:string|null;redacted_at:string|null}>(sql`SELECT * FROM exit_recipients WHERE case_id=${id} ORDER BY member_id LIMIT 101 OFFSET ${offset}`)).rows;
  const recipients:ExitRecipient[]=[];for(const r of rows.slice(0,100)){
   const personal=owner&&r.personal_encrypted?JSON.parse(this.decrypt(r.personal_encrypted)):{name:null,phone:null,phoneMasked:null};
   const notices=(await tx.execute<{id:string;channel:string;result:string;occurred_at:string;evidence_encrypted:string}>(sql`SELECT * FROM exit_notices WHERE case_id=${id} AND member_id=${r.member_id} ORDER BY created_at DESC,id DESC`)).rows;
   recipients.push({memberId:r.member_id,memberNo:r.member_no,name:personal.name,phone:personal.phone,phoneMasked:personal.phoneMasked,redacted:!!r.redacted_at,result:notices.some(n=>n.result==='reached')?'reached':notices[0]?.result||'pending',notices:notices.map(n=>({id:n.id,channel:n.channel,result:n.result,occurredAt:new Date(n.occurred_at).toISOString(),...owner?{evidence:JSON.parse(this.decrypt(n.evidence_encrypted)).evidence}:{}}))});
  }
  const allLots=(await tx.execute<{v:(ExitLot&{lastTransferId?:string})[]}>(sql`SELECT salon_exit_lots(${s}) AS v`)).rows[0].v,lots:ExitLot[]=[];
  for(const l of allLots.slice(offset,offset+100)){
   const p=(await tx.execute<{public_plan:{responsibleParty:string;contact:string;reviewDay:string};evidence_encrypted:string}>(sql`SELECT * FROM exit_lot_plans WHERE case_id=${id} AND lot_id=${l.id} AND snapshot_hash=${l.snapshotHash} ORDER BY created_at DESC,id DESC LIMIT 1`)).rows[0];
   const note=p?JSON.parse(this.decrypt(p.evidence_encrypted)):null;
   lots.push({...l,arranged:!!p&&p.public_plan.reviewDay>=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}),plan:p?{...p.public_plan,arrangement:note.arrangement,...owner?{consentEvidence:note.consentEvidence}:{}}:null});
  }
  const grants=(await tx.execute<{id:string;grantee_id:string;scopes:ExitDetail['grants'][number]['scopes'];expires_at:string;revoked:boolean;active:boolean}>(sql`SELECT g.*,EXISTS(SELECT 1 FROM exit_grant_revocations r WHERE r.grant_id=g.id) AS revoked,salon_exit_grant_active(g.id) AS active FROM exit_export_grants g WHERE g.case_id=${id} ORDER BY created_at DESC LIMIT 100`)).rows;
  const exports=(await tx.execute<{id:string;scopes:ExitDetail['exports'][number]['scopes'];filename:string;hash:string;row_count:number;created_at:string;expires_at:string;expired:boolean;purged:boolean}>(sql`SELECT j.*,j.expires_at<=clock_timestamp() AS expired,NOT EXISTS(SELECT 1 FROM exit_export_payloads p WHERE p.job_id=j.id) AS purged FROM exit_export_jobs j WHERE j.case_id=${id} AND j.created_by=${actor} ORDER BY j.created_at DESC LIMIT 100`)).rows;
  const handlers=(await tx.execute<{id:string;role:string}>(sql`SELECT p.user_id AS id,p.role FROM platform_accounts p JOIN users u ON u.id=p.user_id AND u.status='active' WHERE p.role='admin'`)).rows;
  const policy=(await tx.execute<{version:number;contact_copy_days:number;basis:string}>(sql`SELECT * FROM exit_retention_policies ORDER BY version DESC LIMIT 1`)).rows[0];
  return {case:await this.summary(tx,c),recipients,lots,offset,hasMore:rows.length>100||allLots.length>offset+100,grants:grants.map(g=>({id:g.id,granteeId:g.grantee_id,scopes:g.scopes,expiresAt:new Date(g.expires_at).toISOString(),revoked:g.revoked,active:g.active})),exports:exports.map(j=>({id:j.id,scopes:j.scopes,filename:j.filename,hash:j.hash,rowCount:j.row_count,createdAt:new Date(j.created_at).toISOString(),expiresAt:new Date(j.expires_at).toISOString(),expired:j.expired,purged:j.purged})),handlers,retentionPolicy:policy?{version:policy.version,contactCopyDays:policy.contact_copy_days,basis:policy.basis}:null};
 }
 get(token:string,s:string,id:string,client:Client,offset=0){this.checkOffset(offset);return this.scope(token,s,client,async(tx,a)=>{await tx.execute(sql`SELECT salon_exit_tick(${s})`);await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${s},${a.userId},'exit.viewed',${id})`);return this.detail(tx,s,id,client==='owner',a.userId,offset);});}
 private async roster(tx:Transaction,s:string){const rows=(await tx.execute<{v:{id:string;member_no:string;display_name:string;phone_encrypted:string|null;phone_masked:string|null}[]|null}>(sql`SELECT salon_exit_roster(${s}) AS v`)).rows[0].v||[];return rows.map(r=>({memberId:r.id,memberNo:r.member_no,encrypted:this.encrypted({name:r.display_name,phone:r.phone_encrypted?this.decrypt(r.phone_encrypted):null,phoneMasked:r.phone_masked})}));}
 private mutate(token:string,s:string,id:string,op:string,b:Record<string,unknown>,client:Client){return this.scope(token,s,client,async(tx,a)=>{
  const body={...b,requestHash:digest(JSON.stringify({actor:a.userId,id:op==='start'?undefined:id,op,b})),encrypted:this.encrypted(b),...(op==='start'||op==='sync'?{recipients:await this.roster(tx,s)}:{})};
  const result=(await tx.execute<{id:string}>(sql`SELECT salon_exit_command(${s},${id},${op},${JSON.stringify(body)}::jsonb) AS id`)).rows[0].id;
  return this.detail(tx,s,op==='start'?result:id,client==='owner',a.userId);
 });}
 start(token:string,s:string,raw:unknown,client:Client){return this.mutate(token,s,randomUUID(),'start',exitStartInput.parse(raw),client);}
 event(token:string,s:string,id:string,raw:unknown,client:Client){const b=exitEventInput.parse(raw);return this.mutate(token,s,id,b.action,b,client);}
 notice(token:string,s:string,id:string,raw:unknown,client:Client){return this.mutate(token,s,id,'notice',exitNoticeInput.parse(raw),client);}
 plan(token:string,s:string,id:string,raw:unknown,client:Client){return this.mutate(token,s,id,'plan',exitPlanInput.parse(raw),client);}
 grant(token:string,s:string,id:string,raw:unknown){return this.mutate(token,s,id,'grant',exitGrantInput.parse(raw),'owner');}
 revoke(token:string,s:string,id:string,raw:unknown){return this.mutate(token,s,id,'revoke',exitRevokeInput.parse(raw),'owner');}
 redact(token:string,s:string,id:string,raw:unknown){return this.mutate(token,s,id,'retention',exitRetentionInput.parse(raw),'platform');}
 export(token:string,s:string,id:string,raw:unknown,client:Client){const b=exitExportInput.parse(raw);return this.scope(token,s,client,async(tx,a)=>{
  const rows=(await tx.execute<{v:Record<string,unknown>[]}>(sql`SELECT salon_exit_export_rows(${s},${id},ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(b.scopes)}::jsonb)),${b.grantId}) AS v`)).rows[0].v;
  const cell=(v:unknown)=>{const t=String(v??'');return '"'+(/^[\s\uFEFF]*[=+\-@]/.test(t)?"'"+t:t).replaceAll('"','""')+'"';};
  const header=['类别','编号','关联来源','会员编号','本金或金额（分）','赠额（分）','待核实额（分）','次数','状态','时间','详情'];
  const csv='\uFEFF'+[header,...rows.map(r=>[r.kind,r.id,r.source_id,r.member_id,r.amount,r.bonus,r.unknown,r.uses,r.state,r.at,r.kind==='contact'&&r.details?JSON.stringify(JSON.parse(this.decrypt(String(r.details)))):r.details])].map(r=>r.map(cell).join(',')).join('\r\n')+'\r\n';
  if(Buffer.byteLength(csv)>2*1024*1024)throw new BusinessError('EXIT_TOO_LARGE','导出超过2MB，请按试点方案分批',409);
  const body={...b,requestHash:digest(JSON.stringify({actor:a.userId,id,b})),filename:'退出交接-'+id+'.csv',hash:digest(csv),rowCount:rows.length,encrypted:this.encrypted({csv})};
  await tx.execute(sql`SELECT salon_exit_command(${s},${id},'export',${JSON.stringify(body)}::jsonb)`);return this.detail(tx,s,id,client==='owner',a.userId);
 });}
 download(token:string,s:string,id:string,job:string,client:Client):Promise<ExitDownload>{return this.scope(token,s,client,async tx=>{const r=(await tx.execute<{v:{filename:string;hash:string;rowCount:number;encrypted:string}}>(sql`SELECT salon_exit_download(${s},${id},${job}) AS v`)).rows[0].v;const csv=JSON.parse(this.decrypt(r.encrypted)).csv as string;if(digest(csv)!==r.hash)throw new Error('Export integrity mismatch');return {filename:r.filename,hash:r.hash,rowCount:r.rowCount,csv};});}
 policy(token:string,s:string,raw:unknown){const b=exitRetentionPolicyInput.parse(raw);return this.scope(token,s,'platform',async(tx,a)=>{await tx.execute(sql`SELECT salon_exit_retention_policy(${JSON.stringify({...b,requestHash:digest(JSON.stringify({actor:a.userId,b}))})}::jsonb)`);return {ok:true};});}
 async customer(token:string,s:string):Promise<CustomerExitNotice>{const a=await this.options.onboarding.authenticate(token,'customer');return withPrincipal(this.options.db,a,async tx=>(await tx.execute<{v:CustomerExitNotice}>(sql`SELECT salon_customer_exit_notice(${s}) AS v`)).rows[0].v);}
}
