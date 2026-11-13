import { createHmac } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Transaction } from '@salon/db';
import { BusinessError } from './index';
export function hashMemberIdentity(key: string, value: unknown): string { return createHmac('sha256',Buffer.from(key,'hex')).update(JSON.stringify(value)).digest('hex'); }
export function memberPhoneLookup(key: string, storeId: string, phone: string): string { return hashMemberIdentity(key,{purpose:'member-phone',storeId,phone}); }
export function maskMemberPhone(phone: string): string { return phone.slice(0,3)+'****'+phone.slice(-4); }
export async function assertMemberIdentityAvailable(tx:Transaction,storeId:string,memberId:string,exceptRecoveryId?:string):Promise<void>{
  const holds=await tx.execute(sql`SELECT id FROM member_identity_holds WHERE store_id=${storeId} AND member_id=${memberId} AND released_at IS NULL ${exceptRecoveryId?sql`AND recovery_id<>${exceptRecoveryId}`:sql``}`);
  if(holds.rows.length)throw new BusinessError('MEMBER_IDENTITY_PROTECTED','会员身份争议保护中，请先处理原恢复案件',409);
}
