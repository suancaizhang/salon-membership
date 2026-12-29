import { ESLint } from 'eslint';
import { expect, it } from 'vitest';

const eslint = new ESLint();
async function violations(filePath: string, code: string) {
  const [result] = await eslint.lintText(code, { filePath });
  expect(result.fatalErrorCount).toBe(0);
  return result.messages.filter(m => m.ruleId === 'salon/boundaries');
}

it.each([
  ['apps/customer-mini/src/a.ts', "import type { Database } from '@salon/db'"],
  ['apps/shared-web/a.ts', "export * from '../../packages/business/src/crypto'"],
  ['apps/owner-web/src/a.ts', "const secret = process.env.DATA_ENCRYPTION_KEY"],
  ['apps/merchant-mini/src/a.ts', "import('node:crypto')"],
  ['apps/admin-web/src/a.ts', "import('@salon/business')"],
  ['apps/api/src/controller.ts', "import { sql } from 'drizzle-orm'"],
  ['packages/contracts/src/a.ts', "export type X = import('@salon/business').BusinessError"],
  ['packages/contracts/src/a.ts', 'interface Charge { amountFen: number | null }'],
  ['packages/db/src/a.ts', "export * from '@salon/business'"],
  ['packages/business/src/a.ts', "import { Controller } from '@nestjs/common'"],
  ['packages/business/src/a.ts', 'withPrincipal(db, actor, tx => this.options.db.transaction(run))'],
  ['packages/business/src/a.ts', 'db.transaction(tx => withPrincipal(db, actor, run))'],
])('阻止越界依赖或非字符串分值 %s %s', async (file, code) => {
  expect(await violations(file, code)).toHaveLength(1);
});

it('允许契约、共享展示组件及精确的金额字符串', async () => {
  expect(await violations('apps/admin-web/src/a.ts', "import '@salon/contracts/voucher'; import '../../shared-web/theme'")).toEqual([]);
  expect(await violations('packages/contracts/src/a.ts', "interface Price { amountFen: string | null; zeroFen: '0' }")).toEqual([]);
  expect(await violations('packages/business/src/a.ts', 'withPrincipal(db, actor, tx => tx.transaction(savepoint))')).toEqual([]);
});
