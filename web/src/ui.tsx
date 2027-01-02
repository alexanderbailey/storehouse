import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useParams } from 'react-router';
import { dayMonth, daysUntil, today, year } from './dates';
import { defaultStickers } from './rules';
import { db, stickerOf, type Batch, type Left, type Me, type Product, type StickerSetting } from './db';

const PATHS = {
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5 21 21',
  offline: 'M3 3l18 18M8 8a6 6 0 0 0-1 10h10M20 16.5A4.5 4.5 0 0 0 17 9a6 6 0 0 0-5-3',
  camera: 'M4 8h4l1.5-2.5h5L16 8h4v11H4zM12 10.5a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  cross: 'M6 6l12 12M18 6 6 18',
  scan: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M8 8.5v7M12 8.5v7M16 8.5v7',
  stock: 'M4 3v18M20 3v18M4 10h16M4 18h16M8 10V6h4v4M14 18v-4h3v4',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3.5 2',
  history: 'M4 5v5h5M4.5 10a8 8 0 1 1-.4 4M12 8v4.5l3 1.5',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  torch: 'M8 3h8v4l-2 3v11h-4V10L8 7zM8 7h8M12 13v2',
  pencil: 'M4 20l1-4L16 5l3 3L8 19z',
  back: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  up: 'M5 15l7-7 7 7',
  down: 'M5 9l7 7 7-7',
  minus: 'M5 12h14',
  plus: 'M5 12h14M12 5v14',
  tick: 'M5 12.5l4.5 4.5L19 7.5',
  warn: 'M12 3.5 2.5 20h19zM12 10v4.5M12 17.2v.1',
  pin: 'M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21zM12 7.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
  snow: 'M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9M9.5 4.5 12 7l2.5-2.5M9.5 19.5 12 17l2.5 2.5',
  box: 'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8',
};
export type IconName = keyof typeof PATHS;
export const Icon = ({ name, large }: { name: IconName; large?: boolean }) => (
  <svg className={large ? 'i l' : 'i'} viewBox="0 0 24 24" aria-hidden="true">
    <path d={PATHS[name]} />
  </svg>
);

export const Top = ({ title, onBack, backLabel = 'Back', icon = 'back', children }: { title: string; onBack: () => void; backLabel?: string; icon?: IconName; children?: ReactNode }) => (
  <div className="top">
    <button type="button" className="ib" aria-label={backLabel} onClick={onBack}>
      <Icon name={icon} />
    </button>
    <h2>{title}</h2>
    {children}
  </div>
);

export const Nav = ({ flat }: { flat?: boolean }) => (
  <nav className={flat ? 'nav flat' : 'nav'}>
    {([['/', 'stock', 'Stock'], ['/expiring', 'clock', 'Expiring'], ['/history', 'history', 'History'], ['/settings', 'settings', 'Settings']] as const).map(([to, icon, label]) => (
      <NavLink key={to} to={to} end>
        <Icon name={icon} />
        {label}
      </NavLink>
    ))}
  </nav>
);

export const Opt = ({ on, onClick, children, className = '' }: { on: boolean; onClick: () => void; children: ReactNode; className?: string }) => (
  <button type="button" className={`opt ${className} ${on ? 'on' : ''}`} aria-pressed={on} onClick={onClick}>
    {children}
  </button>
);

/** A saved photo, from this phone if we have it, otherwise from the server. */
export function Photo({ id, alt = '', className = 'ph', height }: { id: string | null | undefined; alt?: string; className?: string; height?: number }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    setSrc(undefined);
    if (!id) return;
    let url: string | undefined;
    let live = true;
    void db.photos.get(id).then((p) => {
      if (!live) return;
      if (p) url = URL.createObjectURL(p.blob);
      setSrc(url ?? `/api/photos/${id}`);
    });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id]);
  const style = height ? { height } : undefined;
  if (src) return <img className={className} style={style} src={src} alt={alt} loading="lazy" onError={() => setSrc(undefined)} />;
  return (
    <span className={className} style={{ ...style, display: 'flex', alignItems: 'center', justifyContent: 'center' }} role={alt ? 'img' : undefined} aria-label={alt || undefined}>
      <Icon name="box" large />
    </span>
  );
}

export type Item = Batch & { product: Product };
export const nameOf = (p: Product) => p.name || (p.label_state === 'waiting' ? 'Label not read yet' : 'Unnamed item');

/** Everything in stock, or everything used up. `undefined` while loading. */
export function useItems(inStock = true): Item[] | undefined {
  return useLiveQuery(async () => {
    const [batches, products] = await Promise.all([db.batches.toArray(), db.products.toArray()]);
    const by = new Map(products.map((p) => [p.id, p]));
    return batches.filter((b) => b.qty > 0 === inStock && by.has(b.product_id)).map((b) => ({ ...b, product: by.get(b.product_id)! }));
  }, [inStock]);
}
export const useMe = () => useLiveQuery(async () => (await db.kv.get('me'))?.value as Me | undefined, []);
/** `undefined` only while loading. Off until the owner has chosen. */
export const useStickers = () =>
  useLiveQuery(async (): Promise<StickerSetting> => (await db.settings.get('stickers'))?.value ?? { on: false, config: defaultStickers(today()) }, []);
export const useWaiting = () => useLiveQuery(async () => new Set((await db.outbox.toArray()).map(({ change: c }) => ('target' in c ? c.target : c.kind === 'batch_add' ? c.batch.id : ''))), []);

export function StickerPic({ item, show, fade }: { item: Item; show: boolean; fade?: boolean }) {
  const s = show ? stickerOf(item) : null;
  return (
    <span className="pic">
      <span style={{ opacity: fade ? 0.55 : 1 }}>
        <Photo id={item.product.photo_id} />
      </span>
      {s && (
        <span className="stk cond" style={{ background: s.bg, color: s.ink, fontSize: s.name.length > 8 ? 12 : undefined }}>
          {s.name}
        </span>
      )}
    </span>
  );
}

export const Expired = () => (
  <span className="tag">
    <Icon name="cross" />
    Expired
  </span>
);

export function DateCell({ item }: { item: Item }) {
  if (item.date_state === 'waiting' || item.date_state === 'check')
    return (
      <span className="dt cond">
        <Icon name="camera" />
        <i>
          Date photo
          <br />
          {item.date_state === 'waiting' ? 'not read yet' : 'to check'}
        </i>
      </span>
    );
  const made = item.frozen_on ?? item.sealed_on;
  if (!item.expiry && made)
    return (
      <span className="dt cond">
        <i className="mut">{item.frozen_on ? 'Frozen' : 'Sealed'}</i>
        <b>{dayMonth(made)}</b>
        <i>{year(made)}</i>
      </span>
    );
  if (!item.expiry)
    return (
      <span className="dt cond">
        <i className="mut">No expiry</i>
      </span>
    );
  const n = daysUntil(item.expiry);
  return (
    <span className="dt cond">
      <b>{dayMonth(item.expiry)}</b>
      <i>{year(item.expiry)}</i>
      {n < 0 ? <Expired /> : item.expiry_type === 'use_by' && n < 31 && <span className="tag">Use by</span>}
    </span>
  );
}

export const LEFT: Record<Left, string> = { most: 'Nearly full', half: 'About half', little: 'A little left' };
const BARS: Record<Left, number> = { most: 3, half: 2, little: 1 };

/** Always goes with the words, which say the same thing. */
export const Bar = ({ left }: { left: Left }) => (
  <span className="bar" aria-hidden="true">
    {[1, 2, 3].map((n) => (
      <i key={n} className={n <= BARS[left] ? 'full' : ''} />
    ))}
  </span>
);

export const PickLeft = ({ left, onPick }: { left: Left | null; onPick: (l: Left) => void }) => (
  <div className="g3" role="group" aria-label="How much is left">
    {(Object.keys(LEFT) as Left[]).map((l) => (
      <Opt key={l} className="mid" on={left === l} onClick={() => onPick(l)}>
        <Bar left={l} />
        <span style={{ marginTop: 6 }}>{LEFT[l]}</span>
      </Opt>
    ))}
  </div>
);

export function useItem() {
  const { id } = useParams();
  return useLiveQuery(async (): Promise<Item | null> => {
    const b = await db.batches.get(id!);
    const product = b && (await db.products.get(b.product_id));
    return b && product ? { ...b, product } : null;
  }, [id]);
}

export const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
export const placesOf = (items: Item[]) => [...new Set(items.map((b) => b.location.trim()))].filter(Boolean).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

export function HowMany({ n, max, onChange }: { n: number; max: number; onChange: (n: number) => void }) {
  const quick = [...new Set([1, 2, 3].filter((k) => k < max).concat(max))];
  return (
    <>
      <div className="step huge">
        <button type="button" aria-label="One fewer" onClick={() => onChange(Math.max(1, n - 1))}>
          <Icon name="minus" large />
        </button>
        <b className="cond" aria-live="polite">
          {n}
        </b>
        <button type="button" aria-label="One more" onClick={() => onChange(Math.min(max, n + 1))}>
          <Icon name="plus" large />
        </button>
      </div>
      {max > 1 && (
        <div className="g4">
          {quick.map((k) => (
            <Opt key={k} className="mid" on={n === k} onClick={() => onChange(k)}>
              <span style={{ fontSize: 20 }}>{k === max ? `All ${k}` : k}</span>
            </Opt>
          ))}
        </div>
      )}
    </>
  );
}

export function PickPlace({ places, to, onPick, placeholder }: { places: string[]; to: string; onPick: (p: string) => void; placeholder: string }) {
  return (
    <>
      {places.length > 0 && (
        <div className="g2">
          {places.map((p) => (
            <Opt key={p} on={sameText(to, p)} onClick={() => onPick(p)}>
              {p}
            </Opt>
          ))}
        </div>
      )}
      <label className="fld">
        {places.length ? 'Or somewhere new' : 'Name the place'}
        <input type="text" maxLength={60} value={places.some((p) => sameText(p, to)) ? '' : to} onChange={(e) => onPick(e.target.value)} placeholder={placeholder} autoCapitalize="sentences" />
      </label>
    </>
  );
}

export const Sheet = ({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) => (
  <div className="veil" onClick={onClose} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
    <div className="sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
      <div className="between" style={{ alignItems: 'center' }}>
        <h2 style={{ fontSize: 26 }}>{title}</h2>
        <button type="button" className="ib" aria-label="Close" autoFocus onClick={onClose}>
          <Icon name="cross" />
        </button>
      </div>
      {children}
    </div>
  </div>
);

/**
 * A date box that can be typed in. Half-typed years are real dates to the browser (year 2, then 20), so they
 * stay in the box until they make sense, instead of being put back or acted on. Dates out of range move to the
 * nearest one allowed on leaving the box.
 */
export function DateInput({ value, min = '2000-01-01', max = '2099-12-31', optional, onChange }: { value: string; min?: string; max?: string; optional?: boolean; onChange: (d: string) => void }) {
  const [text, setText] = useState(value);
  const [was, setWas] = useState(value);
  if (value !== was) {
    setWas(value);
    setText(value);
  }
  const type = (d: string) => {
    setText(d);
    if (d ? d >= min && d <= max : optional) onChange(d);
  };
  const leave = () => {
    if (text === value) return;
    const near = text < '2000' ? value : text < min ? min : text > max ? max : text;
    setText(near);
    if (near !== value) onChange(near);
  };
  return <input type="date" value={text} min={min} max={max} onChange={(e) => type(e.target.value)} onBlur={leave} />;
}
