import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { api } from '../api';
import { dayMonth } from '../dates';
import { Top } from '../ui';

type Key = { id: string; name: string; created_at: number };

export function Apps() {
  const go = useNavigate();
  const [keys, setKeys] = useState<Key[]>();
  const [name, setName] = useState('');
  const [fresh, setFresh] = useState('');
  const [problem, setProblem] = useState('');
  const load = () => api<Key[]>('GET', '/keys').then(setKeys);
  const attempt = (f: () => Promise<unknown>) => (setProblem(''), f().catch((e: Error) => setProblem(e.message)));
  useEffect(() => void attempt(load), []);
  const add = (e: FormEvent) => {
    e.preventDefault();
    void attempt(async () => {
      setFresh((await api<{ key: string }>('POST', '/keys', { name })).key);
      setName('');
      await load();
    });
  };
  return (
    <div className="screen">
      <Top title="Connected apps" backLabel="Back to settings" onBack={() => go('/settings')} />
      <form className="scroll pad" onSubmit={add}>
        <p style={{ fontSize: 20 }}>Let another app, like a meal planner, see what you have in. It can look but not change anything.</p>
        {keys?.map((k) => (
          <div key={k.id} className="card between" style={{ alignItems: 'center' }}>
            <span>
              <b>{k.name}</b>
              <span className="meta">Added {dayMonth(k.created_at)}</span>
            </span>
            <button type="button" className="link" aria-label={`Remove ${k.name}`} onClick={() => confirm(`Disconnect ${k.name}?`) && void attempt(() => api('DELETE', `/keys/${k.id}`).then(load))}>
              Remove
            </button>
          </div>
        ))}
        {fresh ? (
          <div className="card stack" style={{ border: '1.5px solid var(--mut)' }}>
            <b>Paste these into the other app</b>
            <span className="mut">MCP address</span>
            <span style={{ overflowWrap: 'anywhere', userSelect: 'all', fontWeight: 600 }}>{location.origin}/mcp</span>
            <span className="mut">Key, sent as a bearer token. You won’t see it again.</span>
            <span data-key style={{ overflowWrap: 'anywhere', userSelect: 'all', fontWeight: 600 }}>
              {fresh}
            </span>
          </div>
        ) : (
          <>
            <label className="fld">
              App name
              <input type="text" maxLength={60} placeholder="Meal planner" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <button type="submit" className="b b1" disabled={!name.trim()}>
              Make a key
            </button>
          </>
        )}
        {problem && (
          <p className="err" role="alert">
            {problem}
          </p>
        )}
      </form>
    </div>
  );
}
