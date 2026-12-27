import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Batch } from './db';
import { afterOpening, change, labelDate, whenFrozen, whenThawed } from './keep';

beforeEach(() => void vi.useFakeTimers({ now: new Date(2026, 11, 23, 12) }));
afterEach(() => void vi.useRealTimers());
const on = '2026-12-23';
const item = (expiry: string | null, expiry_type: Batch['expiry_type'] = 'use_by', more: Partial<Batch> = {}) =>
  ({ id: 'b', product_id: 'p', location: 'Fridge', qty: 1, expiry, expiry_type, date_state: expiry ? 'set' : 'none', sticker: null, date_photo_id: null, ...more }) as Batch;

test('an opened pack goes by whichever date comes first', () => {
  expect(afterOpening(item('2027-01-04'), on, 3)).toEqual({ expiry: '2026-12-26', expiry_type: 'use_by', date_state: 'set', printed: '{"expiry":"2027-01-04","type":"use_by"}' });
  expect(afterOpening(item('2026-12-25'), on, 3)).toEqual({ expiry: '2026-12-25', expiry_type: 'use_by', date_state: 'set', printed: null });
  expect(afterOpening(item('2027-01-04'), on, 0)).toMatchObject({ expiry: '2027-01-04', printed: null });
  expect(afterOpening(item(null, 'best_before'), on, 5)).toMatchObject({ expiry: '2026-12-28', printed: '{"expiry":null,"type":"best_before"}' });
  // A use by that has gone is never made later, but a best before was only about quality.
  expect(afterOpening(item('2026-12-20'), on, 3)).toMatchObject({ expiry: '2026-12-20', printed: null });
  expect(afterOpening(item('2026-12-20', 'best_before'), on, 3)).toMatchObject({ expiry: '2026-12-26', expiry_type: 'use_by' });
});
test('changing the days starts again from the printed date', () => {
  const was = item('2027-01-04', 'best_before');
  const opened = { ...was, ...afterOpening(was, on, 3) };
  expect(labelDate(opened)).toBe('2027-01-04');
  expect(afterOpening(opened, on, 7)).toMatchObject({ expiry: '2026-12-30', printed: opened.printed });
  expect(afterOpening(opened, on, 0)).toEqual({ expiry: '2027-01-04', expiry_type: 'best_before', date_state: 'set', printed: null });
});
test('freezing and defrosting', () => {
  const frozen = { ...item('2026-12-24'), ...whenFrozen(item('2026-12-24'), 3) };
  expect(frozen).toMatchObject({ expiry: '2027-03-23', expiry_type: 'best_before', frozen_on: on, thawed_on: null });
  expect(whenFrozen(item('2026-12-24'), 0)).toMatchObject({ expiry: null, date_state: 'none' });
  const thawed = { ...frozen, ...whenThawed(frozen, 1) };
  expect(thawed).toMatchObject({ expiry: '2026-12-24', expiry_type: 'use_by', frozen_on: null, thawed_on: on });
  expect(labelDate(thawed)).toBe('2026-12-24');
  // Opening it then can't give it longer.
  expect(afterOpening(thawed, on, 5)).toEqual({ expiry: '2026-12-24', expiry_type: 'use_by', date_state: 'set', printed: thawed.printed });
});
test('something homemade has no printed date to go back to', () => {
  const chilli = item('2027-01-12', 'best_before', { frozen_on: '2026-10-12' });
  expect(whenThawed(chilli, 1)).toMatchObject({ expiry: '2026-12-24', printed: '{"expiry":null,"type":"best_before"}', frozen_on: null });
});
test('a home-canned jar keeps for days once open, and remembers its own date', () => {
  const stew = item('2027-10-03', 'best_before', { sealed_on: '2026-10-03' });
  expect(afterOpening(stew, on, 3)).toMatchObject({ expiry: '2026-12-26', expiry_type: 'use_by', printed: '{"expiry":"2027-10-03","type":"best_before"}' });
  expect(afterOpening({ ...stew, expiry: null, date_state: 'none' }, on, 3)).toMatchObject({ expiry: '2026-12-26', printed: '{"expiry":null,"type":"best_before"}' });
});
test('changing part of an entry splits it, and undoing puts everything back', () => {
  const six = item('2026-12-24', 'use_by', { qty: 6, sticker: 's' });
  const some = change(six, 2, whenFrozen(six, 3), 'new');
  expect(some.todo).toMatchObject([{ target: 'b', delta: -2, reason: 'moved' }, { kind: 'batch_add', reason: 'moved', batch: { id: 'new', qty: 2, sticker: 's', location: 'Fridge', frozen_on: on } }]);
  expect(some.back).toMatchObject([{ target: 'new', delta: -2 }, { target: 'b', delta: 2 }]);
  const all = change(six, 6, whenFrozen(six, 3), 'new');
  expect(all.todo).toHaveLength(1);
  expect(all.back).toEqual([{ kind: 'batch_edit', target: 'b', fields: { expiry: '2026-12-24', expiry_type: 'use_by', date_state: 'set', printed: null, frozen_on: null, thawed_on: null } }]);
});
