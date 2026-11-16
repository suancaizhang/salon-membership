import {useEffect,useRef,useState} from 'react';
import {View,Text,Button} from '@tarojs/components';
import type {OperationNotice} from '@salon/contracts';
export default function OperationNoticePanel({storeId,request}:{storeId:string;request:<T>(path:string,method?:'GET'|'POST',body?:unknown)=>Promise<T>}){
 const requester=useRef(request);requester.current=request;
 const [data,setData]=useState<OperationNotice>(),[error,setError]=useState(''),[retry,setRetry]=useState(0);
 useEffect(()=>{let live=true;setData(undefined);requester.current<OperationNotice>('/customer/stores/'+storeId+'/operation-notice').then(r=>{if(live){setData(r);setError('');}}).catch(()=>{if(live)setError('门店经营提示暂时无法查询，请刷新核实');});return()=>{live=false;};},[storeId,retry]);
 if(error)return <View className="card"><Text>{error}</Text><Button onClick={()=>setRetry(n=>n+1)}>刷新门店经营提示</Button></View>;
 return data&&data.status!=='open'?<View className="card customer-operation-notice" role="alert"><Text className="card-title">{data.status==='closed'?'门店已报告停业':'门店经营受限'}</Text><Text className="body-text">{data.notice}</Text><Text className="body-text">门店有效联系电话：{data.contact}</Text><Text className="body-text">原权益与记录继续保留。请在下方原消费退款记录、权益恢复与退卡入口申请或查询；如无法联系门店，请保留原凭证向平台反映。</Text></View>:null;
}
