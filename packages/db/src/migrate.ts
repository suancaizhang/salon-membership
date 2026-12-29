import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Pool } from 'pg';

export function checkMigrationHistory(files: string[], applied: string[]) {
  for (const [index, file] of files.entries()) {
    const number = String(index + 1).padStart(4, '0');
    if (!file.startsWith(number + '_')) throw new Error(`迁移编号重复或不连续：期望 ${number}，实际 ${file}`);
  }
  for (const [index, name] of applied.entries()) {
    if (files[index] !== name) throw new Error(`已执行迁移丢失或顺序改变：${name}`);
  }
}

export async function migrate(url: string, dir = resolve('packages/db/migrations')) {
  const pool = new Pool({ connectionString: url });
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(91421001)');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    const files = (await readdir(dir)).filter(n => n.endsWith('.sql')).sort();
    const history = await client.query<{ name: string; checksum: string }>('SELECT name, checksum FROM schema_migrations ORDER BY name COLLATE "C"');
    checkMigrationHistory(files, history.rows.map(row => row.name));
    for (const [index, name] of files.entries()) {
      const source = await readFile(resolve(dir, name), 'utf8');
      const checksum = createHash('sha256').update(source).digest('hex');
      const existing = history.rows[index];
      if (existing) {
        if (existing.checksum !== checksum) throw new Error(`已执行迁移被修改：${name}`);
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

