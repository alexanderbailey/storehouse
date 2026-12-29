import Dexie, { type Table } from 'dexie';
import type { Sticker, StickerConfig } from './rules';

export type Product = {
  id: string;
  barcode: string | null;
  name: string;
  size: string;
  category: string;
  photo_id: string | null;
  label_state: 'set' | 'waiting';
  /** Days it keeps once opened. 0 is until the printed date; missing or null is not known yet. */
  use_within?: number | null;
};
export type ExpiryType = 'best_before' | 'use_by';
export type Reading = { dates: string[]; sure: boolean; reason: string; type: ExpiryType | null };
/** Roughly how much is left of an open pack. */
export type Left = 'most' | 'half' | 'little';
export type Batch = {
  id: string;
  product_id: string;
  location: string;
  qty: number;
  expiry: string | null;
  expiry_type: ExpiryType;
  date_state: 'set' | 'none' | 'waiting' | 'check';
  date_photo_id: string | null;
  /** JSON of a `Reading`, once a photo taken offline has been read. */
  date_reading: string | null;
  /** JSON of a `Sticker`: the one actually put on the item. Only ever changed by hand, whatever happens to its date or the settings. */
  sticker: string | null;
  /** Missing on entries this phone saved before packs could be open. */
  open?: Left | null;
  /** The day it was opened, if that was recorded. */
  opened_on?: string | null;
  /** The date it had before it was opened, frozen or defrosted. See keep.ts. */
  printed?: string | null;
  frozen_on?: string | null;
  /** The day it was canned at home. */
  sealed_on?: string | null;
  thawed_on?: string | null;
  created_at: number;
  last_reason: string;
  last_by: string;
  last_at: number;
};
export type Reason = 'added' | 'used' | 'thrown' | 'removed' | 'corrected' | 'undone' | 'moved';
/** Something leaving the stock, or put back by an undo. It has the same ID as the change that did it. */
export type StockEvent = { id: string; batch_id: string; delta: number; reason: Reason; at: number; by: string };
const KEPT: Reason[] = ['used', 'thrown', 'removed', 'undone'];
export type NewBatch = Omit<Batch, 'date_reading' | 'created_at' | 'last_reason' | 'last_by' | 'last_at'>;

export type What =
  | { kind: 'product_add'; product: Product }
  | { kind: 'product_edit'; target: string; fields: Partial<Omit<Product, 'id'>> }
  | { kind: 'batch_add'; batch: NewBatch; reason?: 'moved' }
  | { kind: 'batch_qty'; target: string; delta: number; reason: Reason }
  | { kind: 'batch_edit'; target: string; fields: Partial<Omit<NewBatch, 'id' | 'qty'>> }
  | { kind: 'setting'; key: string; value: unknown };
export type Change = What & { id: string; at: number };

export type StickerSetting = { on: boolean; config: StickerConfig };
export type AlertSetting = { use_by: number; best_before: number; zone: string };
export type User = { id: string; email: string; name: string; role: 'owner' | 'member' };
export type Me = { user: User; members: { id: string; name: string; role: string }[]; ai: boolean; push_key?: string };

type Photo = { id: string; blob: Blob; sent: 0 | 1 };
type Row = { key: string; value: any };

class Store extends Dexie {
  products!: Table<Product, string>;
  batches!: Table<Batch, string>;
  settings!: Table<Row, string>;
  /** Changes not yet accepted by the server, oldest first. */
  outbox!: Table<{ seq?: number; change: Change }, number>;
  photos!: Table<Photo, string>;
  kv!: Table<Row, string>;
  events!: Table<StockEvent, string>;
  constructor() {
    super('storehouse');
    this.version(1).stores({ products: 'id, barcode', batches: 'id, product_id', settings: 'key', outbox: '++seq', photos: 'id, sent', kv: 'key' });
    this.version(2).stores({ events: 'id, batch_id' });
  }
}
export const db = new Store();

export const uuid = () => crypto.randomUUID();
/** Colours come round again, so the same one can stand for different dates. */
export const sameSticker = (a: Sticker | null, b: Sticker | null) => a?.bg === b?.bg && a?.name === b?.name;
export const stickerOf = (b: Pick<Batch, 'sticker'>): Sticker | null => (b.sticker ? JSON.parse(b.sticker) : null);

async function applyLocal(c: Change) {
  const by = ((await db.kv.get('me'))?.value as Me | undefined)?.user.name ?? '';
  switch (c.kind) {
    case 'product_add':
      return db.products.put(c.product);
    case 'product_edit':
      return db.products.update(c.target, c.fields);
    case 'batch_add':
      return db.batches.put({ ...c.batch, date_reading: null, created_at: c.at, last_reason: c.reason ?? 'added', last_by: by, last_at: c.at });
    case 'batch_edit':
      return db.batches.update(c.target, c.fields);
    case 'batch_qty':
      if (KEPT.includes(c.reason)) await db.events.put({ id: c.id, batch_id: c.target, delta: c.delta, reason: c.reason, at: c.at, by });
      return db.batches.where('id').equals(c.target).modify((b) => {
        b.qty = Math.max(0, b.qty + c.delta);
        b.last_reason = c.reason;
        b.last_by = by;
        b.last_at = c.at;
      });
    case 'setting':
      return db.settings.put({ key: c.key, value: c.value });
  }
}

const changed = new EventTarget();
export const onChange = (f: () => void) => changed.addEventListener('change', f);

/** Applies changes on this phone straight away and queues them for the server. */
export async function commit(...all: What[]) {
  await db.transaction('rw', [db.products, db.batches, db.settings, db.outbox, db.kv, db.events], async () => {
    for (const what of all) {
      const change = { ...what, id: uuid(), at: Date.now() } as Change;
      await applyLocal(change);
      await db.outbox.add({ change });
    }
  });
  changed.dispatchEvent(new Event('change'));
}

export type SyncReply = { cursor: number; products: Product[]; batches: Batch[]; settings: Record<string, unknown>; events?: StockEvent[]; rejected: { id: string; error: string }[] };

const targetOf = (c: Change) =>
  c.kind === 'product_add' ? c.product.id : c.kind === 'batch_add' ? c.batch.id : c.kind === 'setting' ? c.key : c.target;

/** Takes in the server's rows, then puts back any changes it hasn't seen yet. */
export async function absorb(reply: SyncReply, sent: number[]) {
  await db.transaction('rw', [db.products, db.batches, db.settings, db.outbox, db.photos, db.kv, db.events], async () => {
    await db.outbox.bulkDelete(sent);
    if (reply.rejected.length) {
      // The server disagreed with something we'd already shown, so start from its copy.
      console.warn('Changes the server refused', reply.rejected);
      await Promise.all([db.products.clear(), db.batches.clear(), db.settings.clear(), db.events.clear()]);
      await db.kv.bulkPut([{ key: 'cursor', value: 0 }, { key: 'history', value: -1 }]);
      return;
    }
    await db.products.bulkPut(reply.products);
    // The server drops a used-up entry's date photo after a while, so this phone's copy goes too.
    const had = await db.batches.bulkGet(reply.batches.map((b) => b.id));
    const dropped = reply.batches.flatMap((b, i) => (b.qty === 0 && !b.date_photo_id && had[i]?.date_photo_id) || []);
    if (dropped.length) await db.photos.where('id').anyOf(dropped).and((p) => p.sent === 1).delete();
    await db.batches.bulkPut(reply.batches);
    await db.settings.bulkPut(Object.entries(reply.settings).map(([key, value]) => ({ key, value })));
    if (reply.events) {
      await db.events.bulkPut(reply.events);
      await db.kv.put({ key: 'history', value: reply.cursor });
    }
    await db.kv.put({ key: 'cursor', value: reply.cursor });
    const fresh = new Set([...reply.products, ...reply.batches].map((r) => r.id).concat(Object.keys(reply.settings)));
    for (const { change } of await db.outbox.toArray()) if (fresh.has(targetOf(change))) await applyLocal(change);
  });
}

export async function wipe() {
  await Promise.all(db.tables.map((t) => t.clear()));
  if ('caches' in globalThis) await caches.delete('photos');
}
