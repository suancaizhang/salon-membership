import { sql } from 'drizzle-orm';
import { withPrincipal, type Database } from '@salon/db';
import { dailySummaryDay, type DailySummary, type StoreSummary, type OwnerApprovalList } from '@salon/contracts';
import type { Onboarding } from './index';
import { inMerchantStore } from './merchant-store';
import { readDailySummary } from './daily-summary';
import { approvalSummary, type ApprovalRow } from './order-pricing';

interface Options { db: Database; onboarding: Onboarding; now?: () => Date }

export class OwnerManagement {
  constructor(private readonly options: Options) {}

  async listPriceApprovals(token: string, storeId: string): Promise<OwnerApprovalList> {
    return inMerchantStore({ ...this.options, concealStore: true }, token, storeId, true, async tx => {
      const limit = 100;
      const result = await tx.execute<ApprovalRow & { order_id: string }>(sql`
        SELECT * FROM order_approvals WHERE store_id=${storeId}
        ORDER BY created_at DESC,order_id ASC,version DESC LIMIT ${limit + 1}`);
      return { storeId, limit, hasMore: result.rows.length > limit,
        items: result.rows.slice(0, limit).map(row => ({ ...approvalSummary(row), orderId: row.order_id })) };
    });
  }

  async getDailySummary(token: string, storeId: string, rawDay: string): Promise<DailySummary> {
    const day = dailySummaryDay.parse(rawDay);
    return inMerchantStore({ ...this.options, concealStore: true }, token, storeId, true,
      tx => readDailySummary(tx, storeId, day, this.options.now?.() || new Date()));
  }

  async listStores(token: string): Promise<StoreSummary[]> {
    const actor = await this.options.onboarding.authenticate(token, 'merchant');
    return withPrincipal(this.options.db, actor, async tx => {
      const result = await tx.execute<{ id: string; name: string; address: string; status: 'configuration'; created_at: string }>(sql`
        SELECT s.id,s.name,s.address,s.status,s.created_at FROM stores s
        JOIN store_staff a ON a.store_id=s.id AND a.user_id=${actor.userId}
        WHERE a.role='owner' AND a.status='active' ORDER BY s.created_at DESC,s.id`);
      return result.rows.map(row => ({ id: row.id, name: row.name, address: row.address,
        status: row.status, createdAt: new Date(row.created_at).toISOString(), ownerAssigned: true }));
    });
  }
}
