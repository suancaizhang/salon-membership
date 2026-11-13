import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Checkbox, Empty, Input, Modal, Select, Spin, Tag } from 'antd';
import { completeCashRefundInput, requestCashRefundInput, type CashRefundRequest, type CompleteCashRefundInput, type OwnerCashRefundList, type RequestCashRefundInput } from '@salon/contracts';
import { request, RequestError } from './request';
import { displayTime, money } from './format';
import { ResponsiveRecords, useDetailFocus, useFormProtection, useGuardedAction, useValidationFocus } from './ui';

type Item = OwnerCashRefundList['items'][number];
type Pending = { action: 'request'; input: RequestCashRefundInput } | { action: 'complete'; input: CompleteCashRefundInput };
const localTime = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 23);
const status = (item: Item) => item.request?.completion ? item.request.completion.kind === 'refund' ? '现金退款已登记' : '错误登记已撤销' : item.request ? '待处理' : '未申请';

function RefundDetail({ item, storeId, onClose, onChanged, onAccessError }: { item: Item; storeId: string; onClose: () => void; onChanged: (value: CashRefundRequest) => void; onAccessError: (err: unknown) => void }) {
  const [data, setData] = useState(item.request); const [kind, setKind] = useState<RequestCashRefundInput['kind']>(item.request?.kind || 'refund');
  const [reason, setReason] = useState(''); const [evidence, setEvidence] = useState(''); const [occurred, setOccurred] = useState(localTime);
  const [confirmed, setConfirmed] = useState(false); const [modal, setModal] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [attempted,setAttempted]=useState(false);
  const storageKey = `cash-refund:${storeId}:${item.receipt.orderId}`;
  const [pending, setPending] = useState<Pending | undefined>(() => {
    try { const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
      if (saved?.action === 'request') { const parsed = requestCashRefundInput.safeParse(saved.input); if (parsed.success) return { action: 'request', input: parsed.data }; }
      if (saved?.action === 'complete') { const parsed = completeCashRefundInput.safeParse(saved.input); if (parsed.success) return { action: 'complete', input: parsed.data }; }
    } catch { /* Missing or stale local command: server history remains authoritative. */ }
    return undefined;
  });
  const live = useRef(true); const inFlight = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  function accepted(value: CashRefundRequest) {
    sessionStorage.removeItem(storageKey);
    if (!live.current) return;
    setPending(undefined); setData(value); onChanged(value);
  }
  async function send(command: Pending) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(''); setModal(false); setPending(command);
    sessionStorage.setItem(storageKey, JSON.stringify(command));
    const base = `/merchant/owner/stores/${storeId}/cash-refunds`;
    try { accepted(await request<CashRefundRequest>(command.action === 'request' ? `${base}/order/${item.receipt.orderId}/request` : `${base}/${data!.id}/complete`, command.input)); }
    catch (err) {
      if (!live.current) return;
      onAccessError(err);
      if (err instanceof RequestError && err.status < 500) {
        // A competing command can already have completed this receipt. Read it before offering another action.
        if (['REFUND_ALREADY_COMPLETED', 'REFUND_ALREADY_REQUESTED'].includes(err.code)) {
          try { const list = await request<OwnerCashRefundList>(`${base}/order/${item.receipt.orderId}`); if (list.items[0]?.request) { accepted(list.items[0].request); return; } }
          catch (recovery) { onAccessError(recovery); }
        } else { sessionStorage.removeItem(storageKey); setPending(undefined); }
      }
      setError(err instanceof Error ? err.message : '登记结果未确认，请核实原登记');
    } finally { inFlight.current = false; if (live.current) setBusy(false); }
  }
  function start() {
    setAttempted(true);setError('');
    if (!confirmed || evidence.trim().length < 4 || !occurred) { setError('请填写有效时间、至少4字的依据并勾选事实确认'); return; }
    const parsed = new Date(occurred + '+08:00');
    if (!Number.isFinite(parsed.getTime())) { setError('请填写有效的北京时间'); return; }
    setModal(true);
  }
  const done = data?.completion; const locked = busy || !!pending;
  const detailRef=useDetailFocus();
  useValidationFocus(detailRef,error);
  useFormProtection(!done && !!(reason || evidence || confirmed), !!pending && !done);
  return <section className="panel refund-detail detail-panel" ref={detailRef} tabIndex={-1} aria-label="现金处理详情"><div className="report-toolbar"><h2>原收款与处理记录</h2><Button onClick={onClose}>返回现金单列表</Button></div>
    <dl className="refund-facts"><dt>原订单</dt><dd>{item.receipt.orderId}</dd><dt>现金收款凭证</dt><dd>{item.receipt.number}</dd>
      <dt>原现金实收</dt><dd>¥{money(item.receipt.amountFen)} · 原价 ¥{money(item.receipt.originalTotalFen)}</dd>
      <dt>服务与收款</dt><dd>服务日 {item.receipt.serviceDay} · 收款记账 {displayTime(item.receipt.bookedAt)}</dd>
      <dt>原服务明细</dt><dd>{item.receipt.items.map(i => `${i.name} × ${i.quantity}（原售价 ¥${money(i.unitPriceFen)}）`).join('、')} · {item.receipt.serviceStaff.name}</dd>
    </dl>
    {error && <Alert type="error" showIcon title={error}/>}
    {data && <div className="refund-application"><Tag color={done ? 'green' : 'gold'}>{done ? done.kind === 'refund' ? '现金退款已登记' : '错误登记已撤销' : '待处理'}</Tag><p>{data.kind === 'refund' ? '整单现金退款' : '错误登记撤销'} · {data.reason}</p><p className="muted">申请人 {data.requestedBy} · {displayTime(data.requestedAt)}</p></div>}
    {done ? <div className="refund-completion"><h3>处理凭证 {done.number}</h3><p>整单金额 ¥{money(done.amountFen)} · {done.evidence}</p><p>发生：{displayTime(done.occurredAt)}（{done.occurredDay}）</p><p>记账：{displayTime(done.bookedAt)}（{done.bookedDay}）</p><p className="muted">处理人 {done.confirmedBy} · 人工确认，尚未核对。原收款及服务记录保留。</p></div> : <>
      {pending && <Alert type="warning" title="登记结果尚未确认" description="请核实原处理登记，勿再次向顾客交付现金。"/>}
      {!data ? <div className="refund-form"><label htmlFor="refund-kind">处理类型</label><Select id="refund-kind" value={kind} disabled={locked} onChange={setKind} options={[{ value: 'refund', label: '实际整单现金退款' }, { value: 'correction', label: '原现金登记错误（未真实收款）' }]}/>
        <label htmlFor="refund-reason">申请原因</label><Input id="refund-reason" value={reason} maxLength={300} disabled={locked} onChange={e => setReason(e.target.value)}/>
        <Button type="primary" disabled={locked || reason.trim().length < 2} onClick={() => void send({ action: 'request', input: { requestId: crypto.randomUUID(), kind, reason: reason.trim() } })}>创建现金处理申请</Button></div>
        : <div className="refund-form"><Alert type="info" title={data.kind === 'refund' ? `仅在已实际退妥 ¥${money(item.receipt.amountFen)} 后登记` : '仅用于原登记错误且未收到现金，不产生现金退款支出'}/>
          <label htmlFor="refund-evidence">退款凭据或更正依据</label><Input.TextArea id="refund-evidence" value={evidence} maxLength={300} disabled={locked} status={attempted&&evidence.trim().length<4?'error':undefined} aria-invalid={attempted&&evidence.trim().length<4} aria-describedby="refund-evidence-help" onChange={e => setEvidence(e.target.value)}/><small id="refund-evidence-help" className="muted">至少4字，填写已留存的退款凭据或更正依据。</small>
          <label htmlFor="refund-time">实际发生时间（北京时间）</label><Input id="refund-time" type="datetime-local" step="0.001" value={occurred} disabled={locked} onChange={e => setOccurred(e.target.value)}/>
          <Checkbox checked={confirmed} disabled={locked} onChange={e => setConfirmed(e.target.checked)}>{data.kind === 'refund' ? '已实际退妥整单现金' : '确认原登记错误且未真实收款'}</Checkbox>
          <Button type="primary" disabled={locked} onClick={start}>登记处理完成</Button></div>}
      {pending && <Button loading={busy} disabled={busy} onClick={() => void send(pending)}>核实原处理登记</Button>}
    </>}
    <Modal centered className="confirmation-modal" open={modal} title={data?.kind === 'refund' ? '确认已实际退妥' : '确认撤销错误登记'} okText={data?.kind === 'refund' ? '确认完成退款登记' : '确认完成撤销登记'} cancelText="暂不登记" onCancel={() => setModal(false)} onOk={() => {
      if (!data) return;
      const common = { requestId: crypto.randomUUID(), evidence: evidence.trim(), occurredAt: new Date(occurred + '+08:00').toISOString() };
      void send({ action: 'complete', input: data.kind === 'refund' ? { ...common, kind: 'refund', cashReturned: true } : { ...common, kind: 'correction', noCashCollected: true } });
    }}><p>整单 ¥{money(item.receipt.amountFen)}。请核对凭据和实际发生时间，确认后追加处理记录。</p><p>{evidence}</p></Modal>
  </section>;
}

export default function CashRefundsView({ storeId, initialDay, onAccessError }: { storeId: string; initialDay?: string; onAccessError: (error: unknown) => void }) {
  const [list, setList] = useState<OwnerCashRefundList>(); const [selected, setSelected] = useState<Item>(); const [error, setError] = useState('');
  const [query, setQuery] = useState(''); const [filter, setFilter] = useState(initialDay ? `day/${initialDay}` : ''); const [attempt, setAttempt] = useState(0);
  const run=useGuardedAction();const listRef=useRef<HTMLElement>(null);
  useEffect(() => {
    const controller = new AbortController(); setList(undefined); setSelected(undefined); setError('');
    request<OwnerCashRefundList>(`/merchant/owner/stores/${storeId}/cash-refunds${filter ? '/' + filter : ''}`, undefined, controller.signal)
      .then(value => { if (!controller.signal.aborted) setList(value); })
      .catch(err => { if (!controller.signal.aborted) { onAccessError(err); setError((err as Error).message); } });
    return () => controller.abort();
  }, [storeId, filter, attempt, onAccessError]);
  return <div><h2>现金退款</h2><form className="search-form" onSubmit={e=>{
    e.preventDefault();if (!/^[0-9a-f-]{36}$/i.test(query.trim())) { setError('请填写完整的原订单编号'); return; } run(()=>{setFilter(`order/${query.trim()}`);setAttempt(n=>n+1);});
  }}><label htmlFor="refund-search">按原订单编号查询</label><div className="report-toolbar"><Input id="refund-search" placeholder="输入原订单的完整编号" value={query} onChange={e=>setQuery(e.target.value)} allowClear/><Button htmlType="submit">查询原单</Button><Button onClick={()=>run(()=>{setFilter('');setQuery('');setAttempt(n=>n+1);})}>全部现金单</Button></div></form>
    {filter.startsWith('day/') && <p>发生或记账于 {filter.slice(4)} 的退款与撤销</p>}
    {error && <Alert type="error" title={error} action={<Button onClick={() => setAttempt(n => n + 1)}>重试现金处理查询</Button>}/>}
    {!list && !error && <Spin/>}
    {list && <section className="panel" ref={listRef} tabIndex={-1}>{!list.items.length ? <Empty description="没有符合条件的本店现金单"/> : <ResponsiveRecords<Item> rowKey={item => item.receipt.id} dataSource={list.items} renderCard={item=><><h3>¥{money(item.receipt.amountFen)} · {status(item)}</h3><p>{item.receipt.bookedDay} · {item.receipt.serviceStaff.name}</p><p className="record-number">{item.receipt.number}</p><Button onClick={()=>run(()=>setSelected(item))}>查看与处理</Button></>} columns={[
      { title: '原收款', width:350, render: (_, item) => <><div className="record-number">{item.receipt.number}</div><small>{item.receipt.bookedDay}</small></> },
      { title: '整单金额', width:130, render: (_, item) => '¥' + money(item.receipt.amountFen) }, { title: '处理进展', width:160, render: (_, item) => status(item) },
      { title: '操作', width:160, render: (_, item) => <Button onClick={() => run(()=>setSelected(item))}>查看与处理</Button> },
    ]}/>}{list.hasMore && <p className="muted">仅显示最近100笔，待处理优先；更早记录请按完整原订单编号查询。</p>}</section>}
    {selected && <RefundDetail key={selected.receipt.id} item={selected} storeId={storeId} onClose={()=>run(()=>{setSelected(undefined);listRef.current?.focus();listRef.current?.scrollIntoView({block:'start'});})} onAccessError={onAccessError} onChanged={value => {
      setSelected(old => old ? { ...old, request: value } : old);
      setList(old => old ? { ...old, items: old.items.map(item => item.receipt.id === value.receiptId ? { ...item, request: value } : item) } : old);
    }}/>}
  </div>;
}
