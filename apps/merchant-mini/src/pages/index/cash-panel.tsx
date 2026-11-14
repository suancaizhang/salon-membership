import { useEffect, useRef, useState } from 'react';
import { Button, Input, Text, View } from '@tarojs/components';
import Taro from '@tarojs/taro';
import type { CashReceipt, CompleteWaiverInput, DailySummary, RecordExternalInput, ServiceOrder, SettleCashInput } from '@salon/contracts';
import type { MerchantRequest } from './access-panel';
import RefundPanel from './refund-panel';
const uuid=()=> 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const n=Math.floor(Math.random()*16);return(c==='x'?n:(n&3)|8).toString(16);});
const money=(fen:string)=>{const value=BigInt(fen);const absolute=value<0n?-value:value;return `${value<0n?'-':''}${absolute/100n}.${(absolute%100n).toString().padStart(2,'0')}`;};
const stamp=(value=new Date())=>new Date(value.getTime()+8*3600_000).toISOString().slice(0,19).replace('T',' ');
const date=(value:string)=>new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
function serviceTime(value:string) {
  if(!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) throw new Error('时间请填写 YYYY-MM-DD HH:mm:ss');
  const parsed=new Date(value.replace(' ','T')+'+08:00');if(!Number.isFinite(parsed.getTime()) || stamp(parsed)!==value) throw new Error('请填写有效时间');return parsed.toISOString();
}
type Problem=Error & {status?:number;code?:string};
type Pending={kind:'cash';input:SettleCashInput}|{kind:'external';input:RecordExternalInput}|{kind:'waiver';input:CompleteWaiverInput};
const channels={wechat:'微信外部款',alipay:'支付宝外部款',other:'其他外部款'};
export function CashPanel({order,disabled=false,request,onSettled,onPending,onDenied}:{order:ServiceOrder;disabled?:boolean;request:MerchantRequest;onSettled:(order:ServiceOrder)=>void;onPending:(value:boolean)=>void;onDenied:()=>void}) {
  const [receipt,setReceipt]=useState<CashReceipt>();const [occurred,setOccurred]=useState(stamp());const [receivedAt,setReceivedAt]=useState(stamp());const [channel,setChannel]=useState<RecordExternalInput['externalChannel']>('wechat');const [reference,setReference]=useState('');const [external,setExternal]=useState(false);
  const [error,setError]=useState('');const [busy,setBusy]=useState(false);const [pending,setPending]=useState<Pending>();const command=useRef<Pending>();const live=useRef(true);const base=`/merchant/stores/${order.storeId}`;
  const receiptId=order.cashReceiptId || order.waiverReceiptId;const isWaiver=order.totalFen==='0';const locked=disabled || busy || !!pending;
  const clear=()=>{command.current=undefined;setPending(undefined);onPending(false);};
  function denied(problem:Problem) {if(problem.status===401 || problem.status===403) {setReceipt(undefined);clear();onDenied();return true;}return false;}
  async function accept(value:CashReceipt) {
    if(!live.current) return;setReceipt(value);clear();
    try {const current=await request<ServiceOrder>(base+'/orders/'+order.id);if(live.current) onSettled(current);}
    catch(e) {if(live.current && !denied(e as Problem)) setError('凭证已保存，订单显示暂未刷新，请重新查询。');}
  }
  async function load(id:string) {setBusy(true);setError('');try{const value=await request<CashReceipt>(base+'/cash-receipts/'+id);if(live.current) setReceipt(value);}catch(e){if(live.current && !denied(e as Problem)) setError((e as Error).message || '凭证读取失败，请重试');}finally{if(live.current) setBusy(false);}}
  useEffect(()=>{live.current=true;if(receiptId) void load(receiptId);return()=>{live.current=false;};},[order.id]);
  async function confirm() {
    setBusy(true);setError('');
    try {
      let current=command.current;
      if(!current) {
        const time=serviceTime(occurred.trim());const common={requestId:uuid(),expectedPricingVersion:order.pricingVersion,serviceOccurredAt:time};
        if(isWaiver) current={kind:'waiver',input:common};
        else if(external) {if(reference.trim().length<4) throw new Error('请填写至少4位的外部交易号或纸质凭据号');current={kind:'external',input:{...common,amountFen:order.totalFen,received:true,externalChannel:channel,businessReference:reference.trim(),receivedAt:serviceTime(receivedAt.trim())}};}
        else current={kind:'cash',input:{...common,amountFen:order.totalFen,cashReceived:true}};
        const modal=await Taro.showModal({title:isWaiver?'确认完成批准免单':external?'确认人工补录':'确认已收妥现金',content:isWaiver?`按店主批准版本 ${order.pricingVersion} 完成服务，实收0元。`:external?`请核对已实际收妥的${channels[channel]} ¥${money(order.totalFen)}，凭据号 ${reference.trim()}。此操作为人工补录。`:`请确认已实际收妥净现金 ¥${money(order.totalFen)}（已扣除找零）。服务完成时间：${occurred}。确认后保存收款凭证并完成订单。`});
        if(!modal.confirm || !live.current) return;command.current=current;setPending(current);onPending(true);
      }
      const route=current.kind==='cash'?'cash-settlement':current.kind==='external'?'external-receipt':'waiver-completion';
      await accept(await request<CashReceipt>(base+'/orders/'+order.id+'/'+route,'POST',current.input));
    } catch(e) {
      if(!live.current) return;const problem=e as Problem;if(denied(problem)) return;
      if(problem.code==='ORDER_ALREADY_SETTLED' || problem.code==='ORDER_PRICE_CHANGED') {
        try {const current=await request<ServiceOrder>(base+'/orders/'+order.id);const id=current.cashReceiptId || current.waiverReceiptId;
          if(id) {await accept(await request<CashReceipt>(base+'/cash-receipts/'+id));return;}
          if(problem.code==='ORDER_PRICE_CHANGED') {clear();onSettled(current);}
        } catch(recovery) {if(denied(recovery as Problem)) return;}
      }
      if(problem.status && problem.status>=400 && problem.status<500 && problem.code!=='ORDER_ALREADY_SETTLED') clear();
      setError(problem.status || !command.current?problem.message:'网络连接中断，登记结果尚未确认。');
    } finally {if(live.current) setBusy(false);}
  }
  const retry=pending?.kind==='external'?'核实原外部登记':pending?.kind==='waiver'?'核实原免单登记':'核实原现金登记';
  return <View className="cash-section">{!!error && <View className="error" role="alert">{error}</View>}{receipt ? <View className={'cash-receipt '+(receipt.method==='waiver'?'waiver-receipt':receipt.method==='external'?'external-receipt':'')}>
    <Text className="card-title">{receipt.method==='waiver'?'免单完成凭证':receipt.method==='external'?'外部收款登记凭证':'现金收款凭证'}</Text><Text className="body-text">{receipt.storeName}</Text><Text className="receipt-number" selectable>凭证号 {receipt.number}</Text><Text className="cash-amount">{receipt.method==='waiver'?'免单实收':receipt.method==='external'?'外部实收':'现金实收'} ¥{money(receipt.amountFen)}</Text><Text className="note">{receipt.method==='waiver'?'店主已批准免单':'人工确认 · 尚未核对'}</Text><Text className="note">原价 ¥{money(receipt.originalTotalFen)} · 应付版本 {receipt.pricingVersion}</Text>{receipt.method==='external' && <><Text className="note">{channels[receipt.externalChannel!]} · 业务凭据 {receipt.businessReference}</Text><Text className="note">实际收款：{date(receipt.receivedAt!)}</Text></>}<Text className="note">服务完成：{date(receipt.serviceOccurredAt)}</Text><Text className="note">{receipt.method==='waiver'?'完成登记':'收款记账'}：{date(receipt.bookedAt)}</Text><Text className="note">服务发生日 {receipt.serviceDay} · 记账日 {receipt.bookedDay}</Text><Text className="note">登记人 {receipt.confirmedBy.slice(0,8)} · 主要服务人员 {receipt.serviceStaff.name}</Text><Text className="note">{receipt.method==='waiver'?'免单无现金入账。':receipt.method==='external'?'此款为人工确认，尚未经系统渠道查询核验。':'此凭证记录店员确认的现金实收，现金仍需店主实际核对。'}</Text>
  </View> : order.status==='completed'?<Button className="text-button" disabled={busy} onClick={()=>receiptId && load(receiptId)}>重新读取收款凭证</Button>:<View className="cash-form">
    <Text className="card-title">{isWaiver?'批准免单完成':external?'恢复联网后补录外部款':'现金结算'}</Text><Text className="body-text">{isWaiver?'免单实收':'应收'} ¥{money(order.totalFen)} · 应付版本 {order.pricingVersion}</Text>
    {!isWaiver && <View className="actions"><Button className="text-button" disabled={locked} onClick={()=>setExternal(false)}>现金收款</Button><Button className="text-button" disabled={locked} onClick={()=>setExternal(true)}>登记外部收款</Button></View>}
    <Text className="note">服务完成时间（北京时间，24小时制）</Text><Input className="invite-input" value={occurred} onInput={e=>setOccurred(e.detail.value)} maxlength={19} placeholder="服务完成时间（北京时间）" disabled={locked}/>
    {!isWaiver && external && <><Text className="note">只登记已实际收妥的外部款；离线不扣余额、不核销次卡。</Text><View className="channel-options">{(['wechat','alipay','other'] as const).map(key=><Button key={key} className={channel===key?'choice-button selected':'choice-button'} disabled={locked} onClick={()=>setChannel(key)}>{channels[key]}</Button>)}</View><Input className="invite-input" value={reference} onInput={e=>setReference(e.detail.value)} maxlength={100} placeholder="外部交易号或纸质凭据号" disabled={locked}/><Input className="invite-input" value={receivedAt} onInput={e=>setReceivedAt(e.detail.value)} maxlength={19} placeholder="实际收款时间（北京时间）" disabled={locked}/></>}
    <Text className="note">发生时间由店员确认；记账时间由系统记录。</Text>{pending && <Text className="pending-cash-note">{pending.kind==='cash'?'登记结果尚未确认，请核实原登记，勿重复向顾客收款。':pending.kind==='external'?'补录结果尚未确认，请核实原登记，勿重复补录。':'免单登记结果尚未确认，请核实原登记。'}</Text>}<Button className="primary" disabled={busy || disabled} loading={busy} onClick={confirm}>{pending?retry:isWaiver?'按店主批准完成免单':external?'确认补录外部款':'确认现金收款'}</Button>
  </View>}{receipt?.method === 'cash' && <RefundPanel key={order.id} storeId={order.storeId} orderId={order.id} request={request} onDenied={onDenied}/>}</View>;
}
export function DailySummaryPanel({storeId,request,refreshKey,onDenied}:{storeId:string;request:MerchantRequest;refreshKey:number;onDenied:()=>void}) {
  const [day,setDay]=useState(stamp().slice(0,10));const [summary,setSummary]=useState<DailySummary>();const [error,setError]=useState('');const [busy,setBusy]=useState(false);const live=useRef(true);const queryVersion=useRef(0);
  async function query() {const version=++queryVersion.current;setBusy(true);setError('');setSummary(undefined);try{const value=await request<DailySummary>(`/merchant/stores/${storeId}/daily-summary/${encodeURIComponent(day)}`);if(live.current && version===queryVersion.current) setSummary(value);}catch(e){if(live.current && version===queryVersion.current){const problem=e as Problem;if(problem.status===401 || problem.status===403) onDenied();else setError(problem.message || '汇总读取失败，请重试');}}finally{if(live.current && version===queryVersion.current) setBusy(false);}}
  useEffect(()=>{live.current=true;void query();return()=>{live.current=false;queryVersion.current++;};},[storeId,refreshKey]);
  return <View className="daily-summary"><Text className="card-title">基础日结 · 实时汇总</Text><Text className="note">按北京时间自然日统计，未结算草稿不计入服务消费。</Text><Input className="invite-input" value={day} onInput={e=>{setDay(e.detail.value);setSummary(undefined);}} maxlength={10} placeholder="日结日期 YYYY-MM-DD" disabled={busy}/><Button className="secondary" disabled={busy} loading={busy} onClick={query}>查询基础日结</Button>{!!error && <View className="error" role="alert">{error}</View>}{summary && <><Text className="body-text">业务日 {summary.businessDay}</Text><View className="daily-cash"><Text>服务现金实收（按记账日）</Text><Text className="cash-amount">¥{money(summary.cash.amountFen)}</Text><Text>{summary.cash.receiptCount} 笔 · 人工确认 · 尚未核对</Text></View><View className="daily-topups"><Text>预付现金实收（含储值和次卡）</Text><Text className="cash-amount">¥{money(summary.topups.amountFen)}</Text><Text>充值现金记账 ¥{money(summary.topups.bookedAmountFen)} · 发放本金 ¥{money(summary.topups.principalIssuedFen)} / 赠额 ¥{money(summary.topups.bonusIssuedFen)}</Text><Text>预付不算服务消费，赠额不算实收现金。次卡已发{summary.punchCards.issuedUses}次，核销{summary.punchCards.redeemedUses}次（原实付 ¥{money(summary.punchCards.redeemedValueFen)}），撤销恢复{summary.punchCards.restoredUses}次，无现金退款。储值扣减本金 ¥{money(summary.storedValue.principalFen)} / 赠额 ¥{money(summary.storedValue.bonusFen)}（扣款登记日），不重复计现金收入。按原消费恢复本金 ¥{money(summary.storedValue.restoredPrincipalFen)} / 赠额 ¥{money(summary.storedValue.restoredBonusFen)}，无现金退款。</Text></View><View className="daily-service"><Text>服务消费（按服务发生日）</Text><Text className="cash-amount">¥{money(summary.service.amountFen)}</Text><Text>{summary.service.orderCount} 单 · {summary.service.quantity} 份服务</Text></View><View className="daily-external"><Text>外部实收（按实际收款日）</Text><Text className="cash-amount">¥{money(summary.external.amountFen)}</Text><Text>{summary.external.receiptCount} 笔 · 人工确认 · 尚未核对</Text></View><View className="daily-external-booked"><Text>外部款记账（按记账日）</Text><Text className="cash-amount">¥{money(summary.externalBooked.amountFen)}</Text><Text>{summary.externalBooked.receiptCount} 笔 · 补录与实际收款可能跨日</Text></View><View className="daily-waived"><Text>免单（按服务发生日）</Text><Text>{summary.waived.orderCount} 单 · 原价 ¥{money(summary.waived.originalAmountFen)} · 实收 ¥0.00</Text></View><View className="daily-refunds"><Text>现金退款（按实际退款日）</Text><Text className="cash-amount">¥{money(summary.refunds.amountFen)}</Text><Text>{summary.refunds.count} 笔 · 退款记账 ¥{money(summary.refundBooked.amountFen)}（{summary.refundBooked.count} 笔）</Text><Text>错误登记撤销 ¥{money(summary.corrections.amountFen)}（{summary.corrections.count} 笔，无现金支出）</Text><Text>记账现金净额 ¥{money(summary.cashNetFen)}</Text></View><Text className="note">这些口径不能直接相加。退款保留原收款和消费；退卡现金实际退付 ¥{money(summary.cardReturns.amountFen)} / 记账 ¥{money(summary.cardReturns.bookedAmountFen)}，注销赠额 ¥{money(summary.cardReturns.cancelledBonusFen)}、次数{summary.cardReturns.cancelledUses}。净额按服务现金与预付现金记账合计减服务退款、退卡退款与撤销计算，尚未实际核对。</Text>{summary.channelPrepayments?.map(v=><View key={v.channel+v.purpose} className="daily-channel-prepay"><Text>{v.channel==='wechat'?'微信':'支付宝'}{v.purpose==='stored_value'?'充值':'次卡购买'}确认已收 ¥{money(v.amountFen)}（{v.count}笔），记账 ¥{money(v.bookedAmountFen)}，未发放款 ¥{money(v.unappliedAmountFen)}；发本金 ¥{money(v.issuedPrincipalFen)} / 赠额 ¥{money(v.issuedBonusFen)} / 次数 {v.issuedUses}，当前待核实{v.pendingCount}笔。不计现金或服务消费，尚未对账。</Text></View>)}{summary.wechatPayments&&<View className="daily-wechat"><Text>微信服务确认已收 ¥{money(summary.wechatPayments.amountFen)}（{summary.wechatPayments.count}笔，渠道成功日）；记账 ¥{money(summary.wechatPayments.bookedAmountFen)}，未应用 ¥{money(summary.wechatPayments.unappliedAmountFen)}，当前待核实{summary.wechatPayments.pendingCount}笔。尚未对账，不计现金净额。</Text></View>}{summary.alipayPayments&&<View className="daily-alipay"><Text>支付宝服务确认已收 ¥{money(summary.alipayPayments.amountFen)}（{summary.alipayPayments.count}笔，渠道成功日）；记账 ¥{money(summary.alipayPayments.bookedAmountFen)}，未应用 ¥{money(summary.alipayPayments.unappliedAmountFen)}，当前待核实{summary.alipayPayments.pendingCount}笔。尚未对账，不计现金净额。</Text></View>}{summary.simulatedPayments&&<View className="daily-simulation"><Text>模拟支付验收 ¥{money(summary.simulatedPayments.amountFen)} · {summary.simulatedPayments.count}笔；未应用款 ¥{money(summary.simulatedPayments.unappliedAmountFen)}，当前待核实{summary.simulatedPayments.pendingCount}笔。不计实际收款或正式服务日结。</Text></View>}<Text className="note">更新于 {date(summary.generatedAt)}</Text></>}</View>;
}

