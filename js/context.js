/**
 * Сборка контекста для длинных историй.
 * Учит приложение не упираться в 400 "context length exceeded":
 * старая часть переписки отбрасывается из запроса, но остаётся в истории.
 */

/** Грубая, но устойчивая оценка токенов: кириллица «дороже» латиницы. */
export function estimateTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  const cyr = (s.match(/[\u0400-\u04FF]/g) || []).length;
  const other = s.length - cyr;
  return Math.ceil(cyr / 2.2 + other / 3.6) + 1;
}

/** Служебные токены на каждое сообщение (role, разделители, имя). */
export const MSG_OVERHEAD = 4;

/** Сколько токенов занимает JSON-схема инструментов, которые уйдут в запрос. */
export function toolsTokens(tools) {
  if (!Array.isArray(tools) || !tools.length) return 0;
  try {
    return estimateTokens(JSON.stringify(tools));
  } catch {
    return 0;
  }
}

/** Обрезает текст так, чтобы он уложился в лимит токенов (по оценке).
    Префиксные счётчики кириллицы дают O(1) оценку любого среза —
    раньше каждый шаг бинарного поиска ре-сканировал строку целиком. */
export function truncateToTokens(text, maxTokens) {
  const s = String(text || '');
  if (maxTokens <= 0) return '';
  if (estimateTokens(s) <= maxTokens) return s;
  const pref = new Uint32Array(s.length + 1);
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    pref[i + 1] = pref[i] + (code >= 0x400 && code <= 0x4ff ? 1 : 0);
  }
  const est = (len) => Math.ceil(pref[len] / 2.2 + (len - pref[len]) / 3.6) + 1;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (est(mid) <= maxTokens) lo = mid;
    else hi = mid - 1;
  }
  return s.slice(0, lo);
}

/**
 * @param {Array<{role:string,content:string}>} messages полная история (без system)
 * @param {{systemPrompt?:string, maxContext?:number, reserveOutput?:number, autoTrim?:boolean, toolsTokens?:number}} opts
 * @returns {{messages:Array, dropped:number, estimated:number, budget:number, note:string, truncated?:boolean}}
 */
export function buildPayload(messages, opts = {}) {
  const {
    systemPrompt = '', maxContext = 64000, reserveOutput = 4096,
    autoTrim = true, toolsTokens: toolsBudget = 0,
  } = opts;

  let sys = systemPrompt.trim() ? [{ role: 'system', content: systemPrompt.trim() }] : [];
  const reserve = Math.max(0, Number(toolsBudget) || 0);
  // Схемы инструментов уходят в тот же запрос, что и история, — раньше они
  // не вычитались из бюджета, и при большом наборе инструментов запрос
  // выходил за окно модели.
  // Раньше стоял пол в 1500 токенов: при маленьком окне и больших схемах
  // инструментов бюджет был фиктивным и запрос гарантированно уходил за окно.
  // Теперь бюджет честный (хоть и может быть 0 — тогда обрежется всё, кроме минимума).
  const budget = Math.max(0, maxContext - reserveOutput - reserve);
  let used = sys.reduce((a, m) => a + estimateTokens(m.content) + MSG_OVERHEAD, 0);

  const all = Array.isArray(messages) ? messages : [];
  // токены каждого сообщения считаются один раз и переиспользуются ниже
  const toks = all.map((m) => estimateTokens(m.content) + MSG_OVERHEAD);
  const totalAll = used + toks.reduce((a, t) => a + t, 0);

  if (!autoTrim) {
    return { messages: [...sys, ...all], dropped: 0, estimated: totalAll, budget, note: '' };
  }

  // Системный промпт раньше не резался никогда: раздутый контекст стола
  // в system гарантированно ловил 400 у провайдера. Режем его до бюджета,
  // оставляя место хотя бы последнему сообщению.
  let truncatedSys = false;
  if (sys.length && used > budget) {
    const lastTokens = all.length ? toks[toks.length - 1] : 0;
    const room = Math.max(300, budget - lastTokens - 16);
    const cut = truncateToTokens(sys[0].content, room);
    if (cut.length < sys[0].content.length) {
      sys = [{ role: 'system', content: cut + '\n\n[…системный контекст обрезан по лимиту]' }];
      used = sys.reduce((a, m) => a + estimateTokens(m.content) + MSG_OVERHEAD, 0);
      truncatedSys = true;
    }
  }

  const kept = [];
  let dropped = 0;

  for (let i = all.length - 1; i >= 0; i--) {
    const m = all[i];
    const t = toks[i];
    if (used + t > budget && kept.length) {
      dropped = i + 1;
      break;
    }
    used += t;
    kept.unshift(m);
  }

  // Одиночное сообщение длиннее бюджета: раньше оно уходило как есть и
  // гарантировало ошибку 400. Теперь обрезаем текст до остатка бюджета.
  let truncated = false;
  if (kept.length === 1 && used > budget) {
    const last = kept[0];
    const room = Math.max(200, budget - (used - toks[toks.length - 1]));
    const cut = truncateToTokens(last.content, room);
    if (cut.length < String(last.content || '').length) {
      kept[0] = { ...last, content: cut + '\n\n[…текст обрезан по лимиту контекста]' };
      truncated = true;
    }
    used = budget;
  }

  // Граница обрезки не должна начинать запрос с ответа ассистента:
  // такие запросы модели часто отклоняют или трактуют неверно.
  // Но последнее сохранённое сообщение не сдвигаем: пустой запрос хуже.
  if (dropped > 0) {
    while (kept.length > 1 && (kept[0].role === 'assistant' || kept[0].role === 'tool')) {
      kept.shift();
      dropped++;
    }
  }

  const out = [...sys];
  if (dropped > 0) {
    out.push({
      role: 'system',
      content: '[Ранняя часть переписки опущена из-за лимита контекста. Продолжай, опираясь на последние сообщения; уже написанное не пересказывай.]',
    });
  }
  out.push(...kept);

  const noteParts = [];
  if (dropped) noteParts.push(`опущено сообщений: ${dropped}`);
  if (truncatedSys) noteParts.push('системный контекст обрезан по лимиту');
  if (truncated) noteParts.push('сообщение обрезано по лимиту контекста');
  const note = noteParts.join('; ');

  return { messages: out, dropped, estimated: used, budget, note, truncated };
}
