import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { stickerFor } from '../add/draft';
import { api, ApiError, refreshMe, useOffline } from '../api';
import { today } from '../dates';
import { commit, db, wipe, type AlertSetting, type StickerSetting, type What } from '../db';
import { pushState, turnOff, turnOn, type PushState } from '../push';
import { stickerWindows } from '../rules';
import { getTheme, setTheme, type Theme } from '../theme';
import { Icon, Nav, Opt, Top, useMe, useStickers } from '../ui';

/** Switches stickers on or off. Turning them on gives dated stock its colours. */
export async function setStickers(setting: StickerSetting) {
  const todo: What[] = [{ kind: 'setting', key: 'stickers', value: setting }];
  if (setting.on)
    for (const b of await db.batches.filter((b) => b.qty > 0 && !!b.expiry && !b.sticker && !b.printed).toArray()) {
      const { sticker } = stickerFor(b.expiry, setting);
      if (sticker) todo.push({ kind: 'batch_edit', target: b.id, fields: { sticker: JSON.stringify(sticker) } });
    }
  await commit(...todo);
}

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
export const defaultAlerts = (): AlertSetting => ({ use_by: 3, best_before: 30, zone: zone() });
const STEPS = { use_by: [1, 3, 5, 7, 14], best_before: [7, 14, 30, 60, 90] };
const PUSH: Record<PushState, string> = {
  on: 'One message in the morning when something needs using',
  off: 'Off',
  blocked: 'Blocked. Allow notifications for Storehouse in your phone’s settings',
  install: 'Add Storehouse to your home screen first, then open it from there',
  none: 'This browser can’t show alerts',
};
const before = (n: number) => (n === 1 ? '1 day before' : `${n} days before`);

export function Settings() {
  const go = useNavigate();
  const me = useMe();
  const stickers = useStickers();
  const offline = useOffline();
  const alerts = useLiveQuery(async () => ((await db.settings.get('alerts'))?.value as AlertSetting | undefined) ?? defaultAlerts(), []);
  const [theme, pickTheme] = useState(getTheme());
  const [problem, setProblem] = useState('');
  const [push, setPush] = useState<PushState>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    refreshMe().catch(() => {});
    pushState().then(setPush, () => setPush('none'));
  }, []);
  if (!me || !stickers || !alerts) return <div className="screen" />;
  const owner = me.user.role === 'owner';

  const alertRow = (key: 'use_by' | 'best_before', name: string) => {
    const steps = STEPS[key];
    const at = Math.max(0, steps.indexOf(alerts[key]));
    const move = (n: number) => {
      const v = steps[Math.min(steps.length - 1, Math.max(0, at + n))]!;
      if (v !== alerts[key]) void commit({ kind: 'setting', key: 'alerts', value: { ...alerts, [key]: v } });
    };
    return (
      <div className="set">
        <span>
          <b>{name}</b>
          <span className="meta" aria-live="polite">
            {before(alerts[key])}
          </span>
        </span>
        <button type="button" className="ib b3" aria-label={`${name}: alert later`} onClick={() => move(-1)}>
          <Icon name="minus" />
        </button>
        <button type="button" className="ib b3" aria-label={`${name}: alert earlier`} onClick={() => move(1)}>
          <Icon name="plus" />
        </button>
      </div>
    );
  };

  async function attempt(f: () => Promise<unknown>) {
    setProblem('');
    try {
      await f();
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Something went wrong');
    }
  }
  async function signOut() {
    const left = (await db.outbox.count()) + (await db.photos.where('sent').equals(0).count());
    if (left && !confirm('Some changes haven’t synced yet and will be lost. Sign out anyway?')) return;
    await attempt(async () => {
      await turnOff().catch(() => {});
      await api('POST', '/auth/sign-out');
      await wipe();
      go('/', { replace: true });
    });
  }

  return (
    <div className="screen">
      <div className="head" style={{ paddingBottom: 0 }}>
        <h1>Settings</h1>
      </div>
      <div className="scroll" style={{ paddingBottom: 24 }}>
        <h2 className="h" style={{ paddingTop: 16 }}>
          Stickers
        </h2>
        <div className="list">
          <div className="set">
            <span>
              <b>Use coloured stickers</b>
              <span className="meta">{owner ? 'A colour for each stretch of time' : `${stickers.on ? 'On' : 'Off'}. Only the owner can change this`}</span>
            </span>
            {owner && (
              <button type="button" className="sw" role="switch" aria-label="Use coloured stickers" aria-checked={stickers.on} onClick={() => void setStickers({ ...stickers, on: !stickers.on })} />
            )}
          </div>
          {stickers.on && (
            <button type="button" className="set" onClick={() => go('/settings/stickers')}>
              <span>
                <b>Colours and dates</b>
                <span style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 8 }}>
                  {stickerWindows(stickers.config, today()).map((c) => (
                    <span key={c.id} className="swatch" style={{ width: 30, height: 20, background: c.bg }} />
                  ))}
                </span>
              </span>
              <Icon name="next" />
            </button>
          )}
        </div>
        <h2 className="h">Alerts</h2>
        <div className="list">
          {push && (
            <div className="set">
              <span>
                <b>Alerts on this phone</b>
                <span className="meta">{PUSH[push]}</span>
              </span>
              {(push === 'on' || push === 'off') && (
                <button
                  type="button"
                  className="sw"
                  role="switch"
                  aria-label="Alerts on this phone"
                  aria-checked={push === 'on'}
                  disabled={offline || busy}
                  onClick={async () => {
                    setBusy(true);
                    await attempt(async () => setPush(await (push === 'on' ? turnOff() : turnOn())));
                    setBusy(false);
                  }}
                />
              )}
            </div>
          )}
          {alertRow('use_by', 'Use by')}
          {alertRow('best_before', 'Best before')}
        </div>
        <h2 className="h">Household</h2>
        <div className="list">
          {me.members.map((m) => (
            <div className="set" key={m.id}>
              <span>
                <b>{m.name || 'Just joined'}</b>
              </span>
              {owner && m.id !== me.user.id ? (
                <button
                  type="button"
                  className="link"
                  aria-label={`Remove ${m.name}`}
                  onClick={() => confirm(`Remove ${m.name || 'this person'} from the household? They’ll be signed out, and any invite links you’ve sent will stop working.`) && void attempt(() => api('DELETE', `/members/${m.id}`).then(refreshMe))}
                >
                  Remove
                </button>
              ) : (
                <span className="mut">{m.id === me.user.id ? 'You' : m.role === 'owner' ? 'Owner' : 'Member'}</span>
              )}
            </div>
          ))}
        </div>
        <div style={{ padding: '12px 16px' }}>
          {owner && (
            <button type="button" className="b b2" style={{ marginBottom: 8 }} disabled={offline} onClick={() => go('/settings/invite')}>
              Invite someone
            </button>
          )}
          {/* Anyone can connect an app with their own sign-in; the owner sees them all. */}
          <button type="button" className="b b3" disabled={offline} onClick={() => go('/settings/apps')}>
            Connected apps
          </button>
        </div>
        <h2 className="h">Account</h2>
        <div className="list">
          <div className="set" style={{ display: 'block' }}>
            <b>Appearance</b>
            <div className="g3" style={{ marginTop: 8 }}>
              {([['system', 'Same as phone'], ['light', 'Light'], ['dark', 'Dark']] as [Theme, string][]).map(([t, label]) => (
                <Opt key={t} className="mid" on={theme === t} onClick={() => (setTheme(t), pickTheme(t))}>
                  {label}
                </Opt>
              ))}
            </div>
          </div>
          <button type="button" className="set" disabled={offline} onClick={() => void signOut()}>
            <span>
              <b>Sign out</b>
              <span className="meta">{offline ? 'You need to be online for this' : me.user.email}</span>
            </span>
          </button>
        </div>
        {problem && (
          <p className="err" role="alert" style={{ margin: 16 }}>
            {problem}
          </p>
        )}
      </div>
      <Nav />
    </div>
  );
}

export function Invite() {
  const go = useNavigate();
  const [link, setLink] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => {
    api<{ token: string }>('POST', '/invites')
      .then((r) => setLink(`${location.origin}/join/${r.token}`))
      .catch((e: Error) => setNote(e.message));
  }, []);
  async function share() {
    try {
      if (navigator.share) return await navigator.share({ title: 'Join our Storehouse', url: link });
      await navigator.clipboard.writeText(link);
      setNote('Link copied');
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setNote('Press and hold the link to copy it');
    }
  }
  return (
    <div className="screen">
      <Top title="Invite someone" backLabel="Back to settings" onBack={() => go('/settings')} />
      <div className="scroll pad">
        <h1>Share one store cupboard</h1>
        <p style={{ fontSize: 20 }}>Anyone with this link can see your stock, add to it and use things up.</p>
        <div className="card" style={{ border: '1.5px solid var(--mut)', fontWeight: 600, overflowWrap: 'anywhere', userSelect: 'all' }}>{link || '…'}</div>
        <p className="mut">The link stops working after 7 days.</p>
        <p role="status" style={{ fontWeight: 600 }}>
          {note}
        </p>
      </div>
      <div className="foot">
        <button type="button" className="b b1 xl" disabled={!link} onClick={share}>
          {'share' in navigator ? 'Share link' : 'Copy link'}
        </button>
        <button type="button" className="b b2" onClick={() => go('/settings')}>
          Done
        </button>
      </div>
    </div>
  );
}
