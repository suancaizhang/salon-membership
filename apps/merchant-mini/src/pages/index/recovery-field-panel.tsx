import { useRef,useState,useEffect } from 'react';
import { Button,Input,Text,Textarea,View } from '@tarojs/components';
import type { AddRecoveryFieldNoteInput,RecoveryFieldNote } from '@salon/contracts';
import type { MerchantRequest } from './access-panel';
const uuid=()=> 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const n=Math.floor(Math.random()*16);return(c==='x'?n:(n&3)|8).toString(16);});
export default function RecoveryFieldPanel({storeId,request,onDenied}:{storeId:string;request:MerchantRequest;onDenied:()=>void}){
  const [id,setId]=useState('');const [code,setCode]=useState('');const [note,setNote]=useState('');const [error,setError]=useState('');const [busy,setBusy]=useState(false);const [saved,setSaved]=useState<RecoveryFieldNote>();
  const command=useRef<{id:string;input:AddRecoveryFieldNoteInput}>();const live=useRef(true);const flight=useRef(false);
  useEffect(()=>{live.current=true;return()=>{live.current=false;};},[storeId]);
  async function save(){if(flight.current)return;flight.current=true;setBusy(true);setError('');try{
    if(!command.current){if(!/^[0-9a-f-]{36}$/i.test(id.trim())||!/^[A-F0-9]{8}$/.test(code.trim().toUpperCase())||note.trim().length<4)throw new Error('请核对顾客出示的完整恢复编号、8位核验码与至少4字的现场说明');command.current={id:id.trim(),input:{requestId:uuid(),verificationCode:code.trim().toUpperCase(),note:note.trim()}};}
    const value=await request<RecoveryFieldNote>(`/merchant/stores/${storeId}/member-recoveries/${command.current.id}/field-notes`,'POST',command.current.input);if(live.current){command.current=undefined;setSaved(value);setNote('');}
  }catch(err){if(live.current){const e=err as Error & {status?:number};if(e.status&&e.status<500)command.current=undefined;if(e.status===401||e.status===403){setSaved(undefined);onDenied();}else setError(e.message);}}finally{flight.current=false;if(live.current)setBusy(false);}}
  const locked=busy||!!command.current;
  return <View className="member-panel"><Text className="card-title">账户恢复 · 现场线索</Text><Text className="note">请顾客在目标账号提交恢复申请并当面出示编号与核验码。这里只追加线索，店主在 Web 独立核验；不更换账号或手机号。</Text>{!!error&&<View className="error" role="alert">{error}</View>}
    <Text className="field-label">恢复申请编号（顾客出示）</Text><Input className="invite-input" value={id} onInput={e=>setId(e.detail.value)} maxlength={36} disabled={locked} placeholder="恢复申请编号（顾客出示）"/><Text className="field-label">顾客恢复核验码</Text><Input className="invite-input" value={code} onInput={e=>setCode(e.detail.value.toUpperCase())} maxlength={8} disabled={locked} placeholder="顾客恢复核验码"/><Text className="field-label">现场恢复线索</Text><Textarea className="invite-input field-textarea" value={note} onInput={e=>setNote(e.detail.value)} maxlength={500} disabled={locked} placeholder="现场恢复线索"/><Button className="primary" disabled={busy} onClick={save}>{command.current?'核实原现场线索':'保存现场恢复线索'}</Button>{command.current&&<Text className="note">保存结果未确认，请核实原命令。</Text>}{saved&&<Text>现场线索已保存，不改变会员归属</Text>}
  </View>;
}
