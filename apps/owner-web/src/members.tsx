import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Checkbox, Empty, Input, Modal, Select, Spin, Tag, type InputRef } from 'antd';
import type { CreateMemberInput, DecideMemberClaimInput, MemberClaimDecision, MemberDirectory, MemberProfile, OwnerMemberClaim, OwnerMemberClaims, SearchMembersInput } from '@salon/contracts';
import { request, RequestError } from './request';
import { displayTime } from './format';
import { Identifier, ResponsiveRecords, useDetailFocus, useFormProtection, useGuardedAction, useValidationFocus } from './ui';
const status = (c: OwnerMemberClaim) => c.decision ? c.decision.outcome === 'approved' ? '已核验绑定' : '已拒绝' : '待核验';

function CreateMember({ storeId, onCreated, onAccessError }: { storeId: string; onCreated: () => void; onAccessError: (err: unknown) => void }) {
  const [name,setName]=useState('');const [phone,setPhone]=useState('');const [saved,setSaved]=useState<MemberProfile>();const [error,setError]=useState('');const [busy,setBusy]=useState(false);const [pending,setPending]=useState(false);
  const command=useRef<CreateMemberInput>();const live=useRef(true);const flight=useRef(false);
  const phoneInput=useRef<InputRef>(null);const [phoneError,setPhoneError]=useState('');
  useFormProtection(!!(name || phone), pending);
  useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
  async function save() {
    if(flight.current)return;flight.current=true;setBusy(true);setError('');
    try {if(!command.current){if(phone.trim() && !/^1[3-9]\d{9}$/.test(phone.trim())){setPhoneError('请填写有效的11位手机号，或留空');phoneInput.current?.focus();return;}setPhoneError('');command.current={requestId:crypto.randomUUID(),displayName:name.trim(),phone:phone.trim() || null};}
      setPending(true);const value=await request<MemberProfile>(`/merchant/owner/stores/${storeId}/member-directory`,command.current);
      if(live.current){command.current=undefined;setPending(false);setSaved(value);setName('');setPhone('');onCreated();}
    }catch(err){if(live.current){onAccessError(err);if(err instanceof RequestError && err.status<500){command.current=undefined;setPending(false);}setError((err as Error).message);}}
    finally{flight.current=false;if(live.current)setBusy(false);}
  }
  return <section className="panel"><h2>建立会员档案</h2><p className="muted">无需绑定微信即可建档。手机号可选，重复号码保留不同会员编号。</p>{error && <Alert type="error" title={error}/>}
    <div className="member-create-form"><label htmlFor="member-name">会员称呼（可选）</label><Input id="member-name" value={name} maxLength={80} disabled={busy || pending} onChange={e=>setName(e.target.value)}/>
      <label htmlFor="member-phone">会员手机号（可不填）</label><div><Input ref={phoneInput} id="member-phone" value={phone} inputMode="tel" status={phoneError?'error':undefined} aria-invalid={!!phoneError} aria-describedby={phoneError?'member-phone-error':undefined} maxLength={11} disabled={busy || pending} onChange={e=>{setPhone(e.target.value);setPhoneError('');}}/>{phoneError && <p id="member-phone-error" className="field-error" role="alert">{phoneError}</p>}</div><Button type="primary" aria-label={pending?'核实原会员建档':'保存会员档案'} loading={busy} onClick={save}>{pending?'核实原会员建档':'保存会员档案'}</Button></div>
    {pending && <Alert type="warning" title="建档结果未确认，请核实原命令，勿重复建档"/>}
    {saved && <div className="member-created"><Tag color="green">会员档案已保存</Tag><p>{saved.displayName} · {saved.phoneMasked || '未登记手机号'}</p><p>{saved.memberNo}</p>{saved.duplicatePhoneCount>1 && <Alert type="warning" title={`本店同号 ${saved.duplicatePhoneCount} 份档案，认领时必须人工核对，不自动合并`}/>}</div>}
  </section>;
}

function ClaimDetail({ claim, storeId, storeName, onClose, onChanged, onAccessError }: { claim: OwnerMemberClaim; storeId: string; storeName: string; onClose: () => void; onChanged: (decision: MemberClaimDecision) => void; onAccessError: (err: unknown) => void }) {
  const [memberId,setMemberId]=useState<string>();const [code,setCode]=useState('');const [reason,setReason]=useState('');const [verified,setVerified]=useState(false);const [decision,setDecision]=useState(claim.decision);
  const [error,setError]=useState('');const [busy,setBusy]=useState(false);const [pending,setPending]=useState(false);const [modal,setModal]=useState<'approved'|'rejected'>();const [candidates,setCandidates]=useState(claim.candidates);const [memberNo,setMemberNo]=useState('');
  const command=useRef<DecideMemberClaimInput>();const flight=useRef(false);const live=useRef(true);const base=`/merchant/owner/stores/${storeId}`;
  const detailRef=useDetailFocus();
  const [attempted,setAttempted]=useState<'approved'|'rejected'>();
  useValidationFocus(detailRef,error);
  useFormProtection(!decision && !!(memberId || code || reason || verified), pending);
  useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
  function accept(value: MemberClaimDecision) {if(!live.current)return;command.current=undefined;setPending(false);setDecision(value);onChanged(value);}
  async function send(input: DecideMemberClaimInput) {
    if(flight.current)return;flight.current=true;command.current=input;setPending(true);setBusy(true);setError('');setModal(undefined);
    try{accept(await request<MemberClaimDecision>(`${base}/member-claims/${claim.id}/decision`,input));}
    catch(err){if(live.current){onAccessError(err);if(err instanceof RequestError && err.status<500){
      if(err.code==='CLAIM_ALREADY_DECIDED') {try{const list=await request<OwnerMemberClaims>(base+'/member-claims');const saved=list.items.find(c=>c.id===claim.id)?.decision;if(saved){accept(saved);return;}}catch(recovery){onAccessError(recovery);}}
      else{command.current=undefined;setPending(false);}
    }setError((err as Error).message);}}
    finally{flight.current=false;if(live.current)setBusy(false);}
  }
  function confirm(outcome:'approved'|'rejected') {
    setAttempted(outcome);setError('');if(reason.trim().length<4){setError('请填写至少4字的核验依据或拒绝原因');return;}
    if(outcome==='approved' && (!memberId || !/^[A-F0-9]{8}$/.test(code.trim()) || !verified)){setError('请明确选定档案、核对8位核验码并勾选身份确认');return;}setModal(outcome);
  }
  async function findCandidate() {setError('');try{const result=await request<MemberDirectory>(base+'/member-directory/search',{memberNo:memberNo.trim()});if(live.current)setCandidates(result.items);}catch(err){if(live.current){onAccessError(err);setError((err as Error).message);}}}
  const locked=busy || pending;
  return <section className="panel detail-panel" ref={detailRef} tabIndex={-1} aria-label="认领核验详情"><div className="report-toolbar"><h2>认领核验</h2><Button onClick={onClose}>返回认领列表</Button></div><Tag color={decision?'green':'gold'}>{decision?decision.outcome==='approved'?'已核验绑定':'已拒绝':'待核验'}</Tag>
    <p>{claim.phoneMasked || claim.requestedMemberNo} · {displayTime(claim.submittedAt)}</p><Identifier value={claim.id} label="完整申请编号"/><Identifier value={claim.customerId} label="顾客账号编号"/><p className="muted">请当面核对顾客手机上的本次申请与核验码；手机号和姓名不能单独证明归属。</p>
    {error && <Alert type="error" title={error}/>}{decision?<div><p>{decision.reason}</p><p className="muted">决定于 {displayTime(decision.decidedAt)}；原档案与核验记录保留。</p></div>:<>
      {claim.candidates.length>1 && <Alert type="warning" title="同号有多份档案，请核对原会员编号与凭据，明确选定一份"/>}
      {pending && <Alert type="warning" title="核验结果未确认，请核实原核验结果"/>}
      <div className="refund-form"><label htmlFor="claim-member">选定会员档案</label><Select id="claim-member" virtual={false} value={memberId} disabled={locked} status={attempted==='approved'&&!memberId?'error':undefined} aria-invalid={attempted==='approved'&&!memberId} onChange={setMemberId} placeholder="核对后明确选定，不自动匹配" options={candidates.map(m=>({value:m.id,label:`${m.displayName} · ${m.memberNo} · ${m.phoneMasked || '无手机号'}`}))}/>
        {claim.hasMoreCandidates && <><p className="muted">候选仅前100份，可按完整原会员编号查找；服务端仍核验其与本次申请匹配。</p><Input aria-label="候选会员编号" value={memberNo} disabled={locked} onChange={e=>setMemberNo(e.target.value)}/><Button disabled={locked} onClick={findCandidate}>查询候选原档案</Button></>}
        {candidates.length===0 && <p>无匹配档案，请核对申请编号/手机号，资料不符可说明原因拒绝，不新建或合并档案代替认领。</p>}
        <label htmlFor="claim-code">顾客出示的核验码</label><Input id="claim-code" value={code} maxLength={8} disabled={locked} status={attempted==='approved'&&!/^[A-F0-9]{8}$/.test(code.trim())?'error':undefined} aria-invalid={attempted==='approved'&&!/^[A-F0-9]{8}$/.test(code.trim())} aria-describedby="claim-code-help" onChange={e=>setCode(e.target.value.toUpperCase())}/><small id="claim-code-help" className="muted">填写顾客本次申请出示的8位核验码。</small>
        <label htmlFor="claim-reason">核验依据或拒绝原因</label><Input.TextArea id="claim-reason" value={reason} maxLength={300} disabled={locked} status={attempted&&reason.trim().length<4?'error':undefined} aria-invalid={!!attempted&&reason.trim().length<4} aria-describedby="claim-reason-help" onChange={e=>setReason(e.target.value)}/><small id="claim-reason-help" className="muted">至少4字，拒绝原因会向申请顾客展示。</small>
        <Checkbox checked={verified} disabled={locked} onChange={e=>setVerified(e.target.checked)}>已核对本人身份与原会员资料</Checkbox>
        <div className="report-toolbar"><Button type="primary" disabled={locked} onClick={()=>confirm('approved')}>核验绑定</Button><Button danger disabled={locked} onClick={()=>confirm('rejected')}>拒绝本次申请</Button></div>
        {pending && <Button disabled={busy} loading={busy} onClick={()=>command.current && void send(command.current)}>核实原核验结果</Button>}
      </div>
    </>}
    <Modal centered className="confirmation-modal" open={!!modal} title={modal==='approved'?'确认核验与会员归属':'确认拒绝认领'} okText={modal==='approved'?'确认核验并绑定':'确认拒绝认领'} cancelText="暂不绑定" onCancel={()=>setModal(undefined)} onOk={()=>{
      const common={requestId:crypto.randomUUID(),reason:reason.trim()};void send(modal==='approved'?{...common,outcome:'approved',memberId:memberId!,verificationCode:code.trim(),identityVerified:true}:{...common,outcome:'rejected'});
    }}><dl className="confirmation-facts"><dt>门店</dt><dd>{storeName}</dd><dt>本次申请</dt><dd>{claim.id}</dd><dt>目标顾客账号</dt><dd>{claim.customerId}</dd>{modal==='approved' && <><dt>选定会员</dt><dd>{candidates.find(m=>m.id===memberId)?.displayName} · {candidates.find(m=>m.id===memberId)?.phoneMasked || '无手机号'}<br/>{candidates.find(m=>m.id===memberId)?.memberNo}</dd></>}</dl><p>{modal==='approved'?'确认将选定原会员绑定给本次顾客申请。已有绑定不能覆盖；申请码和原凭据仍须当面核验。':'拒绝原因将展示给申请顾客。'}</p><p>{reason}</p></Modal>
  </section>;
}

export default function MembersView({ storeId, storeName, onAccessError }: { storeId: string; storeName: string; onAccessError: (err: unknown) => void }) {
  const [directory,setDirectory]=useState<MemberDirectory>();const [claims,setClaims]=useState<OwnerMemberClaims>();const [selected,setSelected]=useState<OwnerMemberClaim>();const [query,setQuery]=useState('');const [filter,setFilter]=useState<SearchMembersInput>({});const [attempt,setAttempt]=useState(0);const [error,setError]=useState('');
  const base=`/merchant/owner/stores/${storeId}`;
  const run=useGuardedAction();const listRef=useRef<HTMLElement>(null);
  useEffect(()=>{
    const controller=new AbortController();setDirectory(undefined);setClaims(undefined);setSelected(undefined);setError('');
    Promise.all([request<MemberDirectory>(Object.keys(filter).length?base+'/member-directory/search':base+'/member-directory',Object.keys(filter).length?filter:undefined,controller.signal),request<OwnerMemberClaims>(base+'/member-claims',undefined,controller.signal)])
      .then(([members,applications])=>{if(!controller.signal.aborted){setDirectory(members);setClaims(applications);}}).catch(err=>{if(!controller.signal.aborted){onAccessError(err);setError((err as Error).message);}});
    return()=>controller.abort();
  },[storeId,attempt,filter,onAccessError]);
  return <div><CreateMember key={storeId} storeId={storeId} onAccessError={onAccessError} onCreated={()=>setAttempt(n=>n+1)}/>
    <section className="panel"><h2>本店会员</h2><form className="search-form" onSubmit={e=>{e.preventDefault();const action=()=>setFilter(query.trim()?(/^1[3-9]\d{9}$/.test(query.trim())?{phone:query.trim()}:{memberNo:query.trim()}):{});if(selected)run(action);else action();}}><label htmlFor="member-search">会员编号或完整手机号</label><div className="report-toolbar"><Input id="member-search" placeholder="输入完整会员编号或11位手机号" value={query} maxLength={50} onChange={e=>setQuery(e.target.value)} allowClear/><Button htmlType="submit">查找会员</Button><Button onClick={()=>{const action=()=>{setFilter({});setQuery('');setAttempt(n=>n+1);};if(selected)run(action);else action();}}>刷新会员与认领</Button></div></form>
      {error && <Alert type="error" title={error} action={<Button onClick={()=>setAttempt(n=>n+1)}>重试会员查询</Button>}/>}{!directory && !error && <Spin/>}
      {directory && <><ResponsiveRecords<MemberProfile> rowKey="id" dataSource={directory.items} renderCard={m=><><h3>{m.displayName}</h3><p>{m.phoneMasked || '未登记手机号'}</p><Identifier value={m.memberNo} label="完整会员编号"/>{m.duplicatePhoneCount>1 && <Tag color="gold">同号 {m.duplicatePhoneCount} 份 · 人工核验</Tag>}</>} columns={[{title:'称呼',dataIndex:'displayName',width:140},{title:'手机号',width:160,render:(_,m)=>m.phoneMasked || '未登记'},{title:'会员编号',width:290,render:(_,m)=><Identifier value={m.memberNo} label="完整会员编号"/>},{title:'同号档案',width:170,render:(_,m)=>m.duplicatePhoneCount>1?`${m.duplicatePhoneCount} 份 · 人工核验`:'—'}]}/>{directory.hasMore && <p className="muted">仅最近100份，更多档案请按完整会员编号或手机号查找。</p>}</>}
    </section>
    {claims && <section className="panel" ref={listRef} tabIndex={-1}><h2>本店认领申请</h2>{!claims.items.length?<Empty description="暂无认领申请"/>:<ResponsiveRecords<OwnerMemberClaim> rowKey="id" dataSource={claims.items} renderCard={c=><><h3>{c.phoneMasked || '按会员编号申请'}</h3><p>{status(c)} · {displayTime(c.submittedAt)}</p>{c.requestedMemberNo && <Identifier value={c.requestedMemberNo} label="原会员编号"/>}<Button onClick={()=>run(()=>setSelected(c))}>核验此申请</Button></>} columns={[{title:'申请人账号',width:160,render:(_,c)=>c.customerId.slice(0,8)},{title:'申请核对信息',width:300,render:(_,c)=>c.phoneMasked || <Identifier value={c.requestedMemberNo || '未提供'} label="原会员编号"/>},{title:'进展',width:140,render:(_,c)=>status(c)},{title:'操作',width:160,render:(_,c)=><Button onClick={()=>run(()=>setSelected(c))}>核验此申请</Button>}]}/>}{claims.hasMore && <p>仅显示最近100条，待核验优先。</p>}</section>}
    {selected && <ClaimDetail key={selected.id} claim={selected} storeId={storeId} storeName={storeName} onClose={()=>run(()=>{setSelected(undefined);listRef.current?.focus();listRef.current?.scrollIntoView({block:'start'});})} onAccessError={onAccessError} onChanged={decision=>{setSelected(old=>old?{...old,decision}:old);setClaims(old=>old?{...old,items:old.items.map(c=>c.id===selected.id?{...c,decision}:c)}:old);}}/>}
  </div>;
}
