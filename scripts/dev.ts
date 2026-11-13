import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { startLocalPostgres } from './local-postgres';

const pg = await startLocalPostgres();
const children = [
  spawn(process.execPath, ['--import', 'tsx', 'apps/api/src/main.ts'], { stdio: 'inherit', windowsHide: true }),
  spawn(process.execPath, [resolve('node_modules/vite/bin/vite.js'), '--config', 'apps/admin-web/vite.config.ts'], { stdio: 'inherit', windowsHide: true }),
  spawn(process.execPath, [resolve('node_modules/vite/bin/vite.js'), '--config', 'apps/owner-web/vite.config.ts'], { stdio: 'inherit', windowsHide: true }),
];
let stopping = false;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
  await pg.stop();
  process.exit(code);
}
for (const child of children) { child.once('error', () => void stop(1)); child.once('exit', code => { if (!stopping) void stop(code || 1); }); }
process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
