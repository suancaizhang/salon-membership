import {expect,it} from 'vitest';
import {parseBill,zipEntries} from '../packages/business/src/bill-parser';
import type {BillAccount} from '@salon/contracts';
import {wxBill,wxHeader,nativeZip} from './reconciliation-fixture';
const day='2026-11-14',a:BillAccount={key:'a'.repeat(64),channel:'wechat',merchantReference:'WX-pilot',merchantId:'child',parentMerchantId:'parent',appId:null};
it('微信按订单总额及申请退款金额匹配，退款按申请日且手续费可为负',()=>{const rows=parseBill(Buffer.from(wxBill(a,day,'WX-1','ORDER','500.00',{number:'REFUND-1',amount:'12.34',state:'PROCESSING'})),'a.csv',a,day);expect(rows[0]).toMatchObject({kind:'refund',amountFen:'1234',dateBasis:'refund_requested',refundStatus:'pending',feeFen:'-10'});});
it('错商户、日期、未知状态、缺失总金额、畸形CSV和无身份空账单均不能当作零笔',()=>{for(const text of [wxBill({...a,merchantId:'other'},day,'x','o'),wxBill(a,'2026-11-13','x','o'),wxBill(a,day,'x','o').replace('SUCCESS','REVOKED'),wxBill(a,day,'x','o').replace('订单金额','旧字段'),wxHeader+'\n"bad',wxHeader])expect(()=>parseBill(Buffer.from(text),'a.csv',a,day)).toThrow();expect(parseBill(Buffer.from(wxHeader),'a.csv',a,day,true)).toEqual([]);expect(()=>parseBill(Buffer.from('x'),'a.csv',a,day)).toThrow();});
const ali={...a,channel:'alipay' as const,merchantId:'2088',parentMerchantId:null,appId:'app'};
const aliCsv='支付宝交易号,商户订单号,业务类型,完成时间,订单金额（元）,服务费（元）,退款批次号/请求号\nALI-1,ORDER,退款,2026-11-14 13:00:00,-12.34,-0.10,REQ-1';
it('支付宝官方ZIP按原始文件商户与日期校验，退款请求号保留并独立记录费用',()=>{const b=nativeZip('2088_20261114_业务明细.csv',Buffer.from(aliCsv));expect(parseBill(b,'download.zip',ali,day)[0]).toMatchObject({kind:'refund',amountFen:'1234',refundNumber:'REQ-1',feeFen:'-10'});expect(()=>parseBill(b,'download.zip',{...ali,merchantId:'9999'},day)).toThrow();expect(()=>parseBill(b,'download.zip',ali,'2026-11-13')).toThrow();expect(()=>parseBill(Buffer.from(aliCsv),'2088.csv',ali,day)).toThrow();});
it('ZIP损坏、CRC错误、路径穿越、解压炸弹和不识别的明细拒绝解析',()=>{const normal=nativeZip('2088_20261114.csv',Buffer.from(aliCsv)),corrupt=Buffer.from(normal);corrupt[corrupt.length-22-46-Buffer.byteLength('2088_20261114.csv')+16]^=1;for(const b of [corrupt,normal.subarray(0,-1),nativeZip('../2088_20261114.csv',Buffer.from(aliCsv)),nativeZip('2088_20261114.csv',Buffer.alloc(4*1024*1024+1))])expect(()=>zipEntries(b)).toThrow();expect(()=>parseBill(nativeZip('2088_20261114.csv',Buffer.from('no recognized header')),'a.zip',ali,day)).toThrow();});

it('GBK原始支付宝明细正确解码；负支付金额、页尾藏明细与字段爆量拒绝核对',()=>{
 const bytes=Buffer.from('d6a7b8b6b1a6bdbbd2d7bac52cc9ccbba7b6a9b5a5bac52cd2b5cef1c0e0d0cd2ccdeab3c9cab1bce42cb6a9b5a5bdf0b6eea3a8d4aaa3a92cb7fecef1b7d1a3a8d4aaa3a92cc2f4bcd249440a414c492d312c4f524445522cbdbbd2d72c323032362d31312d31342031333a30303a30302c31322e33342c302e31302c32303838','hex');expect(parseBill(bytes,'a.csv',ali,day)[0]).toMatchObject({amountFen:'1234',feeFen:'10'});
 expect(()=>parseBill(Buffer.from(new TextDecoder('gb18030').decode(bytes).replace('12.34','-12.34')),'a.csv',ali,day)).toThrow();
 expect(()=>parseBill(Buffer.from(wxBill(a,day,'x','o')+'\n'+wxBill(a,day,'hidden','o').split('\n')[1]),'a.csv',a,day)).toThrow();
 expect(()=>parseBill(Buffer.from(','.repeat(102)),'a.csv',a,day)).toThrow();
});
