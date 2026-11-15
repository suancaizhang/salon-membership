import {z} from 'zod';
import {IMPORT_HEADERS,emptyImportTotals,type ImportIssue,type ImportRow,type ImportTotals} from '@salon/contracts';

// A bounded, strict CSV reader: quoted newlines are data; trailing records are never silently discarded.
function records(source:string):string[][]{
 if(Buffer.byteLength(source,'utf8')>524288)throw new Error('文件超过512KB');
 const rows:string[][]=[],row:string[]=[];let value='',quoted=false,closed=false;
 const cell=()=>{row.push(value);value='';closed=false;};
 const record=()=>{cell();rows.push([...row]);row.length=0;if(rows.length>201)throw new Error('每批最多200条权益');};
 const text=source.replace(/^\uFEFF/,'');
 for(let i=0;i<text.length;i++){const c=text[i];
  if(quoted){if(c==='"'){if(text[i+1]==='"'){value+='"';i++;}else{quoted=false;closed=true;}}else value+=c;continue;}
  if(c===','){cell();continue;}if(c==='\r'||c==='\n'){if(c==='\r'&&text[i+1]==='\n')i++;record();continue;}
  if(closed)throw new Error('引号后只能是分隔符或换行');
  if(c==='"'){if(value)throw new Error('引号只能位于字段开头');quoted=true;}else value+=c;
 }
 if(quoted)throw new Error('引号未闭合');if(value||row.length||closed)record();return rows;
}
function money(s:string){if(!/^(0|[1-9]\d{0,6})(\.\d{1,2})?$/.test(s))throw new Error('金额须为非负元，最多两位小数');const [p,g='']=s.split('.');return (BigInt(p)*100n+BigInt(g.padEnd(2,'0'))).toString();}
export function parseMemberImport(csv:string):{rows:ImportRow[];issues:ImportIssue[];totals:ImportTotals}{
 const rows:ImportRow[]=[],issues:ImportIssue[]=[];const totals=emptyImportTotals();let data:string[][];
 try{data=records(csv);}catch(e){return {rows,totals,issues:[{row:0,field:'文件',message:(e as Error).message}]};}
 if(JSON.stringify(data.shift())!==JSON.stringify(IMPORT_HEADERS))return {rows,totals,issues:[{row:1,field:'表头',message:'请使用完整的T22 v1模板，不要增减或调整列顺序'}]};
 if(!data.length)issues.push({row:0,field:'文件',message:'模板至少需要一条权益'});
 const keys=new Set<string>(),identities=new Map<string,string>();let units=0;
 data.forEach((cells,i)=>{const row=i+2;let field='行';
  try{if(cells.length!==IMPORT_HEADERS.length)throw new Error('列数不正确');const v=cells.map(s=>s.trim());
   const text=(n:number,min:number,max:number)=>{field=IMPORT_HEADERS[n];if(v[n].length<min||v[n].length>max||[...v[n]].some(c=>c.charCodeAt(0)<32&&![9,10,13].includes(c.charCodeAt(0))))throw new Error(`长度须为${min}至${max}，且不含控制字符`);return v[n];};
   field='模板版本';if(v[0]!=='1')throw new Error('只支持版本1');
   const memberKey=text(1,1,64),lotKey=text(2,1,64),name=text(3,1,60),phone=text(4,0,11);
   field='手机号';if(phone&&!/^1[3-9]\d{9}$/.test(phone))throw new Error('须为空或11位手机号');
   field='旧权益编号';if(keys.has(lotKey))throw new Error('本批权益编号重复');keys.add(lotKey);
   field='旧会员编号';const identity=JSON.stringify({name,phone});if(identities.has(memberKey)&&identities.get(memberKey)!==identity)throw new Error('同一旧会员编号的姓名或手机号不一致');identities.set(memberKey,identity);
   field='权益类型';if(!['储值','待核实余额','次卡','待核实次卡'].includes(v[5]))throw new Error('须为储值、待核实余额、次卡或待核实次卡');
   const amounts=[6,7,8,9,10].map(n=>{field=IMPORT_HEADERS[n];return money(v[n]||'0');});const [p,g,rp,rg,u]=amounts.map(BigInt);
   const kind=v[5]==='储值'?'stored_value':v[5]==='待核实余额'?'legacy_unknown':'punch_card',basisKnown=!v[5].startsWith('待核实');
   let totalUses=0,remainingOrdinals:number[]=[];
   field='次数';if(kind==='punch_card'){if(!/^[1-9]\d{0,4}$/.test(v[11])||Number(v[11])>10000)throw new Error('原总次数须为1至10000的整数');totalUses=Number(v[11]);remainingOrdinals=v[12].split('|').map(Number);if(!v[12]||v[12].split('|').some(s=>!/^[1-9]\d*$/.test(s))||new Set(remainingOrdinals).size!==remainingOrdinals.length||remainingOrdinals.some(n=>n>totalUses))throw new Error('剩余次数序号须是原卡未用序号，以|分隔，且不能重复或超出原次数');remainingOrdinals.sort((a,b)=>a-b);units+=totalUses;if(units>20000)throw new Error('本批原次数总计超过20000');}
   else if(v[11]||v[12])throw new Error('非次卡不能填写次数');
   field='金额依据';if(kind==='stored_value'){if(p<=0n||u!==0n||rp>p||rg>g||rp+rg<=0n)throw new Error('储值需原本金、剩余本金/赠额，待核实余额须为0');const spent=p+g-rp-rg;if(p-spent*p/(p+g)!==rp)throw new Error('剩余本金赠额不符合可核验的原比例；请核实原记录，不要推算未知本金');}
   if(kind==='legacy_unknown'&&(u<=0n||p+g+rp+rg!==0n))throw new Error('待核实余额只能填写待核实金额');
   if(kind==='punch_card'){if(g+rg+u!==0n||(!basisKnown&&p+rp!==0n)||basisKnown&&(p<=0n||rp!==remainingOrdinals.reduce((n,k)=>n+BigInt(k)*p/BigInt(totalUses)-BigInt(k-1)*p/BigInt(totalUses),0n)))throw new Error('次卡需按原本金、原次数及未用序号核验剩余本金；未知依据请使用待核实次卡并将金额填0');}
   field='适用服务编号';const services=v[13].split('|');if(services.length>30||services.some(s=>!z.uuid().safeParse(s).success)||new Set(services).size!==services.length||kind==='punch_card'&&services.length!==1)throw new Error('须填写本店服务UUID，以|分隔；次卡限一种服务');
   const terms=text(14,8,2000),evidence=text(15,8,1000);field='扣款顺序';if(v[16]&&!/^\d{1,4}$/.test(v[16]))throw new Error('须为0至2000的整数');const priority=v[16]?Number(v[16]):kind==='legacy_unknown'?0:100;if(priority>2000)throw new Error('不能超过2000');const priorityEvidence=text(17,0,1000);if(v[16]&&priorityEvidence.length<8)throw new Error('调整默认顺序需原约定依据至少8字');
   rows.push({row,memberKey,lotKey,name,phone,kind,basisKnown,principalFen:p.toString(),bonusFen:g.toString(),remainingPrincipalFen:rp.toString(),remainingBonusFen:rg.toString(),unknownFen:u.toString(),totalUses,remainingOrdinals,services,terms,evidence,priority,priorityEvidence});
  }catch(e){issues.push({row,field,message:(e as Error).message});}
 });
 totals.members=new Set(rows.map(v=>v.memberKey)).size;totals.lots=rows.length;
 for(const r of rows){totals.principalFen=(BigInt(totals.principalFen)+BigInt(r.remainingPrincipalFen)).toString();totals.bonusFen=(BigInt(totals.bonusFen)+BigInt(r.remainingBonusFen)).toString();totals.unknownFen=(BigInt(totals.unknownFen)+BigInt(r.unknownFen)).toString();totals.uses+=r.remainingOrdinals.length;if(!r.basisKnown&&r.kind==='punch_card')totals.unknownBasisCards++;}
 return {rows,issues,totals};
}
