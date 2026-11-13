import { useEffect,useRef,useState } from 'react';
import { Button,Input,Text,View } from '@tarojs/components';
import type { CustomerMemberRecovery,CustomerMemberRecoveries,RequestMemberRecoveryInput } from '@salon/contracts';
import { uuid,type CustomerRequest } from './membership';
const labels={pending:'待店主核验',protected:'争议保护中',restored:'已恢复原会员',rejected:'已拒绝恢复'};
export default function Recovery({storeId,request,refreshKey=0,onRefresh}:{storeId:string;request:CustomerRequest;refreshKey?:number;onRefresh?:()=>void}){
  const [data,setData]=useState<CustomerMemberRecoveries>();const [number,setNumber]=useState('');const [phone,setPhone]=useState('');const [reason,setReason]=useState('');const [error,setError]=useState('');const [busy,setBusy]=useState(false);
  const command=useRef<RequestMemberRecoveryInput>();const live=useRef(true);const flight=useRef(false);const version=useRef(0);const base=`/customer/stores/${storeId}/member-recoveries`;
  async function load(){const current=++version.current;setError('');try{const value=await request<CustomerMemberRecoveries>(base);if(live.current && current===version.current){setData(value);if(value.items.some(r=>r.status==='pending'||r.status==='protected'))command.current=undefined;}}catch(err){if(live.current && current===version.current)setError((err as Error).message);}}
  useEffect(()=>{live.current=true;void load();return()=>{live.current=false;version.current++;};},[storeId,refreshKey]);
  async function submit(){if(flight.current)return;flight.current=true;setBusy(true);setError('');try{
    if(!command.current){if(!number.trim()||reason.trim().length<4)throw new Error('请填写原会员编号和至少4字的恢复原因');if(phone.trim()&&!/^1[3-9]\d{9}$/.test(phone.trim()))throw new Error('请填写有效新手机号或留空');command.current={requestId:uuid(),memberNo:number.trim(),reason:reason.trim(),...(phone.trim()?{newPhone:phone.trim()}:{})};}
    const value=await request<CustomerMemberRecovery>(base,'POST',command.current);if(live.current){command.current=undefined;setData(old=>({items:[value,...(old?.items.filter(r=>r.id!==value.id)||[])],limit:100,hasMore:old?.hasMore||false}));setNumber('');setPhone('');setReason('');}
  }catch(err){if(live.current){const e=err as Error & {status?:number;code?:string};if(e.status&&e.status<500)command.current=undefined;setError(e.message);if(e.code==='RECOVERY_PENDING_EXISTS')await load();}}finally{flight.current=false;if(live.current)setBusy(false);}}
  const active=data?.items.find(r=>r.status==='pending'||r.status==='protected');const locked=busy||!!command.current;
  return <View className="card account-recovery"><Text className="card-title">账户恢复与换绑</Text><Text className="note">更换微信或手机号时，保留原会员编号，由店主核对原归属后处理；申请不自动变更绑定。</Text>{!!error&&<View className="error" role="alert">{error}</View>}
    {active?<View><Text>{labels[active.status]}</Text><Text className="note">原会员编号 {active.memberNo} · {active.newPhoneMasked||'不变更手机号'}</Text><Text className="note">恢复申请编号</Text><Text className="recovery-id" selectable>{active.id}</Text><Text className="note">向店主或收银当面出示本次申请与核验码</Text><Text className="recovery-code claim-code" selectable>{active.verificationCode}</Text>{active.events.map(e=><View key={e.id}><Text>{labels[e.outcome]}</Text><Text>{e.reason}</Text></View>)}<Text className="note">证据不足时保持争议保护，需补充核验，不会自动解除。</Text></View>:data&&<View>
      <Input value={number} onInput={e=>setNumber(e.detail.value)} maxlength={50} disabled={locked} placeholder="恢复原会员编号"/><Input value={phone} onInput={e=>setPhone(e.detail.value)} maxlength={11} disabled={locked} placeholder="新手机号（可选）"/><Input value={reason} onInput={e=>setReason(e.detail.value)} maxlength={300} disabled={locked} placeholder="账户恢复原因"/>
      <Button disabled={busy} onClick={submit}>{command.current?'核实原恢复申请':'提交账户恢复申请'}</Button>{command.current&&<Text className="note">申请结果未确认，请核实原命令，勿重复申请。</Text>}
    </View>}
    {data?.items.filter(r=>r.status==='restored'||r.status==='rejected').map(r=><View key={r.id} className="claim-history"><Text>{labels[r.status]} · {r.memberNo}</Text>{r.events.map(e=><Text key={e.id}>{e.reason}</Text>)}</View>)}{data?.hasMore&&<Text className="note">仅显示最近100次本人恢复申请。</Text>}<Button onClick={onRefresh || load}>刷新账户恢复进展</Button>
  </View>;
}
