import assert from 'node:assert/strict';
import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import { putMessage, loadAllChats, putChats } from '../js/db.js';
import { saveMessage } from '../js/store.js';

Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: () => null, setItem: () => {}, removeItem: () => {},
} });
globalThis.IDBKeyRange = IDBKeyRange;
globalThis.indexedDB = indexedDB;

const seed = { id: 'c1', title: 'T', messages: [
  { id: 'm1', role: 'user', content: 'привет' },
  { id: 'm2', role: 'assistant', content: 'первая часть' },
  { id: 'm3', role: 'assistant', content: 'не трогать' },
] };
await putChats([seed]);

const grown = { ...seed.messages[1], content: 'первая вторая' };
await putMessage('c1', grown, 1);
let [loaded] = await loadAllChats();
assert.equal(loaded.messages[1].content, 'первая вторая');
assert.equal(loaded.messages[2].content, 'не трогать');

const chat2 = { ...seed, messages: [seed.messages[0], grown, seed.messages[2]] };
assert.equal(await saveMessage([chat2], chat2, 'm2'), true);
[loaded] = await loadAllChats();
assert.equal(loaded.messages[1].content, 'первая вторая');
assert.equal(loaded.messages[0].content, 'привет');

await putChats([{ id: 'c2', title: 'U', messages: [{ id: 'x1', role: 'user', content: 'x' }] }]);
[loaded] = await loadAllChats();
assert.equal(loaded.id, 'c2');
assert.equal(await saveMessage([loaded], loaded, 'missing'), true);
[loaded] = await loadAllChats();
assert.equal(loaded.messages.length, 1);

console.log('PASS: putMessage и saveMessage пишут одно сообщение, остальные не трогают');
