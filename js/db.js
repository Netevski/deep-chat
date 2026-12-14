/**
 * IndexedDB — основное хранилище чатов.
 * В отличие от localStorage даёт большой квоте (~гигабайты) и не чистится
 * при каждом удобном случае, а в паре с navigator.storage.persist()
 * помечается браузером как «не удалять».
 *
 * Схема v2: стор `chats` хранит метаданные чата БЕЗ сообщений, стор `messages` —
 * по одной записи на сообщение (ключ [chatId, id], индекс byChat). Чат целиком
 * в памяти выглядит как раньше ({...meta, messages:[...]}), собирается при загрузке.
 * Старые базы v1 (сообщения внутри объекта чата) мигрируются при первой загрузке:
 * сообщения переписываются в стор messages, мета — без вложенного массива.
 */

const DB_NAME = 'deepchat';
const DB_VERSION = 2;
const STORE_CHATS = 'chats';
const STORE_MESSAGES = 'messages';
const STORE_META = 'meta';

let dbPromise = null;
let mode = 'idb';

export function storageMode() {
  return mode;
}

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) {
      reject(new Error('IndexedDB недоступен'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CHATS)) db.createObjectStore(STORE_CHATS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE_META)) db.createObjectStore(STORE_META);
      if (!db.objectStoreNames.contains(STORE_MESSAGES)) {
        const ms = db.createObjectStore(STORE_MESSAGES, { keyPath: ['chatId', 'id'] });
        ms.createIndex('byChat', 'chatId');
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Не удалось открыть IndexedDB'));
    req.onblocked = () => reject(new Error('IndexedDB заблокирован другой вкладкой'));
  }).catch((e) => {
    mode = 'local';
    dbPromise = null;
    throw e;
  });
  return dbPromise;
}

export async function available() {
  try {
    await open();
    return true;
  } catch {
    return false;
  }
}

function tx(store, kind) {
  return open().then((db) => db.transaction(store, kind).objectStore(store));
}

function wrap(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function stripMeta(chat) {
  const { messages: _ignored, ...rest } = chat || {};
  return rest;
}

let msgIdCounter = 0;
function recordsOf(chat) {
  const msgs = Array.isArray(chat?.messages) ? chat.messages : [];
  return msgs.map((msg, i) => {
    const data = (msg && typeof msg === 'object') ? msg : { role: 'user', content: String(msg ?? '') };
    if (!data.id) data.id = Date.now().toString(36) + (msgIdCounter++).toString(36) + Math.random().toString(36).slice(2, 7);
    return { chatId: chat.id, id: data.id, seq: i, data };
  });
}

export async function loadAllChats() {
  const db = await open();
  // Обе части истории должны принадлежать одному снимку. Сбой чтения — не пустая история.
  const t = db.transaction([STORE_CHATS, STORE_MESSAGES], 'readonly');
  const [metas, recs] = await Promise.all([
    wrap(t.objectStore(STORE_CHATS).getAll()),
    wrap(t.objectStore(STORE_MESSAGES).getAll()),
  ]);
  const byChat = new Map();
  for (const r of Array.isArray(recs) ? recs : []) {
    if (!r || typeof r.chatId !== 'string') continue;
    if (!byChat.has(r.chatId)) byChat.set(r.chatId, []);
    byChat.get(r.chatId).push(r);
  }
  for (const arr of byChat.values()) arr.sort((a, b) => (a.seq || 0) - (b.seq || 0));

  const result = [];
  const legacy = [];
  for (const meta of Array.isArray(metas) ? metas : []) {
    if (!meta || typeof meta !== 'object' || typeof meta.id !== 'string') continue;
    const embedded = Array.isArray(meta.messages) ? meta.messages : null;
    const stored = byChat.get(meta.id);
    const messages = stored ? stored.map((r) => r.data) : (embedded || []);
    result.push({ ...stripMeta(meta), messages });
    if (embedded !== null && !stored?.length) legacy.push(meta.id);
  }
  // миграция v1 → v2: переписать вложенные сообщения в стор messages.
  // Идемпотентно: мета без messages пишется только после успешной записи записей.
  for (const id of legacy) {
    const chat = result.find((c) => c.id === id);
    if (!chat) continue;
    try { await putChat(chat); }
    catch (e) { console.warn('legacy messages migration failed for chat', id, e); }
  }
  return result;
}

/** Промис, который резолвится по коммиту транзакции, а не по одному запросу:
    при abort (квота и т.п.) запрос может «успешно» выполниться, а транзакция — откатиться.
    run получает объект сторов по именам. */
function txDone(db, storeNames, run) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(storeNames, 'readwrite');
    const stores = {};
    for (const name of [].concat(storeNames)) stores[name] = t.objectStore(name);
    let settled = false;
    t.oncomplete = () => { if (!settled) { settled = true; resolve(); } };
    t.onerror = () => { if (!settled) { settled = true; reject(t.error || new Error('IndexedDB transaction failed')); } };
    t.onabort = () => { if (!settled) { settled = true; reject(t.error || new Error('IndexedDB transaction aborted')); } };
    try { run(stores); } catch (e) { try { t.abort(); } catch { /* ignore */ } reject(e); }
  });
}

/** Удаляет записи сообщений чата курсором по индексу, затем вызывает done() — внутри той же транзакции. */
function deleteChatMessages(store, chatId, done) {
  const cur = store.index('byChat').openCursor(IDBKeyRange.only(chatId));
  cur.onsuccess = () => {
    const c = cur.result;
    if (c) { c.delete(); c.continue(); }
    else done();
  };
  cur.onerror = () => done();
}

function putRecord(messages, rec) {
  messages.put(rec);
}

function writeChat(stores, chat) {
  const recs = recordsOf(chat);
  stores[STORE_CHATS].put(stripMeta(chat));
  deleteChatMessages(stores[STORE_MESSAGES], chat.id, () => {
    try { for (const r of recs) putRecord(stores[STORE_MESSAGES], r); }
    catch { stores[STORE_MESSAGES].transaction.abort(); }
  });
}

export async function putChat(chat) {
  return patchChats([chat]);
}

/** На восстановлении нельзя удалять чаты, которых не было в резервном хранилище. */
export async function patchChats(list, deleted = []) {
  const db = await open();
  await txDone(db, [STORE_CHATS, STORE_MESSAGES], (stores) => {
    const messages = stores[STORE_MESSAGES];
    for (const id of deleted) {
      stores[STORE_CHATS].delete(id);
      deleteChatMessages(messages, id, () => {});
    }
    for (const chat of list) writeChat(stores, chat);
  });
}

/** Запись метаданных чата и одного сообщения без удаления и переписывания
    остальных: промежуточные сохранения стриминга важно донести до диска
    вместе с правками стола (метаданные), но не переписывать всю историю. */
export async function putMessage(chat, message, seq) {
  const db = await open();
  const chatId = typeof chat === 'string' ? chat : chat?.id;
  const data = (message && typeof message === 'object') ? message : { role: 'user', content: String(message ?? '') };
  if (!data.id) data.id = Date.now().toString(36) + (msgIdCounter++).toString(36) + Math.random().toString(36).slice(2, 7);
  await txDone(db, [STORE_CHATS, STORE_MESSAGES], (stores) => {
    if (chat && typeof chat === 'object') stores[STORE_CHATS].put(stripMeta(chat));
    putRecord(stores[STORE_MESSAGES], { chatId, id: data.id, seq, data });
  });
  return data.id;
}

/** Полная замена набора чатов: старые id, отсутствующие в списке, удаляются.
    Раньше здесь был только upsert — удалённый чат мог воскреснуть после полного сейва. */
export async function putChats(list) {
  const db = await open();
  await txDone(db, [STORE_CHATS, STORE_MESSAGES], (stores) => {
    stores[STORE_CHATS].clear();
    stores[STORE_MESSAGES].clear();
    for (const c of list || []) {
      stores[STORE_CHATS].put(stripMeta(c));
      for (const r of recordsOf(c)) stores[STORE_MESSAGES].put(r);
    }
  });
}

export async function removeChat(id) {
  return patchChats([], [id]);
}

export async function clearChats() {
  const db = await open();
  await txDone(db, [STORE_CHATS, STORE_MESSAGES], (stores) => {
    stores[STORE_CHATS].clear();
    stores[STORE_MESSAGES].clear();
  });
}

export async function getMeta(key, fallback = null) {
  try {
    const store = await tx(STORE_META, 'readonly');
    const v = await wrap(store.get(key));
    return v === undefined ? fallback : v;
  } catch {
    return fallback;
  }
}

export async function setMeta(key, value) {
  try {
    const store = await tx(STORE_META, 'readwrite');
    await wrap(store.put(value, key));
  } catch {
    /* не критично */
  }
}

/** Просит браузер не вытеснять данные. Возвращает true, если режим постоянный. */
export async function ensurePersistent() {
  try {
    if (!navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export async function storageInfo() {
  const out = { mode: storageMode(), persistent: false, usage: 0, quota: 0 };
  try {
    if (navigator.storage?.persisted) out.persistent = await navigator.storage.persisted();
    if (navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      out.usage = est.usage || 0;
      out.quota = est.quota || 0;
    }
  } catch {
    /* ignore */
  }
  return out;
}

export function formatBytes(n) {
  if (!n) return '0 КБ';
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} КБ`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1048576).toFixed(1)} МБ`;
  return `${(n / 1073741824).toFixed(2)} ГБ`;
}
