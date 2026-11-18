import {beforeAll,afterAll,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {connectDatabase} from '@salon/db';
import {Onboarding} from '@salon/business';
import {DevelopmentWechatLogin} from '../apps/api/src/wechat';
import {provisionAdmin} from '../packages/business/src/provision-admin';
import {createApplication} from '../apps/api/src/app';
import {transferFixture,transferEvidence,handoverEvidence} from './transfer-fixture';
let db:ReturnType<typeof connectDatabase>,app:Awaited<ReturnType<typeof createApplication>>,s:Awaited<ReturnType<typeof transferFixture>>,base:string,ownerCookie:string,adminCookie:string,supportCookie:string;
const key=Buffer.alloc(32,28).toString('hex'),ownerOrigin='http://127.0.0.1:5174',adminOrigin='http://127.0.0.1:5173';
const req=(path:string,body?:unknown,headers:Record<string,string>={})=>fetch(base+'/api'+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body)});
const own=()=>'/merchant/owner/stores/'+s.store.id+'/benefit-transfers',plat=()=>'/platform/stores/'+s.store.id+'/subject-handovers';
beforeAll(async()=>{db=connectDatabase(process.env.TEST_DATABASE_URL!);await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!,'t28-http@test.local','t28-http-password');await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!,'t28-support@test.local','t28-support-password','support');const o=new Onboarding({db:db.db,encryptionKey:key,wechat:new DevelopmentWechatLogin()}),admin=(await o.loginAdmin('t28-http@test.local','t28-http-password')).token;s=await transferFixture(db.db,key,admin,'stored_value','t28-http-owner');app=await createApplication({db:db.db,encryptionKey:key,mode:'development',ownerOrigin,adminOrigin});await app.listen(0,'127.0.0.1');base=await app.getUrl();adminCookie=(await req('/auth/platform/login',{email:'t28-http@test.local',password:'t28-http-password'},{Origin:adminOrigin})).headers.get('set-cookie')!;supportCookie=(await req('/auth/platform/login',{email:'t28-support@test.local',password:'t28-support-password'},{Origin:adminOrigin})).headers.get('set-cookie')!;ownerCookie=(await req('/auth/merchant/development',{identity:s.ownerIdentity},{Origin:ownerOrigin,'X-Merchant-Session':'cookie'})).headers.get('set-cookie')!;});
afterAll(async()=>{await app?.close();await db?.pool.end();});
it('店主Cookie与Origin隔离，严格拒绝金额拆分和顾客Bearer写入',async()=>{
 const b={lotId:s.lotId,toMemberId:s.toMember.id};expect((await req(own()+'/quote',b,{Cookie:ownerCookie})).status).toBe(403);expect((await req(own()+'/quote',b,{Authorization:'Bearer '+s.customer,Origin:ownerOrigin})).status).toBe(400);expect((await req(own()+'/quote',{...b,principalFen:'1'},{Cookie:ownerCookie,Origin:ownerOrigin})).status).toBe(400);expect((await req(own(),undefined,{Cookie:adminCookie})).status).toBe(401);
});
it('完整转让响应丢失原号复核，顾客仅本人摘要，另一顾客无记录',async()=>{
 const h={Cookie:ownerCookie,Origin:ownerOrigin},q=await(await req(own()+'/quote',{lotId:s.lotId,toMemberId:s.toMember.id},h)).json(),b={requestId:randomUUID(),lotId:s.lotId,toMemberId:s.toMember.id,quoteHash:q.hash,...transferEvidence};const first=await req(own(),b,h);expect(first.status).toBe(200);const id=(await first.json()).id;expect((await(await req(own(),b,h)).json()).id).toBe(id);expect((await req(own(),{...b,noticeEvidence:'改变原请求的通知内容，必须拒绝重复执行'},h)).status).toBe(409);
 const data=await(await req('/customer/stores/'+s.store.id+'/benefit-transfers',undefined,{Authorization:'Bearer '+s.toCustomer})).json();expect(data.items[0]).toMatchObject({direction:'in',quote:null});expect(JSON.stringify(data)).not.toContain('identityEvidence');
 const stranger=(await s.onboarding.loginCustomer(randomUUID())).token;expect((await(await req('/customer/stores/'+s.store.id+'/benefit-transfers',undefined,{Authorization:'Bearer '+stranger})).json()).items).toEqual([]);
});
it('主体交接只允许管理员和平台Origin，店主原接口不能绕过，原渠道停用',async()=>{
 const b={requestId:randomUUID(),expectedVersion:1,legalName:'HTTP核验新经营主体',registrationNo:'T28-HTTP-NEW',businessAddress:'西安市主体交接地址28号',...handoverEvidence};expect((await req(plat(),b,{Cookie:adminCookie,Origin:ownerOrigin})).status).toBe(403);expect((await req(plat(),b,{Cookie:supportCookie,Origin:adminOrigin})).status).toBe(403);expect((await req(plat(),b,{Cookie:ownerCookie,Origin:adminOrigin})).status).toBe(401);
 expect((await req('/merchant/owner/stores/'+s.store.id+'/subject-versions',{requestId:randomUUID(),expectedVersion:1,legalName:b.legalName,registrationNo:b.registrationNo,businessAddress:b.businessAddress},{Cookie:ownerCookie,Origin:ownerOrigin})).status).toBe(409);
 const r=await req(plat(),b,{Cookie:adminCookie,Origin:adminOrigin});expect(r.status).toBe(200);expect((await r.json()).current.version).toBe(2);
});
it('逐份承接核对当前持有人和原账户版本，越权与过期快照不写入',async()=>{
 const data=await(await req(plat(),undefined,{Cookie:adminCookie})).json(),target=await(await req(plat()+'/lots/'+s.lotId,undefined,{Cookie:adminCookie})).json();expect(target.memberId).toBe(s.toMember.id);const b={requestId:randomUUID(),changeId:data.changes[0].id,lotId:s.lotId,expectedMemberId:target.memberId,expectedAccountVersion:target.accountVersion,consentEvidence:'本人核对当前新经营主体并书面同意该份权益完整承接',noticeEvidence:'告知新旧责任及原退款联系人，通知结果已签收',debtEvidence:'核对原新责任方对本份权益的完整承接原件',holderVerified:true,holderAccepted:true},h={Cookie:adminCookie,Origin:adminOrigin};expect((await req(plat()+'/acceptances',{...b,expectedAccountVersion:target.accountVersion+1},h)).status).toBe(409);const r=await req(plat()+'/acceptances',b,h);expect(r.status).toBe(200);const id=(await r.json()).id;expect((await(await req(plat()+'/acceptances',b,h)).json()).id).toBe(id);
});
