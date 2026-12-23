import { useNavigate } from 'react-router';
import { dayMonth, daysUntil, span, weekday, year } from '../dates';
import { Expired, Icon, LEFT, nameOf, Nav, StickerPic, useItems, useStickers } from '../ui';

const GROUPS: [string, number, number][] = [
  ['Expired', -Infinity, -1],
  ['Next 7 days', 0, 7],
  ['Next 30 days', 8, 30],
  ['Next 3 months', 31, 92],
  ['Next 6 months', 93, 183],
];

export function Soon() {
  const go = useNavigate();
  const items = useItems();
  const stickers = useStickers();
  if (!items || !stickers) return <div className="screen" />;
  const dated = items
    .filter((b) => b.expiry)
    .map((b) => ({ ...b, days: daysUntil(b.expiry!) }))
    .sort((a, b) => a.days - b.days);
  const groups = GROUPS.map(([title, from, to]) => ({ title, rows: dated.filter((b) => b.days >= from && b.days <= to) })).filter((g) => g.rows.length);
  return (
    <div className="screen">
      <div className="head">
        <h1>Expiring soon</h1>
      </div>
      <div className="scroll">
        {!groups.length && (
          <p className="mut" style={{ padding: '12px 16px', fontSize: 19 }}>
            Nothing expires in the next six months.
          </p>
        )}
        {groups.map((g) => (
          <section key={g.title} className="stack" style={{ padding: '0 16px 24px' }}>
            <div className="between">
              <h2 style={{ fontSize: 25 }}>{g.title}</h2>
              <span className="mut" style={{ fontWeight: 600 }}>
                {g.rows.length} {g.rows.length === 1 ? 'item' : 'items'}
              </span>
            </div>
            {g.rows.map((b) => {
              const useBy = b.expiry_type === 'use_by';
              const [n, unit] = span(b.days).split(' ');
              return (
                <button key={b.id} type="button" className={useBy ? 'soon ub' : 'soon'} onClick={() => go(`/item/${b.id}`)}>
                  {useBy && (
                    <span className="band">
                      <Icon name="warn" />
                      {b.days < 0 ? 'Past use by. Don’t eat it' : `Use by ${weekday(b.expiry!)}`}
                    </span>
                  )}
                  <span style={{ display: 'grid', gridTemplateColumns: '64px minmax(0,1fr) auto', gap: 12, alignItems: 'center', padding: '11px 12px' }}>
                    <StickerPic item={b} show={stickers.on} fade={b.days < 0} />
                    <span>
                      <span className="nm">{nameOf(b.product)}</span>
                      <span className="meta">
                        {b.open ? `Open, ${LEFT[b.open].toLowerCase()},` : b.qty} in {b.location}
                      </span>
                      {!useBy && (
                        <span className="meta">
                          Best before {dayMonth(b.expiry!)}
                          {Math.abs(b.days) > 183 && ` ${year(b.expiry!)}`}
                        </span>
                      )}
                    </span>
                    <span className="dt cond">
                      <b style={{ fontSize: 26 }}>{b.days === 0 ? 'Today' : n}</b>
                      {b.days !== 0 && (
                        <i>
                          {unit} {b.days < 0 ? 'ago' : 'left'}
                        </i>
                      )}
                      {b.days < 0 && <Expired />}
                    </span>
                  </span>
                </button>
              );
            })}
          </section>
        ))}
      </div>
      <Nav />
    </div>
  );
}
