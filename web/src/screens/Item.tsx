import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { CATEGORIES } from '../add/Add';
import { keepPhoto, stickerFor } from '../add/draft';
import { fromFile, PhotoFile } from '../camera';
import { daysUntil, full, period, relative, today } from '../dates';
import { commit, stickerOf, uuid, type StickerSetting, type What } from '../db';
import { afterOpening, change, dateKnown, isFreezer, printedOf } from '../keep';
import { HowMany, Icon, LEFT, nameOf, Opt, Photo, PickLeft, PickPlace, placesOf, sameText, Top, useItem, useItems, useStickers, type Item as Entry } from '../ui';
import { canFreeze, canThaw } from './Freeze';
import { Within } from './Within';

type Told = { said: string; back: What[] };
let told: { id: string; note: Told } | null = null;
/** Something to say, with an Undo, once this item is showing again. */
export const tell = (id: string, note: Told) => void (told = { id, note });

export function Item() {
  const go = useNavigate();
  const item = useItem();
  const stickers = useStickers();
  const { id } = useParams();
  const [undo, setUndo] = useState<Told | null>(() => (told?.id === id ? told!.note : null));
  useEffect(() => void (told = null), []);
  const [asking, setAsking] = useState(false);
  if (item === undefined || !stickers) return <div className="screen" />;
  if (!item) return <Navigate to="/" replace />;
  const { product: p } = item;
  const s = stickers.on ? stickerOf(item) : null;
  const past = !!item.expiry && daysUntil(item.expiry) < 0;
  const reason = past && item.expiry_type === 'use_by' ? 'thrown' : 'used';
  const canOpen = !item.open && item.qty > 0 && reason === 'used' && (item.qty === 1 || dateKnown(item));
  // Frozen things keep either way, and a date still to be read is dealt with once it has been.
  const limited = dateKnown(item) && !item.frozen_on;
  const printed = printedOf(item);
  const take = async () => {
    // An open pack goes all at once, whatever was left.
    const n = item.open ? item.qty : 1;
    await commit({ kind: 'batch_qty', target: item.id, delta: -n, reason });
    const said = item.open ? (reason === 'thrown' ? 'Threw it away.' : 'All used up.') : `${reason === 'thrown' ? 'Threw one away.' : 'Used one.'} ${item.qty - 1} left.`;
    setUndo({ said, back: [{ kind: 'batch_qty', target: item.id, delta: n, reason: 'undone' }] });
  };
  const openOne = async (days: number | null) => {
    setAsking(false);
    const limit = days === null ? null : afterOpening(item, today(), days);
    const { todo, back } = change(item, 1, { open: 'most', opened_on: today(), ...limit }, uuid());
    await commit(...todo, ...remember(days));
    const by = days && limit?.expiry ? ` ${limit.expiry_type === 'use_by' ? 'Use by' : 'Best before'} ${full(limit.expiry)}.` : '';
    setUndo({ said: item.qty === 1 ? `Opened.${by}` : `Opened one.${by} It has its own line in your stock. ${item.qty - 1} still sealed.`, back });
  };
  const remember = (days: number | null): What[] => (days === null || days === p.use_within ? [] : [{ kind: 'product_edit', target: p.id, fields: { use_within: days } }]);
  const setWithin = async (days: number, on: string) => {
    setAsking(false);
    await commit({ kind: 'batch_edit', target: item.id, fields: { opened_on: on, ...afterOpening(item, on, days) } }, ...remember(days));
  };
  return (
    <div className="screen">
      <Top title="" onBack={() => go(-1)}>
        <button type="button" className="b b3 slim" onClick={() => go(`/item/${item.id}/edit`)}>
          <Icon name="pencil" />
          Edit
        </button>
      </Top>
      <div className="scroll pad">
        <div style={{ display: 'grid', gridTemplateColumns: item.date_photo_id ? 'minmax(0,1.35fr) minmax(0,1fr)' : '1fr', gap: 8 }}>
          <Photo id={p.photo_id} alt="Product photo" className="shot" height={200} />
          {item.date_photo_id && <Photo id={item.date_photo_id} alt="Photo of the printed date" className="shot" height={200} />}
        </div>
        <div>
          <h1>{nameOf(p)}</h1>
          <p className="mut" style={{ fontSize: 19, marginTop: 4 }}>
            {[p.size, p.category].filter(Boolean).join(' · ')}
          </p>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '116px minmax(0,1fr)', gap: 8 }}>
          <div className="card" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
            <span className="mut" style={{ fontSize: 16, fontWeight: 600 }}>
              {item.open ? 'Open' : 'In stock'}
            </span>
            {item.open && item.qty > 0 ? (
              <b className="cond" style={{ fontSize: 25, lineHeight: 1.08 }} aria-live="polite">
                {LEFT[item.open]}
              </b>
            ) : (
              <b className="cond" style={{ fontSize: item.qty > 999 ? 36 : 58, lineHeight: 1 }} aria-live="polite">
                {item.qty}
              </b>
            )}
          </div>
          <div className="card stack" style={{ gap: 4 }}>
            <span className="mut" style={{ fontSize: 16, fontWeight: 600 }}>
              {item.expiry ? (item.expiry_type === 'use_by' ? 'Use by' : 'Best before') : item.frozen_on ? 'Frozen' : 'Expiry'}
            </span>
            <b className="cond" style={{ fontSize: 27, lineHeight: 1.08 }}>
              {item.expiry ? full(item.expiry) : item.frozen_on ? full(item.frozen_on) : item.date_state === 'waiting' ? 'Waiting to be read' : item.date_state === 'check' ? 'Needs checking' : 'No date'}
            </b>
            {item.expiry && (
              <span style={{ fontSize: 17 }}>
                {past ? 'Expired' : 'Expires'} {relative(item.expiry)}
              </span>
            )}
            {item.frozen_on && <span style={{ fontSize: 17 }}>{item.expiry ? `Frozen ${full(item.frozen_on)}` : relative(item.frozen_on)}</span>}
            {item.thawed_on && <span style={{ fontSize: 17 }}>Defrosted {full(item.thawed_on)}</span>}
            {printed?.expiry && (
              <span className="mut" style={{ fontSize: 16 }}>
                Printed date {full(printed.expiry)}
              </span>
            )}
          </div>
        </div>
        {item.open && item.qty > 0 && (
          <div className="stack">
            <span style={{ fontWeight: 600 }}>How much is left?</span>
            <PickLeft left={item.open} onPick={(open) => open !== item.open && void commit({ kind: 'batch_edit', target: item.id, fields: { open } })} />
            {item.opened_on && <p className="mut">Opened {full(item.opened_on)}</p>}
            {limited && !item.thawed_on && (
              <button type="button" className="b b3" style={{ minHeight: 52, fontSize: 18 }} onClick={() => setAsking(true)}>
                {printed ? 'Change how long it keeps' : 'Set how long it keeps'}
              </button>
            )}
          </div>
        )}
        {item.date_state === 'check' && (
          <button type="button" className="b b2" onClick={() => go(`/add/date/${item.id}`)}>
            Check the date
          </button>
        )}
        {s && (
          <div className="cond stcard between" style={{ background: s.bg, color: s.ink }}>
            <b style={{ fontSize: 27 }}>{s.name} sticker</b>
            <span style={{ fontSize: 20, fontWeight: 600, textAlign: 'right' }}>{period(s.start, s.end)}</span>
          </div>
        )}
        {stickers.on && !s && item.qty > 0 && <NeedsSticker item={item} stickers={stickers} />}
        <div className="card item">
          <Icon name="pin" />
          <b style={{ fontSize: 20, fontWeight: 600, flex: 1, minWidth: 0 }}>{item.location}</b>
          {item.qty > 0 && (
            <button type="button" className="b b3 slim" onClick={() => go(`/item/${item.id}/move`)}>
              Move
            </button>
          )}
        </div>
        {(canFreeze(item) || canThaw(item)) && (
          <button type="button" className="b b3" onClick={() => go(`/item/${item.id}/${canThaw(item) ? 'defrost' : 'freeze'}`)}>
            <Icon name="snow" />
            {canThaw(item) ? 'Defrost' : 'Freeze'} {item.qty === 1 ? 'it' : 'some'}
          </button>
        )}
      </div>
      {undo && (
        <div className="note" role="status">
          <Icon name="tick" />
          <span>
            {undo.said}
          </span>
          <button type="button" className="link" onClick={() => (void commit(...undo.back), setUndo(null))}>
            Undo
          </button>
        </div>
      )}
      <div className="foot">
        {canOpen && (
          <button type="button" className="b b2" onClick={() => (!limited || p.use_within === 0 ? void openOne(null) : setAsking(true))}>
            {item.qty === 1 ? 'Open it' : 'Open one'}
          </button>
        )}
        {item.qty > 0 ? (
          <button type="button" className="b b1" style={{ minHeight: 76, fontSize: 24 }} onClick={take}>
            {item.open ? (reason === 'thrown' ? 'Throw it away' : 'All gone') : reason === 'thrown' ? 'Throw one away' : item.qty === 1 ? 'Use the last one' : 'Use one'}
          </button>
        ) : (
          <button type="button" className="b b1 xl" onClick={() => go('/', { replace: true })}>
            All gone. Back to stock
          </button>
        )}
      </div>
      {asking && (
        <Within
          days={p.use_within ?? null}
          dated={!!(printed ?? item).expiry}
          opened={item.open ? (item.opened_on ?? today()) : undefined}
          due={(days, on) => afterOpening(item, on, days).expiry}
          onSave={(days, on) => void (item.open ? setWithin(days, on) : openOne(days))}
          onClose={() => setAsking(false)}
        />
      )}
    </div>
  );
}

/**
 * Something saved without a sticker (its date was past the last colour, or stickers were off)
 * that one of the colours now covers. Stickers already on the shelf are never changed for you.
 */
function NeedsSticker({ item, stickers }: { item: Entry; stickers: StickerSetting }) {
  const due = item.date_state === 'set' && !item.printed ? stickerFor(item.expiry, stickers).sticker : null;
  if (!due) return null;
  const colour = due.name.toLowerCase();
  return (
    <div className="cond stcard stack" style={{ background: due.bg, color: due.ink, gap: 10 }} role="status">
      <div className="between">
        <b style={{ fontSize: 27 }}>
          Needs {/^[aeiou]/.test(colour) ? 'an' : 'a'} {colour} sticker
        </b>
        <span style={{ fontSize: 20, fontWeight: 600, textAlign: 'right' }}>{period(due.start, due.end)}</span>
      </div>
      <button type="button" className="b b1" onClick={() => void commit({ kind: 'batch_edit', target: item.id, fields: { sticker: JSON.stringify(due) } })}>
        Sticker’s on
      </button>
    </div>
  );
}

export function MoveItem() {
  const item = useItem();
  const items = useItems();
  if (item === undefined || !items) return <div className="screen" />;
  return item && item.qty > 0 ? <Move item={item} items={items} /> : <Navigate to="/" replace />;
}

/** Takes some or all of an entry to another place, keeping its date and sticker. */
function Move({ item, items }: { item: Entry; items: Entry[] }) {
  const go = useNavigate();
  // A date still to be read or checked belongs to one entry, so split it only once that's done.
  const canSplit = item.date_state === 'set' || item.date_state === 'none';
  const [n, setN] = useState(canSplit ? Math.min(1, item.qty) : item.qty);
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const places = placesOf(items).filter((l) => !sameText(l, item.location));
  const dest = to.trim();
  const all = n === item.qty;
  const ready = !!dest && !sameText(dest, item.location) && !busy;
  const worn = stickerOf(item);

  async function move() {
    if (!ready) return;
    setBusy(true);
    // The same thing with the same date and sticker already there: add to it, as adding stock does.
    const twin = items.find(
      (b) =>
        !item.open && !b.open && !item.printed && !b.printed && (item.frozen_on ?? null) === (b.frozen_on ?? null) && b.id !== item.id && b.product_id === item.product_id && b.qty > 0 && sameText(b.location, dest) && b.date_state === item.date_state &&
        b.expiry === item.expiry && (!item.expiry || b.expiry_type === item.expiry_type) && stickerOf(b)?.bg === worn?.bg && stickerOf(b)?.start === worn?.start,
    );
    const todo: What[] = twin
      ? [{ kind: 'batch_qty', target: item.id, delta: -n, reason: 'moved' }, { kind: 'batch_qty', target: twin.id, delta: n, reason: 'moved' }]
      : change(item, n, { location: dest }, uuid()).todo;
    await commit(...todo);
    // Everything went onto another entry, so show that one instead of an empty one.
    if (all && twin) go(`/item/${twin.id}`, { replace: true });
    else go(-1);
  }

  return (
    <form className="screen" onSubmit={(e) => (e.preventDefault(), void move())}>
      <Top title={`Move ${nameOf(item.product)}`} icon="cross" backLabel="Cancel" onBack={() => go(-1)} />
      <div className="scroll pad" style={{ gap: 14 }}>
        <p className="mut" style={{ fontSize: 19 }}>
          From {item.location} ({item.qty} there)
        </p>
        <h2 style={{ fontSize: 26 }}>How many?</h2>
        {canSplit ? (
          <HowMany n={n} max={item.qty} onChange={setN} />
        ) : (
          <p style={{ fontSize: 19 }}>All {item.qty}. Check the date first if you want to move only some.</p>
        )}
        <h2 style={{ fontSize: 26, marginTop: 10 }}>Where to?</h2>
        <PickPlace places={places} to={to} onPick={setTo} placeholder="Such as Garage rack A" />
      </div>
      <div className="foot">
        <button type="submit" className="b b1 xl" disabled={!ready}>
          {dest && !sameText(dest, item.location) ? `Move ${n} to ${dest}` : 'Say where it’s going'}
        </button>
      </div>
    </form>
  );
}

export function EditItem() {
  const item = useItem();
  const stickers = useStickers();
  if (item === undefined || !stickers) return <div className="screen" />;
  return item ? <Form item={item} stickers={stickers} /> : <Navigate to="/" replace />;
}

function Form({ item, stickers }: { item: Entry; stickers: StickerSetting }) {
  const go = useNavigate();
  const p = item.product;
  const [e, setE] = useState({ name: p.name, size: p.size, category: p.category, qty: String(item.qty), expiry: item.expiry ?? '', type: item.expiry_type, location: item.location, open: item.open ?? null, frozen: item.frozen_on ?? '' });
  const set = (v: Partial<typeof e>) => setE({ ...e, ...v });
  const [photo, setPhoto] = useState(p.photo_id);
  const [photoProblem, setPhotoProblem] = useState('');
  const takePhoto = async (f: File) => {
    setPhotoProblem('');
    try {
      setPhoto(await keepPhoto(await fromFile(f)));
    } catch {
      setPhotoProblem('That photo didn’t work. Please try again.');
    }
  };
  const places = [...new Set((useItems() ?? []).map((b) => b.location))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const qty = Math.min(100_000, Math.max(0, parseInt(e.qty, 10) || 0));
  const dateChanged = (e.expiry || null) !== item.expiry;
  const moved = dateChanged ? stickerFor(e.expiry || null, stickers).sticker : null;
  const old = stickerOf(item);

  async function save() {
    const todo: What[] = [];
    const product = {
      ...(e.name.trim() && e.name.trim() !== p.name && { name: e.name.trim(), label_state: 'set' as const }),
      ...(e.size.trim() !== p.size && { size: e.size.trim() }),
      ...(e.category !== p.category && { category: e.category }),
      ...(photo !== p.photo_id && { photo_id: photo }),
    };
    if (Object.keys(product).length) todo.push({ kind: 'product_edit', target: p.id, fields: product });
    // Closing it again puts back the date it had before it was opened.
    const sealed = !!item.open && !e.open && !!item.printed && !item.frozen_on && !item.thawed_on && !dateChanged;
    const batch = {
      ...(e.location.trim() && e.location.trim() !== item.location && { location: e.location.trim() }),
      ...(e.type !== item.expiry_type && { expiry_type: e.type }),
      ...(e.open !== (item.open ?? null) && { open: e.open, ...(!e.open && { opened_on: null }) }),
      ...(dateChanged && { expiry: e.expiry || null, date_state: e.expiry ? ('set' as const) : ('none' as const), ...(!item.printed && { sticker: moved && JSON.stringify(moved) }), ...(!item.frozen_on && !item.thawed_on && { printed: null }) }),
      ...(sealed && afterOpening(item, today(), 0)),
      ...((e.frozen || null) !== (item.frozen_on ?? null) && { frozen_on: e.frozen || null, ...(!e.frozen && item.printed && !dateChanged && afterOpening(item, today(), 0)) }),
    };
    if (Object.keys(batch).length) todo.push({ kind: 'batch_edit', target: item.id, fields: batch });
    if (qty !== item.qty) todo.push({ kind: 'batch_qty', target: item.id, delta: qty - item.qty, reason: qty ? 'corrected' : 'removed' });
    await commit(...todo);
    if (qty) go(-1);
    else go('/', { replace: true });
  }
  async function remove() {
    await commit({ kind: 'batch_qty', target: item.id, delta: -item.qty, reason: 'removed' });
    go('/', { replace: true });
  }
  return (
    <form className="screen" onSubmit={(ev) => (ev.preventDefault(), void save())}>
      <Top title="Edit item" icon="cross" backLabel="Cancel" onBack={() => go(-1)} />
      <div className="scroll pad" style={{ gap: 16 }}>
        <div style={{ display: 'grid', gridTemplateColumns: '96px minmax(0,1fr)', gap: 12, alignItems: 'center' }}>
          <Photo id={photo} alt={photo ? 'Product photo' : ''} className="shot" height={96} />
          <div className="stack" style={{ gap: 6 }}>
            <PhotoFile onPhoto={(f) => void takePhoto(f)} className="b b2">
              <Icon name="camera" />
              {photo ? 'Change photo' : 'Add photo'}
            </PhotoFile>
            {photoProblem && <p role="status">{photoProblem}</p>}
          </div>
        </div>
        <label className="fld">
          Name
          <input type="text" maxLength={120} value={e.name} onChange={(x) => set({ name: x.target.value })} />
        </label>
        <div className="g2">
          <label className="fld">
            Size
            <input type="text" maxLength={60} value={e.size} onChange={(x) => set({ size: x.target.value })} />
          </label>
          {!e.open && (
            <label className="fld">
              Quantity
              <input type="number" inputMode="numeric" min={0} value={e.qty} onChange={(x) => set({ qty: x.target.value })} />
            </label>
          )}
        </div>
        {(item.open || qty === 1) && (
          <>
            <div className="g2">
              <Opt className="mid" on={!e.open} onClick={() => set({ open: null })}>
                Sealed
              </Opt>
              <Opt className="mid" on={!!e.open} onClick={() => set({ open: e.open ?? 'half' })}>
                Already open
              </Opt>
            </div>
            {e.open && <PickLeft left={e.open} onPick={(open) => set({ open })} />}
          </>
        )}
        <label className="fld">
          Expiry date
          <input type="date" min="2000-01-01" max="2099-12-31" value={e.expiry} onChange={(x) => set({ expiry: x.target.value })} />
        </label>
        {(item.frozen_on || isFreezer(e.location)) && (
          <label className="fld">
            Frozen on
            <input type="date" min="2000-01-01" max={today()} value={e.frozen} onChange={(x) => set({ frozen: x.target.value })} />
          </label>
        )}
        <div className="g2">
          <Opt on={e.type === 'best_before'} onClick={() => set({ type: 'best_before' })}>
            Best before
          </Opt>
          <Opt on={e.type === 'use_by'} onClick={() => set({ type: 'use_by' })}>
            Use by
          </Opt>
        </div>
        {stickers.on && dateChanged && !item.printed && (moved?.bg !== old?.bg || moved?.start !== old?.start) && (
          <p role="status" style={{ fontWeight: 600 }}>
            {moved ? `This will need ${/^[aeiou]/i.test(moved.name) ? 'an' : 'a'} ${moved.name.toLowerCase()} sticker instead.` : 'This won’t need a sticker any more.'}
          </p>
        )}
        <div className="fld" role="group" aria-label="Category">
          Category
          <div className="g3">
            {CATEGORIES.map((c) => (
              <Opt key={c} className="mid" on={e.category === c} onClick={() => set({ category: e.category === c ? '' : c })}>
                {c}
              </Opt>
            ))}
          </div>
        </div>
        <div className="fld" role="group" aria-label="Location">
          Location
          <div className="g2">
            {places.map((l) => (
              <Opt key={l} className="mid" on={l === e.location} onClick={() => set({ location: l })}>
                {l}
              </Opt>
            ))}
          </div>
          <input type="text" aria-label="Or somewhere new" maxLength={60} placeholder="Or somewhere new" value={places.includes(e.location) ? '' : e.location} onChange={(x) => set({ location: x.target.value })} />
        </div>
        <button type="button" className="b b2" onClick={remove}>
          Remove from stock
        </button>
      </div>
      <div className="foot">
        <button type="submit" className="b b1 xl">
          Save changes
        </button>
      </div>
    </form>
  );
}
