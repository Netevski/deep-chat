/**
 * Синхронизация между устройствами: шифрование снимка кодовой фразой
 * (PBKDF2 → AES-GCM) и транспорт к Cloudflare Worker+KV (см. sync/cloudflare-worker.js).
 * В облаке лежит только шифртекст; фраза никуда не записывается, кроме настроек устройства.
 */

export const SYNC_MAGIC = 'deepchat-sync-v1';

import { getTombstones, getMeta, setMeta, storageMode, normalize } from './store.js';
import { normalizeDesk, defaultDesk } from './desk.js';
import { toast } from './dialog.js';

export function mergeHistory(local, incoming, tombstones, { importing = false } = {}) {
  const byId = new Map(local.map((c) => [c.id, c]));
  const deleted = new Map();
  for (const t of tombstones) {
    if (typeof t?.id !== 'string' || !Number.isFinite(Number(t.ts))) continue;
    deleted.set(t.id, Math.max(deleted.get(t.id) || 0, Number(t.ts)));
  }
  let added = 0;
  let updated = 0;
  let removed = 0;
  for (const chat of incoming) {
    const prev = byId.get(chat.id);
    if (prev && prev.updatedAt >= chat.updatedAt) continue;
    // Явное восстановление должно пережить и повторную доставку удаления из облака.
    const ts = deleted.get(chat.id);
    const restore = importing && !prev && ts !== undefined;
    byId.set(chat.id, restore
      ? { ...chat, updatedAt: Math.max(Date.now(), ts + 1, chat.updatedAt) }
      : chat);
    if (prev) updated++;
    else added++;
  }
  for (const [id, ts] of deleted) {
    const chat = byId.get(id);
    if (!chat) continue;
    if (chat.updatedAt > ts) deleted.delete(id);
    else if (!importing) { byId.delete(id); removed++; }
  }
  return {
    chats: [...byId.values()], added, updated, removed,
    tombstones: [...deleted].map(([id, ts]) => ({ id, ts })).sort((a, b) => a.ts - b.ts).slice(-500),
  };
}

const PBKDF2_ITERATIONS = 600000;

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64encode(bytes) {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}
function b64decode(b64) {
  const bin = atob(String(b64));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Выведенные ключи кэшируются в памяти на сессию: PBKDF2-600k на каждый
 * авто-пуш — заметная нагрузка на телефоне. Ключ в кэше по (соль, хэш фразы),
 * сама фраза в кэш не пишется. Соль шифрования стабильна на сессию устройства
 * (случайная при первом использовании, хранится только в памяти) — для AES-GCM
 * уникальность обеспечивает случайный IV каждого конверта.
 */
const keyCache = new Map();
let sessionSalt = null;

async function deriveKey(passphrase, salt) {
  const passHash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(String(passphrase))))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  const cacheKey = b64encode(salt) + '|' + passHash;
  const cached = keyCache.get(cacheKey);
  if (cached) return cached;
  const base = await crypto.subtle.importKey('raw', enc.encode(String(passphrase)), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  if (keyCache.size > 4) keyCache.delete(keyCache.keys().next().value);
  keyCache.set(cacheKey, key);
  return key;
}

/**
 * Шифрует payload в конверт для KV.
 * @param {object} payload — снимок (чаты и tombstones удалений)
 * @param {string} passphrase
 * @param {{salt?:Uint8Array, iv?:Uint8Array, updatedAt?:number}} [opts] — для тестов
 */
export async function encryptSnapshot(payload, passphrase, opts = {}) {
  if (!passphrase) throw new Error('Нужна кодовая фраза');
  const salt = opts.salt || (sessionSalt || (sessionSalt = crypto.getRandomValues(new Uint8Array(16))));
  const iv = opts.iv || crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt);
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(payload)));
  return {
    magic: SYNC_MAGIC,
    v: 1,
    updatedAt: Number(opts.updatedAt) || Date.now(),
    salt: b64encode(salt),
    iv: b64encode(iv),
    data: b64encode(new Uint8Array(cipher)),
  };
}

/** Расшифровывает конверт; бросает при неверной фразе или битом конверте. */
export async function decryptSnapshot(envelope, passphrase) {
  if (!passphrase) throw new Error('Нужна кодовая фраза');
  if (!envelope || envelope.magic !== SYNC_MAGIC || typeof envelope.data !== 'string') {
    throw new Error('Неверный формат снимка синхронизации');
  }
  const key = await deriveKey(passphrase, b64decode(envelope.salt));
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b64decode(envelope.iv) },
    key,
    b64decode(envelope.data)
  );
  return JSON.parse(dec.decode(plain));
}

export function normalizeSyncUrl(u) {
  return String(u || '').trim().replace(/\/+$/, '');
}

function syncHeaders(passphrase) {
  return {
    Authorization: `Bearer ${passphrase}`,
    Accept: 'application/json',
  };
}

async function syncError(res) {
  let detail = '';
  try {
    const j = await res.json();
    detail = j?.error || '';
  } catch { /* ignore */ }
  return new Error(`Синхронизация: HTTP ${res.status}${detail ? ' (' + detail + ')' : ''}`);
}

/** Мета без тела снимка: {exists, updatedAt}. */
export async function getSyncMeta(baseUrl, passphrase) {
  const res = await fetch(`${normalizeSyncUrl(baseUrl)}/sync?meta=1`, { headers: syncHeaders(passphrase), cache: 'no-store' });
  if (res.status === 404) return { exists: false, updatedAt: 0 };
  if (!res.ok) throw await syncError(res);
  return res.json();
}

/** Полный конверт снимка или null, если его ещё нет. */
export async function getSnapshot(baseUrl, passphrase) {
  const res = await fetch(`${normalizeSyncUrl(baseUrl)}/sync`, { headers: syncHeaders(passphrase), cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw await syncError(res);
  return res.json();
}

/** Загружает конверт в KV воркера. */
export async function putSnapshot(baseUrl, passphrase, envelope) {
  const res = await fetch(`${normalizeSyncUrl(baseUrl)}/sync`, {
    method: 'PUT',
    headers: { ...syncHeaders(passphrase), 'Content-Type': 'application/json' },
    body: JSON.stringify(envelope),
  });
  if (!res.ok) throw await syncError(res);
  return res.json().catch(() => ({ ok: true }));
}

/* --------------------------- оркестрация синхронизации --------------------------- */

export function cleanHistory(list) {
  return list.filter((raw) => raw && typeof raw.id === 'string' && Array.isArray(raw.messages))
    .map((raw) => ({ ...normalize(raw), desk: raw.desk ? normalizeDesk(raw.desk) : defaultDesk() }));
}

export function createSyncEngine(deps) {
  const {
    getSettings, getChats, getCurrentId, onMerged, scrubbedForExport,
    onStatus = () => {}, toast: depsToast = toast,
    transport = {}, now = Date.now,
    setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout,
    getStorageMode = storageMode, getMetaImpl = getMeta, setMetaImpl = setMeta,
    getTombstonesImpl = getTombstones,
  } = deps;
  const metaGet = () => getMetaImpl();
  const metaSet = (patch) => setMetaImpl(patch);
  const tombs = () => getTombstonesImpl();
  const net = {
    getSyncMeta: transport.getSyncMeta || getSyncMeta,
    getSnapshot: transport.getSnapshot || getSnapshot,
    putSnapshot: transport.putSnapshot || putSnapshot,
    encryptSnapshot: transport.encryptSnapshot || encryptSnapshot,
    decryptSnapshot: transport.decryptSnapshot || decryptSnapshot,
  };
  let syncTimer = null;
  let syncRunning = false;

  function syncConfigured() {
    const s = getSettings();
    return !!(s.syncUrl?.trim() && s.syncPass);
  }
  function addTombstone(id) {
    const list = tombs().filter((x) => x.id !== id);
    list.push({ id, ts: now() });
    metaSet({ syncTombstones: list.slice(-500) });
  }
  function scheduleSyncPush() {
    if (!syncConfigured()) return;
    metaSet({ syncDirty: 1 });
    clearTimeoutImpl(syncTimer);
    syncTimer = setTimeoutImpl(() => { void syncNow(false); }, 60000);
  }
  async function syncNow(manual = false) {
    if (syncRunning) return false;
    if (getStorageMode() === 'local') {
      const msg = 'Синхронизация приостановлена: основная история недоступна. Повторите после восстановления IndexedDB.';
      onStatus(msg);
      if (manual) depsToast(msg, 6000);
      return false;
    }
    const settings = getSettings();
    const base = normalizeSyncUrl(settings.syncUrl);
    const pass = settings.syncPass || '';
    if (!base || !pass) {
      if (manual) {
        onStatus('Заполните адрес воркера и кодовую фразу');
        depsToast('Сначала укажите адрес воркера и кодовую фразу в «Данные и копии»');
      }
      return false;
    }
    syncRunning = true;
    onStatus('Синхронизация…');
    try {
      if (manual && pass.length < 8) depsToast('Кодовая фраза короткая — защищённость снимка целиком на ней', 4000);
      const head = await net.getSyncMeta(base, pass);
      const lastAt = Number(metaGet().syncLastAt) || 0;
      let mergedChanged = false;

      if (head.exists && (manual || head.updatedAt > lastAt)) {
        const env = await net.getSnapshot(base, pass);
        if (env) {
          let payload;
          try {
            payload = await net.decryptSnapshot(env, pass);
          } catch {
            throw new Error('Не удалось расшифровать снимок — проверьте кодовую фразу');
          }
          const remoteChats = cleanHistory(Array.isArray(payload.chats) ? payload.chats : []);
          const remoteTombs = Array.isArray(payload.deleted) ? payload.deleted : [];
          const merged = mergeHistory(getChats(), remoteChats, [...tombs(), ...remoteTombs]);
          mergedChanged = !!(merged.added || merged.updated || merged.removed);
          if (mergedChanged) await onMerged(merged.chats, merged);
          metaSet({ syncTombstones: merged.tombstones });
        }
      }

      const needPush = manual || metaGet().syncDirty === 1 || mergedChanged || !head.exists;
      if (needPush) {
        const payload = {
          app: 'deep-chat',
          version: 2,
          exportedAt: new Date().toISOString(),
          chats: getChats().map(scrubbedForExport),
          deleted: tombs(),
        };
        const envelope = await net.encryptSnapshot(payload, pass, { updatedAt: Math.max(now(), (head?.updatedAt || 0) + 1) });
        await net.putSnapshot(base, pass, envelope);
        metaSet({ syncLastAt: envelope.updatedAt, syncDirty: 0 });
      } else {
        metaSet({ syncLastAt: Math.max(lastAt, head.updatedAt || 0) });
      }
      onStatus('Синхронизировано ' + new Date().toLocaleTimeString('ru-RU'));
      if (manual) depsToast('Синхронизация выполнена');
      return true;
    } catch (e) {
      console.warn('sync failed', e);
      onStatus('Ошибка синхронизации: ' + (e.message || String(e)));
      if (manual) depsToast('Синхронизация не удалась: ' + (e.message || e), 5000);
      return false;
    } finally {
      syncRunning = false;
    }
  }

  return { syncConfigured, addTombstone, scheduleSyncPush, syncNow };
}
