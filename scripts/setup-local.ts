import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { writeFile, mkdir } from 'node:fs/promises';
import { config } from 'dotenv';
import { Pool } from 'pg';
import { startLocalPostgres } from './local-postgres';
import { migrate } from '../packages/db/src/migrate';
import { provisionAdmin } from '../packages/business/src/provision-admin';

if (!existsSync('.env')) {
  const dbPassword = randomBytes(24).toString('hex');
  const adminPassword = randomBytes(20).toString('base64url');
  const env = [
    'NODE_ENV=development', 'HOST=127.0.0.1', 'PORT=3100', 'ADMIN_ORIGIN=http://127.0.0.1:5173',
    `DATABASE_URL=postgresql://salon_runtime:${dbPassword}@127.0.0.1:55432/salon`,
    `MIGRATION_DATABASE_URL=postgresql://postgres:${dbPassword}@127.0.0.1:55432/salon`,
    `LOCAL_POSTGRES_PASSWORD=${dbPassword}`, 'ADMIN_EMAIL=admin@salon.local', `ADMIN_PASSWORD=${adminPassword}`,
    `DATA_ENCRYPTION_KEY=${randomBytes(32).toString('hex')}`, 'WECHAT_LOGIN_MODE=development', 'PAYMENT_MODE=simulation',
    'WECHAT_MERCHANT_APP_ID=', 'WECHAT_MERCHANT_APP_SECRET=', 'WECHAT_CUSTOMER_APP_ID=', 'WECHAT_CUSTOMER_APP_SECRET=', 'ALIPAY_CONFIG_FILE=', 'WECHAT_PAY_CONFIG_FILE=',
    'TARO_APP_API_BASE_URL=http://127.0.0.1:3100/api', 'TARO_APP_DEV_LOGIN=true', 'TARO_CUSTOMER_APP_ID=', '',
  ].join('\n');
  await writeFile('.env', env, { flag: 'wx', mode: 0o600 });
}
config({ quiet: true });
const password = process.env.LOCAL_POSTGRES_PASSWORD!;
if (!/^[a-f0-9]{48}$/.test(password)) throw new Error('本地数据库密码格式不符，请使用 setup:local 生成的配置。');
const pg = await startLocalPostgres();
try {
  const root = new Pool({ connectionString: `postgresql://postgres:${password}@127.0.0.1:55432/postgres` });
  try {
    if (!(await root.query("SELECT 1 FROM pg_roles WHERE rolname='salon_runtime'")).rows.length) {
      await root.query(`CREATE ROLE salon_runtime LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS`);
    }
    if (!(await root.query("SELECT 1 FROM pg_database WHERE datname='salon'")).rows.length) await root.query('CREATE DATABASE salon');
  } finally { await root.end(); }
  await migrate(process.env.MIGRATION_DATABASE_URL!);
  await provisionAdmin(process.env.MIGRATION_DATABASE_URL!, process.env.ADMIN_EMAIL!, process.env.ADMIN_PASSWORD!);
  await mkdir('.local', { recursive: true });
  await writeFile('.local/README.txt', '开发凭据保存在项目根目录 .env，仅用于本地。请勿提交或截图分享该文件。\n');
  console.log('本地数据库、迁移和运营账号准备完成。登录账号及随机密码见 .env 的 ADMIN_EMAIL / ADMIN_PASSWORD。执行 pnpm dev 启动。');
} finally { await pg.stop(); }

