import assert from 'node:assert/strict';
import {
  applyOp, buildAssistantPayload, defaultDesk, describeOp, normalizeDesk, opArea,
  pushJournal, queuePending, restoreArea, runToolCall, safeId, snapshotArea, toolDefinitions,
} from '../js/desk.js';

function makeDesk() {
  const d = defaultDesk();
  d.characterEnabled = true;
  d.characters = [{ id: 'a', name: 'Ирма' }, { id: 'b', name: 'Гром' }];
  d.activeCharacter = 'a';
  d.inventory.enabled = true;
  d.synergy.charInventory = true;
  d.inventory.items = [
    { id: 'other', owner: 'b', name: 'Ключ', qty: 4 },
    { id: 'free', owner: '', name: 'Ключ', qty: 7 },
    { id: 'own', owner: 'a', name: 'Ключ', qty: 1 },
  ];
  return normalizeDesk(d);
}

const link = { from: 'Ирма', to: 'Гром', label: 'союзники' };
const reverse = { from: 'гром', to: ' ИРМА ' };

{
  const d = makeDesk();
  const schema = (options) => toolDefinitions(d, options).find((t) => t.function.name === 'relation_add')?.function;
  assert.equal(opArea('relation_add', link), 'char');
  assert.deepEqual(schema().parameters.required, ['from', 'to']);
  for (const key of ['from', 'to', 'label']) assert.equal(schema().parameters.properties[key].type, 'string');
  assert.equal(schema({ enabled: { character: false } }), undefined);
  assert.equal(schema({ assistant: true }), undefined);
  d.perms.char = 'manual';
  assert.equal(schema(), undefined);
  for (const mode of ['ask', 'auto']) {
    d.assistant.perms.char = mode;
    assert.ok(schema({ assistant: true }));
    assert.equal(schema({ assistant: true, enabled: { character: false } }), undefined);
  }
}

{
  const d = makeDesk();
  for (const args of [{}, { ...link, from: ' ' }, { ...link, to: 'Никто' }, { ...link, from: ' гром ' }, { ...link, label: {} }]) {
    assert.equal(runToolCall(d, 'relation_add', args).ok, false);
  }
  const p = queuePending(d, { kind: 'relation_add', args: link });
  assert.match(describeOp(p), /Ирма.*Гром.*союзники/);
  assert.deepEqual(d.relations, []);
  const area = opArea(p.kind, p.args);
  const snapshot = snapshotArea(d, area);
  const res = runToolCall(d, p.kind, p.args);
  assert.equal(res.ok, true);
  assert.equal(res.area, area);
  assert.ok(safeId(res.data.id));
  assert.deepEqual(d.relations, [{ id: res.data.id, from: 'a', to: 'b', label: 'союзники' }]);
  assert.match(res.summary, /Ирма.*Гром.*союзники/);
  pushJournal(d, { area, summary: res.summary, snapshot });
  assert.match(buildAssistantPayload({ desk: d }).messages[0].content, /Ирма → Гром: союзники/);
  for (const args of [link, { ...reverse, label: 'враги' }]) {
    assert.equal(runToolCall(d, 'relation_add', args).ok, false);
  }
  assert.equal(d.relations.length, 1);
  assert.equal(d.relations[0].label, 'союзники');
  assert.ok(restoreArea(d, d.journal[0].area, d.journal[0].snapshot));
  assert.deepEqual(d.relations, []);
  const added = applyOp(d, { kind: 'relation_add', args: reverse });
  assert.deepEqual(added.data, { id: added.data.id, from: 'b', to: 'a', label: '' });
  assert.ok(runToolCall(d, 'hide_entity', { kind: 'relation', ...link }).ok);
  assert.equal(d.relations[0].hidden, true);
  assert.ok(runToolCall(d, 'relation_delete', link).ok);
  assert.deepEqual(d.relations, []);
}

{
  const d = makeDesk();
  const others = globalThis.structuredClone(d.inventory.items.slice(0, 2));
  const change = (action) => runToolCall(d, 'inv_change', { action, name: ' КЛЮЧ ', qty: 2, owner: 'b', inventoryOwner: 'b' });
  assert.equal(change('add').data.qty, 3);
  assert.equal(change('update').data.qty, 2);
  assert.ok(change('remove').ok);
  assert.equal(change('update').ok, false);
  assert.equal(change('remove').ok, false);
  assert.equal(runToolCall(d, 'inv_delete', { name: 'Ключ' }).ok, false);
  assert.deepEqual(d.inventory.items, others);
  assert.equal(change('add').data.owner, 'a');
  assert.ok(runToolCall(d, 'inv_delete', { name: ' ключ ', owner: 'b' }).ok);
  assert.deepEqual(d.inventory.items, others);
}

{
  const d = makeDesk();
  d.synergy.charInventory = false;
  assert.equal(runToolCall(d, 'inv_change', { action: 'add', name: 'Ключ' }).data.qty, 5);
  assert.equal(runToolCall(d, 'inv_change', { action: 'update', name: 'Ключ', qty: 9 }).data.id, 'other');
  assert.ok(runToolCall(d, 'inv_change', { action: 'remove', name: 'Ключ' }).ok);
  assert.deepEqual(d.inventory.items.map((i) => i.id), ['free', 'own']);
  assert.ok(runToolCall(d, 'inv_delete', { name: 'Ключ' }).ok);
  assert.deepEqual(d.inventory.items, []);
  assert.equal(runToolCall(d, 'inv_change', { action: 'add', name: 'Ключ' }).data.owner, '');
}

// Повторяем путь acceptPending после сохранения, смены персонажа и загрузки стола.
for (const action of ['add', 'update', 'remove', 'delete']) {
  const initial = makeDesk();
  const kind = action === 'delete' ? 'inv_delete' : 'inv_change';
  const args = { name: 'Ключ', action, qty: 8, owner: 'b' };
  if (action === 'add') initial.inventory.items.pop();
  const pending = queuePending(initial, { kind, args });
  assert.match(pending.summary, /Ирма/);
  initial.activeCharacter = 'b';
  initial.characters[1].invEnabled = false;
  const d = normalizeDesk(JSON.parse(JSON.stringify(initial)));
  const others = globalThis.structuredClone(d.inventory.items.slice(0, 2));
  const [p] = d.pending;
  assert.ok(runToolCall(d, p.kind, p.args).ok);
  assert.equal(d.activeCharacter, 'b');
  assert.deepEqual(d.inventory.items.slice(0, 2), others);
  const own = d.inventory.items.filter((it) => it.owner === 'a');
  assert.deepEqual(own.map((it) => it.qty), ['add', 'update'].includes(action) ? [8] : []);
}

{
  const d = makeDesk();
  const args = { name: 'Ключ', inventoryOwner: 'a' };
  const p = queuePending(d, { kind: 'inv_delete', args });
  d.activeCharacter = 'b';
  // Одинаковые аргументы нового вызова не дают модели права на вещи первого владельца.
  assert.ok(runToolCall(d, 'inv_delete', args).ok);
  assert.deepEqual(d.inventory.items.map((i) => i.id), ['free', 'own']);
  assert.ok(applyOp(d, p).ok);
  assert.deepEqual(d.inventory.items.map((i) => i.id), ['free']);
}

for (const kind of ['inv_change', 'inv_delete']) {
  for (const state of ['disabled', 'deleted', 'shared']) {
    const d = makeDesk();
    const p = queuePending(d, { kind, args: { name: 'Ключ', action: 'remove' } });
    const before = globalThis.structuredClone(d.inventory.items);
    d.activeCharacter = 'b';
    if (state === 'disabled') d.characters[0].invEnabled = false;
    if (state === 'deleted') d.characters.shift();
    if (state === 'shared') d.synergy.charInventory = false;
    assert.equal(runToolCall(d, p.kind, p.args).ok, false);
    assert.deepEqual(d.inventory.items, before);
  }
}

console.log('desk-135: проверки связей и инвентаря пройдены');
