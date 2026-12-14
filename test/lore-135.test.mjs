import assert from 'node:assert/strict';
import { estimateTokens } from '../js/context.js';
import { defaultDesk, buildDeskContext, buildAssistantPayload } from '../js/desk.js';

const desk = defaultDesk();
for (let i = 0; i < 32; i++) {
  desk.lore.entries.push({ id: `e${i}`, name: `Канон-${i}.`, text: 'Свет в окне. '.repeat(45) });
}
const budget = desk.lore.entries.reduce((sum, e) => sum + estimateTokens(`### ${e.name}\n${e.text}`.trim()), 0);
assert.ok(budget > 6000 && budget < 16000);
const count = (text) => (text.match(/### Канон-/g) || []).length;
assert.equal(count(buildDeskContext(desk, { maxContext: 64000 }).text), 32);
assert.equal(count(buildDeskContext(desk, { maxContext: budget * 4 }).text), 32);
desk.lore.entries[0].pinned = true;
const recentText = 'Каким был Канон-7.?';
const trimmed = buildDeskContext(desk, { maxContext: budget * 4 - 1, recentText }).text;
assert.equal(count(trimmed), 2);
assert.match(trimmed, /Канон-0\./);
assert.match(trimmed, /Канон-7\./);
assert.equal(count(buildAssistantPayload({ desk, settings: { maxContext: 16000 } }).messages[0].content), 1);
assert.equal(count(buildAssistantPayload({ desk, settings: { maxContext: 64000 } }).messages[0].content), 32);
for (const e of desk.lore.entries) e.text = e.text.repeat(3);
const large = buildDeskContext(desk, { maxContext: 128000 });
assert.ok(large.tokens > 16000);
assert.equal(count(large.text), 32);
console.log('PASS: лорбук на границе 25%, большие окна, отбор по именам и помощник');
