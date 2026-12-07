/**
 * Тесты чистой логики: Markdown-рендер, подсветка кода, разбор SSE, окно контекста.
 * Запуск:  node test/logic.test.mjs
 */
import { renderMarkdown, highlight, escapeHtml } from '../js/markdown.js';
import { buildEndpoint, streamChat, ApiError } from '../js/api.js';
import { estimateTokens, buildPayload } from '../js/context.js';
import {
  defaultDesk, normalizeDesk, parseDice, rollDice, rollInt, pickRandom,
  buildDeskContext, toolDefinitions, applyOp, snapshotArea, restoreArea,
  assistantEnabled, buildAssistantPayload, queuePending, runToolCall,
} from '../js/desk.js';

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, extra = '') {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}`);
  } else {
    fail++;
    failures.push(name + (extra ? ` → ${extra}` : ''));
    console.log(`  FAIL  ${name}${extra ? ` → ${extra}` : ''}`);
  }
}

function has(hay, needle, name) {
  ok(name, String(hay).includes(needle), `ожидалось «${needle}»`);
}

console.log('\n== Markdown ==');
{
  const h = renderMarkdown('# Заголовок\n\nТекст **жирный** и *курсив*, `код`, ~~зачёркнуто~~.');
  has(h, '<h1>Заголовок</h1>', 'h1');
  has(h, '<strong>жирный</strong>', 'bold');
  has(h, '<em>курсив</em>', 'italic');
  has(h, '<code>код</code>', 'inline code');
  has(h, '<del>зачёркнуто</del>', 'strike');
}
{
  const h = renderMarkdown('- один\n- два\n  - вложенный\n- три');
  has(h, '<ul>', 'ul открыт');
  ok('ul: 3 верхних пункта + вложенный', (h.match(/<li>/g) || []).length === 4, `li=${(h.match(/<li>/g) || []).length}`);
  has(h, '<ul><li>вложенный</li></ul>', 'вложенный список');
}
{
  const h = renderMarkdown('1. первый\n2. второй');
  has(h, '<ol><li>первый</li>', 'ordered list');
}
{
  const h = renderMarkdown('```js\nconst x = 1; // привет\n```');
  has(h, 'class="code-block"', 'code block wrapper');
  has(h, 'data-copy', 'кнопка копирования');
  has(h, 'class="lang">js<', 'язык в шапке');
  has(h, 'tok-k">const', 'подсветка keyword');
  has(h, 'tok-c', 'подсветка комментария');
}
{
  const h = renderMarkdown('```js\nconst a = "**не жирный**";\n```');
  ok('внутри кода markdown не применяется', !h.includes('<strong>'), h.slice(0, 120));
}
{
  const h = renderMarkdown('| a | b |\n|---|---|\n| 1 | 2 |');
  has(h, '<table>', 'таблица');
  has(h, '<th>a</th>', 'заголовок таблицы');
  has(h, '<td>1</td>', 'ячейка');
}
{
  const h = renderMarkdown('> цитата\n> вторая строка');
  has(h, '<blockquote>цитата<br>вторая строка</blockquote>', 'blockquote');
}
{
  const h = renderMarkdown('Ссылка [DeepSeek](https://deepseek.com) и https://example.com');
  has(h, 'href="https://deepseek.com"', 'markdown-ссылка');
  has(h, 'href="https://example.com"', 'голая ссылка');
}
{
  const h = renderMarkdown('<img src=x onerror="alert(1)"> <script>alert(2)</script>');
  ok('XSS экранирован', !h.includes('<script') && !h.includes('<img'), h.slice(0, 160));
  has(h, '&lt;img', 'тег выведен текстом');
}
{
  const h = renderMarkdown('Строка один\nстрока два');
  has(h, 'Строка один<br>строка два', 'перенос строки внутри абзаца');
}
ok('escapeHtml', escapeHtml('<a & "b">') === '&lt;a &amp; &quot;b&quot;&gt;');

console.log('\n== Подсветка ==');
{
  const h = highlight('def f(x):\n  # коммент\n  return "s"', 'python');
  has(h, 'tok-k">def', 'python def');
  has(h, 'tok-c', 'python комментарий');
  has(h, 'tok-s', 'python строка');
}
{
  const h = highlight('<div class="x">hi</div>', 'html');
  has(h, 'tok-t">', 'html тег');
  ok('html тег экранирован', h.includes('&lt;'), h.slice(0, 80));
}
ok('неизвестный язык не падает', typeof highlight('a < b', 'zzz') === 'string' && highlight('a < b', 'zzz').includes('&lt;'));

console.log('\n== API: адреса ==');
{
  globalThis.location = undefined;
  ok('без /v1', buildEndpoint('https://api.deepseek.com') === 'https://api.deepseek.com/chat/completions', buildEndpoint('https://api.deepseek.com'));
  ok('с /v1', buildEndpoint('https://api.deepseek.com/v1') === 'https://api.deepseek.com/v1/chat/completions');
  ok('слэш в конце', buildEndpoint('https://api.deepseek.com/v1/') === 'https://api.deepseek.com/v1/chat/completions');
  ok('уже полный путь', buildEndpoint('https://openrouter.ai/api/v1/chat/completions') === 'https://openrouter.ai/api/v1/chat/completions');
  ok('пусто → дефолт', buildEndpoint('') === 'https://api.deepseek.com/v1/chat/completions');
  ok('трим пробелов', buildEndpoint('  https://api.deepseek.com/v1  ') === 'https://api.deepseek.com/v1/chat/completions');
}

console.log('\n== API: разбор стрима ==');
async function mockStream(chunks, status = 200) {
  const enc = new TextEncoder();
  const body = new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(ch));
      c.close();
    },
  });
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } });
}

{
  const original = globalThis.fetch;
  let sentBody = null;
  globalThis.fetch = async (url, init) => {
    sentBody = JSON.parse(init.body);
    return mockStream([
      'data: {"choices":[{"delta":{"reasoning_content":"думаю"}}]}\n\n',
      'data: {"choices":[{"delta":{"reasoning_content":" ещё"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"При"}}]}\n\ndata: {"choices":[{"delta":{"content":"вет"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    ]);
  };

  const parts = [];
  const res = await streamChat(
    { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test', model: 'deepseek-reasoner', messages: [{ role: 'user', content: 'hi' }], temperature: 0.7, maxTokens: 100 },
    (d) => parts.push(d),
    new AbortController().signal
  );

  ok('content собран', res.content === 'Привет', res.content);
  ok('reasoning собран', res.reasoning === 'думаю ещё', res.reasoning);
  ok('finish_reason', res.finish === 'stop', res.finish);
  ok('дельты отданы по одной', parts.filter((p) => p.content).length === 2 && parts.filter((p) => p.reasoning).length === 2, `parts=${parts.length}`);
  ok('тело запроса: stream=true', sentBody.stream === true);
  ok('тело запроса: модель', sentBody.model === 'deepseek-reasoner');
  ok('тело запроса: max_tokens', sentBody.max_tokens === 100);

  globalThis.fetch = original;
}

{
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: 'Authentication Fails' } }), { status: 401, headers: { 'content-type': 'application/json' } });
  let err = null;
  try {
    await streamChat({ baseUrl: 'https://api.deepseek.com/v1', apiKey: 'bad', model: 'deepseek-chat', messages: [] }, () => {}, new AbortController().signal);
  } catch (e) { err = e; }
  ok('401 → ApiError', err instanceof ApiError, String(err));
  has(err?.message || '', 'Authentication Fails', 'сообщение сервера пробрасывается');

  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  err = null;
  try {
    await streamChat({ baseUrl: 'https://api.deepseek.com/v1', apiKey: 'x', model: 'deepseek-chat', messages: [] }, () => {}, new AbortController().signal);
  } catch (e) { err = e; }
  ok('сеть/CORS → понятная ошибка', err instanceof ApiError && /CORS/.test(err.message), String(err));
  ok('есть подсказка про прокси', /прокси/i.test(err?.hint || ''), err?.hint);

  globalThis.fetch = async () => new Response(JSON.stringify({ choices: [{ message: { content: 'целиком' }, finish_reason: 'stop' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  const got = [];
  await streamChat({ baseUrl: 'https://api.deepseek.com/v1', apiKey: 'x', model: 'deepseek-chat', messages: [] }, (d) => got.push(d), new AbortController().signal);
  ok('JSON-ответ тоже обрабатывается', got.map((g) => g.content).join('') === 'целиком');

  globalThis.fetch = original;
}

{
  const original = globalThis.fetch;
  globalThis.fetch = async () => mockStream(['data: {"choices":[{"delta":{"content":"част"}}]}\n\n'], 200);
  const res = await streamChat({ baseUrl: 'https://api.deepseek.com/v1', apiKey: 'x', model: 'deepseek-chat', messages: [] }, () => {}, new AbortController().signal);
  ok('поток без [DONE] корректно закрывается', res.content === 'част', res.content);
  globalThis.fetch = original;
}

console.log('\n== Окно контекста ==');
{
  ok('токены: пустая строка = 0', estimateTokens('') === 0);
  ok('латиница дешевле кириллицы', estimateTokens('привет мир') > estimateTokens('hello world'), `${estimateTokens('привет мир')} vs ${estimateTokens('hello world')}`);
  ok('длинный текст даёт много токенов', estimateTokens('слово '.repeat(100)) > 150);

  const many = Array.from({ length: 40 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    content: 'слово '.repeat(200),
  }));

  const built = buildPayload(many, { maxContext: 8000, reserveOutput: 1000, systemPrompt: 'Ты рассказчик' });
  ok('системный промпт остаётся первым', built.messages[0].role === 'system' && built.messages[0].content === 'Ты рассказчик');
  ok('часть истории отброшена', built.dropped > 0, `dropped=${built.dropped}, est=${built.estimated}/${built.budget}`);
  ok('последнее сообщение сохранено', built.messages.at(-1).content === many.at(-1).content);
  ok('есть пометка о сжатии', built.messages.some((m) => m.role === 'system' && /опущена/.test(m.content)));
  ok('влезли в бюджет', built.estimated <= built.budget + 1, `${built.estimated}/${built.budget}`);

  const noTrim = buildPayload(many, { maxContext: 8000, autoTrim: false });
  ok('без сжатия история целиком', noTrim.messages.length === 40 && noTrim.dropped === 0, `${noTrim.messages.length}`);

  const fits = buildPayload(many.slice(0, 2), { maxContext: 64000 });
  ok('короткая история не режется', fits.dropped === 0 && fits.messages.length === 2);
}

console.log('\n== Авторский стол: кубики и случайность ==');
{
  ok('parseDice 2d6+3', JSON.stringify(parseDice('2d6+3')) === JSON.stringify({ count: 2, sides: 6, modifier: 3 }), JSON.stringify(parseDice('2d6+3')));
  ok('parseDice d20', parseDice('d20').count === 1 && parseDice('d20').sides === 20);
  ok('parseDice мусор → null', parseDice('abc') === null);
  ok('parseDice 0d6 → null', parseDice('0d6') === null);

  const totals = Array.from({ length: 60 }, () => rollDice('2d6').total);
  ok('2d6 в диапазоне 2..12', totals.every((x) => x >= 2 && x <= 12), `${Math.min(...totals)}..${Math.max(...totals)}`);
  ok('detail читаемый', /2d6/.test(rollDice('2d6').detail));

  const ints = Array.from({ length: 60 }, () => rollInt({ min: 0, max: 20, step: 5 }).total);
  ok('шаг 5 соблюдается', ints.every((x) => x % 5 === 0 && x >= 0 && x <= 20), ints.join(','));

  const adv = Array.from({ length: 20 }, () => rollInt({ min: 1, max: 20, advantage: 'high' }).values.length);
  ok('преимущество даёт одно значение', adv.every((n) => n === 1));
  ok('pickRandom возвращает элемент', ['a', 'b', 'c'].includes(pickRandom(['a', 'b', 'c']).choice));
  ok('pickRandom на пустом списке', pickRandom([]).ok === false);
}

console.log('\n== Авторский стол: контекст ==');
{
  const d = defaultDesk();
  d.notebook.push({ id: 'n1', title: 'Секрет', text: 'ПАРОЛЬ-БЛОКНОТА' });
  d.notes.push({ id: 'g1', title: 'Стиль', text: 'мрачно и коротко' });
  d.lore.entries.push({ id: 'l1', name: 'Хальм', text: 'город у моря' });
  d.lore.entries.push({ id: 'l2', name: 'Тайна', text: 'СКРЫТАЯ-ЗАПИСЬ', hidden: true });

  const ctx = buildDeskContext(d);
  ok('блокнот НЕ попадает в контекст', !ctx.text.includes('ПАРОЛЬ-БЛОКНОТА'));
  ok('записки автора попадают', ctx.text.includes('мрачно и коротко'));
  ok('лорбук попадает', ctx.text.includes('Хальм'));
  ok('скрытые записи не попадают', !ctx.text.includes('СКРЫТАЯ-ЗАПИСЬ'));
  ok('правила случайности есть', ctx.text.includes('roll_dice'));

  ok('инвентарь выключен — блока нет', !buildDeskContext(d).text.includes('ИНВЕНТАРЬ'));
  d.inventory.enabled = true;
  d.inventory.items.push({ id: 'i1', name: 'Меч', qty: 2, text: 'ржавый' });
  ok('инвентарь включён — блок есть', buildDeskContext(d).text.includes('Меч'));

  const big = defaultDesk();
  for (let i = 0; i < 60; i++) big.lore.entries.push({ id: `b${i}`, name: `Запись${i}`, text: 'длинное описание '.repeat(60) });
  const trimmed = buildDeskContext(big, { loreBudget: 2000, recentText: 'Запись42' });
  ok('огромный лорбук урезается', trimmed.tokens < 12000, `tokens=${trimmed.tokens}`);
}

console.log('\n== Авторский стол: инструменты ==');
{
  const d = defaultDesk();
  const names = () => toolDefinitions(d).map((t) => t.function.name);
  ok('кубики доступны', names().includes('roll_dice'));
  ok('инвентарь выключен — инструмента нет', !names().includes('inv_change'));
  d.inventory.enabled = true;
  ok('инвентарь включён — инструмент есть', names().includes('inv_change'));

  d.perms.lore = 'manual';
  ok('manual убирает add_lore', !names().includes('add_lore'));
  d.perms.lore = 'auto';
  ok('auto возвращает add_lore', names().includes('add_lore'));

  const snap = snapshotArea(d, 'lore');
  const res = applyOp(d, { kind: 'add_lore', args: { name: 'Ирма', text: 'королева' } });
  ok('applyOp добавил запись', res.ok && d.lore.entries.some((e) => e.name === 'Ирма'));
  restoreArea(d, 'lore', snap);
  ok('снимок откатывает изменение', !d.lore.entries.some((e) => e.name === 'Ирма'));

  const before = d.pending.length;
  const p = queuePending(d, { kind: 'add_note', args: { title: 'Идея', text: 'финал' } });
  ok('queuePending ставит в очередь', d.pending.length === before + 1 && !!p.summary);
  ok('pending не меняет данные', d.notes.length === 0);
}

console.log('\n== Авторский стол: помощник ==');
{
  const d = defaultDesk();
  const main = { apiKey: 'sk-main' };
  ok('по умолчанию помощник выключен', assistantEnabled(d, main) === false);

  d.assistant.apiKey = 'sk-helper';
  d.assistant.configured = true;
  ok('со своим ключом включается', assistantEnabled(d, main) === true);
  d.assistant.useMainKey = true;
  ok('без основного ключа выключается', assistantEnabled(d, { apiKey: '' }) === false);
  d.assistant.useMainKey = false;

  d.notebook.push({ id: 'n1', title: 'Секрет', text: 'ПАРОЛЬ-БЛОКНОТА' });
  const payload = buildAssistantPayload({
    desk: d,
    settings: main,
    chatMessages: [{ role: 'user', content: 'привет из чата' }],
  });
  const all = payload.messages.map((m) => m.content).join('\n');
  ok('промпт помощника задан', payload.messages[0].content.length > 30);
  ok('помощник не видит блокнот', !all.includes('ПАРОЛЬ-БЛОКНОТА'));
  ok('помощник видит историю чата', all.includes('привет из чата'));
  ok('помощник видит правила стола', all.includes('ЛОРБУК') || all.includes('СЛУЧАЙНОСТЬ'));

  d.assistant.seeHistory = false;
  const noHist = buildAssistantPayload({ desk: d, settings: main, chatMessages: [{ role: 'user', content: 'привет из чата' }] });
  ok('историю можно отключить', !noHist.messages.map((m) => m.content).join('\n').includes('привет из чата'));
}

console.log('\n== Function calling ==');
{
  const original = globalThis.fetch;
  const chunk = (o) => `data: ${JSON.stringify(o)}\n\n`;
  globalThis.fetch = async () => mockStream([
    chunk({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'roll_', arguments: '{"nota' } }] } }] }),
    chunk({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'dice', arguments: 'tion":"1d20"}' } }] } }] }),
    chunk({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
  ]);

  const res = await streamChat({
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-test',
    model: 'deepseek-chat',
    messages: [{ role: 'user', content: 'брось кубик' }],
    tools: [{ type: 'function', function: { name: 'roll_dice', parameters: { type: 'object', properties: {} } } }],
  }, () => {}, new AbortController().signal);

  ok('tool_calls собраны', res.toolCalls.length === 1, JSON.stringify(res.toolCalls));
  ok('имя инструмента склеено', res.toolCalls[0].function.name === 'roll_dice', res.toolCalls[0]?.function?.name);
  ok('аргументы склеены и парсятся', JSON.parse(res.toolCalls[0].function.arguments).notation === '1d20');
  ok('finish_reason = tool_calls', res.finish === 'tool_calls');
  globalThis.fetch = original;
}

console.log('\n== Деньги, вес за штуку и ТТХ ==');
{
  const d = defaultDesk();
  d.inventory.enabled = true;
  d.inventory.money.enabled = true;
  d.inventory.money.amount = 100;

  let r = runToolCall(d, 'money_change', { delta: -30 });
  ok('деньги списываются', r.ok && d.inventory.money.amount === 70, `amount=${d.inventory.money.amount}`);

  r = runToolCall(d, 'money_change', { delta: 15 });
  ok('деньги начисляются', r.ok && d.inventory.money.amount === 85, `amount=${d.inventory.money.amount}`);

  r = runToolCall(d, 'money_change', { delta: -1000 });
  ok('в минус не уходит', !r.ok && d.inventory.money.amount === 85, String(r.error));

  d.inventory.money.enabled = false;
  r = runToolCall(d, 'money_change', { delta: 5 });
  ok('выключенные деньги не меняются', !r.ok, String(r.error));
  const noMoneyTools = toolDefinitions(d).map((x) => x.function.name);
  ok('без денег инструмента нет', !noMoneyTools.includes('money_change'));

  d.inventory.money.enabled = true;
  ok('money_change доступен модели', toolDefinitions(d).some((x) => x.function.name === 'money_change'));

  d.perms.inv = 'manual';
  ok('при «вручную» денег тоже нет', !toolDefinitions(d).some((x) => x.function.name === 'money_change'));
  d.perms.inv = 'auto';

  runToolCall(d, 'inv_change', {
    action: 'add', name: 'Кинжал', qty: 2, text: 'острый', weight: 0.5,
    stats: { 'урон': '1d4', 'редкость': 'обычный' },
  });
  const item = d.inventory.items.find((i) => i.name === 'Кинжал');
  ok('предмет создан', !!item && item.qty === 2);
  ok('ТТХ сохранены', item.stats.length === 2 && item.stats.some((s) => s.k === 'урон' && s.v === '1d4'), JSON.stringify(item.stats));

  d.inventory.weight.enabled = true;
  const ctx = buildDeskContext(d).text;
  ok('вес описан как «за единицу»', ctx.includes('ЗА ОДНУ единицу'), ctx.slice(0, 120));
  ok('вес за штуку и итого', ctx.includes('0.5 кг за штуку') && ctx.includes('итого 1.0 кг'), ctx.slice(0, 400));
  ok('ТТХ попадают в контекст', ctx.includes('урон: 1d4'));
  ok('в контексте есть запрет на «монеты»', ctx.includes('money_change'));
}

console.log('\n== Персонаж, слоты и карта ==');
{
  const d = defaultDesk();
  d.characters.push({
    id: 'c1', name: 'Ирма', description: 'королева',
    stats: [{ k: 'Сила', v: '7' }],
    abilities: [{ id: 'a1', name: 'Пламя', text: 'огонь', stats: [{ k: 'урон', v: '2d6' }] }],
  });
  d.activeCharacter = 'c1';

  const ctx = buildDeskContext(d).text;
  ok('персонаж в контексте', ctx.includes('Ирма') && ctx.includes('Пламя'));
  ok('ТТХ способности в контексте', ctx.includes('урон: 2d6'));

  ok('ИИ добавляет персонажа', runToolCall(d, 'character_add', { name: 'Гром', description: 'наёмник', stats: { Класс: 'воин' } }).ok);
  ok('персонаж попал в контекст как второй', buildDeskContext(d).text.includes('Гром'));
  ok('ИИ правит персонажа', runToolCall(d, 'character_update', { name: 'Гром', description: 'старый наёмник' }).ok);
  ok('правка видна', (d.characters.find((c) => c.name === 'Гром')?.description || '') === 'старый наёмник');

  d.inventory.weight.enabled = true;
  const weightOk = runToolCall(d, 'weight_limit', { limit: 35 }).ok;
  const weightApplied = d.inventory.weight.limit === 35 || d.characters.find((c) => c.id === d.activeCharacter)?.weightLimit === 35;
  ok('ИИ меняет лимит веса', weightOk && weightApplied);

  const noDice = toolDefinitions(d, { enabled: { dice: false } }).map((x) => x.function.name);
  ok('выключенные кубики не дают инструментов', !noDice.includes('roll_dice'));

  const noMapCtx = buildDeskContext(d, { enabled: { map: false } }).text;
  ok('выключенная карта не попадает в контекст', !noMapCtx.includes('КАРТА МИРА'));

  const noCharTools = toolDefinitions(d, { enabled: { character: false } }).map((x) => x.function.name);
  ok('выключенный персонаж не даёт инструментов', !noCharTools.includes('character_add'));

  d.map.nodes.push({ id: 'n1', name: 'Хальм' }, { id: 'n2', name: 'Таверна' });
  d.map.current = 'n1';
  ok('путь создаётся', applyOp(d, { kind: 'link_locations', args: { from: 'Хальм', to: 'Таверна', label: 'дорога' } }).ok);

  const ctx2 = buildDeskContext(d).text;
  ok('карта в контексте', ctx2.includes('КАРТА МИРА') && ctx2.includes('Таверна'));
  ok('текущая локация отмечена', ctx2.includes('персонаж здесь'));
  ok('переход работает', applyOp(d, { kind: 'move_to', args: { node: 'Таверна' } }).ok && d.map.current === 'n2');
  ok('переход в несуществующее отклонён', !applyOp(d, { kind: 'move_to', args: { node: 'Луна' } }).ok);
  ok('дубликат пути не плодится', applyOp(d, { kind: 'link_locations', args: { from: 'Таверна', to: 'Хальм' } }).ok && d.map.edges.length === 1);

  ok('слоты временно отключены', applyOp(d, { kind: 'add_slot', args: { name: 'Сумки', maxCount: 4 } }).ok === false);

  ok('инструменты карты доступны', toolDefinitions(d).some((x) => x.function.name === 'move_to'));
  d.map.move = 'manual';
  ok('manual убирает карту', !toolDefinitions(d).some((x) => x.function.name === 'add_location'));
  d.map.move = 'auto';
  d.map.enabled = false;
  ok('выключенная карта не даёт инструментов', !toolDefinitions(d).some((x) => x.function.name === 'move_to'));
}

console.log('\n== Синергии и теги ==');
{
  const d = defaultDesk();
  d.inventory.enabled = true;
  d.characters.push({ id: 'c1', name: 'Ирма', stats: [], abilities: [] }, { id: 'c2', name: 'Гром', stats: [], abilities: [] });
  d.activeCharacter = 'c1';
  d.inventory.items.push({ id: 'i1', name: 'Меч', qty: 1, text: '', stats: [], tags: [{ name: 'сталь', color: '#88ccff' }], owner: 'c1' });
  d.inventory.items.push({ id: 'i2', name: 'Лук', qty: 1, text: '', stats: [], tags: [], owner: 'c2' });

  const ctx = buildDeskContext(d).text;
  ok('инвентарь только активного персонажа', ctx.includes('Меч') && !ctx.includes('Лук'));
  ok('теги в контексте', ctx.includes('сталь'));

  d.synergy.charInventory = false;
  const ctx2 = buildDeskContext(d).text;
  ok('общий инвентарь при отключении синергии', ctx2.includes('Меч') && ctx2.includes('Лук'));

  d.world.enabled = true;
  d.world.date = '1 день';
  d.world.time = 'утро';
  d.world.weather = 'ясно';
  d.map.nodes.push({ id: 'n1', name: 'Хальм', time: 'ночь', weather: 'шторм' });
  d.map.current = 'n1';
  const ctx3 = buildDeskContext(d).text;
  ok('погода локации перекрывает мировую', ctx3.includes('шторм') && !ctx3.includes('ясно'));

  d.synergy.mapWeather = false;
  ok('без синергии — мировая погода', buildDeskContext(d).text.includes('ясно'));

  d.quests.push({ id: 'q1', title: 'Найти маяк', done: false, due: '3 день' });
  ok('срок квеста в контексте', buildDeskContext(d).text.includes('срок: 3 день'));
  d.synergy.questDates = false;
  ok('срок скрыт при отключении', !buildDeskContext(d).text.includes('срок: 3 день'));
}

console.log('\n== Удаление записей ==');
{
  const d = defaultDesk();
  d.perms = { lore: 'auto', notes: 'auto', inv: 'auto', char: 'auto', map: 'auto', quests: 'auto', world: 'auto' };
  d.lore.on = true;
  d.lore.entries.push({ id: 'l1', name: 'Хальм', text: 'город' });
  ok('лорбук удаляет запись', runToolCall(d, 'lore_delete', { name: 'Хальм' }).ok && d.lore.entries.length === 0);
  ok('удаление несуществующего — ошибка', runToolCall(d, 'lore_delete', { name: 'Нет' }).ok === false);

  d.notes.push({ id: 'n1', title: 'План' });
  ok('записка удаляется', runToolCall(d, 'note_delete', { title: 'План' }).ok && d.notes.length === 0);

  d.inventory.enabled = true;
  d.inventory.items.push({ id: 'i1', name: 'Кинжал', qty: 1, stats: [], tags: [] });
  ok('предмет удаляется', runToolCall(d, 'inv_delete', { name: 'Кинжал' }).ok && d.inventory.items.length === 0);

  d.quests.push({ id: 'q1', title: 'Маяк', done: false });
  ok('квест удаляется', runToolCall(d, 'quest_delete', { title: 'Маяк' }).ok && d.quests.length === 0);

  d.characters.push({ id: 'c1', name: 'Ирма', stats: [], abilities: [] }, { id: 'c2', name: 'Гром', stats: [], abilities: [] });
  d.relations.push({ id: 'r1', from: 'c1', to: 'c2', label: 'долг' });
  ok('персонаж удаляется вместе со связями', runToolCall(d, 'character_delete', { name: 'Гром' }).ok && d.characters.length === 1 && d.relations.length === 0);

  d.map.nodes.push({ id: 'm1', name: 'Таверна' }, { id: 'm2', name: 'Порт' });
  d.map.edges.push({ id: 'e1', from: 'm1', to: 'm2' });
  ok('локация удаляется с путями', runToolCall(d, 'location_delete', { name: 'Порт' }).ok && d.map.nodes.length === 1 && d.map.edges.length === 0);

  d.characters.push({ id: 'c3', name: 'Хальм', stats: [], abilities: [] });
  d.relations.push({ id: 'r2', from: 'c1', to: 'c3', label: 'союз' });
  ok('связь удаляется', runToolCall(d, 'relation_delete', { from: 'Ирма', to: 'Хальм' }).ok && d.relations.length === 0);

  d.perms.lore = 'manual';
  ok('запрет прав скрывает удаление', !toolDefinitions(d).some((x) => x.function.name === 'lore_delete'));
}

console.log('\n== Система скрытия ==');
{
  const d = defaultDesk();
  d.concealEnabled = true;
  d.map.nodes.push({ id: 'h1', name: 'Тайник', hidden: false, seen: true });
  ok('модель скрывает локацию', runToolCall(d, 'hide_entity', { kind: 'location', name: 'Тайник' }).ok && d.map.nodes[0].hidden === true);
  ok('модель открывает локацию', runToolCall(d, 'reveal_entity', { kind: 'location', name: 'Тайник' }).ok && d.map.nodes[0].hidden === false);

  d.characters.push({ id: 'c9', name: 'Шпион', stats: [], abilities: [], hidden: false });
  ok('модель скрывает персонажа', runToolCall(d, 'hide_entity', { kind: 'character', name: 'Шпион' }).ok && d.characters[0].hidden === true);

  ok('инструменты скрытия доступны при системе', toolDefinitions(d).some((x) => x.function.name === 'hide_entity'));
  const off = { ...d, concealEnabled: false };
  ok('без системы инструментов скрытия нет', !toolDefinitions(off).some((x) => x.function.name === 'hide_entity'));
}

console.log('\n== Скрытие в контексте ==');
{
  const d = defaultDesk();
  d.concealEnabled = true;
  d.mode = 'immersion';
  d.map.enabled = true;
  d.map.nodes.push({ id: 'n1', name: 'Тайник', hidden: true, seen: true });
  d.characters.push({ id: 'c1', name: 'Шпион', hidden: true, stats: [], abilities: [] });
  d.activeCharacter = 'c1';
  const ctx = buildDeskContext(d).text;
  ok('памятка о скрытии в контексте', ctx.includes('[СКРЫТИЕ]'));
  ok('скрытая локация помечена', ctx.includes('скрыта от игрока'));
  ok('скрытый персонаж помечен', ctx.includes('скрыт от игрока'));
}

console.log('\n== Инвентарь персонажа и слоты ==');
{
  const d = defaultDesk();
  d.inventory.enabled = true;
  d.inventory.money.enabled = true;
  d.synergy.charInventory = true;
  d.characters.push(
    { id: 'c1', name: 'Ирма', stats: [], abilities: [], invEnabled: true },
    { id: 'c2', name: 'Гром', stats: [], abilities: [], invEnabled: false },
  );
  d.activeCharacter = 'c2';
  d.inventory.items.push({ id: 'i1', name: 'Меч', qty: 1, stats: [], tags: [], owner: 'c2' });

  const ctx = buildDeskContext(d).text;
  ok('инвентарь отключён персонажу', !ctx.includes('[ИНВЕНТАРЬ'));
  ok('инструменты инвентаря скрыты', !toolDefinitions(d).some((x) => x.function.name === 'inv_change'));
  ok('деньги не меняются', runToolCall(d, 'money_change', { delta: 5 }).ok === false);

  d.activeCharacter = 'c1';
  const ctx2 = buildDeskContext(d).text;
  ok('второму персонажу инвентарь доступен', ctx2.includes('[ИНВЕНТАРЬ'));

  d.inventory.slotsEnabled = true;
  ok('слоты отключены в системе', runToolCall(d, 'add_slot', { name: 'Сумка' }).ok === false);
  ok('инструмент слотов не выдаётся', !toolDefinitions(d).some((x) => x.function.name === 'add_slot'));
  ok('слоты не попадают в контекст', !ctx2.includes('Слот «'));
}

console.log(`\n──────────────────────────────\n  PASS: ${pass}   FAIL: ${fail}\n`);
if (fail) {
  console.log('Провалы:');
  failures.forEach((f) => console.log('  · ' + f));
  process.exit(1);
}
