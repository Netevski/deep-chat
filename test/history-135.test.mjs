import assert from 'node:assert/strict';
import { indexedDB, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb';
import { initChats, saveChats, removeChat, getTombstones, setMeta, storageMode } from '../js/store.js';
import { loadAllChats, putChats } from '../js/db.js';
import { mergeHistory } from '../js/sync.js';

const local = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (k) => local.get(k) ?? null,
  setItem: (k, v) => local.set(k, v),
  removeItem: (k) => local.delete(k),
} });
globalThis.IDBKeyRange = IDBKeyRange;
const legacy = 'dc.chats.v1';
const story = (id, updatedAt = 10) => ({ id, title: id, createdAt: 1, updatedAt,
  messages: [{ id: 'msg', role: 'user', content: `${id}-${updatedAt}` }],
});
const ids = (list) => list.map((c) => c.id).sort();
const storedIds = async () => ids(await loadAllChats());
const expectFallback = async () => {
  const warn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args);
  try {
    const boot = await initChats();
    assert.equal(boot.mode, 'local');
    assert.equal(warnings.length, 1);
    return boot.chats;
  } finally { console.warn = warn; }
};

// База создана до запуска приложения, но первое открытие заблокировано.
const seed = new Promise((resolve, reject) => {
  const req = indexedDB.open('deepchat', 2);
  req.onupgradeneeded = () => {
    const db = req.result;
    db.createObjectStore('chats', { keyPath: 'id' }).put(story('old'));
    db.createObjectStore('messages', { keyPath: ['chatId', 'id'] }).createIndex('byChat', 'chatId');
    db.createObjectStore('meta');
  };
  req.onerror = () => reject(req.error);
  req.onsuccess = () => { req.result.close(); resolve(); };
});
await seed;
globalThis.indexedDB = { open() { throw new Error('Temporary failure'); } };
const live = await expectFallback();
assert.deepEqual(live, []);
globalThis.indexedDB = indexedDB;
const added = story('new');
live.push(added);
assert.deepEqual(await Promise.all([saveChats(live, added), saveChats(live, added)]), [true, true]);
assert.equal(storageMode(), 'idb');
assert.deepEqual(ids(live), ['new', 'old']);
assert.equal(live[0], added);
assert.deepEqual(await storedIds(), ['new', 'old']);
assert.equal(local.has(legacy), false);
assert.equal((await loadAllChats()).find((c) => c.id === 'old').messages[0].content, 'old-10');

// После перезапуска обе копии могут быть непустыми. Старая копия не затирает свежую.
local.set(legacy, JSON.stringify([story('old', 2), story('new', 22), story('offline')]));
const afterRestart = await initChats();
assert.equal(afterRestart.mode, 'idb');
assert.equal(afterRestart.migrated, 2);
assert.deepEqual(await storedIds(), ['new', 'offline', 'old']);
for (const c of await loadAllChats()) assert.equal(c.messages[0].content, `${c.id}-${c.id === 'new' ? 22 : 10}`);
assert.equal(local.has(legacy), false);

// Ошибка чтения сообщений не означает, что история пуста. Копия остаётся до коммита.
const getAll = IDBObjectStore.prototype.getAll;
IDBObjectStore.prototype.getAll = function (...args) {
  if (this.name === 'messages') throw new Error('Read failed');
  return getAll.apply(this, args);
};
try {
  const offline = await expectFallback();
  offline.push(story('draft'));
  assert.equal(await saveChats(offline), true);
  assert.equal(storageMode(), 'local');
  assert.deepEqual(ids(JSON.parse(local.get(legacy))), ['draft']);
} finally { IDBObjectStore.prototype.getAll = getAll; }
assert.deepEqual(ids((await initChats()).chats), ['draft', 'new', 'offline', 'old']);
assert.equal(local.has(legacy), false);

const deletion = { id: 'old', ts: Date.now() + 1000 };
setMeta({ syncTombstones: [deletion] });
await removeChat(story('old'), []);
const backup = [story('old'), story('control')];
const restored = mergeHistory(await loadAllChats(), backup, getTombstones(), { importing: true });
assert.equal(restored.added, 2);
assert.equal(restored.tombstones.length, 0);
assert.ok(restored.chats.find((c) => c.id === 'old').updatedAt > deletion.ts);
assert.equal(restored.chats.find((c) => c.id === 'control').updatedAt, 10);
assert.equal(backup[0].updatedAt, 10);
assert.ok(await saveChats(restored.chats));
setMeta({ syncTombstones: restored.tombstones });
const synced = mergeHistory((await initChats()).chats, [story('old')], [deletion]);
assert.deepEqual(ids(synced.chats), ['control', 'draft', 'new', 'offline', 'old']);
assert.deepEqual(synced.tombstones, []);
assert.equal(mergeHistory([story('old')], [], [deletion]).chats.length, 0);
assert.equal(mergeHistory([story('old', 99)], backup, [], { importing: true }).chats[0].updatedAt, 99);

// Удаление во время сбоя нельзя отменять при восстановлении хранилища.
await putChats([story('gone'), story('keep')]);
setMeta({ syncTombstones: [{ id: 'gone', ts: 11 }] });
local.set(legacy, JSON.stringify([story('gone'), story('local')]));
assert.deepEqual(ids((await initChats()).chats), ['keep', 'local']);
assert.deepEqual(await storedIds(), ['keep', 'local']);
console.log('PASS: восстановление IndexedDB, миграция, сбой чтения, импорт и синхронизация');
