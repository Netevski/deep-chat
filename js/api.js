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

/**
 * Стримит ответ.
 * @param {object} opts {baseUrl, apiKey, model, messages, temperature, maxTokens}
 * @param {(d:{content?:string, reasoning?:string}) => void} onDelta
 * @param {AbortSignal} signal
 * @returns {Promise<{content:string, reasoning:string, finish:string}>}
 */
export async function streamChat(opts, onDelta, signal) {
  const { baseUrl, apiKey, model, messages, temperature, maxTokens, tools } = opts;
  const endpoint = buildEndpoint(baseUrl);

  const body = {
    model,
    messages,
    stream: true,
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
  const wait = (ms) => new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener?.('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  });
  const RETRYABLE = new Set([429, 502, 503]);
  let res = null;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: authHeaders(apiKey),
        body: JSON.stringify(body),
        signal,
      });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      if (attempt >= 2) throw corsError();
      await wait(600 * (attempt + 1));
      continue;
    }
    if (res.ok || !RETRYABLE.has(res.status) || attempt >= 2) break;
    await res.text().catch(() => ''); // дренируем тело перед повтором
    await wait(600 * (attempt + 1));
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw friendlyHttpError(res.status, text);
  }

  // некоторые прокси отдают не-стрим ответ
  const ctype = res.headers.get('content-type') || '';
  if (!res.body || ctype.includes('application/json')) {
    const text = await res.text();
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
      };
    }
    throw new ApiError('Не удалось разобрать ответ API', { raw: text.slice(0, 400) });
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let content = '';
  let reasoning = '';
  let finish = '';
  const toolAcc = [];

  while (true) {
    let chunk;
    try {
      chunk = await reader.read();
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      break;
    }
    if (chunk.done) break;

    buffer += decoder.decode(chunk.value, { stream: true });

    let nl;
    while ((nl = buffer.indexOf('\n')) !== -1) {
      let line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (!line) continue;
      if (line.startsWith(':')) continue; // keep-alive комментарий

      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload) continue;
      if (payload === '[DONE]') {
        buffer = '';
        return { content, reasoning, finish, toolCalls: toolAcc.filter(Boolean) };
      }

      let json;
      try {
        json = JSON.parse(payload);
      } catch {
        continue;
      }

      if (json.error) {
        throw new ApiError(json.error.message || 'Ошибка в потоке ответа', { raw: payload });
      }

      const choice = json.choices?.[0];
      if (!choice) continue;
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
    }
  }

  return { content, reasoning, finish, toolCalls: toolAcc.filter(Boolean) };
}

/** Проверка ключа: GET /models */
export async function checkConnection({ baseUrl, apiKey }) {
  const root = buildRoot(baseUrl);
  let res;
  try {
    res = await fetch(`${root}/models`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    });
  } catch {
    return { ok: false, message: 'Нет связи с API. Проверьте интернет или CORS (см. README → прокси).' };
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
