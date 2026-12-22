import { api } from './api';
import { db, type Me } from './db';

export type PushState = 'on' | 'off' | 'blocked' | 'install' | 'none';

const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export async function pushState(): Promise<PushState> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window))
    // iPhones only offer alerts to apps on the home screen.
    return /iPhone|iPad/.test(navigator.userAgent) && !matchMedia('(display-mode: standalone)').matches ? 'install' : 'none';
  if (Notification.permission === 'denied') return 'blocked';
  const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

export async function turnOn(): Promise<PushState> {
  // Has to come first: phones only allow the question straight after a tap.
  if ((await Notification.requestPermission()) !== 'granted') return pushState();
  const me = (await db.kv.get('me'))?.value as Me;
  if (!me.push_key) throw new Error('Go online and try again');
  const { pushManager } = await navigator.serviceWorker.ready;
  // Start fresh, in case the old one belongs to another server key.
  await (await pushManager.getSubscription())?.unsubscribe();
  const sub = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(me.push_key) });
  try {
    await api('POST', '/push', sub.toJSON());
  } catch (e) {
    await sub.unsubscribe();
    throw e;
  }
  return 'on';
}

export async function turnOff(): Promise<PushState> {
  const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
  if (sub) {
    await api('DELETE', '/push', { endpoint: sub.endpoint });
    await sub.unsubscribe();
  }
  return 'off';
}
