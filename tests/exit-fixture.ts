import {randomUUID} from 'node:crypto';
import type {Database} from '@salon/db';
import {ExitHandovers,MemberIdentity} from '@salon/business';
import {transferFixture} from './transfer-fixture';
import {operationCaseFixture} from './operation-case-fixture';
export const exitStart={kind:'exit' as const,reason:'商家明确退出软件，保留全部原权益并逐项办理迁移交接',contact:'13800000001',notice:'门店已启动交接，请保留原凭据，按此有效电话联系原退款或后续履约',plan:'逐人通知核对余额，保留退款、核销或已核验迁移方案，90天后未完事项继续人工处理',confirmed:true as const};
export async function exitFixture(db:Database,key:string,admin:string,identity?:string){const s=await transferFixture(db,key,admin,'stored_value',identity,'T29交接验收店'+(identity||randomUUID().slice(0,6)));return {...s,exits:new ExitHandovers({db,onboarding:s.onboarding,encryptionKey:key})};}
export async function emptyExitFixture(db:Database,key:string,admin:string){const s=await operationCaseFixture(db,key,admin,{name:'T29空权益保存验收店'}),member=await new MemberIdentity({db,onboarding:s.onboarding,encryptionKey:key}).create(s.owner,s.store.id,{requestId:randomUUID(),displayName:'仅交接联系人',phone:'13800000009'},true);return {...s,member,exits:new ExitHandovers({db,onboarding:s.onboarding,encryptionKey:key})};}
