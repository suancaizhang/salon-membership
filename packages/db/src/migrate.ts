import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Pool } from 'pg';

export async function migrate(url: string, dir = resolve('packages/db/migrations')) {
  const pool = new Pool({ connectionString: url });
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(91421001)');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    for (const name of (await readdir(dir)).filter(n => n.endsWith('.sql')).sort()) {
      const source = await readFile(resolve(dir, name), 'utf8');
      const checksum = createHash('sha256').update(source).digest('hex');
      const existing = await client.query<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE name = $1', [name]);
      if (existing.rows.length) {
        if (existing.rows[0].checksum !== checksum) throw new Error(`已执行迁移被修改：${name}`);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(source);
        await client.query('INSERT INTO schema_migrations(name, checksum) VALUES($1, $2)', [name, checksum]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(91421001)');
    client.release();
    await pool.end();
  }
}

