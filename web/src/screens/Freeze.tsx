import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { commit, uuid } from '../db';
import { addDays, addMonths, full, today } from '../dates';
import { change, dateKnown, whenFrozen, whenThawed } from '../keep';
import { HowMany, nameOf, Opt, PickPlace, placesOf, Top, useItem, useItems, type Item } from '../ui';
import { tell } from './Item';

const isFreezer = (place: string) => /freez/i.test(place);
/** Tins and washing powder don't go in the freezer, and defrosted food shouldn't go back in. */
export const canFreeze = (b: Item) =>
  b.qty > 0 && dateKnown(b) && !b.frozen_on && !b.thawed_on && !isFreezer(b.location) && !['Tins', 'Supplies'].includes(b.product.category) &&
  !(b.expiry_type === 'use_by' && !!b.expiry && b.expiry < today());
export const canThaw = (b: Item) => b.qty > 0 && dateKnown(b) && (!!b.frozen_on || isFreezer(b.location));

export function Freeze({ thaw = false }: { thaw?: boolean }) {
  const item = useItem();
  const items = useItems();
  if (item === undefined || !items) return <div className="screen" />;
  return item && (thaw ? canThaw(item) : canFreeze(item)) ? <Form item={item} items={items} thaw={thaw} /> : <Navigate to={item ? `/item/${item.id}` : '/'} replace />;
}

function Form({ item, items, thaw }: { item: Item; items: Item[]; thaw: boolean }) {
  const go = useNavigate();
  const places = placesOf(items);
  // The last place something was frozen, or else one that sounds right.
  const usual = [...items].sort((a, b) => (b.frozen_on ?? '').localeCompare(a.frozen_on ?? '')).find((b) => b.frozen_on)?.location;
  const guess = thaw ? places.find((p) => /fridge/i.test(p) && !isFreezer(p)) : (usual ?? places.find(isFreezer));
  const [n, setN] = useState(item.qty);
  const [to, setTo] = useState(guess ?? '');
  const [within, setWithin] = useState(thaw ? 1 : 3);
  const [busy, setBusy] = useState(false);
  const dest = to.trim();
  const date = thaw ? addDays(today(), within) : within ? addMonths(today(), within) : null;

  async function save() {
    if (!dest || busy) return;
    setBusy(true);
    const { todo, back } = change(item, n, { ...(thaw ? whenThawed(item, within) : whenFrozen(item, within)), location: dest }, uuid());
    await commit(...todo);
    const some = n < item.qty ? ` ${n}. ${n === 1 ? 'It has its' : 'They have their'} own line in your stock.` : '.';
    tell(item.id, { said: (thaw ? 'Defrosting' : 'Frozen') + some, back });
    go(-1);
  }
  const options = thaw ? ([[1, '1 day'], [2, '2 days'], [3, '3 days']] as const) : ([[1, '1 month'], [3, '3 months'], [6, '6 months'], [0, 'No date']] as const);
  return (
    <form className="screen" onSubmit={(e) => (e.preventDefault(), void save())}>
      <Top title={`${thaw ? 'Defrost' : 'Freeze'} ${nameOf(item.product)}`} icon="cross" backLabel="Cancel" onBack={() => go(-1)} />
      <div className="scroll pad" style={{ gap: 14 }}>
        {item.qty > 1 && (
          <>
            <h2 style={{ fontSize: 26 }}>How many?</h2>
            <HowMany n={n} max={item.qty} onChange={setN} />
          </>
        )}
        <h2 style={{ fontSize: 26 }}>Use it within</h2>
        <div className={thaw ? 'g3' : 'g2'}>
          {options.map(([k, label]) => (
            <Opt key={k} className="mid" on={within === k} onClick={() => setWithin(k)}>
              {label}
            </Opt>
          ))}
        </div>
        <p className="mut" style={{ fontSize: 17 }}>
          {date ? `By ${full(date)}. ` : ''}
          {thaw ? 'Most things need using within a day of defrosting, and shouldn’t be frozen again.' : 'Frozen food stays safe, but slowly gets less nice.'}
        </p>
        <h2 style={{ fontSize: 26, marginTop: 10 }}>Where is it going?</h2>
        <PickPlace places={places} to={to} onPick={setTo} placeholder={thaw ? 'Such as Fridge' : 'Such as Freezer'} />
      </div>
      <div className="foot">
        <button type="submit" className="b b1 xl" disabled={!dest || busy}>
          {dest ? `${thaw ? 'Defrost' : 'Freeze'} ${item.qty > 1 ? n : 'it'} in ${dest}` : 'Say where it’s going'}
        </button>
      </div>
    </form>
  );
}
