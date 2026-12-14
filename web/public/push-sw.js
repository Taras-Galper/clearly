/* Push notifications, loaded into the app's service worker (vite.config.ts). */

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    self.registration.showNotification(String(data.title || 'Clearly'), {
      body: String(data.body || ''),
      tag: data.tag ? String(data.tag) : undefined,
      icon: '/icon-192.png',
      badge: '/badge-96.png',
      data: { url: sameOrigin(data.url), taskId: typeof data.taskId === 'string' ? data.taskId : null },
    }),
  );
});

// Open Clearly on the task: reuse an open window if there is one.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { url, taskId } = event.notification.data || {};
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (open) {
        await open.focus();
        open.postMessage({ type: 'clearly:open-task', taskId: taskId || null });
      } else {
        await self.clients.openWindow(sameOrigin(url));
      }
    })(),
  );
});

/** Only ever open pages of this app. */
function sameOrigin(url) {
  try {
    const u = new URL(url || '/', self.location.origin);
    return u.origin === self.location.origin ? u.pathname + u.search : '/';
  } catch {
    return '/';
  }
}
