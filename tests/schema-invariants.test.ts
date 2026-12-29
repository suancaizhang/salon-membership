import { afterAll, expect, it } from 'vitest';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { withPrincipal } from '@salon/db';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { checkMigrationHistory } from '../packages/db/src/migrate';

it('迁移只能在历史末尾追加，拒绝重命名、丢失、重号和跳号', () => {
  const first = ['0001_start.sql'];
  expect(() => checkMigrationHistory([...first, '0002_next.sql'], first)).not.toThrow();
  expect(() => checkMigrationHistory([], first)).toThrow('丢失');
  expect(() => checkMigrationHistory(['0001_new.sql'], first)).toThrow('丢失');
  for (const invalid of ['0001_duplicate.sql', '0003_gap.sql']) {
    expect(() => checkMigrationHistory([...first, invalid], first)).toThrow('编号');
  }
});

const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 1 });
afterAll(() => pool.end());

it('运行账号不拥有门店表，所有门店表强制 RLS，邀请码解析先于门店选择', async () => {
  const { rows } = await pool.query(`
    SELECT c.relname, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
           pg_has_role(c.relowner, 'USAGE') AS owns
    FROM pg_class c
    WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')
      AND (c.relname='stores' OR EXISTS (
        SELECT FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='store_id' AND NOT a.attisdropped))
    ORDER BY 1`);
  expect(rows.map(r => r.relname)).toEqual(expect.arrayContaining(['stores', 'benefit_entries', 'cash_entries', 'daily_reports']));
  expect(rows.filter(r => r.owns)).toEqual([]);
  expect(rows.filter(r => !(r.enabled && r.forced))
    .map(r => r.relname).filter(name => !['owner_invitations', 'staff_invitations'].includes(name))).toEqual([]);
});

it('运行账号不可覆盖或清空收款、权益、核对及审计事实', async () => {
  const { rows } = await pool.query(`
    SELECT c.relname
    FROM pg_class c
    WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')
      AND (c.relname ~ '(_entries|_receipts|_events|_allocations|_facts)$'
        OR c.relname IN ('audit_logs','daily_reports','daily_review_records','reconciliation_bills',
                         'payment_fund_records','subscription_refund_payments','benefit_transfers'))
      AND (has_table_privilege(c.oid, 'DELETE, TRUNCATE') OR has_any_column_privilege(c.oid, 'UPDATE'))`);
  expect(rows).toEqual([]);
});

it('数据库金额为 bigint 分，业务时间戳带时区，门店标识为 UUID', async () => {
  const { rows } = await pool.query(`
    SELECT c.relname, a.attname, a.atttypid::regtype::text AS actual
    FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid
    WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')
      AND a.attnum>0 AND NOT a.attisdropped AND (
        (a.attname ~ '_fen$' AND a.atttypid <> 'bigint'::regtype)
        OR (a.attname ~ '_at$' AND a.atttypid <> 'timestamptz'::regtype)
        OR (a.attname='store_id' AND a.atttypid <> 'uuid'::regtype))`);
  expect(rows).toEqual([]);
});

it('支付配置只引用外部密钥，表中不新增明文密钥字段', async () => {
  const { rows } = await pool.query(`
    SELECT c.relname, a.attname
    FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid
    WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')
      AND a.attnum > 0 AND NOT a.attisdropped
      AND a.attname ~* '(^|_)(private_?key|api_?v3_?key|app_?secret)(_(text|pem|plaintext|raw))?$'`);
  expect(rows).toEqual([]);
});

it.each(['COMMIT','ROLLBACK'])('同一连接 %s 后不残留身份或门店', async end => {
  const actor = { userId: randomUUID(), client: 'platform' as const, platformRole: 'admin' as const };
  const action = withPrincipal(drizzle(pool), actor, async tx => {
    const active = await tx.execute(sql`
      SELECT set_config('app.store_id', gen_random_uuid()::text, true),
             current_setting('app.user_id') AS actor, current_setting('app.platform_admin') AS admin`);
    expect(active.rows[0]).toMatchObject({ actor: actor.userId, admin: 'true' });
    if (end === 'ROLLBACK') throw new Error('rollback fixture');
  });
  if (end === 'ROLLBACK') await expect(action).rejects.toThrow('rollback fixture');
  else await action;
  expect((await pool.query(`
    SELECT nullif(current_setting('app.store_id', true),'') AS store,
           nullif(current_setting('app.user_id', true),'') AS actor,
           nullif(current_setting('app.platform_admin', true),'') AS admin`)).rows)
    .toEqual([{ store: null, actor: null, admin: null }]);
});
