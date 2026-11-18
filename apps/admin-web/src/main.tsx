import ExitWorkbench from '../../shared-web/exit-workbench';
import PilotWorkbench from '../../shared-web/pilot-workbench';
import TransferWorkbench from '../../shared-web/transfer-workbench';
import OperationCaseWorkbench from '../../shared-web/operation-case-workbench';
import SoftwareRefundWorkbench from '../../shared-web/software-refund-workbench';
import OperationWorkbench from '../../shared-web/operation-workbench';
import SubscriptionWorkbench from '../../shared-web/subscription-workbench';
import ImportAssistance from './import-assistance';
import PaymentWorkbench from '../../shared-web/payment-workbench';
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Alert, App, Button, ConfigProvider, Drawer, Empty, Form, Input, Modal, Table, Tag } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import QRCode from 'qrcode';
import type { OwnerInvitation, StoreSummary } from '@salon/contracts';
import { salonTheme } from '../../shared-web/theme';
import '../../shared-web/tokens.css';
import './styles.css';
import SupportWorkbench from './support-workbench';

class RequestError extends Error { constructor(message: string, public status: number) { super(message); } }
async function request<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch('/api' + path, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const value = await res.json();
  if (!res.ok) throw new RequestError(value.message || '请求失败，请稍后重试', res.status);
  return value;
}
const date = (value: string) => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value));

function Workbench() {
  const { message } = App.useApp();
  const [operationProtection,setOperationProtection]=useState({dirty:false,pending:false});
  function closeSubscription(){if(operationProtection.pending){void message.warning('请先重试原经营状态请求并核实');return;}if(operationProtection.dirty){Modal.confirm({title:'放弃尚未提交的经营资料？',okText:'放弃并关闭',cancelText:'继续填写',onOk:()=>{setOperationProtection({dirty:false,pending:false});setSubscriptionStore(undefined);}});return;}setSubscriptionStore(undefined);}
  const [softwareRefundStore,setSoftwareRefundStore]=useState<StoreSummary>();
  const [subscriptionStore,setSubscriptionStore]=useState<StoreSummary>();
  const [importStore,setImportStore]=useState<string>();
  const [authenticated, setAuthenticated] = useState(false);
  const [checking, setChecking] = useState(true);
  const [stores, setStores] = useState<StoreSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [paymentStore,setPaymentStore]=useState<StoreSummary>();
  const [drawer, setDrawer] = useState(false);
  const [requestId, setRequestId] = useState('');
  const [invitation, setInvitation] = useState<OwnerInvitation>();
  const [qr, setQr] = useState('');
  const [guide, setGuide] = useState(false);
  const [role, setRole] = useState<'admin' | 'support'>('admin');
  const [exitStore,setExitStore]=useState<StoreSummary>();
  const [pilotStore,setPilotStore]=useState<StoreSummary>();
  const [handoverStore,setHandoverStore]=useState<StoreSummary>();
  const [section, setSection] = useState<'stores' | 'cases' | 'operations'>('stores');
  const [form] = Form.useForm();
  const assigned = stores.filter(s => s.ownerAssigned).length;

  async function refresh() {
    const me = await request<{role:'admin' | 'support'}>('/auth/platform/me');
    const value = me.role === 'admin' ? await request<StoreSummary[]>('/platform/stores') : [];
    setRole(me.role); setStores(value); setAuthenticated(true); setError('');
  }
  useEffect(() => { refresh().catch(err => { if (!(err instanceof RequestError && err.status === 401)) setError(err.message); }).finally(() => setChecking(false)); }, []);
  async function login(values: { email: string; password: string }) {
    setLoading(true); setError('');
    try { await request('/auth/platform/login', values); await refresh(); }
    catch (err) { setError((err as Error).message); }
    finally { setLoading(false); }
  }
  function showError(err: unknown) {
    if (err instanceof RequestError && err.status === 401) { setAuthenticated(false); setInvitation(undefined); }
    void message.error((err as Error).message);
  }
  async function create(values: { name: string; address: string; contactName: string; contactPhone: string }) {
    setLoading(true);
    try { await request('/platform/stores', { ...values, requestId }); setDrawer(false); form.resetFields(); await refresh(); void message.success('门店已创建，下一步为店主授权'); }
    catch (err) { showError(err); }
    finally { setLoading(false); }
  }
  async function invite(store: StoreSummary) {
    setLoading(true);
    try {
      const value = await request<OwnerInvitation>(`/platform/stores/${store.id}/owner-invitation`, {});
      const image = await QRCode.toDataURL('salon-owner:' + value.code, { width: 280, margin: 2, errorCorrectionLevel: 'M', color: { dark: '#153d32', light: '#ffffff' } });
      setInvitation(value); setQr(image);
    } catch (err) { showError(err); }
    finally { setLoading(false); }
  }
  function openCreate() { setRequestId(crypto.randomUUID()); setDrawer(true); }
  async function logout() {
    try { await request('/auth/platform/logout', {}); setAuthenticated(false); setPaymentStore(undefined); setStores([]); setInvitation(undefined); setDrawer(false); setSection('stores'); }
    catch (err) { showError(err); }
  }

  if (checking) return <div className="loading-screen">正在打开工作台…</div>;
  if (!authenticated) return <div className="login-layout">
    <section className="login-story"><div className="brand"><span className="brand-mark">禾</span><span>青禾 <small>平台管理</small></span></div>
      <div className="story-copy"><span className="eyebrow light">为认真经营的小店</span><h1>把日常理顺，<br/>让信任长久。</h1><p>从一家门店开始。<br/>清楚记录每一份授权，踏实做好每一步准备。</p></div>
      <div className="story-foot">门店会员与收款平台 <span>01 / 门店开通</span></div>
    </section>
    <section className="login-panel"><div className="login-card"><span className="eyebrow">平台运营入口</span><h2>欢迎回到工作台</h2><p className="muted">登录后创建门店，为店主开通专属访问权限。</p>
      {error && <Alert type="error" title={error} showIcon className="form-alert"/>}
      <Form layout="vertical" onFinish={login} requiredMark={false}>
        <Form.Item name="email" label="运营邮箱" rules={[{ required: true, type: 'email', message: '请输入运营邮箱' }]}><Input size="large" autoComplete="username" placeholder="请输入邮箱"/></Form.Item>
        <Form.Item name="password" label="登录密码" rules={[{ required: true, message: '请输入密码' }]}><Input.Password size="large" autoComplete="current-password" placeholder="请输入密码"/></Form.Item>
        <Button type="primary" size="large" htmlType="submit" block loading={loading}>登录工作台</Button>
      </Form><p className="login-note">仅向获授权的运营人员开放。</p><Tag variant="filled" color="gold">开发验收环境 · 尚未开放营业</Tag>
    </div></section>
  </div>;

  if(section==='operations')return <div className="content"><OperationCaseWorkbench platform role={role} request={request} onAccessError={showError} onClose={()=>setSection(role==='support'?'cases':'stores')}/></div>;
  if (role === 'support' || section === 'cases') return <SupportWorkbench openOperations={()=>setSection('operations')} role={role} stores={stores} request={request} logout={logout} back={() => setSection('stores')}/>;
  return <div className="workspace">
    <aside className="sidebar"><div className="brand"><span className="brand-mark">禾</span><span>青禾 <small>平台管理</small></span></div>
      <div className="nav-caption">平台运营</div><div className="nav-active"><span>▤</span> 门店管理 <span className="nav-count">{stores.length}</span></div>
      <button className="nav-guide" onClick={() => setGuide(true)}><span>◎</span> 开通指引</button>
      <button className="nav-guide" onClick={()=>setSection('operations')}>案件与超时待办</button>
      <button className="nav-guide" onClick={() => setSection('cases')}>客服案件</button>
      <div className="sidebar-bottom"><span className="status-dot"/> 开发验收环境<p>每一步准备，都有记录。</p><small>青禾 · 门店与会员管理</small></div>
    </aside>
    <div className="main-shell"><header className="topbar"><span><span className="muted">平台</span><span className="breadcrumb-slash">/</span>门店管理</span><div className="account"><span className="avatar">运</span><span>平台运营</span><Button type="text" onClick={logout}>退出登录</Button></div></header>
      <main><section className="page-heading"><div><span className="eyebrow">平台运营</span><h1>门店管理</h1><p className="muted">创建门店、核对资料，为店主开通访问权限。</p></div><div className="subscription-actions"><Button onClick={()=>setSection('operations')}>投诉与退款案件</Button><Button type="primary" size="large" onClick={openCreate}><span className="plus">＋</span>新建门店</Button></div></section>
        <section className="metrics" aria-label="门店概况"><div><span>已建门店</span><strong>{stores.length.toString().padStart(2, '0')}</strong><small>从这里开始筹备</small></div><div><span>待店主领取</span><strong>{(stores.length - assigned).toString().padStart(2, '0')}</strong><small>发送一次性授权码</small></div><div><span>已绑定店主</span><strong>{assigned.toString().padStart(2, '0')}</strong><small>可以进入商家工作台</small></div><div className="metric-note"><span className="leaf">✳</span><b>先准备，再营业。</b><p>创建门店不启动试用期。<br/>配置中的门店暂不开放收款与售卡。</p></div></section>
        <section className="store-section"><div className="section-heading"><div><h2>门店名单 <span>{stores.length}</span></h2><p>每家门店独立授权，店主只看得到自己获授权的门店。</p></div><Button onClick={() => refresh().catch(showError)} disabled={loading}>刷新列表</Button></div>
          <Table<StoreSummary> rowKey="id" dataSource={stores} pagination={{ pageSize: 8, hideOnSinglePage: true }} scroll={{ x: 760 }}
            locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<><b>第一家门店，准备就绪</b><p>填好基本资料，即可向店主发出授权。</p><Button onClick={openCreate}>新建门店</Button></>}/> }}
            columns={[
              { title: '门店', key: 'store', render: (_, store) => <div className="store-cell"><span className="store-monogram">{store.name.slice(0, 1)}</span><div><b>{store.name}</b><small>{store.address}</small></div></div> },
              { title: '营业状态', key: 'status', width: 110, render: () => <Tag color="gold" variant="filled">配置中</Tag> },
              { title: '店主授权', key: 'owner', width: 150, render: (_, store) => store.ownerAssigned ? <span className="assigned"><i/>店主已绑定</span> : <span className="muted">等待领取</span> },
              { title: '创建时间', key: 'created', width: 160, render: (_, store) => <span className="table-time">{date(store.createdAt)}</span> },
              { title: '操作', key: 'action', width: 160, render: (_, store) => <><Button type="link" onClick={()=>setPilotStore(store)}>首店试点</Button><Button type="link" onClick={()=>setExitStore(store)}>退出交接</Button><Button type="link" onClick={()=>setHandoverStore(store)}>主体交接</Button><Button type="link" onClick={()=>setSoftwareRefundStore(store)}>软件年费退款</Button><Button type="link" onClick={()=>setSubscriptionStore(store)}>软件订阅</Button><Button type="link" onClick={()=>setImportStore(store.id)}>老会员导入</Button><Button type="link" onClick={()=>setPaymentStore(store)}>渠道能力</Button>{store.ownerAssigned ? <span className="muted">已完成授权</span> : <Button type="link" onClick={() => invite(store)} disabled={loading}>授权店主</Button>}</> },
            ]}/>
        </section><section className="steps-strip"><span>开通三步</span><div><b>01</b> 创建门店</div><i>→</i><div><b>02</b> 发送授权码</div><i>→</i><div><b>03</b> 店主登录领取</div><button onClick={() => setGuide(true)}>查看指引 ↗</button></section>
        <footer className="page-footer">青禾 · 陪伴每一家认真经营的小店<span>数据按店隔离 · 操作有据可查</span></footer>
      </main>
    </div>
    <Drawer title="创建一家新门店" open={drawer} onClose={() => { if (!loading) setDrawer(false); }} size="default">
      <p className="drawer-intro">先记录真实的门店资料。创建完成后，再为店主生成一次性授权。</p>
      <Form form={form} layout="vertical" onFinish={create} requiredMark={false} onValuesChange={() => setRequestId(crypto.randomUUID())}>
        <Form.Item label="门店名称" name="name" rules={[{ required: true, min: 2, max: 60, whitespace: true, message: '请填写2至60字的门店名称' }]}><Input maxLength={60} placeholder="例如：青禾理发 · 南门店"/></Form.Item>
        <Form.Item label="门店地址" name="address" rules={[{ required: true, min: 4, max: 200, whitespace: true, message: '请填写完整门店地址' }]}><Input.TextArea rows={3} maxLength={200} placeholder="省市区、街道及门牌号"/></Form.Item>
        <Form.Item label="联系人" name="contactName" rules={[{ required: true, max: 40, whitespace: true, message: '请填写联系人' }]}><Input maxLength={40} placeholder="店主或门店负责人"/></Form.Item>
        <Form.Item label="联系电话" name="contactPhone" rules={[{ required: true, pattern: /^1[3-9]\d{9}$/, message: '请填写有效的11位手机号' }]}><Input inputMode="tel" maxLength={11} placeholder="用于门店开通联系"/></Form.Item>
        <Alert type="info" showIcon title="门店创建后处于配置中" description="不会自动开始试用，也不会开放收款、充值或售卡。"/>
        <Button className="drawer-submit" type="primary" htmlType="submit" block size="large" loading={loading}>创建门店</Button>
      </Form>
    </Drawer>
    <Drawer title={pilotStore?.name+' · 首店试点'} open={!!pilotStore} closable={false} maskClosable={false} keyboard={false} width={960} destroyOnHidden>{pilotStore&&<PilotWorkbench key={pilotStore.id} storeId={pilotStore.id} platform request={request} onAccessError={showError} onClose={()=>setPilotStore(undefined)}/>}</Drawer>
    <Drawer title={exitStore?.name+' · 退出交接'} open={!!exitStore} closable={false} maskClosable={false} keyboard={false} width={960} destroyOnHidden>{exitStore&&<ExitWorkbench key={exitStore.id} storeId={exitStore.id} platform request={request} onAccessError={showError} onClose={()=>setExitStore(undefined)}/>}</Drawer>
    <Drawer title={handoverStore?.name+' · 主体交接'} open={!!handoverStore} closable={false} maskClosable={false} keyboard={false} width={960} destroyOnHidden>{handoverStore&&<TransferWorkbench key={handoverStore.id} storeId={handoverStore.id} platform request={request} onAccessError={showError} onClose={()=>setHandoverStore(undefined)}/>}</Drawer>
    <Drawer title={softwareRefundStore?.name+' · 软件年费退款'} open={!!softwareRefundStore} closable={false} maskClosable={false} keyboard={false} width={960} destroyOnHidden>{softwareRefundStore&&<SoftwareRefundWorkbench key={softwareRefundStore.id} storeId={softwareRefundStore.id} request={request} onAccessError={showError} onClose={()=>setSoftwareRefundStore(undefined)}/>}</Drawer>
    <Drawer title={subscriptionStore?.name+' · 软件订阅'} open={!!subscriptionStore} closable={false} maskClosable={false} width={960} destroyOnHidden>{subscriptionStore&&<><OperationWorkbench key={subscriptionStore.id+'-operation'} storeId={subscriptionStore.id} request={request} onAccessError={showError} onProtectionChange={setOperationProtection}/><SubscriptionWorkbench key={subscriptionStore.id} storeId={subscriptionStore.id} request={request} onAccessError={showError} onClose={closeSubscription}/></>}</Drawer>
    <Drawer title="平台协助导入" open={importStore!==undefined} onClose={()=>setImportStore(undefined)} width={760} destroyOnHidden>{importStore!==undefined&&<ImportAssistance key={importStore} request={request} initialStoreId={importStore}/>}</Drawer>
    <Drawer title={paymentStore?.name+' · 渠道能力'} open={!!paymentStore} onClose={()=>setPaymentStore(undefined)} width={900} destroyOnHidden>{paymentStore&&<PaymentWorkbench key={paymentStore.id} storeId={paymentStore.id} platform request={request} onAccessError={showError}/>}</Drawer>
    <Modal title="把门店交给店主" open={!!invitation} onCancel={() => setInvitation(undefined)} footer={<Button type="primary" onClick={() => setInvitation(undefined)}>完成</Button>}>
      {invitation && <div className="invite-panel"><h3>{invitation.storeName}</h3><p>请仅交给已核验的店主。授权码使用一次后即失效。</p><img src={qr} alt="店主授权二维码" width={240} height={240}/><p>打开商家小程序，登录后选择「扫描授权码」。</p>
        <code data-testid="invitation-code">{invitation.code}</code><Button onClick={async () => { try { await navigator.clipboard.writeText(invitation.code); void message.success('授权码已复制'); } catch { void message.info('请手动选中上方授权码复制'); } }}>复制授权码</Button>
        <p className="muted">有效期至 {date(invitation.expiresAt)}（北京时间）</p><Alert type="warning" title="这是店主授权码，不是顾客入口码或支付码。重新生成后，旧码会立即失效。"/></div>}
    </Modal>
    <Modal title="门店开通指引" open={guide} onCancel={() => setGuide(false)} footer={<Button onClick={() => setGuide(false)}>知道了</Button>}><ol className="guide-list"><li><b>核对资料，创建门店。</b><p>填写门店名称、实际地址和有效联系方式。</p></li><li><b>核验店主，发送授权。</b><p>点击「授权店主」，将一次性授权码交给已核验的负责人，有效期24小时。</p></li><li><b>店主登录，确认领取。</b><p>店主使用商家小程序登录，扫描或粘贴授权码，门店随后出现在「我的门店」。</p></li></ol><Alert type="info" title="正式营业仍需完成主体、支付、业务准入和培训。"/></Modal>
  </div>;
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><ConfigProvider locale={zhCN} theme={salonTheme}><App><Workbench/></App></ConfigProvider></React.StrictMode>);
