import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Database, Principal, Transaction } from '@salon/db';
import { publishServiceInput, saveServiceStaffInput, createWalkInInput, type PublishServiceInput, type ServiceDefinition, type SaveServiceStaffInput, type ServiceStaffDefinition, type CreateWalkInInput, type ServiceOrder, type ServiceOrderItem } from '@salon/contracts';
import { BusinessError, type Onboarding } from './index';
import { digest } from './crypto';
import { inMerchantStore } from './merchant-store';
import { readApprovals, readPricedItems } from './order-pricing';

interface Options { db: Database; onboarding: Onboarding; now?: () => Date }
interface ServiceRow extends Record<string,unknown> { service_id: string; version: number; name: string; price_fen: string; active: boolean; request_hash: string }
const serviceSummary = (r: ServiceRow): ServiceDefinition => ({id:r.service_id,version:r.version,name:r.name,priceFen:r.price_fen,active:r.active});
interface StaffRow extends Record<string,unknown> { id:string;staff_id:string;name:string;active:boolean;version:number;request_hash:string }
interface OrderRow extends Record<string,unknown> { payment_attempt_id:string|null;payment_receipt_id:string|null; id:string;store_id:string;customer_type:'walk_in'|'member';member_id:string|null;stored_value_receipt_id:string|null;stored_value_plan_id:string|null;status:'draft'|'completed'|'cancelled';total_fen:string;original_total_fen:string;pricing_version:number;service_staff_id:string;service_staff_name:string;created_by:string;opened_at:string;request_hash:string;cash_receipt_id:string|null;waiver_receipt_id:string|null;service_occurred_at:string|null;completed_at:string|null }

export class ServiceOrders {
  constructor(private readonly options: Options) {}

  async publishService(token: string, storeId: string, raw: PublishServiceInput): Promise<ServiceDefinition> {
    const input=publishServiceInput.parse(raw);
    return inMerchantStore(this.options,token,storeId,true,async(tx,actor)=>{
      const hash=digest(JSON.stringify(input));
      const previous=await tx.execute<ServiceRow>(sql`SELECT * FROM service_versions WHERE store_id=${storeId} AND request_id=${input.requestId}`);
      if(previous.rows[0]) {
        if(previous.rows[0].request_hash!==hash) throw new BusinessError('IDEMPOTENCY_CONFLICT','请求编号已用于不同的服务资料',409);
        return serviceSummary(previous.rows[0]);
      }
      const saved=await tx.execute<{current_version:number}>(sql`SELECT current_version FROM services WHERE store_id=${storeId} AND id=${input.serviceId}`);
      if((saved.rows[0]?.current_version || 0)!==input.expectedVersion) throw new BusinessError('SERVICE_VERSION_CONFLICT','服务已更新，请刷新后重新确认',409);
      const version=input.expectedVersion+1;
      if(!saved.rows.length) await tx.execute(sql`INSERT INTO services(id,store_id,current_version) VALUES(${input.serviceId},${storeId},${version})`);
      await tx.execute(sql`INSERT INTO service_versions(store_id,service_id,version,request_id,request_hash,name,price_fen,active,published_by)
        VALUES(${storeId},${input.serviceId},${version},${input.requestId},${hash},${input.name},${input.priceFen},${input.active},${actor.userId})`);
      if(saved.rows.length) await tx.execute(sql`UPDATE services SET current_version=${version} WHERE store_id=${storeId} AND id=${input.serviceId}`);
      await this.audit(tx,actor,storeId,'service.published',input.serviceId);
      return {id:input.serviceId,version,name:input.name,priceFen:input.priceFen,active:input.active};
    });
  }

  async listServices(token: string, storeId: string): Promise<ServiceDefinition[]> {
    return inMerchantStore(this.options,token,storeId,false,async tx=>{
      const rows=await tx.execute<ServiceRow>(sql`SELECT v.* FROM services s JOIN service_versions v ON v.store_id=s.store_id AND v.service_id=s.id AND v.version=s.current_version WHERE s.store_id=${storeId} ORDER BY s.created_at,s.id`);
      return rows.rows.map(serviceSummary);
    });
  }

  async saveServiceStaff(token:string,storeId:string,raw:SaveServiceStaffInput):Promise<ServiceStaffDefinition> {
    const input=saveServiceStaffInput.parse(raw);
    return inMerchantStore(this.options,token,storeId,true,async(tx,actor)=>{
      const hash=digest(JSON.stringify(input));
      const previous=await tx.execute<StaffRow>(sql`SELECT * FROM service_staff_changes WHERE store_id=${storeId} AND request_id=${input.requestId}`);
      if(previous.rows[0]) {
        if(previous.rows[0].request_hash!==hash) throw new BusinessError('IDEMPOTENCY_CONFLICT','请求编号已用于不同的人员资料',409);
        const row=previous.rows[0];return {id:row.staff_id,name:row.name,active:row.active,version:row.version};
      }
      const saved=await tx.execute<StaffRow>(sql`SELECT * FROM service_staff WHERE store_id=${storeId} AND id=${input.staffId}`);
      if((saved.rows[0]?.version || 0)!==input.expectedVersion) throw new BusinessError('STAFF_VERSION_CONFLICT','服务人员已更新，请刷新后重新确认',409);
      const version=input.expectedVersion+1;
      if(saved.rows.length) await tx.execute(sql`UPDATE service_staff SET name=${input.name},active=${input.active},version=${version} WHERE store_id=${storeId} AND id=${input.staffId}`);
      else await tx.execute(sql`INSERT INTO service_staff(id,store_id,name,active,version) VALUES(${input.staffId},${storeId},${input.name},${input.active},${version})`);
      await tx.execute(sql`INSERT INTO service_staff_changes(store_id,request_id,request_hash,staff_id,version,name,active) VALUES(${storeId},${input.requestId},${hash},${input.staffId},${version},${input.name},${input.active})`);
      await this.audit(tx,actor,storeId,input.active?'service_staff.saved':'service_staff.disabled',input.staffId);
      return {id:input.staffId,name:input.name,active:input.active,version};
    });
  }

  async listServiceStaff(token:string,storeId:string):Promise<ServiceStaffDefinition[]> {
    return inMerchantStore(this.options,token,storeId,false,async tx=>{
      const rows=await tx.execute<StaffRow>(sql`SELECT * FROM service_staff WHERE store_id=${storeId} ORDER BY created_at,id`);
      return rows.rows.map(r=>({id:r.id,name:r.name,active:r.active,version:r.version}));
    });
  }

  async createWalkIn(token:string,storeId:string,raw:CreateWalkInInput):Promise<ServiceOrder> {
    const input=createWalkInInput.parse(raw);
    return inMerchantStore(this.options,token,storeId,false,async(tx,actor)=>{
      const hash=digest(JSON.stringify(input));
      const previous=await tx.execute<OrderRow>(sql`SELECT * FROM orders WHERE store_id=${storeId} AND request_id=${input.requestId}`);
      if(previous.rows[0]) {
        if(previous.rows[0].request_hash!==hash) throw new BusinessError('IDEMPOTENCY_CONFLICT','请求编号已用于不同的订单',409);
        return this.orderSummary(tx,previous.rows[0]);
      }
      const staff=await tx.execute<StaffRow>(sql`SELECT * FROM service_staff WHERE store_id=${storeId} AND id=${input.serviceStaffId} AND active`);
      if(!staff.rows[0]) throw new BusinessError('SERVICE_STAFF_UNAVAILABLE','请选择本店在职的主要服务人员',409);
      const items:ServiceOrderItem[]=[];
      const seen=new Set<string>();
      for(const item of input.items) {
        if(seen.has(item.serviceId)) throw new BusinessError('DUPLICATE_SERVICE','同一服务请合并数量后提交');
        seen.add(item.serviceId);
        const rows=await tx.execute<ServiceRow>(sql`SELECT v.* FROM services s JOIN service_versions v ON v.store_id=s.store_id AND v.service_id=s.id AND v.version=s.current_version WHERE s.store_id=${storeId} AND s.id=${item.serviceId}`);
        const service=rows.rows[0];
        if(!service || !service.active) throw new BusinessError('SERVICE_UNAVAILABLE','服务不存在、已下架或不属于本店',409);
        if(service.version!==item.serviceVersion) throw new BusinessError('SERVICE_CHANGED','服务或售价已更新，请刷新后重新确认',409);
        const lineTotalFen=(BigInt(service.price_fen)*BigInt(item.quantity)).toString();
        items.push({lineNumber:items.length+1,serviceId:service.service_id,serviceVersion:service.version,name:service.name,unitPriceFen:service.price_fen,quantity:item.quantity,lineTotalFen,payableFen:lineTotalFen});
      }
      const totalFen=items.reduce((total,item)=>total+BigInt(item.lineTotalFen),0n).toString();
      const id=randomUUID();const openedAt=(this.options.now?.() || new Date()).toISOString();
      await tx.execute(sql`INSERT INTO orders(id,store_id,request_id,request_hash,total_fen,original_total_fen,service_staff_id,service_staff_name,created_by,opened_at)
        VALUES(${id},${storeId},${input.requestId},${hash},${totalFen},${totalFen},${input.serviceStaffId},${staff.rows[0].name},${actor.userId},${openedAt})`);
      for(const [index,item] of items.entries()) await tx.execute(sql`INSERT INTO order_items(id,store_id,order_id,line_number,service_id,service_version,service_name,unit_price_fen,quantity,line_total_fen)
        VALUES(${randomUUID()},${storeId},${id},${index+1},${item.serviceId},${item.serviceVersion},${item.name},${item.unitPriceFen},${item.quantity},${item.lineTotalFen})`);
      if(input.benefitIntent){const i=input.benefitIntent;await tx.execute(sql`INSERT INTO order_benefit_intents(store_id,order_id,member_id,kind,card_id) VALUES(${storeId},${id},${i.memberId},${i.kind},${i.cardId??null})`);}
      await this.audit(tx,actor,storeId,'order.walk_in_created',id);
      return {...(input.benefitIntent?{benefitIntent:input.benefitIntent}:{}),paymentMode:null,paymentAttemptId:null,paymentReceiptId:null,id,storeId,customerType:'walk_in',memberId:null,storedValuePlanId:null,storedValueReceiptId:null,benefitKind:null,settledValueFen:null,cardUses:null,status:'draft',totalFen,originalTotalFen:totalFen,pricingVersion:1,approvals:[],serviceStaff:{id:input.serviceStaffId,name:staff.rows[0].name},items,createdBy:actor.userId,openedAt,cashReceiptId:null,waiverReceiptId:null,serviceOccurredAt:null,completedAt:null};
    });
  }

  async getOrder(token:string,storeId:string,orderId:string,ownerOnly=false):Promise<ServiceOrder> {
    return inMerchantStore({...this.options,concealStore:ownerOnly},token,storeId,ownerOnly,async tx=>{
      const rows=await tx.execute<OrderRow>(sql`SELECT * FROM orders WHERE store_id=${storeId} AND id=${orderId}`);
      if(!rows.rows[0]) throw new BusinessError('ORDER_NOT_FOUND','订单不存在或不属于本店',404);
      return this.orderSummary(tx,rows.rows[0]);
    });
  }

  async listOrders(token:string,storeId:string,ownerOnly=false):Promise<ServiceOrder[]> {
    return inMerchantStore({...this.options,concealStore:ownerOnly},token,storeId,ownerOnly,async tx=>{
      const rows=await tx.execute<OrderRow>(sql`SELECT * FROM orders WHERE store_id=${storeId} ORDER BY opened_at DESC,id DESC LIMIT 100`);
      const result:ServiceOrder[]=[];
      for(const row of rows.rows) result.push(await this.orderSummary(tx,row));
      return result;
    });
  }

  private async orderSummary(tx:Transaction,row:OrderRow):Promise<ServiceOrder> {
    const intent=(await tx.execute<{member_id:string;kind:'stored_value'|'punch_card';card_id:string|null}>(sql`SELECT * FROM order_benefit_intents WHERE store_id=${row.store_id} AND order_id=${row.id}`)).rows[0];
    const benefit=(await tx.execute<{benefit_kind:'stored_value'|'punch_card';amount:string;uses:number|null}>(sql`SELECT r.benefit_kind,(r.principal_fen+r.bonus_fen)::text AS amount,(p.snapshot->'card'->>'uses')::int AS uses FROM stored_value_receipts r JOIN stored_value_plans p ON p.store_id=r.store_id AND p.id=r.id WHERE r.store_id=${row.store_id} AND r.id=${row.stored_value_receipt_id}`)).rows[0];
    const paymentMode=row.payment_receipt_id?(await tx.execute<{mode:'simulation'|'wechat'|'alipay'}>(sql`SELECT mode FROM payment_attempts WHERE store_id=${row.store_id} AND id=${row.payment_receipt_id}`)).rows[0]?.mode||null:null;
    const mixedId=(row as {mixed_plan_id?:string}).mixed_plan_id;const mixedState=mixedId?(await tx.execute<{state:string}>(sql`SELECT state FROM mixed_settlements WHERE store_id=${row.store_id} AND id=${mixedId}`)).rows[0]?.state:null;
    const abandoned=(row as {abandoned_command_id?:string}).abandoned_command_id;const abandonment=abandoned?(await tx.execute<{at:string;reason:string}>(sql`SELECT updated_at AS at,reason FROM payment_resolution_commands WHERE store_id=${row.store_id} AND id=${abandoned}`)).rows[0]:undefined;
    return {...(intent?{benefitIntent:{memberId:intent.member_id,kind:intent.kind,...(intent.card_id?{cardId:intent.card_id}:{})}}:{}),...(abandonment?{abandonment:{at:new Date(abandonment.at).toISOString(),reason:abandonment.reason}}:{}),...(mixedId?{mixedPlanId:mixedId,mixedPlanState:mixedState,mixedReceiptId:(row as {mixed_receipt_id?:string|null}).mixed_receipt_id||null}:{}),paymentMode,paymentAttemptId:row.payment_attempt_id,paymentReceiptId:row.payment_receipt_id,benefitKind:benefit?.benefit_kind||null,settledValueFen:benefit?.amount??null,cardUses:benefit?.uses??null,id:row.id,storeId:row.store_id,customerType:row.customer_type,memberId:row.member_id,storedValueReceiptId:row.stored_value_receipt_id,storedValuePlanId:row.stored_value_plan_id,status:row.status,totalFen:row.total_fen,originalTotalFen:row.original_total_fen,pricingVersion:row.pricing_version,approvals:await readApprovals(tx,row.store_id,row.id),serviceStaff:{id:row.service_staff_id,name:row.service_staff_name},createdBy:row.created_by,openedAt:new Date(row.opened_at).toISOString(),cashReceiptId:row.cash_receipt_id,waiverReceiptId:row.waiver_receipt_id,serviceOccurredAt:row.service_occurred_at?new Date(row.service_occurred_at).toISOString():null,completedAt:row.completed_at?new Date(row.completed_at).toISOString():null,
      items:await readPricedItems(tx,row.store_id,row.id,row.pricing_version)};
  }

  private async audit(tx: Transaction, actor: Principal, storeId: string, action: string, subjectId: string) {
    await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${storeId},${actor.userId},${action},${subjectId})`);
  }
}

