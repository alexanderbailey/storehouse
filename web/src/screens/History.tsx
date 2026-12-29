import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { fromProduct, resetCount, start } from '../add/draft';
import { weekday, dayMonth } from '../dates';
import { db } from '../db';
import { Icon, nameOf, Nav, Photo, sameText } from '../ui';
import { byMonth, uses } from '../usage';

const VERB: Record<string, string> = { used: 'Used', thrown: 'Threw away', removed: 'Removed' };

export function History() {
  const go = useNavigate();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState('');
  const data = useLiveQuery(async () => {
    const [products, batches, events] = await Promise.all([db.products.toArray(), db.batches.toArray(), db.events.toArray()]);
    const product = new Map(products.map((p) => [p.id, p]));
    const of = new Map(batches.map((b) => [b.id, product.get(b.product_id)]));
    const left = new Map<string, number>();
    for (const b of batches) left.set(b.product_id, (left.get(b.product_id) ?? 0) + b.qty);
    return { all: uses(events), of, left };
  }, []);
  if (!data) return <div className="screen" />;
  const find = q.trim().toLowerCase();
  const months = byMonth(data.all, (b) => {
    const p = data.of.get(b);
    return p && nameOf(p).toLowerCase().includes(find) ? p : undefined;
  });
  return (
    <div className="screen">
      <div className="head">
        <h1>History</h1>
        <label className="search">
          <Icon name="search" />
          <input type="search" aria-label="Search history" placeholder="Search history" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      </div>
      <div className="scroll">
        {months.map((m) => (
          <section key={m.title}>
            <h2 style={{ padding: '14px 16px 8px' }}>{m.title}</h2>
            <div className="list">
              {m.lines.map((l) => {
                const last = l.uses[0]!;
                const left = data.left.get(l.product.id) ?? 0;
                return (
                  <div className="used" key={l.key}>
                    <div className="row">
                      <Photo id={l.product.photo_id} />
                      <button type="button" aria-expanded={open === l.key} onClick={() => setOpen(open === l.key ? '' : l.key)}>
                        <span className="nm">{nameOf(l.product)}</span>
                        <span className="meta">
                          <b style={{ color: 'var(--ink)' }}>
                            {VERB[l.reason]} {l.n}
                            {l.product.size && ` × ${l.product.size}`}
                          </b>
                          <br />
                          {l.uses.length > 1 && 'Last on '}
                          {dayMonth(last.at)}
                          {last.by && `, ${last.by}`}
                          <br />
                          {left ? `${left} left` : 'None left'}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="b b2"
                        aria-label={`Add ${nameOf(l.product)} again`}
                        style={{ width: 'auto', minHeight: 56, fontSize: 17, padding: '6px 12px' }}
                        onClick={() => (resetCount(), start(fromProduct(l.product)), go('/add/expiry'))}
                      >
                        Add again
                      </button>
                    </div>
                    {open === l.key && (
                      <ul>
                        {days(l.uses).map((d) => (
                          <li key={d.key} className="between">
                            <span>
                              {d.on}
                              {d.by && `, ${d.by}`}
                            </span>
                            <b>{d.n}</b>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
        {!months.length && (
          <p className="mut" style={{ padding: '32px 16px', fontSize: 19 }}>
            {data.all.length ? 'Nothing matches that search.' : 'Everything you use will show here, ready to add again.'}
          </p>
        )}
      </div>
      <Nav />
    </div>
  );
}

/** Each day's uses by each person, as one. */
function days(all: { at: number; by: string; n: number }[]) {
  const out: { key: string; on: string; by: string; n: number }[] = [];
  for (const u of all) {
    const on = weekday(u.at);
    const same = out.find((d) => d.on === on && sameText(d.by, u.by));
    if (same) same.n += u.n;
    else out.push({ key: `${on} ${u.by}`, on, by: u.by, n: u.n });
  }
  return out;
}
