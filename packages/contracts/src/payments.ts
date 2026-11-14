import { z } from 'zod';
export const paymentChannel = z.enum(['wechat','alipay']);
export const paymentPurpose = z.enum(['service','stored_value','punch_card']);
export const simulationScenario = z.enum(['pending','success','failure','timeout_after_success','unreachable','delayed_success','callback_before_response']);
export const configurePaymentInput = z.object({requestId:z.uuid(),channel:paymentChannel,purpose:paymentPurpose,expectedVersion:z.int().min(0),status:z.enum(['disabled','simulation']),merchantReference:z.string().regex(/^SIM-[A-Za-z0-9_-]{1,60}$/),reason:z.string().trim().min(5).max(300),scenario:simulationScenario,delayMs:z.int().min(0).max(60000)}).strict();
export const createPaymentInput = z.object({requestId:z.uuid(),channel:paymentChannel,purpose:z.literal('service'),expectedPricingVersion:z.int().positive(),amountFen:z.string().regex(/^[1-9]\d{0,12}$/),serviceOccurredAt:z.iso.datetime()}).strict();
export const paymentCommandInput=z.object({requestId:z.uuid()}).strict();
export const simulationEventInput=z.object({requestId:z.uuid(),action:z.enum(['success','failure','pending','duplicate','wrong_amount','wrong_merchant','wrong_currency'])}).strict();
export type ConfigurePaymentInput=z.infer<typeof configurePaymentInput>;
export type CreatePaymentInput=z.infer<typeof createPaymentInput>;
export type SimulationEventInput=z.infer<typeof simulationEventInput>;
export type PaymentChannel=z.infer<typeof paymentChannel>;
export type SimulationScenario=z.infer<typeof simulationScenario>;
export interface PaymentCapability {channel:PaymentChannel;purpose:z.infer<typeof paymentPurpose>;version:number;status:'disabled'|'simulation';merchantReference:string;reason:string;scenario:SimulationScenario;delayMs:number}
export interface PaymentAttempt {id:string;storeId:string;orderId:string;channel:PaymentChannel;purpose:'service';mode:'simulation';amountFen:string;pricingVersion:number;merchantReference:string;capabilityVersion:number;state:'created'|'pending'|'unknown'|'failed'|'closed'|'succeeded'|'review';reviewReason:string|null;receiptId:string|null;providerTransactionId:string|null;applied:boolean;createdAt:string;serviceOccurredAt:string}
export interface PaymentObservation {eventId:string;attemptId:string;channel:PaymentChannel;merchantReference:string;amountFen:string;currency:string;state:'pending'|'unknown'|'failed'|'closed'|'succeeded';providerTransactionId:string|null}
