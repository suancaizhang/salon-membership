import { useEffect, useRef, useState } from 'react';
import { Button, Input, Text, View } from '@tarojs/components';
import Taro from '@tarojs/taro';
import type { ApprovePriceInput, ServiceOrder } from '@salon/contracts';
import type { MerchantRequest } from './access-panel';
const uuid=()=> 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const n=Math.floor(Math.random()*16);return(c==='x'?n:(n&3)|8).toString(16);});
const money=(fen:string)=>`${BigInt(fen)/100n}.${(BigInt(fen)%100n).toString().padStart(2,'0')}`;
export default function ApprovalPanel({order,canApprove,disabled,request,onChanged,onPending,onDenied}:{order:ServiceOrder;canApprove:boolean;disabled:boolean;request:MerchantRequest;onChanged:(order:ServiceOrder)=>void;onPending:(value:boolean)=>void;onDenied:()=>void}) {
  const [amount,setAmount]=useState('');const [reason,setReason]=useState('');const [busy,setBusy]=useState(false);const [error,setError]=useState('');const [pending,setPending]=useState(false);
  const command=useRef<ApprovePriceInput>();const live=useRef(true);const base=`/merchant/stores/${order.storeId}/orders/${order.id}`;
  useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
  const clear=()=>{command.current=undefined;setPending(false);onPending(false);};
  async function approve() {
    setBusy(true);setError('');
    try {
      let input=command.current;
      if(!input) {
        if(!/^(0|[1-9]\d{0,10})(\.\d{1,2})?$/.test(amount.trim())) throw new Error('请填写有效金额，最多两位小数，填0为免单');
        const [whole,fraction='']=amount.trim().split('.');const fen=(BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'))).toString();
        if(BigInt(fen)>9999999999999n || reason.trim().length<2) throw new Error('请核对金额并填写至少两个字的批准原因');
        const modal=await Taro.showModal({title:fen==='0'?'批准整单免单':'批准订单改价',content:`原价 ¥${money(order.originalTotalFen)}，新应付 ¥${money(fen)}。原因：${reason.trim()}。批准后旧版本确认失效。`});
        if(!modal.confirm || !live.current) return;
        input={requestId:uuid(),expectedPricingVersion:order.pricingVersion,amountFen:fen,reason:reason.trim()};command.current=input;setPending(true);onPending(true);
      }
      await request(base+'/price-approval','POST',input);const next=await request<ServiceOrder>(base);if(!live.current) return;
      clear();setAmount('');setReason('');onChanged(next);
    } catch(e) {
      if(!live.current) return;const problem=e as Error & {status?:number;code?:string};
      if(problem.status===401 || problem.status===403) {clear();onDenied();return;}
      if(problem.status && problem.status<500) {clear();if(problem.code==='ORDER_PRICE_CHANGED') {const next=await request<ServiceOrder>(base).catch(()=>undefined);if(next && live.current) onChanged(next);}}
      setError(problem.status || !command.current ? problem.message : '批准结果尚未确认，请重试原批准请求');
    } finally {if(live.current) setBusy(false);}
  }
  return <View className="approval-section"><Text className="note">原价合计 ¥{money(order.originalTotalFen)} · 当前应付版本 {order.pricingVersion}</Text>{order.approvals.length>0 && <View className="pricing-history"><Text className="card-title">店主批准记录</Text>{order.approvals.map(approval=><View key={approval.version} className="approval-record"><Text>版本 {approval.version} · {approval.kind==='waiver'?'免单':'改价'} · 应付 ¥{money(approval.approvedTotalFen)}</Text><Text className="note">{approval.reason}</Text><Text className="note">批准人 {approval.approvedBy.slice(0,8)}</Text></View>)}</View>}{canApprove && order.status==='draft' && <><Text className="card-title">店主批准改价或免单</Text><Input className="invite-input" value={amount} onInput={e=>setAmount(e.detail.value)} maxlength={16} placeholder="批准后的应付金额（元，可填0免单）" disabled={disabled || busy || pending}/><Input className="invite-input" value={reason} onInput={e=>setReason(e.detail.value)} maxlength={300} placeholder="改价或免单原因" disabled={disabled || busy || pending}/>{!!error && <View className="error" role="alert">{error}</View>}<Button className="secondary" disabled={disabled || busy || (!pending && (!amount.trim() || !reason.trim()))} onClick={approve}>{pending?'核实原批准请求':'批准新应付'}</Button></>}</View>;
}
