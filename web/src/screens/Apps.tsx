import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { api } from '../api';
import { dayMonth } from '../dates';
import { Top, useMe } from '../ui';

type Connection = { id: string; name: string; host: string; by: string; created_at: number; last_used_at: number | null };

export function Apps() {
  const go = useNavigate();
  const me = useMe();
  const [list, setList] = useState<Connection[]>();
  const [problem, setProblem] = useState('');
  const load = () => api<Connection[]>('GET', '/connections').then(setList);
  const attempt = (f: () => Promise<unknown>) => (setProblem(''), f().catch((e: Error) => setProblem(e.message)));
  useEffect(() => void attempt(load), []);
  const owner = me?.user.role === 'owner';
  return (
    <div className="screen">
      <Top title="Connected apps" backLabel="Back to settings" onBack={() => go('/settings')} />
      <div className="scroll pad">
        <p style={{ fontSize: 20 }}>Let another app, like Claude, ChatGPT or a meal planner, see what you have in. It can look but not change anything.</p>
        <div className="card stack">
          <b>To connect one</b>
          <span>Add a connector in the other app with this address. It will send you here to sign in and allow it.</span>
          <span data-address style={{ overflowWrap: 'anywhere', userSelect: 'all', fontWeight: 600 }}>
            {location.origin}/mcp
          </span>
        </div>
        {list?.length === 0 && <p className="mut">Nothing is connected yet.</p>}
        {list?.map((c) => (
          <div key={c.id} className="card between" style={{ alignItems: 'center' }}>
            <span>
              <b>{c.name}</b>
              <span className="meta">
                {[c.host, owner && `allowed by ${c.by}`, `on ${dayMonth(c.created_at)}`].filter(Boolean).join(', ')}
                {c.last_used_at && `. Last used ${dayMonth(c.last_used_at)}`}
              </span>
            </span>
            <button type="button" className="link" aria-label={`Disconnect ${c.name}`} onClick={() => confirm(`Disconnect ${c.name}? It will have to ask again.`) && void attempt(() => api('DELETE', `/connections/${c.id}`).then(load))}>
              Disconnect
            </button>
          </div>
        ))}
        {problem && (
          <p className="err" role="alert">
            {problem}
          </p>
        )}
      </div>
    </div>
  );
}
