import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTestDatabase } from '../scripts/test-database-cleanup';
import setup from './global-setup';

const runtime = vi.hoisted(() => ({ initialise: vi.fn(), start: vi.fn(), stop: vi.fn() }));
vi.mock('../scripts/postgres-runtime', () => ({ createPostgres: async () => runtime }));
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); vi.resetAllMocks(); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'salon-cleanup-test-'));
  roots.push(root);
  const target = join(root, 'test-pg-123-abc');
  await mkdir(target);
  return { root, target };
}

describe('test database cleanup boundaries', () => {
  it('removes stopped test data, preserves development data, and is repeatable', async () => {
    const { root, target } = await fixture();
    await mkdir(join(root, 'postgres'));
    await writeFile(join(root, 'postgres', 'keep'), 'development');
    await writeFile(join(target, 'PG_VERSION'), '18');
    await removeTestDatabase(target, root);
    await removeTestDatabase(target, root);
    expect(await readFile(join(root, 'postgres', 'keep'), 'utf8')).toBe('development');
    await expect(removeTestDatabase(join(root, 'postgres'), root)).rejects.toThrow('outside');
    await expect(removeTestDatabase(join(root, 'test-pg-123', 'nested'), root)).rejects.toThrow('outside');
  });
  it('refuses a PID file and leaves all files intact', async () => {
    const { root, target } = await fixture();
    await writeFile(join(target, 'postmaster.pid'), '123');
    await expect(removeTestDatabase(target, root)).rejects.toThrow('PID');
    expect(await readFile(join(target, 'postmaster.pid'), 'utf8')).toBe('123');
  });
  it('refuses directory junctions both at the target and inside it', async () => {
    const { root, target } = await fixture();
    const dev = join(root, 'postgres');
    await mkdir(dev);
    await writeFile(join(dev, 'keep'), 'development');
    await symlink(dev, join(root, 'test-pg-456'), 'junction');
    await expect(removeTestDatabase(join(root, 'test-pg-456'), root)).rejects.toThrow('redirected');
    await symlink(dev, join(target, 'linked'), 'junction');
    await expect(removeTestDatabase(target, root)).rejects.toThrow('links');
    expect(await readFile(join(dev, 'keep'), 'utf8')).toBe('development');
  });
  it('stops and removes an incompletely initialized cluster when setup fails', async () => {
    const root = resolve('.local');
    const before = (await readdir(root)).filter(name => name.startsWith('test-pg-')).sort();
    runtime.initialise.mockRejectedValueOnce(new Error('injected init failure'));
    await expect(setup()).rejects.toThrow('injected init failure');
    expect(runtime.stop).toHaveBeenCalledOnce();
    expect((await readdir(root)).filter(name => name.startsWith('test-pg-')).sort()).toEqual(before);
  });
  it('preserves the cluster if stopping fails', async () => {
    const root = resolve('.local');
    const before = new Set(await readdir(root));
    runtime.initialise.mockRejectedValueOnce(new Error('injected init failure'));
    runtime.stop.mockRejectedValueOnce(new Error('injected stop failure'));
    await expect(setup()).rejects.toThrow('setup and cleanup failed');
    const retained = (await readdir(root)).filter(name => !before.has(name) && name.startsWith('test-pg-'));
    try { expect(retained).toHaveLength(1); }
    finally { for (const name of retained) await removeTestDatabase(join(root, name)); }
  });
});
