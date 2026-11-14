import type {MixedSettlement,SupplementMethod} from './mixed';
export const supplementNames:Record<SupplementMethod,string>;
export const mixedStateNames:Record<MixedSettlement['state'],string>;
export function formatMixed(value:MixedSettlement):string;
