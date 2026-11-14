import type {PurchaseVoucher} from './purchases';
import type {PrepayReservation} from './topups';
import type {StoredValuePlan} from './stored-value';
export function formatStoredValue(p:StoredValuePlan):string;
export function formatPunchCard(p:StoredValuePlan):string;
export function formatTopupReceipt(r:PrepayReservation):string;
export function formatPurchaseVoucher(purchase:PurchaseVoucher):string;

export function formatBenefitRefund(value: import('./benefit-refunds').BenefitRefund): string;

export function formatCardReturn(value: import('./card-returns').CardReturn): string;
export function cardReturnStatusLabel(status: string): string;
