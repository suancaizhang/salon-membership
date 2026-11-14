import { z } from 'zod';
export const paymentChannel = z.enum(['wechat','alipay']);
export const paymentPurpose = z.enum(['service','stored_value','punch_card']);
export const simulationScenario = z.enum(['pending','success','failure','timeout_after_success','unreachable','delayed_success','callback_before_response']);
export const configurePaymentInput = z.object({requestId:z.uuid(),channel:paymentChannel,purpose:paymentPurpose,expectedVersion:z.int().min(0),status:z.enum(['disabled','simulation','wechat','alipay']),merchantReference:z.string().regex(/^(SIM|WX|ALI)-[A-Za-z0-9_-]{1,60}$/),reason:z.string().trim().min(5).max(300),scenario:simulationScenario,delayMs:z.int().min(0).max(60000),wechatVerified:z.literal(true).optional(),alipayVerified:z.literal(true).optional(),prepayVerified:z.literal(true).optional()}).strict().superRefine((v,ctx)=>{
 if(v.status==='wechat'&&(v.channel!=='wechat'||!v.merchantReference.startsWith('WX-')||!v.wechatVerified))ctx.addIssue({code:'custom',message:'微信服务消费须核验门店准入和应用绑定',path:['status']});
 if(['wechat','alipay'].includes(v.status)&&v.purpose!=='service'&&!v.prepayVerified)ctx.addIssue({code:'custom',message:'渠道预付须独立核验准入依据',path:['prepayVerified']});
 if(v.status==='simulation'&&!v.merchantReference.startsWith('SIM-'))ctx.addIssue({code:'custom',message:'模拟能力须使用独立标识',path:['merchantReference']});
 if(v.status==='alipay'&&(v.channel!=='alipay'||!v.merchantReference.startsWith('ALI-')||!v.alipayVerified))ctx.addIssue({code:'custom',message:'支付宝服务消费须核验签约、收款账号及应用授权',path:['status']});
});
export const createPaymentInput = z.object({requestId:z.uuid(),channel:paymentChannel,purpose:z.literal('service'),expectedPricingVersion:z.int().positive(),amountFen:z.string().regex(/^[1-9]\d{0,12}$/),serviceOccurredAt:z.iso.datetime()}).strict();
export const paymentCommandInput=z.object({requestId:z.uuid()}).strict();
export const createPurchasePaymentInput=z.object({requestId:z.uuid(),channel:paymentChannel,snapshotHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export const cancelChannelPurchaseInput=z.object({requestId:z.uuid(),verifiedUnpaid:z.literal(true),reason:z.string().trim().min(8).max(500)}).strict();
export const prepayOperatingInput=z.object({requestId:z.uuid(),expectedVersion:z.int().min(0),status:z.enum(['normal','fulfillment','closed']),reason:z.string().trim().min(8).max(500)}).strict();
export interface PrepayOperatingState {version:number;status:'normal'|'fulfillment'|'closed';reason:string}
export const simulationEventInput=z.object({requestId:z.uuid(),action:z.enum(['success','failure','pending','duplicate','wrong_amount','wrong_merchant','wrong_currency'])}).strict();
export type ConfigurePaymentInput=z.infer<typeof configurePaymentInput>;
export type CreatePaymentInput=z.infer<typeof createPaymentInput>;
export type SimulationEventInput=z.infer<typeof simulationEventInput>;
export type PaymentChannel=z.infer<typeof paymentChannel>;
export type SimulationScenario=z.infer<typeof simulationScenario>;
export interface PaymentCapability {channel:PaymentChannel;purpose:z.infer<typeof paymentPurpose>;version:number;status:'disabled'|'simulation'|'wechat'|'alipay';merchantReference:string;reason:string;scenario:SimulationScenario;delayMs:number}
export interface PaymentAttempt {mixedId?:string|null;id:string;storeId:string;orderId:string|null;reservationId?:string|null;purchaseId?:string|null;channel:PaymentChannel;purpose:z.infer<typeof paymentPurpose>;mode:'simulation'|'wechat'|'alipay';amountFen:string;pricingVersion:number;merchantReference:string;capabilityVersion:number;state:'created'|'pending'|'unknown'|'failed'|'closed'|'succeeded'|'review';reviewReason:string|null;receiptId:string|null;providerTransactionId:string|null;applied:boolean;createdAt:string;serviceOccurredAt:string|null;paymentCode?:string;receivedAmountFen?:string|null;paidAt?:string|null;qrCode?:string|null;qrExpiresAt?:string}
export interface PaymentObservation {eventId:string;attemptId:string;channel:PaymentChannel;merchantReference:string;amountFen:string;currency:string;state:'pending'|'unknown'|'failed'|'closed'|'succeeded';providerTransactionId:string|null}
export interface WechatBinding {spAppId:string;spMerchantId:string;subMerchantId:string}
export interface WechatObservation extends PaymentObservation {mode:'wechat';wechat:WechatBinding & {outTradeNo:string;payerHash:string|null;tradeType:string};paidAt?:string;prepayId?:string;unstarted?:boolean;notCreated?:boolean;canClose?:boolean}
export const customerPaymentInput=z.object({paymentCode:z.string().regex(/^salon-pay:[0-9a-f-]{36}:[A-Za-z0-9_-]{43}$/)}).strict();
export const startCustomerPaymentInput=customerPaymentInput.extend({requestId:z.uuid(),accepted:z.literal(true)}).strict();
export interface WechatPaymentParameters {appId:string;timeStamp:string;nonceStr:string;package:string;signType:'RSA';paySign:string}
export interface CustomerServicePayment {handling?:{retired:boolean;action:'switch'|'abandon'|null;method:string|null;unappliedFen:string;rootBlocked:boolean}|null;split?:{mixedId:string;memberName:string;memberNo:string;totalFen:string;storedFen:string;principalFen:string;bonusFen:string;supplementFen:string};id:string;orderId:string|null;purpose?:z.infer<typeof paymentPurpose>;purchase?:{number:string;memberName:string;memberNo:string;offerName:string;bonusFen:string;totalUses:number|null};storeName:string;amountFen:string;state:PaymentAttempt['state'];reviewReason:string|null;providerTransactionId:string|null;items:{name:string;quantity:number}[];serviceStaffName:string;expiresAt:string;canPay:boolean;receivedAmountFen?:string|null}
export interface CustomerPaymentStart {payment:CustomerServicePayment;parameters:WechatPaymentParameters|null}
export interface AlipayBinding {appId:string;sellerId:string;authorizationHash:string}
export interface AlipayObservation extends PaymentObservation {mode:'alipay';alipay:AlipayBinding & {outTradeNo:string};paidAt?:string;qrCode?:string;providerState?:string;notCreated?:boolean}
