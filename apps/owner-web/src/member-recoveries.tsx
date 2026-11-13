import React,{useEffect,useRef,useState} from 'react';
import { Alert,Button,Checkbox,Empty,Input,Modal,Select,Spin,Table,Tag } from 'antd';
import type { DecideMemberRecoveryInput,MemberBindingHistory,MemberContactHistory,OwnerMemberRecovery,OwnerMemberRecoveries,RecoveryProgressEvent } from '@salon/contracts';
import { request,RequestError } from './request';
import { displayTime } from './format';
import { Identifier, ResponsiveRecords, useDetailFocus, useFormProtection, useGuardedAction, useValidationFocus } from './ui';
const labels={pending:'待店主核验',protected:'争议保护中',restored:'已恢复原会员',rejected:'已拒绝恢复'};

function RecoveryDetail({initial,storeId,storeName,onClose,onChanged,onAccessError}:{initial:OwnerMemberRecovery;storeId:string;storeName:string;onClose:()=>void;onChanged:(value:OwnerMemberRecovery)=>void;onAccessError:(err:unknown)=>void}){
  const [data,setData]=useState(initial);const [code,setCode]=useState('');const [evidence,setEvidence]=useState('');const [reason,setReason]=useState('');const [method,setMethod]=useState<'original_account'|'in_person_documents'>('in_person_documents');const [verified,setVerified]=useState(false);const [maintain,setMaintain]=useState(false);
  const [error,setError]=useState('');const [busy,setBusy]=useState(false);const [pending,setPending]=useState(false);const [needsRefresh,setNeedsRefresh]=useState(true);const [modal,setModal]=useState<RecoveryProgressEvent['outcome']>();
  const command=useRef<DecideMemberRecoveryInput>();const live=useRef(true);const flight=useRef(false);const base=`/merchant/owner/stores/${storeId}/member-recoveries/${initial.id}`;
  const detailRef=useDetailFocus();
  const [attempted,setAttempted]=useState<RecoveryProgressEvent['outcome']>();
  useValidationFocus(detailRef,error);
  async function load(){setBusy(true);setError('');try{const value=await request<OwnerMemberRecovery>(base);if(live.current){setData(value);setNeedsRefresh(false);onChanged(value);if(value.status==='restored'||value.status==='rejected'||(command.current?.outcome==='protected'&&value.status==='protected')){command.current=undefined;setPending(false);}}}catch(err){if(live.current){onAccessError(err);setNeedsRefresh(true);setError((err as Error).message);}}finally{if(live.current)setBusy(false);}}
  useEffect(()=>{live.current=true;void load();return()=>{live.current=false;};},[]);
  async function send(input:DecideMemberRecoveryInput){if(flight.current)return;flight.current=true;command.current=input;setPending(true);setBusy(true);setError('');setModal(undefined);
    try{await request<RecoveryProgressEvent>(base+'/decision',input);if(live.current){command.current=undefined;setPending(false);setAttempted(undefined);setCode('');setEvidence('');setReason('');setVerified(false);setMaintain(false);setNeedsRefresh(true);await load();}}
    catch(err){if(live.current){onAccessError(err);if(err instanceof RequestError&&err.status<500){
      command.current=undefined;setPending(false);
      if(['RECOVERY_ALREADY_DECIDED','RECOVERY_ALREADY_PROTECTED','RECOVERY_BINDING_CHANGED'].includes(err.code)){
        setNeedsRefresh(true);if(err.code==='RECOVERY_BINDING_CHANGED'){setVerified(false);setMaintain(false);setCode('');setEvidence('');setReason('');}await load();
      }
    }setError((err as Error).message);}}
    finally{flight.current=false;if(live.current)setBusy(false);}
  }
  function confirm(outcome:RecoveryProgressEvent['outcome']){
    setAttempted(outcome);setError('');if(outcome==='rejected'&&data.status==='protected'&&(!maintain||evidence.trim().length<8)){setError('证据不足不能关闭保护；请核实维持原归属并留充分依据，或继续补证');return;}
    if(reason.trim().length<4){setError('请填写至少4字的处理原因');return;}
    if(outcome!=='rejected'&&!data.activeBinding){setError('没有原有效绑定，请核对原会员编号；首次认领使用会员管理');return;}
    if(outcome==='restored'&&(!verified||!/^[A-F0-9]{8}$/.test(code.trim())||evidence.trim().length<8)){setError('请核对目标申请核验码、原归属，并填写至少8字的充分核验依据');return;}
    setModal(outcome);
  }
  function submitModal(){const outcome=modal;if(!outcome)return;const common={requestId:crypto.randomUUID(),reason:reason.trim()};const bindingId=data.activeBinding?.id || null;
    const input:DecideMemberRecoveryInput=outcome==='protected'?{...common,outcome,expectedBindingId:bindingId!}:outcome==='restored'?{...common,outcome,expectedBindingId:bindingId!,verificationCode:code.trim(),identityVerified:true,originalOwnershipVerified:true,verificationMethod:method,evidence:evidence.trim()}:{...common,outcome,expectedBindingId:bindingId,originalOwnershipVerified:data.status==='protected'&&maintain,evidence:evidence.trim()};void send(input);
  }
  const terminal=data.status==='restored'||data.status==='rejected';const locked=busy||pending||needsRefresh;const otherProtection=data.holdActive&&data.status!=='protected';
  useFormProtection(!terminal && !!(code || evidence || reason || verified || maintain), pending);
  return <section className="panel identity-history detail-panel" ref={detailRef} tabIndex={-1} aria-label="账户恢复详情"><div className="report-toolbar"><h2>账户恢复详情</h2><Button disabled={busy} onClick={load}>重查恢复案件</Button><Button onClick={onClose}>返回恢复列表</Button></div><Tag color={data.status==='protected'?'orange':terminal?'green':'gold'}>{labels[data.status]}</Tag>
    <p>原会员编号 {data.memberNo}</p><Identifier value={data.id} label="完整恢复申请编号"/><Identifier value={data.customerId} label="目标顾客账号编号"/><p>申请新号码：{data.newPhoneMasked||'不变更手机号'} · {data.reason}</p>
    {data.member?<p>原会员：{data.member.displayName} · 当前联系方式 {data.member.phoneMasked||'未登记'}；会员编号保持不变。</p>:<Alert type="warning" title="未找到原会员，请核对编号。首次认领请使用会员管理，不重建会员代替恢复。"/>}
    {otherProtection&&<Alert type="warning" title="该会员已在其他恢复案件中受保护，请先处理原争议案件"/>}{data.status==='protected'&&<Alert type="warning" title="争议保护中：原绑定保留，尚未移交归属，不自动解除"/>}{error&&<Alert type="error" showIcon title={error}/>}
    <h3>现场线索</h3>{data.notes.length?data.notes.map(n=><div key={n.id}><p>{n.note}</p><p className="muted">登记人 {n.recordedBy} · {displayTime(n.recordedAt)}</p></div>):<p className="muted">尚无现场线索。线索不能代替店主核验。</p>}
    {!terminal&&<div className="refund-form">
      {pending&&<Alert type="warning" title="处理结果尚未确认，请核实原恢复处理，不要重复发起换绑"/>}
      <label htmlFor="recovery-code">目标顾客出示的恢复核验码</label><Input id="recovery-code" value={code} maxLength={8} disabled={locked} status={attempted==='restored'&&!/^[A-F0-9]{8}$/.test(code.trim())?'error':undefined} aria-invalid={attempted==='restored'&&!/^[A-F0-9]{8}$/.test(code.trim())} aria-describedby="recovery-code-help" onChange={e=>setCode(e.target.value.toUpperCase())}/><small id="recovery-code-help" className="muted">填写目标账号本次恢复申请出示的8位码。</small>
      <label htmlFor="recovery-method">核验方式</label><Select id="recovery-method" virtual={false} value={method} disabled={locked} onChange={setMethod} options={[{value:'original_account',label:'原账号核对'},{value:'in_person_documents',label:'现场原始凭据（原账号不可用）'}]}/>
      <label htmlFor="recovery-evidence">核验依据</label><Input.TextArea id="recovery-evidence" value={evidence} maxLength={500} disabled={locked} status={(attempted==='restored'||(attempted==='rejected'&&data.status==='protected'))&&evidence.trim().length<8?'error':undefined} aria-invalid={(attempted==='restored'||(attempted==='rejected'&&data.status==='protected'))&&evidence.trim().length<8} aria-describedby="recovery-evidence-help" onChange={e=>setEvidence(e.target.value)}/><small id="recovery-evidence-help" className="muted">恢复原会员或解除争议保护时，至少填写8字的充分依据。</small>
      <label htmlFor="recovery-reason">处理原因</label><Input.TextArea id="recovery-reason" value={reason} maxLength={300} disabled={locked} status={attempted&&reason.trim().length<4?'error':undefined} aria-invalid={!!attempted&&reason.trim().length<4} aria-describedby="recovery-reason-help" onChange={e=>setReason(e.target.value)}/><small id="recovery-reason-help" className="muted">至少4字，处理原因会向申请顾客展示。</small>
      <Checkbox disabled={locked} checked={verified} onChange={e=>setVerified(e.target.checked)}>已核实身份与原会员归属</Checkbox>
      {data.status==='protected'&&<Checkbox disabled={locked} checked={maintain} onChange={e=>setMaintain(e.target.checked)}>已核实维持原归属，可解除保护</Checkbox>}
      {data.activeBinding && <Identifier value={data.activeBinding.id} label="原有效绑定编号"/>}<p className="muted">提交时重新检查绑定版本；核验依据仅向本店店主展示，处理原因会向本人展示。</p>
      <div className="report-toolbar"><Button type="primary" disabled={locked||!data.activeBinding||otherProtection} onClick={()=>confirm('restored')}>核验并恢复原会员</Button><Button disabled={locked||!data.activeBinding||data.status==='protected'||otherProtection} onClick={()=>confirm('protected')}>证据不足转争议保护</Button><Button danger disabled={locked} onClick={()=>confirm('rejected')}>拒绝恢复申请</Button></div>
      {pending&&<Button loading={busy} aria-label="核实原恢复处理" disabled={busy} onClick={()=>command.current&&void send(command.current)}>核实原恢复处理</Button>}
    </div>}
    <h3>处理记录</h3>{data.events.length?data.events.map(e=><div key={e.id} className="recovery-event"><p>{labels[e.outcome]} · {e.reason}</p>{e.evidence&&<p>核验依据：{e.evidence}</p>}<p className="muted">处理人 {e.decidedBy} · {displayTime(e.decidedAt)}</p></div>):<p className="muted">尚未处理，不改变原绑定。</p>}
    <h3>绑定历史</h3><Table<MemberBindingHistory> rowKey="id" dataSource={data.bindings} pagination={false} scroll={{x:780}} columns={[{title:'绑定与前序',render:(_,b)=><><p>{b.id}</p><small>前序 {b.parentBindingId||'首次认领'}</small></>},{title:'会员账号',dataIndex:'customerId'},{title:'状态',render:(_,b)=>b.revokedAt?'已撤销':'当前有效'},{title:'核验/撤销',render:(_,b)=><><p>{displayTime(b.boundAt)}</p>{b.revokedAt&&<><p>撤销：{displayTime(b.revokedAt)}</p><p>{b.revocationReason}</p><small>操作人 {b.revokedBy}</small></>}</>}]}/>
    <h3>联系方式版本</h3><Table<MemberContactHistory> rowKey="version" dataSource={data.contacts} pagination={false} scroll={{x:730}} columns={[{title:'版本',width:120,render:(_,c)=>c.version===0?'原始建档':`第${c.version}版`},{title:'手机号',width:160,render:(_,c)=>c.phoneMasked||'未登记'},{title:'记录时间',width:190,render:(_,c)=>displayTime(c.recordedAt)},{title:'恢复依据',width:260,render:(_,c)=>c.recoveryId||'原始会员记录'}]}/>
    <Modal centered className="confirmation-modal" open={!!modal} title={modal==='protected'?'确认进入争议保护':modal==='restored'?'确认核验恢复与换绑':'确认拒绝恢复'} okText={modal==='protected'?'确认转入争议保护':modal==='restored'?'确认恢复与换绑':'确认拒绝恢复'} cancelText="暂不处理" onCancel={()=>setModal(undefined)} onOk={submitModal}><dl className="confirmation-facts"><dt>门店</dt><dd>{storeName}</dd><dt>原会员</dt><dd>{data.member?.displayName || '未找到原会员'}<br/>{data.memberNo}</dd><dt>当前手机号</dt><dd>{data.member?.phoneMasked || '未登记'}</dd><dt>申请新号码</dt><dd>{data.newPhoneMasked || '不变更手机号'}</dd><dt>本次申请</dt><dd>{data.id}</dd><dt>目标顾客账号</dt><dd>{data.customerId}</dd></dl><p>{modal==='restored'?'保留原会员编号与历史，撤销当前绑定，按本次核验建立继任绑定。申请码与原归属证据仍须核验。':modal==='protected'?'保持原归属并暂时保护会员资料，需要补证或核实维持原归属后才能解除。':'处理原因会向申请顾客展示。受保护案件只有核实维持原归属后才解除保护。'}</p><p>{reason}</p></Modal>
  </section>;
}

export default function MemberRecoveriesView({storeId,storeName,onAccessError}:{storeId:string;storeName:string;onAccessError:(err:unknown)=>void}){
  const [data,setData]=useState<OwnerMemberRecoveries>();const [selected,setSelected]=useState<OwnerMemberRecovery>();const [query,setQuery]=useState('');const [filter,setFilter]=useState('');const [attempt,setAttempt]=useState(0);const [error,setError]=useState('');const base=`/merchant/owner/stores/${storeId}/member-recoveries`;
  const run=useGuardedAction();const listRef=useRef<HTMLElement>(null);
  useEffect(()=>{const controller=new AbortController();setData(undefined);setSelected(undefined);setError('');
    const load=filter?request<OwnerMemberRecovery>(base+'/'+filter,undefined,controller.signal).then(value=>({items:[value],limit:1,hasMore:false})):request<OwnerMemberRecoveries>(base,undefined,controller.signal);
    load.then(value=>{if(!controller.signal.aborted)setData(value);}).catch(err=>{if(!controller.signal.aborted){onAccessError(err);setError((err as Error).message);}});return()=>controller.abort();
  },[storeId,filter,attempt,onAccessError]);
  return <div><h2>账户恢复与换绑</h2><form className="search-form" onSubmit={e=>{e.preventDefault();if(!/^[0-9a-f-]{36}$/i.test(query.trim())){setError('请填写完整恢复申请编号');return;}run(()=>{setFilter(query.trim());setAttempt(n=>n+1);});}}><label htmlFor="recovery-search">恢复申请编号查询</label><div className="report-toolbar"><Input id="recovery-search" placeholder="输入顾客出示的完整恢复申请编号" value={query} onChange={e=>setQuery(e.target.value)} allowClear/><Button htmlType="submit">查询恢复案件</Button><Button onClick={()=>run(()=>{setFilter('');setQuery('');setAttempt(n=>n+1);})}>刷新恢复待办</Button></div></form>
    <p className="muted">先核对原会员、原归属和目标账号申请。证据不足请转争议保护，保留原会员与历史。</p>{error&&<Alert type="error" title={error} action={<Button onClick={()=>setAttempt(n=>n+1)}>重试恢复查询</Button>}/>}{!data&&!error&&<Spin/>}
    {data&&<section className="panel" ref={listRef} tabIndex={-1}>{data.items.length?<ResponsiveRecords<OwnerMemberRecovery> rowKey="id" dataSource={data.items} renderCard={r=><><h3>{r.member?.displayName || '待核对原会员'}</h3><p>{r.newPhoneMasked||'沿用原号码'} · {labels[r.status]}</p><Identifier value={r.memberNo} label="原会员编号"/><Button onClick={()=>run(()=>setSelected(r))}>查看恢复案件</Button></>} columns={[{title:'原会员',width:280,render:(_,r)=><><div>{r.member?.displayName || '待核对原会员'}</div><Identifier value={r.memberNo} label="原会员编号"/></>},{title:'申请新号码',width:160,render:(_,r)=>r.newPhoneMasked||'沿用原号码'},{title:'处理进展',width:160,render:(_,r)=>labels[r.status]},{title:'操作',width:170,render:(_,r)=><Button onClick={()=>run(()=>setSelected(r))}>查看恢复案件</Button>}]}/>:<Empty description="暂无账户恢复申请"/>}{data.hasMore&&<p className="muted">最近100条，未决优先；更早记录可按完整恢复编号查询。</p>}</section>}
    {selected&&<RecoveryDetail key={selected.id} initial={selected} storeId={storeId} storeName={storeName} onClose={()=>run(()=>{setSelected(undefined);listRef.current?.focus();listRef.current?.scrollIntoView({block:'start'});})} onAccessError={onAccessError} onChanged={value=>{setData(old=>old?{...old,items:old.items.map(r=>r.id===value.id?value:r)}:old);}}/>}
  </div>;
}
