import React, { useCallback, useEffect, useRef, useState } from 'react';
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
import { shanghaiDay } from './format';
import './styles.css';

function Workbench() {
  const [meta, setMeta] = useState<ApiMeta>();
  const [stores, setStores] = useState<StoreSummary[] | null>(null);
  const [selected, setSelected] = useState<StoreSummary>();
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [day, setDay] = useState(shanghaiDay);
  const [section, setSection] = useState('daily');
  const [refundDay, setRefundDay] = useState<string>();
  const sessionVersion = useRef(0);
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
        setStores(await request<StoreSummary[]>('/merchant/owner/stores', undefined, controller.signal));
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
      setStores(null); setSelected(undefined);
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }

  if (checking) return <div className="loading-screen"><Spin tip="正在打开工作台" fullscreen/></div>;
  if (stores === null) return <main className="login-layout">
    <section className="login-story"><div className="brand"><span className="brand-mark">禾</span>青禾 <small>商家管理</small></div>
      <div><p className="eyebrow">把日常经营，理得清楚。</p><h1>一店一账，<br/>心中有数。</h1><p>在这里查看门店日结，追溯每一次批准。</p></div><p>店主管理工作台</p></section>
    <section className="login-panel"><div className="login-card"><Tag color="gold">开发验收环境</Tag><h2>登录管理工作台</h2><p className="muted">使用已获门店授权的商家身份。</p>
      {error && <Alert type="error" showIcon title={error}/>}
      {meta?.loginMode === 'development' ? <><Form<MerchantDevelopmentInput> layout="vertical" onFinish={login} requiredMark={false}>
        <Form.Item name="identity" label="开发身份" rules={[{ required: true, message: '请输入开发身份' }]}><Input size="large" autoComplete="username" placeholder="与商家小程序使用相同开发身份"/></Form.Item>
        <Button type="primary" size="large" htmlType="submit" loading={busy} block>登录管理工作台</Button>
      </Form><p className="muted">当前为模拟登录，仅供本地验收；正式微信网站扫码登录尚未开放。</p></> : <Alert type="info" title="网站微信登录尚未配置" description="请等待网站应用登录接入完成。"/>}
    </div></section>
  </main>;
  return <div className="workspace"><aside className="sidebar"><div className="brand"><span className="brand-mark">禾</span>青禾 <small>商家管理</small></div>
    <p className="nav-caption">我的门店 · {stores.length}</p>
    {stores.map(store => <Button key={store.id} type={selected?.id === store.id ? 'primary' : 'text'} block onClick={() => { setSelected(store); setError(''); }}>{store.name}</Button>)}
    <div className="sidebar-bottom"><Tag>店主管理</Tag><Button onClick={logout} loading={busy}>退出登录</Button></div></aside>
    <main className="content"><header><p className="eyebrow">青禾 · 店主工作台</p><h1>{selected?.name || '门店管理'}</h1><p className="muted">{selected?.address || '选择门店，查看日结和批准记录。'}</p></header>
      {error && <Alert type="error" showIcon title={error}/>}
      {!selected && <section className="panel"><Empty description={stores.length ? '从左侧选择需要查看的门店' : '暂无有效店主授权，请先通过商家小程序领取授权'} /></section>}
      {selected && <><Tabs activeKey={section} onChange={value => { setSection(value); setRefundDay(undefined); }} items={[{ key: 'daily', label: '基础日结' }, { key: 'approvals', label: '批准记录' }, { key: 'refunds', label: '现金退款' }, { key: 'members', label: '会员管理' }, { key: 'recoveries', label: '账户恢复' }]}/>
        {section === 'daily' ? <><div className="report-toolbar"><h2>基础日结</h2><label htmlFor="business-day">营业日</label><Input id="business-day" type="date" value={day} onChange={event => setDay(event.target.value)} style={{ width: 170 }}/></div>
          {day ? <DailyView key={selected.id + day} storeId={selected.id} day={day} onAccessError={accessError} onRefunds={() => { setRefundDay(day); setSection('refunds'); }}/> : <Alert type="info" title="请选择营业日"/>}</>
          : section === 'approvals' ? <Approvals key={selected.id} storeId={selected.id} onAccessError={accessError}/>
          : section === 'refunds' ? <CashRefundsView key={selected.id + (refundDay || '')} storeId={selected.id} initialDay={refundDay} onAccessError={accessError}/>
          : section === 'members' ? <MembersView key={selected.id} storeId={selected.id} onAccessError={accessError}/>
          : <MemberRecoveriesView key={selected.id} storeId={selected.id} onAccessError={accessError}/>}</>}
    </main></div>;
}
createRoot(document.getElementById('root')!).render(<ConfigProvider locale={zhCN} theme={{ token: { colorPrimary: '#28634e', borderRadius: 10, fontFamily: '"Microsoft YaHei", sans-serif' } }}><App><Workbench/></App></ConfigProvider>);
