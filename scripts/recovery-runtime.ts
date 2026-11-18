import {createCipheriv,createDecipheriv,createHash,randomBytes,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {readFile,writeFile,mkdir,stat,readdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {promisify} from 'node:util';
import {Pool,type PoolClient} from 'pg';
import {z} from 'zod';
import {postgresBinaries} from './postgres-runtime';

const run=promisify(execFile),limit=256*1024*1024;
export const sha=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
const hex=z.string().regex(/^[a-f0-9]{64}$/),uid=z.uuid();
const fingerprints=z.record(z.string().regex(/^[a-z_][a-z0-9_]*$/),z.object({count:z.number().int().nonnegative(),hash:hex}));
const file=z.object({name:z.string().regex(/^[a-zA-Z0-9_.-]{1,100}$/).refine(v=>v!=='.'&&v!=='..'),content:z.string(),hash:hex});
const backupSchema=z.object({version:z.literal(1),kind:z.literal('backup'),id:uid,source:hex,startedAt:z.iso.datetime(),completedAt:z.iso.datetime(),dataKeyHash:hex,dump:z.string(),dumpHash:hex,tables:fingerprints,files:z.array(file)});
type Backup=z.infer<typeof backupSchema>;
const cashTables=['cash_entries','cash_refunds','prepay_closures','card_return_receipts','subscription_orders','subscription_refund_payments'];
const securityTables=['users','platform_accounts','auth_identities','store_staff','member_bindings','support_access_grants','support_grant_members','member_import_grants','payment_capabilities','store_prepay_states','store_operation_events','store_subject_versions','subject_changes','subject_lot_acceptances','benefit_transfers','member_recovery_requests','member_recovery_events','exit_cases','pilot_programs','pilot_evidence','pilot_reviews','pilot_order_facts','pilot_day_reports','pilot_issues','pilot_issue_events','pilot_commercial'];
const witnessSchema=z.object({version:z.literal(1),kind:z.literal('witness'),backupId:uid,source:hex,capturedAt:z.iso.datetime(),
 attempts:z.array(z.object({id:uid,storeId:uid})),refunds:z.array(z.object({id:uid,storeId:uid})),
 cash:fingerprints,security:fingerprints,
 redactions:z.array(z.object({case_id:uid,member_id:uid,redacted_at:z.string()})),
 revocations:z.array(z.object({grant_id:uid,store_id:uid,revoked_by:uid,created_at:z.string()}))});
type Witness=z.infer<typeof witnessSchema>;
function key(value:string){return Buffer.from(hex.parse(value),'hex');}
// Authenticated encryption covers metadata, dump, and files. Keys and source passwords
// never go into process arguments, logs, or a plaintext archive.
export function seal(value:unknown,secret:string){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key(secret),iv);const data=Buffer.concat([c.update(JSON.stringify(value),'utf8'),c.final()]);return Buffer.concat([Buffer.from('SALONR01'),iv,c.getAuthTag(),data]);}
export function unseal(value:Buffer,secret:string):unknown{if(value.length>limit||value.subarray(0,8).toString()!=='SALONR01')throw new Error('RECOVERY_ARCHIVE_INVALID');const c=createDecipheriv('aes-256-gcm',key(secret),value.subarray(8,20));c.setAuthTag(value.subarray(20,36));return JSON.parse(Buffer.concat([c.update(value.subarray(36)),c.final()]).toString('utf8'));}
async function open(path:string,secret:string){if((await stat(path)).size>limit)throw new Error('RECOVERY_ARCHIVE_TOO_LARGE');return unseal(await readFile(path),secret);}
async function save(path:string,value:unknown,secret:string){const data=seal(value,secret);if(data.length>limit)throw new Error('RECOVERY_ARCHIVE_TOO_LARGE');await writeFile(path,data,{flag:'wx',mode:0o600});return sha(data);}
function connection(url:string){const u=new URL(url);if(!['postgres:','postgresql:'].includes(u.protocol))throw new Error('RECOVERY_DATABASE_URL_INVALID');return {host:u.hostname,port:u.port||'5432',database:decodeURIComponent(u.pathname.slice(1)),user:decodeURIComponent(u.username),password:decodeURIComponent(u.password)};}
async function identity(c:PoolClient){return sha(JSON.stringify((await c.query('SELECT system_identifier::text AS system,current_database() AS database FROM pg_control_system()')).rows[0]));}
async function verifyMigrations(c:PoolClient){
 const directory=resolve('packages/db/migrations'),names=(await readdir(directory)).filter(n=>n.endsWith('.sql')).sort();
 const rows=(await c.query<{name:string;checksum:string}>('SELECT name,checksum FROM schema_migrations ORDER BY name')).rows;
 if(rows.length!==names.length)throw new Error('RECOVERY_MIGRATIONS_MISMATCH');
 for(let i=0;i<names.length;i++)if(rows[i].name!==names[i]||rows[i].checksum!==sha(await readFile(join(directory,names[i]))))throw new Error('RECOVERY_MIGRATIONS_MISMATCH');
}
async function tools(){const b=await postgresBinaries();try{await stat(b.pgdump);await stat(b.pgrestore);}catch{throw new Error('RECOVERY_TOOLS_MISSING');}return b;}
function cliConnection(url:string){const c=connection(url);return {args:['--host',c.host,'--port',c.port,'--username',c.user,'--dbname',c.database,'--no-password'],env:{...process.env,PGPASSWORD:c.password,PGCONNECT_TIMEOUT:'5'}};}
async function snapshot<T>(url:string,fn:(c:PoolClient)=>Promise<T>){const p=new Pool({connectionString:url}),c=await p.connect();try{await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');const v=await fn(c);await c.query('COMMIT');return v;}finally{c.release();await p.end();}}
async function tablePrints(c:PoolClient,tables?:string[]){
 const names=tables||(await c.query<{tablename:string}>("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map(r=>r.tablename);
 const out:z.infer<typeof fingerprints>={};
 for(const t of names){if(!/^[a-z_][a-z0-9_]*$/.test(t))throw new Error('RECOVERY_TABLE_INVALID');if(!(await c.query('SELECT to_regclass($1) AS t',[t])).rows[0].t)continue;
  const filter=tables&&['prepay_closures','card_return_receipts'].includes(t)?" WHERE funding_mode='cash'":'';
  const source=tables&&t==='exit_cases'?'(SELECT id,store_id,kind,status FROM public.exit_cases)':`public."${t}"`;
  const r=(await c.query<{count:string;hash:string}>(`SELECT count(*)::text,COALESCE(string_agg(h,'' ORDER BY h),'') AS hash FROM (SELECT md5(row_to_json(r)::text) h FROM ${source} r${filter}) q`)).rows[0];out[t]={count:Number(r.count),hash:sha(r.hash)};
 }return out;
}
export async function backupDatabase(o:{url:string;path:string;backupKey:string;dataKey:string;files?:Record<string,string>}){
 if(o.backupKey===o.dataKey)throw new Error('RECOVERY_SEPARATE_KEY_REQUIRED');key(o.dataKey);key(o.backupKey);
 const {pgdump,alias}=await tools(),startedAt=new Date().toISOString();
 const value=await snapshot(o.url,async c=>{
  await verifyMigrations(c);
  const snapshotId=(await c.query<{id:string}>('SELECT pg_export_snapshot() AS id')).rows[0].id,conn=cliConnection(o.url);
  const {stdout}=await run(pgdump,[...conn.args,'--format=custom','--snapshot',snapshotId],{encoding:'buffer',maxBuffer:limit/2,timeout:120000,windowsHide:true,cwd:alias,env:conn.env});
  const files:Backup['files']=[];
  for(const [name,path] of Object.entries(o.files||{})){if((await stat(path)).size>8*1024*1024)throw new Error('RECOVERY_FILE_TOO_LARGE');const data=await readFile(path);files.push(file.parse({name,content:data.toString('base64'),hash:sha(data)}));}
  return backupSchema.parse({version:1,kind:'backup',id:randomUUID(),source:await identity(c),startedAt,completedAt:new Date().toISOString(),dataKeyHash:sha(o.dataKey),dump:stdout.toString('base64'),dumpHash:sha(stdout),tables:await tablePrints(c),files});
 });
 const hash=await save(o.path,value,o.backupKey);return {id:value.id,hash,startedAt:value.startedAt,completedAt:value.completedAt,tables:Object.keys(value.tables).length,files:value.files.map(f=>({name:f.name,hash:f.hash}))};
}
export async function captureWitness(o:{url:string;backupPath:string;path:string;backupKey:string}){
 const b=backupSchema.parse(await open(o.backupPath,o.backupKey));
 const value=await snapshot(o.url,async c=>{
  if(await identity(c)!==b.source)throw new Error('RECOVERY_WRONG_SOURCE');
  return witnessSchema.parse({version:1,kind:'witness',backupId:b.id,source:b.source,capturedAt:new Date().toISOString(),
   attempts:(await c.query('SELECT id,store_id AS "storeId" FROM payment_attempts ORDER BY id')).rows,
   refunds:(await c.query('SELECT id,store_id AS "storeId" FROM channel_refund_cases ORDER BY id')).rows,
   cash:await tablePrints(c,cashTables),security:await tablePrints(c,securityTables),
   redactions:(await c.query('SELECT case_id,member_id,redacted_at::text FROM exit_recipients WHERE redacted_at IS NOT NULL ORDER BY case_id,member_id')).rows,
   revocations:(await c.query('SELECT grant_id,store_id,revoked_by,created_at::text FROM exit_grant_revocations ORDER BY grant_id')).rows});
 });
 return {hash:await save(o.path,value,o.backupKey),capturedAt:value.capturedAt,attempts:value.attempts.length,refunds:value.refunds.length,redactions:value.redactions.length};
}
async function witness(path:string,secret:string,b:Backup){const data=await readFile(path);const w=witnessSchema.parse(unseal(data,secret));if(w.backupId!==b.id||w.source!==b.source||Date.parse(w.capturedAt)<Date.parse(b.completedAt))throw new Error('RECOVERY_WITNESS_MISMATCH');return {w,hash:sha(data)};}
async function quarantine(c:PoolClient,b:Backup,hash:string,operator:string,w:Witness){
 await c.query('UPDATE recovery_control SET quarantined=true,backup_id=$1,witness_hash=$2,backup_at=$3,witness_at=$4,restored_at=clock_timestamp(),released_at=NULL,released_by=NULL',[b.id,hash,b.startedAt,w.capturedAt]);
 await c.query("INSERT INTO recovery_events(backup_id,kind,operator,evidence) VALUES($1,'restored',$2,$3)",[b.id,operator,JSON.stringify({dumpHash:b.dumpHash})]);
 // Recovered login sessions, support grants, and cached exports must not resurrect.
 await c.query('DELETE FROM exit_export_payloads');
 await c.query('UPDATE sessions SET expires_at=least(expires_at,clock_timestamp())');
}
export async function restoreDatabase(o:{serverUrl:string;backupPath:string;witnessPath:string;backupKey:string;dataKey:string;directory:string;operator:string}){
 const b=backupSchema.parse(await open(o.backupPath,o.backupKey));if(sha(o.dataKey)!==b.dataKeyHash)throw new Error('RECOVERY_DATA_KEY_MISMATCH');
 const {w,hash}=await witness(o.witnessPath,o.backupKey,b),data=Buffer.from(b.dump,'base64');if(sha(data)!==b.dumpHash)throw new Error('RECOVERY_DUMP_HASH_MISMATCH');
 const {pgrestore,alias}=await tools();
 for(const f of b.files)if(sha(Buffer.from(f.content,'base64'))!==f.hash)throw new Error('RECOVERY_FILE_HASH_MISMATCH');
 const directory=resolve(o.directory);await mkdir(directory); // exclusive, never overwrite an existing target
 const server=new URL(o.serverUrl);if(!['127.0.0.1','localhost','[::1]'].includes(server.hostname))throw new Error('RECOVERY_TARGET_MUST_BE_LOCAL');
 const name='recovery_'+randomUUID().replaceAll('-',''),p=new Pool({connectionString:o.serverUrl});
 try{const role=(await p.query("SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname='salon_runtime'")).rows[0];if(!role||role.rolsuper||role.rolbypassrls)throw new Error('RECOVERY_RUNTIME_ROLE_UNSAFE');await p.query(`CREATE DATABASE "${name}" TEMPLATE template0`);await p.query(`REVOKE CONNECT ON DATABASE "${name}" FROM PUBLIC,salon_runtime`);}finally{await p.end();}
 server.pathname='/'+name;const url=server.toString(),conn=cliConnection(url);
 // pg_restore consumes the archive through stdin: no unencrypted dump on disk.
 await new Promise<void>((done,reject)=>{const child=execFile(pgrestore,[...conn.args,'--no-owner','--single-transaction'],{maxBuffer:4096,timeout:120000,windowsHide:true,cwd:alias,env:conn.env},error=>error?reject(new Error('RECOVERY_RESTORE_FAILED: isolated target retained')):done());child.stdin!.on('error',()=>{});child.stdin!.end(data);});
 const target=new Pool({connectionString:url}),c=await target.connect();
 try{
  // Compare before intentionally changing the quarantine, expiry, and privacy state.
  const actual=await tablePrints(c);if(JSON.stringify(actual)!==JSON.stringify(b.tables))throw new Error('RECOVERY_TABLE_HASH_MISMATCH');
  await verifyMigrations(c);
  await c.query('BEGIN');try{
   await quarantine(c,b,hash,o.operator,w);
   for(const r of w.redactions)await c.query('UPDATE exit_recipients SET personal_encrypted=NULL,redacted_at=$3::timestamptz WHERE case_id=$1 AND member_id=$2',[r.case_id,r.member_id,r.redacted_at]);
   for(const r of w.revocations)await c.query('INSERT INTO exit_grant_revocations(grant_id,store_id,revoked_by,created_at) SELECT $1,$2,$3,$4::timestamptz WHERE EXISTS(SELECT 1 FROM exit_export_grants WHERE id=$1) ON CONFLICT DO NOTHING',[r.grant_id,r.store_id,r.revoked_by,r.created_at]);
   await c.query(`GRANT CONNECT ON DATABASE "${name}" TO salon_runtime`);
   await c.query('COMMIT');
  }catch(e){await c.query('ROLLBACK');throw e;}
  for(const f of b.files)await writeFile(join(directory,f.name),Buffer.from(f.content,'base64'),{flag:'wx',mode:0o600});
  await writeFile(join(directory,'recovery.json'),JSON.stringify({version:1,database:name,backupId:b.id,witnessHash:hash,startedAt:b.startedAt,restoredAt:new Date().toISOString(),files:b.files.map(f=>({name:f.name,hash:f.hash}))},null,2),{flag:'wx',mode:0o600});
  return {url,name,backupId:b.id,witnessHash:hash,directory,tables:Object.keys(b.tables).length};
 }finally{c.release();await target.end();}
}
export const requiredChecks=['channel-statements','cash-vouchers','privacy-journal','permissions','support-drill','merchant-device','customer-device'] as const;
const checkSchema=z.object({kind:z.enum(requiredChecks),operator:z.string().trim().min(2).max(100),evidence:z.string().trim().min(12).max(1000)}).strict();
async function controlled<T>(url:string,fn:(c:PoolClient,s:{backup_id:string;witness_hash:string;quarantined:boolean})=>Promise<T>){const p=new Pool({connectionString:url}),c=await p.connect();try{await c.query('BEGIN');const s=(await c.query('SELECT * FROM recovery_control FOR UPDATE')).rows[0];if(!s?.backup_id||!s.quarantined)throw new Error('RECOVERY_NOT_QUARANTINED');const v=await fn(c,s);await c.query('COMMIT');return v;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();await p.end();}}
export async function recordRecoveryCheck(url:string,input:unknown,secret:string){const v=checkSchema.parse(input);return controlled(url,async(c,s)=>{await c.query('INSERT INTO recovery_events(backup_id,kind,operator,evidence) VALUES($1,$2,$3,$4)',[s.backup_id,v.kind,v.operator,JSON.stringify({witnessHash:s.witness_hash,sealed:seal(v.evidence,secret).toString('base64')})]);return {recorded:true};});}
async function status(c:PoolClient,s:{backup_id:string;witness_hash:string},w:Witness){
 const missingAttempts:string[]=[],missingRefunds:string[]=[];
 for(const r of w.attempts)if(!(await c.query('SELECT id FROM payment_attempts WHERE id=$1 AND store_id=$2',[r.id,r.storeId])).rowCount)missingAttempts.push(r.id);
 for(const r of w.refunds)if(!(await c.query('SELECT id FROM channel_refund_cases WHERE id=$1 AND store_id=$2',[r.id,r.storeId])).rowCount)missingRefunds.push(r.id);
 const cash=await tablePrints(c,cashTables),cashDifferences=Object.keys(w.cash).filter(t=>JSON.stringify(w.cash[t])!==JSON.stringify(cash[t]));
 const security=await tablePrints(c,securityTables),securityDifferences=Object.keys(w.security).filter(t=>JSON.stringify(w.security[t])!==JSON.stringify(security[t]));
 const pendingPayments=Number((await c.query("SELECT count(*) FROM payment_attempts WHERE state IN ('created','pending','unknown','review')")).rows[0].count);
 const pendingRefunds=Number((await c.query("SELECT count(*) FROM channel_refund_items WHERE state<>'succeeded' OR application_state<>'applied'")).rows[0].count);
 const unappliedFunds=Number((await c.query('SELECT count(*) FROM payment_fund_records WHERE NOT salon_fund_applied(id) AND salon_fund_outstanding(id)>0')).rows[0].count);
 const pendingSoftwareRefunds=Number((await c.query('SELECT count(*) FROM subscription_refund_cases r WHERE amount_fen>0 AND NOT EXISTS(SELECT 1 FROM subscription_refund_payments p WHERE p.case_id=r.id)')).rows[0].count);
 const balanceDifferences=Number((await c.query(`SELECT count(*) FROM benefit_accounts a WHERE
 (a.principal_fen::numeric,a.bonus_fen::numeric,a.unknown_fen::numeric) IS DISTINCT FROM
 (SELECT ROW(COALESCE(sum(remaining_principal_fen),0),COALESCE(sum(remaining_bonus_fen),0),COALESCE(sum(remaining_unknown_fen),0)) FROM benefit_lots l WHERE l.store_id=a.store_id AND l.member_id=a.member_id)`)).rows[0].count);
 const checks=(await c.query<{kind:string}>("SELECT DISTINCT kind FROM recovery_events WHERE backup_id=$1 AND evidence->>'witnessHash'=$2",[s.backup_id,s.witness_hash])).rows.map(r=>r.kind),missingChecks=requiredChecks.filter(k=>!checks.includes(k));
 const runtime=(await c.query("SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname='salon_runtime'")).rows[0];
 const permissionsUnsafe=!runtime||runtime.rolsuper||runtime.rolbypassrls||(await c.query("SELECT count(*) FROM pg_class WHERE oid IN ('benefit_lots'::regclass,'cash_entries'::regclass,'payment_attempts'::regclass,'channel_refund_items'::regclass,'recovery_control'::regclass,'exit_recipients'::regclass) AND (NOT relrowsecurity OR NOT relforcerowsecurity)")).rows[0].count!=='0'||(await c.query("SELECT has_table_privilege('salon_runtime','recovery_control','UPDATE') AS unsafe")).rows[0].unsafe;
 const blockers={missingAttempts,missingRefunds,cashDifferences,securityDifferences,pendingPayments,pendingRefunds,unappliedFunds,pendingSoftwareRefunds,balanceDifferences,missingChecks,permissionsUnsafe};
 const alerts=[...(pendingPayments?[{code:'PAYMENTS_UNRESOLVED',count:pendingPayments}]:[]),...(pendingRefunds+pendingSoftwareRefunds?[{code:'REFUNDS_UNRESOLVED',count:pendingRefunds+pendingSoftwareRefunds}]:[]),...(missingAttempts.length+missingRefunds.length?[{code:'INTENTS_MISSING',count:missingAttempts.length+missingRefunds.length}]:[]),...(cashDifferences.length?[{code:'CASH_EVIDENCE_MISMATCH',count:cashDifferences.length}]:[]),...(balanceDifferences?[{code:'BENEFIT_BALANCE_MISMATCH',count:balanceDifferences}]:[])];
 const timing=(await c.query<{snapshotToWitnessSeconds:number;witnessAgeSeconds:number}>('SELECT extract(epoch FROM witness_at-backup_at)::float8 AS "snapshotToWitnessSeconds",extract(epoch FROM clock_timestamp()-witness_at)::float8 AS "witnessAgeSeconds" FROM recovery_control')).rows[0];
 if(securityDifferences.length)alerts.push({code:'SECURITY_STATE_MISMATCH',count:securityDifferences.length});
 return {...blockers,alerts,...timing,ready:!missingAttempts.length&&!missingRefunds.length&&!cashDifferences.length&&!securityDifferences.length&&!pendingPayments&&!pendingRefunds&&!unappliedFunds&&!pendingSoftwareRefunds&&!balanceDifferences&&!missingChecks.length&&!permissionsUnsafe};
}
export async function recoveryStatus(o:{url:string;witnessPath:string;backupKey:string;release?:{operator:string}}){const raw=await readFile(o.witnessPath),w=witnessSchema.parse(unseal(raw,o.backupKey));return controlled(o.url,async(c,s)=>{if(w.backupId!==s.backup_id||sha(raw)!==s.witness_hash)throw new Error('RECOVERY_WITNESS_MISMATCH');const v=await status(c,s,w);if(o.release){if(!v.ready)throw new Error('RECOVERY_BLOCKED');z.string().trim().min(2).max(100).parse(o.release.operator);await c.query("INSERT INTO recovery_events(backup_id,kind,operator,evidence) VALUES($1,'released',$2,$3)",[s.backup_id,o.release.operator,JSON.stringify(v)]);await c.query('UPDATE recovery_control SET quarantined=false,released_at=clock_timestamp(),released_by=$1',[o.release.operator]);}return v;});}
