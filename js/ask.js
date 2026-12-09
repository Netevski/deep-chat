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

/** Максимумы, чтобы модель не превратила уточнение в допрос. */
export const ASK_LIMITS = { questions: 5, options: 8, optionLength: 160, questionLength: 400 };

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
        + 'Не задавай больше 3 вопросов за раз и не используй этот инструмент для болтовни.',
      parameters: {
        type: 'object',
        properties: {
          intro: {
            type: 'string',
            description: 'Одна короткая фраза, зачем нужен вопрос (необязательно).',
          },
          questions: {
            type: 'array',
            description: 'Вопросы пользователю, 1–3 штуки.',
            minItems: 1,
            maxItems: ASK_LIMITS.questions,
            items: {
              type: 'object',
              properties: {
                question: { type: 'string', description: 'Сам вопрос, коротко и по делу.' },
                options: {
                  type: 'array',
                  description: 'Варианты ответа: 2–5 коротких пунктов. Можно не указывать — тогда пользователь просто напишет ответ.',
                  items: { type: 'string' },
                  maxItems: ASK_LIMITS.options,
                },
                multiple: { type: 'boolean', description: 'Можно выбрать несколько вариантов.' },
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
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

/**
 * Приводит аргументы модели к предсказуемому виду.
 * @returns {{ok:true, intro:string, questions:Array}|{ok:false, error:string}}
 */
export function normalizeQuestions(raw) {
  const args = raw && typeof raw === 'object' ? raw : {};
  const intro = text(args.intro, 300);
  const list = Array.isArray(args.questions) ? args.questions : [];
  const questions = [];

  for (const item of list) {
    if (questions.length >= ASK_LIMITS.questions) break;
    const source = typeof item === 'string' ? { question: item } : (item && typeof item === 'object' ? item : null);
    if (!source) continue;
    const question = text(source.question ?? source.text ?? source.q, ASK_LIMITS.questionLength);
    if (!question) continue;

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

    questions.push({
      question,
      options,
      multiple: source.multiple === true || source.multi === true,
      // без вариантов свободный ответ обязателен, иначе вопрос не на что ответить
      free: source.free !== false || !options.length,
    });
  }

  if (!questions.length) return { ok: false, error: 'Нужен хотя бы один вопрос с текстом (questions[0].question).' };
  return { ok: true, intro, questions };
}

/** Подпись карточки: по ней решаем, надо ли перерисовывать HTML. */
export function askSignature(ask, live) {
  if (!ask) return '';
  return JSON.stringify({
    id: ask.id,
    live: !!live,
    skipped: !!ask.skipped,
    answers: (ask.answers || []).map((a) => [a.q, a.a]),
    questions: (ask.questions || []).map((q) => [q.question, q.options, q.multiple, q.free]),
  });
}

/**
 * HTML карточки опросника.
 * @param {{id:string,intro?:string,questions:Array,answers?:Array,skipped?:boolean}} ask
 * @param {(s:string)=>string} esc экранирование (escapeHtml из markdown.js)
 * @param {{live?:boolean}} opts live — ждём ответ прямо сейчас
 */
export function askCardHtml(ask, esc, { live = false } = {}) {
  if (!ask || !Array.isArray(ask.questions) || !ask.questions.length) return '';
  const e = typeof esc === 'function' ? esc : (s) => String(s ?? '');
  const answered = Array.isArray(ask.answers) && ask.answers.length > 0;
  const skipped = ask.skipped === true;
  const open = live && !answered && !skipped;

  const head = '<div class="ask-head"><span class="ask-ico">❓</span>'
    + '<span class="ask-title">' + (open ? 'Нужно уточнение' : (skipped ? 'Вопросы пропущены' : 'Уточняющие вопросы')) + '</span>'
    + '</div>';

  const intro = ask.intro ? '<div class="ask-intro">' + e(ask.intro) + '</div>' : '';

  const body = ask.questions.map((q, qi) => {
    const answer = answered ? (ask.answers.find((a) => a.q === q.question)?.a || '') : '';
    const options = (q.options || []).map((opt, oi) => (
      '<button type="button" class="ask-opt"'
      + ' data-ask-opt="' + qi + ':' + oi + '"'
      + ' data-ask-q="' + qi + '" aria-pressed="false"'
      + (open ? '' : ' disabled') + '>' + e(opt) + '</button>'
    )).join('');

    const freeInput = q.free || !(q.options || []).length
      ? '<input class="ask-free" data-ask-free="' + qi + '" type="text" autocomplete="off" spellcheck="false"'
        + ' maxlength="500" placeholder="' + (answered ? e(answer) || 'Свой ответ' : 'Свой ответ — необязательно') + '"'
        + (open ? '' : ' disabled') + ' value="">'
      : '';

    return '<li class="ask-q">'
      + '<div class="ask-text">' + e(q.question) + '</div>'
      + (options ? '<div class="ask-opts' + (q.multiple ? ' multi' : '') + '">' + options + '</div>' : '')
      + freeInput
      + (answered && answer ? '<div class="ask-answer">' + e(answer) + '</div>' : '')
      + '</li>';
  }).join('');

  const actions = open
    ? '<div class="ask-actions">'
      + '<button type="button" class="btn primary" data-ask-send="' + e(ask.id) + '">Ответить</button>'
      + '<button type="button" class="btn" data-ask-skip="' + e(ask.id) + '">Пропустить</button>'
      + '</div>'
    : (!answered && !skipped
      ? '<div class="ask-note">Вопрос остался без ответа: ответьте в новом сообщении или попросите модель спросить снова.</div>'
      : '');

  return '<div class="ask-card' + (open ? ' live' : '') + '" data-ask="' + e(ask.id) + '">'
    + head + intro + '<ol class="ask-list">' + body + '</ol>' + actions + '</div>';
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
    .map((a) => ({ question: String(a?.q || ''), answer: String(a?.a || '') }))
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
    const picked = Array.isArray(row.picks) ? row.picks.filter(Boolean) : [];
    const parts = [...picked];
    const free = String(row.free || '').trim();
    if (free) parts.push(free);
    if (!parts.length) return;
    out.push({ q: q.question, a: parts.join(', ').slice(0, 600) });
  });
  return out;
}
