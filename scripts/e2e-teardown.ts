import { readFile, realpath, unlink } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { removeTestDatabase, testDatabasePath } from './test-database-cleanup';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export default async function teardown() {
  let directory: string;
  let shutdownToken: string;
  try { const metadata = JSON.parse(await readFile('.local/e2e-database.json', 'utf8')); directory = metadata.directory; shutdownToken = metadata.shutdownToken; }
  catch { return; }
  const target = await testDatabasePath(directory);
  const finish = async () => {
    await removeTestDatabase(target);
    // Do not erase metadata belonging to a newer run.
    try {
      const current = JSON.parse(await readFile('.local/e2e-database.json', 'utf8'));
      if (current.directory === directory && current.shutdownToken === shutdownToken) await unlink('.local/e2e-database.json');
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  };
  if (shutdownToken) {
    try {
      const response = await fetch('http://127.0.0.1:3110/__test_shutdown', { method: 'POST', headers: { 'x-test-shutdown': shutdownToken }, signal: AbortSignal.timeout(15000) });
      if (response.ok) { await finish(); return; }
    } catch { /* Stop the owned test cluster below if the fixture process died. */ }
  }
  let dataPath: string;
  try { dataPath = (await readFile(join(target, 'postmaster.pid'), 'utf8')).split('\n')[1].trim(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    await finish(); return;
  }
  if ((await realpath(dataPath)).toLowerCase() !== target.toLowerCase()) throw new Error('Test database path mismatch');
  let pgctl: string;
  if (process.platform === 'win32') pgctl = join(dirname(dirname(dataPath)), 'node_modules/@embedded-postgres/windows-x64/native/bin/pg_ctl.exe');
  else { const packageName = `@embedded-postgres/${process.platform}-${process.arch}`; pgctl = (await import(packageName)).pg_ctl; }
  await promisify(execFile)(pgctl, ['-D', dataPath, '-m', 'fast', '-w', '-t', '10', 'stop'], { windowsHide: true, timeout: 15000 });
  await finish();
}

