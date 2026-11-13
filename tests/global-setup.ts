import { createPostgres } from '../scripts/postgres-runtime';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { Pool } from 'pg';
import { migrate } from '../packages/db/src/migrate';
import { createServer } from 'node:net';

export default async function setup() {
  const databaseDir = resolve('.local', `test-pg-${Date.now()}`);
  await mkdir(databaseDir, { recursive: true });
  const password = randomBytes(24).toString('hex');
  const probe = createServer();
  await new Promise<void>(done => probe.listen(0, '127.0.0.1', done));
  const address = probe.address();
  if (!address || typeof address === 'string') throw new Error('Cannot allocate test database port');
  const port = address.port;
  await new Promise<void>((done, reject) => probe.close(error => error ? reject(error) : done()));
  const postgres = await createPostgres({ databaseDir, password, port });
  await postgres.initialise();
  await postgres.start();
  const adminUrl = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
  const pool = new Pool({ connectionString: adminUrl });
  await pool.query(`CREATE ROLE salon_runtime LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS`);
  await pool.end();
  await migrate(adminUrl);
  await migrate(adminUrl);
  process.env.TEST_ADMIN_DATABASE_URL = adminUrl;
  process.env.TEST_DATABASE_DIR = databaseDir;
  process.env.TEST_DATABASE_URL = `postgresql://salon_runtime:${password}@127.0.0.1:${port}/postgres`;
  return async () => { await postgres.stop(); };
}

