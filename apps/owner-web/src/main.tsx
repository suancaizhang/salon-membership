import ExitWorkbench from '../../shared-web/exit-workbench';
import PilotWorkbench from '../../shared-web/pilot-workbench';
import TransferWorkbench from '../../shared-web/transfer-workbench';
import OperationCaseWorkbench from '../../shared-web/operation-case-workbench';
import SoftwareRefundWorkbench from '../../shared-web/software-refund-workbench';
import OperationWorkbench from '../../shared-web/operation-workbench';
import SubscriptionWorkbench from '../../shared-web/subscription-workbench';
import ReconciliationView from './reconciliation';
import MemberImportsView from './member-imports';
import MixedView from './mixed';
import PaymentWorkbench from '../../shared-web/payment-workbench';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Alert, App, Button, ConfigProvider, Empty, Form, Input, Spin, Tag, Tabs } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import type { ApiMeta, BrowserSessionResult, MerchantDevelopmentInput, OkResult, StoreSummary } from '@salon/contracts';
import { request, RequestError } from './request';
import DailyView from './daily-summary';
import Approvals from './approvals';
import CashRefundsView from './cash-refunds';
import MembersView from './members';
import MemberRecoveriesView from './member-recoveries';
import PurchasesView from './purchases';
import TopupsView from './topups';
import StoredValueView from './stored-value';
import PunchCardsView from './punch-cards';
import CardReturnsView from './card-returns';
import { shanghaiDay } from './format';
import { NavigationContext, type FormProtection } from './ui';
import { salonTheme } from '../../shared-web/theme';
import '../../shared-web/tokens.css';
import './styles.css';

function Workbench() {
  const { modal } = App.useApp();
  const [initialNavigation] = useState(() => new URLSearchParams(location.search));
  const [meta, setMeta] = useState<ApiMeta>();
  const [stores, setStores] = useState<StoreSummary[] | null>(null);
  const [selected, setSelected] = useState<StoreSummary>();
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [day, setDay] = useState(() => /^\d{4}-\d{2}-\d{2}$/.test(initialNavigation.get('day') || '') ? initialNavigation.get('day')! : shanghaiDay());
  const [section, setSection] = useState(() => ['daily', 'approvals', 'refunds', 'members', 'recoveries','purchases','topups','stored-value','mixed','punch-cards','card-returns','payments','member-imports','reconciliation','subscription','software-refunds','operation','operation-cases','transfers','exits','pilot'].includes(initialNavigation.get('view') || '') ? initialNavigation.get('view')! : 'daily');
  const [refundDay, setRefundDay] = useState<string>();
  const sessionVersion = useRef(0);
  const forms = useRef(new Map<symbol, FormProtection>());
  const register = useCallback((key: symbol, state: FormProtection | null) => {
    if (state) forms.current.set(key, state); else forms.current.delete(key);
  }, []);
  const run = useCallback((action: () => void) => {
    const values = [...forms.current.values()];
    if (values.some(value => value.pending)) {
      modal.info({ title: '请先核实原操作结果', content: '当前有结果尚未确认的操作，请使用页面中的核实入口查询原请求后再离开。' });
    } else if (values.some(value => value.dirty)) {
      modal.confirm({ title: '离开并放弃未保存内容？', content: '当前录入尚未提交。留在此页可继续填写；放弃后不会生成业务记录。', okText: '放弃并离开', cancelText: '继续填写', onOk: action });
    } else action();
  }, [modal]);
  const navigation = useMemo(() => ({ register, run }), [register, run]);
  useEffect(() => {
    const preventLoss = (event: BeforeUnloadEvent) => {
      if ([...forms.current.values()].some(value => value.dirty || value.pending)) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', preventLoss);
    return () => window.removeEventListener('beforeunload', preventLoss);
  }, []);
  useEffect(() => {
    if (!stores) return;
    const params = new URLSearchParams();
    if (selected) { params.set('store', selected.id); params.set('view', section); params.set('day', day); }
    history.replaceState(null, '', location.pathname + (params.size ? '?' + params.toString() : ''));
  }, [stores, selected, section, day]);
  const accessError = useCallback((err: unknown) => {
    if (!(err instanceof RequestError)) return;
    if (err.status === 401) { sessionVersion.current++; setStores(null); setSelected(undefined); setError('登录已失效，请重新登录'); }
    if (err.code === 'STORE_NOT_FOUND') {
      setSelected(undefined); setError(err.message);
      const version = sessionVersion.current;
      request<StoreSummary[]>('/merchant/owner/stores')
        .then(value => { if (version === sessionVersion.current) setStores(value); })
        .catch(() => { if (version === sessionVersion.current) setStores(null); });
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    async function restore() {
      try {
        setMeta(await request<ApiMeta>('/meta', undefined, controller.signal));
        const value = await request<StoreSummary[]>('/merchant/owner/stores', undefined, controller.signal);
        if (!controller.signal.aborted) {
          setStores(value);
          setSelected(value.find(store => store.id === initialNavigation.get('store')));
        }
      } catch (err) {
        if (!controller.signal.aborted && !(err instanceof RequestError && err.status === 401)) setError((err as Error).message);
      } finally { if (!controller.signal.aborted) setChecking(false); }
    }
    void restore();
    return () => controller.abort();
  }, []);

  async function login(values: MerchantDevelopmentInput) {
    const version = ++sessionVersion.current;
    setBusy(true); setError('');
    try {
      await request<BrowserSessionResult>('/auth/merchant/development', values);
      const value = await request<StoreSummary[]>('/merchant/owner/stores');
      if (version === sessionVersion.current) setStores(value);
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  async function logout() {
    sessionVersion.current++;
    setBusy(true); setError('');
    try {
      await request<OkResult>('/auth/merchant/logout', {});
      forms.current.clear();
      for (const key of Object.keys(sessionStorage)) if (key.startsWith('cash-refund:')) sessionStorage.removeItem(key);
      history.replaceState(null, '', location.pathname);
      setStores(null); setSelected(undefined); setSection('daily');
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }

  if (checking) return <div className="loading-screen"><Spin tip="正在打开工作台" fullscreen/></div>;
  if (stores === null) return <main className="login-layout">
    <section className="login-story"><div className="brand"><span className="brand-mark">禾</span>青禾 <small>商家管理</small></div>
      <div><p className="eyebrow">把日常经营，理得清楚。</p><h1>一店一账，<br/>心中有数。</h1><p>查看日结、管理会员，核验退款与账户恢复。</p></div><p>店主管理工作台</p></section>
    <section className="login-panel"><div className="login-card"><Tag color="gold">开发验收环境</Tag><h2>登录管理工作台</h2><p className="muted">使用已获门店授权的商家身份。</p>
      {error && <Alert type="error" showIcon title={error}/>}
      {meta?.loginMode === 'development' ? <><Form<MerchantDevelopmentInput> layout="vertical" onFinish={login} requiredMark={false}>
        <Form.Item name="identity" label="开发身份" rules={[{ required: true, message: '请输入开发身份' }]}><Input size="large" autoComplete="username" placeholder="与商家小程序使用相同开发身份"/></Form.Item>
        <Button type="primary" size="large" htmlType="submit" loading={busy} block>登录管理工作台</Button>
      </Form><p className="muted">当前为模拟登录，仅供本地验收；正式微信网站扫码登录尚未开放。</p></> : <Alert type="info" title="网站微信登录尚未配置" description="请等待网站应用登录接入完成。"/>}
    </div></section>
  </main>;
  return <NavigationContext.Provider value={navigation}><div className="workspace"><aside className="sidebar"><div className="brand"><span className="brand-mark">禾</span>青禾 <small>商家管理</small></div>
    <p className="nav-caption">我的门店 · {stores.length}</p>
    <nav className="store-navigation" aria-label="选择门店">{stores.map(store => <Button key={store.id} type={selected?.id === store.id ? 'primary' : 'text'} aria-pressed={selected?.id === store.id} block onClick={() => { if (selected?.id !== store.id) run(() => { setSelected(store); setRefundDay(undefined); setError(''); }); }}>{store.name}</Button>)}</nav>
    <div className="sidebar-bottom"><Tag>店主管理</Tag><Button onClick={() => run(() => void logout())} loading={busy}>退出登录</Button></div></aside>
    <main className="content"><header><p className="eyebrow">青禾 · 店主工作台</p><h1>{selected?.name || '门店管理'}</h1><p className="muted">{selected?.address || '选择门店，查看日结和批准记录。'}</p></header>
      {error && <Alert type="error" showIcon title={error}/>}
      {!selected && <section className="panel"><Empty description={stores.length ? '从左侧选择需要查看的门店' : '暂无有效店主授权，请先通过商家小程序领取授权'} /></section>}
      {selected && <><OperationWorkbench key={selected.id+'-banner'} storeId={selected.id} owner compact request={request} onAccessError={accessError}/><Tabs className="business-tabs" activeKey={section} onChange={value => run(() => { setSection(value); setRefundDay(undefined); })} items={[{key:'pilot',label:'首店试点'},{key:'exits',label:'停业与退出交接'},{key:'transfers',label:'权益转让与主体交接'},{key:'operation-cases',label:'投诉与退款案件'},{key:'software-refunds',label:'软件年费退款'},{key:'operation',label:'经营与履约'},{key:'subscription',label:'软件订阅与发票'},{key:'reconciliation',label:'日结核对'}, { key: 'daily', label: '基础日结' }, { key: 'approvals', label: '批准记录' }, { key: 'refunds', label: '现金退款' }, { key: 'members', label: '会员管理' }, { key: 'recoveries', label: '账户恢复' },{key:'purchases',label:'套餐与约定'},{key:'topups',label:'充值与购卡'},{key:'stored-value',label:'储值消费'},{key:'mixed',label:'储值不足补款'},{key:'punch-cards',label:'次卡管理'},{key:'card-returns',label:'现金退卡'},{key:'payments',label:'渠道支付'},{key:'member-imports',label:'老会员导入与期初账'}]}/>
        {section === 'daily' ? <><div className="report-toolbar"><h2>基础日结</h2><label htmlFor="business-day">营业日</label><Input id="business-day" type="date" value={day} onChange={event => setDay(event.target.value)} style={{ width: 170 }}/></div>
          {day ? <DailyView key={selected.id + day} storeId={selected.id} day={day} onAccessError={accessError} onRefunds={() => { setRefundDay(day); setSection('refunds'); }}/> : <Alert type="info" title="请选择营业日"/>}</>
          : section === 'approvals' ? <Approvals key={selected.id} storeId={selected.id} onAccessError={accessError}/>
          : section === 'refunds' ? <CashRefundsView key={selected.id + (refundDay || '')} storeId={selected.id} initialDay={refundDay} onAccessError={accessError}/>
          : section === 'reconciliation' ? <><div className="report-toolbar"><label htmlFor="reconciliation-day">营业日</label><Input id="reconciliation-day" type="date" value={day} onChange={e=>{const value=e.target.value;run(()=>setDay(value));}} style={{width:170}}/></div>{day?<ReconciliationView key={selected.id+day} storeId={selected.id} day={day} onAccessError={accessError}/>:<Alert type="info" title="请选择营业日"/>}</>
          : section === 'operation' ? <OperationWorkbench key={selected.id} storeId={selected.id} owner request={request} onAccessError={accessError}/>
          : section === 'pilot' ? <PilotWorkbench key={selected.id} storeId={selected.id} request={request} onAccessError={accessError}/>
          : section === 'exits' ? <ExitWorkbench key={selected.id} storeId={selected.id} request={request} onAccessError={accessError}/>
          : section === 'transfers' ? <TransferWorkbench key={selected.id} storeId={selected.id} request={request} onAccessError={accessError}/>
          : section === 'operation-cases' ? <OperationCaseWorkbench key={selected.id} storeId={selected.id} request={request} onAccessError={accessError}/>
          : section === 'software-refunds' ? <SoftwareRefundWorkbench key={selected.id} storeId={selected.id} owner request={request} onAccessError={accessError}/>
          : section === 'subscription' ? <SubscriptionWorkbench key={selected.id} storeId={selected.id} owner request={request} onAccessError={accessError}/>
          : section === 'member-imports' ? <MemberImportsView key={selected.id} storeId={selected.id} onAccessError={accessError}/>
          : section === 'members' ? <MembersView key={selected.id} storeId={selected.id} storeName={selected.name} onAccessError={accessError}/>
          : section==='recoveries'?<MemberRecoveriesView key={selected.id} storeId={selected.id} storeName={selected.name} onAccessError={accessError}/>
          : section==='payments'?<PaymentWorkbench key={selected.id} storeId={selected.id} request={request} onAccessError={accessError}/>
          : section==='card-returns'?<CardReturnsView key={selected.id} storeId={selected.id} onAccessError={accessError}/>
          : section==='punch-cards'?<PunchCardsView key={selected.id} storeId={selected.id} onAccessError={accessError}/>
          : section==='mixed'?<MixedView key={selected.id} storeId={selected.id} onAccessError={accessError}/>
          : section==='stored-value'?<StoredValueView key={selected.id} storeId={selected.id} onAccessError={accessError}/>
          : section==='topups'?<TopupsView key={selected.id} storeId={selected.id} onAccessError={accessError}/>
          : <PurchasesView key={selected.id} storeId={selected.id} onAccessError={accessError}/>}</>}
    </main></div></NavigationContext.Provider>;
}
createRoot(document.getElementById('root')!).render(<ConfigProvider locale={zhCN} theme={salonTheme}><App><Workbench/></App></ConfigProvider>);
