import {inflateRawSync} from 'node:zlib';
import type {BillAccount,BillRow} from '@salon/contracts';
import {BusinessError} from './index';
import {MAX_BILL_BYTES} from './bill-io';

function invalid(message:string):never{throw new BusinessError('BILL_INVALID',message,400);}
export function csvCells(text:string):string[][]{
 const rows:string[][]=[];let row:string[]=[],cell='',quoted=false;
 for(let i=0;i<text.length;i++){if(cell.length>20000||row.length>100||rows.length>20020)invalid('CSV行列或字段长度超过账单解析范围');const c=text[i];if(quoted){if(c==='"'&&text[i+1]==='"'){cell+='"';i++;}else if(c==='"')quoted=false;else cell+=c;}
 else if(c==='"'&&!cell)quoted=true;else if(c===','){row.push(cell);cell='';}else if(c==='\n'){row.push(cell.replace(/\r$/,''));rows.push(row);row=[];cell='';}else cell+=c;}
 if(quoted)invalid('账单CSV引号未闭合');if(cell||row.length){row.push(cell.replace(/\r$/,''));rows.push(row);}return rows.map(r=>r.map(c=>c.replace(/^\uFEFF/,'').trim().replace(/^`/,'')));
}
const money=(s:string,signed=false)=>{if(!(signed?/^-?\d+(\.\d{1,2})?$/:/^\d+(\.\d{1,2})?$/).test(s))invalid('账单金额格式无效');const negative=s.startsWith('-'),[a,b='']=s.replace(/^-/,'').split('.');const v=BigInt(a)*100n+BigInt(b.padEnd(2,'0'));if(v>999999999999999n)invalid('账单金额超出范围');return ((negative?-1n:1n)*v).toString();};
function crc32(b:Buffer){let c=0xffffffff;for(const n of b){c^=n;for(let j=0;j<8;j++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;}
// Never extract to disk. Central-directory lengths, CRC and decompressed bounds must agree.
export function zipEntries(b:Buffer):{name:string;bytes:Buffer}[]{
 try{let e=-1;for(let p=b.length-22;p>=Math.max(0,b.length-65557);p--)if(b.readUInt32LE(p)===0x06054b50){e=p;break;}
 if(e<0||b.readUInt16LE(e+4)||b.readUInt16LE(e+6)||e+22+b.readUInt16LE(e+20)!==b.length)invalid('不支持此ZIP账单');const count=b.readUInt16LE(e+10);let p=b.readUInt32LE(e+16),total=0;const end=p+b.readUInt32LE(e+12),files:{name:string;bytes:Buffer}[]=[];
 if(count>20||!count||end!==e||b.readUInt16LE(e+8)!==count)invalid('ZIP目录无效');const names=new Set<string>();
 for(let i=0;i<count;i++){if(p+46>end||b.readUInt32LE(p)!==0x02014b50)invalid('ZIP目录损坏');const flags=b.readUInt16LE(p+8),method=b.readUInt16LE(p+10),crc=b.readUInt32LE(p+16),size=b.readUInt32LE(p+20),out=b.readUInt32LE(p+24),nl=b.readUInt16LE(p+28),el=b.readUInt16LE(p+30),cl=b.readUInt16LE(p+32),offset=b.readUInt32LE(p+42);const name=new TextDecoder(flags&0x800?'utf-8':'gb18030',{fatal:true}).decode(b.subarray(p+46,p+46+nl));p+=46+nl+el+cl;
 if(flags&1||![0,8].includes(method)||out>MAX_BILL_BYTES||size>MAX_BILL_BYTES||p>end||/[/\\]|\.\.|\0/.test(name)||names.has(name)||offset+30>end||b.readUInt32LE(offset)!==0x04034b50)invalid('ZIP含不支持的条目');names.add(name);const start=offset+30+b.readUInt16LE(offset+26)+b.readUInt16LE(offset+28);if(start+size>end||b.readUInt16LE(offset+8)!==method)invalid('ZIP条目边界无效');const raw=b.subarray(start,start+size),bytes=method===0?raw:inflateRawSync(raw,{maxOutputLength:MAX_BILL_BYTES});total+=bytes.length;if(bytes.length!==out||crc32(bytes)!==crc||total>MAX_BILL_BYTES)invalid('ZIP账单校验失败');files.push({name,bytes});}
 if(p!==end)invalid('ZIP目录长度无效');return files;
 }catch(e){if(e instanceof BusinessError)throw e;return invalid('ZIP账单损坏或超过解压限制');}
}
function decode(b:Buffer){try{return new TextDecoder('utf-8',{fatal:true}).decode(b);}catch{return new TextDecoder('gb18030',{fatal:true}).decode(b);}}
export function parseBill(bytes:Buffer,fileName:string,account:BillAccount,day:string,verified=false):BillRow[]{
 if(!bytes.length||bytes.length>MAX_BILL_BYTES)invalid('原始账单须为1字节至4MB');let text:string,archiveIdentity=false;
 if(bytes.length>=2&&bytes.readUInt16LE(0)===0x4b50){const files=zipEntries(bytes);const detail=files.filter(f=>/\.csv$/i.test(f.name)&&!/汇总|summary/i.test(f.name));if(detail.length!==1)invalid('ZIP须包含唯一明细CSV');if(!detail[0].name.includes(day.replaceAll('-',''))&&!detail[0].name.includes(day))invalid('账单文件日期不符');if(!detail[0].name.split(/[^A-Za-z0-9]+/).includes(account.merchantId))invalid('账单文件商户号不符');archiveIdentity=true;text=decode(detail[0].bytes);}else{if(!/\.csv$/i.test(fileName))invalid('请提供原始CSV或ZIP');text=decode(bytes);}
 const all=csvCells(text);const wx=account.channel==='wechat';const headerIndex=all.findIndex(r=>wx?r.includes('微信订单号')&&r.includes('商户订单号'):r.includes('支付宝交易号')&&r.includes('商户订单号'));
 if(headerIndex<0)invalid('未识别官方交易明细表头');const headers=all[headerIndex];if(new Set(headers).size!==headers.length)invalid('账单表头重复');const result:BillRow[]=[];
 for(let i=headerIndex+1;i<all.length;i++){const cells=all[i];if(cells.every(c=>!c))continue;
 if(cells[0].startsWith('#')){if(all.slice(i).some(r=>r.some(c=>c)&&!r[0].startsWith('#')))invalid('账单页尾后仍有未解析记录');break;}
 if(cells[0]==='总交易单数'){if(all.slice(i+2).some(r=>r.some(c=>c)))invalid('微信汇总后仍有未解析记录');if(!all[i+1]||!all[i+1].every(c=>/^-?\d+(\.\d+)?$/.test(c)))invalid('微信汇总格式无效');break;}
 if(cells.length!==headers.length)invalid(`账单第${i+1}行列数不符`);const value=(...names:string[])=>{const h=names.find(n=>headers.includes(n));return h?cells[headers.indexOf(h)]:'';};
 const transactionId=value(wx?'微信订单号':'支付宝交易号'),orderNumber=value('商户订单号');if(!transactionId||!orderNumber)invalid('交易号或原商户订单号缺失');let kind:'payment'|'refund',amount:string,date:string,refundNumber:string|null=null,refundStatus:BillRow['refundStatus']='none';
 if(wx){if(value('商户号')!==account.parentMerchantId||value('特约商户号')!==account.merchantId)invalid('微信账单收款商户不符');if(value('货币种类')!=='CNY')invalid('仅支持人民币账单');const state=value('交易状态');if(!['SUCCESS','REFUND'].includes(state))invalid('账单含未支持的微信交易状态，须人工核实');kind=state==='REFUND'?'refund':'payment';amount=money(value(kind==='refund'?'申请退款金额':'订单金额'));date=value('交易时间');if(kind==='refund'){refundNumber=value('商户退款单号')||null;refundStatus=({SUCCESS:'succeeded',PROCESSING:'pending',FAIL:'failed',CHANGE:'unknown'} as const)[value('退款状态') as 'SUCCESS']||'unknown';}}
 else{const type=value('业务类型');if(!['交易','退款'].includes(type))invalid('账单含未支持的支付宝业务类型');kind=type==='退款'?'refund':'payment';date=value('完成时间','交易完成时间');amount=money(kind==='refund'?value('订单金额（元）','订单金额(元)','订单金额').replace(/^-/,''):value('订单金额（元）','订单金额(元)','订单金额'));if(kind==='refund'){refundNumber=value('退款批次号/请求号','退款请求号','商户退款请求号')||null;refundStatus='succeeded';}const seller=value('卖家支付宝账号ID','卖家ID');if(seller&&seller!==account.merchantId)invalid('支付宝账单商户号不符');if(!seller&&!archiveIdentity&&!text.slice(0,text.indexOf(headers.join(','))).includes(account.merchantId))invalid('支付宝原始账单缺少可核实的卖家身份');}
 if(!/^\d{4}-\d{2}-\d{2} [0-2]\d:[0-5]\d:[0-5]\d$/.test(date)||Number(date.slice(11,13))>23)invalid('账单交易时间格式无效');const occurredDay=date.slice(0,10);if(occurredDay!==day)invalid('账单明细日期与所选业务日不符');const fee=value('手续费','服务费（元）','服务费(元)','服务费');const income=wx?value(kind==='payment'?'应结订单金额':'退款金额'):value('商家实收（元）','商家实收(元)');result.push({line:i+1,kind,transactionId,orderNumber,refundNumber,occurredDay,dateBasis:wx&&kind==='refund'?'refund_requested':'occurred',refundStatus,amountFen:amount,feeFen:fee?money(fee,true):null,merchantIncomeFen:income?(wx&&kind==='refund'?(-BigInt(money(income))).toString():money(income,true)):null});if(result.length>20000)invalid('账单明细超过20000笔');
 }
 // An official empty file still needs an account-bound identity. Never interpret unrecognised text as zero.
 if(!result.length&&!verified&&!archiveIdentity&&!text.includes(account.merchantId))invalid('空账单缺少商户身份');return result;
}
