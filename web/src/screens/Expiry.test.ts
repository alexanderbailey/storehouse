import { beforeEach, expect, test, vi } from 'vitest';
import type { Item } from '../ui';
import { expires, expiryLabel } from './Expiry';

beforeEach(() => void vi.useFakeTimers({ now: new Date('2026-12-22T10:00:00') }));
const has = (expiry: string | null, v: string) => expires({ expiry, date_state: expiry ? 'set' : 'none' } as Item, v);

test('dates count from both ends, and either can be left out', () => {
  const v = '2027-01-01..2027-06-30';
  expect(['2026-12-31', '2027-01-01', '2027-06-30', '2027-07-01', null].map((d) => has(d, v))).toEqual([false, true, true, false, false]);
  expect([has('2040-01-01', '2028-01-01..'), has('2027-12-31', '2028-01-01..')]).toEqual([true, false]);
  expect([has('2020-01-01', '..2026-12-31'), has(null, '..2026-12-31')]).toEqual([true, false]);
});
test('the quick choices follow today', () => {
  expect([has('2026-12-21', 'Expired'), has('2026-12-22', 'Expired')]).toEqual([true, false]);
  expect([has('2026-12-21', 'Next 30 days'), has('2026-12-22', 'Next 30 days'), has('2027-01-21', 'Next 30 days'), has('2027-01-22', 'Next 30 days')]).toEqual([false, true, true, false]);
  expect([has(null, 'No date'), has('2027-01-01', 'No date')]).toEqual([true, false]);
});
test('the button says which dates', () => {
  expect(expiryLabel('Next 30 days')).toBe('Next 30 days');
  expect(expiryLabel('2027-01-01..2027-06-30')).toMatch(/^Jan.Jun 2027$/);
  expect(expiryLabel('2028-01-01..')).toMatch(/^From .*2028$/);
});
