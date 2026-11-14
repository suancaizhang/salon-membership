import {readFile} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {z} from 'zod';
import {AlipayPay} from '@salon/business';
const schema=z.object({appId:z.string(),privateKeyFile:z.string().min(1),alipayPublicKeyFiles:z.array(z.string().min(1)).min(1),notifyUrl:z.url(),profiles:z.array(z.object({reference:z.string(),storeId:z.uuid(),sellerId:z.string(),appAuthTokenFile:z.string().min(1),previousAppAuthTokenFiles:z.array(z.string().min(1)).optional()}).strict())}).strict();
export async function loadAlipay(path:string){try{const config=schema.parse(JSON.parse(await readFile(path,'utf8'))),base=dirname(resolve(path)),read=(p:string)=>readFile(resolve(base,p),'utf8');const profiles=await Promise.all(config.profiles.map(async p=>({...p,appAuthToken:(await read(p.appAuthTokenFile)).replace(/\r?\n$/,''),previousAppAuthTokens:await Promise.all((p.previousAppAuthTokenFiles||[]).map(async f=>(await read(f)).replace(/\r?\n$/,'')))})));return new AlipayPay({...config,privateKey:await read(config.privateKeyFile),alipayPublicKeys:await Promise.all(config.alipayPublicKeyFiles.map(read)),profiles});}catch{throw new Error('支付宝安全配置无法加载，请核对应用、公钥、门店及授权文件；内容不会写入日志。');}}
