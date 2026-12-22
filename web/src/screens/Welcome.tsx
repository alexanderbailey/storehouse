import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router';
import { api, ApiError, refreshMe, sync } from '../api';
import { locale, period, today } from '../dates';
import { commit, db } from '../db';
import { defaultStickers, stickerWindows } from '../rules';
import { Icon, useMe } from '../ui';
import { setStickers } from './Settings';

function useForm(send: () => Promise<unknown>) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      await send();
    } catch (x) {
      setProblem(x instanceof ApiError ? (x.status ? x.message : 'You need to be online to sign in') : 'Something went wrong');
    }
    setBusy(false);
  }
  const error = problem && (
    <p className="err" role="alert">
      {problem}
    </p>
  );
  return { busy, submit, error };
}

export function SignIn({ invite, header }: { invite?: string; header?: ReactNode }) {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const ask = useForm(async () => {
    await api('POST', '/auth/start', { email, invite });
    setSent(true);
  });
  const enter = useForm(async () => {
    await api('POST', '/auth/verify', { email, code, invite });
    // Stay on this screen until the household's settings are here to decide what comes next.
    await db.kv.put({ key: 'signed_out', value: true });
    await refreshMe();
    await sync();
    await db.kv.delete('signed_out');
  });
  return (
    <div className="screen">
      {header ?? (
        <div style={{ background: 'var(--ink)', color: 'var(--inv)', padding: '36px 20px 30px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <svg viewBox="106 86 300 326" aria-hidden="true" fill="currentColor" style={{ width: 66, height: 72 }}>
            <path fillRule="evenodd" d="M242 97a25 25 0 0 1 28 0l118 79a25 25 0 0 1 11 21v187a22 22 0 0 1-22 22H135a22 22 0 0 1-22-22V197a25 25 0 0 1 11-21zM256 129 145 203v73h222v-73zM145 300v74h222v-74z" />
            <path d="M171 280v-41a9 9 0 0 1 9-9h52a9 9 0 0 1 9 9v41zM263 280v-60a9 9 0 0 1 9-9h40a9 9 0 0 1 9 9v60zM271 181h42a5 5 0 0 1 5 5v12h-52v-12a5 5 0 0 1 5-5zM169 378v-47a9 9 0 0 1 9-9h80a9 9 0 0 1 9 9v47zM289 378v-33a9 9 0 0 1 9-9h36a9 9 0 0 1 9 9v33z" />
          </svg>
          <h1 style={{ fontSize: 52 }}>Storehouse</h1>
          <p style={{ fontSize: 22, lineHeight: 1.25 }}>Know what you’ve got, where it is, and what to eat first.</p>
        </div>
      )}
      {sent ? (
        <form className="scroll pad" style={{ paddingTop: 24 }} onSubmit={enter.submit}>
          <p style={{ fontSize: 20 }}>
            If <b>{email.trim()}</b> can sign in here, we’ve emailed it a 6-digit code.
          </p>
          <label className="fld">
            Your code
            <input
              className="cond"
              style={{ fontSize: 32, letterSpacing: '.2em' }}
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            />
          </label>
          {enter.error || ask.error}
          <button type="submit" className="b b1 xl" disabled={enter.busy || code.length < 6}>
            {enter.busy ? 'Signing in…' : 'Sign in'}
          </button>
          <button type="button" className="b b2" onClick={() => (setSent(false), setCode(''))}>
            Use a different email
          </button>
          <button type="button" className="link" style={{ alignSelf: 'center' }} disabled={ask.busy} onClick={() => void ask.submit()}>
            Send another code
          </button>
        </form>
      ) : (
        <form className="scroll pad" style={{ paddingTop: 24 }} onSubmit={ask.submit}>
          <label className="fld">
            Your email
            <input type="email" autoComplete="email" required placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          {ask.error}
          <button type="submit" className="b b1 xl" disabled={ask.busy}>
            {ask.busy ? 'Sending…' : 'Email me a code'}
          </button>
          {!invite && (
            <p className="mut" style={{ textAlign: 'center' }}>
              Got an invite? Open the link you were sent.
            </p>
          )}
        </form>
      )}
    </div>
  );
}

export function Join() {
  const { token } = useParams();
  const go = useNavigate();
  const me = useMe();
  const [info, setInfo] = useState<{ invited_by: string; people: string[]; items: number } | null>();
  const [problem, setProblem] = useState('');
  const [joining, setJoining] = useState(false);
  const joined = !!me;
  useEffect(() => {
    api<NonNullable<typeof info>>('GET', `/invites/${token}`)
      .then(setInfo)
      .catch((e: ApiError) => (setInfo(null), setProblem(e.status === 404 ? 'This invite link has run out. Ask for a new one.' : e.message)));
  }, [token]);
  useEffect(() => {
    if (joined) go('/', { replace: true });
  }, [joined, go]);
  if (joined || info === undefined) return <div className="screen" />;
  if (joining)
    return (
      <SignIn
        invite={token}
        header={
          <div className="head">
            <h1 className="big">Join and sign in</h1>
          </div>
        }
      />
    );
  if (!info)
    return (
      <div className="screen">
        <div className="scroll pad" style={{ paddingTop: 40 }}>
          <h1 className="big">That link didn’t work</h1>
          <p style={{ fontSize: 20 }}>{problem}</p>
        </div>
        <div className="foot">
          <button type="button" className="b b2" onClick={() => go('/')}>
            I’m already a member
          </button>
        </div>
      </div>
    );
  const names = new Intl.ListFormat('en', { type: 'conjunction' }).format(info.people);
  return (
    <div className="screen">
      <div className="scroll pad" style={{ padding: '40px 20px 0', gap: 20 }}>
        <svg viewBox="0 0 350 190" role="img" aria-label="Stocked shelves" style={{ width: '100%' }}>
          <g fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round">
            <path d="M12 8v176M338 8v176M12 88h326M12 170h326" />
          </g>
          <g fill="currentColor">
            {[[36, 44, 30, 41, 1], [72, 44, 30, 41, 1], [108, 44, 30, 41, 0.55], [190, 26, 46, 59, 0.7], [242, 26, 46, 59, 1], [40, 112, 62, 55, 0.7], [112, 124, 28, 43, 1], [146, 124, 28, 43, 1], [180, 124, 28, 43, 0.55], [250, 106, 60, 61, 0.7]].map(([x, y, w, h, o]) => (
              <rect key={`${x}-${y}`} x={x} y={y} width={w} height={h} rx="4" opacity={o} />
            ))}
          </g>
        </svg>
        <h1 className="big">{info.invited_by || 'Someone'} invited you to their household</h1>
        <p style={{ fontSize: 20 }}>You’ll share one stock list. Anything you add or use up shows for everyone.</p>
        <div className="card">
          <b style={{ fontWeight: 600 }}>
            {info.people.length} {info.people.length === 1 ? 'person' : 'people'}, {info.items} {info.items === 1 ? 'item' : 'items'}
          </b>
          <br />
          <span className="mut">{names}</span>
        </div>
      </div>
      <div className="foot">
        <button type="button" className="b b1 xl" onClick={() => setJoining(true)}>
          Join and sign in
        </button>
      </div>
    </div>
  );
}

export function YourName() {
  const [name, setName] = useState('');
  const f = useForm(async () => {
    await api('PATCH', '/me', { name });
    await sync();
  });
  return (
    <form className="screen" onSubmit={f.submit}>
      <div className="scroll pad" style={{ paddingTop: 32 }}>
        <h1 className="big">What should we call you?</h1>
        <p style={{ fontSize: 20 }}>Your household will see this next to things you add or use up.</p>
        <label className="fld">
          Your name
          <input type="text" autoComplete="given-name" maxLength={60} autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {f.error}
      </div>
      <div className="foot">
        <button type="submit" className="b b1 xl" disabled={f.busy || !name.trim()}>
          Carry on
        </button>
      </div>
    </form>
  );
}

/** Signed in, but this phone hasn't had its first copy of the stock yet. */
export function FirstSync() {
  return (
    <div className="screen">
      <div className="scroll pad" style={{ paddingTop: 40 }}>
        <h1 className="big">Getting your stock</h1>
        <p style={{ fontSize: 20 }}>This needs a connection the first time.</p>
      </div>
      <div className="foot">
        <button type="button" className="b b2" onClick={() => void sync()}>
          Try again
        </button>
      </div>
    </div>
  );
}

export function StickerChoice() {
  const config = defaultStickers(today());
  const pick = async (on: boolean) => {
    await commit({ kind: 'setting', key: 'locale', value: locale.slice(0, 35) });
    await setStickers({ on, config });
  };
  return (
    <div className="screen">
      <div className="scroll pad" style={{ paddingTop: 32 }}>
        <h1 className="big">Want to see what to eat first at a glance?</h1>
        <div role="img" aria-label="Three tins with red, orange and yellow stickers on a shelf" className="card g3" style={{ gap: 12 }}>
          {stickerWindows(config, today())
            .slice(0, 3)
            .map((t) => (
              <div className="stack" key={t.id}>
                <div style={{ height: 122, borderRadius: 8, background: 'linear-gradient(90deg,#8d9691,#cdd2cf 32%,#bcc2bf 62%,#7f8883)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <span className="cond" style={{ width: 72, height: 58, borderRadius: 6, background: t.bg, color: t.ink, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, boxShadow: '0 1px 3px rgba(0,0,0,.35)' }}>
                    {t.name}
                  </span>
                </div>
                <b className="cond" style={{ textAlign: 'center', fontSize: 16, fontWeight: 600 }}>
                  {period(t.start, t.end)}
                </b>
              </div>
            ))}
        </div>
        <p style={{ fontSize: 20 }}>Put a coloured sticker on each thing you store. Each colour stands for the six months it expires in. We’ll tell you which one to grab.</p>
        <p className="mut" style={{ fontSize: 19 }}>
          You’ll need a pack of coloured stickers. Prefer not to? The app works just as well without them, and you can change your mind in Settings.
        </p>
      </div>
      <div className="foot">
        <button type="button" className="b b1" style={{ minHeight: 68 }} onClick={() => void pick(true)}>
          Yes, use stickers
        </button>
        <button type="button" className="b b2" style={{ minHeight: 68 }} onClick={() => void pick(false)}>
          No stickers for me
        </button>
      </div>
    </div>
  );
}

export function Ready() {
  const installed = matchMedia('(display-mode: standalone)').matches;
  return (
    <div className="screen">
      <div className="scroll pad" style={{ padding: '32px 20px 0', justifyContent: 'center', gap: 20 }}>
        <span className="done">
          <Icon name="tick" />
        </span>
        <h1 style={{ fontSize: 44 }}>You’re set up</h1>
        {!installed && <p style={{ fontSize: 21 }}>For quick access, add Storehouse to your home screen from your browser’s share or menu button.</p>}
      </div>
      <div className="foot">
        <button type="button" className="b b1 xl" onClick={() => void db.kv.put({ key: 'ready', value: true })}>
          Go to my stock
        </button>
      </div>
    </div>
  );
}
