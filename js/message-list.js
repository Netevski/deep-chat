/**
 * Виртуализация ленты и скролл: окно сообщений, якоря позиции чтения,
 * кнопка «вниз», снапшоты скролла для перерисовок, скелетон загрузки.
 * Вынесено из js/app.js (1.36.0) дословно построчно; все внешние зависимости
 * приходят через deps фабрики — модуль не импортирует app.js и не создаёт циклов.
 * el/getCurrentChat читаются на каждый вызов, renderMessages вызывается лениво
 * (deps.renderMessages на момент вызова), поэтому фабрику можно создавать
 * до объявления renderMessages в app.js. Приватное состояние (окно, якоря,
 * счётчик кнопки «вниз», stickBottom, observer, skeletonTimer) живёт
 * в замыкании фабрики: один createMessageList() на приложение = прежнее поведение.
 */

export const VIRTUAL_MIN = 120;
export const VIRTUAL_WINDOW = 80;
export const VIRTUAL_BATCH = 60;
export const VIEW_MAX = 120; // верхняя граница числа DOM-узлов окна (и вверх, и вниз)

/** Дефолтный поиск узла по data-id (тот же приём, что byDataId в util.js;
    отдельным импортом не тянем util.js целиком — модулю нужен только этот хелпер). */
function defaultByDataId(root, id) {
  if (!root || typeof root.querySelector !== 'function') return null;
  try {
    const esc = (typeof window !== 'undefined' && window.CSS?.escape)
      ? CSS.escape(String(id))
      : String(id).replace(/["\\[\]]/g, '\\$&');
    return root.querySelector(`[data-id="${esc}"]`);
  } catch {
    return [...root.querySelectorAll('[data-id]')].find((n) => n.dataset.id === id) || null;
  }
}

/**
 * @param {object} deps
 * @param {{scroller: Element, messages: Element}} deps.el — DOM-узлы скролла и ленты из app.js
 * @param {() => (object|null)} deps.getCurrentChat — currentChat из app.js
 * @param {() => void} deps.renderMessages — ленивая обёртка: app.js передаёт () => renderMessages()
 * @param {(root: Element, id: string) => (Element|null)} [deps.byDataId] — по умолчанию внутренний, как в util.js
 * @returns {object} см. return в конце фабрики
 */
export function createMessageList(deps) {
  if (!deps || !deps.el || typeof deps.getCurrentChat !== 'function' || typeof deps.renderMessages !== 'function') {
    throw new Error('createMessageList: deps.el, deps.getCurrentChat, deps.renderMessages обязательны');
  }
  const el = deps.el;
  const currentChat = deps.getCurrentChat;
  const renderMessages = () => deps.renderMessages();
  const byDataId = typeof deps.byDataId === 'function' ? deps.byDataId : defaultByDataId;

  /* ------------------------------- рендеринг ------------------------------- */

  function scrollToBottom(smooth = false) {
    el.scroller.scrollTo({ top: el.scroller.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }

  /**
   * Снимок позиции чтения перед перерисовкой контента.
   * Стриминг НЕ следует за хвостом: где читал, там и остаёмся —
   * новый текст растёт ниже, кнопка «вниз» покажет, что есть что-то новое.
   */
  function captureScrollPos() {
    if (stickBottom) return { stick: true };
    const chat = currentChat();
    return {
      top: el.scroller.scrollTop,
      anchorId: chat && chat.messages.length > VIRTUAL_MIN ? firstVisibleMessageId() : null,
    };
  }

  /** Восстановление позиции после перерисовки (стриминг не должен дёргать чтение). */
  function restoreScrollPos(cap) {
    if (!cap) return;
    if (cap.stick) { scrollToBottom(false); return; }
    const node = cap.anchorId && byDataId(el.messages, cap.anchorId);
    if (node) {
      const sc = el.scroller;
      sc.scrollTop += node.getBoundingClientRect().top - sc.getBoundingClientRect().top - 8;
    } else {
      el.scroller.scrollTop = cap.top;
    }
  }

  function nearBottom() {
    const s = el.scroller;
    return s.scrollHeight - s.scrollTop - s.clientHeight < 140;
  }

  /* счётчик новых ответов на кнопке «вниз»: считаем завершённые сообщения ИИ,
     появившиеся, пока пользователь листает вверх */
  const downDoneIds = new Set();
  let downUnread = 0;
  let downChatId = null;
  /** Намерение «держи внизу» — ставится только кнопкой «вниз», сбрасывается ручным скроллом. */
  let stickBottom = false;
  function syncDownBtn() {
    const b = typeof document !== 'undefined' ? document.getElementById('btnDown') : null;
    if (!b) return;
    const atBottom = nearBottom();
    if (atBottom) downUnread = 0;
    b.hidden = atBottom;
    const c = document.getElementById('btnDownCount');
    if (c) {
      c.hidden = !(downUnread > 0);
      c.textContent = downUnread > 9 ? '9+' : String(downUnread);
    }
    b.setAttribute('aria-label', downUnread ? 'К последнему сообщению (' + downUnread + ' новых)' : 'К последнему сообщению');
  }

  function noteDoneMessage(m) {
    if (!m || m.role !== 'assistant' || m.pending || m.error || !m.content) return;
    if (downDoneIds.has(m.id)) return;
    downDoneIds.add(m.id);
    if (!nearBottom()) {
      downUnread++;
      syncDownBtn();
    }
  }

  /* Виртуализация ленты: в больших чатах рендерим окно сообщений;
     вверх оно расширяется кнопкой-сторожем при прокрутке. */
  let viewAnchorId = null;      // id первого сообщения в окне (null — нижнее окно)
  let viewAnchorIdx = 0;        // индекс якоря: запасной вариант, если сообщение удалили
  let viewChatId = null;
  let viewPendingAnchor = null; // якорь от openChat/boot (до первого рендера)
  let loadObs = null;
  let windowShifting = false;   // сдвиг окна вверх/вниз уже выполняется

  function lastAssistantId(msgs) {
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'assistant') return msgs[i].id;
    }
    return null;
  }

  function viewStartIndex(msgs) {
    if (!msgs || msgs.length <= VIRTUAL_MIN) return 0;
    // Окно НЕ сбрасываем при новом последнем сообщении: суффиксное окно
    // само подхватит хвост, а чтение вверх не должно терять позицию.
    // Явный сброс в нижнее окно делают отправка сообщения и смена чата.
    if (!viewAnchorId) {
      viewAnchorIdx = Math.max(0, msgs.length - VIRTUAL_WINDOW);
      return viewAnchorIdx;
    }
    let i = msgs.findIndex((m) => m.id === viewAnchorId);
    if (i < 0) {
      // якорное сообщение удалили — ближайший выживший индекс
      i = Math.min(Math.max(0, viewAnchorIdx), Math.max(0, msgs.length - VIRTUAL_WINDOW));
      viewAnchorId = msgs[i]?.id || null;
    }
    viewAnchorIdx = i;
    return i;
  }

  /** Явный переход к нижнему окну (своё сообщение отправлено). */
  function resetViewToBottom(msgs) {
    viewAnchorId = null;
    viewAnchorIdx = msgs ? Math.max(0, msgs.length - VIRTUAL_WINDOW) : 0;
  }

  /** Чистка якорей после удаления/отката сообщений. */
  function scrubAnchors(chat) {
    if (!chat || !Array.isArray(chat.messages)) return;
    if (chat.scrollAnchorId && !chat.messages.some((m) => m.id === chat.scrollAnchorId)) {
      chat.scrollAnchorId = undefined;
    }
    if (viewAnchorId && currentChat() === chat && !chat.messages.some((m) => m.id === viewAnchorId)) {
      const i = Math.min(Math.max(0, viewAnchorIdx), Math.max(0, chat.messages.length - 1));
      viewAnchorId = chat.messages[i]?.id || null;
      viewAnchorIdx = i;
    }
  }

  /** Окно восстановления позиции для чата: якорь − 40 сообщений контекста. */
  function pendingAnchorFor(chat) {
    if (!chat || !Array.isArray(chat.messages) || chat.messages.length <= VIRTUAL_MIN || !chat.scrollAnchorId) return null;
    const ai = chat.messages.findIndex((m) => m.id === chat.scrollAnchorId);
    return ai >= 0 ? chat.messages[Math.max(0, ai - 40)].id : null;
  }

  /**
   * Повторные замеры после кадров: content-visibility уточняет высоты
   * пропущенных элементов постепенно, один замер врёт на сотни пикселей.
   * Корректируем, пока узел не встанет на место (или пользователь не
   * проскроллит сам — тогда не мешаем).
   */
  function stabilizeScroll(node, chat, relTop) {
    const sc = el.scroller;
    let expected = sc.scrollTop;
    let tries = 0;
    const step = () => {
      if (!node.isConnected || currentChat() !== chat) return;
      if (Math.abs(sc.scrollTop - expected) > 24) return;
      const delta = (node.getBoundingClientRect().top - sc.getBoundingClientRect().top) - relTop;
      if (Math.abs(delta) <= 1) return;
      sc.scrollTop += delta;
      expected = sc.scrollTop;
      if (++tries < 10) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function ensureMessageRendered(id) {
    const chat = currentChat();
    if (!chat || !Array.isArray(chat.messages)) return;
    const msgs = chat.messages;
    if (msgs.length <= VIRTUAL_MIN) return;
    const idx = msgs.findIndex((m) => m.id === id);
    if (idx < 0) return;
    const startNow = viewStartIndex(msgs);
    if (idx < startNow || idx >= startNow + VIEW_MAX) {
      // вне окна в любую сторону: окно вокруг цели (цель — ближе к концу сдвига)
      viewAnchorIdx = Math.min(Math.max(0, idx - 40), Math.max(0, msgs.length - VIEW_MAX));
      viewAnchorId = msgs[viewAnchorIdx].id;
      renderMessages();
    }
  }

  /**
   * Сдвиг окна рендера с сохранением позиции чтения: запоминаем первое
   * видимое сообщение и его смещение, перерисовываем окно от нового якоря
   * и возвращаем сообщение на то же место (плюс замер после кадра ниже).
   */
  function shiftWindow(newStart) {
    const chat = currentChat();
    if (!chat || !Array.isArray(chat.messages)) return;
    const msgs = chat.messages;
    const start = viewStartIndex(msgs);
    const firstVisId = firstVisibleMessageId();
    const beforeNode = (firstVisId && byDataId(el.messages, firstVisId)) || byDataId(el.messages, msgs[start]?.id);
    const rel0 = beforeNode ? beforeNode.getBoundingClientRect().top - el.scroller.getBoundingClientRect().top : 8;
    const beforeId = beforeNode?.dataset.id || null;

    viewAnchorIdx = newStart;
    viewAnchorId = msgs[newStart]?.id || null;
    renderMessages();

    const sc = el.scroller;
    const node = (beforeId && byDataId(el.messages, beforeId)) || byDataId(el.messages, msgs[start]?.id);
    if (node) {
      const target = beforeId && node.dataset.id === beforeId ? rel0 : 8;
      sc.scrollTop += (node.getBoundingClientRect().top - sc.getBoundingClientRect().top) - target;
      stabilizeScroll(node, chat, target);
    } else if (newStart + VIEW_MAX >= msgs.length) {
      scrollToBottom(false);
    }
  }

  function loadEarlierMessages() {
    if (windowShifting) return;
    const chat = currentChat();
    if (!chat || !Array.isArray(chat.messages)) return;
    const msgs = chat.messages;
    const start = viewStartIndex(msgs);
    if (start <= 0) return;
    windowShifting = true;
    shiftWindow(Math.max(0, start - VIRTUAL_BATCH));
    requestAnimationFrame(() => { windowShifting = false; });
  }

  function loadLaterMessages() {
    if (windowShifting) return;
    const chat = currentChat();
    if (!chat || !Array.isArray(chat.messages)) return;
    const msgs = chat.messages;
    const start = viewStartIndex(msgs);
    if (Math.min(msgs.length, start + VIEW_MAX) >= msgs.length) return;
    windowShifting = true;
    shiftWindow(Math.min(Math.max(0, msgs.length - VIRTUAL_WINDOW), start + VIRTUAL_BATCH));
    requestAnimationFrame(() => { windowShifting = false; });
  }

  function armLoadEarlierObserver() {
    loadObs?.disconnect();
    loadObs = null;
    const sent = typeof document !== 'undefined' ? document.getElementById('btnLoadEarlier') : null;
    if (!sent || typeof window === 'undefined' || !('IntersectionObserver' in window)) return;
    loadObs = new IntersectionObserver((entries) => {
      if (!windowShifting && entries.some((e) => e.isIntersecting)) loadEarlierMessages();
    }, { root: el.scroller, rootMargin: '600px 0px' });
    loadObs.observe(sent);
  }

  /** Снятие observer'а загрузки ранних сообщений (renderMessages в app.js). */
  function disarmLoadEarlierObserver() {
    loadObs?.disconnect();
    loadObs = null;
  }

  function firstVisibleMessageId() {
    const sc = el.scroller;
    if (!sc) return null;
    const top = sc.getBoundingClientRect().top + 4;
    const nodes = el.messages.querySelectorAll('.msg');
    let lo = 0;
    let hi = nodes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (nodes[mid].getBoundingClientRect().bottom > top) hi = mid;
      else lo = mid + 1;
    }
    return lo < nodes.length ? (nodes[lo].dataset.id || null) : null;
  }

  function restoreAnchorScroll(chat) {
    if (!chat || !Array.isArray(chat.messages) || chat.messages.length <= VIRTUAL_MIN || !chat.scrollAnchorId) return false;
    const node = byDataId(el.messages, chat.scrollAnchorId);
    if (!node) return false;
    const sc = el.scroller;
    const adj = () => { sc.scrollTop += node.getBoundingClientRect().top - sc.getBoundingClientRect().top - 8; };
    adj();
    // высоты после кадра уточняются (шрифты, картинки) — замеряем ещё раз
    stabilizeScroll(node, chat, 8);
    return true;
  }

  /* разделитель «вы читали до сюда» при возвращении к прежней позиции */
  function placeReadDivider(chat) {
    // Большие чаты: позиция задана якорем-сообщением, а не пикселем
    if (chat && Array.isArray(chat.messages) && chat.messages.length > VIRTUAL_MIN && chat.scrollAnchorId) {
      const idx = chat.messages.findIndex((m) => m.id === chat.scrollAnchorId);
      if (idx >= 0 && idx < chat.messages.length - 2) {
        const node = byDataId(el.messages, chat.scrollAnchorId);
        if (node) {
          const div = document.createElement('div');
          div.className = 'read-divider';
          div.setAttribute('aria-hidden', 'true');
          div.textContent = 'вы читали до сюда';
          // разделитель вставляется перед якорем и сдвигает его вниз —
          // компенсируем скролл, иначе позиция «прочтения» уезжает
          const scrollerEl = el.scroller;
          const top0 = node.getBoundingClientRect().top;
          node.before(div);
          if (scrollerEl) scrollerEl.scrollTop += node.getBoundingClientRect().top - top0;
          return;
        }
      }
    }
    const saved = chat?.scrollTop;
    if (!Number.isFinite(saved) || saved <= 40) return;
    const sc = el.scroller;
    if (!sc || sc.scrollHeight - sc.clientHeight - saved < 60) return;
    const sRect = sc.getBoundingClientRect();
    const node = [...el.messages.querySelectorAll('.msg')].find((n) => n.getBoundingClientRect().top - sRect.top + sc.scrollTop >= saved - 2);
    if (!node) return;
    const div = document.createElement('div');
    div.className = 'read-divider';
    div.setAttribute('aria-hidden', 'true');
    div.textContent = 'вы читали до сюда';
    node.before(div);
    sc.scrollTop = saved;
  }

  /* ------------------------------- скелетон ------------------------------- */

  function skeletonHtml(count = 3) {
    return Array.from({ length: count }).map(() =>
      '<div class="skel-msg"><span class="skel-avatar"></span><div class="skel-lines">'
      + '<span class="skel-line w70"></span><span class="skel-line"></span><span class="skel-line w50"></span>'
      + '</div></div>').join('');
  }

  let skeletonTimer = null;

  function showSkeletonIfSlow() {
    clearTimeout(skeletonTimer);
    skeletonTimer = setTimeout(() => {
      const box = el.messages;
      if (!box || box.children.length) return;
      box.innerHTML = skeletonHtml(3);
      box.dataset.skeleton = '1';
    }, 120);
  }

  function hideSkeleton() {
    clearTimeout(skeletonTimer);
    const box = el.messages;
    if (box && box.dataset.skeleton) {
      box.innerHTML = '';
      delete box.dataset.skeleton;
    }
  }

  /* --------------------- внешние мутации состояния --------------------- */

  /** Якорь окна до первого рендера (openChat/boot в app.js вместо прямого присваивания). */
  function setPendingAnchor(idOrNull) {
    viewPendingAnchor = idOrNull;
  }

  /** Намерение «держи внизу» (клик btnDown в app.js). */
  function stickToBottom() {
    stickBottom = true;
  }

  /** Сброс намерения «держи внизу» (wheel/touchstart в app.js). */
  function clearStickBottom() {
    stickBottom = false;
  }

  /**
   * Фрагмент renderMessages (app.js) при смене/обновлении текущего чата:
   * сброс счётчика кнопки «вниз» и окна при смене чата (потребляет pending-якорь),
   * учёт завершённых сообщений, фиксация якоря окна. Возвращает start —
   * индекс начала окна для дальнейшего рендера.
   */
  function onChatRendered(chat, msgs) {
    const chatId = chat?.id || null;
    if (chatId !== downChatId) {
      downChatId = chatId;
      downDoneIds.clear();
      downUnread = 0;
      msgs.forEach((m) => { if (m.role === 'assistant' && !m.pending && !m.error && m.content) downDoneIds.add(m.id); });
      syncDownBtn();
    }
    if (chatId !== viewChatId) {
      viewChatId = chatId;
      viewAnchorId = viewPendingAnchor;
      viewPendingAnchor = null;
    }
    msgs.forEach((m) => noteDoneMessage(m));
    const start = chat ? viewStartIndex(msgs) : 0;
    if (msgs.length > VIRTUAL_MIN && start < msgs.length) {
      viewAnchorId = msgs[start]?.id || null;
      viewAnchorIdx = start;
    }
    return start;
  }

  return {
    scrollToBottom, captureScrollPos, restoreScrollPos, nearBottom, syncDownBtn, noteDoneMessage,
    lastAssistantId,
    viewStartIndex, resetViewToBottom, scrubAnchors, pendingAnchorFor, stabilizeScroll,
    ensureMessageRendered, shiftWindow, loadEarlierMessages, loadLaterMessages,
    armLoadEarlierObserver, disarmLoadEarlierObserver, firstVisibleMessageId,
    restoreAnchorScroll, placeReadDivider,
    skeletonHtml, showSkeletonIfSlow, hideSkeleton,
    setPendingAnchor, stickToBottom, clearStickBottom, onChatRendered,
    get viewPendingAnchor() { return viewPendingAnchor; },
    get stickBottom() { return stickBottom; },
    get downUnread() { return downUnread; },
    get downChatId() { return downChatId; },
  };
}
