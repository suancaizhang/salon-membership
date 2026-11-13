import {useEffect,useRef,useState} from 'react';
import {request,RequestError} from './request';
import {useFormProtection} from './ui';

export function usePurchaseMutation<T>(onSaved:(value:T)=>void,onAccessError:(err:unknown)=>void){
 const [busy,setBusy]=useState(false),[pending,setPending]=useState(false),[error,setError]=useState('');const command=useRef<{path:string;input:unknown}>();const live=useRef(true),flight=useRef(false);
 useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);useFormProtection(false,pending);
 async function submit(path:string,input:unknown){if(flight.current)return;flight.current=true;command.current={path,input};setBusy(true);setPending(true);setError('');
  try{const value=await request<T>(path,input);if(live.current){command.current=undefined;setPending(false);onSaved(value);}}
  catch(err){if(live.current){onAccessError(err);if(err instanceof RequestError&&err.status<500){command.current=undefined;setPending(false);}setError((err as Error).message);}}
  finally{flight.current=false;if(live.current)setBusy(false);}
 }
 return {busy,pending,error,submit,retry:()=>{if(command.current)void submit(command.current.path,command.current.input);}};
}
