const CACHE_NAME = 'lotos-pwa-v3';
const OFFLINE_URL = '/offline.html';
const PRECACHE_URLS = [
  OFFLINE_URL,
  '/offline.css',
  '/offline.js',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(
        names
          .filter((name) => name.startsWith('lotos-pwa-') && name !== CACHE_NAME)
          .map((name) => caches.delete(name)),
      ))
      .then(() => self.clients.claim()),
  );
});

async function navigate(request) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    return await fetch(request, { signal: controller.signal });
  } catch (error) {
    const fallback = await caches.match(OFFLINE_URL);
    if (!fallback) throw error;
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(navigate(request));
    return;
  }

  if (url.pathname.startsWith('/assets/') || PRECACHE_URLS.includes(url.pathname)) {
    event.respondWith(
      caches.match(request).then((cached) => cached || fetch(request).then(async (response) => {
        if (response.ok && response.type === 'basic') {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, response.clone());
        }
        return response;
      })),
    );
  }
});

self.addEventListener('push', event => {
  const data = event.data?.json() || {};
  const id = data.conversationId;
  const count = data.unreadCount;
  const android = /Android/i.test(self.navigator?.userAgent || '');
  const tasks = [self.registration.showNotification('КамЧАТка', {
    body: data.body || 'Новое сообщение',
    icon: '/icons/icon-192.png',
    tag: (android && data.messageId) || id || 'test',
    data: { id, messageId: data.messageId },
  })];
  if (Number.isSafeInteger(count) && count >= 0 && self.navigator?.setAppBadge) {
    tasks.push((count ? self.navigator.setAppBadge(count) : self.navigator.clearAppBadge()).catch(() => {}));
  }
  event.waitUntil(Promise.all(tasks));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const id = event.notification.data?.id;
  const path = typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id) ? '/chats/' + id : '/';
  const url = new URL(path, self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window' });
    const existing = windows.find(client => client.url === url);
    if (existing) return existing.focus();
    return self.clients.openWindow(url);
  })());
});
