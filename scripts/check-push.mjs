import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';

const remote = process.argv[2];
const commits = new Set();
for (const line of readFileSync(0, 'utf8').split(/\r?\n/)) {
  if (!line) continue;
  const [, head, , base] = line.split(' ');
  if (/^0+$/.test(head)) continue; // Deleting a ref.
  const range = /^0+$/.test(base)
    ? [head, '--not', `--remotes=${remote}`]
    : [`${base}..${head}`];
  const revisions = execFileSync('git', ['rev-list', '--reverse', '--topo-order', ...range, '--'], { encoding: 'utf8' });
  for (const id of revisions.trim().split(/\s+/)) if (id) commits.add(id);
}

function check(id) {
  // An independent index leaves staged and unstaged user changes untouched.
  const local = join(realpathSync('.'), '.local');
  mkdirSync(local, { recursive: true });
  if (realpathSync(local) !== local) throw new Error('快照目录不能重定向');
  const dir = mkdtempSync(join(local, 'pre-push-'));
  const cwd = join(dir, 'tree');
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
    execFileSync('git', ['read-tree', id], { env });
    execFileSync('git', ['checkout-index', '--all', '--prefix=' + cwd.replaceAll('\\', '/') + '/'], { env });

    // Reuse the installed tools, but resolve workspace imports inside this commit.
    const scope = join(cwd, 'node_modules', '@salon');
    mkdirSync(scope, { recursive: true });
    for (const entry of readdirSync(join(cwd, 'packages'), { withFileTypes: true })) {
      if (entry.isDirectory()) {
        symlinkSync(join(cwd, 'packages', entry.name), join(scope, entry.name), 'junction');
      }
    }
    const options = { cwd, stdio: ['ignore', 'inherit', 'inherit'] };
    execFileSync(process.execPath, [resolve('node_modules/eslint/bin/eslint.js'), '.'], options);
    execFileSync(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '--noEmit'], options);
  } finally {
    if (realpathSync(dir) === dir) rmSync(dir, { recursive: true, maxRetries: 3 });
  }
}

for (const id of commits) {
  console.log('pre-push', id.slice(0, 12));
  try {
    check(id);
  } catch (error) {
    console.error(`提交 ${id.slice(0, 12)} 未通过推送检查。`, error.message);
    process.exitCode = 1;
    break;
  }
}
