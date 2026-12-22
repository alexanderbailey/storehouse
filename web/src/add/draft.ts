import { useSyncExternalStore } from 'react';
import { chooseSticker, type Sticker } from '../rules';
import { today } from '../dates';
import { commit, db, stickerOf, uuid, type Batch, type ExpiryType, type Product, type Reading, type StickerSetting, type What } from '../db';

/** The item being added, kept while moving between screens. */
export type Draft = {
  /** Set when we're giving a date to something already in stock. */
  batchId?: string;
  productId?: string;
  barcode: string | null;
  name: string;
  size: string;
  category: string;
  photoId: string | null;
  labelWaiting: boolean;
  /** How the details got here, which decides what the check screen says. */
  source: 'found' | 'photo' | 'typed';
  message?: string;
  expiry: string | null;
  type: ExpiryType;
  datePhotoId: string | null;
  dateWaiting: boolean;
  reading: Reading | null;
  byHand: boolean;
  qty: number;
  location: string;
  saved: boolean;
};

const blank = (): Draft => ({
  barcode: null, name: '', size: '', category: '', photoId: null, labelWaiting: false, source: 'typed',
  expiry: null, type: 'best_before', datePhotoId: null, dateWaiting: false, reading: null, byHand: false,
  qty: 1, location: '', saved: false,
});

let draft: Draft | null = null;
let count = 0;
const watchers = new Set<() => void>();
const tell = () => watchers.forEach((f) => f());

export const getDraft = () => draft;
export const useDraft = () => useSyncExternalStore((f) => (watchers.add(f), () => watchers.delete(f)), getDraft);
export function start(d: Partial<Draft>) {
  draft = { ...blank(), ...d };
  tell();
}
export function patch(d: Partial<Draft>) {
  if (draft) draft = { ...draft, ...d };
  tell();
}
export const addedCount = () => count;
export const resetCount = () => (count = 0);

export const fromProduct = (p: Product): Partial<Draft> => ({
  productId: p.id, barcode: p.barcode, name: p.name, size: p.size, category: p.category, photoId: p.photo_id, source: 'found',
});

export function draftFromBatch(b: Batch, p: Product): Partial<Draft> {
  const reading = b.date_reading ? (JSON.parse(b.date_reading) as Reading | null) : null;
  return {
    ...fromProduct(p), batchId: b.id, qty: b.qty, location: b.location, datePhotoId: b.date_photo_id, ...afterReading(reading, b.expiry_type),
  };
}

const endOfNextYear = () => `${Number(today().slice(0, 4)) + 1}-12-31`;

/** What the date screen should start with, given what was read from the photo. */
export function afterReading(reading: Reading | null, type: ExpiryType = 'best_before'): Partial<Draft> {
  if (!reading?.dates.length) return { reading: null, byHand: true, expiry: endOfNextYear(), type, dateWaiting: false };
  return { reading, byHand: false, expiry: reading.sure ? reading.dates[0]! : null, type: reading.type ?? type, dateWaiting: false };
}

export type Outcome = { sticker: Sticker | null; why?: 'past' | 'too_far' };
export function stickerFor(date: string | null, setting: StickerSetting | undefined): Outcome {
  if (!date || !setting?.on) return { sticker: null };
  const c = chooseSticker(setting.config, date, today());
  return c.status === 'ok' ? { sticker: c.sticker } : { sticker: null, why: c.status };
}

/** Stock already wearing this colour, but for different dates. */
export async function clashes(s: Sticker, except?: string): Promise<Batch[]> {
  const all = await db.batches.filter((b) => b.qty > 0 && b.id !== except && !!b.sticker).toArray();
  return all.filter((b) => {
    const o = stickerOf(b)!;
    return o.bg === s.bg && (o.start !== s.start || o.end !== s.end);
  });
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export async function save(d: Draft, setting: StickerSetting | undefined) {
  const { sticker } = stickerFor(d.expiry, setting);
  const worn = sticker && JSON.stringify(sticker);
  const date_state = d.dateWaiting ? 'waiting' : d.expiry ? 'set' : 'none';
  if (d.batchId) {
    await commit({ kind: 'batch_edit', target: d.batchId, fields: { expiry: d.expiry, expiry_type: d.type, date_state, sticker: worn } });
    patch({ saved: true });
    return;
  }
  const todo: What[] = [];
  let product =
    (d.productId && (await db.products.get(d.productId))) ||
    (d.barcode && (await db.products.where('barcode').equals(d.barcode).first())) ||
    (d.name.trim() && !d.barcode && (await db.products.filter((p) => same(p.name, d.name) && same(p.size, d.size)).first())) ||
    undefined;
  if (product) {
    const old = product;
    const fields = {
      ...(d.name.trim() && !same(d.name, old.name) && { name: d.name.trim() }),
      ...(d.size.trim() && d.size.trim() !== old.size && { size: d.size.trim() }),
      ...(d.category && d.category !== old.category && { category: d.category }),
      ...(d.photoId && d.photoId !== old.photo_id && { photo_id: d.photoId }),
    };
    if (Object.keys(fields).length) todo.push({ kind: 'product_edit', target: old.id, fields });
  } else {
    product = {
      id: uuid(), barcode: d.barcode, name: d.name.trim(), size: d.size.trim(), category: d.category, photo_id: d.photoId, label_state: d.labelWaiting ? 'waiting' : 'set',
    };
    todo.push({ kind: 'product_add', product });
  }
  const twin =
    !d.dateWaiting &&
    (await db.batches
      .where('product_id')
      .equals(product.id)
      .filter((b) => b.qty > 0 && b.date_state === date_state && b.expiry === d.expiry && (!d.expiry || b.expiry_type === d.type) && same(b.location, d.location) && stickerOf(b)?.bg === sticker?.bg)
      .first());
  if (twin) todo.push({ kind: 'batch_qty', target: twin.id, delta: d.qty, reason: 'added' });
  else
    todo.push({
      kind: 'batch_add',
      batch: {
        id: uuid(), product_id: product.id, location: d.location.trim(), qty: d.qty, expiry: d.expiry, expiry_type: d.type, date_state, date_photo_id: d.datePhotoId, sticker: worn,
      },
    });
  await commit(...todo);
  count += 1;
  patch({ saved: true });
  void navigator.storage?.persist?.();
}

export async function keepPhoto(blob: Blob) {
  const id = uuid();
  await db.photos.add({ id, blob, sent: 0 });
  return id;
}
