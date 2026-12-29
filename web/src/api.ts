import { useSyncExternalStore } from 'react';
import { absorb, db, onChange, wipe, type Me, type SyncReply } from './db';

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** `status` 0 means we couldn't reach the server at all. */
export async function api<T>(method: string, path: string, body?: unknown, ms = 20_000): Promise<T> {
  const raw = body instanceof Blob;
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      signal: AbortSignal.timeout(ms),
      headers: body === undefined || raw ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('You’re offline', 0);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || data === null) throw new ApiError(data?.error ?? 'Something went wrong', res.ok ? 502 : res.status);
  return data as T;
}

let offline = !navigator.onLine;
const watchers = new Set<() => void>();
export const isOffline = () => offline;
function setOffline(v: boolean) {
  if (v === offline) return;
  offline = v;
  watchers.forEach((f) => f());
}
export const useOffline = () => useSyncExternalStore((f) => (watchers.add(f), () => watchers.delete(f)), isOffline);

export async function refreshMe() {
  const me = await api<Me>('GET', '/me');
  const old = (await db.kv.get('me'))?.value as Me | undefined;
  // Someone else's unsent changes and stock shouldn't stay on this phone.
  if (old && old.user.id !== me.user.id) {
    const out = await db.kv.get('signed_out');
    await wipe();
    if (out) await db.kv.put(out);
  }
  await db.kv.put({ key: 'me', value: me });
  return me;
}

export async function sendPhoto(id: string) {
  const p = await db.photos.get(id);
  if (!p || p.sent) return;
  await api('PUT', `/photos/${id}`, p.blob, 60_000);
  await db.photos.update(id, { sent: 1 });
}

async function run() {
  const me = await refreshMe();
  if (!me.user.name) return;
  for (let more = true; more; ) {
    const batch = await db.outbox.orderBy('seq').limit(200).toArray();
    const cursor = (await db.kv.get('cursor'))?.value ?? 0;
    // Kept apart from the cursor, so a phone that's been in use for a while still gets everything from before.
    const history = (await db.kv.get('history'))?.value ?? -1;
    const reply = await api<SyncReply>('POST', '/sync', { cursor, history, changes: batch.map((o) => o.change) });
    await absorb(reply, batch.map((o) => o.seq!));
    more = reply.rejected.length > 0 || (await db.outbox.count()) > 0;
  }
  for (const id of await db.photos.where('sent').equals(0).primaryKeys()) {
    await sendPhoto(id).catch((e) => {
      // Too big or unreadable: sending it again won't help.
      if (e instanceof ApiError && [400, 413].includes(e.status)) return db.photos.update(id, { sent: 1 });
      throw e;
    });
  }
}

let running: Promise<void> | null = null;
let again = false;
/** Sends and collects changes. Calls made while it's running share one more run. */
export function sync(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = run()
    .then(() => setOffline(false))
    .catch(async (e) => {
      if (e instanceof ApiError && e.status === 401) {
        setOffline(false);
        const me = await db.kv.get('me');
        if (me) await db.kv.put({ key: 'signed_out', value: true });
      } else if (e instanceof ApiError && (e.status === 0 || e.status === 502 || e.status === 503 || e.status === 504)) setOffline(true);
      else console.error('Sync failed', e);
    })
    .finally(() => {
      running = null;
      if (again) {
        again = false;
        void sync();
      }
    });
  return running;
}

export function startSync() {
  onChange(() => void sync());
  window.addEventListener('online', () => void sync());
  window.addEventListener('offline', () => setOffline(true));
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void sync());
  setInterval(() => document.visibilityState === 'visible' && void sync(), 20_000);
  void sync();
}
