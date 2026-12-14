/**
 * Рендер сообщений: reasoning, tool-события, меню версий, тело AI-ответа.
 * Вынесено из js/app.js (1.36.0) дословно построчно; все внешние зависимости
 * приходят через deps фабрики — модуль не импортирует app.js и не создаёт циклов.
 * Приватное состояние (seenEvents, aiHtmlCache) живёт в замыкании фабрики:
 * один createMessageRenderer() на приложение = прежнее поведение синглтонов.
 */

/**
 * @param {object} deps
 * @param {(s: string) => string} deps.renderMarkdown
 * @param {(s: unknown) => string} deps.escapeHtml
 * @param {(op: object) => string} deps.describeOp
 * @param {string} deps.askToolName — значение ASK_TOOL_NAME из ask.js
 * @param {number} deps.bootTs — BOOT_TS из app.js (момент загрузки)
 * @param {Map<*>} deps.dicePlayed — Map из app.js: id события -> ts истечения анимации
 * @param {() => boolean} [deps.isVersionDiffEnabled] — settings.ui?.versionDiff === true; вызов каждый раз (настройка может меняться в рантайме), по умолчанию () => false
 * @returns {{reasoningHtml: Function, toolEventInfo: Function, toolEventChip: Function, msgMenuHtml: Function, aiBodyHtml: Function, incrementalAiHtml: Function, withStreamCaret: Function}}
 */
export function createMessageRenderer(deps) {
  const isVersionDiffEnabled = typeof deps.isVersionDiffEnabled === 'function' ? deps.isVersionDiffEnabled : () => false;
  const seenEvents = new Set();
  const aiHtmlCache = new Map();
  function reasoningHtml(m) {
    const open = m.pending ? true : !!m.reasoningOpen;
    const secs = m.ms ? Math.max(1, Math.round(m.ms / 1000)) : null;
    const label = m.pending ? 'Размышляет…' : 'Размышления';
    const dur = !m.pending && secs ? ` · ${secs} с` : '';
    return (
      `<div class="reasoning${m.pending ? ' thinking' : ''}" data-open="${open}">` +
      '<button class="reasoning-head" type="button" data-toggle-reasoning>' +
      '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>' +
      `<span class="rl">${label}</span><span class="rd">${dur}</span>` +
      '</button>' +
      `<div class="reasoning-body">${deps.renderMarkdown(m.reasoning).replace(/^<div class="md">|<\/div>$/g, '')}</div>` +
      '</div>'
    );
  }

  function toolEventInfo(ev) {
    const a = ev.args || {};
    const out = ev.out || {};
    const pending = out.status === 'pending_confirmation';
    const failed = out.ok === false;
    const detail = pending ? 'ждёт подтверждения' : failed ? (out.error || 'ошибка') : (out.detail || out.choice || out.summary || '');
    const map = {
      roll_dice: ['🎲', 'Бросок ' + (a.notation || '')],
      roll_table: ['📋', 'Таблица: ' + (a.name || '')],
      pick_random: ['🎲', 'Случайный выбор'],
      add_lore: ['📚', 'Лорбук: ' + (a.name || '')],
      add_note: ['🗒️', 'Записка: ' + (a.title || '')],
      inv_change: ['🎒', 'Инвентарь: ' + (a.action || '') + ' ' + (a.name || '')],
      money_change: ['💰', 'Деньги: ' + (Number(a.delta) > 0 ? '+' : '') + (a.delta ?? '')],
      weight_limit: ['⚖️', 'Лимит веса: ' + (a.limit ?? '') + ' кг'],
      add_slot: ['👝', 'Слот: ' + (a.name || '')],
      add_location: ['🗺️', 'Локация: ' + (a.name || '')],
      link_locations: ['🛤️', 'Путь: ' + (a.from || '') + ' → ' + (a.to || '')],
      move_to: ['🧭', 'Переход: ' + (a.node || '')],
      character_add: ['🧝', 'Персонаж: ' + (a.name || '')],
      character_update: ['🧝', 'Персонаж (правка): ' + (a.name || '')],
      quest_add: ['🎯', 'Квест: ' + (a.title || '')],
      quest_done: ['✅', 'Квест выполнен: ' + (a.title || '')],
      world_set: ['🌍', 'Мир: время/погода'],
      lore_delete: ['📚', 'Лорбук: удалить ' + (a.name || '')],
      note_delete: ['🗒️', 'Записка: удалить ' + (a.title || '')],
      inv_delete: ['🎒', 'Инвентарь: убрать ' + (a.name || '')],
      quest_delete: ['🎯', 'Квест: удалить ' + (a.title || '')],
      character_delete: ['🧝', 'Персонаж: удалить ' + (a.name || '')],
      relation_add: ['🔗', deps.describeOp({ kind: 'relation_add', args: a })],
      relation_delete: ['🔗', deps.describeOp({ kind: 'relation_delete', args: a })],
      location_delete: ['🗺️', 'Локация: удалить ' + (a.name || '')],
      hide_entity: ['🙈', 'Скрыть: ' + (a.name || a.from || '')],
      reveal_entity: ['👁', 'Открыть: ' + (a.name || a.from || '')],
      [deps.askToolName]: ['❓', 'Опросник'],
    };
    const [icon, label] = map[ev.name] || ['🛠️', ev.name];
    return { icon, label, detail, failed, pending };
  }


  function toolEventChip(ev, enter) {
    const info = toolEventInfo(ev);
    let fresh = false;
    if (ev.name === 'roll_dice' && (ev.ts || 0) >= deps.bootTs) {
      const now = Date.now();
      const until = deps.dicePlayed.get(ev.id);
      if (until === undefined) {
        deps.dicePlayed.set(ev.id, now + 1600); fresh = true;
        if (deps.dicePlayed.size > 500) deps.dicePlayed.delete(deps.dicePlayed.keys().next().value);
      }
      else if (now < until) fresh = true;
    }
    const anim = fresh ? ' anim-dice' : '';
    const enterCls = enter ? ' ev-in' : '';
    return '<div class="tool-ev' + (info.failed ? ' failed' : '') + (info.pending ? ' pending' : '') + (ev.name === 'roll_dice' ? ' dice' : '') + anim + enterCls + '">'
      + '<span class="ev-icon">' + info.icon + '</span>'
      + '<span class="ev-label">' + deps.escapeHtml(info.label) + '</span>'
      + (info.detail ? '<span class="ev-detail">' + deps.escapeHtml(String(info.detail)) + '</span>' : '')
      + '</div>';
  }

  function msgMenuHtml(m, isLast) {
    const total = (m.versions && m.versions.length) || 1;
    const cur = Math.min(total, (m.vIndex || 0) + 1);
    return `<div class="msg-menu" data-last="${isLast ? '1' : '0'}">
      <button class="mm-btn" type="button" data-vprev="${m.id}" title="Предыдущий ответ" ${total < 2 ? 'disabled' : ''}>‹</button>
      <span class="mm-count">${cur} / ${total}</span>
      <button class="mm-btn" type="button" data-vnext="${m.id}" title="Следующий ответ" ${total < 2 ? 'disabled' : ''}>›</button>
      ${isVersionDiffEnabled() && total > 1 ? `<button class="mm-btn" type="button" data-vdiff="${m.id}" title="Сравнить версии">⇄</button>` : ''}
      <div class="mm-spacer"></div>
      <button class="mm-btn" type="button" data-editmsg title="Изменить">✎</button>
      <button class="mm-btn" type="button" data-copy-msg title="Копировать">📄</button>
      <button class="mm-btn" type="button" data-delmsg title="Удалить сообщение"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h16M9 7V5h6v2M7 7l1 13h8l1-13"/></svg></button>
      <button class="mm-btn" type="button" data-regen title="Сгенерировать ещё ответ">🔁</button>
    </div>`;
  }

  /** Каретка в конце стримящегося текста: перед замыкающим тегом последнего
      блочного элемента (абзац/заголовок/пункт списка/код/ячейка) — внутри текста,
      а не отдельной строкой под ним; на tool-chip не ставится. */
  function withStreamCaret(html, m, content) {
    if (!m.pending || !content || m.error) return html;
    const caret = '<span class="stream-caret" aria-hidden="true"></span>';
    const closers = ['</p>', '</h1>', '</h2>', '</h3>', '</h4>', '</h5>', '</h6>', '</li>', '</code>', '</td>', '</th>'];
    let at = -1;
    for (const c of closers) at = Math.max(at, html.lastIndexOf(c));
    return at > 0 ? html.slice(0, at) + caret + html.slice(at) : html;
  }

  /** Кэш готовых тел завершённых сообщений: renderAll перерисовывает ленту
      целиком, а markdown-парсинг каждого сообщения — самая дорогая часть. */

  function aiBodyHtml(m) {
    if (m.error) {
      return (
        '<div class="err-card"><b>Не удалось получить ответ</b>' +
        `${deps.escapeHtml(m.error)}` +
        (m.errorHint ? `<div class="err-hint">${deps.escapeHtml(m.errorHint)}</div>` : '') +
        '<button type="button" data-retry>Повторить</button></div>'
      );
    }
    const content = m._display !== undefined ? m._display : (m.content || '');
    const evs = (m.events || []).filter((e) => e && e.visible !== false && Number.isFinite(e.at) && e.at <= content.length);
    // Не кэшируем сообщения с tool-событиями: их html зависит от времени
    // (ev-in/anim-dice классы), кэш запекал бы анимации навсегда.
    // И не кэшируем огромные тела — ключ и значение держат копию текста.
    const cacheKey = (!m.pending && m._display === undefined && !evs.length && content.length < 20000)
      ? m.id + '\n' + content
      : null;
    if (cacheKey && aiHtmlCache.has(cacheKey)) return aiHtmlCache.get(cacheKey);
    const done = (html) => {
      if (cacheKey) {
        aiHtmlCache.set(cacheKey, html);
        if (aiHtmlCache.size > 250) aiHtmlCache.delete(aiHtmlCache.keys().next().value);
      }
      return html;
    };

    if (evs.length) {
      let out = '';
      let prev = 0;
      for (const ev of evs) {
        const at = Math.max(prev, Math.min(content.length, ev.at));
        if (at > prev) out += deps.renderMarkdown(content.slice(prev, at));
        const enter = !seenEvents.has(ev.id) && (ev.ts || 0) >= deps.bootTs;
        if (enter) {
          seenEvents.add(ev.id);
          if (seenEvents.size > 500) seenEvents.delete(seenEvents.values().next().value);
        }
        out += toolEventChip(ev, enter);
        prev = at;
      }
      if (prev < content.length) out += deps.renderMarkdown(content.slice(prev));
      if (!out) out = deps.renderMarkdown(content);
      if (m.pending && !m.content) out += '<div class="typing"><i></i><i></i><i></i></div>';
      return done(withStreamCaret(out, m, content));
    }

    if (!content && m.pending) return '<div class="typing"><i></i><i></i><i></i></div>';
    if (!content) return '';
    return done(withStreamCaret(deps.renderMarkdown(content), m, content));
  }

  /**
   * Инкрементальный рендер длинного стрима: префикс до последней двойной границы
   * блоков рендерится один раз и кэшируется на DOM-узле, каждый пейнт дорисовывает
   * только хвост. Полный markdown растущего текста на каждый кадр — O(n²) на длинных ответах.
   * Только для обычного (не reveal) стрима без tool-событий; иначе null — старый полный путь.
   */
  function incrementalAiHtml(body, m) {
    if (!m.pending || m._display !== undefined || !m.content || m.content.length < 3000) return null;
    if ((m.events || []).some((e) => e && e.visible !== false)) return null;
    const limit = Math.floor(m.content.length * 0.7);
    let boundary = -1;
    for (let i = limit; i > 0; i--) {
      if (m.content.startsWith('\n\n', i)) { boundary = i; break; }
    }
    if (boundary < 800) return null;
    const prefix = m.content.slice(0, boundary);
    if (((prefix.match(/```/g) || []).length % 2) !== 0) return null; // граница внутри кода — не режем
    const key = m.id + '|' + (m.vIndex || 0) + '|' + boundary + '|' + prefix.slice(0, 60) + '|' + prefix.slice(-60);
    if (body._incKey !== key || !body._incPrefixHtml) {
      body._incPrefixHtml = aiBodyHtml({ ...m, content: prefix, events: [], pending: false, _display: undefined, _smooth: undefined });
      body._incKey = key;
    }
    return body._incPrefixHtml
      + aiBodyHtml({ ...m, content: m.content.slice(boundary), events: [], pending: true, _display: undefined, _smooth: undefined });
  }

  return { reasoningHtml, toolEventInfo, toolEventChip, msgMenuHtml, aiBodyHtml, incrementalAiHtml, withStreamCaret };
}
