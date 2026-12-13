/**
 * Тосты и свои диалоги (confirm/prompt) вместо нативных:
 * в том же стиле, что всё приложение, с Escape/Enter, ловушкой фокуса
 * и возвратом фокуса на элемент, который был активен до открытия.
 */
import { escapeHtml } from './util.js';

let toastTimer = null;
export function toast(text, ms = 2400) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = text;
  el.hidden = false;
  requestAnimationFrame(() => el.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => { el.hidden = true; }, 220);
  }, ms);
}

/**
 * confirm → Promise<boolean>, prompt → Promise<string|null>.
 */
export function uiDialog({ title = '', message = '', input = false, value = '', okText = 'OK', cancelText = 'Отмена', danger = false } = {}) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    const wrap = document.createElement('div');
    wrap.className = 'ui-dialog-backdrop';
    wrap.innerHTML = '<div class="ui-dialog" role="dialog" aria-modal="true" aria-label="'
      + escapeHtml(title || message) + '">'
      + (title ? '<div class="ui-dialog-title">' + escapeHtml(title) + '</div>' : '')
      + '<div class="ui-dialog-msg">' + escapeHtml(message) + '</div>'
      + (input ? '<input class="ui-dialog-input" type="text" value="' + escapeHtml(value) + '">' : '')
      + '<div class="ui-dialog-btns">'
      + '<button type="button" class="btn ui-dialog-cancel">' + escapeHtml(cancelText) + '</button>'
      + '<button type="button" class="btn ' + (danger ? 'danger' : 'primary') + ' ui-dialog-ok">' + escapeHtml(okText) + '</button>'
      + '</div></div>';
    document.body.appendChild(wrap);
    const inp = wrap.querySelector('.ui-dialog-input');
    const cancelBtn = wrap.querySelector('.ui-dialog-cancel');
    const okBtn = wrap.querySelector('.ui-dialog-ok');
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      wrap.remove();
      try { prevFocus?.focus?.(); } catch { /* ignore */ }
      resolve(val);
    };
    const cancelVal = input ? null : false;
    cancelBtn.addEventListener('click', () => done(cancelVal));
    okBtn.addEventListener('click', () => done(input ? inp.value : true));
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) done(cancelVal); });
    wrap.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(cancelVal); }
      if (e.key === 'Enter' && e.target !== cancelBtn) { e.preventDefault(); e.stopPropagation(); done(input ? inp.value : true); }
      if (e.key === 'Tab') {
        // ловушка фокуса: Tab не должен уводить на фон под модалкой
        const focusables = [...wrap.querySelectorAll('button, input')].filter((n) => !n.disabled);
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    if (inp) { inp.focus(); inp.select(); }
    else if (danger) cancelBtn.focus();
    else okBtn.focus();
  });
}

export async function uiConfirm(message, { okText = 'Удалить', cancelText = 'Отмена', danger = true, title = '' } = {}) {
  return uiDialog({ title, message, okText, cancelText, danger });
}

export async function uiPrompt(message, value = '', { okText = 'Сохранить' } = {}) {
  return uiDialog({ message, input: true, value, okText });
}
