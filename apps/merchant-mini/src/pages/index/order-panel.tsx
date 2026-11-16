import BenefitIntent from './benefit-intent';
import type {StorePolicy} from '@salon/contracts';
import ChannelRefundPanel from './channel-refunds';
import PaymentResolutionsPanel from './payment-resolutions';
import MixedPanel from './mixed-panel';
import PaymentPanel from './payment-panel';
import { useEffect, useRef, useState } from 'react';
import { Button, Input, Text, View } from '@tarojs/components';
import type { CreateWalkInInput, PublishServiceInput, SaveServiceStaffInput, SelectedStore, ServiceDefinition, ServiceOrder, ServiceStaffDefinition } from '@salon/contracts';
import type { MerchantRequest } from './access-panel';
import { CashPanel, DailySummaryPanel } from './cash-panel';
import ApprovalPanel from './approval-panel';
import StoredValuePanel from './stored-value-panel';

const uuid=()=> 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const n=Math.floor(Math.random()*16);return(c==='x'?n:(n&3)|8).toString(16);});
const money=(fen:string)=>{const value=BigInt(fen);return `${value/100n}.${(value%100n).toString().padStart(2,'0')}`;};
const date=(value:string)=>new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
const toFen=(yuan:string)=>{
  if(!/^(0|[1-9]\d{0,6})(\.\d{1,2})?$/.test(yuan.trim())) throw new Error('售价请填写大于0的金额，最多两位小数');
  const [whole,fraction='']=yuan.trim().split('.');const fen=BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));
  if(fen<1n || fen>999999999n) throw new Error('售价须在0.01至9999999.99元之间');
  return fen.toString();
};
interface CartItem {serviceId:string;serviceVersion:number;name:string;unitPriceFen:string;quantity:number}

export default function OrderPanel({store,request,onDenied}:{store:SelectedStore;request:MerchantRequest;onDenied:()=>void}) {
  const [policy,setPolicy]=useState<StorePolicy>(),[benefitIntent,setBenefitIntent]=useState<CreateWalkInInput['benefitIntent']>();
  const [resolutionPending,setResolutionPending]=useState(false);
  const [mixedPending,setMixedPending]=useState(false);
  const [services,setServices]=useState<ServiceDefinition[]>([]);
  const [people,setPeople]=useState<ServiceStaffDefinition[]>([]);
  const [orders,setOrders]=useState<ServiceOrder[]>([]);
  const [detail,setDetail]=useState<ServiceOrder>();
  const [paymentLocked,setPaymentLocked]=useState(false);
  const [storedPending,setStoredPending]=useState(false),[storedLocked,setStoredLocked]=useState(false);
  const [approvalPending,setApprovalPending]=useState(false);const [cashPending,setCashPending]=useState(false);const [cashRefresh,setCashRefresh]=useState(0);
  const [config,setConfig]=useState(false);
  const [error,setError]=useState('');const [busy,setBusy]=useState(false);
  const [cart,setCart]=useState<Record<string,CartItem>>({});const [staffId,setStaffId]=useState('');
  const [pendingOrder,setPendingOrder]=useState<CreateWalkInInput>();
  const pendingOrderRef=useRef<CreateWalkInInput>();
  const [editing,setEditing]=useState<ServiceDefinition>();const [name,setName]=useState('');const [price,setPrice]=useState('');
  const [editingStaff,setEditingStaff]=useState<ServiceStaffDefinition>();const [staffName,setStaffName]=useState('');
  const serviceCommand=useRef<PublishServiceInput>();const staffCommand=useRef<SaveServiceStaffInput>();
  const live=useRef(true);const base=`/merchant/stores/${store.id}`;
  const items=Object.values(cart);const total=items.reduce((sum,item)=>sum+BigInt(item.unitPriceFen)*BigInt(item.quantity),0n).toString();
  const frozen=busy || !!pendingOrder || cashPending || approvalPending || storedPending || mixedPending || resolutionPending;

  async function refresh() {
    setDetail(undefined);
    const [nextServices,nextPeople,nextOrders,nextPolicy]=await Promise.all([
      request<ServiceDefinition[]>(base+'/services'),request<ServiceStaffDefinition[]>(base+'/service-staff'),request<ServiceOrder[]>(base+'/orders'),request<StorePolicy>(base+'/operation'),
    ]);
    if(!live.current) return;
    setServices(nextServices);setPeople(nextPeople);setOrders(nextOrders);setPolicy(nextPolicy);
    if(!pendingOrderRef.current) {setCart({});setStaffId('');setBenefitIntent(undefined);}
  }
  async function run(work:()=>Promise<void>) {
    setBusy(true);setError('');
    try {await work();}
    catch(e) {
      if(!live.current) return;
      const problem=e as Error & {status?:number;code?:string};
      if(problem.status===401 || problem.status===403) {setServices([]);setPeople([]);setOrders([]);setDetail(undefined);onDenied();return;}
      setError(problem.message || '网络异常，请重试');
      if(problem.status && problem.status>=400 && problem.status<500) {
        pendingOrderRef.current=undefined;setPendingOrder(undefined);
        if(['SERVICE_CHANGED','SERVICE_UNAVAILABLE','SERVICE_STAFF_UNAVAILABLE'].includes(problem.code || '')) {
          await refresh().catch(()=>undefined);
        }
        if(problem.code==='SERVICE_VERSION_CONFLICT' || problem.code==='STAFF_VERSION_CONFLICT') {
          setEditing(undefined);setName('');setPrice('');setEditingStaff(undefined);setStaffName('');
          serviceCommand.current=undefined;staffCommand.current=undefined;
          await refresh().catch(()=>undefined);
        }
      }
    } finally {if(live.current) setBusy(false);}
  }
  useEffect(()=>{live.current=true;void run(refresh);return()=>{live.current=false;};},[store.id]);
  async function publish() {
    const fields={serviceId:editing?.id || '',expectedVersion:editing?.version || 0,name:name.trim(),priceFen:toFen(price),active:editing?.active ?? true};
    if(!fields.name) throw new Error('请填写服务名称');
    const old=serviceCommand.current;
    const same=old && old.name===fields.name && old.priceFen===fields.priceFen && old.expectedVersion===fields.expectedVersion && (!editing || old.serviceId===editing.id);
    const command=same?old:{...fields,serviceId:editing?.id || uuid(),requestId:uuid()};
    serviceCommand.current=command;
    await request(base+'/services','POST',command);
    serviceCommand.current=undefined;setEditing(undefined);setName('');setPrice('');await refresh();
  }
  async function saveStaff() {
    if(!staffName.trim()) throw new Error('请填写服务人员姓名');
    const old=staffCommand.current;
    const same=old && old.name===staffName.trim() && old.expectedVersion===(editingStaff?.version || 0) && (!editingStaff || old.staffId===editingStaff.id);
    const command=same?old:{requestId:uuid(),staffId:editingStaff?.id || uuid(),expectedVersion:editingStaff?.version || 0,name:staffName.trim(),active:editingStaff?.active ?? true};
    staffCommand.current=command;await request(base+'/service-staff','POST',command);
    staffCommand.current=undefined;setEditingStaff(undefined);setStaffName('');await refresh();
  }
  async function saveOrder() {
    if(!pendingOrderRef.current && (!items.length || !staffId)) throw new Error('请选择服务和主要服务人员');
    if(!pendingOrderRef.current&&(!policy||!policy.existingBenefits||policy.mode==='fulfillment'&&!benefitIntent))throw new Error(policy?.reason||'请先刷新门店经营模式');
    const command=pendingOrderRef.current || {...(benefitIntent?{benefitIntent}:{}),requestId:uuid(),serviceStaffId:staffId,items:items.map(item=>({serviceId:item.serviceId,serviceVersion:item.serviceVersion,quantity:item.quantity}))};
    pendingOrderRef.current=command;setPendingOrder(command);
    const result=await request<ServiceOrder>(base+'/orders','POST',command);
    pendingOrderRef.current=undefined;setPendingOrder(undefined);
    await refresh();if(live.current) setDetail(result);
  }
  function edit(service:ServiceDefinition) {serviceCommand.current=undefined;setEditing(service);setName(service.name);setPrice(money(service.priceFen));}
  function choose(service:ServiceDefinition) {setCart(old=>{const next={...old};if(next[service.id]) delete next[service.id];else next[service.id]={serviceId:service.id,serviceVersion:service.version,name:service.name,unitPriceFen:service.priceFen,quantity:1};return next;});}

  return <View className="order-panel">
    <View className="section-title"><Text className="card-title">服务开单</Text>{store.role==='owner' && <Button className="text-button" disabled={frozen} onClick={()=>{setConfig(!config);setError('');}}>服务与人员设置</Button>}</View>
    <Text className="note">{policy?policy.reason:'正在查询门店模式，请先核实状态'}</Text>
    {!!error && <View className="error" role="alert">{error}</View>}
    {config && store.role==='owner' ? <View className="order-config">
      <Text className="card-title section-gap">服务项目与默认售价</Text>
      {services.map(service=><View className="service-config-row" key={service.id}><View><Text>{service.name} · ¥{money(service.priceFen)}</Text><Text className="note">版本 {service.version} · {service.active?'在售':'已下架'}</Text></View><View className="row-actions"><Button className="text-button" disabled={frozen} onClick={()=>edit(service)}>编辑服务</Button><Button className="text-button" disabled={frozen} onClick={()=>run(async()=>{await request(base+'/services','POST',{requestId:uuid(),serviceId:service.id,expectedVersion:service.version,name:service.name,priceFen:service.priceFen,active:!service.active});await refresh();})}>{service.active?'下架服务':'重新上架'}</Button></View></View>)}
      <Input className="invite-input" value={name} onInput={e=>setName(e.detail.value)} maxlength={80} placeholder="服务名称，如洗剪吹" disabled={frozen}/>
      <Input className="invite-input" value={price} onInput={e=>setPrice(e.detail.value)} maxlength={10} placeholder="默认售价（元）" disabled={frozen}/>
      <View className="actions"><Button className="secondary" disabled={frozen || !name.trim() || !price.trim()} onClick={()=>run(publish)}>{editing?'发布新版本':'发布服务'}</Button>{editing && <Button className="text-button" disabled={frozen} onClick={()=>{setEditing(undefined);setName('');setPrice('');serviceCommand.current=undefined;}}>取消编辑服务</Button>}</View>
      <Text className="card-title section-gap">主要服务人员</Text><Text className="note">服务归属人员可以没有登录账号。停用后保留历史订单。</Text>
      {people.map(person=><View className="service-staff-row" key={person.id}><View><Text>{person.name}</Text><Text className="note">{person.active?'在职':'已停用'}</Text></View><View className="row-actions"><Button className="text-button" disabled={frozen} onClick={()=>{staffCommand.current=undefined;setEditingStaff(person);setStaffName(person.name);}}>编辑姓名</Button><Button className="text-button" disabled={frozen} onClick={()=>run(async()=>{await request(base+'/service-staff','POST',{requestId:uuid(),staffId:person.id,expectedVersion:person.version,name:person.name,active:!person.active});await refresh();})}>{person.active?'停用服务人员':'恢复服务人员'}</Button></View></View>)}
      <Input className="invite-input" value={staffName} onInput={e=>setStaffName(e.detail.value)} maxlength={80} placeholder="主要服务人员姓名" disabled={frozen}/>
      <View className="actions"><Button className="secondary" disabled={frozen || !staffName.trim()} onClick={()=>run(saveStaff)}>保存服务人员</Button>{editingStaff && <Button className="text-button" disabled={frozen} onClick={()=>{setEditingStaff(undefined);setStaffName('');staffCommand.current=undefined;}}>取消编辑人员</Button>}</View>
      <Button className="text-button" disabled={frozen} onClick={()=>setConfig(false)}>返回散客开单</Button>
    </View> : <View className="walk-in-form">
      {policy?.mode==='fulfillment'&&<BenefitIntent storeId={store.id} request={request} disabled={frozen} onChange={setBenefitIntent}/>}
      <Text className="card-title section-gap">选择服务</Text>
      {!services.some(s=>s.active) && <Text className="note">暂无在售服务，请店主先配置服务项目。</Text>}
      {services.filter(s=>s.active).map(service=><View key={service.id} className="service-choice"><Button className={cart[service.id]?'choice-button selected':'choice-button'} disabled={frozen} onClick={()=>choose(service)}>选择服务 {service.name}</Button><Text>¥{money(service.priceFen)}</Text></View>)}
      {items.map(item=><View key={item.serviceId} className="quantity-row"><Text>{item.name} × {item.quantity}</Text><Button className="text-button" disabled={frozen || item.quantity<=1} onClick={()=>setCart(old=>({...old,[item.serviceId]:{...item,quantity:item.quantity-1}}))}>减少数量 {item.name}</Button><Button className="text-button" disabled={frozen || item.quantity>=20} onClick={()=>setCart(old=>({...old,[item.serviceId]:{...item,quantity:item.quantity+1}}))}>增加数量 {item.name}</Button></View>)}
      <Text className="card-title section-gap">主要服务人员</Text>
      {!people.some(p=>p.active) && <Text className="note">暂无在职服务人员，请店主先配置。</Text>}
      {people.filter(p=>p.active).map(person=><Button key={person.id} className={staffId===person.id?'choice-button selected':'choice-button'} disabled={frozen} onClick={()=>setStaffId(person.id)}>主要服务人员 {person.name}</Button>)}
      <View className="order-total"><Text>应付 ¥{money(total)}</Text><Text className="note">按默认售价计算</Text></View>
      {pendingOrder && !busy && <Text className="note">保存结果尚未确认，请重试原订单。</Text>}
      <Button className="primary" loading={busy} disabled={busy || cashPending || approvalPending || storedPending || mixedPending || resolutionPending || (!pendingOrder && (!items.length || !staffId||!policy?.existingBenefits||policy.mode==='fulfillment'&&!benefitIntent))} onClick={()=>run(saveOrder)}>{pendingOrder?'重试保存原订单':policy?.mode==='fulfillment'?'保存旧权益履约单':'保存散客单'}</Button>
    </View>}
    <Text className="card-title section-gap">最近散客单</Text><Text className="note">显示最近100单，可查看原始服务、售价及人员记录。</Text>
    {!orders.length && <Text className="note">还没有散客服务单。</Text>}
    {orders.map(order=><View key={order.id} className="order-row"><View><Text>{order.benefitIntent?'旧权益履约':order.customerType==='member'?'会员':'散客'} · ¥{money(order.totalFen)} · {order.paymentReceiptId?(order.paymentMode==='alipay'?'支付宝支付完成':order.paymentMode==='wechat'?'微信支付完成':'模拟支付完成'):order.status==='completed'?'已结算':order.status==='cancelled'?'已放弃':'未结算'}</Text><Text className="note">{order.serviceStaff.name} · {date(order.openedAt)}</Text></View><Button className="text-button" disabled={busy || cashPending || approvalPending || storedPending || mixedPending || resolutionPending} onClick={()=>run(async()=>{setDetail(undefined);const value=await request<ServiceOrder>(base+'/orders/'+order.id);if(live.current) setDetail(value);})}>查看订单 {order.id.slice(0,8)}</Button></View>)}
    {detail && <View className="order-detail"><Text className="card-title">{detail.benefitIntent?'旧权益履约':detail.customerType==='member'?'会员':'散客'}服务单 · {detail.status==='completed'?'已结算':detail.status==='cancelled'?'已放弃':'未结算'}</Text><Text className="note">订单 {detail.id}</Text><Text className="body-text">主要服务人员：{detail.serviceStaff.name}</Text>{detail.items.map((item,index)=><View key={index} className="order-item"><Text>{item.name} · 版本 {item.serviceVersion}</Text><Text>¥{money(item.unitPriceFen)} × {item.quantity} = ¥{money(item.lineTotalFen)}</Text>{item.payableFen!==item.lineTotalFen && <Text>批准后分摊 ¥{money(item.payableFen)}</Text>}</View>)}<Text className="order-total">{detail.benefitKind==='punch_card'?`次卡核销 ${detail.cardUses}次，原实付分摊 ¥${money(detail.settledValueFen||'0')}`:`应付 ¥${money(detail.totalFen)}`}</Text>{detail.mixedPlanId&&detail.mixedPlanState!=='cancelled'&&<Text className="note">本单已有混合结算方案，请核实原冻结和补款结果。</Text>}<MixedPanel allowConsumption={!!policy?.existingBenefits} key={'mixed-'+detail.id} order={detail} request={request} disabled={approvalPending||cashPending||storedPending||paymentLocked||storedLocked} onDenied={onDenied} onPending={setMixedPending} onChanged={next=>{setDetail(next);setOrders(old=>old.map(row=>row.id===next.id?next:row));if(next.mixedReceiptId)setCashRefresh(n=>n+1);}}/><PaymentPanel allowNewPayment={!!policy?.ordinaryService} key={'payment-'+detail.id} order={detail} request={request} disabled={approvalPending||cashPending||storedPending||storedLocked||mixedPending||resolutionPending||!!detail.mixedPlanId&&detail.mixedPlanState!=='cancelled'} onDenied={onDenied} onLocked={setPaymentLocked} onChanged={next=>{setDetail(next);setOrders(old=>old.map(row=>row.id===next.id?next:row));setCashRefresh(n=>n+1);}}/><ApprovalPanel key={"approval-"+detail.id} order={detail} canApprove={store.role==="owner"} disabled={paymentLocked||cashPending||storedPending||storedLocked||mixedPending||resolutionPending||!!detail.mixedPlanId&&detail.mixedPlanState!=='cancelled'} request={request} onPending={setApprovalPending} onDenied={onDenied} onChanged={next=>{setDetail(next);setOrders(old=>old.map(row=>row.id===next.id?next:row));}}/>{!detail.paymentReceiptId&&!detail.storedValueReceiptId&&<CashPanel key={detail.id} disabled={!policy?.ordinaryService||paymentLocked||approvalPending||storedPending||storedLocked||mixedPending||resolutionPending||!!detail.mixedPlanId&&detail.mixedPlanState!=='cancelled'} order={detail} request={request} onPending={setCashPending} onDenied={onDenied} onSettled={completed=>{setDetail(completed);setOrders(old=>old.map(row=>row.id===completed.id?completed:row));setCashRefresh(old=>old+1);}}/>}{(detail.status==='draft'||detail.storedValueReceiptId)&&<StoredValuePanel allowConsumption={!!policy?.existingBenefits} key={"stored-"+detail.id} order={detail} disabled={paymentLocked||approvalPending||cashPending||mixedPending||resolutionPending||!!detail.mixedPlanId&&detail.mixedPlanState!=='cancelled'} request={request} onDenied={onDenied} onPending={setStoredPending} onLocked={setStoredLocked} onChanged={next=>{setDetail(next);setOrders(old=>old.map(row=>row.id===next.id?next:row));if(next.storedValueReceiptId)setCashRefresh(n=>n+1);}}/>}<Button className="text-button" disabled={cashPending || approvalPending || storedPending || mixedPending || resolutionPending} onClick={()=>setDetail(undefined)}>收起订单详情</Button></View>}
    <Button className="text-button" disabled={busy || cashPending || approvalPending || storedPending || mixedPending || resolutionPending} onClick={()=>run(refresh)}>刷新服务与订单</Button>
    {store.role==='owner'&&<ChannelRefundPanel storeId={store.id} request={request} onDenied={onDenied} onPending={setResolutionPending}/>}<PaymentResolutionsPanel storeId={store.id} request={request} owner={store.role==='owner'} onDenied={onDenied} onPending={setResolutionPending} onOrderChanged={next=>{setOrders(old=>old.map(v=>v.id===next.id?next:v));setDetail(old=>old?.id===next.id?next:old);setCashRefresh(n=>n+1);}}/>
    {store.role==='owner' && <DailySummaryPanel storeId={store.id} request={request} refreshKey={cashRefresh} onDenied={onDenied}/>}
  </View>;
}

