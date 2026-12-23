import { useState, type ReactNode } from 'react';
import type { Outcome } from '../add/draft';
import { full, today } from '../dates';
import { sameSticker, type StickerSetting } from '../db';
import { stickerWindows, type Sticker } from '../rules';
import { Opt, Sheet } from '../ui';

/** Each colour once, however many stretches of dates it stands for. */
export function coloursIn(stickers: Sticker[]) {
  const out: Sticker[] = [];
  for (const s of stickers) if (!out.some((o) => sameSticker(o, s))) out.push(s);
  return out;
}

type Props = { setting: StickerSetting; worn: Sticker | null; suggested: Sticker | null; date: string | null; onPick: (s: Sticker | null) => void };

function PickSticker({ setting, worn, suggested, date, onPick, onClose }: Props & { onClose: () => void }) {
  // One no longer in the settings may still be on it.
  const colours = coloursIn([...stickerWindows(setting.config, today()), ...(worn ? [worn] : [])]);
  return (
    <Sheet title="Which sticker?" onClose={onClose}>
      <p className="mut" style={{ fontSize: 17 }}>
        {suggested && date ? `${suggested.name} is suggested for ${full(date)}.` : 'Your colours have no suggestion for this one.'}
      </p>
      <div className="g3" style={{ gap: 12, padding: 6 }}>
        {colours.map((s) => (
          <Tile key={s.bg + s.name} sticker={s} on={sameSticker(s, worn)} onClick={() => onPick(s)} />
        ))}
        <Opt className="mid none" on={!worn} onClick={() => onPick(null)}>
          No sticker
        </Opt>
      </div>
    </Sheet>
  );
}

export const Tile = ({ sticker: s, on, onClick, children }: { sticker: Sticker; on: boolean; onClick: () => void; children?: ReactNode }) => (
  <button type="button" className="opt mid tile" aria-pressed={on} style={{ background: s.bg, color: s.ink }} onClick={onClick}>
    <b className="cond">{s.name}</b>
    {children && <small>{children}</small>}
  </button>
);

/** The sticker something has or is about to get, which can always be changed. */
export function StickerBar({ note, card, ...p }: Props & { note?: string; card?: boolean }) {
  const [open, setOpen] = useState(false);
  const s = p.worn;
  return (
    <>
      <div className={`cond between ${card ? 'stcard' : 'stbar'}`} style={s ? { background: s.bg, color: s.ink } : { background: 'var(--fill)' }}>
        <span role="status">
          <b style={{ fontSize: card ? 27 : 23 }}>{s ? `${s.name} sticker` : 'No sticker'}</b>
          {note && <small>{note}</small>}
        </span>
        <button type="button" className="link" aria-label="Change sticker" onClick={() => setOpen(true)}>
          Change
        </button>
      </div>
      {open && <PickSticker {...p} onPick={(s) => (setOpen(false), p.onPick(s))} onClose={() => setOpen(false)} />}
    </>
  );
}

export function noteFor({ sticker, suggested, why }: Outcome, date: string | null) {
  if (why === 'on') return 'Already on it';
  if (why === 'chosen') return suggested && !sameSticker(sticker, suggested) ? `${suggested.name} is suggested` : 'Your choice';
  if (sticker) return `Suggested for ${full(date!)}`;
  return { freezer: 'Not usually needed in the freezer', too_far: 'This date is past your last colour', gap: 'You have no colour for this date', past: 'This date is before your colours start', no_date: 'There’s no date to go by' }[why!];
}
