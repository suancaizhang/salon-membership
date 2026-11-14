import { assertNoActivePayment } from './payments';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Database } from '@salon/db';
import { approvePriceInput, completeWaiverInput, type ApprovePriceInput, type PriceApproval, type CompleteWaiverInput, type CashReceipt } from '@salon/contracts';
import { BusinessError, type Onboarding } from './index';
import { digest } from './crypto';
import { inMerchantStore } from './merchant-store';
import { readApprovals, readPricedItems } from './order-pricing';
import { readReceipt } from './settlement-receipts';

interface Options {db:Database;onboarding:Onboarding;now?:()=>Date}
export class OrderAdjustments {
  constructor(private readonly options:Options) {}
  async approvePrice(token:string,storeId:string,orderId:string,raw:ApprovePriceInput):Promise<PriceApproval> {
    const input=approvePriceInput.parse(raw);const hash=digest(JSON.stringify({orderId,...input}));
    return inMerchantStore(this.options,token,storeId,true,async(tx,actor)=>{
      const previous=await tx.execute<{order_id:string;version:number;request_hash:string}>(sql`SELECT order_id,version,request_hash FROM order_approvals WHERE store_id=${storeId} AND request_id=${input.requestId}`);
      if(previous.rows[0]) {
        if(previous.rows[0].request_hash!==hash) throw new BusinessError('IDEMPOTENCY_CONFLICT','请求编号已用于不同的批准内容',409);
        return (await readApprovals(tx,storeId,orderId)).find(a=>a.version===previous.rows[0].version)!;
      }
      const found=await tx.execute<{status:string;total_fen:string;original_total_fen:string;pricing_version:number}>(sql`SELECT status,total_fen,original_total_fen,pricing_version FROM orders WHERE store_id=${storeId} AND id=${orderId}`);
      const order=found.rows[0];
      if(!order) throw new BusinessError('ORDER_NOT_FOUND','订单不存在或不属于本店',404);
      await assertNoActivePayment(tx,storeId,orderId);
      if(order.status!=='draft') throw new BusinessError('ORDER_ALREADY_SETTLED','已结算订单不能改价或免单',409);
      if(order.pricing_version!==input.expectedPricingVersion) throw new BusinessError('ORDER_PRICE_CHANGED','订单应付已更新，请刷新后重新确认',409);
      const version=order.pricing_version+1;const target=BigInt(input.amountFen);const original=BigInt(order.original_total_fen);
      const items=await readPricedItems(tx,storeId,orderId,1);
      const allocations=items.map(item=>({line:item.lineNumber,amount:target*BigInt(item.lineTotalFen)/original,remainder:target*BigInt(item.lineTotalFen)%original}));
      let remaining=target-allocations.reduce((sum,item)=>sum+item.amount,0n);
      for(const item of [...allocations].sort((a,b)=>a.remainder===b.remainder?a.line-b.line:(a.remainder>b.remainder?-1:1))) {if(remaining===0n) break;item.amount++;remaining--;}
      const time=(this.options.now?.() || new Date()).toISOString();const kind=target===0n?'waiver':'price_change';
      await tx.execute(sql`INSERT INTO order_approvals(store_id,order_id,version,request_id,request_hash,original_total_fen,previous_total_fen,approved_total_fen,reason,kind,approved_by,created_at)
        VALUES(${storeId},${orderId},${version},${input.requestId},${hash},${original.toString()},${order.total_fen},${input.amountFen},${input.reason},${kind},${actor.userId},${time})`);
      for(const item of allocations) await tx.execute(sql`INSERT INTO order_price_items(store_id,order_id,version,line_number,payable_fen) VALUES(${storeId},${orderId},${version},${item.line},${item.amount.toString()})`);
      await tx.execute(sql`UPDATE orders SET total_fen=${input.amountFen},pricing_version=${version} WHERE store_id=${storeId} AND id=${orderId}`);
      await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${storeId},${actor.userId},'order.price_approved',${orderId})`);
      return (await readApprovals(tx,storeId,orderId)).find(a=>a.version===version)!;
    });
  }
  async completeWaiver(token:string,storeId:string,orderId:string,raw:CompleteWaiverInput):Promise<CashReceipt> {
    const input=completeWaiverInput.parse(raw);const serviceOccurredAt=new Date(input.serviceOccurredAt).toISOString();const hash=digest(JSON.stringify({orderId,...input,serviceOccurredAt}));
    return inMerchantStore(this.options,token,storeId,false,async(tx,actor)=>{
      const previous=await tx.execute<{id:string;request_hash:string}>(sql`SELECT id,request_hash FROM waiver_completions WHERE store_id=${storeId} AND request_id=${input.requestId}`);
      if(previous.rows[0]) {if(previous.rows[0].request_hash!==hash) throw new BusinessError('IDEMPOTENCY_CONFLICT','请求编号已用于不同的免单登记',409);return readReceipt(tx,storeId,previous.rows[0].id);}
      const found=await tx.execute<{status:string;total_fen:string;pricing_version:number}>(sql`SELECT status,total_fen,pricing_version FROM orders WHERE store_id=${storeId} AND id=${orderId}`);
      const order=found.rows[0];if(!order) throw new BusinessError('ORDER_NOT_FOUND','订单不存在或不属于本店',404);
      await assertNoActivePayment(tx,storeId,orderId);
      if(order.status!=='draft') throw new BusinessError('ORDER_ALREADY_SETTLED','订单已结算，请查看原凭证',409);
      if(order.total_fen!=='0' || order.pricing_version===1) throw new BusinessError('WAIVER_NOT_APPROVED','此订单尚未获得店主免单批准',409);
      if(order.pricing_version!==input.expectedPricingVersion) throw new BusinessError('ORDER_PRICE_CHANGED','订单应付已更新，请刷新后重新确认',409);
      const bookedAt=(this.options.now?.() || new Date()).toISOString();if(serviceOccurredAt>bookedAt) throw new BusinessError('INVALID_SERVICE_TIME','服务完成时间不能晚于当前登记时间',400);
      const store=await tx.execute<{name:string}>(sql`SELECT name FROM stores WHERE id=${storeId}`);const id=randomUUID();
      await tx.execute(sql`INSERT INTO waiver_completions(id,store_id,order_id,pricing_version,request_id,request_hash,receipt_number,store_name,confirmed_by,service_occurred_at,booked_at)
        VALUES(${id},${storeId},${orderId},${order.pricing_version},${input.requestId},${hash},${'MD-'+id.toUpperCase()},${store.rows[0].name},${actor.userId},${serviceOccurredAt},${bookedAt})`);
      await tx.execute(sql`UPDATE orders SET status='completed',completed_at=${bookedAt},service_occurred_at=${serviceOccurredAt},waiver_receipt_id=${id} WHERE store_id=${storeId} AND id=${orderId}`);
      await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${storeId},${actor.userId},'order.waiver_completed',${id})`);
      return readReceipt(tx,storeId,id);
    });
  }
}
