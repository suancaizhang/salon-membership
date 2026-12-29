import {config} from 'dotenv';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {connectDatabase} from '@salon/db';
import {Onboarding,Payments,ChannelRefunds} from '@salon/business';
import {DevelopmentWechatLogin,RealWechatLogin} from '../apps/api/src/wechat';
import {loadWechatPay} from '../apps/api/src/wechat-pay-config';
import {loadAlipay} from '../apps/api/src/alipay-config';
import {backupDatabase,captureWitness,restoreDatabase,recoveryStatus,recordRecoveryCheck,requiredChecks} from './recovery-runtime';
import {commandUsage,recoveryCommand} from './recovery-command';
config({quiet:true});
const env=process.env,required=(k:string)=>{const v=env[k];if(!v)throw new Error('MISSING_'+k);return v;};
// No passwords, keys, or one-time login codes in command arguments or output.
async function main(){
 const argv=process.argv.slice(2);
 if(argv.length===1 && ['-h','--help'].includes(argv[0])) return {commands:commandUsage,requiredChecks};
 const {action,args}=recoveryCommand(argv);
 const [path,extra]:string[]=args;
 const backupKey=required('RECOVERY_BACKUP_KEY');
 if(action==='backup')return backupDatabase({url:required('MIGRATION_DATABASE_URL'),path:path||required('RECOVERY_BACKUP_PATH'),backupKey,dataKey:required('DATA_ENCRYPTION_KEY'),files:env.RECOVERY_FILES_MANIFEST?JSON.parse(await readFile(env.RECOVERY_FILES_MANIFEST,'utf8')):undefined});
 if(action==='witness')return captureWitness({url:required('MIGRATION_DATABASE_URL'),backupPath:required('RECOVERY_BACKUP_PATH'),path:path||required('RECOVERY_WITNESS_PATH'),backupKey});
 if(action==='restore'){
  const r=await restoreDatabase({serverUrl:required('RECOVERY_SERVER_URL'),backupPath:required('RECOVERY_BACKUP_PATH'),witnessPath:required('RECOVERY_WITNESS_PATH'),backupKey,dataKey:required('DATA_ENCRYPTION_KEY'),directory:path||required('RECOVERY_DIRECTORY'),operator:required('RECOVERY_OPERATOR')});
  return {database:r.name,directory:r.directory,backupId:r.backupId,witnessHash:r.witnessHash,tables:r.tables,quarantined:true};
 }
 const url=required('RECOVERY_DATABASE_URL');if(!/^\/recovery_[a-f0-9]{32}$/.test(new URL(url).pathname))throw new Error('RECOVERY_TARGET_NAME_INVALID');
 if(action==='status'||action==='release')return recoveryStatus({url,witnessPath:required('RECOVERY_WITNESS_PATH'),backupKey,...(action==='release'?{release:{operator:required('RECOVERY_OPERATOR')}}:{})});
 if(action==='attest')return recordRecoveryCheck(url,JSON.parse(await readFile(path,'utf8')),backupKey);
 if(action==='query-payment'||action==='query-refund'){
  const preflight=await recoveryStatus({url,witnessPath:required('RECOVERY_WITNESS_PATH'),backupKey});
  if(preflight.securityDifferences.length||preflight.permissionsUnsafe)throw new Error('RECOVERY_SECURITY_STATE_MISMATCH');
  const c=connectDatabase(required('RECOVERY_RUNTIME_URL'));
  try{
   if(new URL(required('RECOVERY_RUNTIME_URL')).pathname!==new URL(url).pathname||new URL(required('RECOVERY_RUNTIME_URL')).host!==new URL(url).host)throw new Error('RECOVERY_RUNTIME_TARGET_MISMATCH');
   if((await c.db.execute<{sealed:boolean}>(sql`SELECT salon_recovery_quarantined() AS sealed`)).rows[0]?.sealed!==true)throw new Error('RECOVERY_NOT_QUARANTINED');
   const wechat=env.WECHAT_LOGIN_MODE==='wechat'?new RealWechatLogin(required('WECHAT_MERCHANT_APP_ID'),required('WECHAT_MERCHANT_APP_SECRET')):env.WECHAT_LOGIN_MODE==='development'?new DevelopmentWechatLogin():undefined;
   if(!wechat)throw new Error('RECOVERY_LOGIN_MODE_REQUIRED');
   const onboarding=new Onboarding({db:c.db,encryptionKey:required('DATA_ENCRYPTION_KEY'),wechat}),owner=(await onboarding.loginMerchant(required('RECOVERY_OWNER_LOGIN_CODE'))).token;
   const wx=env.WECHAT_PAY_CONFIG_FILE?await loadWechatPay(env.WECHAT_PAY_CONFIG_FILE,env.WECHAT_CUSTOMER_APP_ID):undefined,ali=env.ALIPAY_CONFIG_FILE?await loadAlipay(env.ALIPAY_CONFIG_FILE):undefined;
   if(action==='query-payment'){
    const r=await new Payments({db:c.db,onboarding,encryptionKey:required('DATA_ENCRYPTION_KEY'),wechat:wx,alipay:ali}).recover(owner,path,extra,randomUUID());
    return {id:r.id,state:r.state,applied:r.applied};
   }
   const r=await new ChannelRefunds({db:c.db,onboarding,encryptionKey:required('DATA_ENCRYPTION_KEY'),wechat:wx,alipay:ali}).command(owner,path,extra,{requestId:randomUUID(),action:'query'});
   return {id:r.id,status:r.status};
  }finally{await c.pool.end();}
 }
 throw new Error('RECOVERY_COMMAND_INVALID');
}
try{console.log(JSON.stringify(await main(),null,2));}catch(e){
 // Driver errors can embed SQL parameters or connection strings. Emit only controlled codes.
 const message=e instanceof Error?e.message:'';console.error(/^(RECOVERY_[A-Z_]+|MISSING_[A-Z_]+)$/.test(message)?message:'RECOVERY_FAILED: inspect the isolated environment; secrets omitted');process.exitCode=1;
}
