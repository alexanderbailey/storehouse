import { useSyncExternalStore } from 'react';
import { chooseSticker, type Sticker } from '../rules';
import { today } from '../dates';
import { afterOpening } from '../keep';
import { commit, db, stickerOf, uuid, type Batch, type ExpiryType, type Left, type Product, type Reading, type StickerSetting, type What } from '../db';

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
  /** Set when it goes by the day it was frozen, as homemade things do. */
  frozenOn: string | null;
  /** Months to use it within, or 0 for no date. */
  frozenFor: number;
  datePhotoId: string | null;
  dateWaiting: boolean;
  reading: Reading | null;
  byHand: boolean;
  qty: number;
  /** Set when it's one pack that's already open. */
  open: Left | null;
  openedOn: string | null;
  /** Days it keeps once opened, if that's been said. */
  within: number | null;
  /** The date it ended up with, when that isn't the printed one. */
  due: string | null;
  location: string;
  saved: boolean;
};

const blank = (): Draft => ({
  barcode: null, name: '', size: '', category: '', photoId: null, labelWaiting: false, source: 'typed',
  expiry: null, type: 'best_before', frozenOn: null, frozenFor: 0, datePhotoId: null, dateWaiting: false, reading: null, byHand: false,
  qty: 1, open: null, openedOn: null, within: null, due: null, location: '', saved: false,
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
  productId: p.id, barcode: p.barcode, name: p.name, size: p.size, category: p.category, photoId: p.photo_id, within: p.use_within ?? null, source: 'found',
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
  if (!reading?.dates.length) return { reading: null, byHand: true, frozenOn: null, expiry: endOfNextYear(), type, dateWaiting: false };
  return { reading, byHand: false, frozenOn: null, expiry: reading.sure ? reading.dates[0]! : null, type: reading.type ?? type, dateWaiting: false };
}

export type Outcome = { sticker: Sticker | null; why?: 'past' | 'too_far' | 'gap' };
export function stickerFor(date: string | null, setting: StickerSetting | undefined): Outcome {
  if (!date || !setting?.on) return { sticker: null };
  const c = chooseSticker(setting.config, date, today());
  return c.status === 'ok' ? { sticker: c.sticker } : { sticker: null, why: c.status };
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The product this is, if we've had it before. */
export const knownProduct = async (d: Draft): Promise<Product | undefined> =>
    (d.productId && (await db.products.get(d.productId))) ||
    (d.barcode && (await db.products.where('barcode').equals(d.barcode).first())) ||
    (d.name.trim() && !d.barcode && (await db.products.filter((p) => same(p.name, d.name) && same(p.size, d.size)).first())) ||
    undefined;

export async function save(d: Draft, setting: StickerSetting | undefined) {
  const { sticker } = stickerFor(d.expiry, setting);
  const worn = sticker && JSON.stringify(sticker);
  const date_state = d.dateWaiting ? 'waiting' : d.expiry ? 'set' : 'none';
  if (d.batchId) {
    // It may have been opened while its date was still to be read.
    const b = await db.batches.get(d.batchId);
    const fields = { expiry: d.expiry, expiry_type: d.type, date_state, printed: null, ...(d.frozenOn && { frozen_on: d.frozenOn }) } as const;
    const limit = b?.open && b.opened_on && d.within && !d.frozenOn ? afterOpening(fields, b.opened_on, d.within) : null;
    await commit({ kind: 'batch_edit', target: d.batchId, fields: { ...fields, ...limit, sticker: worn } });
    patch({ saved: true, due: limit?.printed ? limit.expiry : null });
    return;
  }
  const todo: What[] = [];
  let product = await knownProduct(d);
  if (product) {
    const old = product;
    const fields = {
      ...(d.name.trim() && !same(d.name, old.name) && { name: d.name.trim() }),
      ...(d.size.trim() && d.size.trim() !== old.size && { size: d.size.trim() }),
      ...(d.category && d.category !== old.category && { category: d.category }),
      ...(d.photoId && d.photoId !== old.photo_id && { photo_id: d.photoId }),
      ...(d.open && d.within !== null && d.within !== (old.use_within ?? null) && { use_within: d.within }),
    };
    if (Object.keys(fields).length) todo.push({ kind: 'product_edit', target: old.id, fields });
  } else {
    product = {
      id: uuid(), barcode: d.barcode, name: d.name.trim(), size: d.size.trim(), category: d.category, photo_id: d.photoId, label_state: d.labelWaiting ? 'waiting' : 'set',
      use_within: d.open ? d.within : null,
    };
    todo.push({ kind: 'product_add', product });
  }
  // Each open pack is an entry of its own, as each has a different amount left.
  const twin =
    !d.dateWaiting && !d.open &&
    (await db.batches
      .where('product_id')
      .equals(product.id)
      .filter((b) => b.qty > 0 && !b.open && !b.printed && (b.frozen_on ?? null) === d.frozenOn && b.date_state === date_state && b.expiry === d.expiry && (!d.expiry || b.expiry_type === d.type) && same(b.location, d.location) && stickerOf(b)?.bg === sticker?.bg)
      .first());
  const opened_on = d.open && d.within && !d.frozenOn ? (d.openedOn ?? today()) : null;
  const limit = opened_on && !d.dateWaiting ? afterOpening({ expiry: d.expiry, expiry_type: d.type, date_state }, opened_on, d.within!) : null;
  if (twin) todo.push({ kind: 'batch_qty', target: twin.id, delta: d.qty, reason: 'added' });
  else
    todo.push({
      kind: 'batch_add',
      batch: {
        id: uuid(), product_id: product.id, location: d.location.trim(), qty: d.open ? 1 : d.qty, expiry: d.expiry, expiry_type: d.type, date_state, date_photo_id: d.datePhotoId, sticker: worn,
        open: d.open, opened_on, frozen_on: d.frozenOn, ...limit,
      },
    });
  await commit(...todo);
  count += 1;
  patch({ saved: true, due: limit?.printed ? limit.expiry : null });
  void navigator.storage?.persist?.();
}

export async function keepPhoto(blob: Blob) {
  const id = uuid();
  await db.photos.add({ id, blob, sent: 0 });
  return id;
}
