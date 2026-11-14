export interface RefundProviderRequest {id:string;amountFen:string;totalFen:string;transactionId:string;reason:string}
export interface RefundObservation {
 itemId:string;channel:'wechat'|'alipay';state:'pending'|'unknown'|'failed'|'manual_attention'|'succeeded';
 outRefundNo:string;outTradeNo:string;transactionId:string;amountFen:string;totalFen:string;
 providerRefundId:string|null;refundAt?:string;rawState:string;message:string;notFound?:boolean;
 merchantId?:string;subMerchantId?:string;appId?:string;sellerId?:string;
}
