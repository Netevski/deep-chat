/**
 * Клиент OpenAI-совместимого Chat Completions API (DeepSeek по умолчанию).
 * Поддерживает стриминг и reasoning_content (deepseek-reasoner).
 */

export class ApiError extends Error {
  constructor(message, { status = 0, hint = '', raw = '' } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.hint = hint;
    this.raw = raw;
  }
}

/** Приводит base URL к полному адресу /chat/completions */
export function buildEndpoint(baseUrl) {
  let b = String(baseUrl || '').trim();
  if (!b) b = 'https://api.deepseek.com/v1';

  // относительный путь — значит тот же origin (локальный прокси)
  if (b.startsWith('/')) b = location.origin + b;

  b = b.replace(/\/+$/, '');
  if (!/\/chat\/completions$/i.test(b)) b += '/chat/completions';
  return b;
}

export function buildRoot(baseUrl) {
  return buildEndpoint(baseUrl).replace(/\/chat\/completions$/i, '');
}

/**
 * Нормализует usage из ответа провайдеров (DeepSeek/OpenAI/OpenRouter).
 * @returns {{promptTokens:number, completionTokens:number, cacheHitTokens:number, totalTokens:number}|null}
 */
export function normalizeUsage(u) {
  if (!u || typeof u !== 'object') return null;
  const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);
  let promptTokens = num(u.prompt_tokens ?? u.input_tokens ?? u.promptTokens ?? u.inputTokens);
  const completionTokens = num(u.completion_tokens ?? u.output_tokens ?? u.completionTokens ?? u.outputTokens);
  // Кэш в разных диалектах: у DeepSeek/OpenAI он — подмножество prompt_tokens,
  // у Anthropic (cache_read_input_tokens) — аддитивен к input_tokens.
  // Берём максимум из источников кэша, а не первое ненулевое: явный 0 в одном
  // поле не должен глушить реальное значение в другом диалекте.
  const cacheCandidates = [
    num(u.prompt_cache_hit_tokens),
    num(u.prompt_tokens_details?.cached_tokens),
    num(u.input_tokens_details?.cached_tokens),
    num(u.cacheHitTokens),
  ];
  const additiveCache = num(u.cache_read_input_tokens);
  let cacheHitTokens = Math.max(...cacheCandidates);
  if (additiveCache > 0) {
    promptTokens += additiveCache;
    cacheHitTokens = Math.max(cacheHitTokens, additiveCache);
  }
  cacheHitTokens = Math.min(promptTokens, cacheHitTokens);
  const totalTokens = num(u.total_tokens ?? u.totalTokens) || promptTokens + completionTokens;
  if (!promptTokens && !completionTokens && !totalTokens) return null;
  return { promptTokens, completionTokens, cacheHitTokens, totalTokens };
}

/**
 * Стоимость запроса по ценам пользователя (за 1 млн токенов, валюта — его же).
 * Токены из кэша провайдера тарифицируются по priceCache, если он задан (>0),
 * иначе по обычной входной цене.
 */
export function calcCost(usage, prices) {
  const u = normalizeUsage(usage) || usage || {};
  const p = prices || {};
  const pos = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
  const priceIn = pos(p.priceIn);
  const priceOut = pos(p.priceOut);
  const priceCache = pos(p.priceCache) || priceIn;
  const prompt = pos(u.promptTokens ?? u.prompt_tokens);
  const completion = pos(u.completionTokens ?? u.completion_tokens);
  const cacheHit = Math.min(prompt, pos(u.cacheHitTokens ?? u.prompt_cache_hit_tokens));
  const cost = ((prompt - cacheHit) * priceIn + cacheHit * priceCache + completion * priceOut) / 1e6;
  // 9 знаков, чтобы короткие реплики не округлялись в безвозвратный ноль
  return Math.round(cost * 1e9) / 1e9;
}

/** Компактный формат суммы для UI: $0.0042 / $0.35 / $12.30; 0 → пустая строка */
export function formatCost(cost, currency = '$') {
  const c = Number(cost);
  if (!Number.isFinite(c) || c <= 0) return '';
  const cur = String(currency || '').trim() || '$';
  let sum = c < 0.01 ? c.toFixed(4) : c < 1 ? c.toFixed(3) : c.toFixed(2);
  if (c > 0 && Number(sum) === 0) sum = '<0.0001'; // микро-сумма меньше последнего знака: «<$0.0001» честнее, чем $0.0000
  return /[₽$€£¥]/.test(cur) ? cur + sum : sum + ' ' + cur;
}

function authHeaders(apiKey) {
  return {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
    Authorization: `Bearer ${apiKey}`,
  };
}

function friendlyHttpError(status, bodyText) {
  let detail = '';
  try {
    const j = JSON.parse(bodyText);
    detail = j?.error?.message || j?.message || '';
  } catch {
    detail = (bodyText || '').slice(0, 300);
  }

  const map = {
    400: ['Запрос отклонён (400)', 'Проверьте название модели и параметры.'],
    401: ['Ключ не принят (401)', 'Проверьте API-ключ в настройках — возможно, он отозван.'],
    402: ['Недостаточно средств (402)', 'Пополните баланс на platform.deepseek.com.'],
    403: ['Доступ запрещён (403)', 'Ключ не имеет доступа к этой модели.'],
    404: ['Адрес не найден (404)', 'Проверьте базовый URL: обычно он кончается на /v1.'],
    422: ['Неверные параметры (422)', 'Слишком большой запрос или недопустимая температура.'],
    429: ['Слишком много запросов (429)', 'Подождите несколько секунд и повторите.'],
    500: ['Ошибка на стороне API (500)', 'Сервис перегружен, попробуйте ещё раз.'],
    503: ['Сервис недоступен (503)', 'Сервер перегружен. Повторите через минуту.'],
  };

  const [msg, hint] = map[status] || [`Ошибка API (${status})`, ''];
  return new ApiError(detail ? `${msg}: ${detail}` : msg, { status, hint, raw: bodyText });
}

function corsError() {
  return new ApiError('Браузер заблокировал запрос к API (CORS)', {
    status: 0,
    hint: 'Браузер не пускает запросы к чужому домену напрямую. Решение: включите прокси — 10-минутная инструкция в README (Cloudflare Worker) или запустите start.cmd и укажите в настройках «Прокси ПК».',
  });
}

function abortError() {
  return new DOMException('Aborted', 'AbortError');
}

function checkAbort(signal) {
  if (signal?.aborted) throw abortError();
}

// Тело ответа не всегда связано с сигналом fetch (например, у прокси-обёрток).
// Не оставляем слушатели от уже прочитанных чанков до конца потока.
async function abortable(signal, start) {
  checkAbort(signal);
  if (!signal) return start();
  let onAbort;
  try {
    return await new Promise((resolve, reject) => {
      onAbort = () => reject(abortError());
      signal.addEventListener('abort', onAbort, { once: true });
      Promise.resolve(start()).then(resolve, reject);
    });
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

async function waitForRetry(ms, signal) {
  let timer;
  try {
    await abortable(signal, () => new Promise((resolve) => { timer = setTimeout(resolve, ms); }));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Стримит ответ.
 * @param {object} opts {baseUrl, apiKey, model, messages, temperature, maxTokens}
 * @param {(d:{content?:string, reasoning?:string}) => void} onDelta
 * @param {AbortSignal} signal
 * @returns {Promise<{content:string, reasoning:string, finish:string}>}
 */
export async function streamChat(opts, onDelta, signal) {
  checkAbort(signal);
  const { baseUrl, apiKey, model, messages, temperature, maxTokens, tools } = opts;
  const endpoint = buildEndpoint(baseUrl);

  const body = {
    model,
    messages,
    stream: true,
    // финальный чанк с usage — для честного учёта токенов и денег;
    // провайдер без поддержки просто проигнорирует ключ
    stream_options: { include_usage: true },
    temperature: typeof temperature === 'number' ? temperature : 0.7,
  };
  if (maxTokens) body.max_tokens = maxTokens;
  if (Array.isArray(tools) && tools.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  // Повторяем только до первого байта ответа: транзиентные 429/502/503
  // и сетевые сбои на установке соединения. После начала стрима не повторяем,
  // иначе ответ задвоится.
  const RETRYABLE = new Set([429, 502, 503]);
  // Часть строго валидирующих шлюзов отвечает 400 на незнакомое поле
  // stream_options вместо того, чтобы его игнорировать. Такой запрос
  // повторяем один раз без ключа (usage тогда просто не придёт).
  let includeUsage = true;
  for (let attempt = 0; ; attempt++) {
    checkAbort(signal);
    const attemptCtl = new AbortController();
    const onUserAbort = () => attemptCtl.abort();
    signal?.addEventListener?.('abort', onUserAbort, { once: true });
    try {
      // Таймаут действует лишь до заголовков, ручная отмена — до конца тела.
      const connTimer = setTimeout(() => attemptCtl.abort(), 60000);
      let res;
      try {
        res = await abortable(attemptCtl.signal, () => fetch(endpoint, {
          method: 'POST',
          headers: authHeaders(apiKey),
          body: JSON.stringify(body),
          signal: attemptCtl.signal,
        }));
      } catch {
        checkAbort(signal);
        if (attempt >= 2) throw corsError();
      } finally {
        clearTimeout(connTimer);
      }

      checkAbort(signal);
      if (res?.ok) {
        const result = await readChatResponse(res, onDelta, attemptCtl.signal);
        checkAbort(signal);
        return result;
      }
      if (res) {
        const text = await abortable(attemptCtl.signal, () => res.text().catch(() => ''));
        checkAbort(signal);
        if (includeUsage && res.status === 400 && /stream_options/.test(text)) {
          includeUsage = false;
          delete body.stream_options;
          continue;
        }
        if (!RETRYABLE.has(res.status) || attempt >= 2) throw friendlyHttpError(res.status, text);
      }
    } finally {
      signal?.removeEventListener?.('abort', onUserAbort);
    }
    await waitForRetry(600 * (attempt + 1), signal);
  }
}

async function readChatResponse(res, emit, signal) {
  const onDelta = (delta) => {
    emit(delta);
    checkAbort(signal); // обработчик мог остановить ответ внутри одного чанка
  };
  // некоторые прокси отдают не-стрим ответ
  const ctype = res.headers.get('content-type') || '';
  if (!res.body || ctype.includes('application/json')) {
    const text = await abortable(signal, () => res.text());
    checkAbort(signal);
    let data = null;
    try { data = JSON.parse(text); } catch { /* ignore */ }
    const msg = data?.choices?.[0]?.message;
    if (msg) {
      if (msg.reasoning_content) onDelta({ reasoning: msg.reasoning_content });
      if (msg.content) onDelta({ content: msg.content });
      return {
        content: msg.content || '',
        reasoning: msg.reasoning_content || '',
        finish: data?.choices?.[0]?.finish_reason || '',
        toolCalls: Array.isArray(msg.tool_calls) ? msg.tool_calls : [],
        usage: normalizeUsage(data?.usage),
      };
    }
    throw new ApiError('Не удалось разобрать ответ API', { raw: text.slice(0, 400) });
  }

  const reader = res.body.getReader();
  try {
    return await readChatStream(reader, onDelta, signal);
  } finally {
    if (signal.aborted) reader.cancel?.()?.catch(() => {});
    reader.releaseLock?.();
  }
}

async function readChatStream(reader, onDelta, signal) {
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let content = '';
  let reasoning = '';
  let finish = '';
  const toolAcc = [];
  let usage = null;

  const result = () => ({ content, reasoning, finish, toolCalls: toolAcc.filter(Boolean), usage });

  // SSE: подряд идущие data:-строки одного события склеиваем через перевод строки
  // (по спецификации), события разделяются пустой строкой. Раньше каждая строка
  // парсилась отдельно — многострочный payload от прокси терялся молча.
  let dataBuf = '';
  const processPayload = (payload) => {
    if (payload === '[DONE]') return true;
    let json;
    try { json = JSON.parse(payload); } catch { return false; }
    if (json.error) {
      throw new ApiError(json.error.message || 'Ошибка в потоке ответа', { raw: payload });
    }
    // финальный чанк с usage приходит после finish_reason, часто с пустым choices
    const normUsage = normalizeUsage(json.usage);
    if (normUsage) usage = normUsage;
    const choice = json.choices?.[0];
    if (!choice) return false;
    const d = choice.delta || {};
    if (d.reasoning_content) {
      reasoning += d.reasoning_content;
      onDelta({ reasoning: d.reasoning_content });
    }
    if (d.content) {
      content += d.content;
      onDelta({ content: d.content });
    }
    if (Array.isArray(d.tool_calls)) {
      for (const tc of d.tool_calls) {
        const idx = typeof tc.index === 'number' ? tc.index : toolAcc.length;
        if (!toolAcc[idx]) toolAcc[idx] = { id: '', type: 'function', function: { name: '', arguments: '' } };
        const acc = toolAcc[idx];
        if (tc.id) acc.id = tc.id;
        if (tc.type) acc.type = tc.type;
        if (tc.function?.name) acc.function.name += tc.function.name;
        if (tc.function?.arguments) acc.function.arguments += tc.function.arguments;
      }
    }
    if (choice.finish_reason) finish = choice.finish_reason;
    return false;
  };
  const onLine = (rawLine) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (!line) {
      if (!dataBuf) return false;
      const p = dataBuf; dataBuf = '';
      return processPayload(p);
    }
    if (line.startsWith(':')) return false; // keep-alive комментарий
    if (line.startsWith('data:')) {
      const part = line.slice(5).trim();
      if (part) dataBuf = dataBuf ? dataBuf + '\n' + part : part;
      return false;
    }
    if (dataBuf) { const p = dataBuf; dataBuf = ''; return processPayload(p); }
    return false;
  };

  let streamError = null;
  while (true) {
    let chunk;
    try {
      chunk = await abortable(signal, () => reader.read());
    } catch (e) {
      checkAbort(signal);
      if (e.name === 'AbortError') throw e;
      streamError = e;
      break;
    }
    checkAbort(signal);
    if (chunk.done) break;

    buffer += decoder.decode(chunk.value, { stream: true });

    let nl;
    while ((nl = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (onLine(line)) return result();
    }
  }

  // Хвост без завершающего перевода строки: прокси могли закрыть поток на
  // полуслове — последняя дельта, usage или фрагмент аргументов инструмента
  // иначе терялись молча.
  buffer += decoder.decode();
  if (buffer) {
    for (const line of buffer.split('\n')) {
      if (onLine(line)) return result();
    }
    buffer = '';
  }
  if (dataBuf) {
    const p = dataBuf; dataBuf = '';
    processPayload(p);
  }

  // Обрыв чтения ≠ корректное завершение: частичный ответ помечаем ошибкой,
  // а не выдаём за готовый (иначе обрезанный текст молча сохранялся как финал).
  if (streamError) {
    throw new ApiError('Соединение с API оборвалось: ' + (streamError.message || 'ошибка чтения потока'), { raw: '' });
  }

  return { content, reasoning, finish, toolCalls: toolAcc.filter(Boolean), usage };
}

/** Проверка ключа: GET /models */
export async function checkConnection({ baseUrl, apiKey }) {
  const root = buildRoot(baseUrl);
  let res;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  try {
    res = await fetch(`${root}/models`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: ctl.signal,
    });
  } catch {
    return { ok: false, message: 'Нет связи с API. Проверьте интернет или CORS (см. README → прокси).' };
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 401) return { ok: false, message: 'Ключ не принят (401). Скопируйте его заново из platform.deepseek.com.' };
  if (res.status === 404) return { ok: false, message: 'Эндпоинт /models не найден (404). Проверьте базовый URL — он должен заканчиваться на /v1.' };
  if (!res.ok) return { ok: false, message: `Ответ ${res.status}. Ключ может быть неактивен или баланс пуст.` };

  let models = [];
  try {
    const j = await res.json();
    models = (j.data || j.models || []).map((m) => m.id).filter(Boolean);
  } catch {
    /* ignore */
  }

  return {
    ok: true,
    message: models.length ? `Ключ работает. Доступно моделей: ${models.length}.` : 'Ключ принят сервером.',
    models,
  };
}
