import { useRef, useState } from 'react';
import { Button, Canvas, Input, Text, View } from '@tarojs/components';
import Taro, { useLoad, useDidShow } from '@tarojs/taro';
import QRCode from 'qrcode';
import type { SelectedStore, SessionResult, StoreSummary } from '@salon/contracts';
import AccessPanel from './access-panel';

const tokenKey = 'salon.merchant.session';
export default function MerchantHome() {
  const [token, setToken] = useState('');
  const [stores, setStores] = useState<StoreSummary[]>([]);
  const [identity, setIdentity] = useState('owner-a');
  const [invitation, setInvitation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [codeStore, setCodeStore] = useState<StoreSummary>();
  const [current, setCurrent] = useState<SelectedStore>();
  const selectionVersion = useRef(0);

  async function request<T>(path: string, method: 'GET' | 'POST' = 'GET', data?: unknown, session = token): Promise<T> {
    const response = await Taro.request<T & { message?: string; code?: string }>({ url: API_BASE_URL + path, method,
      data, header: { 'Content-Type': 'application/json', ...(session ? { Authorization: `Bearer ${session}` } : {}) }, timeout: 10000 });
    if (response.statusCode === 401) { selectionVersion.current++; Taro.removeStorageSync(tokenKey); setToken(''); setStores([]); setCurrent(undefined); setCodeStore(undefined); }
    if (response.statusCode >= 400) throw Object.assign(new Error(response.data.message || '操作未完成，请重试'), { status: response.statusCode, code: response.data.code });
    return response.data;
  }
  async function loadStores(session = token) {
    const value = await request<StoreSummary[]>('/merchant/stores', 'GET', undefined, session);
    setStores(value);
    setCurrent(old => old && value.some(s => s.id === old.id) ? old : undefined);
    setCodeStore(old => old && value.some(s => s.id === old.id) ? old : undefined);
  }
  useDidShow(() => { if (token) { setCurrent(undefined); setCodeStore(undefined); loadStores().catch(e => setError(e.message)); } });
  async function selectStore(storeId: string) {
    const version = ++selectionVersion.current;
    setCurrent(undefined); setCodeStore(undefined); setBusy(true); setError('');
    try { const value = await request<SelectedStore>(`/merchant/stores/${storeId}/select`, 'POST', {}); if (version === selectionVersion.current) setCurrent(value); }
    catch (e) { setError((e as Error).message); await loadStores().catch(() => undefined); }
    finally { setBusy(false); }
  }
  useLoad(() => {
    const saved: SessionResult | undefined = Taro.getStorageSync(tokenKey);
    if (saved?.token && new Date(saved.expiresAt).getTime() > Date.now()) {
      setToken(saved.token); loadStores(saved.token).catch(e => setError(e.message));
    } else { Taro.removeStorageSync(tokenKey); }
  });
  async function login() {
    setBusy(true); setError('');
    try {
      const session = DEV_LOGIN
        ? await request<SessionResult>('/auth/merchant/development', 'POST', { identity })
        : await request<SessionResult>('/auth/merchant/wechat', 'POST', { code: (await Taro.login()).code });
      Taro.setStorageSync(tokenKey, session); setToken(session.token); await loadStores(session.token);
    } catch (e) { setError((e as Error).message || '网络连接失败，请检查后重试'); }
    finally { setBusy(false); }
  }
  async function accept() {
    setBusy(true); setError('');
    try {
      const isCashier = invitation.trim().startsWith('salon-cashier:');
      const normalized = invitation.trim().replace(/^salon-(owner|cashier):/, '');
      await request(isCashier ? '/merchant/cashier-invitation' : '/merchant/owner-invitation', 'POST', { code: normalized });
      setInvitation(''); await loadStores(); await Taro.showToast({ title: '已获得门店授权', icon: 'success' });
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  async function scan() {
    try {
      const scanResult = await Taro.scanCode({ scanType: ['qrCode'], onlyFromCamera: false });
      if (!/^salon-(owner|cashier):[A-Za-z0-9_-]{43}$/.test(scanResult.result)) { setError('请扫描店主或收银授权码'); return; }
      setInvitation(scanResult.result); setError('');
    } catch { /* User cancellation does not change authorization. */ }
  }
  async function logout() {
    setBusy(true);
    try {
      await request('/auth/merchant/logout', 'POST', {});
      selectionVersion.current++; setCurrent(undefined); Taro.removeStorageSync(tokenKey); setToken(''); setStores([]); setCodeStore(undefined); setInvitation(''); setError('');
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  async function showStoreCode(store: StoreSummary) {
    setCodeStore(store);
    await new Promise<void>(done => Taro.nextTick(done));
    // The QR payload is ASCII. Explicit bytes avoid relying on TextEncoder,
    // which is not present in every WeChat JavaScript runtime.
    const payload = Uint8Array.from([...('salon-store:' + store.id)].map(character => character.charCodeAt(0)));
    const matrix = QRCode.create([{ data: payload, mode: 'byte' }], { errorCorrectionLevel: 'M' }).modules;
    const ctx = Taro.createCanvasContext('store-code');
    const size = 240; const margin = 4; const scale = size / (matrix.size + margin * 2);
    ctx.setFillStyle('#ffffff'); ctx.fillRect(0, 0, size, size); ctx.setFillStyle('#173f30');
    for (let row = 0; row < matrix.size; row++) for (let col = 0; col < matrix.size; col++) {
      if (matrix.get(row, col)) ctx.fillRect((col + margin) * scale, (row + margin) * scale, scale + 0.3, scale + 0.3);
    }
    ctx.draw();
  }

  return <View className="page">
    <View className="brand"><Text className="brand-mark">禾</Text><View><Text className="brand-name">青禾</Text><Text className="brand-caption">商家工作台</Text></View></View>
    <View className="intro"><Text className="eyebrow">把日常理顺，让信任长久</Text><Text className="title">{token ? '我的门店' : '欢迎，门店伙伴。'}</Text><Text className="subtitle">{token ? '这里仅展示您已获得授权的门店。' : '登录后，领取属于您的门店工作台。'}</Text></View>
    {DEV_LOGIN && <View className="dev-notice">开发验收模式 · 模拟身份，不代表正式微信登录</View>}
    {!!error && <View className="error" role="alert">{error}</View>}
    {!token ? <View className="card login-card">
      <Text className="card-title">商家登录</Text><Text className="body-text">每家门店独立授权，登录不会自动获得任何门店权限。</Text>
      {DEV_LOGIN && <View className="identity-row"><Button className={identity === 'owner-a' ? 'chip selected' : 'chip'} onClick={() => setIdentity('owner-a')}>开发店主 A</Button><Button className={identity === 'owner-b' ? 'chip selected' : 'chip'} onClick={() => setIdentity('owner-b')}>开发店主 B</Button></View>}
      {DEV_LOGIN && <Input className="invite-input" value={identity} onInput={e => setIdentity(e.detail.value)} placeholder="开发身份标识" maxlength={40}/>}
      <Button className="primary" loading={busy} disabled={busy} onClick={login}>{DEV_LOGIN ? '使用开发身份登录' : '微信登录'}</Button>
      <Text className="note">仅用于门店身份验证，不自动开通会员或收款。</Text>
    </View> : <>
      {stores.length === 0 && <View className="card empty"><Text className="empty-icon">禾</Text><Text className="card-title">等待第一份门店授权</Text><Text className="body-text">请向平台负责人获取一次性授权码，{'\n'}在下方扫描或粘贴领取。</Text></View>}
      {stores.map(store => <View className="card store-card" key={store.id}><View className="store-heading"><Text className="card-title">{store.name}</Text><Text className="tag">配置中</Text></View><Text className="body-text">{store.address}</Text><View className="store-bottom"><Text className="owner-label">● 已获门店授权</Text><Button className="text-button" disabled={busy} onClick={() => selectStore(store.id)}>进入门店</Button><Button className="text-button" onClick={() => showStoreCode(store)}>查看门店信息码</Button></View><Text className="note">尚未正式营业，不开放收款、充值或售卡。</Text></View>)}
      <View className="card"><Text className="card-title">领取门店授权</Text><Text className="body-text">店主领取平台授权，收银领取店主发出的完整授权码。</Text><Input className="invite-input" value={invitation} onInput={event => setInvitation(event.detail.value)} placeholder="粘贴完整的店主或收银授权码" maxlength={100}/><View className="actions"><Button className="secondary" onClick={scan} disabled={busy}>扫描授权码</Button><Button className="primary" loading={busy} disabled={busy || !invitation.trim()} onClick={accept}>确认领取</Button></View></View>
      {current && <AccessPanel key={current.id} store={current} request={request} onDenied={() => { setCurrent(undefined); setError("当前门店权限已失效，请刷新门店列表"); void loadStores(); }}/>}
      {codeStore && <View className="card code-card"><Text className="card-title">{codeStore.name}</Text><Canvas canvasId="store-code" id="store-code" style={{ width: '240px', height: '240px', margin: '16px auto' }}/><Text className="body-text">门店信息码 · 开发验收用</Text><Text className="note">此码仅包含门店编号，不是支付码或顾客小程序入口。</Text><Button className="text-button" onClick={() => setCodeStore(undefined)}>收起</Button></View>}
      <View className="bottom-actions"><Button className="text-button" onClick={() => loadStores().catch(e => setError(e.message))}>刷新门店</Button><Button className="text-button" disabled={busy} onClick={logout}>退出登录</Button></View>
    </>}
    <Text className="footer">青禾 · 陪伴每一家认真经营的小店</Text>
  </View>;
}



