/* Deep Chat — service worker: офлайн-кэш оболочки приложения.
   Запросы к API и к прокси не кэшируются и не перехватываются.
   JS/CSS и навигация всегда сначала ревалидируются с сервера (no-cache) —
   иначе HTTP-кэш CDN (max-age=600 на Pages) первые минуты после деплоя
   смешивает новый index.html со старым app.js: разметка новая, кода нет. */

const CACHE = 'deepchat-v70';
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
  './js/sync.js',
  './js/messages.js',
  './js/message-list.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      // по-ассетно: один переименованный/404 файл не должен оставлять пустой кэш при живом воркере.
      // no-cache: прекэш свежего SW не должен наполниться старыми файлами из HTTP-кэша
      // (Pages отдаёт ассеты с max-age=600 — в первые минуты после деплоя там старый код).
      .then((cache) => Promise.allSettled(ASSETS.map((a) =>
        fetch(a, { cache: 'no-cache' })
          .then((res) => { if (res && res.ok) return cache.put(a, res.clone()); })
          .catch(() => undefined)
      )))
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

  // Навигация: сеть, при офлайне — кэш.
  // no-cache: иначе первые минуты после деплоя HTML может приехать из HTTP-кэша
  // CDN (max-age=600) и не совпасть по версии с js ниже.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(url.href, { cache: 'no-cache' })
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

  // Код приложения: сначала сеть с ревалидацией (no-cache), иначе HTTP-кэш CDN
  // первые минуты после деплоя отдаёт старый app.js к новому index.html —
  // кнопка видна, а обработчика в старом коде нет. При офлайне — кэш.
  if (isCode(url.pathname)) {
    event.respondWith(
      fetch(url.href, { cache: 'no-cache' })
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
