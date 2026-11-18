import {afterAll,beforeAll,it,expect} from 'vitest';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {Pool} from 'pg';
import {sql} from 'drizzle-orm';
import {connectDatabase,withPrincipal} from '@salon/db';
import {Onboarding,Payments,ChannelRefunds,CashTopups,MemberIdentity,OperationCases} from '@salon/business';
import {provisionAdmin} from '../packages/business/src/provision-admin';
import {DevelopmentWechatLogin} from '../apps/api/src/wechat';
import {createApplication} from '../apps/api/src/app';
import {migrate} from '../packages/db/src/migrate';
import {purchaseFixture} from './channel-purchases-fixture';
import {emptyExitFixture,exitStart} from './exit-fixture';
import {backupDatabase,captureWitness,restoreDatabase,recoveryStatus,recordRecoveryCheck,requiredChecks,seal,unseal,sha} from '../scripts/recovery-runtime';

const key=randomBytes(32).toString('hex'),backupKey=randomBytes(32).toString('hex');
let c:ReturnType<typeof connectDatabase>,root:Pool,admin:string,directory:string;
const originalAdmin=process.env.TEST_ADMIN_DATABASE_URL!,originalRuntime=process.env.TEST_DATABASE_URL!;
beforeAll(async()=>{const p=new Pool({connectionString:originalAdmin}),name='t30_source_'+randomUUID().replaceAll('-','');try{await p.query(`CREATE DATABASE "${name}" TEMPLATE template0`);}finally{await p.end();}const au=new URL(originalAdmin),ru=new URL(originalRuntime);au.pathname=ru.pathname='/'+name;process.env.TEST_ADMIN_DATABASE_URL=au.toString();process.env.TEST_DATABASE_URL=ru.toString();await migrate(au.toString());await migrate(au.toString());c=connectDatabase(ru.toString());root=new Pool({connectionString:au.toString()});directory=await mkdtemp(resolve('.local','t30-drill-'));await provisionAdmin(au.toString(),'t30@test.local','t30-password-only');const o=new Onboarding({db:c.db,encryptionKey:key,wechat:new DevelopmentWechatLogin()});admin=(await o.loginAdmin('t30@test.local','t30-password-only')).token;});
afterAll(async()=>{await c?.pool.end();await root?.end();process.env.TEST_ADMIN_DATABASE_URL=originalAdmin;process.env.TEST_DATABASE_URL=originalRuntime;});
it('拒绝错误密钥、篡改档案和与数据密钥共用的备份密钥',async()=>{
 const b=seal({private:'synthetic-secret'},backupKey);expect(JSON.stringify(unseal(b,backupKey))).toContain('synthetic-secret');expect(()=>unseal(b,key)).toThrow();const bad=Buffer.from(b);bad[bad.length-1]^=1;expect(()=>unseal(bad,backupKey)).toThrow();
 await expect(backupDatabase({url:process.env.TEST_ADMIN_DATABASE_URL!,path:join(directory,'bad.enc'),backupKey:key,dataKey:key})).rejects.toThrow('RECOVERY_SEPARATE_KEY_REQUIRED');
});
it('真实pg_dump/restore后隔离核账，双渠道只查原号、退款与权益恰好一次，隐私事实不复活',async()=>{
 const started=Date.now(),source=process.env.TEST_ADMIN_DATABASE_URL!;
 const a=await purchaseFixture(c.db,key,admin,'alipay','stored_value',{storeName:'T30支付宝恢复店',price:'1000',bonus:'200'}),ap=await a.create();
 const w=await purchaseFixture(c.db,key,admin,'wechat','punch_card',{storeName:'T30微信恢复店',price:'1000'}),wp=await w.create();await w.payments.customerStart(w.customer,{paymentCode:wp.paymentCode!,requestId:randomUUID(),accepted:true});
 const refund=await purchaseFixture(c.db,key,admin,'alipay','stored_value',{storeName:'T30原路退款恢复店',price:'1000',bonus:'200'}),rp=await refund.create();refund.ali.succeed(rp.id.replaceAll('-',''));await refund.payments.recover(refund.owner,refund.store.id,rp.id,randomUUID());
 const refunds=new ChannelRefunds({db:c.db,onboarding:refund.onboarding,encryptionKey:key,alipay:refund.alipay}),target=await refunds.target(refund.owner,refund.store.id,'card',rp.id),rc=await refunds.create(refund.owner,refund.store.id,{requestId:randomUUID(),kind:'card',targetId:rp.id,amountFen:target.availableFen,snapshotHash:target.snapshotHash,rightsVerified:true,reason:'恢复测试核验原渠道退款和权益注销',evidence:'仅自动化协议测试，不代表真实渠道资金'});
 const cash=await purchaseFixture(c.db,key,admin,'alipay','stored_value',{storeName:'T30现金凭据恢复店',price:'1000',bonus:'200'}),reservation=await cash.topups.reserve(cash.owner,cash.store.id,cash.p.id,{requestId:randomUUID(),snapshotHash:cash.p.snapshotHash});await cash.topups.receive(cash.owner,cash.store.id,reservation.id,{requestId:randomUUID(),amountFen:'1000',cashReceived:true,receivedAt:new Date().toISOString()});
 const e=await emptyExitFixture(c.db,key,admin),ex=await e.exits.start(e.owner,e.store.id,{requestId:randomUUID(),...exitStart},'owner');
 const granted=await e.exits.grant(e.owner,e.store.id,ex.case.id,{requestId:randomUUID(),expectedVersion:ex.case.version,granteeId:(await e.onboarding.authenticate(admin,'platform')).userId,scopes:['contacts'],expiresAt:new Date(Date.now()+3600000).toISOString(),evidence:'仅合成恢复演练：指定管理员限时读取交接联系人'}),grantId=granted.grants[0].id;
 await e.exits.export(e.owner,e.store.id,ex.case.id,{requestId:randomUUID(),scopes:['contacts'],grantId:null},'owner');
 const complaint=await e.create('owner'),attachment=Buffer.from('%PDF-1.4\nT30 synthetic receipt\n%%EOF'),attached=await e.cases.upload(e.owner,e.store.id,complaint.id,{requestId:randomUUID(),expectedVersion:complaint.version,filename:'synthetic-receipt.pdf',mime:'application/pdf',base64:attachment.toString('base64')},'owner');
 const filePath=join(directory,'synthetic-config.txt');await writeFile(filePath,'T30 synthetic attachment\n');const backupPath=join(directory,'database.enc'),witnessPath=join(directory,'witness.enc');
 const backup=await backupDatabase({url:source,path:backupPath,backupKey,dataKey:key,files:{'synthetic-config.txt':filePath}});
 // The provider commits after the backup, while this restored copy never sees callbacks.
 a.ali.succeed(ap.id.replaceAll('-',''));w.wx.succeed(wp.id.replaceAll('-',''));await refunds.command(refund.owner,refund.store.id,rc.id,{requestId:randomUUID(),action:'submit'});
 // Simulate a post-backup contact-copy deletion; T29 tests cover its business eligibility.
 await root.query('UPDATE exit_recipients SET personal_encrypted=NULL,redacted_at=clock_timestamp() WHERE case_id=$1',[ex.case.id]);
 await e.exits.revoke(e.owner,e.store.id,ex.case.id,{requestId:randomUUID(),expectedVersion:granted.case.version,grantId,evidence:'仅合成恢复演练：备份点后实际撤销该份导出授权'});
 await captureWitness({url:source,backupPath,path:witnessPath,backupKey});
 await expect(restoreDatabase({serverUrl:source,backupPath,witnessPath,backupKey,dataKey:randomBytes(32).toString('hex'),directory:join(directory,'wrong-key'),operator:'自动化演练'})).rejects.toThrow('RECOVERY_DATA_KEY_MISMATCH');
 const restored=await restoreDatabase({serverUrl:source,backupPath,witnessPath,backupKey,dataKey:key,directory:join(directory,'restored'),operator:'自动化演练'});
 const ru=new URL(process.env.TEST_DATABASE_URL!);ru.pathname='/'+restored.name;const r=connectDatabase(ru.toString()),rr=new Pool({connectionString:restored.url});
 try{
  const app=await createApplication({db:r.db,encryptionKey:key,mode:'development',adminOrigin:'http://localhost:5173',ownerOrigin:'http://localhost:5174'});await app.listen(0,'127.0.0.1');const base=await app.getUrl();
  try{expect((await fetch(base+'/api/health')).status).toBe(200);for(const method of ['GET','POST'])expect((await fetch(base+'/api/auth/platform/me',{method})).status).toBe(503);const sealed=await fetch(base+'/api/auth/platform/me',{headers:{Origin:'http://localhost:5173'}});expect(sealed.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');expect(sealed.headers.get('cache-control')).toBe('no-store');expect((await fetch(base+'/api/payments/alipay/callback',{method:'POST',body:'lost-callback'})).status).toBe(503);}finally{await app.close();}
  await expect(r.db.execute(sql`UPDATE recovery_control SET quarantined=false`)).rejects.toThrow();
  expect((await rr.query('SELECT count(*) FROM sessions WHERE expires_at>now()')).rows[0].count).toBe('0');expect((await rr.query('SELECT personal_encrypted FROM exit_recipients WHERE case_id=$1',[ex.case.id])).rows[0].personal_encrypted).toBeNull();
  expect((await rr.query('SELECT count(*) FROM exit_export_payloads')).rows[0].count).toBe('0');expect((await rr.query('SELECT count(*) FROM exit_grant_revocations WHERE grant_id=$1',[grantId])).rows[0].count).toBe('1');
  expect(sha(await readFile(join(restored.directory,'synthetic-config.txt')))).toBe(sha(await readFile(filePath)));
  const o=new Onboarding({db:r.db,encryptionKey:key,wechat:new DevelopmentWechatLogin(),customerWechat:new DevelopmentWechatLogin('customer')}),owners=new Map<string,string>();for(const s of [a,w,refund,cash])owners.set(s.store.id,(await o.loginMerchant(s.ownerIdentity)).token);
  const eo=(await o.loginMerchant(e.identity)).token,download=await new OperationCases({db:r.db,onboarding:o,encryptionKey:key}).download(eo,e.store.id,complaint.id,attached.files[0].id,'owner');expect(sha(Buffer.from(download.base64,'base64'))).toBe(sha(attachment));
  const before=await recoveryStatus({url:restored.url,witnessPath,backupKey});expect(before).toMatchObject({pendingPayments:2,pendingRefunds:1,ready:false,cashDifferences:[]});
  await expect(recoveryStatus({url:restored.url,witnessPath,backupKey,release:{operator:'自动化演练'}})).rejects.toThrow('RECOVERY_BLOCKED');
  const callsBefore=a.ali.requests.filter(v=>v.method==='alipay.trade.precreate').length;
  for(const s of [a,w]){const id=s===a?ap.id:wp.id,p=new Payments({db:r.db,onboarding:o,encryptionKey:key,alipay:s.alipay,wechat:s.wechat});for(let i=0;i<3;i++)expect((await p.recover(owners.get(s.store.id)!,s.store.id,id,randomUUID())).applied).toBe(true);}
  expect(a.ali.requests.filter(v=>v.method==='alipay.trade.precreate')).toHaveLength(callsBefore);
  const refundSubmissions=refund.ali.requests.filter(v=>v.method==='alipay.trade.refund').length;
  const rf=new ChannelRefunds({db:r.db,onboarding:o,encryptionKey:key,alipay:refund.alipay});for(let i=0;i<3;i++)expect((await rf.command(owners.get(refund.store.id)!,refund.store.id,rc.id,{requestId:randomUUID(),action:'query'})).status).toBe('completed');expect(refund.ali.requests.filter(v=>v.method==='alipay.trade.refund')).toHaveLength(refundSubmissions);
  const amounts=(await rr.query('SELECT id,remaining_principal_fen::text p,remaining_bonus_fen::text b,remaining_uses u FROM benefit_lots WHERE id=ANY($1::uuid[]) ORDER BY id',[[ap.id,wp.id,rp.id]])).rows;
  expect(amounts.find(v=>v.id===ap.id)).toMatchObject({p:'1000',b:'200'});expect(amounts.find(v=>v.id===wp.id)).toMatchObject({u:3});expect(amounts.find(v=>v.id===rp.id)).toMatchObject({p:'0',b:'0'});expect(amounts).toHaveLength(3);
  const customer=await a.onboarding.authenticate(a.customer,'customer');expect((await withPrincipal(r.db,customer,tx=>tx.execute(sql`SELECT * FROM benefit_lots WHERE store_id=${w.store.id}`))).rows).toHaveLength(0);
  await expect(new MemberIdentity({db:r.db,onboarding:o,encryptionKey:key}).list(owners.get(a.store.id)!,w.store.id,{},true)).rejects.toThrow();
  const state=await recoveryStatus({url:restored.url,witnessPath,backupKey});expect(state).toMatchObject({pendingPayments:0,pendingRefunds:0,unappliedFunds:0,missingAttempts:[],missingRefunds:[],cashDifferences:[],permissionsUnsafe:false,ready:false});
  // Synthetic attestations exercise the release gate only. They do not sign off real devices.
  for(const kind of requiredChecks)await recordRecoveryCheck(restored.url,{kind,operator:'自动化协议演练',evidence:'synthetic fixture evidence; external acceptance remains pending'},backupKey);
  expect((await recoveryStatus({url:restored.url,witnessPath,backupKey,release:{operator:'自动化协议演练'}})).ready).toBe(true);
  expect((await rr.query('SELECT quarantined FROM recovery_control')).rows[0].quarantined).toBe(false);
  const report={version:1,scope:'synthetic local drill, not external acceptance',backupId:backup.id,tables:backup.tables,files:backup.files,databaseAttachments:1,elapsedMs:Date.now()-started,recoveredPayments:2,recoveredRefunds:1,duplicateQueries:6,remainingPrincipalFen:'2000',remainingBonusFen:'200',remainingPunchUses:3,privacyReplay:true,quarantineHttp:true,permissionRegression:true,external:{realChannels:'pending',realDevices:'pending',actualSupport:'pending',offsitePITR:'pending'}};
  await mkdir(resolve('.local'),{recursive:true});await writeFile(resolve('.local/t30-drill-report.json'),JSON.stringify(report,null,2));
  // Source cash facts never changed during recovery.
  expect((await new CashTopups({db:r.db,onboarding:o}).memberBenefits(owners.get(cash.store.id)!,cash.store.id,cash.member.id)).principalFen).toBe('1000');
 }finally{await r.pool.end();await rr.end();}
},120000);
it('缺失原始意图或现金凭据不自动补账，查无原单也不新收款',async()=>{
 const source=process.env.TEST_ADMIN_DATABASE_URL!,backupPath=join(directory,'gap-backup.enc'),witnessPath=join(directory,'gap-witness.enc');
 await backupDatabase({url:source,path:backupPath,backupKey,dataKey:key});
 const s=await purchaseFixture(c.db,key,admin,'alipay','stored_value',{storeName:'T30备份后缺单测试',price:'1000',bonus:'200'}),a=await s.create();
 s.ali.orders.delete(a.id.replaceAll('-',''));await root.query("UPDATE payment_attempts SET state='created',qr_code=NULL WHERE id=$1",[a.id]);const count=s.ali.requests.filter(v=>v.method==='alipay.trade.precreate').length;expect((await s.payments.recover(s.owner,s.store.id,a.id,randomUUID())).applied).toBe(false);expect(s.ali.requests.filter(v=>v.method==='alipay.trade.precreate')).toHaveLength(count);
 const p=await s.purchase(),r=await s.topups.reserve(s.owner,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash});await s.topups.receive(s.owner,s.store.id,r.id,{requestId:randomUUID(),amountFen:'1000',cashReceived:true,receivedAt:new Date().toISOString()});
 await captureWitness({url:source,backupPath,path:witnessPath,backupKey});const restored=await restoreDatabase({serverUrl:source,backupPath,witnessPath,backupKey,dataKey:key,directory:join(directory,'gap-restored'),operator:'自动化缺口演练'});
 const v=await recoveryStatus({url:restored.url,witnessPath,backupKey});expect(v.missingAttempts).toContain(a.id);expect(v.cashDifferences).toContain('prepay_closures');expect(v.securityDifferences).toContain('users');expect(v.alerts.map(a=>a.code)).toContain('INTENTS_MISSING');expect(v.alerts.map(a=>a.code)).toContain('SECURITY_STATE_MISMATCH');
 for(const kind of requiredChecks)await recordRecoveryCheck(restored.url,{kind,operator:'自动化演练',evidence:'synthetic attestation cannot override missing financial evidence'},backupKey);
 await expect(recoveryStatus({url:restored.url,witnessPath,backupKey,release:{operator:'自动化演练'}})).rejects.toThrow('RECOVERY_BLOCKED');
 await expect(recoveryStatus({url:restored.url,witnessPath:join(directory,'witness.enc'),backupKey})).rejects.toThrow('RECOVERY_WITNESS_MISMATCH');
},120000);
