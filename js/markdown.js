/**
 * Мини-Markdown + подсветка кода без внешних зависимостей
 * (нужно для офлайн-PWA: никаких CDN).
 */

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ESC[c]);
}

/* ----------------------------- подсветка ----------------------------- */

const KEYWORDS = {
  c: `abstract as async await boolean break byte case catch char class const constructor continue debugger default delete do double else enum export extends final finally float for from function get if implements import in instanceof int interface is let long namespace native new null of package private protected public readonly return set short static super switch synchronized this throw throws transient try type typeof undefined var void volatile while with yield true false None True False def elif lambda pass raise self print nonlocal global and or not fn mut pub use mod match impl struct trait Some Ok Err`,
  hash: `def class return if elif else for while in import from as with try except finally raise yield lambda pass break continue global nonlocal assert del not and or is None True False self print echo export cd source local fi then do done esac function case done`,
  sql: `select from where insert into values update set delete create table alter drop index join left right inner outer on group by order having limit offset union all as distinct and or not null is like between exists case when then else end begin commit rollback primary key foreign references default varchar int text`,
  css: '',
};

const COMMENT = {
  c: '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/',
  hash: '#[^\\n]*',
  sql: '--[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/',
  css: '\\/\\*[\\s\\S]*?\\*\\/',
  plain: '',
};

const STR = '"(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\'|`(?:\\\\.|[^`\\\\])*`';
const NUM = '\\b(?:0[xX][0-9a-fA-F]+|\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)\\b';

const FAMILY = [
  [/^(js|javascript|jsx|ts|typescript|tsx|java|c|cpp|c\+\+|cs|csharp|go|golang|rust|rs|kotlin|kt|swift|php|scala|dart)$/, 'c'],
  [/^(py|python|rb|ruby|sh|bash|zsh|shell|console|yaml|yml|toml|ini|dockerfile|makefile|perl|r|powershell|ps1)$/, 'hash'],
  [/^(sql|mysql|postgres|postgresql|sqlite|plsql)$/, 'sql'],
  [/^(html|xml|svg|vue|svelte)$/, 'markup'],
  [/^(css|scss|sass|less)$/, 'css'],
  [/^(json)$/, 'json'],
];

function familyOf(lang) {
  const l = String(lang || '').toLowerCase().split(/[\s:;{]/)[0];
  for (const [re, fam] of FAMILY) if (re.test(l)) return fam;
  return 'plain';
}

const escClass = (cls, text) => `<span class="tok-${cls}">${escapeHtml(text)}</span>`;

const MARKUP_RE = /(<!--[\s\S]*?-->)|(<\/?[A-Za-z][\w:-]*)|("[^"]*"|'[^']*')|([A-Za-z_:][\w:.-]*)(?==)/g;

function highlightMarkup(code) {
  let out = '';
  let last = 0;
  let m;
  MARKUP_RE.lastIndex = 0;
  while ((m = MARKUP_RE.exec(code))) {
    out += escapeHtml(code.slice(last, m.index));
    if (m[1]) out += escClass('c', m[1]);
    else if (m[2]) out += escClass('t', m[2]);
    else if (m[3]) out += escClass('s', m[3]);
    else out += escClass('p', m[4]);
    last = m.index + m[0].length;
  }
  return out + escapeHtml(code.slice(last));
}

const reCache = new Map();

function codeRegex(fam) {
  if (reCache.has(fam)) return reCache.get(fam);

  const comment = COMMENT[fam] || '';
  const words = (KEYWORDS[fam] || '')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

  const kwBody = words.length ? `(?:${words.join('|')})` : '(?!)';
  const source = `(${comment || '(?!)'})|(${STR})|(${NUM})|(${kwBody})|([A-Za-z_$][\\w$]*)(?=\\s*\\()`;
  const re = new RegExp(source, 'g');
  reCache.set(fam, re);
  return re;
}

export function highlight(code, lang) {
  const fam = familyOf(lang);
  if (fam === 'plain') return escapeHtml(code);
  if (fam === 'markup') return highlightMarkup(code);

  const re = codeRegex(fam);
  re.lastIndex = 0;

  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(code))) {
    if (m[0] === '') { re.lastIndex++; continue; }
    out += escapeHtml(code.slice(last, m.index));
    if (m[1]) out += escClass('c', m[1]);
    else if (m[2]) out += escClass('s', m[2]);
    else if (m[3]) out += escClass('n', m[3]);
    else if (m[4]) out += escClass('k', m[4]);
    else if (m[5]) out += escClass('f', m[5]);
    last = m.index + m[0].length;
  }
  return out + escapeHtml(code.slice(last));
}

/* ------------------------------ inline ------------------------------ */

function inline(text) {
  let s = escapeHtml(text);
  const codes = [];

  s = s.replace(/`([^`\n]+)`/g, (_, c) => {
    codes.push(c);
    return `\u0000${codes.length - 1}\u0000`;
  });

  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => {
    const safe = url.replace(/"/g, '&quot;');
    return `<a href="${safe}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });

  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)\u0000]+)/g, (_, pre, url) => {
    const safe = url.replace(/"/g, '&quot;');
    return `${pre}<a href="${safe}" target="_blank" rel="noopener noreferrer">${url}</a>`;
  });

  s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^\w*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^\w_])_([^_\n]+)_/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');

  s = s.replace(/\u0000(\d+)\u0000/g, (_, n) => `<code>${codes[Number(n)] ?? ''}</code>`);
  return s;
}

/**
 * Инлайн-оформление сообщений ПОЛЬЗОВАТЕЛЯ (без блочной разметки):
 * *действие* — жирным, (в скобках) — приглушённым курсивом;
 * **, __, ~~ и `код` работают как у модели. Только текст, заголовки и
 * списки из пользовательских сообщений не строятся.
 */
export function renderUserMarkup(src) {
  if (!src) return '';
  // NUL из ввода убираем до извлечения код-спанов: иначе подделка плейсхолдера
  // подставит чужой код или «undefined» при восстановлении
  let s = escapeHtml(String(src).replace(/\r\n?/g, '\n')).replace(/\u0000/g, '');
  const codes = [];
  s = s.replace(/`([^`\n]+)`/g, (_, c) => {
    codes.push(c);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^\w_])__([^_\n]+)__(?![\w_])/g, '$1<strong>$2</strong>');
  // одиночные звёздочки у пользователя — жирным (действие от первого лица);
  // края содержимого не должны быть пробелами — иначе «2 * 3 * 4» станет жирным
  s = s.replace(/(^|[^\w*])\*([^\s*\n](?:[^*\n]*[^\s*\n])?)\*(?![\w*])/g, '$1<strong class="u-star">$2</strong>');
  s = s.replace(/(^|[^\w_])_([^_\n]+)_(?![\w_])/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  // скобки — приглушённо: ремарки, шёпот, оффтоп.
  // '<' исключён из содержимого: скобки поверх уже расставленных тегов
  // ломали бы вложенность — в пересекающихся случаях просто не оформится.
  s = s.replace(/\(([^()<>\n]+)\)/g, '<span class="u-paren">($1)</span>');
  s = s.replace(/\u0000(\d+)\u0000/g, (_, n) => `<code class="u-code">${codes[Number(n)] ?? ''}</code>`);
  return s.replace(/\n/g, '<br>');
}

/* ------------------------------ блоки ------------------------------ */

const RE_FENCE = /^\s*(`{3,}|~{3,})\s*([^\s`]*)\s*$/;
const RE_HEAD = /^\s*(#{1,6})\s+(.*)$/;
const RE_HR = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const RE_QUOTE = /^\s*>\s?(.*)$/;
const RE_UL = /^(\s*)[-*+]\s+(.*)$/;
const RE_OL = /^(\s*)(\d{1,3})[.)]\s+(.*)$/;
const RE_TABLE_SEP = /^\s*\|?[\s:|-]*-[\s:|-]*\|[\s:|-]*$/;

function codeBlock(code, lang) {
  const l = (lang || '').trim() || 'text';
  return (
    '<div class="code-block"><div class="code-head">' +
    `<span class="lang">${escapeHtml(l)}</span>` +
    '<button class="copy-btn" data-copy type="button">Копировать</button>' +
    `</div><pre><code>${highlight(code, l)}</code></pre></div>`
  );
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}

function renderList(lines, start, depth = 0) {
  const ordered = RE_OL.test(lines[start]);
  const baseIndent = lines[start].match(/^(\s*)/)[1].length;
  const itemRe = ordered ? RE_OL : RE_UL;

  const items = [];
  let i = start;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      const next = lines[i + 1];
      if (next && (RE_UL.test(next) || RE_OL.test(next))) { i++; continue; }
      break;
    }

    const m = line.match(itemRe);
    if (!m) {
      const indent = line.match(/^(\s*)/)[1].length;
      if (items.length && indent > baseIndent) {
        items[items.length - 1].extra.push(line.trim());
        i++;
        continue;
      }
      break;
    }

    const indent = m[1].length;
    if (indent < baseIndent) break;

    if (indent > baseIndent && items.length) {
      // глубже капа не рекурсируем: тысячи вложенных уровней из битого текста
      // иначе давали RangeError и ломали рендер всего сообщения
      if (depth < 12) {
        const sub = renderList(lines, i, depth + 1);
        items[items.length - 1].nested.push(sub.html);
        i = sub.next;
      } else {
        items[items.length - 1].extra.push(line.trim());
        i++;
      }
      continue;
    }

    items.push({ text: ordered ? m[3] : m[2], nested: [], extra: [] });
    i++;
  }

  const tag = ordered ? 'ol' : 'ul';
  const lis = items
    .map((it) => {
      let inner = inline(it.text);
      if (it.extra.length) inner += '<br>' + it.extra.map(inline).join('<br>');
      return `<li>${inner}${it.nested.join('')}</li>`;
    })
    .join('');

  return { html: `<${tag}>${lis}</${tag}>`, next: i };
}

function renderBlocks(lines) {
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) { i++; continue; }

    const fence = line.match(RE_FENCE);
    if (fence) {
      const ch = fence[1][0] === '`' ? '`' : '~';
      const closeRe = new RegExp('^\\s*' + ch + '{3,}\\s*$');
      const lang = fence[2];
      const buf = [];
      i++;
      while (i < lines.length && !closeRe.test(lines[i])) { buf.push(lines[i]); i++; }
      i++;
      out.push(codeBlock(buf.join('\n'), lang));
      continue;
    }

    const head = line.match(RE_HEAD);
    if (head) {
      const lvl = Math.min(head[1].length, 4);
      out.push(`<h${lvl}>${inline(head[2].trim())}</h${lvl}>`);
      i++;
      continue;
    }

    if (RE_HR.test(line)) { out.push('<hr>'); i++; continue; }

    if (RE_QUOTE.test(line)) {
      const buf = [];
      while (i < lines.length && RE_QUOTE.test(lines[i])) {
        buf.push(lines[i].match(RE_QUOTE)[1]);
        i++;
      }
      out.push(`<blockquote>${buf.map(inline).join('<br>')}</blockquote>`);
      continue;
    }

    if (line.includes('|') && lines[i + 1] && RE_TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const header = splitRow(line);
      const aligns = splitRow(lines[i + 1]).map((c) => {
        const l = c.trim().startsWith(':');
        const r = c.trim().endsWith(':');
        return l && r ? 'center' : r ? 'right' : l ? 'left' : '';
      });
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) { rows.push(splitRow(lines[i])); i++; }
      const align = (idx) => (aligns[idx] ? ` style="text-align:${aligns[idx]}"` : '');
      const th = header.map((c, idx) => `<th${align(idx)}>${inline(c)}</th>`).join('');
      const tb = rows
        .map((r) => `<tr>${header.map((_, idx) => `<td${align(idx)}>${inline(r[idx] || '')}</td>`).join('')}</tr>`)
        .join('');
      out.push('<div class="table-wrap">'
        + '<div class="table-tools">'
        + '<button type="button" data-copy-table>Копировать</button>'
        + '<button type="button" data-download-table>CSV</button>'
        + '</div>'
        + '<div class="table-scroll"><table class="md-table"><thead><tr>' + th + '</tr></thead><tbody>' + tb + '</tbody></table></div>'
        + '</div>');
      continue;
    }

    if (RE_UL.test(line) || RE_OL.test(line)) {
      const res = renderList(lines, i);
      out.push(res.html);
      i = res.next;
      continue;
    }

    const buf = [];
    while (i < lines.length && lines[i].trim()) {
      if (buf.length && (RE_FENCE.test(lines[i]) || RE_HEAD.test(lines[i]) || RE_UL.test(lines[i]) ||
        RE_OL.test(lines[i]) || RE_QUOTE.test(lines[i]) || RE_HR.test(lines[i]))) break;
      buf.push(lines[i]);
      i++;
    }
    out.push(`<p>${buf.map(inline).join('<br>')}</p>`);
  }

  return out.join('');
}

export function renderMarkdown(src) {
  if (!src) return '';
  const text = String(src).replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
  return `<div class="md">${renderBlocks(text.split('\n'))}</div>`;
}

/** Текст без разметки — для заголовков чатов */
export function plainText(src) {
  return String(src || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`~|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
