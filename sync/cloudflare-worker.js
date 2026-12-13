/**
 * Синхронизация Deep Chat между устройствами (Cloudflare Worker + KV).
 *
 * Воркер хранит ОДИН зашифрованный снимок на кодовую фразу: приложение
 * шифрует данные на устройстве (AES-GCM, ключ из фразы через PBKDF2) и
 * кладёт сюда только шифртекст. Саму фразу воркер не хранит: ключ в KV —
 * её SHA-256 хэш, посчитанный на лету из заголовка Authorization.
 *
 * Установка (один раз, без карты, бесплатного тарифа с запасом):
 *   1. dash.cloudflare.com → Workers & Pages → Create → Worker.
 *      Имя, например, deep-chat-sync. Вставьте этот файл целиком → Deploy.
 *   2. Storage & Databases → KV → Create a namespace, имя любое
 *      (например, deep-chat-sync).
 *   3. В созданном воркере: Settings → Bindings → Add binding →
 *      KV namespace, Variable name: SYNC_KV, namespace: созданный выше.
 *   4. Deploy воркера ещё раз (или он подхватит привязку сам).
 *   5. В приложении: Настройки → Данные и копии → адрес воркера
 *      (https://deep-chat-sync.<ваш-ник>.workers.dev) + кодовая фраза.
 *
 * Маршруты:
 *   GET  /health          → { ok: true }
 *   GET  /sync?meta=1     → { exists, updatedAt } без тела снимка
 *   GET  /sync            → зашифрованный снимок (JSON-конверт)
 *   PUT  /sync            → сохранить снимок (тело — конверт как есть)
 */

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, accept',
  'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

const MAX_BODY = 26 * 1024 * 1024; // лимит значения KV — 25 МиБ, с запасом на конверт

function jsonRes(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...cors, 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    if (url.pathname === '/health' && request.method === 'GET') {
      return jsonRes({ ok: true, sync: 'deepchat-sync-v1', kv: !!env.SYNC_KV });
    }

    if (url.pathname !== '/sync') {
      return jsonRes({ error: 'not_found' }, 404);
    }

    const auth = request.headers.get('authorization') || '';
    const passphrase = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!passphrase) return jsonRes({ error: 'unauthorized' }, 401);

    if (!env.SYNC_KV) {
      return jsonRes({ error: 'KV binding SYNC_KV is not configured' }, 500);
    }

    const key = 'snap:' + (await sha256Hex(passphrase));

    if (request.method === 'GET') {
      const val = await env.SYNC_KV.get(key);
      if (!val) return jsonRes({ exists: false, updatedAt: 0 }, 404);
      if (url.searchParams.get('meta') === '1') {
        let updatedAt = 0;
        try { updatedAt = Number(JSON.parse(val).updatedAt) || 0; } catch { /* ignore */ }
        return jsonRes({ exists: true, updatedAt, size: val.length });
      }
      return new Response(val, {
        status: 200,
        headers: { ...cors, 'content-type': 'application/json', 'cache-control': 'no-store' },
      });
    }

    if (request.method === 'PUT') {
      const declared = Number(request.headers.get('content-length') || 0);
      if (declared > MAX_BODY) return jsonRes({ error: 'too_large' }, 413);
      const body = await request.text();
      if (body.length > MAX_BODY) return jsonRes({ error: 'too_large' }, 413);
      let parsed = null;
      try { parsed = JSON.parse(body); } catch { /* ignore */ }
      if (!parsed || parsed.magic !== 'deepchat-sync-v1' || typeof parsed.data !== 'string' || !parsed.data) {
        return jsonRes({ error: 'bad_envelope' }, 400);
      }
      await env.SYNC_KV.put(key, body);
      return jsonRes({ ok: true, updatedAt: Number(parsed.updatedAt) || 0 });
    }

    return jsonRes({ error: 'method_not_allowed' }, 405);
  },
};
