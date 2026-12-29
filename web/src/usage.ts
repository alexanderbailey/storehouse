import { monthYear } from './dates';
import type { StockEvent } from './db';

export type Use = { batch_id: string; n: number; reason: StockEvent['reason']; at: number; by: string };

/** What left the stock, without anything that was undone. An undo takes back the latest from the same entry. */
export function uses(events: StockEvent[]): Use[] {
  const by = new Map<string, Use[]>();
  for (const e of [...events].sort((a, b) => a.at - b.at || a.delta - b.delta)) {
    const list = by.get(e.batch_id) ?? [];
    by.set(e.batch_id, list);
    if (e.reason !== 'undone') {
      if (e.delta < 0) list.push({ batch_id: e.batch_id, n: -e.delta, reason: e.reason, at: e.at, by: e.by });
      continue;
    }
    for (let back = e.delta; back > 0 && list.length; ) {
      const last = list.at(-1)!;
      const n = Math.min(back, last.n);
      last.n -= n;
      back -= n;
      if (!last.n) list.pop();
    }
  }
  return [...by.values()].flat().sort((a, b) => b.at - a.at);
}

export type Line<P> = { key: string; product: P; reason: Use['reason']; n: number; uses: Use[] };

/** One line for each product in each month, newest first, with things thrown away kept apart from things used. */
export function byMonth<P extends { id: string }>(all: Use[], productOf: (batch: string) => P | undefined) {
  const months: { title: string; lines: Line<P>[] }[] = [];
  for (const u of all) {
    const product = productOf(u.batch_id);
    if (!product) continue;
    const title = monthYear(u.at);
    if (months.at(-1)?.title !== title) months.push({ title, lines: [] });
    const { lines } = months.at(-1)!;
    const key = `${title} ${product.id} ${u.reason}`;
    let line = lines.find((l) => l.key === key);
    if (!line) lines.push((line = { key, product, reason: u.reason, n: 0, uses: [] }));
    line.n += u.n;
    line.uses.push(u);
  }
  return months;
}
