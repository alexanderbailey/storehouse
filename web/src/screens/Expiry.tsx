import { useState } from 'react';
import { addDays, dayMonth, period, today, year } from '../dates';
import type { Sticker } from '../rules';
import { Opt, Sheet, type Item } from '../ui';
import { Tile } from './Sticker';

type Range = { from: string; to: string };
/** Worked out each time, so "next 30 days" still means that tomorrow. */
const SOON: Record<string, () => Range> = {
  Expired: () => ({ from: '', to: addDays(today(), -1) }),
  'Next 30 days': () => ({ from: today(), to: addDays(today(), 30) }),
  'Next 3 months': () => ({ from: today(), to: addDays(today(), 92) }),
  'Next 12 months': () => ({ from: today(), to: addDays(today(), 365) }),
};
const OTHER: Record<string, (b: Item) => boolean> = {
  Frozen: (b) => !!b.frozen_on,
  'Sealed at home': (b) => !!b.sealed_on,
  'No date': (b) => b.date_state === 'none',
};

/** The filter is one of the names above, or dates as `from..to`, where either can be left out. */
const rangeOf = (v: string): Range => {
  const [from = '', to = ''] = v.includes('..') ? v.split('..') : [];
  return SOON[v]?.() ?? { from, to };
};
const asValue = ({ from, to }: Range) => (from || to ? `${from}..${to}` : '');

export function expires(b: Item, v: string) {
  if (OTHER[v]) return OTHER[v](b);
  const { from, to } = rangeOf(v);
  return !!b.expiry && (!from || b.expiry >= from) && (!to || b.expiry <= to);
}

export function expiryLabel(v: string) {
  if (!v.includes('..')) return v;
  const { from, to } = rangeOf(v);
  if (from && to) return period(from, to);
  return from ? `From ${dayMonth(from)} ${year(from)}` : `Up to ${dayMonth(to)} ${year(to)}`;
}

/** Nothing here looks at stickers. The colours are only a quick way to fill in the dates they stand for. */
export function Expiry({ value, colours, jars, count, onPick, onClose }: { value: string; colours: Sticker[]; jars: boolean; count: (v: string) => number; onPick: (v: string) => void; onClose: () => void }) {
  const [v, setV] = useState(value);
  const range = rangeOf(v);
  const backwards = !!range.from && !!range.to && range.from > range.to;
  const n = count(v);
  return (
    <Sheet title="Expiry" onClose={onClose}>
      <div className="g2">
        {[...Object.keys(SOON), ...Object.keys(OTHER)].filter((name) => jars || name !== 'Sealed at home').map((name) => (
          <Opt key={name} className="mid" on={v === name} onClick={() => setV(name)}>
            {name}
          </Opt>
        ))}
      </div>
      {colours.length > 0 && (
        <div className="stack" role="group" aria-label="Or the dates for a colour">
          <b style={{ fontWeight: 600, marginTop: 8 }}>Or the dates for a colour</b>
          <div className="g4">
            {colours.map((s) => (
              <Tile key={s.start} sticker={s} on={v === asValue({ from: s.start, to: s.end })} onClick={() => setV(asValue({ from: s.start, to: s.end }))}>
                {period(s.start, s.end).replace(/\b\d\d(\d\d)\b/g, '$1')}
              </Tile>
            ))}
          </div>
        </div>
      )}
      <div className="g2" style={{ marginTop: 8 }}>
        <label className="fld">
          From
          <input type="date" min="2000-01-01" max="2099-12-31" value={range.from} onChange={(e) => setV(asValue({ ...range, from: e.target.value }))} />
        </label>
        <label className="fld">
          To
          <input type="date" min="2000-01-01" max="2099-12-31" value={range.to} onChange={(e) => setV(asValue({ ...range, to: e.target.value }))} />
        </label>
      </div>
      <p className="mut" style={{ fontSize: 17 }} role="status">
        {backwards ? 'From is later than To.' : 'Leave either one empty for no limit.'}
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 8 }}>
        <button type="button" className="b b2" onClick={() => onPick('')}>
          Clear
        </button>
        <button type="button" className="b b1" disabled={backwards} onClick={() => onPick(v)}>
          Show {n} {n === 1 ? 'item' : 'items'}
        </button>
      </div>
    </Sheet>
  );
}
