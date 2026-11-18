import {useEffect,useRef,useState} from 'react';
import {View,Text,Button} from '@tarojs/components';
import type {CustomerExitNotice} from '@salon/contracts';
import type {CustomerRequest} from './membership';
export default function ExitNotice({storeId,request}:{storeId:string;request:CustomerRequest}){
 const [data,setData]=useState<CustomerExitNotice>(),[error,setError]=useState(''),[retry,setRetry]=useState(0);const requester=useRef(request);requester.current=request;
 useEffect(()=>{let live=true;setData(undefined);setError('');requester.current<CustomerExitNotice>('/customer/stores/'+storeId+'/exits').then(r=>{if(live)setData(r);}).catch(()=>{if(live)setError('交接公告暂时无法核实，请刷新查看有效联系方式');});return()=>{live=false;};},[storeId,retry]);
 return error?<View className="card"><Text>{error}</Text><Button onClick={()=>setRetry(n=>n+1)}>刷新交接公告</Button></View>:data?.items.map(c=><View className="card customer-exit-notice" key={c.id}><Text className="card-title">本店正在办理{c.kind==='exit'?'软件退出':'停业'}交接</Text><Text className="body-text">{c.notice}</Text><Text className="body-text">交接有效联系电话：{c.contact}</Text><Text className="note">{c.startDay} 起，第91天 {c.deadlineDay}；未完成权益与退款继续处理，不自动清零。</Text>{(c.escalated||c.status==='escalated')&&<Text className="note">未完事项已升级跟进，请保留原凭据联系门店或平台。</Text>}{c.ownNoticeResult&&<Text className="note">本人联系记录：{c.ownNoticeResult==='reached'?'门店登记已实际通知':'仍待完成联系'}</Text>}<Button onClick={()=>setRetry(n=>n+1)}>刷新交接公告</Button></View>)||null;
}
