import { config } from 'dotenv';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { provisionAdmin } from '../packages/business/src/provision-admin';

config({ quiet: true });
if (process.env.NODE_ENV !== 'development') throw new Error('此命令仅用于本地开发环境');
if (!process.env.MIGRATION_DATABASE_URL) throw new Error('请先配置本地数据库并执行迁移');
await mkdir('.local', { recursive: true });
const path = '.local/support-account.json';
let account: { email: string; password: string };
try { account = JSON.parse(await readFile(path, 'utf8')); }
catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  account = { email: 'support@salon.local', password: randomBytes(24).toString('base64url') };
  const pool = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  try {
    if ((await pool.query('SELECT user_id FROM platform_accounts WHERE email=$1', [account.email])).rows.length) throw new Error('客服账号已存在但本地凭据缺失；不会自动重置已有密码');
  } finally { await pool.end(); }
  await writeFile(path, JSON.stringify(account, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}
await provisionAdmin(process.env.MIGRATION_DATABASE_URL, account.email, account.password, 'support');
console.log('本地客服账号已准备完成。账号与随机密码保存在 .local/support-account.json，不在终端输出。');
