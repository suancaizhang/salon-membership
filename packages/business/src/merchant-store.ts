import { operationError } from './operations';
import {transferError} from './transfers';
import {exitError} from './exits';
import { sql } from 'drizzle-orm';
import { withPrincipal, type Database, type Principal, type Transaction } from '@salon/db';
import { BusinessError, type Onboarding } from './index';

// Internal shared authorization transaction. Both Modules serialize with T02 revocation.
export async function inMerchantStore<T>(options: { db: Database; onboarding: Onboarding; concealStore?: boolean }, token: string, storeId: string, ownerOnly: boolean,
  fn: (tx: Transaction, actor: Principal, role: 'owner' | 'cashier') => Promise<T>) {
  const actor = await options.onboarding.authenticate(token, 'merchant');
  try { return await withPrincipal(options.db, actor, async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${storeId}, 2))`);
    const staff = await tx.execute<{ role: 'owner' | 'cashier' }>(sql`SELECT role FROM store_staff WHERE store_id=${storeId} AND user_id=${actor.userId} AND status='active'`);
    const role = staff.rows[0]?.role;
    if (!role || (ownerOnly && role !== 'owner')) {
      if (options.concealStore) throw new BusinessError('STORE_NOT_FOUND', '门店不存在或无权访问', 404);
      throw new BusinessError('STORE_FORBIDDEN', '没有此门店的操作权限', 403);
    }
    await tx.execute(sql`SELECT set_config('app.store_id', ${storeId}, true), set_config('app.store_role', ${role}, true)`);
    return fn(tx, actor, role);
  }); } catch(error) { throw exitError(error)||transferError(error)||operationError(error)||error; }
}
