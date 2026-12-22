import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes, useNavigate, useParams } from 'react-router';
import { api, ApiError, isOffline, sendPhoto, useOffline } from '../api';
import { readFrom, watch } from '../barcode';
import { Corners, fromFile, PhotoFile, snap, Torch, useCamera, View } from '../camera';
import { addDays, addMonths, dayMonth, full, locale, period, relative, toDate, today } from '../dates';
import { db, type Reading, type StickerSetting } from '../db';
import { Icon, nameOf, Opt, Photo, Top, useItems, useMe, useStickers, type Item } from '../ui';
import { addedCount, afterReading, clashes, draftFromBatch, fromProduct, getDraft, keepPhoto, patch, resetCount, save, start, stickerFor, useDraft, type Draft } from './draft';

export const CATEGORIES = ['Tins', 'Dry goods', 'Drinks', 'Spreads', 'Chilled', 'Supplies'];

export function Add() {
  return (
    <Routes>
      <Route index element={<Begin />} />
      <Route path="scan" element={<Scan />} />
      <Route path="date/:batch" element={<BeginDate />} />
      <Route path="*" element={<Steps />} />
    </Routes>
  );
}

function Begin() {
  resetCount();
  return <Navigate to="/add/scan" replace />;
}

/** Opens the date check for something already in stock. */
function BeginDate() {
  const { batch } = useParams();
  const go = useNavigate();
  useEffect(() => {
    void (async () => {
      const b = await db.batches.get(batch!);
      const p = b && (await db.products.get(b.product_id));
      if (!b || !p) return go('/', { replace: true });
      start(draftFromBatch(b, p));
      go('/add/confirm', { replace: true });
    })();
  }, [batch, go]);
  return <div className="screen" />;
}

function Steps() {
  const d = useDraft();
  if (!d) return <Navigate to="/" replace />;
  // Going back after saving mustn't save the same thing twice.
  return (
    <Routes>
      <Route path="added" element={d.saved ? <Added d={d} /> : <Navigate to="/" replace />} />
      {d.saved ? (
        <Route path="*" element={<Navigate to="/" replace />} />
      ) : (
        <>
          <Route path="found" element={<Found d={d} />} />
          <Route path="label" element={<Label d={d} />} />
          <Route path="check" element={<Check d={d} />} />
          <Route path="expiry" element={<Expiry d={d} />} />
          <Route path="photo-saved" element={<PhotoSaved d={d} />} />
          <Route path="confirm" element={<Confirm key={d.datePhotoId} d={d} />} />
          <Route path="reuse" element={<Reuse d={d} />} />
          <Route path="quantity" element={<Quantity d={d} />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </>
      )}
    </Routes>
  );
}

function Scan() {
  const go = useNavigate();
  const cam = useCamera();
  const [looking, setLooking] = useState(false);
  const [problem, setProblem] = useState('');
  const live = cam.state === 'live';

  async function found(barcode: string) {
    setLooking(true);
    navigator.vibrate?.(60);
    const known = await db.products.where('barcode').equals(barcode).first();
    if (known?.name) {
      start(fromProduct(known));
      return go('/add/found');
    }
    let message = '';
    if (!isOffline()) {
      try {
        const { product } = await api<{ product: { name: string; size: string; category: string; photo_id: string | null } | null }>('GET', `/lookup/${barcode}`, undefined, 15_000);
        if (product) {
          start({ barcode, name: product.name, size: product.size, category: product.category, photoId: product.photo_id, source: 'found' });
          return go('/add/found');
        }
      } catch {
        message = 'We couldn’t look this barcode up just now.';
      }
    } else message = 'You’re offline, so we can’t look this barcode up.';
    start({ barcode, message });
    go('/add/label');
  }
  const onFound = useRef(found);
  onFound.current = found;
  useEffect(() => {
    if (live && !looking) return watch(cam.video.current!, (c) => void onFound.current(c));
  }, [live, looking, cam.video]);

  async function fromPhoto(f: File) {
    setProblem('');
    const code = await fromFile(f).then(readFrom).catch(() => null);
    if (code) void found(code);
    else setProblem('We couldn’t see a barcode in that photo. Try again, closer up.');
  }

  const n = addedCount();
  return (
    <div className="screen cam">
      <Top title="Scan the barcode" icon="cross" backLabel="Stop adding" onBack={() => go('/')}>
        <Torch cam={cam} />
      </Top>
      <View
        cam={cam}
        blocked={
          <div className="msg">
            <p>Storehouse can’t use the camera here. Allow it in your browser’s settings, or take a photo of the barcode instead.</p>
            {problem && <p role="alert">{problem}</p>}
            <PhotoFile onPhoto={fromPhoto}>Photograph barcode</PhotoFile>
          </div>
        }
      >
        <Corners w={330} h={250} />
        {looking && (
          <p className="msg" role="status">
            Looking it up…
          </p>
        )}
      </View>
      <div className="foot">
        {n > 0 && <p style={{ textAlign: 'center', fontWeight: 600 }}>{n} added so far</p>}
        <button type="button" className="b b1" onClick={() => (start({}), go('/add/label'))}>
          <Icon name="camera" />
          No barcode? Photograph label
        </button>
        <button type="button" className="b b2" onClick={() => (start({}), go('/add/check'))}>
          <Icon name="pencil" />
          Type it in
        </button>
      </div>
    </div>
  );
}

function Found({ d }: { d: Draft }) {
  const go = useNavigate();
  const [problem, setProblem] = useState('');
  // Not every product in the database has a picture, so let people take their own.
  const addPhoto = async (f: File) => {
    setProblem('');
    try {
      patch({ photoId: await keepPhoto(await fromFile(f)) });
    } catch {
      setProblem('That photo didn’t work. Please try again.');
    }
  };
  return (
    <div className="screen">
      <Top title="Found it" backLabel="Back to scan" onBack={() => go('/add/scan')} />
      <div className="scroll pad">
        <div className="pop">
          <Photo id={d.photoId} alt={d.photoId ? 'Product photo' : ''} className="shot" height={d.photoId ? 320 : 200} />
        </div>
        {!d.photoId && (
          <div className="stack">
            <PhotoFile onPhoto={(f) => void addPhoto(f)} className="b b2">
              <Icon name="camera" />
              Add a photo
            </PhotoFile>
            {problem && <p role="status">{problem}</p>}
          </div>
        )}
        <div className="stack">
          <h1>{d.name}</h1>
          <p className="mut" style={{ fontSize: 21 }}>
            {[d.size, d.category].filter(Boolean).join(' · ')}
          </p>
        </div>
      </div>
      <div className="foot">
        <button type="button" className="b b1 xl" onClick={() => go('/add/expiry')}>
          Yes, that’s it
        </button>
        <button
          type="button"
          className="b b2"
          onClick={() => {
            // The barcode is right but the details aren't, so keep it and correct them.
            start({ productId: d.productId, barcode: d.barcode });
            go('/add/label');
          }}
        >
          Something else
        </button>
      </div>
    </div>
  );
}

/** Keeps a photo and, if possible, has it read. `null` means it couldn't be read now. */
async function read<T>(blob: Blob, kind: 'label' | 'date', ai: boolean | undefined) {
  const id = await keepPhoto(blob);
  if (!ai || isOffline()) return { id, result: null, offline: isOffline() };
  try {
    await sendPhoto(id);
    return { id, result: await api<T>('POST', `/photos/${id}/read`, { kind, locale }, 45_000), offline: false };
  } catch (e) {
    return { id, result: null, offline: e instanceof ApiError && e.status === 0 };
  }
}

function useShutter(cam: ReturnType<typeof useCamera>, take: (b: Blob) => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  async function run(get: () => Promise<Blob>) {
    setBusy(true);
    setProblem('');
    try {
      cam.video.current?.pause();
      await take(await get());
    } catch {
      setProblem('That photo didn’t work. Please try again.');
      setBusy(false);
      void cam.video.current?.play().catch(() => {});
    }
  }
  return { busy, problem, shoot: () => run(() => snap(cam.video.current!)), file: (f: File) => run(() => fromFile(f)) };
}

const Blocked = ({ onPhoto, problem }: { onPhoto: (f: File) => void; problem: string }) => (
  <div className="msg">
    <p>{problem || 'Storehouse can’t use the camera here. You can still use your phone’s own camera.'}</p>
    <PhotoFile onPhoto={onPhoto}>Take photo</PhotoFile>
  </div>
);

const Reading = ({ busy, problem }: { busy: boolean; problem: string }) =>
  busy || problem ? (
    <p className="msg" role="status">
      {busy ? 'Reading it…' : problem}
    </p>
  ) : null;

function Label({ d }: { d: Draft }) {
  const go = useNavigate();
  const me = useMe();
  const cam = useCamera();
  const s = useShutter(cam, async (blob) => {
    const { id, result, offline } = await read<{ name: string; size: string; category: string }>(blob, 'label', me?.ai);
    const got = !!result?.name;
    patch({
      photoId: id, source: 'photo', labelWaiting: offline && !!me?.ai, ...(result && { name: result.name, size: result.size, category: result.category }),
      message: got ? 'We read these from your photo. Fix anything that’s wrong.' : offline && me?.ai ? 'We’ll read your photo when you’re back online. Or type the details now.' : me?.ai ? 'We couldn’t read that one. Please type the details.' : 'Photo saved. Now type the details.',
    });
    go('/add/check');
  });
  return (
    <div className="screen cam">
      <Top title={d.barcode && !d.productId && !d.message ? 'We don’t know this one yet' : 'Photograph the label'} backLabel="Back to scan" onBack={() => go('/add/scan')} />
      <p style={{ padding: '0 20px 16px', fontSize: 19 }}>
        {d.source !== 'photo' && d.message ? `${d.message} ` : ''}
        {me?.ai ? 'Photograph the front label and we’ll fill in the details.' : 'Photograph the front label so it’s easy to spot.'}
      </p>
      <View cam={cam} blocked={<Blocked onPhoto={s.file} problem={s.problem} />}>
        <Corners w={330} h={400} />
        <Reading {...s} />
      </View>
      <div className="shutters">
        <button type="button" className="b" disabled={s.busy} onClick={() => (patch({ source: 'typed', message: undefined }), go('/add/check'))}>
          Type it in
        </button>
        <button type="button" className="shut" aria-label="Take photo" disabled={s.busy || cam.state !== 'live'} onClick={s.shoot} />
        <span />
      </div>
    </div>
  );
}

function Check({ d }: { d: Draft }) {
  const go = useNavigate();
  const ready = d.name.trim() || d.labelWaiting;
  return (
    <form
      className="screen"
      onSubmit={(e) => {
        e.preventDefault();
        if (d.name.trim()) patch({ labelWaiting: false });
        if (ready) go('/add/expiry');
      }}
    >
      <Top title={d.source === 'photo' ? 'Check the details' : 'Type the details'} onBack={() => go(-1)} />
      <div className="scroll pad">
        {d.source === 'photo' && (
          <div className="item">
            <span style={{ width: 112, flex: 'none' }}>
              <Photo id={d.photoId} alt="Your photo of the label" className="shot" height={112} />
            </span>
            <p style={{ flex: 1, fontSize: 19 }}>{d.message}</p>
          </div>
        )}
        <label className="fld">
          Name
          <input type="text" value={d.name} maxLength={120} onChange={(e) => patch({ name: e.target.value })} placeholder="What is it?" autoCapitalize="sentences" />
        </label>
        <label className="fld">
          Size
          <input type="text" value={d.size} maxLength={60} onChange={(e) => patch({ size: e.target.value })} placeholder="Such as 400 g" />
        </label>
        <div className="fld" role="group" aria-label="Category">
          Category
          <div className="g3">
            {CATEGORIES.map((c) => (
              <Opt key={c} className="mid" on={d.category === c} onClick={() => patch({ category: d.category === c ? '' : c })}>
                {c}
              </Opt>
            ))}
          </div>
        </div>
      </div>
      <div className="foot">
        <button type="submit" className="b b1 xl" disabled={!ready}>
          {d.name.trim() || !d.labelWaiting ? 'Looks right' : 'Carry on'}
        </button>
      </div>
    </form>
  );
}

function Expiry({ d }: { d: Draft }) {
  const go = useNavigate();
  const me = useMe();
  const cam = useCamera();
  const s = useShutter(cam, async (blob) => {
    const { id, result, offline } = await read<Reading>(blob, 'date', me?.ai);
    if (offline && me?.ai) {
      patch({ datePhotoId: id, dateWaiting: true, reading: null, expiry: null });
      return go('/add/photo-saved');
    }
    patch({ datePhotoId: id, ...afterReading(result, d.type) });
    go('/add/confirm');
  });
  return (
    <div className="screen cam">
      <Top title="Photograph the date" onBack={() => go(-1)}>
        <Torch cam={cam} />
      </Top>
      <div className="item" style={{ padding: '0 16px 12px' }}>
        <span style={{ width: 48 }}>
          <Photo id={d.photoId} className="shot" height={48} />
        </span>
        <p style={{ fontWeight: 600, fontSize: 19 }}>{d.name || 'New item'}</p>
      </div>
      <View cam={cam} blocked={<Blocked onPhoto={s.file} problem={s.problem} />}>
        <Corners w={330} h={170} />
        <Reading {...s} />
      </View>
      <div className="shutters">
        <button type="button" className="b" disabled={s.busy} onClick={() => (patch({ ...afterReading(null, d.type), datePhotoId: null }), go('/add/confirm'))}>
          Set by hand
        </button>
        <button type="button" className="shut" aria-label="Take photo of the date" disabled={s.busy || cam.state !== 'live'} onClick={s.shoot} />
        <button type="button" className="b" disabled={s.busy} onClick={() => (patch({ expiry: null, datePhotoId: null, dateWaiting: false, reading: null }), go('/add/quantity'))}>
          No date
        </button>
      </div>
    </div>
  );
}

function PhotoSaved({ d }: { d: Draft }) {
  const go = useNavigate();
  return (
    <div className="screen">
      <Top title="Date photo saved" backLabel="Back to camera" onBack={() => go('/add/expiry')} />
      <div className="scroll pad">
        <Photo id={d.datePhotoId} alt="Your photo of the date" className="shot" height={220} />
        <div className="item" style={{ alignItems: 'flex-start' }}>
          <Icon name="offline" large />
          <div className="stack" style={{ flex: 1 }}>
            <h2 style={{ fontSize: 26 }}>We’ll read this when you’re back online</h2>
            <p className="mut" style={{ fontSize: 19 }}>
              Carry on adding. We’ll ask you to check the date later.
            </p>
          </div>
        </div>
      </div>
      <div className="foot">
        <button type="button" className="b b1 xl" onClick={() => go('/add/quantity')}>
          Carry on
        </button>
        <button type="button" className="b b2" onClick={() => (patch(afterReading(null, d.type)), go('/add/confirm'))}>
          Set the date now
        </button>
      </div>
    </div>
  );
}

function Confirm({ d }: { d: Draft }) {
  const go = useNavigate();
  const stickers = useStickers();
  const [editing, setEditing] = useState(d.byHand);
  const back = () => (d.batchId ? go('/') : go('/add/expiry'));
  const hand = () => {
    patch({ ...afterReading(null, d.type), reading: d.reading });
    setEditing(true);
  };
  async function finish(expiry: string | null) {
    patch({ expiry, dateWaiting: false });
    const s = stickerFor(expiry, stickers).sticker;
    if (s && (await clashes(s, d.batchId)).length) return go('/add/reuse');
    await next(go, stickers);
  }
  const photo = d.datePhotoId && <Photo id={d.datePhotoId} alt="Your photo of the date" className="shot" height={150} />;

  if (!d.expiry && d.reading)
    return (
      <div className="screen">
        <Top title="Which date is it?" onBack={back} />
        <div className="scroll pad">
          {photo}
          <p style={{ fontSize: 20 }}>{d.reading.reason} Which date is on the pack?</p>
          <div className="stack">
            {d.reading.dates.map((x) => (
              <button key={x} type="button" className="opt alt cond" onClick={() => patch({ expiry: x })}>
                {full(x)}
              </button>
            ))}
          </div>
          <button type="button" className="b b3" onClick={hand}>
            {d.reading.dates.length > 1 ? 'Neither, set it by hand' : 'No, set it by hand'}
          </button>
        </div>
      </div>
    );
  const date = d.expiry ?? afterReading(null).expiry!;
  return (
    <div className="screen">
      <Top title={d.byHand ? 'Set the date' : 'Is this the date?'} onBack={back} />
      <div className="scroll pad">
        {d.batchId && <p style={{ fontWeight: 600, fontSize: 19 }}>{d.name}</p>}
        {photo}
        {d.byHand && d.datePhotoId && !d.reading && <p className="mut">Set it from your photo, or take another.</p>}
        <div aria-live="polite">
          <h1 className="big">{full(date)}</h1>
          <p className="mut" style={{ fontSize: 20, marginTop: 4 }}>
            {date < today() ? 'Expired' : 'Expires'} {relative(date)}
          </p>
        </div>
        {editing ? (
          <DateEditor date={date} onChange={(expiry) => patch({ expiry })} />
        ) : (
          <button type="button" className="b b3" onClick={() => setEditing(true)}>
            <Icon name="pencil" />
            Change the date
          </button>
        )}
        <div className="stack">
          <span style={{ fontWeight: 600 }}>What does the pack say?</span>
          <div className="g2">
            <Opt on={d.type === 'best_before'} onClick={() => patch({ type: 'best_before' })}>
              Best before<small>About quality</small>
            </Opt>
            <Opt on={d.type === 'use_by'} onClick={() => patch({ type: 'use_by' })}>
              Use by<small>About safety</small>
            </Opt>
          </div>
        </div>
      </div>
      <div className="foot">
        <button type="button" className="b b1 xl" onClick={() => void finish(date)}>
          Date is right
        </button>
        {d.batchId && (
          <button type="button" className="b b2" onClick={() => void finish(null)}>
            It has no date
          </button>
        )}
      </div>
    </div>
  );
}


/** After the date: straight to the result for existing stock, otherwise on to quantity. */
async function next(go: ReturnType<typeof useNavigate>, stickers: Parameters<typeof save>[1]) {
  const d = getDraft();
  if (!d?.batchId) return go('/add/quantity');
  await save(d, stickers);
  go('/add/added', { replace: true });
}

export function DateEditor({ date, onChange }: { date: string; onChange: (d: string) => void }) {
  const parts = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' }).formatToParts(toDate(date));
  const move = { day: (n: number) => addDays(date, n), month: (n: number) => addMonths(date, n), year: (n: number) => addMonths(date, 12 * n) };
  return (
    <div className="stack">
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
        {parts.map((p) => {
          if (p.type !== 'day' && p.type !== 'month' && p.type !== 'year') return null;
          const kind = p.type;
          return (
            <div className="spin" key={kind}>
              <button type="button" aria-label={`Later ${kind}`} onClick={() => onChange(move[kind](1))}>
                <Icon name="up" />
              </button>
              <b className="cond">{p.value}</b>
              <button type="button" aria-label={`Earlier ${kind}`} onClick={() => onChange(move[kind](-1))}>
                <Icon name="down" />
              </button>
            </div>
          );
        })}
      </div>
      <label className="fld">
        Or pick from the calendar
        <input type="date" value={date} min="2000-01-01" max="2099-12-31" onChange={(e) => e.target.value >= '2000' && onChange(e.target.value)} />
      </label>
    </div>
  );
}

function Reuse({ d }: { d: Draft }) {
  const stickers = useStickers();
  return stickers ? <ReuseWarning d={d} stickers={stickers} /> : <div className="screen" />;
}
function ReuseWarning({ d, stickers }: { d: Draft; stickers: StickerSetting }) {
  const go = useNavigate();
  const me = useMe();
  const { sticker } = stickerFor(d.expiry, stickers);
  const old = useLiveQuery(
    async () => (sticker ? Promise.all((await clashes(sticker, d.batchId)).map(async (b) => ({ ...b, product: (await db.products.get(b.product_id))! }))) : []),
    [sticker?.bg, sticker?.start, d.batchId],
  );
  if (!old) return <div className="screen" />;
  // The colour was changed, or the old stock has gone, so there's nothing left to warn about.
  if (!sticker || !old.length) return <Resolved onDone={() => void next(go, stickers)} />;
  const worn = JSON.parse(old[0]!.sticker!) as typeof sticker;
  const paint = { borderRadius: 10, padding: 14, background: sticker.bg, color: sticker.ink };
  return (
    <div className="screen">
      <Top title="Check your shelves" backLabel="Back to date" onBack={() => go('/add/confirm')} />
      <div className="scroll pad">
        <h1>
          {sticker.name} is still on {old.length === 1 ? 'an older item' : `${old.length} older items`}
        </h1>
        <div className="g2 cond">
          {[['On the shelf now', worn], ['This item', sticker]].map(([label, s]) => (
            <div key={label as string} style={paint}>
              <span style={{ fontSize: 17, fontWeight: 600 }}>{label as string}</span>
              <b style={{ display: 'block', fontSize: 21 }}>{period((s as typeof sticker).start, (s as typeof sticker).end)}</b>
            </div>
          ))}
        </div>
        <p style={{ fontSize: 19 }}>If both stay on the shelf, you won’t be able to tell old from new. Use up or re-label these first.</p>
        <div className="list" style={{ borderRadius: 10, border: '1px solid var(--line)', overflow: 'hidden' }}>
          {old.map((b) => (
            <div key={b.id} className="row" style={{ gridTemplateColumns: '44px 1fr auto', padding: '8px 12px', minHeight: 60 }}>
              <Photo id={b.product.photo_id} className="shot" height={44} />
              <span className="nm">
                {nameOf(b.product)}
                <span className="meta">{b.location}</span>
              </span>
              <b className="cond">{b.expiry && dayMonth(b.expiry)}</b>
            </div>
          ))}
        </div>
      </div>
      <div className="foot">
        <button type="button" className="b b1" onClick={() => void next(go, stickers)}>
          Use {sticker.name.toLowerCase()} anyway
        </button>
        {me?.user.role === 'owner' && (
          <button type="button" className="b b2" onClick={() => go(`/settings/stickers/${sticker.id}`)}>
            Choose another colour
          </button>
        )}
      </div>
    </div>
  );
}
function Resolved({ onDone }: { onDone: () => void }) {
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    onDone();
  });
  return <div className="screen" />;
}

/** When someone last put this item in this place. */
const addedAt = (b: Item) => (b.last_reason === 'added' ? b.last_at : b.created_at);

function Quantity({ d }: { d: Draft }) {
  const go = useNavigate();
  const stickers = useStickers();
  const items = useItems();
  const used = useItems(false);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const places = [...new Set([...(items ?? []), ...(used ?? [])].sort((a, b) => addedAt(b) - addedAt(a)).map((b) => b.location))];
  const loaded = !!items && !!used;
  const first = places[0];
  useEffect(() => {
    if (loaded && !getDraft()?.location && first) patch({ location: first });
  }, [loaded, first]);
  if (!loaded) return <div className="screen" />;
  const typing = all || !places.length;
  const ready = d.location.trim() && !busy;
  // Knowing the colour first helps decide where it goes, e.g. soonest dates at the front.
  const { sticker } = stickerFor(d.expiry, stickers);
  return (
    <form
      className="screen"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!ready) return;
        setBusy(true);
        await save(d, stickers);
        go('/add/added', { replace: true });
      }}
    >
      <Top title={d.name || 'New item'} onBack={() => go(-1)} />
      {sticker && (
        <p className="band cond" role="status" style={{ background: sticker.bg, color: sticker.ink, fontSize: 21, padding: '10px 16px', justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span>{sticker.name} sticker</span>
          <span>{period(sticker.start, sticker.end)}</span>
        </p>
      )}
      <div className="scroll pad" style={{ gap: 14 }}>
        <h2 style={{ fontSize: 26 }}>How many?</h2>
        <div className="step huge">
          <button type="button" aria-label="One fewer" onClick={() => patch({ qty: Math.max(1, d.qty - 1) })}>
            <Icon name="minus" large />
          </button>
          <b className="cond" aria-live="polite">
            {d.qty}
          </b>
          <button type="button" aria-label="One more" onClick={() => patch({ qty: d.qty + 1 })}>
            <Icon name="plus" large />
          </button>
        </div>
        <div className="g4">
          {[1, 4, 6, 12].map((n) => (
            <Opt key={n} className="mid" on={d.qty === n} onClick={() => patch({ qty: n })}>
              <span style={{ fontSize: 22 }}>{n}</span>
            </Opt>
          ))}
        </div>
        <h2 style={{ fontSize: 26, marginTop: 10 }}>Where is it going?</h2>
        {places.length > 0 && (
          <div className="g2">
            {(all ? places : places.slice(0, 4)).map((p, i) => (
              <Opt key={p} on={d.location === p} onClick={() => patch({ location: p })}>
                {p}
                {!all && <small>{i ? 'Recent' : 'Last used'}</small>}
              </Opt>
            ))}
          </div>
        )}
        {typing && (
          <label className="fld">
            {places.length ? 'Or somewhere new' : 'Name the place'}
            <input type="text" maxLength={60} value={places.includes(d.location) ? '' : d.location} onChange={(e) => patch({ location: e.target.value })} placeholder="Such as Garage rack A" autoCapitalize="sentences" />
          </label>
        )}
        {places.length > 0 && (
          <button type="button" className="b b3" onClick={() => setAll(!all)}>
            {all ? 'Show recent places' : 'Somewhere else'}
          </button>
        )}
      </div>
      <div className="foot">
        <button type="submit" className="b b1 xl" disabled={!ready}>
          {d.location.trim() ? `Save ${d.qty} to ${d.location.trim()}` : 'Say where it’s going'}
        </button>
      </div>
    </form>
  );
}

function Added({ d }: { d: Draft }) {
  const go = useNavigate();
  const stickers = useStickers();
  const offline = useOffline();
  const nextCheck = useLiveQuery(() => db.batches.filter((b) => b.date_state === 'check' && b.qty > 0).first(), []);
  if (!stickers) return <div className="screen" />;
  const { sticker: s, why } = stickerFor(d.expiry, stickers);
  const where = d.batchId ? `Date saved` : `${d.qty} added to ${d.location.trim()}`;
  const colour = s?.name.toLowerCase();
  const longest = Math.max(...(s?.name.split(/\s+/).map((w) => w.length) ?? [0]));
  return (
    <div className="screen" style={s ? { background: s.bg } : undefined}>
      {s ? (
        <div className="reveal" style={{ color: s.ink }} role="status">
          <p style={{ fontSize: 22, fontWeight: 600 }}>Grab {d.qty === 1 ? `${/^[aeiou]/.test(colour!) ? 'an' : 'a'} ${colour} sticker` : `${d.qty} ${colour} stickers`}</p>
          <div className="cond pop">
            <b style={{ fontSize: longest > 9 ? 60 : longest > 7 ? 84 : longest > 5 ? 112 : longest > 4 ? 132 : 160 }}>{s.name}</b>
            <span style={{ fontSize: 40, fontWeight: 700, marginTop: 10, lineHeight: 1.1 }}>{period(s.start, s.end)}</span>
          </div>
          <div className="item">
            <span style={{ width: 72, flex: 'none' }}>
              <Photo id={d.photoId} className="shot" height={72} />
            </span>
            <p style={{ fontSize: 19, fontWeight: 600, lineHeight: 1.2 }}>
              {d.name || 'New item'}
              <br />
              {where}
            </p>
          </div>
        </div>
      ) : (
        <div className="reveal" style={{ justifyContent: 'center', gap: 24 }} role="status">
          <span className="done pop">
            <Icon name="tick" />
          </span>
          <h1 style={{ fontSize: 44 }}>{where}</h1>
          <div className="item">
            <span style={{ width: 88, flex: 'none' }}>
              <Photo id={d.photoId} className="shot" height={88} />
            </span>
            <p style={{ fontSize: 20, fontWeight: 600, lineHeight: 1.25 }}>
              {d.name || 'New item'}
              <br />
              <span className="mut" style={{ fontWeight: 500 }}>
                {d.dateWaiting ? 'Date photo waiting to be read' : d.expiry ? `${d.type === 'use_by' ? 'Use by' : 'Best before'} ${full(d.expiry)}` : 'No expiry date'}
              </span>
            </p>
          </div>
          {stickers.on && (
            <p style={{ fontSize: 20, fontWeight: 600 }}>
              {d.dateWaiting ? 'We’ll tell you the sticker colour once the date is read.' : why === 'too_far' ? 'This date is past your last sticker colour. Add more dates in Settings.' : 'No sticker needed.'}
            </p>
          )}
          {offline && !d.batchId && <p className="mut">Saved on this phone. It’ll sync when you’re back online.</p>}
        </div>
      )}
      <div className="foot" style={{ paddingTop: 16 }}>
        {d.batchId ? (
          nextCheck && (
            <button type="button" className="b b1 xl" onClick={() => go(`/add/date/${nextCheck.id}`, { replace: true })}>
              Check the next date
            </button>
          )
        ) : (
          <button type="button" className="b b1 xl" onClick={() => go('/add/scan', { replace: true })}>
            <Icon name="scan" />
            Add another
          </button>
        )}
        <button type="button" className={d.batchId && !nextCheck ? 'b b1 xl' : 'b b2'} onClick={() => go('/', { replace: true })}>
          Done
        </button>
      </div>
    </div>
  );
}


