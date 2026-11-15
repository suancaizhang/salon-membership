import {BusinessError} from './index';
import type {BillAccount} from '@salon/contracts';
export const MAX_BILL_BYTES=4*1024*1024;
export interface DownloadedBill{bytes:Buffer;fileName:string;account:BillAccount;source:'channel_verified';downloadOrigin:string;providerHash:string|null}
export async function readBillResponse(response:Response){
 if(!response.ok||!response.body)throw new BusinessError('BILL_DOWNLOAD_FAILED','账单文件未取得，请核实原日期后重试',503);
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];let length=0;
 try{while(true){const chunk=await reader.read();if(chunk.done)break;length+=chunk.value.length;if(length>MAX_BILL_BYTES)throw new BusinessError('BILL_TOO_LARGE','原账单超过4MB，本轮不能完整核对',413);chunks.push(chunk.value);}return Buffer.concat(chunks);}catch(e){await reader.cancel().catch(()=>{});throw e;}finally{reader.releaseLock();}
}
export function assertBillDay(day:string,now:Date){const parsed=Date.parse(day+'T00:00:00Z');if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(parsed)||new Date(parsed).toISOString().slice(0,10)!==day||day>=new Date(now.getTime()+8*3600000).toISOString().slice(0,10))throw new BusinessError('BILL_NOT_READY','仅可取得已结束业务日的账单；当日或尚未生成的账单不能视作零交易',409);}
