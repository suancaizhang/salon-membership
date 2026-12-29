import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'salon-hooks-'));
  onTestFinished(() => {
    if (realpathSync(root) === root) rmSync(root, { recursive: true, maxRetries: 3 });
  });
  const cwd = join(root, 'checkout');
  const remote = join(root, 'remote.git');
  mkdirSync(cwd);
  const env = {
    ...process.env, HUSKY: '1', XDG_CONFIG_HOME: root, GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(root, 'gitconfig'), GIT_TERMINAL_PROMPT: '0',
  };
  const run = (args: string[], success = true) => {
    const result = spawnSync('git', ['-c', 'user.name=Hook test', '-c', 'user.email=test@localhost',
      '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { cwd, env, encoding: 'utf8' });
    const output = result.stdout + result.stderr;
    expect(result.status, output).toBe(success ? 0 : 1);
    return output;
  };
  function write(file: string, source: string) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), source);
  }
  run(['init', '-q']);
  run(['init', '-q', '--bare', remote]);
  run(['remote', 'add', 'origin', remote]);
  for (const file of ['.husky/pre-commit', '.husky/pre-push', 'scripts/check-push.mjs',
    'eslint.config.js', 'scripts/workspace-boundaries.js', 'package.json', 'packages/contracts/package.json']) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    copyFileSync(file, join(cwd, file));
  }
  write('.gitignore', 'node_modules\n.local\n');
  write('tsconfig.json', JSON.stringify({
    compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', strict: true, types: [], skipLibCheck: true },
  }));
  write('packages/contracts/src/index.ts', 'export const amount = 1;\n');
  write('total.ts', "import {amount} from '@salon/contracts'; export const total: number = amount;\n");
  write('marketing/视频 入口.cjs', 'console.log(1);\n');
  run(['add', '.']);
  run(['commit', '-qm', 'baseline']);
  run(['push', '-q', 'origin', 'HEAD:refs/heads/main']);
  symlinkSync(resolve('node_modules'), join(cwd, 'node_modules'), 'junction');
  execFileSync(process.execPath, ['node_modules/husky/bin.js'], { cwd, env });
  expect(run(['config', '--local', '--get', 'core.hooksPath']).trim()).toBe('.husky/_');
  return { run, write, read: (file: string) => readFileSync(join(cwd, file), 'utf8') };
}

it('提交只修复暂存部分，阻止未定义变量并保留未暂存的修改', () => {
  const { run, write, read } = fixture();
  const file = 'marketing/视频 入口.cjs';
  write(file, 'const ROOT = 1; show();\n');
  run(['add', file]);
  const error = run(['commit', '-qm', 'invalid'], false);
  expect(error).toContain('no-undef');
  expect(error).toContain('no-unused-vars');
  const staged = 'if (!!process.env.CI) require("node:fs");\n\n\n\n\nconsole.log(1);\n';
  write(file, staged);
  run(['add', file]);
  write(file, staged + 'show();\n');
  run(['commit', '-qm', 'fix staged lines']);
  const fixed = staged.replace('!!', '');
  expect(run(['show', 'HEAD:' + file])).toBe(fixed);
  expect(read(file)).toBe(fixed + 'show();\n');
  expect(run(['stash', 'list'])).toBe('');
}, 60000);

it('推送检查实际提交，拦住被后续修复掩盖的跨包类型错误', () => {
  const { run, write } = fixture();
  const push = ['push', 'origin', 'HEAD:refs/heads/main'];
  const file = 'packages/contracts/src/index.ts';
  write(file, 'export const amount = 2;\n');
  run(['commit', '-qam', 'valid']);
  write(file, 'export const amount = "invalid";\n');
  run(push);
  run(['commit', '-qam', 'invalid type']);
  const broken = run(['rev-parse', '--short=12', 'HEAD']).trim();
  write(file, 'export const amount = 3;\n');
  run(['commit', '-qam', 'later fix']);
  const error = run(push, false);
  expect(error).toContain(broken);
  expect(error).toContain('TS2322');
  expect(run(['status', '--porcelain'])).toBe('');
}, 90000);
