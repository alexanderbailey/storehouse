import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { CATEGORIES } from '../add/Add';
import { keepPhoto, stickerFor } from '../add/draft';
import { fromFile, PhotoFile } from '../camera';
import { daysUntil, full, period, relative } from '../dates';
import { commit, db, stickerOf, type StickerSetting, type What } from '../db';
import { Icon, nameOf, Opt, Photo, Top, useItems, useStickers, type Item as Entry } from '../ui';

function useItem() {
  const { id } = useParams();
  return useLiveQuery(async (): Promise<Entry | null> => {
    const b = await db.batches.get(id!);
    const product = b && (await db.products.get(b.product_id));
    return b && product ? { ...b, product } : null;
  }, [id]);
}

export function Item() {
  const go = useNavigate();
  const item = useItem();
  const stickers = useStickers();
  const [undo, setUndo] = useState<'used' | 'thrown' | null>(null);
  if (item === undefined || !stickers) return <div className="screen" />;
  if (!item) return <Navigate to="/" replace />;
  const { product: p } = item;
  const s = stickers.on ? stickerOf(item) : null;
  const past = !!item.expiry && daysUntil(item.expiry) < 0;
  const reason = past && item.expiry_type === 'use_by' ? 'thrown' : 'used';
  const take = async () => {
    await commit({ kind: 'batch_qty', target: item.id, delta: -1, reason });
    setUndo(reason);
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
              In stock
            </span>
            <b className="cond" style={{ fontSize: item.qty > 999 ? 36 : 58, lineHeight: 1 }} aria-live="polite">
              {item.qty}
            </b>
          </div>
          <div className="card stack" style={{ gap: 4 }}>
            <span className="mut" style={{ fontSize: 16, fontWeight: 600 }}>
              {item.expiry ? (item.expiry_type === 'use_by' ? 'Use by' : 'Best before') : 'Expiry'}
            </span>
            <b className="cond" style={{ fontSize: 27, lineHeight: 1.08 }}>
              {item.expiry ? full(item.expiry) : item.date_state === 'waiting' ? 'Waiting to be read' : item.date_state === 'check' ? 'Needs checking' : 'No date'}
            </b>
            {item.expiry && (
              <span style={{ fontSize: 17 }}>
                {past ? 'Expired' : 'Expires'} {relative(item.expiry)}
              </span>
            )}
          </div>
        </div>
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
        <div className="card item">
          <Icon name="pin" />
          <b style={{ fontSize: 20, fontWeight: 600 }}>{item.location}</b>
        </div>
      </div>
      {undo && (
        <div className="note" role="status">
          <Icon name="tick" />
          <span>
            {undo === 'thrown' ? 'Threw one away.' : 'Used one.'} {item.qty} left.
          </span>
          <button type="button" className="link" onClick={() => (void commit({ kind: 'batch_qty', target: item.id, delta: 1, reason: 'undone' }), setUndo(null))}>
            Undo
          </button>
        </div>
      )}
      <div className="foot">
        {item.qty > 0 ? (
          <button type="button" className="b b1" style={{ minHeight: 76, fontSize: 24 }} onClick={take}>
            {reason === 'thrown' ? 'Throw one away' : item.qty === 1 ? 'Use the last one' : 'Use one'}
          </button>
        ) : (
          <button type="button" className="b b1 xl" onClick={() => go('/', { replace: true })}>
            All gone. Back to stock
          </button>
        )}
      </div>
    </div>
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
  const [e, setE] = useState({ name: p.name, size: p.size, category: p.category, qty: String(item.qty), expiry: item.expiry ?? '', type: item.expiry_type, location: item.location });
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
    const batch = {
      ...(e.location.trim() && e.location.trim() !== item.location && { location: e.location.trim() }),
      ...(e.type !== item.expiry_type && { expiry_type: e.type }),
      ...(dateChanged && { expiry: e.expiry || null, date_state: e.expiry ? ('set' as const) : ('none' as const), sticker: moved && JSON.stringify(moved) }),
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
          <label className="fld">
            Quantity
            <input type="number" inputMode="numeric" min={0} value={e.qty} onChange={(x) => set({ qty: x.target.value })} />
          </label>
        </div>
        <label className="fld">
          Expiry date
          <input type="date" min="2000-01-01" max="2099-12-31" value={e.expiry} onChange={(x) => set({ expiry: x.target.value })} />
        </label>
        <div className="g2">
          <Opt on={e.type === 'best_before'} onClick={() => set({ type: 'best_before' })}>
            Best before
          </Opt>
          <Opt on={e.type === 'use_by'} onClick={() => set({ type: 'use_by' })}>
            Use by
          </Opt>
        </div>
        {stickers.on && dateChanged && (moved?.bg !== old?.bg || moved?.start !== old?.start) && (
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
