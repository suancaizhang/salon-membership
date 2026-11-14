import {readFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {z} from 'zod';
import {WechatPay} from '@salon/business';
const configSchema=z.object({appId:z.string(),merchantId:z.string(),certificateSerial:z.string(),privateKeyFile:z.string().min(1),apiV3KeyFile:z.string().min(1),verificationKeyFiles:z.record(z.string(),z.string().min(1)),notifyUrl:z.url(),profiles:z.array(z.object({prepayPurposes:z.array(z.enum(['stored_value','punch_card'])).optional(),reference:z.string(),storeId:z.uuid(),subMerchantId:z.string()}).strict())}).strict();
export async function loadWechatPay(path:string,customerAppId:string|undefined) {
 try{
  const source=configSchema.parse(JSON.parse(await readFile(path,'utf8'))),base=dirname(resolve(path));
  if(source.appId!==customerAppId)throw new Error();
  const [privateKey,apiV3Key,...publicKeys]=await Promise.all([readFile(resolve(base,source.privateKeyFile),'utf8'),readFile(resolve(base,source.apiV3KeyFile),'utf8'),...Object.values(source.verificationKeyFiles).map(p=>readFile(resolve(base,p),'utf8'))]);
  return new WechatPay({...source,privateKey,apiV3Key:apiV3Key.replace(/\r?\n$/,''),verificationKeys:Object.fromEntries(Object.keys(source.verificationKeyFiles).map((id,i)=>[id,publicKeys[i]]))});
 }catch{throw new Error('微信支付安全配置无法加载，请核对文件、顾客AppID及签名材料；配置内容不会写入日志。');}
}
