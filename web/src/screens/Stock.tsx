import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { CATEGORIES } from '../add/Add';
import { useOffline } from '../api';
import { dayMonth, daysUntil, period, today } from '../dates';
import { db, stickerOf } from '../db';
import { stickerWindows, type Sticker } from '../rules';
import { Bar, DateCell, Icon, LEFT, nameOf, Nav, StickerPic, useItems, useStickers, useWaiting, type Item } from '../ui';

type Key = 'cat' | 'loc' | 'exp' | 'col' | 'open';
type Filters = Partial<Record<Key, string>>;

const EXPIRY: Record<string, (b: Item) => boolean> = {
  Expired: (b) => !!b.expiry && daysUntil(b.expiry) < 0,
  'Next 30 days': (b) => within(b, 30),
  'Next 3 months': (b) => within(b, 92),
  'Next 12 months': (b) => within(b, 365),
  Frozen: (b) => !!b.frozen_on,
  'No expiry date': (b) => b.date_state === 'none',
};
const within = (b: Item, days: number) => !!b.expiry && daysUntil(b.expiry) >= 0 && daysUntil(b.expiry) <= days;

const TEST: Record<Key, (b: Item, v: string) => boolean> = {
  cat: (b, v) => b.product.category === v,
  loc: (b, v) => b.location === v,
  exp: (b, v) => EXPIRY[v]!(b),
  open: (b) => !!b.open,
  col: (b, v) => {
    const s = stickerOf(b);
    return !!s && rangeOf(s) === v;
  },
};

/** The same colour can stand for several stretches of dates, so the filter goes by both. */
const rangeOf = (s: Sticker) => `${s.bg} ${s.start} ${s.end}`;

// Kept while the app is open, so coming back from an item doesn't lose your place.
let kept: { q: string; f: Filters } = { q: '', f: {} };

export function Stock() {
  const go = useNavigate();
  const items = useItems();
  const stickers = useStickers();
  const offline = useOffline();
  const waiting = useWaiting();
  const pending = useLiveQuery(() => db.outbox.count(), []) ?? 0;
  const [{ q, f }, setState] = useState(kept);
  const [open, setOpen] = useState<Key | null>(null);
  const update = (v: Partial<typeof kept>) => setState((s) => (kept = { ...s, ...v }));
  if (!items || !stickers) return <div className="screen" />;

  // A colour filter must not linger once stickers are off.
  const active = (Object.entries(f) as [Key, string][]).filter(([k, v]) => v && (k !== 'col' || stickers.on));
  const rows = items
    .filter((b) => `${b.product.name} ${b.product.category} ${b.location}`.toLowerCase().includes(q.trim().toLowerCase()) && active.every(([k, v]) => TEST[k](b, v)))
    .sort((a, b) => rank(a).localeCompare(rank(b)));
  const checks = items.filter((b) => b.date_state === 'check');

  const colours = new Map<string, Sticker>();
  if (stickers.on) {
    // Colours no longer in use may still be on the shelf.
    const worn = items.flatMap((b) => stickerOf(b) ?? []);
    for (const s of [...stickerWindows(stickers.config, today()), ...worn].sort((a, b) => a.start.localeCompare(b.start))) if (!colours.has(rangeOf(s))) colours.set(rangeOf(s), s);
  }
  const kinds: [Key, string, string[]][] = [
    ['cat', 'Category', CATEGORIES],
    ['loc', 'Location', [...new Set(items.map((b) => b.location))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))],
    ['exp', 'Expiry', Object.keys(EXPIRY)],
  ];
  if (stickers.on) kinds.push(['col', 'Colour', [...colours.keys()]]);
  const sheet = kinds.find(([k]) => k === open);
  const label = (k: Key, v: string) => (k === 'col' ? (colours.get(v)?.name ?? 'Colour') : v);
  // On its own, a colour used more than once doesn't say which dates. There's only room for the year.
  const chip = (k: Key, v: string) => {
    const s = k === 'col' && colours.get(v);
    if (!s || [...colours.values()].filter((o) => o.name === s.name).length < 2) return { text: label(k, v) };
    return { text: `${s.name} ${s.start.slice(0, 4)}`, full: `${s.name} ${period(s.start, s.end)}` };
  };

  return (
    <div className="screen">
      {offline && (
        <div className="note" role="status">
          <Icon name="offline" />
          <span>
            <b>You’re offline.</b> {pending ? `${pending} ${pending === 1 ? 'change is' : 'changes are'} saved here and will sync when you’re back.` : 'You can still use everything here.'}
          </span>
        </div>
      )}
      {checks.length > 0 && (
        <Link to={`/add/date/${checks[0]!.id}`} className="note" style={{ color: 'inherit', textDecoration: 'none' }}>
          <Icon name="camera" />
          <span>
            <b>
              {checks.length} {checks.length === 1 ? 'date' : 'dates'} to check
            </b>
          </span>
          <Icon name="next" />
        </Link>
      )}
      <div className="head">
        <div className="between">
          <h1>Stock</h1>
          <span className="mut">{items.length > 0 && (rows.length === items.length ? `${items.length} ${items.length === 1 ? 'item' : 'items'}` : `${rows.length} of ${items.length}`)}</span>
        </div>
        <label className="search">
          <Icon name="search" />
          <input type="search" aria-label="Search stock" placeholder="Search stock" value={q} onChange={(e) => update({ q: e.target.value })} />
        </label>
        {items.length > 0 && (
          <div className="chips">
            {kinds.map(([k, name]) => {
              const v = active.find(([a]) => a === k)?.[1];
              return (
                <button key={k} type="button" className={`chip cond ${v ? 'on' : ''}`} aria-label={v && chip(k, v).full} aria-haspopup="dialog" onClick={() => setOpen(k)}>
                  {v ? chip(k, v).text : name}
                </button>
              );
            })}
            {(f.open || items.some((b) => b.open)) && (
              <button type="button" className={`chip cond ${f.open ? 'on' : ''}`} aria-pressed={!!f.open} onClick={() => update({ f: { ...f, open: f.open ? undefined : 'yes' } })}>
                Open
              </button>
            )}
          </div>
        )}
      </div>
      <div className="scroll">
        {rows.length > 0 && (
          <div className="list">
            {rows.map((b) => (
              <button key={b.id} type="button" className="row" onClick={() => go(`/item/${b.id}`)}>
                <StickerPic item={b} show={stickers.on} />
                <span>
                  <span className="nm">{nameOf(b.product)}</span>
                  <span className="meta">
                    {b.open ? (
                      <>
                        Open, {LEFT[b.open].toLowerCase()} <Bar left={b.open} />
                      </>
                    ) : b.product.size ? (
                      `${b.qty} × ${b.product.size}`
                    ) : (
                      b.qty
                    )}
                    <br />
                    {b.location}
                    {b.frozen_on && b.expiry && `, frozen ${dayMonth(b.frozen_on)}`}
                  </span>
                  {offline && waiting?.has(b.id) && (
                    <span className="meta" style={{ color: 'var(--ink)', fontWeight: 600 }}>
                      Waiting to sync
                    </span>
                  )}
                </span>
                <DateCell item={b} />
              </button>
            ))}
          </div>
        )}
        {!rows.length && items.length > 0 && (
          <div className="pad" style={{ padding: '48px 32px' }}>
            <h2>Nothing matches</h2>
            <p className="mut">Try another word, or clear the filters to see everything.</p>
            <button type="button" className="b b2" onClick={() => update({ q: '', f: {} })}>
              Clear filters
            </button>
          </div>
        )}
        {!items.length && (
          <div className="pad" style={{ padding: '20px 24px' }}>
            <svg viewBox="0 0 342 220" role="img" aria-label="Empty shelves" style={{ width: '100%', color: 'var(--mut)' }}>
              <g fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round">
                <path d="M22 10v200M320 10v200M22 72h298M22 138h298M22 200h298" />
              </g>
              <g fill="none" stroke="currentColor" strokeWidth="2.5" strokeDasharray="6 7">
                <rect x="52" y="24" width="38" height="44" rx="3" />
                <rect x="102" y="24" width="38" height="44" rx="3" />
                <rect x="232" y="90" width="58" height="44" rx="3" />
                <rect x="60" y="154" width="70" height="42" rx="3" />
              </g>
            </svg>
            <h2 style={{ fontSize: 28 }}>Your shelves are empty</h2>
            <p className="mut" style={{ fontSize: 19 }}>
              Start with whatever is nearest. Scan the barcode, photograph the date, say where it lives. The next one is quicker.
            </p>
          </div>
        )}
      </div>
      <div style={{ padding: '12px 16px', background: 'var(--card)', borderTop: '1px solid var(--line)' }}>
        <button type="button" className="b b1" style={{ minHeight: 66, fontSize: 22 }} onClick={() => go('/add')}>
          <Icon name="scan" />
          Add item
        </button>
      </div>
      <Nav flat />
      {sheet && (
        <div className="veil" onClick={() => setOpen(null)} onKeyDown={(e) => e.key === 'Escape' && setOpen(null)}>
          <div className="sheet" role="dialog" aria-modal="true" aria-label={sheet[1]} onClick={(e) => e.stopPropagation()}>
            <div className="between" style={{ alignItems: 'center' }}>
              <h2 style={{ fontSize: 26 }}>{sheet[1]}</h2>
              <button type="button" className="ib" aria-label="Close" autoFocus onClick={() => setOpen(null)}>
                <Icon name="cross" />
              </button>
            </div>
            {['', ...sheet[2]].map((v) => {
              const [k] = sheet;
              return (
                <button key={v} type="button" className={`opt line ${(f[k] ?? '') === v ? 'on' : ''}`} onClick={() => (update({ f: { ...f, [k]: v } }), setOpen(null))}>
                  {k === 'col' && v && <span className="swatch" style={{ width: 36, height: 36, background: colours.get(v)!.bg }} />}
                  <span style={{ flex: 1 }}>{v ? label(k, v) : 'All'}</span>
                  {v && <small>{k === 'col' && `${period(colours.get(v)!.start, colours.get(v)!.end)} · `}{items.filter((b) => TEST[k](b, v)).length}</small>}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** Dates needing attention first, then soonest expiry, then what's been frozen longest, then undated things by name. */
const rank = (b: Item) =>
  (b.date_state === 'check' ? '0' : b.date_state === 'waiting' ? '1' : b.expiry ? `2${b.expiry}` : `3${b.frozen_on ?? '9'}`) + b.product.name.toLowerCase();
