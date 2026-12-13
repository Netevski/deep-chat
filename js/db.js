/**
 * IndexedDB — основное хранилище чатов.
 * В отличие от localStorage даёт большой квоте (~гигабайты) и не чистится
 * при каждом удобном случае, а в паре с navigator.storage.persist()
 * помечается браузером как «не удалять».
 */

const DB_NAME = 'deepchat';
const DB_VERSION = 1;
const STORE_CHATS = 'chats';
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

export async function loadAllChats() {
  const store = await tx(STORE_CHATS, 'readonly');
  const all = await wrap(store.getAll());
  return Array.isArray(all) ? all : [];
}

/** Промис, который резолвится по коммиту транзакции, а не по одному запросу:
    при abort (квота и т.п.) запрос может «успешно» выполниться, а транзакция — откатиться. */
function txDone(db, storeName, run) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(storeName, 'readwrite');
    const store = t.objectStore(storeName);
    let settled = false;
    t.oncomplete = () => { if (!settled) { settled = true; resolve(); } };
    t.onerror = () => { if (!settled) { settled = true; reject(t.error || new Error('IndexedDB transaction failed')); } };
    t.onabort = () => { if (!settled) { settled = true; reject(t.error || new Error('IndexedDB transaction aborted')); } };
    try { run(store); } catch (e) { try { t.abort(); } catch { /* ignore */ } reject(e); }
  });
}

export async function putChat(chat) {
  const db = await open();
  await txDone(db, STORE_CHATS, (store) => store.put(chat));
}

/** Полная замена набора чатов: старые id, отсутствующие в списке, удаляются.
    Раньше здесь был только upsert — удалённый чат мог воскреснуть после полного сейва. */
export async function putChats(list) {
  const db = await open();
  await txDone(db, STORE_CHATS, (store) => {
    store.clear();
    for (const c of list || []) store.put(c);
  });
}

export async function removeChat(id) {
  const db = await open();
  await txDone(db, STORE_CHATS, (store) => store.delete(id));
}

export async function clearChats() {
  const db = await open();
  await txDone(db, STORE_CHATS, (store) => store.clear());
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
