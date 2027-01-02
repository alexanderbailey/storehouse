import { useState } from 'react';
import { addDays, full, today } from '../dates';
import type { Left } from '../db';
import { DateInput, Icon, Opt, PickLeft, Sheet } from '../ui';

const DAYS = [1, 2, 3, 5, 7];
const say = (n: number) => (n === 1 ? '1 day' : `${n} days`);

/** How long something keeps once it's open. 0 means until the printed date. */
export function PickDays({ days, dated, sealed, onPick }: { days: number | null; dated: boolean; sealed?: boolean; onPick: (n: number) => void }) {
  const [other, setOther] = useState(!!days && !DAYS.includes(days));
  return (
    <div className="stack" role="group" aria-label="Use within">
      <div className="g3">
        {DAYS.map((n) => (
          <Opt key={n} className="mid" on={!other && days === n} onClick={() => (setOther(false), onPick(n))}>
            {say(n)}
          </Opt>
        ))}
        <Opt className="mid" on={other && days !== 0} onClick={() => (setOther(true), onPick(days || 14))}>
          Other
        </Opt>
      </div>
      {other && !!days && (
        <div className="step">
          <button type="button" aria-label="One day fewer" onClick={() => onPick(Math.max(1, days - 1))}>
            <Icon name="minus" />
          </button>
          <b className="cond">{say(days)}</b>
          <button type="button" aria-label="One day more" onClick={() => onPick(Math.min(365, days + 1))}>
            <Icon name="plus" />
          </button>
        </div>
      )}
      <Opt className="mid" on={days === 0} onClick={() => (setOther(false), onPick(0))}>
        {!dated ? 'No limit' : sealed ? 'Keep the date it has' : 'Keep the printed date'}
      </Opt>
    </div>
  );
}

const FROZEN = [[1, '1 month'], [3, '3 months'], [6, '6 months'], [0, 'No date']] as const;
const SEALED = [[12, '1 year'], [24, '2 years'], [36, '3 years'], [60, '5 years'], [120, '10 years'], [0, 'No date']] as const;

/** Roughly how long something frozen, or canned at home, stays nice. 0 is no date, and null is one of their own. */
export const PickMonths = ({ months, sealed, onPick }: { months: number | null; sealed?: boolean; onPick: (n: number) => void }) => (
  <div className={sealed ? 'g3' : 'g2'} role="group" aria-label="Use within">
    {(sealed ? SEALED : FROZEN).map(([k, label]) => (
      <Opt key={k} className="mid" on={months === k} onClick={() => onPick(k)}>
        {label}
      </Opt>
    ))}
  </div>
);

export function PickOpened({ on, onPick }: { on: string; onPick: (d: string) => void }) {
  const yesterday = addDays(today(), -1);
  return (
    <div className="stack">
      <div className="g2">
        <Opt className="mid" on={on === today()} onClick={() => onPick(today())}>
          Today
        </Opt>
        <Opt className="mid" on={on === yesterday} onClick={() => onPick(yesterday)}>
          Yesterday
        </Opt>
      </div>
      <label className="fld">
        Or another day
        <DateInput value={on} max={today()} onChange={onPick} />
      </label>
    </div>
  );
}

/**
 * Asked when opening something: how much is left, and how long it keeps, which is remembered for the next one.
 * With `opened` it's open already, so it asks when that was instead of how much is left.
 */
export function Within({ title, days: known, limited, dated, sealed, opened, due, onSave, onClose }: {
  title: string;
  days: number | null;
  /** Whether opening it changes how long it keeps. Frozen things keep either way. */
  limited: boolean;
  dated: boolean;
  /** Canned at home, so there's no packet to go by. */
  sealed: boolean;
  opened?: string;
  /** The date it would end up with. */
  due: (days: number, on: string) => string | null;
  onSave: (days: number | null, on: string, left: Left) => void;
  onClose: () => void;
}) {
  const [days, setDays] = useState(known);
  const [on, setOn] = useState(opened ?? today());
  const [left, setLeft] = useState<Left>('most');
  const date = days === null ? null : due(days, on);
  return (
    <Sheet title={title} onClose={onClose}>
      {!opened && (
        <>
          <b style={{ fontWeight: 600 }}>How much is left in it?</b>
          <PickLeft left={left} onPick={setLeft} />
        </>
      )}
      {limited && (
        <>
          {!opened && <b style={{ fontWeight: 600, marginTop: 8 }}>Once it’s open, use within</b>}
          <PickDays days={days} dated={dated} sealed={sealed} onPick={setDays} />
          {opened && (
            <>
              <b style={{ fontWeight: 600, marginTop: 6 }}>When was it opened?</b>
              <PickOpened on={on} onPick={setOn} />
            </>
          )}
          <p className="mut" style={{ fontSize: 17 }} aria-live="polite">
            {days === null ? (sealed ? 'Keep it in the fridge once it’s open. We’ll remember this for next time.' : 'The packet usually says. We’ll remember it for next time.') : date ? `That makes it ${full(date)}.` : 'It won’t have a date.'}
          </p>
        </>
      )}
      <button type="button" className="b b1" disabled={limited && days === null} onClick={() => onSave(limited ? days : null, on, left)}>
        {opened ? 'Save' : 'Open it'}
      </button>
    </Sheet>
  );
}
