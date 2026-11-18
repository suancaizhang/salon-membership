import { createPostgres } from '../scripts/postgres-runtime';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { removeTestDatabase } from '../scripts/test-database-cleanup';
import { Pool } from 'pg';
import { migrate } from '../packages/db/src/migrate';
import { createServer } from 'node:net';

export default async function setup() {
  await mkdir(resolve('.local'), { recursive: true });
  const databaseDir = await mkdtemp(resolve('.local', `test-pg-${Date.now()}-`));
  let postgres: Awaited<ReturnType<typeof createPostgres>> | undefined;
  const cleanup = async () => {
    // Never delete the cluster if stopping it fails.
    await postgres?.stop();
    await removeTestDatabase(databaseDir);
  };
  try {
    const password = randomBytes(24).toString('hex');
    const probe = createServer();
    await new Promise<void>(done => probe.listen(0, '127.0.0.1', done));
    const address = probe.address();
    if (!address || typeof address === 'string') throw new Error('Cannot allocate test database port');
    const port = address.port;
    await new Promise<void>((done, reject) => probe.close(error => error ? reject(error) : done()));
    postgres = await createPostgres({ databaseDir, password, port });
    await postgres.initialise();
    await postgres.start();
    const adminUrl = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
    const pool = new Pool({ connectionString: adminUrl });
    try { await pool.query(`CREATE ROLE salon_runtime LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS`); }
    finally { await pool.end(); }
    await migrate(adminUrl);
    await migrate(adminUrl);
    process.env.TEST_ADMIN_DATABASE_URL = adminUrl;
    process.env.TEST_DATABASE_DIR = databaseDir;
    process.env.TEST_DATABASE_URL = `postgresql://salon_runtime:${password}@127.0.0.1:${port}/postgres`;
    return cleanup;
  } catch (error) {
    try { await cleanup(); }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Test database setup and cleanup failed'); }
    throw error;
  }
}

