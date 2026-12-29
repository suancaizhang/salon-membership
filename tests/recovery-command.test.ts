import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { commandUsage, recoveryCommand } from '../scripts/recovery-command';

it('补查必须明确指定门店与原业务编号，放行不接受额外参数', () => {
  for (const name of ['query-payment', 'query-refund']) {
    const ids = [randomUUID(), randomUUID()];
    expect(recoveryCommand([name, ...ids])).toEqual({ action: name, args: ids });
    expect(() => recoveryCommand([name, ids[0]])).toThrow('RECOVERY_ARGUMENTS_INVALID');
    expect(() => recoveryCommand([name, ids[0], 'new'])).toThrow('RECOVERY_ARGUMENTS_INVALID');
  }
  expect(() => recoveryCommand(['release', '--force'])).toThrow('RECOVERY_ARGUMENTS_INVALID');
  expect(() => recoveryCommand(['attest'])).toThrow('RECOVERY_ARGUMENTS_INVALID');
  expect(() => recoveryCommand(['constructor'])).toThrow('RECOVERY_COMMAND_INVALID');
});

it('备份和恢复可以从环境变量读取路径，核验文件必须显式指定', () => {
  for (const name of ['backup', 'witness', 'restore']) {
    expect(recoveryCommand([name]).args).toEqual([]);
    expect(recoveryCommand([name, 'file']).args).toEqual(['file']);
  }
  expect(recoveryCommand(['attest', 'review.json']).args).toEqual(['review.json']);
  expect(commandUsage).toContain('pnpm recovery status');
});
