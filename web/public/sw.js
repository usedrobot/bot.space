// bot.space service worker: notifications only. No fetch handler, so nothing is ever served from a cache.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { /* not ours */ }
  e.waitUntil(self.registration.showNotification(m.title || 'bot.space', {
    body: m.body || '', tag: m.tag, renotify: !!m.tag, icon: '/icon.svg', badge: '/icon.svg', data: { bot: m.bot || null },
  }));
});

// The browser rotated the subscription: subscribe again and tell the server, or pushes silently stop.
self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil((async () => {
    const opts = e.oldSubscription && e.oldSubscription.options;
    const sub = e.newSubscription || (opts ? await self.registration.pushManager.subscribe(opts) : null);
    if (!sub) return;
    await fetch('/api/push/subscribe', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON() }) });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const bot = e.notification.data && e.notification.data.bot;
  const url = bot ? `/?bot=${encodeURIComponent(bot)}` : '/';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === self.location.origin) { await w.focus(); return w.navigate(url); }
    }
    return self.clients.openWindow(url);
  })());
});
