import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { z } from 'zod';
import * as contracts from '@salon/contracts';

const withoutRequestId = new Set([
  'merchantDevelopmentInput', 'searchMembersInput', 'mixedLookupInput', 'lookupStoredValueInput',
  'customerPaymentInput', 'importReviewInput', 'subscriptionPaymentPreviewInput', 'invoiceBuyerInput',
  'transferQuoteInput',
]);

function objects(name: string, schema: unknown): z.ZodObject[] {
  if (schema instanceof z.ZodObject) return [schema];
  if (schema instanceof z.ZodUnion) return schema.options.flatMap(s => objects(name, s));
  throw new Error('未检查的输入契约 ' + name);
}

const inputs = Object.entries(contracts)
  .filter(([name]) => name.endsWith('Input'))
  .flatMap(([name, schema]) => objects(name, schema).map((object, index) => ({ name, index, object })));

it('套餐单笔最多十万分，金额格式错误返回校验失败', () => {
  const price = contracts.publishOfferInput.shape.priceFen;
  for (const value of ['1', '99999', '100000']) expect(price.parse(value)).toBe(value);
  for (const value of ['0', '100001', '1.0', '1e2', '-1', ' 9', '9'.repeat(1000)]) {
    expect(price.safeParse(value).success).toBe(false);
  }
});

it('检查契约包公开的命令和所有联合分支', () => {
  expect(inputs.map(x => x.name)).toEqual(expect.arrayContaining([
    'settleCashInput', 'completeTransferInput', 'reconciliationNoteInput', 'channelRefundCommandInput',
  ]));
});

it.each(inputs)('$name [$index] 拒绝额外字段，写命令要求 UUID，金额使用整数字符串', ({ name, object }) => {
  const result = object.safeParse({ __unexpected: true });
  expect(result.error?.issues.some(i => i.code === 'unrecognized_keys')).toBe(true);
  if (!withoutRequestId.has(name)) {
    const id = object.shape.requestId;
    expect(id, name).toBeDefined();
    const key = randomUUID();
    expect(id.parse(key)).toBe(key);
    for (const value of [undefined, null, '', 'retry', 42]) expect(id.safeParse(value).success).toBe(false);
  }
  for (const [key, field] of Object.entries(object.shape)) {
    if (!key.endsWith('Fen') || !(field instanceof z.ZodType)) continue;
    for (const value of [1, 1.5, '1.0', '1e2', '01', 'NaN']) {
      expect(field.safeParse(value).success, name + '.' + key).toBe(false);
    }
  }
});
