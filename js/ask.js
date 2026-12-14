/**
 * «Опросник» — необязательный инструмент в духе ИИ-агентов:
 * модель задаёт пользователю один-несколько вопросов с вариантами ответа,
 * приложение показывает карточку, ответ уходит обратно в диалог как
 * результат инструмента, и генерация продолжается с учётом ответа.
 *
 * Модуль чистый (без DOM): схема, разбор аргументов, HTML карточки и
 * сборка результата — всё тестируется в Node.
 */

export const ASK_TOOL_NAME = 'ask_user';

/**
 * Только страховочные капы от битых/бешеных аргументов модели —
 * не UX-лимиты: модель может задавать сколько нужно вопросов,
 * а пользователь — выбирать сколько угодно вариантов.
 */
export const ASK_LIMITS = {
  questions: 20, options: 12,
  introLength: 300, questionLength: 1024, optionLength: 2048, freeLength: 500,
};

/** JSON-схема инструмента для Chat Completions. */
export function askToolSchema() {
  return {
    type: 'function',
    function: {
      name: ASK_TOOL_NAME,
      description:
        'Задать пользователю уточняющие вопросы и дождаться ответа, прежде чем продолжать. '
        + 'Используй, когда без решения пользователя можно написать не то: выбор сюжетного поворота, '
        + 'судьба персонажа, тон сцены, объём, жанр, ограничения. '
        + 'Не спрашивай о том, что уже есть в переписке или в столе. '
        + 'Давай 2–5 коротких вариантов ответа; свободный ответ пользователь может ввести всегда. '
        + 'Если у вопроса несколько уместных ответов сразу (черты характера, теги, особенности, '
        + 'что должно обязательно случиться), ставь multiple: true — пользователь сможет выбрать '
        + 'несколько вариантов; через maxSelections можно ограничить максимум, '
        + 'по умолчанию такого ограничения нет — можно выбрать все подходящие. '
        + 'Задавай столько вопросов, сколько нужно для верного решения; '
        + 'не превращай уточнение в допрос и не спрашивай о необязательном.',
      parameters: {
        type: 'object',
        properties: {
          intro: {
            type: 'string', maxLength: ASK_LIMITS.introLength,
            description: 'Одна короткая фраза, зачем нужен вопрос (необязательно).',
          },
          questions: {
            type: 'array',
            description: 'Вопросы пользователю — столько, сколько нужно для решения.',
            minItems: 1,
            maxItems: ASK_LIMITS.questions,
            items: {
              type: 'object',
              properties: {
                question: { type: 'string', maxLength: ASK_LIMITS.questionLength, description: 'Сам вопрос, коротко и по делу.' },
                options: {
                  type: 'array',
                  description: 'Варианты ответа: 2–5 коротких пунктов. Можно не указывать — тогда пользователь просто напишет ответ.',
                  items: { type: 'string', maxLength: ASK_LIMITS.optionLength },
                  maxItems: ASK_LIMITS.options,
                },
                multiple: { type: 'boolean', description: 'Можно выбрать несколько вариантов ответа (по умолчанию — только один).' },
                maxSelections: { type: 'integer', minimum: 2, description: 'Максимум выбранных вариантов при multiple: true. Не указывай, если можно выбрать сколько угодно — по умолчанию ограничения нет.' },
                free: { type: 'boolean', description: 'Разрешить свой вариант ответа (по умолчанию разрешён, если нет options).' },
              },
              required: ['question'],
            },
          },
        },
        required: ['questions'],
      },
    },
  };
}

function text(value, limit) {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (s.length <= limit) return s;
  // maxLength в JSON Schema считает символы Unicode, а не кодовые единицы UTF-16.
  return Array.from(s.slice(0, 2 * limit)).slice(0, limit).join('').trimEnd();
}

/**
 * Приводит аргументы модели к предсказуемому виду.
 * @returns {{ok:true, intro:string, questions:Array}|{ok:false, error:string}}
 */
export function normalizeQuestions(raw) {
  const args = raw && typeof raw === 'object' ? raw : {};
  const intro = text(args.intro, ASK_LIMITS.introLength);
  const list = Array.isArray(args.questions) ? args.questions : [];
  const questions = [];
  const seenQuestions = new Set();

  for (const item of list) {
    if (questions.length >= ASK_LIMITS.questions) break;
    const source = typeof item === 'string' ? { question: item } : (item && typeof item === 'object' ? item : null);
    if (!source) continue;
    const question = text(source.question ?? source.text ?? source.q, ASK_LIMITS.questionLength);
    if (!question) continue;
    const qKey = question.toLowerCase();
    if (seenQuestions.has(qKey)) continue;
    seenQuestions.add(qKey);

    const seen = new Set();
    const options = [];
    for (const opt of Array.isArray(source.options) ? source.options : []) {
      const label = text(typeof opt === 'string' ? opt : opt?.label ?? opt?.text, ASK_LIMITS.optionLength);
      const key = label.toLowerCase();
      if (!label || seen.has(key)) continue;
      seen.add(key);
      options.push(label);
      if (options.length >= ASK_LIMITS.options) break;
    }

    const multiple = (source.multiple === true || source.multi === true) && options.length > 1;
    // Лимит выбора имеет смысл только при multiple: приводим к 2..options.length
    let maxSelections = null;
    if (multiple) {
      const rawMax = Number(source.maxSelections ?? source.max ?? source.limitSelections);
      if (Number.isFinite(rawMax) && rawMax >= 1) {
        maxSelections = Math.max(2, Math.min(options.length, Math.floor(rawMax)));
      }
    }

    questions.push({
      question,
      options,
      multiple,
      maxSelections,
      // без вариантов свободный ответ обязателен, иначе вопрос не на что ответить
      free: source.free !== false || !options.length,
    });
  }

  if (!questions.length) return { ok: false, error: 'Нужен хотя бы один вопрос с текстом (questions[0].question).' };
  return { ok: true, intro, questions };
}

function answerPicks(row) {
  if (Array.isArray(row?.picks)) return row.picks;
  return Array.isArray(row?.selected) ? row.selected : null;
}

// В старых чатах строка ответа обрезалась до 600 символов, но её части сохранялись целиком.
function answerText(row) {
  const saved = String(row?.a || '');
  const picks = answerPicks(row);
  if (!picks) return saved;
  const full = [...picks, row.free].filter(Boolean).join(', ');
  return full.startsWith(saved) ? full : saved;
}

/** Подпись карточки: по ней решаем, надо ли перерисовывать HTML. */
export function askSignature(ask, live) {
  if (!ask) return '';
  return JSON.stringify({
    id: ask.id,
    intro: ask.intro || '',
    live: !!live,
    skipped: !!ask.skipped,
    answers: (Array.isArray(ask.answers) ? ask.answers : []).map((a) => [a?.q, a?.a, answerPicks(a), a?.free]),
    questions: (Array.isArray(ask.questions) ? ask.questions : []).map((q) => [q?.question, q?.options, q?.multiple, q?.maxSelections ?? null, q?.free]),
  });
}

/**
 * HTML карточки опросника.
 * @param {{id:string,intro?:string,questions:Array,answers?:Array,skipped?:boolean}} ask
 * @param {(s:string)=>string} esc экранирование (escapeHtml из markdown.js)
 * @param {{live?:boolean}} opts live — ждём ответ прямо сейчас
 */
const CHECK_SVG = '<svg class="ask-check" viewBox="0 0 12 10" fill="none" aria-hidden="true"><path d="M1 5.2 4.2 8.2 11 1.6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const SEND_ARROW = '<svg class="ask-send-arrow" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 12h13M13 6l6 6-6 6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** Локальный экранировщик по умолчанию: identity-фолбэк пропускал сырой текст в HTML. */
function defaultEsc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function askCardHtml(ask, esc, { live = false } = {}) {
  if (!ask || !Array.isArray(ask.questions) || !ask.questions.length) return '';
  const e = typeof esc === 'function' ? esc : defaultEsc;
  // импортированная карточка могла быть битым JSON: рендер не должен падать на options-строке
  const questions = ask.questions.filter((q) => q && typeof q === 'object');
  if (!questions.length) return '';
  const answers = (Array.isArray(ask.answers) ? ask.answers : []).filter((a) => a && typeof a === 'object');
  const answered = answers.length > 0;
  const skipped = ask.skipped === true;
  const open = live && !answered && !skipped;
  const total = questions.length;
  // id из импорта мог содержать пробелы/кавычки — для DOM-id чистим жёстко
  const safeAskId = String(ask.id || 'ask').replace(/[^\w-]/g, '-');

  const status = open
    ? '<span class="ask-status live"><i class="ask-dot-live" aria-hidden="true"></i>ждёт ответ</span>'
    : skipped
      ? '<span class="ask-status skipped">пропущено</span>'
      : answered
        ? '<span class="ask-status done">✓ ответ получен</span>'
        : '<span class="ask-status">без ответа</span>';

  const subtitle = open
    ? '<span class="ask-subtitle" data-ask-step-label>Вопрос 1 из ' + total + '</span>'
    : '<span class="ask-subtitle">' + total + ' ' + (total === 1 ? 'вопрос' : total < 5 ? 'вопроса' : 'вопросов') + '</span>';
  const head = '<div class="ask-head">'
    + '<span class="ask-ico" aria-hidden="true">' + (answered ? '✓' : skipped ? '–' : '❓') + '</span>'
    + '<span class="ask-head-main">'
    + '<span class="ask-title">' + (open ? 'Нужно уточнение' : (skipped ? 'Вопросы пропущены' : 'Уточняющие вопросы')) + '</span>'
    + subtitle
    + '</span>'
    + status
    + '</div>';

  // Живая карточка — пошаговая, как у ИИ-агентов: вкладки вопросов сверху,
  // виден один вопрос, переключаться можно в любую сторону.
  const steps = open
    ? '<div class="ask-steps" role="tablist" aria-label="Вопросы">'
      + '<span class="ask-tab-ind" aria-hidden="true"></span>'
      + questions.map((q, qi) => (
        '<button type="button" class="ask-tab' + (qi === 0 ? ' current' : '') + '" data-ask-tab="' + qi + '"'
        + ' role="tab" aria-controls="ask-q-' + safeAskId + '-' + qi + '-panel" aria-selected="' + (qi === 0 ? 'true' : 'false') + '"'
        + ' aria-label="Вопрос ' + (qi + 1) + ': ' + e(q.question) + '">'
        + '<span class="ask-tab-num">' + (qi + 1) + '</span>'
        + '<span class="ask-tab-check" aria-hidden="true">' + CHECK_SVG + '</span>'
        + '</button>'
      )).join('')
      + '</div>'
    : '';

  const progressPct = answered ? 100 : 0;
  const progress = open
    ? ''
    : '<div class="ask-progress" aria-hidden="true"><i data-ask-progress style="width:' + progressPct + '%"></i></div>';

  const intro = ask.intro ? '<div class="ask-intro">' + e(ask.intro) + '</div>' : '';

  const body = questions.map((q, qi) => {
    const opts = Array.isArray(q.options) ? q.options : [];
    const found = answered ? answers.find((a) => a.q === q.question) : null;
    const answer = answerText(found);
    // В старом формате без picks сам вариант тоже может содержать запятые.
    const picked = new Set(answerPicks(found) ?? (
      opts.includes(answer) ? [answer] : answer.split(', ').map((s) => s.trim()).filter(Boolean)
    ));

    // maxSelections из импортированной карточки мог быть строкой — рендерим только целое число
    const maxSelRaw = Number(q.maxSelections);
    const maxSel = opts.length > 1 && Number.isInteger(maxSelRaw) && maxSelRaw >= 2
      ? Math.min(maxSelRaw, opts.length)
      : null;
    const kind = q.multiple
      ? '<span class="ask-kind multi">можно несколько' + (maxSel ? ' · до ' + maxSel : '') + '</span>'
      : opts.length ? '<span class="ask-kind single">один ответ</span>' : '';

    const options = opts.map((opt, oi) => {
      const isPicked = picked.has(opt);
      const mark = q.multiple
        ? '<span class="ask-mark" aria-hidden="true">' + CHECK_SVG + '</span>'
        : '<span class="ask-mark" aria-hidden="true"><i class="ask-dot-radio"></i></span>';
      // В узкой ячейке сетки помещается около 15 символов в строку.
      const wide = String(opt).length > 32;
      return '<button type="button" class="ask-opt' + (isPicked ? ' picked' : '') + (wide ? ' ask-opt-wide' : '') + '" style="--oi:' + oi + '"'
        + ' data-ask-opt="' + qi + ':' + oi + '"'
        + ' data-ask-q="' + qi + '" aria-pressed="' + (isPicked ? 'true' : 'false') + '"'
        + (open ? '' : ' disabled') + '>' + mark + '<span class="ask-opt-label">' + e(opt) + '</span></button>';
    }).join('');

    const freeInput = q.free || !opts.length
      ? '<label class="ask-free-wrap"><span class="ask-free-ico" aria-hidden="true">✎</span>'
        + '<input class="ask-free" data-ask-free="' + qi + '" type="text" autocomplete="off" spellcheck="false"'
        + ' maxlength="' + ASK_LIMITS.freeLength + '" placeholder="' + (answered ? 'Свой вариант' : 'Свой ответ — необязательно') + '"'
        + (open ? '' : ' disabled') + ' value=""></label>'
      : '';

    const count = q.multiple
      ? '<div class="ask-count" data-ask-count="' + qi + '" aria-live="polite">'
        + 'Выбрано: ' + picked.size + (maxSel ? ' из ' + maxSel : '') + '</div>'
      : '';

    const answerBlock = answered && answer
      ? '<div class="ask-answer">' + CHECK_SVG
        + '<span class="ask-answer-main"><span class="ask-answer-label">Ваш ответ</span>'
        + '<span class="ask-answer-text">' + e(answer) + '</span></span></div>'
      : '';

    const qid = 'ask-q-' + safeAskId + '-' + qi;
    return '<li class="ask-q" style="--qi:' + qi + '"' + (open && qi > 0 ? ' hidden' : '')
      + (open ? ' role="tabpanel" id="' + qid + '-panel" aria-labelledby="' + qid + '"' : '') + '>'
      + '<div class="ask-q-head"><span class="ask-num" aria-hidden="true">' + String(qi + 1).padStart(2, '0') + '</span>'
      + '<span class="ask-text" id="' + qid + '">' + e(q.question) + '</span>' + kind + '</div>'
      + (options ? '<div class="ask-opts' + (q.multiple ? ' multi' : '') + '" role="group" aria-labelledby="' + qid + '"'
        + (maxSel ? ' data-max="' + maxSel + '"' : '') + '>' + options + '</div>' : '')
      + freeInput
      + count
      + answerBlock
      + '</li>';
  }).join('');

  const actions = open
    ? '<div class="ask-actions">'
      + '<span class="ask-hint" data-ask-hint>Выберите вариант или напишите свой ответ</span>'
      + '<button type="button" class="btn ask-back" data-ask-back disabled><span aria-hidden="true">←</span><span>Назад</span></button>'
      + '<button type="button" class="btn ask-skip" data-ask-skip="' + e(ask.id) + '">Пропустить</button>'
      + '<button type="button" class="btn ask-next" data-ask-next><span>Далее</span><span aria-hidden="true">→</span></button>'
      + '<button type="button" class="btn primary ask-send" data-ask-send="' + e(ask.id) + '" disabled>'
      + '<span>Отправить ответ</span>' + SEND_ARROW + '</button>'
      + '</div>'
    : (!answered && !skipped
      ? '<div class="ask-note">Вопрос остался без ответа: ответьте в новом сообщении или попросите модель спросить снова.</div>'
      : '');

  const stateCls = open ? ' live' : answered ? ' done' : skipped ? ' skipped' : '';
  return '<div class="ask-card' + stateCls + '" data-ask="' + e(ask.id) + '"' + (open ? ' data-ask-idx="0"' : '') + '">'
    + head + steps + progress + intro + '<ol class="ask-list">' + body + '</ol>' + actions + '</div>';
}

const CHEVRON_SVG = '<svg class="ask-chev-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m6 9 6 6 6-6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/**
 * Компактный итог после ответа: одна строка в начале сообщения вместо
 * большой карточки. Полная карточка подгружается по клику в detail.
 * @param {{id:string,questions:Array,answers?:Array,skipped?:boolean}} ask
 * @param {(s:string)=>string} esc
 */
export function askSummaryHtml(ask, esc) {
  if (!ask || !Array.isArray(ask.questions) || !ask.questions.length) return '';
  const e = typeof esc === 'function' ? esc : defaultEsc;
  const questions = ask.questions.filter((q) => q && typeof q === 'object');
  const answers = (Array.isArray(ask.answers) ? ask.answers : []).filter((a) => a && typeof a === 'object');
  const answered = answers.length > 0;
  const skipped = ask.skipped === true;

  const parts = questions
    .map((q) => answerText(answers.find((a) => a.q === q.question)))
    .filter(Boolean);
  const text = skipped
    ? 'пропущено'
    : parts.length
      ? parts.join(' · ')
      : questions.map((q) => q.question).join(' · ');
  const label = skipped ? 'Уточнение' : answered ? 'Уточнение' : 'Без ответа';
  const icon = answered ? '✓' : skipped ? '–' : '?';

  return '<div class="ask-summary' + (skipped ? ' skipped' : '') + '" data-ask-summary="' + e(ask.id) + '">'
    + '<button type="button" class="ask-summary-btn" data-ask-toggle="' + e(ask.id) + '" aria-expanded="false">'
    + '<span class="ask-summary-ico" aria-hidden="true">' + icon + '</span>'
    + '<span class="ask-summary-main">'
    + '<span class="ask-summary-label">' + label + '</span>'
    + '<span class="ask-summary-text" title="' + e(text) + '">' + e(text) + '</span>'
    + '</span>'
    + '<span class="ask-summary-chev" aria-hidden="true">' + CHEVRON_SVG + '</span>'
    + '</button>'
    + '<div class="ask-summary-detail" hidden></div>'
    + '</div>';
}

/**
 * Результат инструмента для модели.
 * @param {{answers?:Array, skipped?:boolean}} payload
 */
export function askToolResult(payload) {
  const answers = Array.isArray(payload?.answers) ? payload.answers : [];
  if (payload?.skipped) {
    return {
      ok: true,
      skipped: true,
      message: 'Пользователь пропустил вопросы. Продолжай без уточнений и выбери наиболее вероятный вариант, но не переспрашивай.',
    };
  }
  const clean = answers
    .map((a) => {
      const picks = answerPicks(a);
      return {
        question: String(a?.q || ''),
        answer: answerText(a),
        // выбранные варианты отдельно от строки: модели так удобнее
        ...(picks?.length ? { selected: picks.map(String) } : {}),
      };
    })
    .filter((a) => a.question && a.answer);
  if (!clean.length) return { ok: false, error: 'Пользователь не ответил ни на один вопрос.' };
  return { ok: true, answers: clean };
}

/**
 * Собирает ответы из значений карточки.
 * @param {Array} questions вопросы из ask
 * @param {Array<{index:number, picks:string[], free:string}>} rows заполненные строки
 */
export function collectAnswers(questions, rows) {
  const out = [];
  (questions || []).forEach((q, index) => {
    const row = (rows || []).find((r) => r.index === index);
    if (!row) return;
    const validPicks = Array.isArray(q.options) && q.options.length ? new Set(q.options) : null;
    const picked = (Array.isArray(row.picks) ? row.picks.filter(Boolean) : [])
      .filter((p, i, arr) => arr.indexOf(p) === i)
      .filter((p) => !validPicks || validPicks.has(p));
    const parts = [...picked];
    const freeRaw = String(row.free || '').trim();
    const free = freeRaw && !picked.includes(freeRaw) ? freeRaw : '';
    if (free) parts.push(free);
    if (!parts.length) return;
    out.push({
      q: q.question,
      // Варианты ограничены при нормализации, свой ответ — в поле ввода.
      a: parts.join(', '),
      ...(picked.length ? { picks: [...picked] } : {}),
      ...(free ? { free } : {}),
    });
  });
  return out;
}
