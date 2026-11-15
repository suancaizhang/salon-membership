import {useRef,useState} from 'react';
import {Alert,Button} from 'antd';
import {memberImportTemplate} from '@salon/contracts';
export function downloadImportText(text:string,name:string){const url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
export default function ImportUpload({disabled,onFile,onError}:{disabled:boolean;onFile:(csv:string)=>void;onError:(message:string)=>void}){
 const [name,setName]=useState(''),version=useRef(0);
 return <div className="refund-form"><Button disabled={disabled} onClick={()=>downloadImportText(memberImportTemplate(),'老会员期初导入-v1.csv')}>下载统一模板</Button><label htmlFor="opening-import-file">选择 UTF-8 CSV 文件（最多200条权益、512KB）</label><input id="opening-import-file" type="file" accept=".csv,text/csv" disabled={disabled} onChange={async e=>{const file=e.target.files?.[0],v=++version.current;if(!file)return;setName('');onFile('');try{if(!file.name.toLowerCase().endsWith('.csv')||file.size>524288)throw new Error('请选择不超过512KB的CSV文件');const csv=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer());if(v===version.current){setName(file.name);onFile(csv);}}catch(error){onError((error as Error).message);}}}/>{name&&<p>已选择：{name}</p>}<Alert type="info" title="每行一种权益，同一旧会员编号可对应多行" description="金额以元填写。次卡填写原未用序号，以 | 分隔；服务填写本店服务编号。保留原约定及依据；无法核验本金时使用待核实余额或待核实次卡。上传和预览均不入账。"/></div>;
}
