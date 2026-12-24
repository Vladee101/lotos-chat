import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const publicDir = path.resolve('src/client/public');

test('PWA manifest содержит установочные параметры и существующие PNG-иконки', async () => {
  const manifest = JSON.parse(await readFile(path.join(publicDir, 'manifest.webmanifest'), 'utf8')) as {
    name: string;
    short_name: string;
    id: string;
    start_url: string;
    scope: string;
    display: string;
    icons: Array<{ src: string; sizes: string; type: string; purpose: string }>;
  };
  assert.equal(manifest.name, 'КамЧАТка — корпоративный мессенджер компании Лотос Групп');
  assert.equal(manifest.short_name, 'КамЧАТка');
  assert.equal(manifest.id, '/');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.icons.some((icon) => icon.sizes === '192x192'));
  assert.ok(manifest.icons.some((icon) => icon.sizes === '512x512' && icon.purpose === 'any'));
  assert.ok(manifest.icons.some((icon) => icon.sizes === '512x512' && icon.purpose === 'maskable'));

  for (const icon of manifest.icons) {
    assert.equal(icon.type, 'image/png');
    const bytes = await readFile(path.join(publicDir, icon.src));
    assert.equal(bytes.subarray(1, 4).toString('ascii'), 'PNG');
    const expectedSize = Number(icon.sizes.split('x')[0]);
    assert.equal(bytes.readUInt32BE(16), expectedSize);
    assert.equal(bytes.readUInt32BE(20), expectedSize);
  }
});

test('бренд КамЧАТка используется в интерфейсе, метаданных и на офлайн-странице', async () => {
  const brand = await readFile(path.resolve('src/client/components/Brand.tsx'), 'utf8');
  const shell = await readFile(path.resolve('src/client/components/Shell.tsx'), 'utf8');
  const login = await readFile(path.resolve('src/client/components/LoginPage.tsx'), 'utf8');
  const html = await readFile(path.resolve('src/client/index.html'), 'utf8');
  const offline = await readFile(path.join(publicDir, 'offline.html'), 'utf8');
  const favicon = await readFile(path.join(publicDir, 'favicon.svg'), 'utf8');
  assert.match(brand, /Кам<span className="brand-accent">ЧАТ<\/span>ка/);
  assert.match(brand, /корпоративный мессенджер компании Лотос Групп/);
  assert.match(brand, /<VolcanoIcon \/>/);
  assert.match(shell, /<Brand \/>/);
  assert.match(login, /<Brand large \/>/);
  assert.match(html, /<title>КамЧАТка · Корпоративный мессенджер<\/title>/);
  assert.match(html, /apple-mobile-web-app-title" content="КамЧАТка/);
  assert.match(offline, /Нет соединения · КамЧАТка/);
  assert.match(favicon, /<path[^>]+stroke="#ffffff"/);
});

test('HTML подключает manifest, а production-клиент регистрирует service worker', async () => {
  const html = await readFile(path.resolve('src/client/index.html'), 'utf8');
  const main = await readFile(path.resolve('src/client/main.tsx'), 'utf8');
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest" \/>/);
  assert.match(html, /<link rel="apple-touch-icon" href="\/icons\/icon-192\.png" \/>/);
  assert.match(main, /import\.meta\.env\.PROD && 'serviceWorker' in navigator/);
  assert.match(main, /navigator\.serviceWorker\.register\('\/sw\.js', \{ scope: '\/' \}\)/);
});

test('зависшая проверка сессии прерывается и предлагает повтор без перезагрузки', async () => {
  const auth = await readFile(path.resolve('src/client/auth.tsx'), 'utf8');
  const app = await readFile(path.resolve('src/client/App.tsx'), 'utf8');
  assert.match(auth, /new AbortController\(\)/);
  assert.match(auth, /setTimeout\(\(\) => controller\.abort\(\), 10_000\)/);
  assert.match(auth, /api<\{ user: User; csrf_token: string \}>\('\/auth\/me', \{ signal: controller\.signal \}\)/);
  assert.match(auth, /reason instanceof ApiError && reason\.status === 401/);
  assert.match(auth, /setSessionAttempt\(\(attempt\) => attempt \+ 1\)/);
  assert.match(app, /Не удалось проверить соединение/);
  assert.match(app, /<button className="button button-primary" onClick=\{retrySession\}>Повторить<\/button>/);
});

type FetchEvent = {
  request: { method: string; url: string; mode: string };
  respondWith: (response: Promise<Response> | Response) => void;
};

async function loadFetchHandler(fetchImpl: typeof fetch, matchImpl: (key: string) => Promise<Response | undefined>) {
  const source = await readFile(path.join(publicDir, 'sw.js'), 'utf8');
  const listeners = new Map<string, (event: unknown) => void>();
  const self = {
    location: new URL('https://lotos-group.online/'),
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
  };
  runInNewContext(source, { self, URL, Response, AbortController, setTimeout, clearTimeout, fetch: fetchImpl, caches: { match: matchImpl } });
  return listeners.get('fetch') as (event: FetchEvent) => void;
}

test('service worker не перехватывает API и возвращает офлайн-страницу при сбое навигации', async () => {
  let apiFetchCalled = false;
  const apiHandler = await loadFetchHandler(async () => {
    apiFetchCalled = true;
    return new Response('private');
  }, async () => undefined);
  let apiResponse: Promise<Response> | undefined;
  apiHandler({
    request: { method: 'GET', url: 'https://lotos-group.online/api/v1/auth/me', mode: 'same-origin' },
    respondWith: (response) => { apiResponse = Promise.resolve(response); },
  });
  assert.equal(apiResponse, undefined);
  assert.equal(apiFetchCalled, false);

  const navigationHandler = await loadFetchHandler(
    async () => { throw new Error('offline'); },
    async (key) => {
      assert.equal(key, '/offline.html');
      return new Response('offline page');
    },
  );
  let navigationResponse: Promise<Response> | undefined;
  navigationHandler({
    request: { method: 'GET', url: 'https://lotos-group.online/chats/test', mode: 'navigate' },
    respondWith: (response) => { navigationResponse = Promise.resolve(response); },
  });
  assert.ok(navigationResponse);
  const response = await navigationResponse;
  assert.equal(await response.text(), 'offline page');
});

test('PWA прерывает зависший запуск и восстанавливает исходный чат после ответа сервера', async () => {
  const href = 'https://lotos-group.online/chats/test';
  const handler = await loadFetchHandler((_, init) => new Promise<Response>((_, reject) => {
    init!.signal!.addEventListener('abort', () => reject(new Error('timeout')));
  }), async () => new Response('offline'));
  let result: Response | Promise<Response> | undefined;
  handler({
    request: { method: 'GET', url: href, mode: 'navigate' },
    respondWith: response => { result = response; },
  });
  assert.ok(result);
  assert.equal(await (await result).text(), 'offline');
  let tick!: () => Promise<void>;
  let healthy = false;
  const redirects: string[] = [];
  runInNewContext(await readFile(path.join(publicDir, 'offline.js'), 'utf8'), {
    location: { href, replace: (url: string) => redirects.push(url) },
    document: { querySelector: () => ({}), addEventListener() {} },
    window: { addEventListener() {} },
    setInterval: (fn: typeof tick) => { tick = fn; },
    AbortController, setTimeout, clearTimeout,
    fetch: async () => healthy ? Response.json({ status: 'ok' }) : new Response('unavailable', { status: 503 }),
  });
  await tick();
  assert.deepEqual(redirects, []);
  healthy = true;
  await tick();
  assert.deepEqual(redirects, [href]);
});

test('Web Push показывает уведомление и открывает чат на своём домене', async () => {
  const handlers = new Map<string, Function>();
  const id = '4c60f206-2e35-4f4a-b0db-c8c7402f0c6f';
  let shown: any;
  let opened = '';
  let pending: Promise<unknown>;
  const waitUntil = (task: Promise<unknown>) => { pending = task; };
  const self = {
    location: { origin: 'https://example.org' },
    addEventListener: (type: string, fn: Function) => handlers.set(type, fn),
    registration: { showNotification: async (_: string, options: unknown) => { shown = options; } },
    clients: { matchAll: async () => [], openWindow: async (url: string) => { opened = url; } },
  };
  runInNewContext(await readFile(path.join(publicDir, 'sw.js'), 'utf8'), { self, URL });
  handlers.get('push')!({ waitUntil, data: { json: () => ({ conversationId: id, body: 'Новое сообщение' }) } });
  await pending!;
  assert.equal(shown.body, 'Новое сообщение');
  for (const value of [shown.data.id, 'https://invalid.example/']) {
    handlers.get('notificationclick')!({ waitUntil, notification: { close() {}, data: { id: value } } });
    await pending!;
    assert.equal(opened, 'https://example.org/' + (value === id ? 'chats/' + id : ''));
  }
});

test('Web Push обновляет и сбрасывает значок, на Android разделяет уведомления одного чата', async () => {
  const handlers = new Map<string, Function>();
  const badges: number[] = [];
  const tags: string[] = [];
  const self = {
    navigator: {
      userAgent: 'iPhone',
      setAppBadge: async (value: number) => badges.push(value),
      clearAppBadge: async () => badges.push(0),
    },
    addEventListener: (type: string, fn: Function) => handlers.set(type, fn),
    registration: { showNotification: async (_: string, options: { tag: string }) => tags.push(options.tag) },
  };
  runInNewContext(await readFile(path.join(publicDir, 'sw.js'), 'utf8'), { self, URL });
  async function push(messageId: string, unreadCount?: number) {
    let pending: Promise<unknown>;
    handlers.get('push')!({
      waitUntil: (task: Promise<unknown>) => { pending = task; },
      data: { json: () => ({ conversationId: 'chat', messageId, unreadCount }) },
    });
    await pending!;
  }
  await push('a', 7);
  await push('b', 0);
  self.navigator.userAgent = 'Android';
  await push('c');
  await push('d');
  assert.deepEqual(badges, [7, 0]);
  assert.deepEqual(tags, ['chat', 'chat', 'c', 'd']);
});
