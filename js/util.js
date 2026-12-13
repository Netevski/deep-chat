/**
 * Мелкие DOM/строковые хелперы без состояния приложения:
 * селекторы, экранирование (ре-экспорт из markdown.js), время, файлы, таблицы, буфер.
 */
export { escapeHtml } from './markdown.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const cssEsc = (s) => (window.CSS?.escape ? CSS.escape(String(s)) : String(s).replace(/["\\[\]]/g, '\\$&'));
export const byDataId = (root, id) => root.querySelector(`[data-id="${cssEsc(id)}"]`);

export function clamp(n, a, b) {
  return Math.min(b, Math.max(a, n));
}

export function timeLabel(ts) {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  }
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'вчера';
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });
}


/** Картинка → dataURL разумного размера (для фона карты и аватаров). */
export async function fileToDataUrl(file) {
  try {
    const bmp = await createImageBitmap(file);
    const maxDim = 1600;
    const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bmp.width * scale));
    canvas.height = Math.max(1, Math.round(bmp.height * scale));
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    try { bmp.close?.(); } catch { /* ignore */ }
    return canvas.toDataURL('image/jpeg', 0.82);
  } catch {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error || new Error('read failed'));
      r.readAsDataURL(file);
    });
  }
}


/** Таблица из ответа → markdown-текст для буфера. */
export function tableToMarkdown(tableEl) {
  const rows = [...tableEl.querySelectorAll('tr')].map((tr) =>
    [...tr.querySelectorAll('th, td')].map((c) => c.textContent.trim().replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|')));
  if (!rows.length) return '';
  const sep = rows[0].map(() => '---');
  return ['| ' + rows[0].join(' | ') + ' |', '| ' + sep.join(' | ') + ' |', ...rows.slice(1).map((r) => '| ' + r.join(' | ') + ' |')].join('\n');
}

/** Таблица из ответа → CSV. */
export function tableToCsv(tableEl) {
  const esc = (s) => {
    const v = String(s ?? '').trim();
    const safe = /^[=+\-@\t\r]/.test(v) ? "'" + v : v;
  return /[",\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
  };
  return [...tableEl.querySelectorAll('tr')]
    .map((tr) => [...tr.querySelectorAll('th, td')].map((c) => esc(c.textContent)).join(','))
    .join('\n');
}

/** Копирует текст; возвращает true только при реальном успехе (execCommand==false — не успех). */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy') === true; } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

export function download(filename, text, type) {
  const blob = new Blob([text], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function safeName(s) {
  return (s || 'chat').replace(/[\\/:*?"<>|\n\r]+/g, ' ').trim().slice(0, 60) || 'chat';
}

export function dateStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}


export function hexToRgba(hex, alpha) {
  const h = String(hex || '').replace('#', '');
  if (h.length !== 6) return 'rgba(109,139,255,' + alpha + ')';
  const n = parseInt(h, 16);
  return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + alpha + ')';
}

