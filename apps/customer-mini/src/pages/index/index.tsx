import ExitNotice from './exit-notice';
import CustomerOperationCases from './operation-cases';
import OperationNoticePanel from './operation-notice';
import ChannelRefundHistory from './channel-refunds';
import Mixed from './mixed';
import ServicePayment from './service-payment';
import { useRef, useState } from 'react';
import { Button, Input, Text, View } from '@tarojs/components';
import Taro, { useLoad } from '@tarojs/taro';
import type { CustomerContext, SessionResult } from '@salon/contracts';
import Membership, { uuid } from './membership';
import Recovery from './recovery';
import Purchases from './purchases';
import Benefits from './benefits';
import StoredValue from './stored-value';
const tokenKey='salon.customer.session';
function storeIdFrom(value: string): string { const id=value.trim().replace(/^salon-store:/,'');if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))throw new Error('请扫描门店信息码或填写完整门店编号');return id; }
export default function CustomerHome() {
  const [paymentLaunch,setPaymentLaunch]=useState('');
  const [token,setToken]=useState('');const [identity,setIdentity]=useState('customer-a');const [entry,setEntry]=useState('');const [context,setContext]=useState<CustomerContext>();const [selected,setSelected]=useState<string>();const [error,setError]=useState('');const [busy,setBusy]=useState(false);
  const caseProtection=useRef({dirty:false,pending:false});
  async function canLeaveCase(){if(caseProtection.current.pending){await Taro.showModal({title:'请先核实原案件操作',content:'请重试原案件请求并核实结果后再切店或退出。',showCancel:false});return false;}if(caseProtection.current.dirty)return (await Taro.showModal({title:'放弃未提交案件资料？',content:'留在本店可继续填写，放弃后不生成新案件。',confirmText:'放弃并继续',cancelText:'继续填写'})).confirm;return true;}
  const session=useRef('');const epoch=useRef(0);const launch=useRef('');
  const [balanceRefresh,setBalanceRefresh]=useState(0);const [memberRefresh,setMemberRefresh]=useState(0);const refreshMembership=()=>setMemberRefresh(value=>value+1);
  function clear() {caseProtection.current={dirty:false,pending:false};epoch.current++;session.current='';setToken('');setContext(undefined);setSelected(undefined);setBusy(false);Taro.removeStorageSync(tokenKey);}
  async function request<T>(path:string,method:'GET'|'POST'='GET',data?:unknown,credential=session.current):Promise<T> {
    const response=await Taro.request<T & {message?:string;code?:string}>({url:API_BASE_URL+path,method,data,header:{'Content-Type':'application/json',...(credential?{Authorization:`Bearer ${credential}`}:{})},timeout:10000});
    if(response.statusCode===401 && credential && credential===session.current)clear();
    if(response.statusCode>=400)throw Object.assign(new Error(response.data.message || '操作未完成，请重试'),{status:response.statusCode,code:response.data.code});return response.data;
  }
  async function enter(id:string,credential:string,current:number) {
    const value=await request<CustomerContext>('/customer/stores/enter','POST',{requestId:uuid(),storeId:id},credential);
    if(current===epoch.current){setContext(value);setSelected(value.currentStoreId || undefined);}
  }
  async function restore(credential:string,current:number) {
    if(launch.current){await enter(storeIdFrom(launch.current),credential,current);launch.current='';return;}
    const value=await request<CustomerContext>('/customer/context','GET',undefined,credential);if(current===epoch.current){setContext(value);setSelected(value.currentStoreId || undefined);}
  }
  useLoad((options={})=>{
    if(options.paymentCode)setPaymentLaunch(decodeURIComponent(options.paymentCode));
    try{launch.current=options.storeId || (options.scene?decodeURIComponent(options.scene):'');if(launch.current)setEntry(storeIdFrom(launch.current));}catch(err){setError((err as Error).message);launch.current='';}
    const saved:SessionResult|undefined=Taro.getStorageSync(tokenKey);if(saved?.token && new Date(saved.expiresAt).getTime()>Date.now()){
      session.current=saved.token;setToken(saved.token);const current=++epoch.current;setBusy(true);void restore(saved.token,current).catch(err=>{if(current===epoch.current)setError(err.message);}).finally(()=>{if(current===epoch.current)setBusy(false);});
    }else Taro.removeStorageSync(tokenKey);
  });
  async function login() {const current=++epoch.current;setBusy(true);setError('');try{
    const value=DEV_LOGIN?await request<SessionResult>('/auth/customer/development','POST',{identity},''):await request<SessionResult>('/auth/customer/wechat','POST',{code:(await Taro.login()).code},'');
    if(current!==epoch.current)return;session.current=value.token;setToken(value.token);Taro.setStorageSync(tokenKey,value);await restore(value.token,current);
  }catch(err){if(current===epoch.current)setError((err as Error).message);}finally{if(current===epoch.current)setBusy(false);}}
  async function select(raw:string) {if(!(await canLeaveCase()))return;const current=++epoch.current;setSelected(undefined);setBusy(true);setError('');try{await enter(storeIdFrom(raw),session.current,current);}catch(err){if(current===epoch.current)setError((err as Error).message);}finally{if(current===epoch.current)setBusy(false);}}
  async function scan() {try{const result=await Taro.scanCode({scanType:['qrCode']});setEntry(result.result);await select(result.result);}catch(err){setError((err as Error).message || '未能读取门店信息码');}}
  async function logout() {if(!(await canLeaveCase()))return;const old=session.current;clear();setError('');try{await request('/auth/customer/logout','POST',{},old);}catch{setError('已退出本机，服务端注销结果未确认');}}
  const first=context?.stores.find(s=>s.id===context.firstStoreId);
  return <View className="page"><Text className="brand">青禾会员</Text><Text className="title">熟悉的小店，清楚的记录。</Text>{DEV_LOGIN && <Text className="note">开发验收模式 · 独立顾客身份</Text>}{!!error && <View className="error" role="alert">{error}</View>}
    {!token?<View className="card"><Text className="card-title">顾客登录</Text>{DEV_LOGIN && <Input value={identity} onInput={e=>setIdentity(e.detail.value)} placeholder="顾客开发身份" maxlength={40}/>}<Button disabled={busy} onClick={login}>{DEV_LOGIN?'顾客开发登录':'顾客微信登录'}</Button></View>:<>
      <View className="card"><Text className="card-title">进入门店</Text><Input value={entry} onInput={e=>setEntry(e.detail.value)} placeholder="门店编号或 salon-store 信息码" maxlength={100}/><View className="actions"><Button disabled={busy} onClick={()=>select(entry)}>进入这家门店</Button><Button disabled={busy} onClick={scan}>扫描门店信息码</Button></View><Text className="note">信息码用于选择门店，不是支付码。</Text></View>
      {context && <View className="card"><Text className="first-source">首次来源：{first?.name || context.firstStoreId || '尚未进入门店'}</Text><Text className="note">首次来源不限制在其他店建会员；不同门店各自核验。</Text><Text className="card-title">我到访过的门店</Text>{context.stores.map(s=><Button key={s.id} disabled={busy} onClick={()=>select(s.id)}>进入 {s.name}</Button>)}{context.hasMore && <Text>仅显示最近100家，其他门店可重新扫码进入。</Text>}</View>}
      <ServicePayment key={'service-payment-'+token} request={request} initialCode={paymentLaunch}/>{selected && <><OperationNoticePanel storeId={selected} request={request}/><ExitNotice key={selected+token+'-exit'} storeId={selected} request={request}/><CustomerOperationCases key={'cases-'+token+selected} storeId={selected} request={request} onProtection={v=>{caseProtection.current=v;}}/><Membership key={token+selected} storeId={selected} request={request} refreshKey={memberRefresh} onRefresh={refreshMembership}/><Purchases key={'purchases-'+token+selected} storeId={selected} request={request} refreshKey={memberRefresh}/><ChannelRefundHistory key={selected+'refunds'} storeId={selected} request={request} onDenied={refreshMembership} refreshKey={memberRefresh}/><Mixed key={'mixed-'+token+selected} storeId={selected} request={request} refreshKey={memberRefresh} onChanged={()=>setBalanceRefresh(n=>n+1)} onInvalidated={refreshMembership}/><StoredValue key={'stored-'+token+selected} storeId={selected} request={request} refreshKey={memberRefresh} onConsumed={()=>setBalanceRefresh(n=>n+1)} onInvalidated={refreshMembership}/><Benefits key={'benefits-'+token+selected} storeId={selected} refreshKey={memberRefresh+balanceRefresh} request={request}/><Recovery key={'recovery-'+token+selected} storeId={selected} request={request} refreshKey={memberRefresh} onRefresh={refreshMembership}/></>}<Button onClick={logout}>顾客退出登录</Button>
    </>}<Text className="footer">开发验收版本 · 储值消费须本人确认 · 充值及补款须核对店员发起的原单</Text></View>;
}
