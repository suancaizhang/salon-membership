import { useEffect, useRef, useState } from 'react';
import { Button, Input, Text, View } from '@tarojs/components';
import type { CreateMemberInput, MemberDirectory, MemberProfile } from '@salon/contracts';
import type { MerchantRequest } from './access-panel';
export const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const n = Math.floor(Math.random()*16); return (c === 'x' ? n : (n & 3)|8).toString(16); });
export default function MemberPanel({ storeId, request, onDenied }: { storeId: string; request: MerchantRequest; onDenied: () => void }) {
  const [name,setName] = useState(''); const [phone,setPhone] = useState(''); const [query,setQuery] = useState('');
  const [data,setData] = useState<MemberDirectory>(); const [created,setCreated] = useState<MemberProfile>(); const [error,setError] = useState(''); const [busy,setBusy] = useState(false);
  const command = useRef<CreateMemberInput>(); const live = useRef(true); const flight = useRef(false); const queryVersion = useRef(0);
  const base = `/merchant/stores/${storeId}/member-directory`;
  function failed(err: unknown) { const e=err as Error & { status?: number }; if(e.status===401 || e.status===403) {setData(undefined);setCreated(undefined);onDenied();} else setError(e.message); }
  async function load() {
    const version=++queryVersion.current; setData(undefined);setError('');
    try { const value=await request<MemberDirectory>(query.trim() ? base+'/search' : base, query.trim() ? 'POST' : 'GET', query.trim() ? (/^1[3-9]\d{9}$/.test(query.trim()) ? {phone:query.trim()} : {memberNo:query.trim()}) : undefined); if(live.current && version===queryVersion.current) setData(value); }
    catch(err) {if(live.current && version===queryVersion.current) failed(err);}
  }
  useEffect(()=>{live.current=true;void load();return()=>{live.current=false;queryVersion.current++;};},[storeId]);
  async function save() {
    if(flight.current) return; flight.current=true;setBusy(true);setError('');
    try { if(!command.current) {if(phone.trim() && !/^1[3-9]\d{9}$/.test(phone.trim())) throw new Error('请填写有效手机号或留空');command.current={requestId:uuid(),displayName:name.trim(),phone:phone.trim() || null};}
      const value=await request<MemberProfile>(base,'POST',command.current); if(live.current) {command.current=undefined;setCreated(value);setName('');setPhone('');void load();}
    } catch(err) {if(live.current) {const e=err as Error & {status?:number};if(e.status && e.status<500) command.current=undefined;failed(err);}}
    finally {flight.current=false;if(live.current)setBusy(false);}
  }
  return <View className="member-panel"><Text className="card-title">现场会员建档与查找</Text><Text className="note">手机号可不填；重复号码保留独立档案。认领由店主在 Web 核验。</Text>
    {!!error && <View className="error" role="alert">{error}</View>}<Text className="field-label">会员称呼（可选）</Text><Input className="invite-input" value={name} onInput={e=>setName(e.detail.value)} placeholder="会员称呼（可选）" maxlength={80} disabled={busy || !!command.current}/><Text className="field-label">会员手机号（可不填）</Text><Input className="invite-input" value={phone} onInput={e=>setPhone(e.detail.value)} placeholder="会员手机号（可不填）" maxlength={11} disabled={busy || !!command.current}/>
    <Button className="primary" disabled={busy} onClick={save}>{command.current?'核实原会员建档':'保存现场会员'}</Button>{command.current && <Text className="note">保存结果尚未确认，请核实原命令，勿重新建档。</Text>}
    {created && <View><Text>已保存会员 · {created.displayName}</Text><Text className="created-member-number" selectable>{created.memberNo}</Text><Text className="note">{created.phoneMasked || '未登记手机号'}{created.duplicatePhoneCount>1?' · 同号有多份档案，请人工核验':''}</Text></View>}
    <Text className="field-label">会员编号或完整手机号</Text><Input className="invite-input" value={query} onInput={e=>setQuery(e.detail.value)} placeholder="按会员编号或完整手机号查找" maxlength={50}/><Button className="secondary" onClick={load}>查找现场会员</Button>
    {data && <>{data.items.length===0 && <Text>没有符合条件的会员</Text>}{data.items.map(m=><View key={m.id} className="member-item"><Text>{m.displayName} · {m.phoneMasked || '无手机号'}</Text><Text selectable>{m.memberNo}</Text>{m.duplicatePhoneCount>1 && <Text className="note">同号 {m.duplicatePhoneCount} 份档案，不自动合并</Text>}</View>)}{data.hasMore && <Text className="note">仅显示最近100份，请按完整编号或手机号查找。</Text>}</>}
  </View>;
}
