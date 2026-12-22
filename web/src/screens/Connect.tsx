import { useEffect, useState } from 'react';
import { api } from '../api';
import type { Me } from '../db';
import { Icon } from '../ui';
import { SignIn } from './Welcome';

type Asking = { client_name: string; redirect_host: string };

/**
 * Another app, such as Claude or ChatGPT, asking to read the stock. It sends people here to sign in
 * and say yes or no, and gets them back with the answer.
 */
export function Connect({ me, out }: { me?: Me; out: boolean }) {
  if (!me || out)
    return (
      <SignIn
        header={
          <p className="mut" style={{ fontSize: 19 }}>
            Sign in to connect an app to Storehouse.
          </p>
        }
      />
    );
  return <Ask me={me} />;
}

function Ask({ me }: { me: Me }) {
  const q = location.search;
  const [asking, setAsking] = useState<Asking>();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<Asking>('GET', `/oauth/request${q}`).then(setAsking, (e: Error) => setProblem(e.message));
  }, [q]);
  const answer = async (allow: boolean) => {
    setBusy(true);
    try {
      const { redirect } = await api<{ redirect: string }>('POST', `/oauth/approve${q}`, { allow });
      location.assign(redirect);
    } catch (e) {
      setProblem((e as Error).message);
      setBusy(false);
    }
  };
  if (problem)
    return (
      <div className="screen">
        <div className="scroll pad" style={{ justifyContent: 'center' }}>
          <h1>Can’t connect</h1>
          <p style={{ fontSize: 20 }}>{problem}</p>
        </div>
      </div>
    );
  if (!asking) return <div className="screen" />;
  return (
    <div className="screen">
      <div className="scroll pad" style={{ justifyContent: 'center', gap: 18 }}>
        <img src="/icon-192.png" alt="" width={72} height={72} />
        <h1>Connect {asking.client_name}?</h1>
        <p style={{ fontSize: 20 }}>
          <b>{asking.redirect_host}</b> wants to see what your household has in stock. It can look, but it can’t change anything.
        </p>
        <p className="mut">
          Signed in as {me.user.email}. You can disconnect it at any time in Settings, Connected apps.
        </p>
      </div>
      <div className="foot">
        <button type="button" className="b b1 xl" disabled={busy} onClick={() => void answer(true)}>
          <Icon name="tick" />
          Allow
        </button>
        <button type="button" className="b b2" disabled={busy} onClick={() => void answer(false)}>
          Don’t allow
        </button>
      </div>
    </div>
  );
}
