/**
 * Разбор параметров шаринга (PWA share_target): текст, прилетевший
 * из системного «Поделиться» другого приложения, кладётся в черновик
 * нового чата. Чистая функция — покрыта логическими тестами.
 */

const MAX_TEXT = 8000;
const MAX_TOTAL = 10000;

function clean(v, max) {
  const s = String(v ?? '').replace(/\u0000/g, '').trim();
  // режем по кодпоинтам, а не по code units: иначе эмодзи на границе превращается в одинокий суррогат
  return s.length > max ? [...s].slice(0, max).join('') : s;
}

/**
 * @param {string|URLSearchParams|null|undefined} search — query-строка или params
 * @returns {{text:string, title:string, url:string}|null} null, если шаринга нет
 */
export function parseShareParams(search) {
  let params = null;
  if (!search) return null;
  if (search instanceof URLSearchParams) params = search;
  else {
    try { params = new URLSearchParams(String(search)); } catch { return null; }
  }

  const title = clean(params.get('title'), 300);
  const text = clean(params.get('text'), MAX_TEXT);
  const url = clean(params.get('url'), 2000);

  let body = text;
  // заголовок добавляем только когда текста нет — иначе это шум в промпте
  if (!body && title) body = title;
  if (!body && !url) return null;
  if (url && body && !body.includes(url)) body += '\n' + url;
  if (!body) body = url;
  if (body.length > MAX_TOTAL) body = [...body].slice(0, MAX_TOTAL).join('');
  return { text: body, title, url };
}
