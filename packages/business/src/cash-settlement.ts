import { assertNoActivePayment } from './payments';
import { readDailySummary } from './daily-summary';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Database, Transaction } from '@salon/db';
import { settleCashInput, dailySummaryDay, recordExternalInput, type CashReceipt, type SettleCashInput, type DailySummary, type RecordExternalInput } from '@salon/contracts';
import { BusinessError, type Onboarding } from './index';
import { digest } from './crypto';
import { inMerchantStore } from './merchant-store';
import { readReceipt } from './settlement-receipts';

interface Options {db:Database;onboarding:Onboarding;now?:()=>Date}

export class CashSettlement {
  constructor(private readonly options:Options) {}

  async settleCash(token:string,storeId:string,orderId:string,raw:SettleCashInput):Promise<CashReceipt> {
    const input=settleCashInput.parse(raw);
    const serviceOccurredAt=new Date(input.serviceOccurredAt).toISOString();
    const {expectedPricingVersion,...legacyInput}=input;
    const hash=digest(JSON.stringify({orderId,...legacyInput,serviceOccurredAt,...(expectedPricingVersion===1?{}:{expectedPricingVersion})}));
    return inMerchantStore(this.options,token,storeId,false,async(tx,actor)=>{
      const previous=await tx.execute<{id:string;request_hash:string}>(sql`SELECT id,request_hash FROM cash_entries WHERE store_id=${storeId} AND request_id=${input.requestId}`);
      if(previous.rows[0]) {
        if(previous.rows[0].request_hash!==hash) throw new BusinessError('IDEMPOTENCY_CONFLICT','此请求编号已用于不同的现金收款登记',409);
        return this.receipt(tx,storeId,previous.rows[0].id);
      }
      // The shared store lock already serializes settlement and permission changes.
      // A locking read would apply the draft-only UPDATE policy and hide completed orders.
      const found=await tx.execute<{status:string;total_fen:string;pricing_version:number}>(sql`SELECT status,total_fen,pricing_version FROM orders WHERE store_id=${storeId} AND id=${orderId}`);
      const order=found.rows[0];
      if(!order) throw new BusinessError('ORDER_NOT_FOUND','订单不存在或不属于本店',404);
      if((await tx.execute<{state:string}>(sql`SELECT salon_stored_plan_state(store_id,stored_value_plan_id) AS state FROM orders WHERE store_id=${storeId} AND id=${orderId}`)).rows[0]?.state==='pending')throw new BusinessError('STORED_PLAN_ACTIVE','请先取消待确认的储值单，再收取现金或登记外部款',409);
      await assertNoActivePayment(tx,storeId,orderId);
      if(order.status!=='draft') throw new BusinessError('ORDER_ALREADY_SETTLED','订单已结算，请查看原收款凭证，勿重复收款',409);
      if(order.pricing_version!==expectedPricingVersion) throw new BusinessError('ORDER_PRICE_CHANGED','订单应付已更新，请刷新后重新确认',409);
      if(input.amountFen!==order.total_fen) throw new BusinessError('CASH_AMOUNT_MISMATCH','确认的现金金额与订单应付不一致，请核对原订单',409);
      const bookedAt=(this.options.now?.() || new Date()).toISOString();
      if(serviceOccurredAt>bookedAt) throw new BusinessError('INVALID_SERVICE_TIME','服务完成时间不能晚于当前登记时间',400);
      const store=await tx.execute<{name:string}>(sql`SELECT name FROM stores WHERE id=${storeId}`);
      const id=randomUUID();const number='XJ-'+id.toUpperCase();
      await tx.execute(sql`INSERT INTO cash_entries(id,store_id,order_id,receipt_number,request_id,request_hash,amount_fen,store_name,confirmed_by,service_occurred_at,booked_at,pricing_version,received_at)
        VALUES(${id},${storeId},${orderId},${number},${input.requestId},${hash},${order.total_fen},${store.rows[0].name},${actor.userId},${serviceOccurredAt},${bookedAt},${expectedPricingVersion},${bookedAt})`);
      await tx.execute(sql`UPDATE orders SET status='completed',completed_at=${bookedAt},service_occurred_at=${serviceOccurredAt},cash_receipt_id=${id} WHERE store_id=${storeId} AND id=${orderId} AND status='draft'`);
      await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${storeId},${actor.userId},'cash.received',${id})`);
      return this.receipt(tx,storeId,id);
    });
  }

  async getReceipt(token:string,storeId:string,receiptId:string):Promise<CashReceipt> {
    return inMerchantStore(this.options,token,storeId,false,tx=>this.receipt(tx,storeId,receiptId));
  }

  async recordExternal(token:string,storeId:string,orderId:string,raw:RecordExternalInput):Promise<CashReceipt> {
    const input=recordExternalInput.parse(raw);const receivedAt=new Date(input.receivedAt).toISOString();const serviceOccurredAt=new Date(input.serviceOccurredAt).toISOString();
    const hash=digest(JSON.stringify({method:'external',orderId,...input,receivedAt,serviceOccurredAt}));
    return inMerchantStore(this.options,token,storeId,false,async(tx,actor)=>{
      const previous=await tx.execute<{id:string;request_hash:string}>(sql`SELECT id,request_hash FROM cash_entries WHERE store_id=${storeId} AND request_id=${input.requestId}`);
      if(previous.rows[0]) {if(previous.rows[0].request_hash!==hash) throw new BusinessError('IDEMPOTENCY_CONFLICT','请求编号已用于不同的外部收款登记',409);return readReceipt(tx,storeId,previous.rows[0].id);}
      const found=await tx.execute<{status:string;total_fen:string;pricing_version:number}>(sql`SELECT status,total_fen,pricing_version FROM orders WHERE store_id=${storeId} AND id=${orderId}`);
      const order=found.rows[0];if(!order) throw new BusinessError('ORDER_NOT_FOUND','订单不存在或不属于本店',404);
      if((await tx.execute<{state:string}>(sql`SELECT salon_stored_plan_state(store_id,stored_value_plan_id) AS state FROM orders WHERE store_id=${storeId} AND id=${orderId}`)).rows[0]?.state==='pending')throw new BusinessError('STORED_PLAN_ACTIVE','请先取消待确认的储值单，再收取现金或登记外部款',409);
      await assertNoActivePayment(tx,storeId,orderId);
      if(order.status!=='draft') throw new BusinessError('ORDER_ALREADY_SETTLED','订单已结算，请查看原凭证，勿重复登记',409);
      if(order.pricing_version!==input.expectedPricingVersion) throw new BusinessError('ORDER_PRICE_CHANGED','订单应付已更新，请刷新后重新确认',409);
      if(order.total_fen!==input.amountFen) throw new BusinessError('EXTERNAL_AMOUNT_MISMATCH','外部实收与订单应付不一致，请先核对或由店主批准改价',409);
      const bookedAt=(this.options.now?.() || new Date()).toISOString();
      if(receivedAt>bookedAt || serviceOccurredAt>bookedAt) throw new BusinessError('INVALID_SERVICE_TIME','实际收款和服务完成时间不能晚于当前记账时间',400);
      const used=await tx.execute(sql`SELECT id FROM cash_entries WHERE store_id=${storeId} AND method='external' AND external_channel=${input.externalChannel} AND business_reference=${input.businessReference}`);
      if(used.rows.length) throw new BusinessError('BUSINESS_REFERENCE_USED','该外部业务凭据已登记，请核对原交易',409);
      const store=await tx.execute<{name:string}>(sql`SELECT name FROM stores WHERE id=${storeId}`);const id=randomUUID();
      await tx.execute(sql`INSERT INTO cash_entries(id,store_id,order_id,receipt_number,request_id,request_hash,amount_fen,store_name,confirmed_by,service_occurred_at,booked_at,pricing_version,received_at,method,external_channel,business_reference)
        VALUES(${id},${storeId},${orderId},${'WB-'+id.toUpperCase()},${input.requestId},${hash},${order.total_fen},${store.rows[0].name},${actor.userId},${serviceOccurredAt},${bookedAt},${order.pricing_version},${receivedAt},'external',${input.externalChannel},${input.businessReference})`);
      await tx.execute(sql`UPDATE orders SET status='completed',completed_at=${bookedAt},service_occurred_at=${serviceOccurredAt},cash_receipt_id=${id} WHERE store_id=${storeId} AND id=${orderId}`);
      await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${storeId},${actor.userId},'external.received',${id})`);
      return readReceipt(tx,storeId,id);
    });
  }

  async getDailySummary(token:string,storeId:string,rawDay:string):Promise<DailySummary> {
    const day=dailySummaryDay.parse(rawDay);
    return inMerchantStore(this.options,token,storeId,true,tx=>readDailySummary(tx,storeId,day,this.options.now?.() || new Date()));
  }

  private async receipt(tx:Transaction,storeId:string,receiptId:string):Promise<CashReceipt> { return readReceipt(tx,storeId,receiptId); }
}

