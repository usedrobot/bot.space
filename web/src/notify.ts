// Notifications on this device: register the worker, ask permission, hand the subscription to the server.
import { api } from './api';

export type NotifyState = 'unsupported' | 'install' | 'off' | 'on' | 'blocked';

const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
// iPhone/iPad only allow web push from a Home Screen app.
const needsInstall = () => /iPhone|iPad|iPod/.test(navigator.userAgent) && !(navigator as any).standalone && !matchMedia('(display-mode: standalone)').matches;

export async function notifyState(): Promise<NotifyState> {
  if (needsInstall()) return 'install';
  if (!supported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ? 'on' : 'off';
}

function keyBytes(b64: string) {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

export async function turnOn(): Promise<NotifyState> {
  if (!supported()) return 'unsupported';
  if ((await Notification.requestPermission()) !== 'granted') return Notification.permission === 'denied' ? 'blocked' : 'off';
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const { key } = await api.pushKey();
  const sub = (await reg.pushManager.getSubscription()) ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  await api.pushSubscribe(sub.toJSON());
  return 'on';
}

/** On load: hand the server this device's subscription again, in case it lost it or the browser rotated it. */
export async function resync() {
  if (!supported() || Notification.permission !== 'granted') return;
  const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
  if (sub) await api.pushSubscribe(sub.toJSON());
}

export async function turnOff(): Promise<NotifyState> {
  const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
  if (sub) { await api.pushUnsubscribe(sub.endpoint).catch(() => {}); await sub.unsubscribe(); }
  return 'off';
}
