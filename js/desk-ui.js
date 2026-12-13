/**
 * Рендереры экранов авторского стола: чистые HTML-билдеры от desk (как inv-ui.js).
 * Настройки UI приходят параметром ui/settings с места вызова, действия остаются в app.js (data-a).
 */
import { escapeHtml } from './util.js';
import { ico, emptyArt } from './icons.js';
import { renderMarkdown, renderUserMarkup } from './markdown.js';
import { assistantEnabled, QUICK_ACTIONS } from './desk.js';

export function clampCardText(text) {
  const s = String(text || '');
  if (s.length <= 260) return '<div class="card-text">' + escapeHtml(s) + '</div>';
  return '<div class="card-text clamp">' + escapeHtml(s) + '</div>'
    + '<button class="mini-btn" data-expand>Показать полностью</button>';
}

export function cardsToolHtml(desk, kind) {
  const items = desk[kind] || [];
  const isNote = kind === 'notes';

  const list = items.length
    ? `<div class="list">${items.map((it) => `
      <div class="card">
        <div class="card-main">
          <div class="card-title">${it.pinned ? '<span class="pin">📌</span>' : ''}${escapeHtml(it.title || 'Без названия')}</div>
          ${clampCardText(it.text)}
        </div>
        <div class="card-actions">
          <button class="icon-btn small" data-a="pin" data-kind="${kind}" data-id="${escapeHtml(it.id)}" aria-label="Закрепить">${ico('pin')}</button>
          <button class="icon-btn small" data-a="edit" data-kind="${kind}" data-id="${escapeHtml(it.id)}" aria-label="Изменить">${ico('edit')}</button>
          <button class="icon-btn small" data-a="del" data-kind="${kind}" data-id="${escapeHtml(it.id)}" aria-label="Удалить">${ico('trash')}</button>
        </div>
      </div>`).join('')}</div>`
    : emptyArt('lore');

  return `<div class="tool">
    <p class="tool-hint">${isNote
      ? 'Записки уходят в контекст модели: пожелания к стилю, сюжетные планы, «не убивай этого персонажа».'
      : 'Личный блокнот. Не отправляется ни модели, ни помощнику — только вам.'}</p>
    ${isNote ? `<p class="tool-hint">Права модели: <span class="seg"><button data-a="perm" data-area="notes" data-v="manual" aria-pressed="${desk.perms.notes === 'manual'}">вручную</button><button data-a="perm" data-area="notes" data-v="ask" aria-pressed="${desk.perms.notes === 'ask'}">спрашивать</button><button data-a="perm" data-area="notes" data-v="auto" aria-pressed="${desk.perms.notes === 'auto'}">свободно</button></span></p>` : ''}
    <div class="tool-bar"><button class="btn primary" data-a="new" data-kind="${kind}" style="flex:0 0 auto;min-width:150px">＋ Добавить</button></div>
    ${list}
  </div>`;
}

/* -------------------------------- лорбук -------------------------------- */

export function loreHtml(desk, ui = {}) {
  const lore = desk.lore;
  const entries = lore.entries;

  const list = entries.length
    ? `<div class="list">${entries.map((e) => {
      const meta = [e.category, e.tags, e.hidden ? 'скрыто из контекста' : ''].filter(Boolean).join(' · ');
      return `<div class="card">
        <div class="card-main">
          <div class="card-title">${e.pinned ? '<span class="pin">📌</span>' : ''}${escapeHtml(e.name || 'Без названия')}</div>
          ${clampCardText(e.text)}
          ${meta ? `<div class="card-meta">${escapeHtml(meta)}</div>` : ''}
        </div>
        <div class="card-actions">
          <button class="icon-btn small" data-a="pin" data-kind="lore" data-id="${escapeHtml(e.id)}" aria-label="Закрепить">${ico('pin')}</button>
          <button class="icon-btn small" data-a="edit" data-kind="lore" data-id="${escapeHtml(e.id)}" aria-label="Изменить">${ico('edit')}</button>
          <button class="icon-btn small" data-a="del" data-kind="lore" data-id="${escapeHtml(e.id)}" aria-label="Удалить">${ico('trash')}</button>
        </div>
      </div>`;
    }).join('')}</div>`
    : emptyArt('lore') + '<div class="empty">Пусто. Добавьте персонажей, места, правила мира — модель будет держать канон.</div>';

  return `<div class="tool">
    <div class="tool-bar">
      <div class="seg" role="group" aria-label="Режим записей">
        <button data-a="loremode" data-v="simple" aria-pressed="${lore.mode !== 'advanced'}">Простой</button>
        <button data-a="loremode" data-v="advanced" aria-pressed="${lore.mode === 'advanced'}">Подробный</button>
      </div>
      <div class="spacer-v"></div>
      ${ui?.continuity === false ? '' : '<button class="mini-btn" data-a="continuity">Проверить континуитет</button>'}
      <button class="btn primary" data-a="new" data-kind="lore" style="flex:0 0 auto;min-width:120px">＋ Запись</button>
    </div>
    <p class="tool-hint">Права модели:
      <span class="seg" style="margin-left:4px">
        <button data-a="perm" data-area="lore" data-v="manual" aria-pressed="${desk.perms.lore === 'manual'}">вручную</button>
        <button data-a="perm" data-area="lore" data-v="ask" aria-pressed="${desk.perms.lore === 'ask'}">спрашивать</button>
        <button data-a="perm" data-area="lore" data-v="auto" aria-pressed="${desk.perms.lore === 'auto'}">свободно</button>
      </span>
    </p>
    ${list}
    <button class="mini-btn" data-a="journal">Журнал правок (${desk.journal.length})</button>
  </div>`;
}


export function diceHtml(desk) {
  const r = desk.rng;
  const last = r.last;

  const log = r.log.length
    ? `<div class="list">${r.log.slice(0, 12).map((l) => `<div class="log-row"><span>${new Date(l.ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</span><b>${escapeHtml(l.detail)}</b></div>`).join('')}</div>`
    : '<div class="empty">Журнал пуст.</div>';

  return `<div class="tool">
    <h3 class="tool-title">Кубики</h3>
    <div class="dice-result">${last ? escapeHtml(String(last.total)) : '—'}</div>
    <div class="dice-detail">${last ? escapeHtml(last.detail) : 'нажмите «Бросить»'}</div>
    ${(() => { const c = r.crit || { value: 20, sides: 20, style: 'flash' }; return `<div class="dice-row" style="align-items:flex-end">
      <label>Эффект на<input id="critValue" type="number" value="${escapeHtml(c.value)}"></label>
      <label>из d<input id="critSides" type="number" value="${escapeHtml(c.sides)}"></label>
      <label>Стиль
        <select id="critStyle">
          <option value="flash"${c.style === 'flash' ? ' selected' : ''}>вспышка</option>
          <option value="pulse"${c.style === 'pulse' ? ' selected' : ''}>пульс</option>
          <option value="shake"${c.style === 'shake' ? ' selected' : ''}>тряска</option>
        </select>
      </label>
    </div>`; })()}
    <div class="tool-bar">
      <input id="diceNotation" type="text" value="${escapeHtml(last?.notation || '1d20')}" placeholder="2d6+3" style="flex:1;min-width:110px">
      <button class="btn primary" data-a="rolldice" style="flex:0 0 auto;min-width:110px">Бросить</button>
    </div>
    <div class="presets">
      ${['d4', 'd6', 'd8', 'd10', 'd12', 'd20', 'd100', '2d6'].map((x) => `<button data-a="quickdice" data-v="${x}">${x}</button>`).join('')}
    </div>
    <div class="sep"></div>
    <h3 class="tool-title">Генератор чисел</h3>
    <div class="dice-row">
      <label>Мин<input id="rngMin" type="number" value="${Number(r.min) || 0}"></label>
      <label>Макс<input id="rngMax" type="number" value="${Number(r.max) || 0}"></label>
      <label>Шаг<input id="rngStep" type="number" min="1" value="${Number(r.step) || 1}"></label>
    </div>
    <div class="dice-row">
      <label>Сколько<input id="rngCount" type="number" min="1" max="20" value="${Number(r.count) || 1}"></label>
      <label>Модиф.<input id="rngMod" type="number" value="${Number(r.modifier) || 0}"></label>
      <label>Режим
        <select id="rngAdv">
          <option value="none"${r.advantage === 'none' ? ' selected' : ''}>обычный</option>
          <option value="high"${r.advantage === 'high' ? ' selected' : ''}>преимущество</option>
          <option value="low"${r.advantage === 'low' ? ' selected' : ''}>помеха</option>
        </select>
      </label>
    </div>
    <button class="btn" data-a="rollnumber">Сгенерировать</button>
    <div class="sep"></div>
    <h3 class="tool-title">Случайный выбор</h3>
    <textarea id="pickList" placeholder="По одному варианту в строке">${escapeHtml(r.pickList || '')}</textarea>
    <button class="btn" data-a="pickrandom">Выбрать</button>
    <div class="sep"></div>
    <div class="tool-bar"><h3 class="tool-title" style="margin:0">Журнал</h3><div class="spacer-v"></div><button class="mini-btn" data-a="clearlog">Очистить</button></div>
    ${log}
  </div>`;
}


function assistantThreadHtml(desk) {
  const as = desk.assistant;
  if (!as.messages.length) {
    return '<div class="empty">Помощник пока молчит. Спросите что-нибудь о сцене, персонажах или попросите варианты развития.</div>';
  }
  return `<div class="asst-thread">${as.messages.map((m) => {
    if (m.role === 'user') {
      return `<div class="asst-msg user">${renderUserMarkup(m.content)}</div>`;
    }
    const body = m.error
      ? `<div class="err-card"><b>Ошибка</b>${escapeHtml(m.error)}</div>`
      : m.pending && !m.content
        ? '<div class="typing"><i></i><i></i><i></i></div>'
        : renderMarkdown(m.content);
    return `<div class="asst-msg ai${m.pending ? ' pending' : ''}" data-mid="${m.id}">${body}</div>`;
  }).join('')}</div>`;
}

export function assistantHtml(desk, settings) {
  const as = desk.assistant;
  const on = assistantEnabled(desk, settings);

  const header = `<div class="tool-bar">
    <span class="hint">${on ? `Модель: ${escapeHtml(as.model || settings.model)}` : 'Не настроен'}</span>
    <div class="spacer-v"></div>
    <button class="mini-btn" data-a="asstcfg">Настройки</button>
    ${as.messages.length ? '<button class="mini-btn" data-a="asstclear">Очистить</button>' : ''}
  </div>`;

  if (!on) {
    return `<div class="tool">${header}
      <div class="card"><div class="card-main">
        <div class="card-title">Нужен отдельный ключ</div>
        <div class="card-text">Помощник — вторая модель со своим промптом. Он видит материалы стола (кроме блокнота) и, по желанию, последние сообщения чата. Основная модель его ответов не видит.</div>
      </div></div>
      <button class="btn primary" data-a="asstcfg">Настроить помощника</button>
    </div>`;
  }

  const custom = Array.isArray(as.customActions) ? as.customActions : [];
  const chips = [...QUICK_ACTIONS, ...custom].map((q) => (
    `<button data-a="qa" data-q="${escapeHtml(q.prompt)}">${escapeHtml(q.label)}</button>`
  )).join('');

  return `<div class="tool">
    ${header}
    ${assistantThreadHtml(desk)}
    <div class="quick-row">${chips}<button data-a="qaadd">＋ своё</button></div>
    <div class="asst-composer">
      <textarea id="asstInput" rows="1" placeholder="Спросите помощника…"></textarea>
      <button class="send-btn" data-a="asstsend" aria-label="Отправить">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M6 11l6-6 6 6"/></svg>
      </button>
    </div>
  </div>`;
}


export function tablesHtml(desk) {
  const tables = desk.tables || [];
  if (!tables.length) {
    return '<div class="tool">'
      + emptyArt('dice')
      + '<div class="empty">Таблиц пока нет. Создайте первую: погода, случайные встречи, повороты сюжета — модель будет бросать по ним кубик сама.</div>'
      + '<button class="btn primary" data-a="tablenew">＋ таблица</button></div>';
  }
  const cards = tables.map((t) => `
    <div class="card">
      <div class="card-main">
        <div class="card-title">📋 ${escapeHtml(t.name)} <span class="card-meta">${escapeHtml(t.notation || '1d100')} · ${(t.rows || []).length} строк</span></div>
        <div class="card-text">${(t.rows || []).slice(0, 6).map((r) => escapeHtml(r.from + (r.from !== r.to ? '–' + r.to : '') + ': ' + r.text)).join('<br>')}${(t.rows || []).length > 6 ? '<br>…' : ''}</div>
      </div>
      <div class="card-actions">
        <button class="mini-btn" data-a="tableroll" data-id="${escapeHtml(t.id)}">🎲 бросить</button>
        <button class="icon-btn small" data-a="tableedit" data-id="${escapeHtml(t.id)}" aria-label="Изменить">✎</button>
        <button class="icon-btn small" data-a="tabledel" data-id="${escapeHtml(t.id)}" aria-label="Удалить">🗑</button>
      </div>
    </div>`).join('');
  return `<div class="tool">
    <div class="tool-bar"><h3 class="tool-title" style="margin:0">Таблицы случайных событий</h3><div class="spacer-v"></div>
      <button class="mini-btn" data-a="tablenew">＋ таблица</button></div>
    <div class="list">${cards}</div>
    <p class="tool-hint">Модель бросает по таблицам сама (инструмент roll_table), результат попадает в журнал кубиков. Отключается в «Настройки стола».</p>
  </div>`;
}


function questCard(q) {
  return `<div class="q-card prio-${escapeHtml(q.priority || 'normal')}${q.done ? ' done' : ''} swipe-card" data-swipe="quest:${escapeHtml(q.id)}" data-swipe-left="del" data-swipe-right="toggle">
    <button class="q-check" data-a="qtoggle" data-id="${escapeHtml(q.id)}" aria-label="Переключить">${q.done ? '✓' : ''}</button>
    <div class="q-body">
      <div class="q-title">${escapeHtml(q.title)}</div>
      ${q.text ? `<div class="q-text">${escapeHtml(q.text)}</div>` : ''}
      ${q.due ? `<div class="q-due">⏳ ${escapeHtml(q.due)}</div>` : ''}
      <div class="q-actions">
        <button class="mini-btn" data-a="qedit" data-id="${escapeHtml(q.id)}">Изменить</button>
        <button class="mini-btn" data-a="qdel" data-id="${escapeHtml(q.id)}">Удалить</button>
      </div>
    </div>
  </div>`;
}

export function questsHtml(desk, ui = {}) {
  const active = desk.quests.filter((q) => !q.done);
  const done = desk.quests.filter((q) => q.done);
  const kanban = ui?.kanban !== false;

  const body = !desk.quests.length
    ? '<div class="empty">Квестов нет. Добавьте цель — модель будет держать её в голове и предлагать шаги.</div>'
    : kanban
      ? `<div class="q-board">
          <section class="q-col">
            <h4 class="q-col-title">Активные <span class="q-count">${active.length}</span></h4>
            ${active.length ? active.map(questCard).join('') : '<div class="q-empty">Пусто — можно выдохнуть.</div>'}
          </section>
          <section class="q-col">
            <h4 class="q-col-title">Выполненные <span class="q-count">${done.length}</span></h4>
            ${done.length ? done.map(questCard).join('') : '<div class="q-empty">Пока ничего.</div>'}
          </section>
        </div>`
      : `<div class="list">${desk.quests.map((q) => `
        <div class="card"><div class="card-main">
          <div class="card-title">${q.done ? '✅' : '⬜'} ${escapeHtml(q.title)}</div>
          ${q.text ? `<div class="card-text">${escapeHtml(q.text)}</div>` : ''}
          ${q.due ? `<div class="card-meta">срок: ${escapeHtml(q.due)}</div>` : ''}
        </div><div class="card-actions">
          <button class="mini-btn" data-a="qtoggle" data-id="${escapeHtml(q.id)}">${q.done ? 'Вернуть' : 'Готово'}</button>
          <button class="icon-btn small" data-a="qedit" data-id="${escapeHtml(q.id)}">✎</button>
          <button class="icon-btn small" data-a="qdel" data-id="${escapeHtml(q.id)}">🗑</button>
        </div></div>`).join('')}</div>`;

  return `<div class="tool">
    <div class="tool-bar">
      <button class="btn primary" data-a="qnew" style="flex:0 0 auto;min-width:150px">＋ квест</button>
      <div class="spacer-v"></div>
      <span class="tool-hint">Активных: ${active.length}</span>
    </div>
    ${body}
    <p class="tool-hint">Права модели: <span class="seg"><button data-a="perm" data-area="quests" data-v="manual" aria-pressed="${desk.perms.quests === 'manual'}">вручную</button><button data-a="perm" data-area="quests" data-v="ask" aria-pressed="${desk.perms.quests === 'ask'}">спрашивать</button><button data-a="perm" data-area="quests" data-v="auto" aria-pressed="${desk.perms.quests === 'auto'}">свободно</button></span></p>
    <p class="tool-hint">Квесты уходят в контекст: модель знает цели и не забывает про них.</p>
  </div>`;
}

export function worldHtml(desk, ui = {}) {
  const w = desk.world;
  return `<div class="tool">
    <label class="check">
      <input type="checkbox" data-a="worldtoggle"${w.enabled ? ' checked' : ''}>
      <span>Передавать время и погоду модели</span>
    </label>
    ${ui?.timeline === false ? '' : `<div class="world-timeline" role="group" aria-label="Время суток">
      ${['утро', 'день', 'вечер', 'ночь'].map((p) => `<button class="phase${(desk.world.time || '').toLowerCase().includes(p) ? ' on' : ''}" data-a="worldtime" data-v="${p}">${p}</button>`).join('')}
    </div>`}
    ${desk.world.weather ? `<p class="tool-hint">Погода: ${escapeHtml(desk.world.weather)}</p>` : ''}
    <section class="field"><label>Дата в мире</label>
      <input id="worldDate" type="text" value="${escapeHtml(w.date)}" placeholder="12 число Месяца Пепла"></section>
    <section class="field"><label>Время суток</label>
      <input id="worldTime" type="text" value="${escapeHtml(w.time)}" placeholder="вечер"></section>
    <section class="field"><label>Погода</label>
      <input id="worldWeather" type="text" value="${escapeHtml(w.weather)}" placeholder="холодный дождь"></section>
    <p class="tool-hint">Права модели: <span class="seg"><button data-a="perm" data-area="world" data-v="manual" aria-pressed="${desk.perms.world === 'manual'}">вручную</button><button data-a="perm" data-area="world" data-v="ask" aria-pressed="${desk.perms.world === 'ask'}">спрашивать</button><button data-a="perm" data-area="world" data-v="auto" aria-pressed="${desk.perms.world === 'auto'}">свободно</button></span></p>
    <p class="tool-hint">Модель получит блок «[МИР] Сейчас: …» и будет учитывать его в описаниях.</p>
  </div>`;
}


export function combatHtml(desk) {
  const c = desk.combat;
  const list = (c.list || []).slice().sort((a, b) => (b.init || 0) - (a.init || 0));
  const rows = list.length
    ? '<div class="list">' + list.map((p) => {
      const cur = c.active && (c.list[c.turn] || {}).id === p.id;
      const pct = Math.max(0, Math.min(100, Math.round((p.hp / Math.max(1, p.maxHp)) * 100)));
      return '<div class="card combat-row' + (cur ? ' current' : '') + '">'
        + '<div class="card-main"><div class="card-title">' + (cur ? '▶ ' : '') + escapeHtml(p.name) + '</div>'
        + '<div class="hp-bar"><i style="width:' + pct + '%"></i></div>'
        + '<div class="card-meta">HP ' + escapeHtml(p.hp) + '/' + escapeHtml(p.maxHp) + ' · инициатива ' + escapeHtml(p.init) + (p.status ? ' · ' + escapeHtml(p.status) : '') + '</div></div>'
        + '<div class="card-actions">'
        + '<button class="mini-btn" data-a="combatdamage" data-id="' + escapeHtml(p.id) + '">HP</button>'
        + '<button class="icon-btn small" data-a="combatdel" data-id="' + escapeHtml(p.id) + '">🗑</button>'
        + '</div></div>';
    }).join('') + '</div>'
    : '<div class="empty">Добавьте участников боя.</div>';

  return '<div class="tool">'
    + '<div class="tool-bar">'
    + '<button class="btn primary" data-a="combatadd">＋ участник</button>'
    + '<button class="mini-btn" data-a="combatroll">🎲 инициатива</button>'
    + '<button class="mini-btn" data-a="combatnext">Следующий ход</button>'
    + '<button class="mini-btn" data-a="combatend">' + (c.active ? 'Завершить' : 'Начать бой') + '</button>'
    + '</div>'
    + '<p class="tool-hint">' + (c.active ? 'Раунд ' + escapeHtml(c.round) + ' · ход: ' + escapeHtml((c.list[c.turn] || {}).name || '—') : 'Бой не начат') + '</p>'
    + rows + '</div>';
}

