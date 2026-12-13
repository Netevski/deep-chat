/**
 * Тесты чистой логики: Markdown-рендер, подсветка кода, разбор SSE, окно контекста.
 * Запуск:  node test/logic.test.mjs
 */
import { renderMarkdown, renderUserMarkup, highlight, escapeHtml } from '../js/markdown.js';
import { buildEndpoint, streamChat, ApiError, normalizeUsage, calcCost, formatCost } from '../js/api.js';
import { estimateTokens, buildPayload, toolsTokens } from '../js/context.js';
import {
  defaultDesk, normalizeDesk, parseDice, rollDice, rollInt, pickRandom,
  buildDeskContext, toolDefinitions, applyOp, snapshotArea, restoreArea,
  assistantEnabled, buildAssistantPayload, queuePending, runToolCall,
  parseCharacterCard, characterFromCard, safeParseArgs, opArea,
  parseTableText, rollTable,
} from '../js/desk.js';
import {
  ASK_TOOL_NAME, askToolSchema, normalizeQuestions, askCardHtml, askSummaryHtml, askToolResult, collectAnswers,
} from '../js/ask.js';
import { normalize as normalizeChat } from '../js/store.js';
import { parseShareParams } from '../js/share.js';
import { encryptSnapshot, decryptSnapshot, normalizeSyncUrl, getSyncMeta, getSnapshot, putSnapshot } from '../js/sync.js';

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
  has(h, '<table class="md-table">', 'таблица');
  has(h, '<th>a</th>', 'заголовок таблицы');
  has(h, '<td>1</td>', 'ячейка');
  has(h, 'class="table-wrap"', 'обёртка таблицы');
  has(h, 'data-copy-table', 'кнопка копирования таблицы');
  has(h, 'data-download-table', 'кнопка CSV');
  const aligned = renderMarkdown('| a | b | c |\n|:-:|-:|---|\n| 1 | 2 | 3 |');
  has(aligned, 'text-align:center', 'выравнивание колонок');
  has(aligned, 'text-align:right', 'правое выравнивание колонок');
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
  ok('тело запроса: stream_options.include_usage', sentBody.stream_options?.include_usage === true);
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

console.log('\n== API: usage и стоимость ==');
{
  ok('normalizeUsage: DeepSeek поля', (() => { const u = normalizeUsage({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_cache_hit_tokens: 40 }); return u.promptTokens === 100 && u.completionTokens === 20 && u.cacheHitTokens === 40 && u.totalTokens === 120; })());
  ok('normalizeUsage: OpenAI cached_tokens', normalizeUsage({ prompt_tokens: 50, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 10 } }).cacheHitTokens === 10);
  ok('normalizeUsage: кэш не больше prompt', normalizeUsage({ prompt_tokens: 10, completion_tokens: 1, prompt_cache_hit_tokens: 999 }).cacheHitTokens === 10);
  ok('normalizeUsage: пусто → null', normalizeUsage(undefined) === null && normalizeUsage({}) === null && normalizeUsage('x') === null);

  // стриминговый финальный чанк с usage (choices пуст) разбирается
  const original = globalThis.fetch;
  globalThis.fetch = async () => mockStream([
    'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n',
    'data: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":20,"total_tokens":120,"prompt_cache_hit_tokens":40}}\n\n',
    'data: [DONE]\n\n',
  ]);
  const res = await streamChat({ baseUrl: 'https://api.deepseek.com/v1', apiKey: 'x', model: 'deepseek-chat', messages: [] }, () => {}, new AbortController().signal);
  ok('стрим: usage из финального чанка', res.usage?.promptTokens === 100 && res.usage?.completionTokens === 20 && res.usage?.cacheHitTokens === 40, JSON.stringify(res.usage));
  ok('стрим: content при этом собран', res.content === 'hi');

  // не-стримовый JSON-ответ тоже несёт usage
  globalThis.fetch = async () => new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 3 } }), { headers: { 'content-type': 'application/json' } });
  const res2 = await streamChat({ baseUrl: 'https://api.deepseek.com/v1', apiKey: 'x', model: 'deepseek-chat', messages: [] }, () => {}, new AbortController().signal);
  ok('JSON-ответ: usage проброшен', res2.usage?.promptTokens === 7 && res2.usage?.completionTokens === 3);
  globalThis.fetch = original;

  // calcCost: цены за 1 млн; кэш дешевле, без цены кэша — по входной
  const c1 = calcCost({ promptTokens: 1e6, completionTokens: 1e6 }, { priceIn: 0.27, priceOut: 1.10 });
  ok('calcCost: базовый расчёт', Math.abs(c1 - 1.37) < 1e-9, String(c1));
  const c2 = calcCost({ promptTokens: 1e6, completionTokens: 0, cacheHitTokens: 4e5 }, { priceIn: 1, priceOut: 2, priceCache: 0.1 });
  ok('calcCost: кэш по своей цене', Math.abs(c2 - 0.64) < 1e-9, String(c2));
  const c3 = calcCost({ promptTokens: 1e6, completionTokens: 0, cacheHitTokens: 4e5 }, { priceIn: 1, priceOut: 2, priceCache: 0 });
  ok('calcCost: без цены кэша — по входной', Math.abs(c3 - 1) < 1e-9, String(c3));
  ok('calcCost: цены не заданы → 0', calcCost({ promptTokens: 1000, completionTokens: 1000 }, {}) === 0);
  ok('calcCost: отрицательное не считается', calcCost({ promptTokens: -5, completionTokens: 1e6 }, { priceIn: -1, priceOut: 1 }) === 1);
  ok('calcCost: сырой usage провайдера', calcCost({ prompt_tokens: 1e6, completion_tokens: 0 }, { priceIn: 2, priceOut: 0 }) === 2);

  ok('formatCost: копейки с 4 знаками', formatCost(0.0042, '$') === '$0.0042', formatCost(0.0042, '$'));
  ok('formatCost: рубли с суффиксом', formatCost(12.3, '₽') === '₽12.30', formatCost(12.3, '₽'));
  ok('formatCost: слово-валютa суффиксом', formatCost(1.5, 'USD') === '1.50 USD', formatCost(1.5, 'USD'));
  ok('formatCost: ноль/мусор → пусто', formatCost(0) === '' && formatCost('x') === '');
  ok('formatCost: микро-сумма не печатается как 0.0000', formatCost(0.00003, '$') === '$<0.0001', formatCost(0.00003, '$'));
  ok('calcCost: 1 токен не округляется в ноль', Math.abs(calcCost({ promptTokens: 1, completionTokens: 0 }, { priceIn: 0.27, priceOut: 0 }) - 2.7e-7) < 1e-12);

  // диалекты кэша: Anthropic аддитивен, явный 0 не глушит другой источник
  const anth = normalizeUsage({ input_tokens: 100, cache_read_input_tokens: 40, output_tokens: 10 });
  ok('normalizeUsage: Anthropic кэш аддитивен', anth.promptTokens === 140 && anth.cacheHitTokens === 40, JSON.stringify(anth));
  const mixed = normalizeUsage({ prompt_tokens: 100, completion_tokens: 1, prompt_cache_hit_tokens: 0, prompt_tokens_details: { cached_tokens: 40 } });
  ok('normalizeUsage: кэш — максимум источников', mixed.cacheHitTokens === 40, JSON.stringify(mixed));
  ok('normalizeUsage: camelCase поля', normalizeUsage({ promptTokens: 10, completionTokens: 2, cacheHitTokens: 3 }).promptTokens === 10);
}

console.log('\n== API: stream_options и хвост SSE ==');
{
  const original = globalThis.fetch;
  // строгий шлюз: 400 на stream_options → повтор без него проходит
  let calls = 0;
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    calls++;
    bodies.push(JSON.parse(init.body));
    if (calls === 1) return new Response(JSON.stringify({ error: { message: 'unknown field stream_options' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    return mockStream(['data: {"choices":[{"delta":{"content":"ok"}}]}\n\n', 'data: [DONE]\n\n']);
  };
  const r1 = await streamChat({ baseUrl: 'https://gw.example/v1', apiKey: 'x', model: 'm', messages: [] }, () => {}, new AbortController().signal);
  ok('400 stream_options: повтор без ключа', calls === 2 && r1.content === 'ok' && !('stream_options' in bodies[1]) && bodies[0].stream_options?.include_usage === true, `calls=${calls}`);

  // обычный 400 без упоминания stream_options не ретраится
  calls = 0;
  globalThis.fetch = async () => { calls++; return new Response(JSON.stringify({ error: { message: 'bad model' } }), { status: 400, headers: { 'content-type': 'application/json' } }); };
  let err400 = null;
  try { await streamChat({ baseUrl: 'https://gw.example/v1', apiKey: 'x', model: 'm', messages: [] }, () => {}, new AbortController().signal); } catch (e) { err400 = e; }
  ok('400 без stream_options: ошибка сразу', calls === 1 && err400 instanceof ApiError && err400.status === 400, `calls=${calls}`);

  // хвост без завершающего перевода строки и без [DONE] не теряется
  globalThis.fetch = async () => mockStream(['data: {"choices":[{"delta":{"content":"tail"}}]}']);
  const r2 = await streamChat({ baseUrl: 'https://gw.example/v1', apiKey: 'x', model: 'm', messages: [] }, () => {}, new AbortController().signal);
  ok('SSE: незавершённая последняя строка обработана', r2.content === 'tail', r2.content);

  // многострочное data:-событие склеивается
  globalThis.fetch = async () => mockStream(['data: {"choices":[{"delta":\n', 'data: {"content":"multi"}}]}\n\n', 'data: [DONE]\n\n']);
  const r3 = await streamChat({ baseUrl: 'https://gw.example/v1', apiKey: 'x', model: 'm', messages: [] }, () => {}, new AbortController().signal);
  ok('SSE: многострочный data payload склеен', r3.content === 'multi', r3.content);
  globalThis.fetch = original;
}

console.log('\n== Шаринг (share_target) ==');
{
  ok('только text', parseShareParams('?text=hello')?.text === 'hello');
  ok('text + url: url дописан', parseShareParams('?text=hello&url=https%3A%2F%2Fex.com%2Fa')?.text === 'hello\nhttps://ex.com/a');
  ok('url уже в тексте — не дублируется', parseShareParams({}) === null && parseShareParams('?text=см https://ex.com/a&url=https://ex.com/a')?.text === 'см https://ex.com/a');
  ok('нет text — заголовок как тело', parseShareParams('?title=Заголовок&url=https://ex.com')?.text === 'Заголовок\nhttps://ex.com');
  ok('title при text игнорируется', parseShareParams('?title=Шум&text=тело')?.text === 'тело');
  ok('пусто → null', parseShareParams('') === null && parseShareParams(null) === null && parseShareParams('?text=%20%20') === null && parseShareParams('?new=1') === null);
  ok('URLSearchParams на входе', parseShareParams(new URLSearchParams('text=abc'))?.text === 'abc');
  const long = parseShareParams('text=' + 'x'.repeat(9000));
  ok('длинный text обрезан до 8000', long?.text.length === 8000, String(long?.text.length));
  ok('url без text/title', parseShareParams('?url=https://ex.com/only')?.text === 'https://ex.com/only');
  const surr = parseShareParams('?text=' + encodeURIComponent('x'.repeat(7999) + '\u{1F600}'));
  ok('обрезка не режет суррогатную пару', surr !== null && [...surr.text].length === 8000 && surr.text.endsWith('\u{1F600}'), surr ? String([...surr.text].length) : 'null');
  const surr2 = parseShareParams('?text=' + encodeURIComponent('x'.repeat(8000) + '\u{1F600}'));
  ok('эмодзи за пределами капа отбрасывается целиком', surr2 !== null && [...surr2.text].length === 8000 && surr2.text.endsWith('x'));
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
  d.assistant.seeHistory = true;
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
  // системы по умолчанию выключены — включаем ту, которую проверяем
  d.characterEnabled = true;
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
  d.map.enabled = true;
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
  d.characterEnabled = true;
  // синергии по умолчанию выключены — проверяем именно включённое поведение
  d.synergy = { questDates: true, mapWeather: true, charInventory: true };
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
  d.characterEnabled = true;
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

{
  // --- карточка персонажа SillyTavern: PNG (tEXt chara/ccv3) и JSON ---
  const pngChunk = (type, dataBytes) => {
    const out = new Uint8Array(12 + dataBytes.length);
    new DataView(out.buffer).setUint32(0, dataBytes.length);
    out.set(Buffer.from(type, 'ascii'), 4);
    out.set(dataBytes, 8);
    return out; // CRC-заглушка: парсер контрольную сумму пропускает
  };
  const pngCard = (keyword, obj) => {
    const payload = Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
    const text = new TextEncoder().encode(keyword + '\0' + payload);
    const parts = [
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      pngChunk('IHDR', new Uint8Array(13)),
      pngChunk('tEXt', text),
      pngChunk('IEND', new Uint8Array(0)),
    ];
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let off = 0;
    for (const p of parts) { all.set(p, off); off += p.length; }
    return all;
  };

  const v1 = parseCharacterCard(pngCard('chara', { name: 'Ирма', description: 'Следопытка', personality: 'дерзкая' }));
  ok('PNG chara V1: имя и описание', v1 && v1.name === 'Ирма' && v1.description === 'Следопытка' && v1.personality === 'дерзкая');

  const v2 = parseCharacterCard(pngCard('chara', {
    spec: 'chara_card_v2', spec_version: '2.0',
    data: {
      name: 'Гром', description: 'Кузнец', first_mes: 'Привет!',
      character_book: { entries: [{ keys: ['кузня', 'наковальня'], content: 'Описание кузни.' }] },
    },
  }));
  ok('PNG chara V2 (data): имя из data', v2 && v2.name === 'Гром' && v2.first_mes === 'Привет!');
  ok('PNG chara V2: лорбук разобран', v2 && v2.lore.length === 1 && v2.lore[0].name === 'кузня' && v2.lore[0].tags.includes('наковальня'));

  const mapped = characterFromCard(v2);
  ok('characterFromCard: характер и голос в описании', mapped.description.includes('Привет!') && mapped.name === 'Гром');

  const asJson = parseCharacterCard(Buffer.from(JSON.stringify({ name: 'Лира', description: 'Бард' }), 'utf8'));
  ok('JSON-карточка: разбирается', asJson && asJson.name === 'Лира');

  ok('мусорный буфер: null', parseCharacterCard(new Uint8Array([1, 2, 3])) === null);
  ok('карточка без имени: null', parseCharacterCard(pngCard('chara', { description: 'без имени' })) === null);
}

console.log('\n== Права и журнал: единая карта областей ==');
{
  ok('удаление записи лорбука → lore', opArea('lore_delete', {}) === 'lore');
  ok('удаление предмета → inv', opArea('inv_delete', {}) === 'inv');
  ok('квесты → quests', opArea('quest_add', {}) === 'quests' && opArea('quest_delete', {}) === 'quests');
  ok('мир → world', opArea('world_set', {}) === 'world');
  ok('скрытие локации → map', opArea('hide_entity', { kind: 'location' }) === 'map');
  ok('скрытие персонажа → char', opArea('hide_entity', { kind: 'character' }) === 'char');
  ok('удаление персонажа → char', opArea('character_delete', {}) === 'char');
  ok('чтение прав не требует', opArea('roll_dice', {}) === '');
  ok('опросник вне прав стола', opArea(ASK_TOOL_NAME, {}) === '');

  const d = defaultDesk();
  ok('права у квестов по умолчанию', d.perms.quests === 'ask');
  ok('права у мира по умолчанию', d.perms.world === 'ask');
  ok('права у скрытия по умолчанию', d.perms.conceal === 'ask');
  ok('права помощника у квестов', d.assistant.perms.quests === 'manual');
}

console.log('\n== Сохранность данных стола ==');
{
  const n = normalizeDesk({ characters: [{ id: 'c1', name: 'A', emoji: '🔥', color: '#f00', relX: 12.5, relY: 30, voice: 'голос', stats: [], abilities: [] }] });
  const c = n.characters[0];
  ok('эмодзи сохранён', c.emoji === '🔥', c.emoji);
  ok('цвет сохранён', c.color === '#f00', c.color);
  ok('координаты узла графа сохранены', c.relX === 12.5 && c.relY === 30, `${c.relX},${c.relY}`);
  ok('голос сохранён', c.voice === 'голос');

  const bad = normalizeDesk({ characters: [{ id: 'c1', name: 'A', color: 'red;background:url(x)', stats: [], abilities: [] }] });
  ok('опасный цвет отброшен', bad.characters[0].color === '');

  const ids = normalizeDesk({
    characters: [{ id: 'x" onmouseover="1', name: 'A', stats: [], abilities: [] }],
    map: { nodes: [{ id: 'n1', name: 'N' }] },
    relations: [{ id: 'r1', from: 'x" onmouseover="1', to: 'c2' }],
  });
  ok('опасный id персонажа заменён', /^[A-Za-z0-9_-]+$/.test(ids.characters[0].id), ids.characters[0].id);
  ok('связь с битым id отброшена', ids.relations.length === 0);

  const rng = normalizeDesk({ rng: { min: '1"><img>', max: 'abc', count: 999 } }).rng;
  ok('границы генератора — числа', rng.min === 1 && rng.max === 100, `${rng.min}/${rng.max}`);
  ok('количество бросков ограничено', rng.count === 20, String(rng.count));

  const d = defaultDesk();
  d.characters = [{ id: 'c1', name: 'A', stats: [], abilities: [] }, { id: 'c2', name: 'B', stats: [], abilities: [] }];
  d.activeCharacter = 'c1';
  d.relations = [{ id: 'r1', from: 'c1', to: 'c2', label: 'друг' }];
  const snap = snapshotArea(d, 'char');
  runToolCall(d, 'character_delete', { name: 'A' });
  ok('удаление персонажа убирает связи', d.relations.length === 0);
  restoreArea(d, 'char', snap);
  ok('откат вернул персонажей', d.characters.length === 2);
  ok('откат вернул связи', d.relations.length === 1, String(d.relations.length));
}

console.log('\n== Аргументы инструментов и инвентарь ==');
{
  ok('битый JSON → null', safeParseArgs('{oops') === null);
  ok('пустая строка → пустой объект', Object.keys(safeParseArgs('')).length === 0);
  ok('null-аргументы → ошибка, а не действие', runToolCall(defaultDesk(), 'inv_change', null).ok === false);

  const d = defaultDesk();
  d.inventory.enabled = true;
  d.perms.inv = 'auto';
  d.synergy.charInventory = true;
  d.characters = [{ id: 'c1', name: 'A', stats: [], abilities: [] }];
  d.activeCharacter = 'c1';

  const bad = runToolCall(d, 'inv_change', {});
  ok('предмет без имени не создаётся', bad.ok === false && d.inventory.items.length === 0, bad.error);

  const add = runToolCall(d, 'inv_change', { action: 'add', name: 'Меч', tags: ['сталь', 'сталь'] });
  const item = d.inventory.items[0];
  ok('теги предмета сохранены', add.ok && item.tags.length === 1 && item.tags[0].name === 'сталь', JSON.stringify(item.tags));
  ok('владелец — активный персонаж', item.owner === 'c1', item.owner);
}

console.log('\n== Бюджет контекста ==');
{
  const one = buildPayload([{ role: 'user', content: 'а'.repeat(200000) }], { maxContext: 8000, reserveOutput: 2000, autoTrim: true });
  ok('огромное сообщение обрезается', one.estimated <= one.budget + 60, `${one.estimated}/${one.budget}`);
  ok('обрезка помечена в тексте', one.messages.some((m) => String(m.content).includes('обрезан')));

  const tools = [{ type: 'function', function: { name: 'x', parameters: { type: 'object', properties: { a: { type: 'string', description: 'я'.repeat(400) } } } } }];
  ok('схемы инструментов считаются', toolsTokens(tools) > 50, String(toolsTokens(tools)));

  const withTools = buildPayload([{ role: 'user', content: 'привет' }], { maxContext: 8000, reserveOutput: 2000, toolsTokens: 3000 });
  ok('инструменты вычитаются из бюджета', withTools.budget === 3000, String(withTools.budget));

  const many = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'текст '.repeat(200) }));
  const cut = buildPayload(many, { maxContext: 8000, reserveOutput: 2000, autoTrim: true });
  const firstHistory = cut.messages.find((m) => m.role !== 'system');
  ok('после обрезки история начинается с пользователя', firstHistory?.role === 'user', String(firstHistory?.role));
}

console.log('\n== Опросник ==');
{
  const norm = normalizeQuestions({
    intro: '  Что  дальше? ',
    questions: [
      { question: 'Куда идёт герой?', options: ['в лес', 'в город', 'в лес', ''] },
      { text: 'Драка обязательна?', multiple: true, options: ['да', 'нет'] },
      { question: '' },
    ],
  });
  ok('вопросы разобраны', norm.ok && norm.questions.length === 2, String(norm.questions?.length));
  ok('интро нормализовано', norm.intro === 'Что дальше?', norm.intro);
  ok('дубликаты вариантов убраны', norm.questions[0].options.length === 2, String(norm.questions[0].options.length));
  ok('пустой вопрос отброшен', !norm.questions.some((q) => !q.question));
  ok('без вариантов разрешён свой ответ', normalizeQuestions({ questions: [{ question: 'Что?' }] }).questions[0].free === true);
  ok('ошибка на пустой список', normalizeQuestions({ questions: [] }).ok === false);
  ok('ошибка на мусор', normalizeQuestions(null).ok === false);

  const live = askCardHtml({
    id: 'a1',
    intro: '<b>x</b>',
    questions: [{ question: '<script>alert(1)</script>', options: ['<img onerror=1>'], multiple: false, free: true }],
  }, escapeHtml, { live: true });
  ok('вопрос экранирован', !live.includes('<script>') && live.includes('&lt;script&gt;'));
  ok('вариант экранирован', !live.includes('<img'));
  ok('живая карточка с кнопками', live.includes('data-ask-send') && live.includes('data-ask-skip'));
  ok('поле свободного ответа есть', live.includes('data-ask-free="0"'));

  const dead = askCardHtml({ id: 'a1', questions: [{ question: 'Q', options: ['o'], free: false }] }, escapeHtml, { live: false });
  ok('без ожидания кнопок нет', !dead.includes('data-ask-send'));
  ok('показана пометка «без ответа»', dead.includes('без ответа'));

  const answered = askCardHtml({ id: 'a1', questions: [{ question: 'Q', options: ['o'] }], answers: [{ q: 'Q', a: 'o' }] }, escapeHtml, { live: false });
  ok('ответ виден в карточке', answered.includes('ask-answer') && answered.includes('>o<'));

  ok('схема называется ask_user', askToolSchema().function.name === 'ask_user');
  ok('схема требует вопросы', askToolSchema().function.parameters.required.includes('questions'));
  ok('результат с ответами', askToolResult({ answers: [{ q: 'Q', a: 'A' }] }).ok === true);
  ok('пропуск помечен', askToolResult({ skipped: true }).skipped === true);
  ok('пустой ответ — ошибка', askToolResult({ answers: [] }).ok === false);

  const rows = [
    { index: 0, picks: ['a', 'b'], free: 'своё' },
    { index: 1, picks: [], free: '' },
  ];
  const collected = collectAnswers([{ question: 'Q1' }, { question: 'Q2' }], rows);
  ok('ответы собраны из карточки', collected.length === 1 && collected[0].a === 'a, b, своё', JSON.stringify(collected));
  ok('выбранные варианты сохранены отдельно', JSON.stringify(collected[0].picks) === '["a","b"]', JSON.stringify(collected[0].picks));
  ok('результат инструмента несёт selected', askToolResult({ answers: collected }).answers[0].selected.join(',') === 'a,b');

  // --- множественный выбор и его лимит ---
  const multiNorm = normalizeQuestions({
    questions: [
      { question: 'Черты?', multiple: true, maxSelections: 99, options: ['a', 'b', 'c'] },
      { question: 'Один?', multiple: false, maxSelections: 2, options: ['x', 'y'] },
      { question: 'Без вариантов', multiple: true, options: [] },
    ],
  });
  ok('maxSelections ограничен числом вариантов', multiNorm.questions[0].maxSelections === 3, String(multiNorm.questions[0].maxSelections));
  ok('у одиночного вопроса лимита нет', multiNorm.questions[1].multiple === false && multiNorm.questions[1].maxSelections === null);
  ok('без вариантов multiple не нужен', multiNorm.questions[2].multiple === false);
  const manyQ = normalizeQuestions({ questions: Array.from({ length: 8 }, (_, i) => ({ question: 'Вопрос ' + (i + 1) + '?', options: ['да', 'нет'] })) });
  ok('вопросов может быть больше пяти — тройка не зашита', manyQ.ok && manyQ.questions.length === 8, String(manyQ.questions?.length));
  ok('в схеме нет instruction «больше 3»', !askToolSchema().function.description.includes('больше 3'));
  ok('без maxSelections лимита выбора нет', normalizeQuestions({ questions: [{ question: 'Q', multiple: true, options: ['a', 'b', 'c', 'd'] }] }).questions[0].maxSelections === null);

  const schemaProps = askToolSchema().function.parameters.properties.questions.items.properties;
  ok('в схеме есть maxSelections', !!schemaProps.maxSelections);
  ok('в описании схемы множественный выбор объяснён', askToolSchema().function.description.includes('multiple'));

  const multiCard = askCardHtml({
    id: 'am',
    questions: [{ question: 'Черты героя?', options: ['храбрый', 'хитрый', 'добрый'], multiple: true, maxSelections: 2, free: true }],
  }, escapeHtml, { live: true });
  ok('карточка помечает множественный выбор', multiCard.includes('ask-opts multi') && multiCard.includes('data-max="2"'));
  ok('бейдж «можно несколько» виден', multiCard.includes('можно несколько'));
  ok('чекбокс-марк есть у вариантов', multiCard.includes('ask-check'));
  ok('счётчик выбранного есть', multiCard.includes('data-ask-count="0"') && multiCard.includes('Выбрано: 0'));
  ok('кнопка отправки сначала выключена', /data-ask-send="am" disabled/.test(multiCard));

  const multiAnswered = askCardHtml({
    id: 'am',
    questions: [{ question: 'Черты героя?', options: ['храбрый', 'хитрый', 'добрый'], multiple: true, maxSelections: 2, free: true }],
    answers: [{ q: 'Черты героя?', a: 'храбрый, добрый', picks: ['храбрый', 'добрый'] }],
  }, escapeHtml, { live: false });
  ok('выбранные варианты отмечены после ответа', (multiAnswered.match(/picked/g) || []).length >= 2, String((multiAnswered.match(/picked/g) || []).length));
  ok('статус «ответ получен»', multiAnswered.includes('ответ получен'));
  ok('подпись карточки компактная', !live.includes('коротко ответьте'));

  // --- пошаговый вид живой карточки ---
  const stepper = askCardHtml({
    id: 'st1',
    questions: [
      { question: 'Куда?', options: ['в лес', 'в город'] },
      { question: 'Тон?', options: ['мрачно'], multiple: false },
    ],
  }, escapeHtml, { live: true });
  ok('вкладки вопросов отрисованы', stepper.includes('data-ask-tab="0"') && stepper.includes('data-ask-tab="1"'));
  ok('подпись шага на месте', stepper.includes('data-ask-step-label') && stepper.includes('Вопрос 1 из 2'));
  ok('второй шаг скрыт до перехода', stepper.includes('--qi:1" hidden'), stepper.slice(stepper.indexOf('--qi:1"') - 20, stepper.indexOf('--qi:1"') + 30));
  ok('кнопки навигации есть', stepper.includes('data-ask-back') && stepper.includes('data-ask-next'));
  ok('в завершённой карточке навигации нет', !multiAnswered.includes('data-ask-tab') && !multiAnswered.includes('data-ask-next'));

  // --- свёрнутый итог одной строкой ---
  const summary = askSummaryHtml({
    id: 'as1',
    questions: [{ question: 'Куда?', options: ['в лес'] }, { question: 'Тон?', options: ['мрачно'] }],
    answers: [{ q: 'Куда?', a: 'в лес' }, { q: 'Тон?', a: 'мрачно, тепло' }],
  }, escapeHtml);
  ok('итог — одна строка с ответами', summary.includes('ask-summary') && summary.includes('в лес') && summary.includes('мрачно, тепло'), summary.slice(0, 160));
  ok('итог разворачивается по клику', summary.includes('data-ask-toggle="as1"') && summary.includes('aria-expanded="false"') && summary.includes('hidden'));
  ok('итог без большой карточки', !summary.includes('ask-card live'));

  const skippedSummary = askSummaryHtml({ id: 'as2', questions: [{ question: 'Q?' }], skipped: true }, escapeHtml);
  ok('пропущенный опросник свёрнут аккуратно', skippedSummary.includes('skipped') && skippedSummary.includes('пропущено'));

  const staleSummary = askSummaryHtml({ id: 'as3', questions: [{ question: '<b>Почему?</b>' }] }, escapeHtml);
  ok('итог без ответа экранирован', staleSummary.includes('&lt;b&gt;') && !staleSummary.includes('<b>Почему'));
  ok('пустой опросник итога не даёт', askSummaryHtml({ id: 'as4', questions: [] }, escapeHtml) === '');
  const evilMax = askCardHtml({
    id: 'ax1',
    questions: [{ question: 'Q?', options: ['a', 'b', 'c'], multiple: true, maxSelections: '2"><svg onload=alert(1)>', free: true }],
  }, escapeHtml, { live: true });
  ok('битый maxSelections из импорта не ломает разметку', !evilMax.includes('<svg onload') && !evilMax.includes('data-max="2"'));
  ok('дубли вопросов убираются', normalizeQuestions({ questions: [{ question: 'Одинаковый?' }, { question: 'одинаковый?' }] }).questions.length === 1);
  const validated = collectAnswers([{ question: 'Q', options: ['a', 'b'] }], [{ index: 0, picks: ['a', 'чужой', 'a', 'b'], free: '' }]);
  ok('выбор валидируется по вариантам и дедупится', validated[0]?.a === 'a, b', JSON.stringify(validated));
}

console.log('\n== Таблицы случайных событий и фон карты ==');
{
  const rows = parseTableText('21-30|Облачно\n1-20: Ясно\nмусорная строка\n5|Точка\n40–50 — Ветер');
  ok('строки таблицы разобраны', rows.length === 4, JSON.stringify(rows));
  ok('строки отсортированы по началу', rows[0].from === 1 && rows[rows.length - 1].from === 40);
  ok('одиночное число — диапазон из одного', rows.some((r) => r.from === 5 && r.to === 5 && r.text === 'Точка'));

  const d = defaultDesk();
  d.tables = [{ id: 't1', name: 'Погода', notation: '1d1', rows: [{ from: 1, to: 1, text: 'Штиль' }] }];
  const rolled = rollTable(d, { name: 'погода' });
  ok('бросок по таблице работает', rolled.ok && rolled.data.result === 'Штиль', JSON.stringify(rolled));
  ok('бросок попал в журнал', d.rng.log.length === 1 && d.rng.log[0].detail.includes('Штиль'));
  ok('неизвестная таблица — ошибка', rollTable(d, { name: 'Нет такой' }).ok === false);
  ok('runToolCall знает roll_table', runToolCall(d, 'roll_table', { name: 'Погода' }).ok === true);
  ok('инструмент roll_table доступен модели', toolDefinitions(d).some((x) => x.function.name === 'roll_table'));
  ok('таблица в контексте', buildDeskContext(d).text.includes('ТАБЛИЦЫ СЛУЧАЙНЫХ СОБЫТИЙ') && buildDeskContext(d).text.includes('Штиль'));

  d.tables = [{ id: 't2', name: 'Далёкая', notation: '1d1', rows: [{ from: 5, to: 10, text: 'Ветер' }] }];
  ok('бросок мимо диапазонов — честный ноль, не ошибка', (() => { const r = rollTable(d, { name: 'Далёкая' }); return r.ok === true && r.data.result === null; })());

  const normTables = normalizeDesk({ tables: [{ id: 'x" bad', name: '  Погода ', notation: '1d100', rows: [{ from: '1', to: '20', text: 'Ясно' }, { from: 'x', to: 5, text: 'битая' }] }] });
  ok('таблицы санитизируются', normTables.tables.length === 1 && normTables.tables[0].name === 'Погода' && normTables.tables[0].rows.length === 1 && /^[A-Za-z0-9_-]+$/.test(normTables.tables[0].id), JSON.stringify(normTables.tables));

  const bgOk = normalizeDesk({ map: { nodes: [], bgImage: 'data:image/png;base64,iVBORw0KGgo=' } });
  ok('валидный фон карты сохраняется', bgOk.map.bgImage.startsWith('data:image/png'), bgOk.map.bgImage.slice(0, 30));
  const bgBad = normalizeDesk({ map: { nodes: [], bgImage: 'javascript:alert(1)' } });
  ok('опасный фон карты отбрасывается', bgBad.map.bgImage === '');
  const bgHuge = normalizeDesk({ map: { nodes: [], bgImage: 'data:image/png;base64,' + 'A'.repeat(900001) } });
  ok('огромный фон карты отбрасывается', bgHuge.map.bgImage === '');
}

console.log('\n== Оформление сообщений пользователя ==');
{
  const u = (s) => renderUserMarkup(s);
  ok('звёздочки — жирным', u('*действие*').includes('<strong class="u-star">действие</strong>'), u('*действие*'));
  ok('двойные звёздочки — сильный акцент', u('**важно**').includes('<strong>важно</strong>'));
  ok('скобки приглушены', u('(тихо)').includes('<span class="u-paren">(тихо)</span>'), u('(тихо)'));
  ok('подчёркивания внутри слов не курсив', !u('snake_case_word').includes('<em>'));
  ok('html в тексте пользователя экранирован', !u('<script>alert(1)</script>').includes('<script>') && u('<b>x</b>').includes('&lt;b&gt;'));
  ok('код не оформляется скобками', u('`f(x)`').includes('<code class="u-code">f(x)</code>') && !u('`f(x)`').includes('u-paren'), u('`f(x)`'));
  ok('переносы строк — br', u('строка 1\nстрока 2').includes('<br>'));
  ok('незакрытая звёздочка остаётся текстом', u('*текст').includes('*текст'));
  ok('зачёркнуто', u('~~мимо~~').includes('<del>мимо</del>'));
  ok('курсив по подчёркиваниям', u('_тихо_').includes('<em>тихо</em>'));
}

console.log('\n== Сохранность данных: повторный аудит ==');
{
  const norm = normalizeChat({
    id: 'c1', title: 'Чат',
    scrollAnchorId: 'missing1',
    messages: [
      { id: 'm1', role: 'user', content: 'привет', _display: 'обрывок', _smooth: true, pending: true },
      { id: 'm1', role: 'assistant', content: 'ответ' },
      { id: 'bad " id', role: 'assistant', content: 'ещё' },
    ],
  });
  ok('служебные поля стриминга не переживают загрузку', norm.messages.every((m) => m._display === undefined && m._smooth === undefined && m.pending === false));
  ok('дубли id сообщений перегенерированы', new Set(norm.messages.map((m) => m.id)).size === 3);
  ok('якорь на несуществующее сообщение сброшен', norm.scrollAnchorId === undefined);

  const sys = buildPayload([{ role: 'user', content: 'привет' }], { systemPrompt: 'С'.repeat(60000), maxContext: 8000, reserveOutput: 2000, autoTrim: true });
  ok('раздутый system режется по бюджету', sys.messages[0].content.length < 60000 && sys.estimated <= sys.budget + 50, `${sys.messages[0].content.length}/${sys.budget}`);

  const hugeRows = Array.from({ length: 100 }, (_, i) => ({ from: i + 1, to: i + 1, text: 'я'.repeat(290) }));
  const dBig = defaultDesk();
  dBig.tables = [
    { id: 'b1', name: 'Огромная1', notation: '1d100', rows: hugeRows },
    { id: 'b2', name: 'Огромная2', notation: '1d100', rows: hugeRows },
  ];
  const ctxBig = buildDeskContext(dBig).text;
  ok('таблицы в контексте ограничены бюджетом', ctxBig.length < 30000 && ctxBig.includes('не поместилось в контекст'), String(ctxBig.length));

  const neg = parseTableText('5|\n1.5|текст\n-5--1|Минус');
  ok('мусорные строки таблицы отсекаются, отрицательные работают', neg.length === 1 && neg[0].from === -5 && neg[0].to === -1, JSON.stringify(neg));

  ok('подделка плейсхолдера кода не даёт undefined', !renderUserMarkup('\u00009\u0000').includes('undefined'));
  ok('математика 2*3*4 не жирнится', !renderUserMarkup('2 * 3 * 4').includes('u-star'));
}

console.log('\n== Аудит: битый импорт, откат журнала, бюджеты ==');
{
  // normalizeDesk: мусорные типы из импорта не должны ронять рендер/контекст
  const rawDesk = defaultDesk();
  rawDesk.inventory.items = [{ id: 'i1', name: 123, text: 42, tags: [null, 'ок', { name: 'тег', color: 'red;position:fixed' }], stats: 'bad', weight: '2' }];
  rawDesk.quests = [{ id: 'q1', title: 777, text: null }];
  rawDesk.map.nodes = [{ id: 'n1', name: 5, note: null }];
  rawDesk.characters = [{
    id: 'c1', name: 42, avatar: 'https://tracker.example/p.gif',
    stats: 'bad', abilities: [{ id: 'a1', name: 9, stats: 'bad', tags: [null, 'сила'] }],
  }];
  rawDesk.inventory.slots = [{ id: 'bad "slot', name: 12, maxCount: 'x', maxWeight: -5 }];
  let nd = null;
  let ndThrew = false;
  try { nd = normalizeDesk(rawDesk); } catch { ndThrew = true; }
  ok('normalizeDesk: битый импорт не падает', !ndThrew && !!nd);
  const it0 = nd?.inventory.items[0];
  ok('normalizeDesk: предмет коэрсится в строки/массивы', it0?.name === '123' && it0?.text === '42' && Array.isArray(it0.tags) && it0.tags.length === 2 && it0.tags[0].name === 'ок' && Array.isArray(it0.stats) && it0.stats.length === 0, JSON.stringify(it0));
  ok('normalizeDesk: цвет тега с CSS-инъекцией отброшен', it0?.tags?.[1]?.name === 'тег' && it0?.tags?.[1]?.color === undefined, JSON.stringify(it0?.tags));
  ok('normalizeDesk: квест/узел — строковые заголовки', nd?.quests[0]?.title === '777' && nd?.map.nodes[0]?.name === '5');
  ok('normalizeDesk: внешний avatar-URL срезан', nd?.characters[0]?.avatar === undefined);
  ok('normalizeDesk: способности переживают stats-строку', nd?.characters[0]?.abilities[0]?.name === '9' && Array.isArray(nd?.characters[0]?.abilities[0]?.stats));
  ok('normalizeDesk: слот санитизирован', /^[A-Za-z0-9_-]{1,64}$/.test(nd?.inventory.slots[0]?.id || '') && nd?.inventory.slots[0]?.maxCount === 0);

  // restoreArea: снапшот из импортированного журнала не должен протаскивать XSS-id в DOM
  const rd = defaultDesk();
  restoreArea(rd, 'char', { characters: [{ id: 'x"><img src=x onerror=alert(1)>', name: 'Злодей' }], activeCharacter: 'x"><img>', relations: [{ id: 'r1', from: 'bad id!', to: 'also bad!', label: 'x' }] });
  ok('restoreArea(char): опасный id заменён безопасным', /^[A-Za-z0-9_-]{1,64}$/.test(rd.characters[0]?.id || '') && !String(rd.characters[0]?.id).includes('<'), rd.characters[0]?.id);
  ok('restoreArea(char): связи с битыми id отброшены', Array.isArray(rd.relations) && rd.relations.length === 0);
  const rd2 = defaultDesk();
  restoreArea(rd2, 'inv', { items: [{ id: 'i" onerror="x', name: 5, tags: [null], stats: null }], money: { amount: '50', name: 7 } });
  ok('restoreArea(inv): предмет и деньги санитизированы', /^[A-Za-z0-9_-]{1,64}$/.test(rd2.inventory.items[0]?.id || '') && rd2.inventory.items[0]?.name === '5' && rd2.inventory.money.amount === 50);
  // легитимный откат по-прежнему работает
  const rd3 = defaultDesk();
  rd3.lore.entries = [{ id: 'e1', name: 'Старая запись', text: 'текст' }];
  const snap = JSON.parse(JSON.stringify(rd3.lore.entries));
  rd3.lore.entries = [];
  restoreArea(rd3, 'lore', snap);
  ok('restoreArea(lore): честный откат работает', rd3.lore.entries[0]?.name === 'Старая запись');

  // ask: битые options/answers не роняют рендер, escaper по умолчанию экранирует
  const badAsk = { id: 'a1', questions: [{ question: 'Куда?', options: 'не-массив' }], answers: 'строка' };
  let askHtml = '';
  let askThrew = false;
  try { askHtml = askCardHtml(badAsk, escapeHtml) + askSummaryHtml(badAsk, escapeHtml); } catch { askThrew = true; }
  ok('ask: битые options/answers не падают', !askThrew && askHtml.includes('Куда?'), askHtml.slice(0, 120));
  const defEscHtml = askCardHtml({ id: 'a2', questions: [{ question: '<script>alert(1)</script>', options: [] }] });
  ok('ask: escaper по умолчанию экранирует', !defEscHtml.includes('<script>') && defEscHtml.includes('&lt;script&gt;'));

  // store.normalize: usage-мусор приводится к числам
  const nc = normalizeChat({ id: 'cc1', messages: [], usage: { in: 'x', out: 5, cost: Infinity, cache: -3 } });
  ok('normalize: usage санитизирован', nc.usage?.in === 0 && nc.usage?.out === 5 && nc.usage?.cost === 0 && nc.usage?.cache === 0, JSON.stringify(nc.usage));

  // контекст: честный бюджет без фиктивного пола 1500; ведущий tool выбрасывается
  const tiny = buildPayload([{ role: 'user', content: 'привет' }], { maxContext: 2000, reserveOutput: 1000, toolsTokens: 900, autoTrim: true });
  ok('buildPayload: бюджет без пола 1500', tiny.budget === 100, String(tiny.budget));
  const boundary = buildPayload([
    { role: 'assistant', content: 'а'.repeat(1000) },
    { role: 'tool', content: 'б'.repeat(1000) },
    { role: 'user', content: 'вопрос' },
  ], { maxContext: 600, reserveOutput: 0, toolsTokens: 0, autoTrim: true });
  ok('buildPayload: первое сохранённое сообщение — не tool/assistant', !boundary.messages.some((m) => m.role === 'tool') && boundary.messages[boundary.messages.length - 1]?.content === 'вопрос', boundary.messages.map((m) => m.role).join(','));

  // контекст стола: общий кап не даёт материалам съесть всё окно
  const bigDesk = defaultDesk();
  bigDesk.characterEnabled = true;
  bigDesk.characters = [{ id: 'c1', name: 'Герой', description: 'д'.repeat(120000), stats: [], abilities: [] }];
  bigDesk.activeCharacter = 'c1';
  const capped = buildDeskContext(bigDesk, { totalBudget: 1000 });
  ok('buildDeskContext: общий бюджет стола соблюдён', capped.tokens <= 1100 && capped.text.includes('не поместилась в контекст'), String(capped.tokens));

  // markdown: глубокая вложенность списков не роняет рендер
  let deepHtml = '';
  let deepThrew = false;
  try { deepHtml = renderMarkdown(Array.from({ length: 200 }, (_, i) => ' '.repeat(i * 2) + '- пункт ' + i).join('\n')); } catch { deepThrew = true; }
  ok('markdown: 200 уровней списка не падают', !deepThrew && deepHtml.includes('пункт 199'));
}

console.log('\n== Аудит-2: свежие находки (импорт, права, кубики, стрим) ==');
{
  // characters:[null] раньше кирпичил boot всего приложения
  let brickThrew = false;
  let ndNull = null;
  try { ndNull = normalizeDesk({ characters: [null, 42, 'x', { id: 'ok1', name: 'Живой' }] }); } catch { brickThrew = true; }
  ok('normalizeDesk: characters с null не падает', !brickThrew && ndNull.characters.length === 1 && ndNull.characters[0].name === 'Живой');

  // advantage: единый словарь none/high/low (+миграция adv/dis)
  ok('advantage: high сохраняется', normalizeDesk({ rng: { advantage: 'high' } }).rng.advantage === 'high');
  ok('advantage: adv/dis мигрируют', normalizeDesk({ rng: { advantage: 'adv' } }).rng.advantage === 'high' && normalizeDesk({ rng: { advantage: 'dis' } }).rng.advantage === 'low');
  ok('advantage: мусор → none', normalizeDesk({ rng: { advantage: 'turbo' } }).rng.advantage === 'none');

  // crit: числа и вайтлист стиля
  const crit = normalizeDesk({ rng: { crit: { value: 'x"><svg onload=alert(1)>', sides: '20', style: 'evil class' } } }).rng.crit;
  ok('crit: санитизирован', crit.value === 20 && crit.sides === 20 && crit.style === 'flash', JSON.stringify(crit));

  // perms fail-closed
  const permDesk = normalizeDesk({ perms: { lore: 123, inv: 'AUTO', map: 'auto' }, assistant: { perms: { lore: 'AUTO', inv: 'auto' } } });
  ok('perms: мусор → ask/manual, валидные сохранены', permDesk.perms.lore === 'ask' && permDesk.perms.inv === 'ask' && permDesk.perms.map === 'auto' && permDesk.assistant.perms.lore === 'manual' && permDesk.assistant.perms.inv === 'auto', JSON.stringify(permDesk.perms));

  // world / assistant строковые поля
  const wDesk = normalizeDesk({ world: { enabled: 1, date: 12, time: ['вечер'], weather: { x: 1 } }, assistant: { prompt: 42, customActions: [null, 'junk', { label: 5, prompt: 6 }] } });
  ok('world: числа → строки, массивы/объекты → пусто', wDesk.world.date === '12' && wDesk.world.time === '' && wDesk.world.weather === '' && wDesk.world.enabled === true, JSON.stringify(wDesk.world));
  ok('assistant: prompt строковый, customActions почищены', typeof wDesk.assistant.prompt === 'string' && wDesk.assistant.customActions.length === 1 && wDesk.assistant.customActions[0].label === '5');

  // combat / quests / journal / pending
  const cDesk = normalizeDesk({
    combat: { enabled: true, active: true, round: 'x', turn: 99, list: [null, { id: 'a"bad', name: 7, hp: 'x', maxHp: 10, init: '3', status: 5 }] },
    journal: [{ id: 'j"bad', area: 'lore', summary: 9 }],
    pending: [{ id: 'p"bad', area: 'inv' }],
    quests: [{ id: 'q1', title: 'Цель', priority: 'urgent!!"><b>' }],
  });
  ok('combat: поля числами, id безопасен, turn клампится', /^[A-Za-z0-9_-]{1,64}$/.test(cDesk.combat.list[0]?.id || '') && cDesk.combat.list[0]?.name === '7' && cDesk.combat.list[0]?.hp === 0 && cDesk.combat.list[0]?.init === 3 && cDesk.combat.turn === 0 && cDesk.combat.round === 1, JSON.stringify(cDesk.combat));
  ok('journal/pending: id санитизированы', /^[A-Za-z0-9_-]{1,64}$/.test(cDesk.journal[0]?.id || '') && /^[A-Za-z0-9_-]{1,64}$/.test(cDesk.pending[0]?.id || ''));
  ok('quests: priority по вайтлисту', cDesk.quests[0]?.priority === 'normal');

  // деньги/количество: отрицательные и гигантские не проходят
  const moneyDesk = normalizeDesk({ inventory: { money: { enabled: true, amount: -50 }, items: [{ id: 'i1', name: 'Меч', qty: -5, weight: -2 }] }, characters: [{ id: 'c1', name: 'Герой', money: { name: 'золото', amount: -10 } }] });
  ok('деньги/вес/qty: отрицательные срезаны', moneyDesk.inventory.money.amount === 0 && moneyDesk.characters[0].money.amount === 0 && moneyDesk.inventory.items[0].qty === 1 && moneyDesk.inventory.items[0].weight === 0);
  const dMoney = defaultDesk();
  dMoney.inventory.enabled = true;
  dMoney.inventory.money.enabled = true;
  dMoney.inventory.money.amount = 10;
  const hugeDelta = applyOp(dMoney, { kind: 'money_change', args: { delta: 1e308 } });
  ok('money_change: гигантская delta отклонена, баланс цел', hugeDelta.ok === false && dMoney.inventory.money.amount === 10);
  const negQty = applyOp(dMoney, { kind: 'inv_change', args: { name: 'Камень', qty: -5, weight: -3 } });
  const stone = dMoney.inventory.items.find((i) => i.name === 'Камень');
  ok('inv_change: отрицательные qty/weight не создаются', negQty.ok === true && stone?.qty === 1 && stone?.weight === 0, JSON.stringify(stone));

  // restoreArea: неизвестная область — false, честный undo не врёт
  const rdX = defaultDesk();
  ok('restoreArea: неизвестная область → false', restoreArea(rdX, 'nope', {}) === false);
  ok('restoreArea: известная область → true', restoreArea(rdX, 'lore', []) === true);

  // quest_add: схема даёт due и не содержит мёртвого properties2
  const toolDefs = toolDefinitions(normalizeDesk({ quests: [{ id: 'q1', title: 'Цель' }] }));
  const questSchema = toolDefs.find((t) => t.function?.name === 'quest_add');
  ok('quest_add: в схеме есть due, нет properties2', !!questSchema?.function?.parameters?.properties?.due && !('properties2' in (questSchema?.function?.parameters || {})), JSON.stringify(questSchema?.function?.parameters));

  // store.normalize: tags/snapshots/versions не роняют UI
  const nc2 = normalizeChat({ id: 'cc2', messages: [{ id: 'm1', role: 'user', content: 'привет' }], tags: 42, snapshots: 'junk', versions: 'junk' });
  ok('normalize чата: tags/snapshots/versions санитизированы', Array.isArray(nc2.tags) && nc2.tags.length === 0 && nc2.snapshots === undefined && nc2.versions === undefined, JSON.stringify({ tags: nc2.tags, snapshots: nc2.snapshots }));
  const nc3 = normalizeChat({ id: 'cc3', messages: [], tags: [' а ', 'а', '', 5], snapshots: [{ label: 7, messages: 'bad' }, null], versions: [{ content: 5, desk: 'bad' }] });
  ok('normalize чата: теги дедупятся, снимки чистятся', nc3.tags.length === 1 && nc3.tags[0] === 'а' && nc3.snapshots.length === 1 && nc3.snapshots[0].messages.length === 0 && nc3.versions[0].content === '' && nc3.versions[0].desk === undefined);

  // обрыв чтения стрима — ошибка, а не «успешный» частичный ответ
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    const enc = new TextEncoder();
    const body = new ReadableStream({
      start(c) {
        c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"половина"}}]}\n\n'));
        setTimeout(() => c.error(new Error('socket reset')), 10);
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  let streamErr = null;
  const gotParts = [];
  try {
    await streamChat({ baseUrl: 'https://gw.example/v1', apiKey: 'x', model: 'm', messages: [] }, (d) => gotParts.push(d), new AbortController().signal);
  } catch (e) { streamErr = e; }
  ok('стрим: обрыв чтения пробрасывается ошибкой', streamErr instanceof ApiError && /оборвалось/.test(streamErr.message), String(streamErr));
  ok('стрим: частичный контент при этом доставлен', gotParts.some((p) => p.content === 'половина'));
  globalThis.fetch = original;
}

console.log('\n== Синхронизация: шифрование и транспорт ==');
{
  const payload = { app: 'deep-chat', chats: [{ id: 'c1', title: 'Тест' }], deleted: [{ id: 'old1', ts: 123 }] };
  const env1 = await encryptSnapshot(payload, 'correct horse battery', { updatedAt: 1700000000000 });
  ok('конверт: magic и updatedAt на месте', env1.magic === 'deepchat-sync-v1' && env1.updatedAt === 1700000000000 && typeof env1.data === 'string' && env1.data.length > 20);
  const back = await decryptSnapshot(env1, 'correct horse battery');
  ok('roundtrip: payload восстановлен точно', JSON.stringify(back) === JSON.stringify(payload));
  let wrongThrew = false;
  try { await decryptSnapshot(env1, 'не та фраза'); } catch { wrongThrew = true; }
  ok('неверная фраза: расшифровка падает', wrongThrew);
  let emptyThrew = false;
  try { await encryptSnapshot(payload, ''); } catch { emptyThrew = true; }
  ok('пустая фраза: шифрование запрещено', emptyThrew);
  ok('normalizeSyncUrl срезает слэши и пробелы', normalizeSyncUrl(' https://sync.example.workers.dev/// ') === 'https://sync.example.workers.dev');

  // транспорт: мок KV-воркера (meta/put/get, 404 до первой загрузки)
  const kvStore = new Map();
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const auth = init.headers?.Authorization || '';
    const pass = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!pass) return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: { 'content-type': 'application/json' } });
    const key = 'snap:' + pass;
    if (init.method === 'PUT') {
      kvStore.set(key, init.body);
      return new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } });
    }
    if (!kvStore.has(key)) return new Response(JSON.stringify({ exists: false, updatedAt: 0 }), { status: 404, headers: { 'content-type': 'application/json' } });
    const stored = kvStore.get(key);
    if (u.includes('meta=1')) {
      const parsed = JSON.parse(stored);
      return new Response(JSON.stringify({ exists: true, updatedAt: parsed.updatedAt }), { headers: { 'content-type': 'application/json' } });
    }
    return new Response(stored, { headers: { 'content-type': 'application/json' } });
  };
  const meta0 = await getSyncMeta('https://sync.example', 'pass-1');
  ok('транспорт: meta до загрузки — exists=false', meta0.exists === false && meta0.updatedAt === 0);
  ok('транспорт: get до загрузки — null', (await getSnapshot('https://sync.example', 'pass-1')) === null);
  await putSnapshot('https://sync.example/', 'pass-1', env1);
  const meta1 = await getSyncMeta('https://sync.example', 'pass-1');
  ok('транспорт: meta после загрузки отдаёт updatedAt', meta1.exists === true && meta1.updatedAt === 1700000000000);
  const gotEnv = await getSnapshot('https://sync.example', 'pass-1');
  const gotPayload = await decryptSnapshot(gotEnv, 'correct horse battery');
  ok('транспорт: снимок долетел и расшифровался', gotPayload.chats[0].title === 'Тест' && gotPayload.deleted[0].id === 'old1');
  ok('транспорт: чужой ключ видит 404/null', (await getSnapshot('https://sync.example', 'pass-2')) === null);
  globalThis.fetch = original;
}

console.log('\n== CSP и разметка ==');
{
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)?.[1] || '';
  ok('CSP: script-src без unsafe-inline', /script-src 'self';/.test(csp) && !/script-src[^;]*unsafe-inline/.test(csp), csp.slice(0, 160));
  ok('CSP: object-src none и base-uri self на месте', csp.includes("object-src 'none'") && csp.includes("base-uri 'self'"));
  const inlineScripts = html.match(/<script(?![^>]*\bsrc=)[^>]*>/g) || [];
  ok('инлайн-скриптов в index.html нет', inlineScripts.length === 0, inlineScripts.join(','));
  ok('theme-boot и file-warn подключены', html.includes('js/theme-boot.js') && html.includes('js/file-warn.js'));
  const boot = fs.readFileSync(new URL('../js/theme-boot.js', import.meta.url), 'utf8');
  ok('theme-boot читает сохранённую тему', boot.includes('dc.settings.v1'));
  const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));
  ok('manifest: share_target задан', manifest.share_target?.action === './index.html' && manifest.share_target?.params?.text === 'text');
  ok('кнопка чейнджлога есть в настройках', html.includes('id="btnChangelog"'));
  const swText = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  ok('SW: код и навигация ревалидируются (no-cache), прекэш без cache.add', swText.includes("cache: 'no-cache'") && !swText.includes('cache.add('));
  const appText = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  ok('пресеты, палитра и wide-layout на месте', html.includes('data-preset-ui="minimal"') && html.includes('id="btnPalette"') && html.includes('id="tocScrubber"') && appText.includes('UI_PRESETS') && appText.includes('wide-desktop') && appText.includes('openPalette'));
  ok('отдельный блок экспериментов в настройках', html.includes('id="expToggles"') && appText.includes('commandPalette') && appText.includes('desktopLayout') && appText.includes('wideLayoutOn'));
}

console.log(`\n──────────────────────────────\n  PASS: ${pass}   FAIL: ${fail}\n`);
if (fail) {
  console.log('Провалы:');
  failures.forEach((f) => console.log('  · ' + f));
  process.exit(1);
}
