import ImportAssistance from './import-assistance';
import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Drawer, Empty, Form, Input, Modal, Select, Table, Tag } from 'antd';
import type { CaseSummary, MemberSummary, StoreSummary } from '@salon/contracts';

type Request = <T>(path: string, body?: unknown) => Promise<T>;
const date = (value: string) => new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
export default function SupportWorkbench({ role, stores, request, logout, back, openOperations }: { openOperations:()=>void; role: 'admin' | 'support'; stores: StoreSummary[]; request: Request; logout: () => void; back: () => void }) {
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [accounts, setAccounts] = useState<{id:string;email:string}[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [requestId, setRequestId] = useState('');
  const [opened, setOpened] = useState<CaseSummary>();
  const [members, setMembers] = useState<MemberSummary[]>([]);
  const [detail, setDetail] = useState<MemberSummary>();
  const [form] = Form.useForm();
  const viewVersion = useRef(0);
  const live = useRef(true);
  async function refresh() {
    const value = await request<CaseSummary[]>('/platform/cases');
    if (live.current) setCases(value);
  }
  async function run(work: () => Promise<void>) {
    setBusy(true); setError('');
    try { await work(); } catch (e) { if (live.current) { setError((e as Error).message); setMembers([]); setDetail(undefined); } }
    finally { if (live.current) setBusy(false); }
  }
  useEffect(() => {
    live.current = true;
    void run(async () => { await refresh(); if (role === 'admin') { const value = await request<{id:string;email:string}[]>('/platform/support-accounts'); if (live.current) setAccounts(value); } });
    return () => { live.current = false; viewVersion.current++; };
  }, []);
  async function read(issue: CaseSummary) {
    const version = ++viewVersion.current;
    setMembers([]); setDetail(undefined); setOpened(issue);
    const value = await request<MemberSummary[]>(`/platform/cases/${issue.id}/members`);
    const currentCases = await request<CaseSummary[]>('/platform/cases');
    if (version !== viewVersion.current || !live.current || document.hidden) return;
    const currentCase = currentCases.find(c => c.id === issue.id);
    if (!currentCase?.grant || currentCase.grant.revokedAt || new Date(currentCase.grant.expiresAt).getTime() <= Date.now()) throw new Error('案件未获授权、已过期或已撤销');
    setCases(currentCases); setOpened(currentCase); setMembers(value);
  }
  useEffect(() => {
    if (!opened?.grant || !members.length) return;
    const timer = window.setTimeout(() => { viewVersion.current++; setMembers([]); setDetail(undefined); setError('授权已到期，请联系店主重新授权'); }, Math.max(0, new Date(opened.grant.expiresAt).getTime() - Date.now()));
    // Revalidate while visible. Hide cached member data whenever the tab is left.
    const onHidden = () => { if (document.hidden) { viewVersion.current++; setMembers([]); setDetail(undefined); } };
    document.addEventListener('visibilitychange', onHidden);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', onHidden); };
  }, [opened, members.length]);
  async function create(values: { storeId: string; supportUserId: string; reason: string }) {
    await request('/platform/cases', { ...values, requestId }); setCreating(false); form.resetFields(); await refresh();
  }
  return <div className="workspace">
    <aside className="sidebar"><div className="brand"><span className="brand-mark">禾</span><span>青禾 <small>SALON WORKSPACE</small></span></div><div className="nav-caption">平台支持</div>{role === 'admin' && <button className="nav-guide" onClick={back}>门店管理</button>}<div className="nav-active">客服案件</div><div className="sidebar-bottom">按案件授权 · 每次读取留痕<p>青禾 · T02</p></div></aside>
    <div className="main-shell"><header className="topbar"><span>平台 / 客服案件</span><div className="account">{role === 'support' ? '案件客服' : '平台管理员'}<Button type="text" onClick={logout}>退出登录</Button></div></header>
      <main><Button onClick={openOperations}>投诉与退款案件</Button><details><summary>老会员导入协助（需店主专用授权）</summary><ImportAssistance request={request}/></details><section className="page-heading"><div><span className="eyebrow">每一份访问，都有明确范围</span><h1>{role === 'support' ? '我的客服案件' : '客服案件'}</h1><p className="muted">{role === 'support' ? '仅展示分配给您的案件。会员资料需店主另行授权，且按时失效。' : '指定客服、记录处理原因，再由店主确认会员范围和有效期。'}</p></div>{role === 'admin' && <Button type="primary" onClick={() => { setRequestId(crypto.randomUUID()); setCreating(true); }}>新建案件</Button>}</section>
        {error && <Alert role="alert" type="error" title={error} showIcon className="form-alert"/>}
        <Alert type="info" title="会员访问需单独授权" description="案件本身不授予会员读取权限。仅指定客服可在店主授权范围和期限内读取，不能修改会员资料。" showIcon/>
        <section className="store-section support-section"><div className="section-heading"><h2>案件名单 <span>{cases.length}</span></h2><Button disabled={busy} onClick={() => run(async () => { setMembers([]); setDetail(undefined); await refresh(); })}>刷新案件</Button></div>
          <Table<CaseSummary> rowKey="id" dataSource={cases} pagination={{ pageSize: 8 }} scroll={{ x: 700 }} locale={{ emptyText: <Empty description="暂无分配的案件"/> }} columns={[
            { title: '处理原因', dataIndex: 'reason', render: (value, issue) => <div className="store-cell"><div><b>{value}</b><small>案件 {issue.id.slice(0,8)} · 门店 {stores.find(s => s.id === issue.storeId)?.name || issue.storeId.slice(0,8)}</small></div></div> },
            { title: '授权状态', render: (_, issue) => issue.grant && !issue.grant.revokedAt && new Date(issue.grant.expiresAt).getTime() > Date.now() ? <><Tag color="green">限时只读</Tag><small>{date(issue.grant.expiresAt)}</small></> : <Tag>待授权或已失效</Tag> },
            { title: '创建时间', render: (_, issue) => date(issue.createdAt) },
            { title: '操作', render: (_, issue) => role === 'support' ? <Button type="link" disabled={busy} onClick={() => run(() => read(issue))}>查看授权会员</Button> : <span className="muted">等待店主处理</span> },
          ]}/>
        </section>
        {opened && <section className="store-section support-section"><div className="section-heading"><div><h2>案件授权会员</h2><p>{opened.reason}</p></div><Button disabled={busy} onClick={() => run(() => read(opened))}>重新核验授权</Button></div>
          <Table<MemberSummary> rowKey="id" dataSource={members} pagination={false} locale={{ emptyText: '暂无可显示资料，请核验案件授权' }} columns={[
            { title: '会员', dataIndex: 'displayName' }, { title: '会员编号', dataIndex: 'id' },
            { title: '操作', render: (_, member) => <Button type="link" disabled={busy} onClick={() => run(async () => {
              setDetail(undefined); const version = viewVersion.current;
              const value = await request<MemberSummary>(`/platform/cases/${opened.id}/members/${member.id}`);
              if (live.current && version === viewVersion.current && !document.hidden && opened.grant && new Date(opened.grant.expiresAt).getTime() > Date.now()) setDetail(value);
            })}>查看详情</Button> },
          ]}/>
        </section>}
      </main>
    </div>
    <Drawer title="分配客服案件" open={creating} onClose={() => setCreating(false)}><Form form={form} layout="vertical" requiredMark={false} onValuesChange={() => setRequestId(crypto.randomUUID())} onFinish={values => run(() => create(values))}>
      <Form.Item label="案件门店" name="storeId" rules={[{required:true}]}><Select options={stores.map(s => ({ value: s.id, label: s.name }))}/></Form.Item>
      <Form.Item label="指定客服" name="supportUserId" rules={[{required:true}]}><Select options={accounts.map(a => ({ value: a.id, label: a.email }))}/></Form.Item>
      <Form.Item label="处理原因" name="reason" rules={[{required:true,min:4,max:300}]}><Input.TextArea rows={4} maxLength={300}/></Form.Item>
      {!accounts.length && <Alert type="warning" title="暂无客服账号，请先由部署负责人配置独立客服账号。"/>}
      <Button type="primary" htmlType="submit" loading={busy}>分配案件</Button>
    </Form></Drawer>
    <Modal title="授权会员资料" open={!!detail} onCancel={() => setDetail(undefined)} footer={<Button onClick={() => setDetail(undefined)}>关闭</Button>}>{detail && <><p>{detail.displayName}</p><p className="muted">{detail.id}</p><p>仅可读取本案件授权的基础资料。</p></>}</Modal>
  </div>;
}
