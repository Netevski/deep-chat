/* Deep Chat — service worker: офлайн-кэш оболочки приложения.
   Запросы к API и к прокси не кэшируются и не перехватываются.
   JS/CSS всегда сначала берутся из сети — иначе после обновления
   браузер может смешать новый index.html со старым app.js. */

const CACHE = 'deepchat-v60';
const ASSETS = [
  './',
  './index.html',
  './css/styles.css',
  './js/app.js',
  './js/api.js',
  './js/ask.js',
  './js/markdown.js',
  './js/store.js',
  './js/db.js',
  './js/context.js',
  './js/desk.js',
  './js/graph-rel.js',
  './js/inv-ui.js',
  './js/share.js',
  './js/theme-boot.js',
  './js/file-warn.js',
  './js/util.js',
  './js/icons.js',
  './js/dialog.js',
  './js/desk-ui.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      // по-ассетно: один переименованный/404 файл не должен оставлять пустой кэш при живом воркере
      .then((cache) => Promise.allSettled(ASSETS.map((a) => cache.add(a))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const isCode = (path) => /\.(js|css)$/.test(path);

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;      // API — напрямую
  if (url.pathname.startsWith('/api/')) return;          // локальный прокси — напрямую

  // Навигация: сеть, при офлайне — кэш
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          // только успешную навигацию кладём в офлайн-кэш: 404/500 как index.html ломали бы офлайн
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put('./index.html', copy)).catch(() => undefined);
          }
          return res;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // Код приложения: сначала сеть (свежесть важнее), при офлайне — кэш
  if (isCode(url.pathname)) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => undefined);
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  // Остальное (иконки, манифест): кэш, иначе сеть
  event.respondWith(
    caches.match(req).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => undefined);
        }
        return res;
      });
    })
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});
