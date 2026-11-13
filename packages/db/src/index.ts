import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';

export function connectDatabase(url: string) {
  const pool = new Pool({ connectionString: url, max: 8, connectionTimeoutMillis: 5000 });
  pool.on('error', error => { console.error('Database connection interrupted:', (error as NodeJS.ErrnoException).code || error.name); });
  return { pool, db: drizzle(pool) };
}
export type Database = ReturnType<typeof connectDatabase>['db'];
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export interface Principal { userId: string; client: 'platform' | 'merchant' | 'customer'; platformRole?: 'admin' | 'support' }

// Transaction-local settings never survive release to the connection pool.
export async function withPrincipal<T>(db: Database, actor: Principal, fn: (tx: Transaction) => Promise<T>) {
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT set_config('app.user_id', ${actor.userId}, true),
      set_config('app.client', ${actor.client}, true),
      set_config('app.platform_admin', ${actor.client === 'platform' && actor.platformRole === 'admin' ? 'true' : 'false'}, true),
      set_config('app.store_id', '', true), set_config('app.store_role', '', true), set_config('app.staff_grant_store', '', true),
      set_config('app.case_id', '', true), set_config('app.access_time', '', true)`);
    return fn(tx);
  });
}

