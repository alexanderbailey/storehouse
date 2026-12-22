import { useState } from 'react';
import { useNavigate } from 'react-router';
import { fromProduct, resetCount, start } from '../add/draft';
import { dayMonth, monthYear } from '../dates';
import { Icon, nameOf, Nav, Photo, useItems } from '../ui';

const VERB: Record<string, string> = { thrown: 'Thrown away ', removed: 'Removed ' };

export function History() {
  const go = useNavigate();
  const items = useItems(false);
  const [q, setQ] = useState('');
  if (!items) return <div className="screen" />;
  const groups: { title: string; rows: typeof items }[] = [];
  // Something moved in full onto an identical entry elsewhere wasn't used up, so it isn't history.
  for (const b of items.filter((b) => b.last_reason !== 'moved' && b.product.name.toLowerCase().includes(q.trim().toLowerCase())).sort((a, b) => b.last_at - a.last_at)) {
    const title = monthYear(b.last_at);
    if (groups.at(-1)?.title !== title) groups.push({ title, rows: [] });
    groups.at(-1)!.rows.push(b);
  }
  return (
    <div className="screen">
      <div className="head">
        <h1>Used up</h1>
        <label className="search">
          <Icon name="search" />
          <input type="search" aria-label="Search used-up items" placeholder="Search used-up items" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      </div>
      <div className="scroll">
        {groups.map((g) => (
          <section key={g.title}>
            <h2 style={{ padding: '14px 16px 8px' }}>{g.title}</h2>
            <div className="list">
              {g.rows.map((b) => (
                <div className="row" key={b.id}>
                  <Photo id={b.product.photo_id} />
                  <span>
                    <span className="nm">{nameOf(b.product)}</span>
                    <span className="meta">
                      {b.product.size}
                      {b.product.size && <br />}
                      {VERB[b.last_reason]}
                      {dayMonth(b.last_at)}
                      {b.last_by && `, ${b.last_by}`}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="b b2"
                    aria-label={`Add ${nameOf(b.product)} again`}
                    style={{ width: 'auto', minHeight: 56, fontSize: 17, padding: '6px 12px' }}
                    onClick={() => (resetCount(), start(fromProduct(b.product)), go('/add/expiry'))}
                  >
                    Add again
                  </button>
                </div>
              ))}
            </div>
          </section>
        ))}
        {!groups.length && (
          <p className="mut" style={{ padding: '32px 16px', fontSize: 19 }}>
            {items.length ? 'Nothing used up matches that search.' : 'Things you’ve used up will show here, ready to add again.'}
          </p>
        )}
      </div>
      <Nav />
    </div>
  );
}
