import type {SubscriptionPaymentPreview,SubscriptionPeriod} from '@salon/contracts';
export const chinaDay=(date:Date)=>new Date(date.getTime()+8*3600000).toISOString().slice(0,10);
export const addDays=(day:string,days:number)=>new Date(Date.parse(day+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
export const dayDistance=(a:string,b:string)=>Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/86400000);
export function anniversary(day:string,years:number){const [y,m,d]=day.split('-').map(Number),last=new Date(Date.UTC(y+years,m,0)).getUTCDate();return [y+years,String(m).padStart(2,'0'),String(Math.min(d,last)).padStart(2,'0')].join('-');}
export function paidSchedule(paymentDay:string,tailDay:string|null,years:number):Pick<SubscriptionPaymentPreview,'startDay'|'endDay'|'periods'>{
 const startDay=tailDay&&tailDay>paymentDay?tailDay:paymentDay;
 return {startDay,endDay:anniversary(startDay,years),periods:Array.from({length:years},(_,i)=>({startDay:anniversary(startDay,i),endDay:anniversary(startDay,i+1),amountFen:'69900',ordinal:i+1}))};
}
export function reminderSchedule(startDay:string,endDay:string){return [30,7,1].map(leadDays=>({leadDays,dueDay:addDays(endDay,-leadDays)})).filter(r=>r.dueDay>startDay);}
export function continuousStart(periods:Pick<SubscriptionPeriod,'id'|'sequence'|'startDay'|'endDay'>[],id:string){
 const index=periods.findIndex(p=>p.id===id);if(index<0)throw new Error('Missing subscription period');
 let start=periods[index].startDay;
 for(let i=index-1;i>=0;i--){if(periods[i].sequence!==periods[i+1].sequence-1||periods[i].endDay!==start)break;start=periods[i].startDay;}
 return start;
}
