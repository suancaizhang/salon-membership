import { useEffect, useRef, useState } from 'react';
import { Button, Input, Text, View } from '@tarojs/components';
import type { CustomerMembership, CustomerMemberClaim, RequestMemberClaimInput } from '@salon/contracts';
export type CustomerRequest = <T>(path: string, method?: 'GET'|'POST', data?: unknown) => Promise<T>;
export const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const n=Math.floor(Math.random()*16);return(c==='x'?n:(n&3)|8).toString(16);});
export default function Membership({ storeId, request, refreshKey=0, onRefresh }: { storeId: string; request: CustomerRequest; refreshKey?:number; onRefresh?:()=>void }) {
  const [data,setData]=useState<CustomerMembership>();const [mode,setMode]=useState<'phone'|'memberNo'>('phone');const [value,setValue]=useState('');const [error,setError]=useState('');const [busy,setBusy]=useState(false);
  const command=useRef<RequestMemberClaimInput>();const live=useRef(true);const flight=useRef(false);const version=useRef(0);const base=`/customer/stores/${storeId}`;
  async function load() {const current=++version.current;setError('');try{const result=await request<CustomerMembership>(base+'/membership');if(live.current && current===version.current) {setData(result);if(result.member || result.claims.some(c=>!c.decision)) command.current=undefined;}}catch(err){if(live.current && current===version.current)setError((err as Error).message);}}
  useEffect(()=>{live.current=true;void load();return()=>{live.current=false;version.current++;};},[storeId,refreshKey]);
  async function submit() {
    if(flight.current) return;flight.current=true;setBusy(true);setError('');
    try {if(!command.current) {if(mode==='phone'?!/^1[3-9]\d{9}$/.test(value.trim()):!value.trim()) throw new Error('请填写有效手机号或完整会员编号');command.current={requestId:uuid(),...(mode==='phone'?{phone:value.trim()}:{memberNo:value.trim()})};}
      await request<CustomerMemberClaim>(base+'/member-claims','POST',command.current);if(live.current){command.current=undefined;await load();}
    }catch(err){if(live.current){const problem=err as Error & {status?:number;code?:string};if(problem.status && problem.status<500)command.current=undefined;setError(problem.message);if(problem.code==='CLAIM_PENDING_EXISTS'||problem.code==='MEMBER_ALREADY_BOUND') await load();}}
    finally{flight.current=false;if(live.current)setBusy(false);}
  }
  const pending=data?.claims.find(c=>!c.decision);const locked=busy || !!command.current;
  return <View className="card membership"><Text className="card-title">{data?.store.name || '本店会员'}</Text>{!!error && <View className="error" role="alert">{error}</View>}
    {data?.identityProtection?<View className="identity-protection"><Text>{data.identityProtection.message}</Text><Text className="note">原会员与历史记录保留，请到店核验；不要重新建档替代恢复。</Text></View>:data?.member ? <View className="verified-member"><Text>已核验的本人会员</Text><Text>{data.member.displayName}</Text><Text selectable>{data.member.memberNo}</Text><Text>{data.member.phoneMasked || '无登记手机号'}</Text></View> : pending ? <View><Text>等待店主核验</Text><Text className="body">请本人到店，向店主出示本次申请和核验码，并核对原会员凭据。</Text><Text className="claim-code" selectable>{pending.verificationCode}</Text><Text className="note">核验码仅用于本次申请，不表示手机号已通过验证。</Text></View> : data && <View><Text className="body">尚未绑定本店会员。申请后由店主核验，手机号匹配不会自动绑定。恢复原账号请使用下方账户恢复。</Text><View className="actions"><Button disabled={locked} onClick={()=>{setMode('phone');setValue('');}}>按手机号申请</Button><Button disabled={locked} onClick={()=>{setMode('memberNo');setValue('');}}>按会员编号申请</Button></View><Input value={value} onInput={e=>setValue(e.detail.value)} disabled={locked} placeholder={mode==='phone'?'认领手机号':'完整会员编号'} maxlength={50}/><Button disabled={busy} onClick={submit}>{command.current?'核实原认领申请':'提交认领申请'}</Button>{command.current && <Text>申请结果未确认，请核实原申请。</Text>}</View>}
    {data?.revokedBindings.map(b=><View key={b.id} className="binding-revoked claim-history"><Text>旧绑定已撤销</Text><Text>{b.reason}</Text><Text className="note">{new Date(b.revokedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})} · 当前归属以本店会员查询为准</Text></View>)}
    {data?.claims.filter(c=>c.decision).map(c=><View key={c.id} className="claim-history"><Text>{c.decision!.outcome==='approved'?'历史认领曾通过':'认领未通过'}</Text><Text>{c.decision!.reason}</Text></View>)}
    {data?.hasMore && <Text className="note">仅显示最近100次本人申请。</Text>}<Button onClick={onRefresh || load}>刷新本店会员与申请</Button>
  </View>;
}
