import { expect, test } from 'vitest';
import type { StockEvent } from './db';
import { byMonth, uses } from './usage';

const day = (d: string) => new Date(`${d}T12:00:00`).getTime();
let id = 0;
const event = (batch_id: string, delta: number, reason: StockEvent['reason'], on: string): StockEvent => ({ id: String(id++), batch_id, delta, reason, at: day(on) + id, by: 'Rowan' });

test('an undo takes back the latest from the same entry', () => {
  const all = [event('a', -1, 'used', '2026-12-01'), event('a', -1, 'used', '2026-12-02'), event('b', -1, 'used', '2026-12-02'), event('a', 1, 'undone', '2026-12-02')];
  expect(uses(all).map((u) => [u.batch_id, u.n, u.at])).toEqual([['b', 1, all[2]!.at], ['a', 1, all[0]!.at]]);
  expect(uses([event('a', -3, 'thrown', '2026-12-01'), event('a', 3, 'undone', '2026-12-01')])).toEqual([]);
});
test('adds up each product by month, from every entry it has', () => {
  const beans = { id: 'beans' };
  const all = [event('a', -1, 'used', '2026-11-30'), event('a', -2, 'used', '2026-12-01'), event('b', -1, 'used', '2026-12-05'), event('b', -1, 'thrown', '2026-12-06'), event('gone', -1, 'used', '2026-12-07')];
  const months = byMonth(uses(all), (b) => (b === 'gone' ? undefined : beans));
  expect(months.map((m) => m.lines.map((l) => `${l.reason} ${l.n}`))).toEqual([['thrown 1', 'used 3'], ['used 1']]);
});
