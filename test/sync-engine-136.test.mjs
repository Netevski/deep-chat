import assert from 'node:assert/strict';
import { createSyncEngine, cleanHistory } from '../js/sync.js';

const chat = (id, updatedAt = 10) => ({ id, title: id, createdAt: 1, updatedAt,
  messages: [{ id: 'm', role: 'user', content: String(id) }] });
const scrubbed = (c) => ({ ...c, desk: { ...c.desk, assistant: { apiKey: 'LEAK' } } });

function harness(overrides = {}) {
  const meta = { ...(overrides.meta || {}) };
  let timerFn = null; let timerMs = null; let timerHandle = 0;
  let saved = null; let savedOk = true; let merges = []; let statuses = []; let toasts = [];
  let currentId = overrides.currentId ?? 'one';
  let chats = overrides.chats || [chat('one')];
  let envelope = { updatedAt: 100 };
  const putEnvelopes = [];
  const calls = { meta: 0, get: 0, put: 0, encrypt: 0, decrypt: 0 };
  const engine = createSyncEngine({
    getSettings: () => ({ syncUrl: 'https://sync.example.workers.dev/', syncPass: 'pass-phrase', ...(overrides.settings || {}) }),
    getChats: () => chats,
    getCurrentId: () => currentId,
    onMerged: async (mergedChats) => { merges.push(mergedChats); chats = mergedChats; saved = mergedChats; if (!savedOk) throw new Error('сохранение не удалось'); },
    scrubbedForExport: overrides.scrubbedForExport || scrubbed,
    onStatus: (t) => statuses.push(t),
    toast: (...args) => toasts.push(args),
    transport: {
      getSyncMeta: async () => { calls.meta++; return { exists: true, updatedAt: 50 }; },
      getSnapshot: async () => { calls.get++; return overrides.snapshot ?? { magic: 'mock', data: 'x' }; },
      putSnapshot: async (b, p, env) => { calls.put++; putEnvelopes.push(env); },
      encryptSnapshot: async (payload) => { calls.encrypt++; return { updatedAt: envelope.updatedAt, payload }; },
      decryptSnapshot: async () => { calls.decrypt++; return { chats: [chat('two', 30)], deleted: [{ id: 'gone', ts: 1 }] }; },
    },
    now: () => 1000,
    setTimeoutImpl: (fn, ms) => { timerFn = fn; timerMs = ms; return ++timerHandle; },
    clearTimeoutImpl: () => { timerFn = null; },
    getStorageMode: () => overrides.storageMode || 'idb',
    getMetaImpl: () => meta,
    setMetaImpl: (patch) => Object.assign(meta, patch),
    getTombstonesImpl: () => meta.syncTombstones || [],
  });
  return { engine, meta, calls, putEnvelopes, merges, statuses, toasts,
    fire: async () => { const f = timerFn; timerFn = null; if (f) await f(); if (f) await new Promise((r) => setTimeout(r, 0)); },
    chats: () => chats, currentId: () => currentId,
    setChats: (v) => { chats = v; }, setCurrentId: (v) => { currentId = v; },
    setSavedOk: (v) => { savedOk = v; }, setEnvelope: (v) => { envelope = v; },
    timerMs: () => timerMs,
  };
}

assert.deepEqual(cleanHistory([null, { id: 1 }, { id: 'ok', messages: [], desk: null }]).map((c) => c.id), ['ok']);

{
  const h = harness();
  assert.equal(h.engine.syncConfigured(), true);
  h.engine.addTombstone('a'); h.engine.addTombstone('a'); h.engine.addTombstone('b');
  assert.deepEqual(h.meta.syncTombstones, [{ id: 'a', ts: 1000 }, { id: 'b', ts: 1000 }]);
  h.engine.scheduleSyncPush();
  assert.equal(h.meta.syncDirty, 1);
  assert.equal(h.timerMs(), 60000);
  await h.fire();
  assert.equal(h.calls.put, 1);
  assert.equal(h.putEnvelopes[0].payload.chats[0].desk.assistant.apiKey, 'LEAK');
  assert.equal(h.meta.syncDirty, 0);
}

{
  const h = harness({ settings: { syncUrl: '', syncPass: '' } });
  assert.equal(h.engine.syncConfigured(), false);
  h.engine.scheduleSyncPush();
  assert.equal(h.meta.syncDirty, undefined);
  assert.equal(await h.engine.syncNow(false), false);
  assert.deepEqual(h.toasts, []);
  assert.equal(await h.engine.syncNow(true), false);
  assert.equal(h.statuses.at(-1), 'Заполните адрес воркера и кодовую фразу');
}

{
  const h = harness({ storageMode: 'local', settings: { syncUrl: 'x', syncPass: 'pass-phrase' } });
  assert.equal(await h.engine.syncNow(true), false);
  assert.match(h.statuses.at(-1), /приостановлена/);
  assert.equal(h.calls.meta, 0);
}

{
  const h = harness();
  assert.equal(await h.engine.syncNow(false), true);
  assert.equal(h.calls.put, 1);
  assert.equal(h.merges.length, 1);
  assert.deepEqual(h.chats().map((c) => c.id).sort(), ['one', 'two']);
  assert.equal(h.meta.syncTombstones.length, 1);
  const h2 = harness();
  h2.setSavedOk(false);
  assert.equal(await h2.engine.syncNow(false), false);
  assert.match(h2.statuses.at(-1), /Ошибка синхронизации/);
  assert.equal(h2.calls.put, 0);
}

{
  const h = harness();
  const first = h.engine.syncNow(false);
  const second = h.engine.syncNow(false);
  const [a, b] = await Promise.all([first, second]);
  assert.equal(b, false);
  assert.equal(a, true);
  assert.equal(h.calls.put, 1);
}

console.log('PASS: движок синхронизации (конфиг, tombstones, debounce, pull+merge, защита от повторного запуска)');
