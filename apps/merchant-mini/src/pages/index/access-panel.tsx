import { useEffect, useRef, useState } from 'react';
import { Button, Text, View } from '@tarojs/components';
import Taro from '@tarojs/taro';
import type { AuditSummary, CaseSummary, GrantCaseInput, MemberSummary, OwnerInvitation, SelectedStore, StaffSummary } from '@salon/contracts';
import OrderPanel from './order-panel';
import MemberPanel from './member-panel';
import RecoveryFieldPanel from './recovery-field-panel';
import PurchasePanel from './purchase-panel';

export type MerchantRequest = <T>(path: string, method?: 'GET' | 'POST', data?: unknown) => Promise<T>;
// Request IDs are deduplication keys, not security capabilities.
const requestId = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const n = Math.floor(Math.random() * 16); return (c === 'x' ? n : (n & 3) | 8).toString(16); });
const date = (value: string) => new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
const actionLabels: Record<string,string> = { 'order.price_approved': '店主批准订单应付', 'order.waiver_completed': '完成批准免单', 'external.received': '补录外部实收', 'cash.received': '确认现金实收', 'service.published': '发布服务版本', 'service_staff.saved': '保存服务人员', 'service_staff.disabled': '停用服务人员', 'order.walk_in_created': '创建散客服务单', 'store.selected': '进入门店', 'cashier.invitation_issued': '签发收银邀请', 'cashier.invitation_accepted': '领取收银邀请', 'staff.disabled': '停用员工', 'support.case_created': '建立客服案件', 'support.granted': '授权客服', 'support.revoked': '撤销客服授权', 'support.members_read': '客服查看指定会员', 'support.member_read': '客服查看会员详情', 'members.listed': '查看会员名单', 'store.created': '创建门店', 'owner.invitation_issued': '签发店主邀请', 'owner.invitation_accepted': '领取店主邀请' };

Object.assign(actionLabels,{'prepay.channel_issued':'渠道购卡收款并发放','prepay.channel_cancelled':'取消已关闭渠道预付','prepay.operating_changed':'变更新增预付经营控制','payment.capability_configured':'配置渠道能力','payment.created':'发起渠道支付','payment.observed':'核实渠道支付结果','payment.observation_rejected':'记录渠道通知异常'});
export default function AccessPanel({ store, request, onDenied }: { store: SelectedStore; request: MerchantRequest; onDenied: () => void }) {
  const [staff, setStaff] = useState<StaffSummary[]>([]);
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [members, setMembers] = useState<MemberSummary[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [audit, setAudit] = useState<AuditSummary[]>([]);
  const [invitation, setInvitation] = useState<OwnerInvitation>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<Record<string,GrantCaseInput>>({});
  const live = useRef(true);
  const base = `/merchant/stores/${store.id}`;
  async function refresh() {
    // Check current membership before displaying any store-specific information.
    await request(base + '/select', 'POST', {});
    if (store.role !== 'owner') return;
    const [people, issues, memberList, history] = await Promise.all([
      request<StaffSummary[]>(base + '/staff'), request<CaseSummary[]>(base + '/cases'),
      request<MemberSummary[]>(base + '/members'), request<AuditSummary[]>(base + '/audit'),
    ]);
    if (live.current) { setStaff(people); setCases(issues); setMembers(memberList); setAudit(history); }
  }
  async function run(work: () => Promise<void>) {
    setBusy(true); setError('');
    try { await work(); }
    catch (e) {
      if (!live.current) return;
      const problem = e as Error & { status?: number };
      if (problem.status === 401 || problem.status === 403) { setStaff([]); setCases([]); setMembers([]); setAudit([]); setInvitation(undefined); onDenied(); }
      if (live.current) setError(problem.message || '网络异常，请重试');
    } finally { if (live.current) setBusy(false); }
  }
  useEffect(() => { live.current = true; void run(refresh); return () => { live.current = false; }; }, [store.id]);
  async function invite() {
    const value = await request<OwnerInvitation>(base + '/cashier-invitation', 'POST', {});
    if (live.current) setInvitation(value);
    await refresh();
  }
  async function disable(person: StaffSummary) {
    const result = await Taro.showModal({ title: '停用收银授权', content: '该员工将立即失去本店权限，历史记录保留。' });
    if (!result.confirm) return;
    await request(`${base}/staff/${person.id}/disable`, 'POST', {}); await refresh();
  }
  async function grant(issue: CaseSummary) {
    const ids = [...selected].sort();
    let input = pending.current[issue.id];
    if (!input || JSON.stringify(input.memberIds) !== JSON.stringify(ids)) {
      input = { requestId: requestId(), memberIds: ids, expiresAt: new Date(Date.now() + 3600_000).toISOString() };
      pending.current[issue.id] = input;
    }
    await request(`${base}/cases/${issue.id}/grant`, 'POST', input);
    delete pending.current[issue.id]; setSelected([]); await refresh();
  }
  return <View className="card access-panel">
    <Text className="card-title">当前门店 · {store.name}</Text>
    <Text className="body-text">当前身份：{store.role === 'owner' ? '店主' : '收银'}。所有操作仅适用于此门店。</Text>
    <OrderPanel store={store} request={request} onDenied={onDenied}/>
    <MemberPanel key={store.id} storeId={store.id} request={request} onDenied={onDenied}/>
    <RecoveryFieldPanel key={'recovery-'+store.id} storeId={store.id} request={request} onDenied={onDenied}/>
    <PurchasePanel key={'purchase-'+store.id} storeId={store.id} request={request} onDenied={onDenied}/>
    {!!error && <View className="error">{error}</View>}
    {store.role === 'owner' ? <>
      <View className="section-title"><Text className="card-title">人员管理</Text><Button className="secondary" disabled={busy} onClick={() => run(invite)}>邀请收银</Button></View>
      {invitation && <View className="access-note"><Text>请将授权码只交给已核验的收银，重新生成会撤销未领取的旧码。</Text><Text className="secret-code" selectable>{'salon-cashier:' + invitation.code}</Text><Text>有效期至 {date(invitation.expiresAt)}</Text><Button className="text-button" onClick={() => Taro.setClipboardData({ data: 'salon-cashier:' + invitation.code })}>复制收银授权码</Button></View>}
      {staff.map(person => <View className="person-row" key={person.id}><View><Text>{person.role === 'owner' ? '店主' : '收银'} · {person.userId.slice(0, 8)}</Text><Text className="note">{person.status === 'active' ? '授权有效' : '已停用 · 历史保留'}</Text></View>{person.role === 'cashier' && person.status === 'active' && <Button className="text-button danger" disabled={busy} onClick={() => run(() => disable(person))}>停用授权</Button>}</View>)}
      <Text className="card-title section-gap">客服案件授权</Text><Text className="body-text">选择与案件相关的会员，授权指定客服只读1小时；可随时撤销。</Text>
      {members.length === 0 && <Text className="note">暂无会员资料，暂不能授予会员读取权限。</Text>}
      {members.map(member => <Button key={member.id} className={selected.includes(member.id) ? 'member-choice selected' : 'member-choice'} disabled={busy} onClick={() => setSelected(old => old.includes(member.id) ? old.filter(id => id !== member.id) : [...old, member.id])}>{selected.includes(member.id) ? '☑' : '□'} {member.displayName} · {member.id.slice(0, 8)}</Button>)}
      {cases.length === 0 && <Text className="note">暂无平台分配的客服案件。</Text>}
      {cases.map(issue => <View key={issue.id} className="case-card"><Text>{issue.reason}</Text><Text className="note">案件 {issue.id.slice(0, 8)} · 指定客服 {issue.supportUserId.slice(0, 8)}</Text><Text className="note">{issue.grant && !issue.grant.revokedAt ? '授权截止 ' + date(issue.grant.expiresAt) : '尚未授权或已撤销'}</Text><View className="actions"><Button className="secondary" disabled={busy || !selected.length || selected.length > 20} onClick={() => run(() => grant(issue))}>授权所选会员1小时</Button>{issue.grant && !issue.grant.revokedAt && <Button className="text-button danger" disabled={busy} onClick={() => run(async () => { await request(`${base}/cases/${issue.id}/revoke`, 'POST', {}); await refresh(); })}>撤销客服授权</Button>}</View></View>)}
      <Text className="card-title section-gap">最近操作记录</Text>
      {audit.slice(0, 12).map(event => <View className="audit-row" key={event.id}><Text>{actionLabels[event.action] || event.action}</Text><Text className="note">{date(event.createdAt)}{event.caseId ? ' · 案件 ' + event.caseId.slice(0, 8) : ''}</Text></View>)}
    </> : <Text className="note">人员与客服授权由店主管理。</Text>}
    <Button className="text-button" disabled={busy} onClick={() => run(refresh)}>刷新当前门店权限</Button>
  </View>;
}



