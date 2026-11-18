import { createHash, randomBytes } from 'node:crypto';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdir, lstat, realpath, symlink, writeFile, unlink } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { Pool } from 'pg';

const run = promisify(execFile);

// Windows PostgreSQL's native child processes cannot reliably use a non-ASCII
// install/data path. A junction provides an ASCII pathname without moving data.
export async function postgresBinaries() {
  const project = await realpath(resolve('.'));
  let alias = project;
  let initdb: string;
  let postgres: string;
  let pgctl: string;
  if (process.platform === 'win32') {
    alias = join(tmpdir(), 'salon-pg-' + createHash('sha256').update(project).digest('hex').slice(0, 12));
    try {
      const stat = await lstat(alias);
      if (!stat.isSymbolicLink() || (await realpath(alias)).toLowerCase() !== project.toLowerCase()) throw new Error('PostgreSQL runtime alias points elsewhere');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await symlink(project, alias, 'junction');
    }
    const bin = join(alias, 'node_modules/@embedded-postgres/windows-x64/native/bin');
    initdb = join(bin, 'initdb.exe'); postgres = join(bin, 'postgres.exe'); pgctl = join(bin, 'pg_ctl.exe');
  } else {
    const packageName = `@embedded-postgres/${process.platform}-${process.arch}`;
    const binaries = await import(packageName);
    initdb = binaries.initdb; postgres = binaries.postgres; pgctl = binaries.pg_ctl;
  }
  const backupBin=process.env.PG_BACKUP_BIN || (process.platform==='win32'?join(alias,'.tools/pg-backup/bin'):join(initdb,'..'));
  return {project,alias,initdb,postgres,pgctl,
    pgdump:join(backupBin,process.platform==='win32'?'pg_dump.exe':'pg_dump'),
    pgrestore:join(backupBin,process.platform==='win32'?'pg_restore.exe':'pg_restore')};
}
export async function createPostgres(options: { databaseDir: string; password: string; port: number }) {
  const {project,alias,initdb,postgres,pgctl}=await postgresBinaries();
  const dataRelative = relative(project, resolve(options.databaseDir));
  if (dataRelative.startsWith('..')) throw new Error('Local PostgreSQL data must stay inside this project');
  const dataDir = join(alias, dataRelative);
  let child: ChildProcess | undefined;
  return {
    async initialise() {
      await mkdir(dataDir, { recursive: true });
      const passwordFile = join(tmpdir(), `salon-pg-password-${randomBytes(12).toString('hex')}`);
      await writeFile(passwordFile, options.password, { mode: 0o600 });
      try {
        await run(initdb, ['-D', dataDir, '-U', 'postgres', '--auth=scram-sha-256', `--pwfile=${passwordFile}`, '--encoding=UTF8', '--locale=C'], { windowsHide: true, timeout: 60000, cwd: alias });
      } finally { await unlink(passwordFile); }
    },
    async start() {
      const pool = new Pool({ host: '127.0.0.1', port: options.port, user: 'postgres', password: options.password, database: 'postgres', connectionTimeoutMillis: 300 });
      child = spawn(postgres, ['-D', dataDir, '-h', '127.0.0.1', '-p', String(options.port)], { windowsHide: true, stdio: 'pipe', cwd: alias });
      let output = '';
      let error: Error | undefined;
      child.stderr?.on('data', chunk => { output = (output + chunk.toString()).slice(-3000); });
      child.stdout?.resume();
      child.once('error', value => { error = value; });
      try {
        for (let i = 0; i < 100; i++) {
          if (error || child.exitCode !== null) throw error || new Error(output);
          try { await pool.query('SELECT 1'); return; } catch { await new Promise(r => setTimeout(r, 100)); }
        }
        throw new Error('PostgreSQL startup timed out: ' + output);
      } finally { await pool.end(); }
    },
    async stop() {
      if (!child || child.exitCode !== null) return;
      await run(pgctl, ['-D', dataDir, '-m', 'fast', '-w', 'stop'], { windowsHide: true, timeout: 30000, cwd: alias });
    },
  };
}
