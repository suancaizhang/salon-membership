import { createPostgres } from './postgres-runtime';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { config } from 'dotenv';

export async function startLocalPostgres() {
  config({ quiet: true });
  const password = process.env.LOCAL_POSTGRES_PASSWORD;
  if (!password || password.length < 24) throw new Error('请先执行 pnpm setup:local，生成本地数据库密码。');
  const dir = resolve('.local/postgres');
  const pg = await createPostgres({ databaseDir: dir, password, port: 55432 });
  if (!existsSync(resolve(dir, 'PG_VERSION'))) await pg.initialise();
  await pg.start();
  return pg;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const pg = await startLocalPostgres();
  console.log('PostgreSQL 18 已启动于 127.0.0.1:55432，Ctrl+C 停止，数据保留在 .local/postgres。');
  const stop = async () => { await pg.stop(); process.exit(0); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  setInterval(() => {}, 60000);
}

