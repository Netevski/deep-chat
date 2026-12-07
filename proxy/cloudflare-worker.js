/**
 * CORS-прокси для Deep Chat (Cloudflare Worker, бесплатного тарифа хватает).
 *
 * Зачем: браузер не разрешает странице обращаться к api.deepseek.com напрямую,
 * если сервер не отдаёт Access-Control-Allow-Origin. Воркер добавляет этот
 * заголовок и просто передаёт запрос дальше вместе с вашим ключом.
 *
 * Установка (5 минут, без карты):
 *   1. dash.cloudflare.com → Workers & Pages → Create → Worker
 *   2. Вставьте этот файл целиком, Deploy
 *   3. Скопируйте адрес вида https://deep-chat-proxy.ВАШ_НИК.workers.dev
 *   4. В приложении: Настройки → Базовый URL API → https://…workers.dev/v1
 *
 * Ключ нигде не хранится: он приходит в заголовке Authorization и уходит в API.
 */

const TARGET = 'https://api.deepseek.com';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, accept, x-requested-with',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    if (request.method !== 'GET' && request.method !== 'POST') {
      return new Response(JSON.stringify({ error: { message: 'Method not allowed' } }), {
        status: 405,
        headers: { ...cors, 'content-type': 'application/json' },
      });
    }

    const url = new URL(request.url);
    const target = new URL(url.pathname + url.search, TARGET);

    const headers = new Headers();
    headers.set('content-type', request.headers.get('content-type') || 'application/json');
    const auth = request.headers.get('authorization');
    if (auth) headers.set('authorization', auth);
    headers.set('accept', request.headers.get('accept') || 'application/json');

    const upstream = await fetch(target.toString(), {
      method: request.method,
      headers,
      body: request.method === 'GET' ? undefined : request.body,
    });

    const out = new Headers(upstream.headers);
    for (const [k, v] of Object.entries(cors)) out.set(k, v);
    out.delete('content-encoding');
    out.delete('content-length');

    return new Response(upstream.body, { status: upstream.status, headers: out });
  },
};
