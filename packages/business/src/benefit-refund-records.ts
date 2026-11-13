import {sql} from 'drizzle-orm';
import type {Transaction} from '@salon/db';
import type {BenefitRefundSnapshot,BenefitRefundList} from '@salon/contracts';
export async function readBenefitRefunds(tx:Transaction,s:string,receipt?:string,id?:string):Promise<BenefitRefundList>{
 const rows=(await tx.execute<{id:string;snapshot:BenefitRefundSnapshot;snapshot_hash:string;created_at:string;outcome:'completed'|'cancelled'|null;completed_at:string|null;reason:string|null}>(sql`SELECT f.*,r.outcome,r.completed_at,r.reason FROM benefit_refund_requests f LEFT JOIN benefit_refund_results r ON r.store_id=f.store_id AND r.id=f.id WHERE f.store_id=${s} AND (${receipt??null}::uuid IS NULL OR f.receipt_id=${receipt??null}::uuid) AND (${id??null}::uuid IS NULL OR f.id=${id??null}::uuid) ORDER BY f.created_at DESC,f.id DESC LIMIT 101`)).rows;
 return {items:rows.slice(0,100).map(r=>({id:r.id,number:'QY-'+r.id.toUpperCase(),storeId:s,snapshot:r.snapshot,snapshotHash:r.snapshot_hash,createdAt:new Date(r.created_at).toISOString(),status:r.outcome||'pending',result:r.completed_at?{completedAt:new Date(r.completed_at).toISOString(),reason:r.reason!}:null})),limit:100,hasMore:rows.length>100};
}
