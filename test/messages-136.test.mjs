import assert from 'node:assert/strict';
import { createMessageRenderer } from '../js/messages.js';

// --- фабрика с фейками: модуль не должен импортировать app.js ---
const BOOT = 1_000;

function makeRenderer(overrides = {}) {
  const state = {
    versionDiff: overrides.versionDiff ?? false,
    describeOpCalls: [],
    renderMarkdownCalls: [],
  };
  const renderer = createMessageRenderer({
    // минимальный фейк: имитирует обёртку <div class="md">…</div> настоящего рендера
    renderMarkdown: (s) => {
      state.renderMarkdownCalls.push(s);
      return `<div class="md">MD(${s})</div>`;
    },
    // честный escape по образцу js/markdown.js (без DOM)
    escapeHtml: (s) => String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
    // фейк describeOp: эхо kind + args.sortKey, чтобы проверить проброс args как есть
    describeOp: (op) => {
      state.describeOpCalls.push(op);
      return `OP:${op.kind}:${op.args?.a ?? ''}->${op.args?.b ?? ''}`;
    },
    askToolName: 'ask_user',
    bootTs: overrides.bootTs ?? BOOT,
    dicePlayed: overrides.dicePlayed ?? new Map(),
    // настройка может меняться в рантайме — вызов на каждый рендер, как settings.ui?.versionDiff
    isVersionDiffEnabled: () => state.versionDiff,
  });
  return { renderer, state };
}

// ---------- reasoningHtml: pending ----------
{
  const { renderer } = makeRenderer();
  const html = renderer.reasoningHtml({ pending: true, reasoning: 'думаю', reasoningOpen: false, ms: 5000 });
  // pending: open всегда true (игнорирует reasoningOpen), класс thinking, лейбл «Размышляет…», длительности нет
  assert.ok(html.includes('class="reasoning thinking"'), html);
  assert.ok(html.includes('data-open="true"'), html);
  assert.ok(html.includes('<span class="rl">Размышляет…</span><span class="rd"></span>'), html);
  // срез обёртки .md делается регуляркой внутри reasoningHtml
  assert.ok(html.includes('<div class="reasoning-body">MD(думаю)</div>'), html);
}

// ---------- reasoningHtml: готовое ----------
{
  const { renderer } = makeRenderer();
  const done = renderer.reasoningHtml({ pending: false, reasoning: 'готово', reasoningOpen: true, ms: 1500 });
  assert.ok(done.includes('class="reasoning"'), done);
  assert.ok(!done.includes('thinking'), done);
  assert.ok(done.includes('data-open="true"'), done);
  assert.ok(done.includes('<span class="rl">Размышления</span><span class="rd"> · 2 с</span>'), done); // 1500мс -> 2с

  const closed = renderer.reasoningHtml({ pending: false, reasoning: 'x', ms: 400 });
  assert.ok(closed.includes('data-open="false"'), closed); // reasoningOpen undefined -> !!undefined
  assert.ok(closed.includes('<span class="rd"> · 1 с</span>'), closed); // минимум 1с

  const noMs = renderer.reasoningHtml({ pending: false, reasoning: 'x', reasoningOpen: true });
  assert.ok(noMs.includes('<span class="rd"></span>'), noMs); // без ms длительности нет
}

// ---------- toolEventInfo: pending ----------
{
  const { renderer, state } = makeRenderer();
  const info = renderer.toolEventInfo({
    name: 'add_lore', args: { name: 'Мир' },
    out: { status: 'pending_confirmation', detail: 'игнорируется', summary: 'тоже' },
  });
  assert.deepEqual(info, {
    icon: '📚', label: 'Лорбук: Мир', detail: 'ждёт подтверждения', failed: false, pending: true,
  });
  // NB: карта строится целиком на каждый вызов (строки-в-строку из app.js) —
  // describeOp для relation_add/delete вызывается жадно, даже если ev не про отношения.
  assert.equal(state.describeOpCalls.length, 2);
  assert.deepEqual(state.describeOpCalls.map((c) => c.kind), ['relation_add', 'relation_delete']);
}

// ---------- toolEventInfo: failed ----------
{
  const { renderer } = makeRenderer();
  const withErr = renderer.toolEventInfo({ name: 'add_note', args: { title: 'T' }, out: { ok: false, error: 'взрыв' } });
  assert.equal(withErr.failed, true);
  assert.equal(withErr.pending, false);
  assert.equal(withErr.detail, 'взрыв');

  const noErr = renderer.toolEventInfo({ name: 'add_note', args: { title: 'T' }, out: { ok: false } });
  assert.equal(noErr.detail, 'ошибка'); // fallback без out.error

  const okInfo = renderer.toolEventInfo({ name: 'add_note', args: { title: 'T' }, out: { ok: true, detail: 'd-val' } });
  assert.equal(okInfo.failed, false);
  assert.equal(okInfo.detail, 'd-val');
}

// ---------- toolEventInfo: relation_add / relation_delete через describeOp ----------
{
  const { renderer, state } = makeRenderer();
  const args = { a: 'Альфа', b: 'Бета' };
  const add = renderer.toolEventInfo({ name: 'relation_add', args, out: {} });
  assert.equal(add.icon, '🔗');
  assert.equal(add.label, 'OP:relation_add:Альфа->Бета');
  assert.equal(add.detail, ''); // out пуст -> detail ''
  // из-за жадного построения карты ищем нужный вызов в логе, а не последний
  const addCall = state.describeOpCalls.find((c) => c.kind === 'relation_add');
  assert.deepEqual(addCall, { kind: 'relation_add', args });
  assert.equal(addCall.args, args); // проброшен тот же объект args, без копии

  const del = renderer.toolEventInfo({ name: 'relation_delete', args, out: {} });
  assert.equal(del.label, 'OP:relation_delete:Альфа->Бета');
  assert.deepEqual(state.describeOpCalls.find((c) => c.kind === 'relation_delete'), { kind: 'relation_delete', args });

  // неизвестный тул -> fallback 🛠️ + имя как label; ask_user -> Опросник через askToolName
  const unk = renderer.toolEventInfo({ name: 'mystery_tool', args: {}, out: {} });
  assert.deepEqual([unk.icon, unk.label], ['🛠️', 'mystery_tool']);
  const ask = renderer.toolEventInfo({ name: 'ask_user', args: {}, out: {} });
  assert.deepEqual([ask.icon, ask.label], ['❓', 'Опросник']);
}

// ---------- toolEventChip: escape + классы ----------
{
  const dicePlayed = new Map();
  const { renderer } = makeRenderer({ dicePlayed });
  // label/detail содержат разметку — обязаны экранироваться (icon — нет, он из словаря)
  const ev = {
    id: 'ev1', name: 'add_lore', ts: BOOT - 1, // до BOOT_TS — без dice-анимации
    args: { name: '<script>Мир</script>' },
    out: { ok: false, error: '<b>boom</b>&"x"' },
  };
  const chip = renderer.toolEventChip(ev, false);
  assert.ok(chip.includes('class="tool-ev failed"'), chip);
  assert.ok(!chip.includes('pending'), chip);
  assert.ok(chip.includes('<span class="ev-label">Лорбук: &lt;script&gt;Мир&lt;/script&gt;</span>'), chip);
  assert.ok(chip.includes('<span class="ev-detail">&lt;b&gt;boom&lt;/b&gt;&amp;&quot;x&quot;</span>'), chip);
  assert.ok(!chip.includes('<script>'), chip);
  assert.ok(!chip.includes('<b>boom</b>'), chip);

  // pending-класс + enter-класс
  const pend = renderer.toolEventChip({ id: 'ev2', name: 'add_note', args: { title: 'T' }, out: { status: 'pending_confirmation' } }, true);
  assert.ok(pend.includes('class="tool-ev pending ev-in"'), pend);
  assert.ok(pend.includes('<span class="ev-detail">ждёт подтверждения</span>'), pend);

  // свежий roll_dice после BOOT_TS: anim-dice + запись в dicePlayed (+1600); старый (ts < BOOT_TS) — без анимации
  const fresh = renderer.toolEventChip({ id: 'dice1', name: 'roll_dice', ts: BOOT, args: { notation: '1d6' }, out: {} }, false);
  assert.ok(fresh.includes('class="tool-ev dice anim-dice"'), fresh);
  assert.ok(dicePlayed.has('dice1'), 'dicePlayed должен записать id');
  const again = renderer.toolEventChip({ id: 'dice1', name: 'roll_dice', ts: BOOT, args: { notation: '1d6' }, out: {} }, false);
  assert.ok(again.includes('anim-dice'), again); // ещё в окне 1600мс -> fresh
  const old = renderer.toolEventChip({ id: 'dice-old', name: 'roll_dice', ts: BOOT - 1, args: { notation: '1d6' }, out: {} }, false);
  assert.ok(old.includes('class="tool-ev dice"'), old);
  assert.ok(!old.includes('anim-dice'), old);
  assert.ok(!dicePlayed.has('dice-old'), old);
}

// ---------- msgMenuHtml: границы версий, disabled, isLast ----------
{
  const { renderer, state } = makeRenderer();
  // одна версия: prev/next disabled, счётчик «1 / 1», vdiff нет даже при включённой настройке не проверяется здесь
  const single = renderer.msgMenuHtml({ id: 'm1' }, false);
  assert.ok(single.includes('data-last="0"'), single);
  assert.ok(single.includes('<span class="mm-count">1 / 1</span>'), single);
  assert.equal((single.match(/disabled/g) || []).length, 2, single);
  assert.ok(!single.includes('data-vdiff'), single);

  // 3 версии, cur = vIndex+1; последняя версия для isLast=true
  const multi = renderer.msgMenuHtml({ id: 'm2', versions: [{}, {}, {}], vIndex: 1 }, true);
  assert.ok(multi.includes('data-last="1"'), multi);
  assert.ok(multi.includes('<span class="mm-count">2 / 3</span>'), multi);
  assert.ok(!multi.includes('disabled'), multi);
  assert.ok(multi.includes('data-vprev="m2"'), multi);
  assert.ok(multi.includes('data-vnext="m2"'), multi);

  // vIndex за границей — cur клампится к total
  const clamped = renderer.msgMenuHtml({ id: 'm3', versions: [{}, {}], vIndex: 9 }, false);
  assert.ok(clamped.includes('<span class="mm-count">2 / 2</span>'), clamped);

  // пустой массив версий -> total = 1 (fallback || 1)
  const empty = renderer.msgMenuHtml({ id: 'm4', versions: [] }, false);
  assert.ok(empty.includes('<span class="mm-count">1 / 1</span>'), empty);
}

// ---------- msgMenuHtml: versionDiff выкл/вкл (через живой isVersionDiffEnabled) ----------
{
  const { renderer, state } = makeRenderer(); // versionDiff по умолчанию false
  const m = { id: 'm9', versions: [{}, {}], vIndex: 0 };
  assert.ok(!renderer.msgMenuHtml(m, false).includes('data-vdiff'));

  state.versionDiff = true; // та же фабрика, настройка «поменялась» — значение читается на каждый вызов
  const on = renderer.msgMenuHtml(m, false);
  assert.ok(on.includes('data-vdiff="m9"'), on);
  assert.ok(on.includes('title="Сравнить версии"'), on);

  state.versionDiff = false;
  assert.ok(!renderer.msgMenuHtml(m, false).includes('data-vdiff'));

  // включён, но версий > 1 нет — vdiff не показываем
  state.versionDiff = true;
  assert.ok(!renderer.msgMenuHtml({ id: 'm10' }, false).includes('data-vdiff'));
}

// ---------- msgMenuHtml: без isVersionDiffEnabled в deps -> vdiff никогда не появляется ----------
{
  const bare = createMessageRenderer({
    renderMarkdown: (s) => s, escapeHtml: String, describeOp: () => '',
    askToolName: 'ask_user', bootTs: BOOT, dicePlayed: new Map(),
  });
  assert.ok(!bare.msgMenuHtml({ id: 'm11', versions: [{}, {}] }, false).includes('data-vdiff'));
  assert.ok(bare.msgMenuHtml({ id: 'm11', versions: [{}, {}] }, false).includes('<span class="mm-count">1 / 2</span>'));
}

console.log('messages-136: ok');
