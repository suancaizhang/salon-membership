import type {PurchaseVoucher} from './purchases';
import type {PrepayReservation} from './topups';
export function formatTopupReceipt(r:PrepayReservation):string;
export function formatPurchaseVoucher(purchase:PurchaseVoucher):string;
