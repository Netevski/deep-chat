/**
 * Deep Chat — локальный сервер для разработки и теста с телефона.
 *
 *   node server.js            → http://localhost:8080
 *   PORT=3000 node server.js
 *
 * Плюс к статике он умеет проксировать запросы к DeepSeek по пути /api/*,
 * чтобы обойти CORS: тогда в настройках приложения достаточно указать «/api».
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 8080);
// По умолчанию слушаем только localhost: прокси не должен быть доступен
// всей локальной сети. Для телефона: HOST=0.0.0.0 node server.js
const HOST = process.env.HOST || '127.0.0.1';
const TARGET = (process.env.DEEPSEEK_TARGET || 'https://api.deepseek.com').replace(/\/+$/, '');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, accept, x-requested-with',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

function proxy(req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS);
    res.end();
    return;
  }
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.writeHead(405, { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method not allowed');
    return;
  }

  const targetPath = req.url.replace(/^\/api/, '') || '/';
  // проксируем только те эндпоинты, что использует приложение: /api — не общий шлюз на весь API
  const cleanPath = targetPath.split('?')[0];
  if (!['/chat/completions', '/v1/chat/completions', '/models', '/v1/models'].includes(cleanPath)) {
    res.writeHead(404, { ...CORS, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: { message: 'Path not allowed' } }));
    return;
  }
  let target;
  try {
    target = new URL(TARGET + targetPath);
  } catch {
    res.writeHead(400, { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Некорректный URL прокси');
    return;
  }

  const headers = { ...req.headers, host: target.host };
  delete headers.origin;
  delete headers.referer;

  const upstream = https.request(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || 443,
      path: target.pathname + target.search,
      method: req.method,
      headers,
    },
    (up) => {
      res.writeHead(up.statusCode || 502, { ...up.headers, ...CORS });
      up.pipe(res);
    }
  );

  upstream.on('error', (err) => {
    if (res.headersSent) { res.end(); return; }
    res.writeHead(502, { ...CORS, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: { message: 'Прокси не смог связаться с API: ' + err.message } }));
  });

  req.pipe(upstream);
}

function serveStatic(req, res) {
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400); res.end('Bad request'); return;
  }

  if (urlPath === '/') urlPath = '/index.html';

  // NUL-байт в path.normalize/join бросает TypeError вне try — сервер падал от GET /%00
  if (urlPath.includes('\0')) {
    res.writeHead(400); res.end('Bad request'); return;
  }
  // Служебные файлы проекта (.git, server.js и т.п.) по HTTP не отдаём —
  // при HOST=0.0.0.0 они были бы видны всей локальной сети
  const segments = urlPath.split('/').filter(Boolean);
  if (segments.some((s) => s.startsWith('.')) || segments.includes('server.js')) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 — файл не найден');
    return;
  }

  const filePath = path.join(ROOT, path.normalize(urlPath).replace(/^(\.\.[/\\])+/, ''));
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  // статика — только расширения, нужные браузеру для работы приложения
  const SERVABLE = new Set(Object.keys(MIME));
  if (!SERVABLE.has(path.extname(filePath).toLowerCase())) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 — файл не найден');
    return;
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 — файл не найден');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Service-Worker-Allowed': '/',
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  if (req.url.startsWith('/api/') || req.url === '/api') return proxy(req, res);
  return serveStatic(req, res);
});

function lanIPs() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address);
    }
  }
  return out;
}

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  Deep Chat запущен');
  console.log('  ──────────────────────────────────────────────');
  console.log(`  На этом компьютере:  http://localhost:${PORT}`);
  if (HOST === '0.0.0.0') {
    for (const ip of lanIPs()) console.log(`  С телефона (Wi-Fi):  http://${ip}:${PORT}`);
  } else {
    console.log('  Сервер слушает только localhost. Для телефона: HOST=0.0.0.0 node server.js');
  }
  console.log(`  Прокси к API:        http://localhost:${PORT}/api  →  ${TARGET}`);
  console.log('  ──────────────────────────────────────────────');
  console.log('  В настройках приложения: base URL = /api (если CORS мешает)');
  console.log('  Остановить: Ctrl+C');
  console.log('');
});
