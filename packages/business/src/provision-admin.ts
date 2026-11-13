import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { hashPassword } from './crypto';

// Offline bootstrap command only. Never exposed by the public HTTP application.
export async function provisionAdmin(url: string, email: string, password: string, role: 'admin' | 'support' = 'admin') {
  if (password.length < 16) throw new Error('运营账号密码至少16位');
  const pool = new Pool({ connectionString: url });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const normalized = email.toLowerCase().trim();
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [normalized]);
    const existing = await client.query('SELECT user_id FROM platform_accounts WHERE email = $1', [normalized]);
    if (!existing.rows.length) {
      const userId = randomUUID();
      await client.query('INSERT INTO users(id) VALUES($1)', [userId]);
      await client.query('INSERT INTO platform_accounts(user_id, email, password_hash, role) VALUES($1, $2, $3, $4)', [userId, normalized, await hashPassword(password), role]);
    }
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); await pool.end(); }
}

