import { useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { addMonths, period, today } from '../dates';
import { commit, uuid, type StickerSetting } from '../db';
import { asShown, stickerProblem, stickerSchedule, stickerWindows, trimEnd, withoutColour, type Colour, type StickerConfig } from '../rules';
import { Icon, Top, useMe, useStickers } from '../ui';

const PALETTE: [string, string][] = [
  ['Red', '#c4231c'], ['Orange', '#f2820f'], ['Yellow', '#f9d71c'], ['Green', '#1b7f41'], ['Blue', '#1f5fbf'],
  ['Purple', '#663a9e'], ['Pink', '#f49ac1'], ['White', '#ffffff'], ['Brown', '#7a4a2b'], ['Black', '#151817'],
];

export function Colours() {
  const go = useNavigate();
  const me = useMe();
  const stickers = useStickers();
  if (!me || !stickers) return <div className="screen" />;
  if (!stickers.on) return <Navigate to="/settings" replace />;
  const owner = me.user.role === 'owner';
  const all = stickerSchedule(stickers.config, today());
  const gaps = new Set(stickers.config.colours.filter((c) => c.gap).map((c) => c.id));
  const last = all.at(-1)!;
  return (
    <div className="screen">
      <Top title="Colours and dates" backLabel="Back to settings" onBack={() => go('/settings')} />
      <div className="scroll pad" style={{ gap: 8 }}>
        <p className="mut" style={{ paddingBottom: 6 }}>
          {owner ? 'Match these to the stickers you own. Tap one to change it.' : 'Only the owner can change these.'}
        </p>
        {all.map((c) => (
          <button
            key={c.id}
            type="button"
            className="cond stcard"
            disabled={!owner}
            style={{ minHeight: 76, ...(gaps.has(c.id) ? { border: '2px dashed var(--mut)', boxShadow: 'none', color: 'var(--mut)' } : { background: c.bg, color: c.ink }), display: 'flex', alignItems: 'center', gap: 12 }}
            onClick={() => go(`/settings/stickers/${c.id}`)}
          >
            <b style={{ fontSize: 26, flex: 1 }}>{gaps.has(c.id) ? 'No colour' : c.name}</b>
            <span style={{ fontSize: 20, fontWeight: 600, textAlign: 'right' }}>{period(c.start, c.end)}</span>
            {owner && <Icon name="next" />}
          </button>
        ))}
        {owner && (
          <button type="button" className="b b2" style={{ marginTop: 8 }} onClick={() => go('/settings/stickers/new')}>
            <Icon name="plus" />
            Add a colour
          </button>
        )}
        <p className="mut" style={{ fontSize: 17, paddingTop: 8 }}>
          After {period(last.start, last.end)} the colours start again from {stickerWindows(stickers.config, today())[0]!.name.toLowerCase()}.
        </p>
      </div>
    </div>
  );
}

export function EditColour() {
  const { id } = useParams();
  const me = useMe();
  const stickers = useStickers();
  if (!me || !stickers) return <div className="screen" />;
  const known = id === 'new' || stickers.config.colours.some((c) => c.id === id);
  if (me.user.role !== 'owner' || !known) return <Navigate to="/settings" replace />;
  return <Editor key={id} id={id!} setting={stickers} />;
}

function withNew(shown: StickerConfig): [StickerConfig, string] {
  const config = trimEnd(shown);
  const [name, bg] = PALETTE.find(([, bg]) => !config.colours.some((c) => c.bg === bg && !c.gap)) ?? PALETTE[0]!;
  const c: Colour = { id: uuid(), name, bg, months: config.colours.at(-1)?.months ?? 6 };
  return [{ ...config, colours: [...config.colours, c] }, c.id];
}

function Editor({ id: asked, setting }: { id: string; setting: StickerSetting }) {
  const go = useNavigate();
  const [[config, id], setAll] = useState(() => {
    const config = asShown(setting.config, today());
    // Opening a gap offers the colour it had.
    return asked === 'new' ? withNew(config) : ([{ ...config, colours: config.colours.map((c) => (c.id === asked ? { ...c, gap: false } : c)) }, asked] as [StickerConfig, string]);
  });
  const wasGap = !!setting.config.colours.find((c) => c.id === asked)?.gap;
  const setConfig = (c: StickerConfig) => setAll([c, id]);
  const at = config.colours.findIndex((c) => c.id === id);
  const colour = config.colours[at]!;
  const change = (v: Partial<Colour>) => setConfig({ ...config, colours: config.colours.map((c) => (c.id === id ? { ...c, ...v } : c)) });
  const problem = stickerProblem(config);
  const shown = problem ? undefined : stickerWindows(config, today()).find((w) => w.id === id);
  const before = config.colours.slice(0, at).reduce((n, c) => n + c.months, 0);
  const leave = () => go('/settings/stickers');
  async function save(next = config) {
    // Existing entries keep the colour already on them, so only the setting changes.
    await commit({ kind: 'setting', key: 'stickers', value: { ...setting, config: next } });
    leave();
  }
  function swap(by: number) {
    const colours = [...config.colours];
    [colours[at], colours[at + by]] = [colours[at + by]!, colours[at]!];
    setConfig({ ...config, colours });
  }
  return (
    <form className="screen" onSubmit={(e) => (e.preventDefault(), problem || void save())}>
      <Top title={asked === 'new' ? 'Add a colour' : wasGap ? 'Use a colour here' : 'Change sticker'} backLabel="Back to colours" onBack={leave} />
      <div className="scroll pad">
        <div className="cond stcard" style={{ padding: '22px 18px', background: colour.bg, color: shown?.ink }}>
          <b style={{ display: 'block', fontSize: 54, lineHeight: 1, overflowWrap: 'anywhere' }}>{colour.name || '…'}</b>
          <span style={{ fontSize: 26, fontWeight: 600 }}>{shown && period(shown.start, shown.end)}</span>
        </div>
        <div className="fld" role="group" aria-label="Colour">
          Colour
          <div className="g5">
            {PALETTE.map(([name, bg]) => {
              const on = colour.bg === bg;
              return (
                <button
                  key={bg}
                  type="button"
                  aria-label={name}
                  aria-pressed={on}
                  onClick={() => change({ name, bg })}
                  style={{ height: 58, borderRadius: 10, background: bg, color: ['#f2820f', '#f9d71c', '#f49ac1', '#ffffff'].includes(bg) ? '#151817' : '#fff', boxShadow: on ? '0 0 0 3px var(--bg), 0 0 0 6px var(--ink)' : 'inset 0 0 0 1.5px var(--mut)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                >
                  {on && <Icon name="tick" large />}
                </button>
              );
            })}
          </div>
        </div>
        <label className="fld">
          Or match your own
          <input type="color" value={colour.bg} style={{ padding: 6 }} onChange={(e) => change({ bg: e.target.value })} />
        </label>
        <label className="fld">
          Name
          <input type="text" maxLength={30} value={colour.name} onChange={(e) => change({ name: e.target.value })} />
        </label>
        <div className="fld" role="group" aria-label="How long it covers">
          How long it covers
          <div className="step">
            <button type="button" aria-label="One month shorter" onClick={() => change({ months: Math.max(1, colour.months - 1) })}>
              <Icon name="minus" />
            </button>
            <b className="cond">{colour.months === 1 ? '1 month' : `${colour.months} months`}</b>
            <button type="button" aria-label="One month longer" onClick={() => change({ months: Math.min(60, colour.months + 1) })}>
              <Icon name="plus" />
            </button>
          </div>
        </div>
        <label className="fld">
          Starts on
          <input type="date" value={shown?.start ?? ''} min="2000-01-01" max="2099-12-31" onChange={(e) => e.target.value >= '2000' && setConfig({ ...config, start: addMonths(e.target.value, -before) })} />
        </label>
        <p className="mut" style={{ fontSize: 17 }}>
          Changing how long it covers, or when it starts, moves other colours too. Things already stickered keep the colour they have.
        </p>
        <div className="g2">
          <button type="button" className="b b3" disabled={at === 0} onClick={() => swap(-1)}>
            Move earlier
          </button>
          <button type="button" className="b b3" disabled={at === config.colours.length - 1} onClick={() => swap(1)}>
            Move later
          </button>
        </div>
        {asked !== 'new' && !wasGap && config.colours.filter((c) => !c.gap).length > 1 && (
          <div className="stack">
            <button type="button" className="b b2" onClick={() => void save(withoutColour(asShown(setting.config, today()), id, today()))}>
              Remove this colour
            </button>
            <p className="mut" style={{ fontSize: 17 }}>
              The other colours keep their dates.
            </p>
          </div>
        )}
      </div>
      <div className="foot">
        {problem && (
          <p className="err" role="alert">
            {problem}
          </p>
        )}
        <button type="submit" className="b b1 xl" disabled={!!problem}>
          Save sticker
        </button>
      </div>
    </form>
  );
}
