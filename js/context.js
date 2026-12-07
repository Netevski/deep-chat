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

/**
 * @param {Array<{role:string,content:string}>} messages полная история (без system)
 * @param {{systemPrompt?:string, maxContext?:number, reserveOutput?:number, autoTrim?:boolean}} opts
 * @returns {{messages:Array, dropped:number, estimated:number, budget:number, note:string}}
 */
export function buildPayload(messages, opts = {}) {
  const { systemPrompt = '', maxContext = 64000, reserveOutput = 4096, autoTrim = true } = opts;

  const sys = systemPrompt.trim() ? [{ role: 'system', content: systemPrompt.trim() }] : [];
  const budget = Math.max(1500, maxContext - reserveOutput);
  let used = sys.reduce((a, m) => a + estimateTokens(m.content), 0);

  if (!autoTrim) {
    return {
      messages: [...sys, ...messages],
      dropped: 0,
      estimated: used + messages.reduce((a, m) => a + estimateTokens(m.content), 0),
      budget,
      note: '',
    };
  }

  const kept = [];
  let dropped = 0;

  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const t = estimateTokens(m.content);
    if (used + t > budget && kept.length) {
      dropped = i + 1;
      break;
    }
    used += t;
    kept.unshift(m);
  }

  const out = [...sys];
  if (dropped > 0) {
    out.push({
      role: 'system',
      content: '[Ранняя часть переписки опущена из-за лимита контекста. Продолжай, опираясь на последние сообщения; уже написанное не пересказывай.]',
    });
  }
  out.push(...kept);

  return { messages: out, dropped, estimated: used, budget, note: dropped ? `опущено сообщений: ${dropped}` : '' };
}
