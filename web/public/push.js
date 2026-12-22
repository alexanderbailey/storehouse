// Shows expiry alerts. Loaded into the service worker.
self.addEventListener('push', (e) => {
  const m = e.data?.json() ?? {};
  e.waitUntil(self.registration.showNotification(m.title ?? 'Storehouse', { body: m.body, icon: '/icon-192.png', tag: 'expiry', data: m.url ?? '/' }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data, self.location.origin).href;
  e.waitUntil(
    self.clients.matchAll({ type: 'window' }).then(async (open) => {
      const w = open[0];
      if (!w) return self.clients.openWindow(url);
      await w.focus();
      return w.navigate(url).catch(() => {});
    }),
  );
});
