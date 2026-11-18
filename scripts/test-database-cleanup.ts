import { lstat, readdir, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

// Only disposable, direct children of this project's .local directory qualify.
export async function testDatabasePath(directory: string, root = resolve('.local')) {
  const target = resolve(directory);
  if (dirname(target) !== resolve(root) || !/^test-pg-\d+(?:-[a-zA-Z0-9]+)?$/.test(basename(target))) {
    throw new Error('Refusing to clean a database outside the test workspace');
  }
  if ((await realpath(root)).toLowerCase() !== resolve(root).toLowerCase()) {
    throw new Error('Test workspace must not be redirected');
  }
  try {
    if ((await lstat(target)).isSymbolicLink() || (await realpath(target)).toLowerCase() !== target.toLowerCase()) {
      throw new Error('Test database must not be redirected');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return target;
}

export async function removeTestDatabase(directory: string, root = resolve('.local')) {
  const target = await testDatabasePath(directory, root);
  async function inspect(path: string): Promise<void> {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw new Error('Refusing to clean a test database containing links');
      if (entry.name === 'postmaster.pid') throw new Error('Refusing to clean a database with a server PID file');
      if (entry.isDirectory()) await inspect(join(path, entry.name));
    }
  }
  try { await inspect(target); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
