import {useEffect,useRef,useState} from 'react';
import {Button,Input,Text,View} from '@tarojs/components';
import Taro from '@tarojs/taro';
import type {CustomerServicePayment,CustomerPaymentStart} from '@salon/contracts';
import type {CustomerRequest} from './membership';
const uuid=()=> 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const n=Math.floor(Math.random()*16);return(c==='x'?n:(n&3)|8).toString(16);});
const labels={created:'等待发起',pending:'等待微信确认',unknown:'支付结果未知，请查询原笔',failed:'确认失败',closed:'确认关闭',succeeded:'微信支付完成',review:'存在异常，请店员核实'};
export default function ServicePayment({request,initialCode=''}:{request:CustomerRequest;initialCode?:string}) {
 const [code,setCode]=useState(initialCode),[data,setData]=useState<CustomerServicePayment>(),[busy,setBusy]=useState(false),[error,setError]=useState('');const alive=useRef(true),original=useRef<{paymentCode:string;requestId:string;accepted:true}>();
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 async function run(fn:()=>Promise<void>){if(busy)return;setBusy(true);setError('');try{await fn();}catch(e){if(alive.current)setError((e as Error).message);}finally{if(alive.current)setBusy(false);}}
 async function lookup(value=code){if(!/^salon-pay:[0-9a-f-]{36}:[A-Za-z0-9_-]{43}$/.test(value.trim()))throw new Error('请扫描或粘贴完整的本次服务支付码');const result=await request<CustomerServicePayment>('/customer/service-payments/lookup','POST',{paymentCode:value.trim()});if(alive.current){setCode(value.trim());setData(result);original.current=undefined;}}
 async function query(){const next=await request<CustomerServicePayment>('/customer/service-payments/query','POST',{paymentCode:code.trim()});if(alive.current)setData(next);}
 async function pay(){
  if(!data)return;const confirmed=await Taro.showModal({title:'确认本次微信服务支付',content:`${data.storeName}\n${data.items.map(i=>i.name+' × '+i.quantity).join('、')}\n应付 ¥${(Number(data.amountFen)/100).toFixed(2)}\n仅支付本次服务，不充值、不购买次卡。`,confirmText:'核对并支付',cancelText:'返回核对'});if(!confirmed.confirm||!alive.current)return;
  const command=original.current||{paymentCode:code.trim(),requestId:uuid(),accepted:true as const};original.current=command;
  const result=await request<CustomerPaymentStart>('/customer/service-payments/start','POST',command);if(!alive.current)return;setData(result.payment);
  if(result.parameters){const parameters=result.parameters;try{await Taro.requestPayment(parameters);}catch{if(alive.current)setError('微信收银台已返回，结果须查原支付确认；请勿另付一次。');}}
  if(alive.current)await query();
 }
 return <View className="card service-payment"><Text className="card-title">本次服务微信支付</Text><Text className="note">无需购买会员或绑定会员。请先核对门店、服务和金额；微信界面返回后仍须查询可信结果。</Text>{error&&<View className="error" role="alert">{error}</View>}<Input value={code} disabled={busy} maxlength={150} placeholder="粘贴本次服务支付码" onInput={e=>{setCode(e.detail.value);setData(undefined);original.current=undefined;}}/><View className="actions"><Button disabled={busy} onClick={()=>run(()=>lookup())}>查看本次服务</Button><Button disabled={busy} onClick={()=>run(async()=>{const result=await Taro.scanCode({scanType:['qrCode']});await lookup(result.result);})}>扫描服务支付码</Button></View>{data&&<View className="service-payment-detail"><Text className="card-title">{data.storeName}</Text>{data.items.map((i,n)=><Text key={n} className="body-text">{i.name} × {i.quantity}</Text>)}<Text className="note">主要服务人员：{data.serviceStaffName}</Text><Text className="body-text">本次应付 ¥{(Number(data.amountFen)/100).toFixed(2)}</Text><Text className="body-text">{labels[data.state]}</Text>{data.receivedAmountFen&&<Text className="body-text">微信确认已收 ¥{(Number(data.receivedAmountFen)/100).toFixed(2)}</Text>}{data.reviewReason&&<Text className="error">{data.reviewReason}</Text>}{data.providerTransactionId&&<Text className="note">微信交易号 {data.providerTransactionId}</Text>}<Text className="note">订单 {data.orderId}</Text>{data.canPay&&<Button disabled={busy} onClick={()=>run(pay)}>核对并微信支付</Button>}<Button disabled={busy} onClick={()=>run(query)}>查询本次微信支付结果</Button><Text className="note">取消或超时不会自动释放原支付；请店员先查单，确认未支付并关闭后再换方式。</Text></View>}</View>;
}
