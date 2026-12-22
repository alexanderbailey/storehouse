import 'fake-indexeddb/auto';
import { beforeEach, expect, test } from 'vitest';
import { absorb, commit, db, wipe, type Batch, type Product } from './db';

const product: Product = { id: 'p', barcode: null, name: 'Beans', brand: '', size: '', category: 'Tins', photo_id: null, label_state: 'set' } as Product;
const batch = { id: 'b', product_id: 'p', qty: 6, expiry: '2027-03-14', expiry_type: 'best_before', location: 'Garage', sticker: null, date_photo_id: null, date_state: 'set' } as unknown as Batch;
const seqs = async () => (await db.outbox.toCollection().primaryKeys()) as number[];

beforeEach(wipe);

test('changes made while a sync is in flight are kept', async () => {
  await commit({ kind: 'product_add', product }, { kind: 'batch_add', batch });
  const sent = await seqs();
  await commit({ kind: 'batch_qty', target: 'b', delta: -1, reason: 'used' });
  const server = { ...(await db.batches.get('b'))!, qty: 5 }; // someone else used one too
  await absorb({ cursor: 3, products: [], batches: [server], settings: {}, rejected: [] }, sent);
  expect((await db.batches.get('b'))!.qty).toBe(4);
  expect(await db.outbox.count()).toBe(1);
});
test('your own change is never counted twice', async () => {
  await commit({ kind: 'product_add', product }, { kind: 'batch_add', batch }, { kind: 'batch_qty', target: 'b', delta: -2, reason: 'used' });
  const server = (await db.batches.get('b'))!;
  await absorb({ cursor: 3, products: [], batches: [server], settings: {}, rejected: [] }, await seqs());
  expect((await db.batches.get('b'))!.qty).toBe(4);
  expect(await db.outbox.count()).toBe(0);
});
