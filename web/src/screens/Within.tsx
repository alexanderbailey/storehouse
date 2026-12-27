import { useState } from 'react';
import { addDays, full, today } from '../dates';
import { Icon, Opt } from '../ui';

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
        <input type="date" value={on} min="2000-01-01" max={today()} onChange={(e) => e.target.value >= '2000' && e.target.value <= today() && onPick(e.target.value)} />
      </label>
    </div>
  );
}

/** Asked when opening something, and remembered for the next one. `opened` also asks when that was. */
export function Within({ days: known, dated, sealed, opened, due, onSave, onClose }: {
  days: number | null;
  dated: boolean;
  /** Canned at home, so there's no packet to go by. */
  sealed: boolean;
  opened?: string;
  /** The date it would end up with. */
  due: (days: number, on: string) => string | null;
  onSave: (days: number, on: string) => void;
  onClose: () => void;
}) {
  const [days, setDays] = useState(known);
  const [on, setOn] = useState(opened ?? today());
  const date = days === null ? null : due(days, on);
  return (
    <div className="veil" onClick={onClose} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="Once it’s open, use within" onClick={(e) => e.stopPropagation()}>
        <div className="between" style={{ alignItems: 'center' }}>
          <h2 style={{ fontSize: 26 }}>Once it’s open, use within</h2>
          <button type="button" className="ib" aria-label="Cancel" autoFocus onClick={onClose}>
            <Icon name="cross" />
          </button>
        </div>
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
        <button type="button" className="b b1" disabled={days === null} onClick={() => days !== null && onSave(days, on)}>
          {opened ? 'Save' : 'Open it'}
        </button>
      </div>
    </div>
  );
}
