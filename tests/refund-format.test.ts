import { expect, it } from 'vitest';
import { money } from '../apps/owner-web/src/format';

it('跨日退款净额为负数时正确展示分和元', () => {
  expect(money('-1')).toBe('-0.01');
  expect(money('-58')).toBe('-0.58');
  expect(money('-5800')).toBe('-58.00');
  expect(money('0')).toBe('0.00');
});
