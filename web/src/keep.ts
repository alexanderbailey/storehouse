import type { Batch, ExpiryType, NewBatch, What } from './db';
import { addDays, addMonths, today } from './dates';

/** Opening, freezing or defrosting something changes when it needs using. The date it had before is kept alongside. */
type Dated = Pick<Batch, 'expiry' | 'expiry_type' | 'date_state'> & Partial<Pick<Batch, 'printed' | 'thawed_on' | 'frozen_on'>>;
type Printed = { expiry: string | null; type: ExpiryType };
type Dates = Pick<NewBatch, 'expiry' | 'expiry_type' | 'date_state' | 'printed'>;

export const printedOf = (b: Partial<Pick<Batch, 'printed'>>): Printed | null => (b.printed ? JSON.parse(b.printed) : null);
/** The date that decides its sticker, which never changes for the last few days or a spell in the freezer. */
export const labelDate = (b: Dated) => (b.printed ? printedOf(b)!.expiry : b.expiry);
// Homemade things only ever had the day they were frozen, so there's no printed date to keep.
const keep = (b: Dated) => b.printed ?? JSON.stringify({ expiry: b.frozen_on ? null : b.expiry, type: b.expiry_type });
const dates = ({ expiry, type }: Printed, printed: string | null): Dates => ({ expiry, expiry_type: type, date_state: expiry ? 'set' : 'none', printed });

/** Dates still being read from a photo have to be settled first. */
export const dateKnown = (b: Pick<Batch, 'date_state'>) => b.date_state === 'set' || b.date_state === 'none';

/** Whichever comes first: the printed date, or so many days after opening. 0 days goes by the printed date alone. */
export function afterOpening(b: Dated, openedOn: string, days: number): Dates {
  // Something defrosted has already lost its printed date, so go on from the one it has now.
  const from: Printed = b.thawed_on ? { expiry: b.expiry, type: b.expiry_type } : (printedOf(b) ?? { expiry: b.expiry, type: b.expiry_type });
  const unchanged = dates(from, b.thawed_on ? (b.printed ?? null) : null);
  if (!days) return unchanged;
  const due = addDays(openedOn, days);
  // A best before that had already gone by when it was opened says nothing about how long it keeps now.
  const gone = from.type === 'best_before' && !!from.expiry && from.expiry < openedOn;
  if (from.expiry && from.expiry <= due && !gone) return unchanged;
  return dates({ expiry: due, type: 'use_by' }, keep(b));
}

/** Freezing stops the clock, so what's left is a rough date for quality. 0 months is no date at all. */
export const whenFrozen = (b: Dated, months: number) => ({
  ...dates({ expiry: months ? addMonths(today(), months) : null, type: 'best_before' }, keep(b)), frozen_on: today(), thawed_on: null,
});
export const whenThawed = (b: Dated, days: number) => ({
  ...dates({ expiry: addDays(today(), days), type: 'use_by' }, keep(b)), frozen_on: null, thawed_on: today(),
});

const COPIED = ['product_id', 'location', 'expiry', 'expiry_type', 'date_state', 'date_photo_id', 'sticker', 'open', 'opened_on', 'printed', 'frozen_on', 'thawed_on', 'sealed_on'] as const;

/** Changes some or all of an entry. Part of one becomes an entry of its own. Also gives what would undo it. */
export function change(b: Batch, n: number, fields: Partial<Omit<NewBatch, 'id' | 'qty'>>, id: string): { todo: What[]; back: What[] } {
  if (n >= b.qty) {
    const old = Object.fromEntries(Object.keys(fields).map((k) => [k, b[k as keyof Batch] ?? null]));
    return { todo: [{ kind: 'batch_edit', target: b.id, fields }], back: [{ kind: 'batch_edit', target: b.id, fields: old }] };
  }
  const copy = Object.fromEntries(COPIED.map((k) => [k, b[k] ?? null])) as Omit<NewBatch, 'id' | 'qty'>;
  const qty = (target: string, delta: number): What => ({ kind: 'batch_qty', target, delta, reason: 'moved' });
  return {
    todo: [qty(b.id, -n), { kind: 'batch_add', reason: 'moved', batch: { ...copy, ...fields, id, qty: n } }],
    back: [qty(id, -n), qty(b.id, n)],
  };
}

export const isFreezer = (place: string) => /freez/i.test(place);
