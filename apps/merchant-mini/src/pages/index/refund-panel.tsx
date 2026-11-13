import { useEffect, useRef, useState } from 'react';
import { Button, Input, Text, View } from '@tarojs/components';
import type { CashRefundRequest, RequestCashRefundInput } from '@salon/contracts';
import type { MerchantRequest } from './access-panel';

const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const n = Math.floor(Math.random() * 16); return (c === 'x' ? n : (n & 3) | 8).toString(16); });
export default function RefundPanel({ storeId, orderId, request, onDenied }: { storeId: string; orderId: string; request: MerchantRequest; onDenied: () => void }) {
  const [data, setData] = useState<CashRefundRequest | null>(); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<RequestCashRefundInput['kind']>('refund'); const [reason, setReason] = useState('');
  const command = useRef<RequestCashRefundInput>(); const live = useRef(true);
  const path = `/merchant/stores/${storeId}/orders/${orderId}/cash-refund`;
  function failed(err: unknown) {
    const problem = err as Error & { status?: number };
    if (problem.status === 401 || problem.status === 403) { setData(undefined); onDenied(); }
    else setError(problem.message || '查询失败，请重试');
  }
  async function load() {
    setBusy(true); setError('');
    try { const value = await request<CashRefundRequest | null>(path); if (live.current) { setData(value); if (value) command.current = undefined; } }
    catch (err) { if (live.current) failed(err); } finally { if (live.current) setBusy(false); }
  }
  useEffect(() => { live.current = true; void load(); return () => { live.current = false; }; }, [orderId]);
  async function submit() {
    if (busy) return;
    if (!command.current && reason.trim().length < 2) { setError('请填写至少2字的申请原因'); return; }
    command.current ||= { requestId: uuid(), kind, reason: reason.trim() };
    setBusy(true); setError('');
    try { const value = await request<CashRefundRequest>(path, 'POST', command.current); if (live.current) { setData(value); command.current = undefined; } }
    catch (err) { if (live.current) { const problem = err as Error & { status?: number; code?: string };
      if (problem.status && problem.status < 500) command.current = undefined;
      failed(err); if (problem.code === 'REFUND_ALREADY_REQUESTED') void load();
    } } finally { if (live.current) setBusy(false); }
  }
  return <View className="refund-section"><Text className="card-title">现金退款与错误登记撤销</Text><Text className="note">现场只提交申请；店主在 Web 核实后登记。申请不表示已经退钱。</Text>
    {!!error && <View className="error" role="alert">{error}</View>}
    {data === undefined ? <Button disabled={busy} onClick={load}>重查现金处理进展</Button> : data ? <View className="refund-progress">
      <Text>{data.completion ? data.completion.kind === 'refund' ? '现金退款已登记' : '错误登记已撤销' : '已申请 · 等待店主处理'}</Text>
      <Text className="note">{data.kind === 'refund' ? '整单现金退款' : '原现金登记错误'} · {data.reason}</Text>
      {data.completion && <><Text className="note" selectable>处理凭证 {data.completion.number}</Text><Text className="note">发生日 {data.completion.occurredDay} · 记账日 {data.completion.bookedDay}</Text><Text className="note">{data.completion.evidence} · 原收款记录保留</Text></>}
      <Button disabled={busy} onClick={load}>刷新处理进展</Button>
    </View> : <View><View className="actions"><Button disabled={busy || !!command.current} onClick={() => setKind('refund')}>{kind === 'refund' ? '✓ ' : ''}申请现金退款</Button><Button disabled={busy || !!command.current} onClick={() => setKind('correction')}>{kind === 'correction' ? '✓ ' : ''}申请错误登记撤销</Button></View>
      <Input value={reason} placeholder="现金退款或错误撤销原因" maxlength={300} disabled={busy || !!command.current} onInput={e => setReason(e.detail.value)}/>
      {command.current && <Text className="note">申请结果尚未确认，请核实原申请。</Text>}
      <Button disabled={busy} onClick={submit}>{command.current ? '核实原现金处理申请' : '提交现金处理申请'}</Button></View>}
  </View>;
}
