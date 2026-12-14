import {
  loadSettings, saveSettings, saveCurrent, loadCurrent, DEFAULT_SETTINGS,
  initChats, saveChats, removeChat, clearChats, getTombstones,
  ensurePersistent, storageInfo, storageMode, formatBytes, getMeta, setMeta, uid, normalize,
} from './store.js';
import { streamChat, checkConnection, calcCost, formatCost } from './api.js';
import { parseShareParams } from './share.js';
import { mergeHistory, encryptSnapshot, decryptSnapshot, normalizeSyncUrl, getSyncMeta, getSnapshot, putSnapshot } from './sync.js';
import { renderMarkdown, renderUserMarkup } from './markdown.js';
import { $, $$, cssEsc, byDataId, clamp, escapeHtml, timeLabel, fileToDataUrl, tableToMarkdown, tableToCsv, copyText, download, safeName, dateStamp, hexToRgba } from './util.js';
import { ico, emptyArt } from './icons.js';
import { toast, uiConfirm, uiPrompt } from './dialog.js';
import { buildPayload, estimateTokens, toolsTokens, MSG_OVERHEAD } from './context.js';
// desk-ui.js / inv-ui.js / graph-rel.js грузятся лениво при первом открытии стола
// (loadDeskModules ниже) — они не нужны для первого экрана чата.
import {
  normalizeDesk, defaultDesk, buildDeskContext, toolDefinitions, runToolCall, safeParseArgs,
  queuePending, snapshotArea, restoreArea, pushJournal, describeOp, opArea, safeColor,
  assistantEnabled, buildAssistantPayload, ASSISTANT_PRESETS, LORE_CATEGORIES,
  rollInt, rollDice, pickRandom, parseDice,
  parseCharacterCard, characterFromCard, parseTableText,
} from './desk.js';
import {
  ASK_TOOL_NAME, askToolSchema, normalizeQuestions, askCardHtml, askSummaryHtml, askSignature,
  askToolResult, collectAnswers,
} from './ask.js';

/* ------------------------------- helpers ------------------------------- */
const APP_VERSION = '1.35.0';
const BOOT_TS = Date.now();
const dicePlayed = new Map();
/** Экранирование для подстановки id в селекторы: битый id не должен ронять querySelector */

const el = {
  scroller: $('#scroller'),
  welcome: $('#welcome'),
  messages: $('#messages'),
  minimap: $('#minimap'),
  statusChips: $('#statusChips'),
  chips: $('#chips'),
  input: $('#input'),
  btnSend: $('#btnSend'),
  btnStop: $('#btnStop'),
  btnThink: $('#btnThink'),
  btnNew: $('#btnNew'),
  btnNewDrawer: $('#btnNewDrawer'),
  btnDrawer: $('#btnDrawer'),
  btnModel: $('#btnModel'),
  modelName: $('#modelName'),
  drawer: $('#drawer'),
  chatList: $('#chatList'),
  search: $('#search'),
  btnSettings: $('#btnSettings'),
  settings: $('#settings'),
  chatMenu: $('#chatMenu'),
  menuTitle: $('#menuTitle'),
  toast: $('#toast'),
  backupNote: $('#backupNote'),
  backupText: $('#backupText'),
};

const TOOL_GUIDE_DEFAULTS = {
  lore: 'Лорбук — канон мира. Добавляй устойчивые факты (места, фракции, правила, важные предметы) через add_lore. Не дублируй записи: если факт изменился — обнови существующую. Удаляй только то, что устарело или ошибочно.',
  notes: 'Записки автора — прямые пожелания пользователя к стилю и сюжету. Соблюдай их, но не цитируй в тексте. Добавляй новые записки только по явной просьбе.',
  inv: 'Инвентарь: вес указывается за одну единицу. Деньги меняй только money_change (delta), не создавай предмет «монеты». Предметы добавляй inv_change с описанием и ТТХ, если они важны. Не выдавай герою предметы без основания в сюжете.',
  map: 'Карта мира: создавай локации через add_location, связи — link_locations, переход — move_to. Не телепортируй персонажа без пути. Учитывай, что путь должен существовать.',
  quests: 'Квесты: добавляй цели через quest_add, закрывай через quest_done по точному названию. Не придумывай квесты, которые противоречат истории.',
  world: 'Мир: дата, время суток и погода задаются world_set. Учитывай их в описаниях и не меняй без причины.',
  char: 'Персонажи: добавляй новых через character_add, обновляй через character_update. Связи между существующими персонажами добавляй через relation_add (from и to — точные имена, label — характер связи). Держи характер и голос персонажа последовательным; не убивай и не меняй персонажа без основания.',
  dice: 'Случайность: любые проверки, атаки и неопределённые исходы решай ТОЛЬКО через roll_dice или pick_random. Результат броска — канон, не переигрывай его.',
  conceal: 'Скрытие: сущности с пометкой «скрыто от игрока» не видны пользователю в режиме погружения. Скрывай то, что герой ещё не должен знать, и открывай, когда тайна раскрывается.',
};

const TOOL_GUIDE_TITLES = {
  lore: 'Лорбук', notes: 'Записки', inv: 'Инвентарь', map: 'Карта мира',
  quests: 'Квесты', world: 'Мир', char: 'Персонажи', dice: 'Кубики', conceal: 'Скрытие',
};

function buildToolGuide() {
  if (settings.toolGuides?.enabled === false) return '';
  const parts = [];
  for (const [key, def] of Object.entries(TOOL_GUIDE_DEFAULTS)) {
    if (key === 'conceal') {
      if (!settings.conceal) continue;
    } else if (!toolVisible(key)) continue;
    const custom = settings.toolPrompts?.[key];
    const hasCustom = custom !== undefined && custom !== null;
    const text = hasCustom ? custom : def;
    if (String(text).trim()) parts.push('[' + key + ']\n' + String(text).trim());
  }
  return parts.length ? '[ИНСТРУКЦИИ ПО СИСТЕМАМ]\n' + parts.join('\n\n') : '';
}

const THEME_COLORS = {
  dark: '#0b0d14', oled: '#000000', light: '#f2f5fb', sepia: '#f6ebd4',
  midnight: '#060a18', forest: '#06120c', crimson: '#15070b',
};

const PROMPT_PRESETS = {
  story: 'Ты — опытный рассказчик. Пишешь живую художественную прозу на русском: конкретные детали, ритм, диалоги, никаких канцеляризмов. Держишь единый голос персонажей и не пересказываешь уже написанное. Объём — по запросу, без воды.',
  screen: 'Ты — сценарист. Пишешь сцены в формате: место и время, действие, реплики. Каждая сцена двигает конфликт. Предлагай 2–3 варианта развития, если это уместно. Без закадровых объяснений.',
  rp: 'Ты — ведущий текстовой ролевой игры. Ведёшь мир, описываешь локации и последствия решений игрока. В конце хода даёшь 2–4 варианта действий и короткий вопрос «что делаешь?». Не играешь за игрока, не описываешь его мысли и речь. Соблюдаешь правила мира и помнишь детали.',
  char: 'Ты — персонаж этой истории. Отвечаешь от первого лица, только своими словами и действиями, в своём характере и манере речи. Не описываешь мысли других персонажей и не выходишь из роли. Если чего-то не знаешь — не знаешь и по сюжету.',
  editor: 'Ты — литературный редактор. Указываешь на слабые места: провисания темпа, штампы, нелогичности, «сказал» вместо действия. Предлагаешь конкретные правки и показываешь переписанный фрагмент. Сохраняешь авторский голос.',
};

const settings0 = loadSettings();
let settings = settings0;
let chats = [];
let currentId = loadCurrent();
let busy = false;
let abort = null;
let menuChatId = null;
const expandedFolders = new Set();
let deferredPrompt = null;

const trimWarned = new Set();
// флаги рантайма не должны попадать в сохраняемый чат
const summarizingChats = new Set();
const isTouch = matchMedia('(hover: none)').matches;

/** Столы нормализуются лениво: при старте — только текущий чат, остальные при первом открытии. */
const normDesks = new WeakSet();
function ensureDeskNormalized(chat) {
  if (!chat) return;
  if (!chat.desk) { chat.desk = defaultDesk(); normDesks.add(chat.desk); return; }
  if (!normDesks.has(chat.desk)) {
    try { chat.desk = normalizeDesk(chat.desk); }
    catch (e) { console.warn('desk normalize failed for chat', chat.id, e); chat.desk = defaultDesk(); }
    normDesks.add(chat.desk);
  }
}

function currentChat() {
  return chats.find((c) => c.id === currentId) || null;
}

function activeModel() {
  return settings.deepThink ? 'deepseek-reasoner' : settings.model || 'deepseek-chat';
}



/** Операции над сообщениями/данными во время генерации запрещены:
    runCompletion пишет в объект чата, и правки под ним теряют ответ. */
function guardBusy() {
  if (!busy) return false;
  toast('Дождитесь окончания ответа');
  return true;
}

/* -------------------------------- тема -------------------------------- */

let audioCtx = null;
function beep(freq = 520, dur = 0.09, type = 'sine') {
  if (settings.ui?.sound !== true) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.08, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + dur);
    if (navigator.vibrate && navigator.userActivation?.isActive) navigator.vibrate(18);
  } catch { /* без звука */ }
}

function setBookMode(on) {
  settings = { ...settings, ui: { ...settings.ui, bookMode: !!on } };
  saveSettings(settings);
  applyReading();
  renderAll();
  if (on) toast('Режим книги включён. Выход — кнопка справа сверху или Esc.', 4000);
}

function applyReading() {
  const root = document.documentElement;
  const font = ['system', 'serif', 'mono'].includes(settings.font) ? settings.font : 'system';
  root.dataset.font = font;
  root.style.setProperty('--fs', (Number(settings.fontSize) || 15) + 'px');
  root.style.setProperty('--lh', String(settings.lineHeight || 1.6));
  const ui = settings.ui || {};
  root.classList.toggle('density-compact', ui.density === 'compact');
  root.classList.toggle('density-roomy', ui.density === 'roomy');
  root.classList.toggle('bubble-flat', ui.bubbleStyle === 'flat');
  root.classList.toggle('bubble-cards', ui.bubbleStyle === 'cards');
  root.classList.toggle('bubble-minimal', ui.bubbleStyle === 'minimal');
  root.classList.toggle('book-mode', ui.bookMode === true);
  root.dataset.bgIntensity = ui.bgIntensity || 'low';
  const exitBook = document.getElementById('btnExitBook');
  if (exitBook) exitBook.hidden = ui.bookMode !== true;
  root.dataset.bgPattern = ui.bgPattern || 'waves';
  root.dataset.bgAnim = ui.bgAnim === false ? 'off' : 'on';
}

function applyAccent() {
  const root = document.documentElement;
  let val = String(settings.accent || '').trim();
  // эксперимент: акцент следует за цветом текущей локации в погружении
  if (settings.ui?.locAccent === true) {
    const dsk = currentChat()?.desk;
    const nd = dsk?.map?.nodes?.find((n) => n.id === dsk.map.current);
    const col = (nd && !(dsk.concealEnabled && dsk.mode === 'immersion' && nd.hidden)) ? nd.color : '';
    if (col) val = String(col);
  }
  if (/^#?[0-9a-f]{6}$/i.test(val)) {
    const hex = val.startsWith('#') ? val : '#' + val;
    root.style.setProperty('--accent', hex);
    root.style.setProperty('--accent-glow', hexToRgba(hex, 0.22));
  } else {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--accent-glow');
  }
}

function applyTheme(theme, { save = false } = {}) {
  const t = THEME_COLORS[theme] ? theme : 'dark';
  const apply = () => { document.documentElement.dataset.theme = t; };
  if (save && settings.ui?.viewTransitions !== false && document.startViewTransition) {
    document.startViewTransition(apply);
  } else {
    apply();
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_COLORS[t]);
  const sbMeta = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
  if (sbMeta) sbMeta.setAttribute('content', (t === 'light' || t === 'sepia') ? 'default' : 'black-translucent');
  $$('.theme-opt').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.theme === t)));
  if (save) {
    settings.theme = t;
    saveSettings(settings);
  }
}

/* жанровые пресеты: тема + акцент + узор фона (+ шрифт) одним нажатием */
const GENRE_PRESETS = {
  fantasy: { label: 'Фэнтези', theme: 'sepia', accent: '#b07d2b', pattern: 'stars', font: 'serif' },
  cyberpunk: { label: 'Киберпанк', theme: 'midnight', accent: '#22d3ee', pattern: 'particles', font: 'system' },
  horror: { label: 'Хоррор', theme: 'crimson', accent: '#991b1b', pattern: 'waves', font: 'serif', intensity: 'low' },
  nature: { label: 'Лес', theme: 'forest', accent: '#34d399', pattern: 'waves', font: 'system' },
};

function currentGenrePreset() {
  const theme = settings.theme || 'dark';
  const accent = String(settings.accent || '').toLowerCase();
  const pattern = settings.ui?.bgPattern || 'waves';
  const font = settings.font || 'system';
  for (const [name, p] of Object.entries(GENRE_PRESETS)) {
    if (p.theme === theme && p.accent.toLowerCase() === accent && p.pattern === pattern && p.font === font) return name;
  }
  return null;
}

function markGenrePresets() {
  const cur = currentGenrePreset();
  $$('.preset-btn').forEach((b) => {
    const on = b.dataset.preset === cur;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

function applyGenrePreset(name) {
  const p = GENRE_PRESETS[name];
  if (!p) return;
  settings = {
    ...settings, theme: p.theme, accent: p.accent, font: p.font,
    ui: { ...settings.ui, bgPattern: p.pattern, bgIntensity: p.intensity || settings.ui?.bgIntensity || 'low' },
  };
  saveSettings(settings);
  applyTheme(p.theme);
  applyAccent();
  applyReading();
  fillSettingsForm();
  toast('Пресет «' + p.label + '» применён');
}

/* ------------------------------ сохранение ------------------------------ */

let saveFlashAt = 0;
function flashSave(kind) {
  const el = document.getElementById('saveState');
  if (!el) return;
  const now = Date.now();
  if (kind === 'ok' && el._kind === 'ok' && now - saveFlashAt < 4000) return;
  saveFlashAt = now;
  el._kind = kind;
  el.textContent = kind === 'ok' ? '✓ сохранено' : '! ошибка';
  el.className = 'save-state' + (kind === 'err' ? ' err' : '');
  void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.className = 'save-state'; }, kind === 'err' ? 4000 : 1400);
}

let storageWarned = false;
function saveChat(chat) {
  if (!chat) return;
  // Фоновые пути (конспект, досье, помощник) могли завершиться после удаления
  // чата: запись вернула бы его в IndexedDB и он «воскрес» при следующем запуске.
  if (!chats.some((x) => x.id === chat.id)) return;
  saveChats(chats, chat)
    .then((ok) => {
      if (ok === false) {
        flashSave('err');
        toast('Не удалось сохранить: хранилище переполнено. Скачайте резервную копию!', 6000);
        return;
      }
      flashSave('ok');
      if (storageWarned && storageMode() === 'idb') {
        storageWarned = false;
        renderChatList();
        refreshStorage();
        toast('Хранилище восстановлено. История чатов объединена.');
      }
      scheduleSyncPush();
      // Тихая деградация в store.js (IDB -> localStorage) должна быть видна:
      // у localStorage лимит ~5 МБ, длинные истории начнут теряться молча.
      if (storageMode() === 'local' && !storageWarned) {
        storageWarned = true;
        toast('IndexedDB недоступен: данные пишутся в localStorage (лимит ~5 МБ). Сделайте резервную копию!', 7000);
      }
    })
    .catch((e) => { console.warn('save failed', e); flashSave('err'); });
}

function persist(chat = currentChat()) {
  saveCurrent(currentId);
  saveChat(chat);
}

let draftTimer = null;
function saveDraftSoon() {
  const chat = currentChat();
  if (!chat) return;
  const id = chat.id;
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    // пока таймер тикал, пользователь мог переключить чат — тогда черновик
    // уже сохранён в openChat, а el.input содержит текст другого чата
    const target = chats.find((x) => x.id === id);
    if (!target || currentId !== id) return;
    target.draft = el.input.value;
    saveChat(target);
  }, 500);
}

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
  const b = document.getElementById('btnDown');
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

/* разделитель «вы читали до сюда» при возвращении к прежней позиции */
/* Виртуализация ленты: в больших чатах рендерим окно сообщений;
   вверх оно расширяется кнопкой-сторожем при прокрутке. */
const VIRTUAL_MIN = 120;
const VIRTUAL_WINDOW = 80;
const VIRTUAL_BATCH = 60;
const VIEW_MAX = 120; // верхняя граница числа DOM-узлов окна (и вверх, и вниз)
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
  const sent = document.getElementById('btnLoadEarlier');
  if (!sent || !('IntersectionObserver' in window)) return;
  loadObs = new IntersectionObserver((entries) => {
    if (!windowShifting && entries.some((e) => e.isIntersecting)) loadEarlierMessages();
  }, { root: el.scroller, rootMargin: '600px 0px' });
  loadObs.observe(sent);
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
    `<div class="reasoning-body">${renderMarkdown(m.reasoning).replace(/^<div class="md">|<\/div>$/g, '')}</div>` +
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
    relation_add: ['🔗', describeOp({ kind: 'relation_add', args: a })],
    relation_delete: ['🔗', describeOp({ kind: 'relation_delete', args: a })],
    location_delete: ['🗺️', 'Локация: удалить ' + (a.name || '')],
    hide_entity: ['🙈', 'Скрыть: ' + (a.name || a.from || '')],
    reveal_entity: ['👁', 'Открыть: ' + (a.name || a.from || '')],
    [ASK_TOOL_NAME]: ['❓', 'Опросник'],
  };
  const [icon, label] = map[ev.name] || ['🛠️', ev.name];
  return { icon, label, detail, failed, pending };
}

const seenEvents = new Set();

function toolEventChip(ev, enter) {
  const info = toolEventInfo(ev);
  let fresh = false;
  if (ev.name === 'roll_dice' && (ev.ts || 0) >= BOOT_TS) {
    const now = Date.now();
    const until = dicePlayed.get(ev.id);
    if (until === undefined) {
      dicePlayed.set(ev.id, now + 1600); fresh = true;
      if (dicePlayed.size > 500) dicePlayed.delete(dicePlayed.keys().next().value);
    }
    else if (now < until) fresh = true;
  }
  const anim = fresh ? ' anim-dice' : '';
  const enterCls = enter ? ' ev-in' : '';
  return '<div class="tool-ev' + (info.failed ? ' failed' : '') + (info.pending ? ' pending' : '') + (ev.name === 'roll_dice' ? ' dice' : '') + anim + enterCls + '">'
    + '<span class="ev-icon">' + info.icon + '</span>'
    + '<span class="ev-label">' + escapeHtml(info.label) + '</span>'
    + (info.detail ? '<span class="ev-detail">' + escapeHtml(String(info.detail)) + '</span>' : '')
    + '</div>';
}

function msgMenuHtml(m, isLast) {
  const total = (m.versions && m.versions.length) || 1;
  const cur = Math.min(total, (m.vIndex || 0) + 1);
  return `<div class="msg-menu" data-last="${isLast ? '1' : '0'}">
    <button class="mm-btn" type="button" data-vprev="${m.id}" title="Предыдущий ответ" ${total < 2 ? 'disabled' : ''}>‹</button>
    <span class="mm-count">${cur} / ${total}</span>
    <button class="mm-btn" type="button" data-vnext="${m.id}" title="Следующий ответ" ${total < 2 ? 'disabled' : ''}>›</button>
    ${settings.ui?.versionDiff === true && total > 1 ? `<button class="mm-btn" type="button" data-vdiff="${m.id}" title="Сравнить версии">⇄</button>` : ''}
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
const aiHtmlCache = new Map();

function aiBodyHtml(m) {
  if (m.error) {
    return (
      '<div class="err-card"><b>Не удалось получить ответ</b>' +
      `${escapeHtml(m.error)}` +
      (m.errorHint ? `<div class="err-hint">${escapeHtml(m.errorHint)}</div>` : '') +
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
      if (at > prev) out += renderMarkdown(content.slice(prev, at));
      const enter = !seenEvents.has(ev.id) && (ev.ts || 0) >= BOOT_TS;
      if (enter) {
        seenEvents.add(ev.id);
        if (seenEvents.size > 500) seenEvents.delete(seenEvents.values().next().value);
      }
      out += toolEventChip(ev, enter);
      prev = at;
    }
    if (prev < content.length) out += renderMarkdown(content.slice(prev));
    if (!out) out = renderMarkdown(content);
    if (m.pending && !m.content) out += '<div class="typing"><i></i><i></i><i></i></div>';
    return done(withStreamCaret(out, m, content));
  }

  if (!content && m.pending) return '<div class="typing"><i></i><i></i><i></i></div>';
  if (!content) return '';
  return done(withStreamCaret(renderMarkdown(content), m, content));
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

const expandedMsgs = new Set();
const seenMessages = new Set();
const COLLAPSE_LIMIT = 1600;

function messageNode(m, isLast) {
  const node = document.createElement('div');
  node.dataset.id = m.id;

  if (m.role === 'user') {
    node.className = 'msg msg-user';
    if (!seenMessages.has(m.id)) {
      seenMessages.add(m.id);
      if ((m.ts || 0) >= BOOT_TS) node.classList.add('user-in');
    }
    const b = document.createElement('div');
    b.className = 'bubble';
    if (m.color) b.style.color = m.color;
    b.innerHTML = renderUserMarkup(m.content);
    if (settings.ui?.msgAvatars !== false) {
      const row = document.createElement('div');
      row.className = 'msg-row';
      const av = document.createElement('span');
      av.className = 'msg-avatar user';
      av.textContent = 'Я';
      row.appendChild(av);
      row.appendChild(b);
      node.appendChild(row);
    } else {
      node.appendChild(b);
    }
    return node;
  }

  node.className = 'msg msg-ai';
  if (settings.ui?.msgAvatars !== false) node.classList.add('with-avatar');
  if (!seenMessages.has(m.id)) { node.classList.add('anim-in'); seenMessages.add(m.id); }
  if (m.color) node.style.color = m.color;
  const head = document.createElement('div');
  head.className = 'ai-head';
  head.innerHTML = (settings.ui?.msgAvatars !== false ? '<span class="msg-avatar ai">✦</span>' : '<span class="dot"></span>') + '<span>Deep Chat</span>';
  node.appendChild(head);

  if (m.reasoning) node.insertAdjacentHTML('beforeend', reasoningHtml(m));

  const body = document.createElement('div');
  body.className = 'ai-body';
  body.innerHTML = aiBodyHtml(m);
  if (!m.pending) processEntityLinks(body);
  body._lastHtml = body.innerHTML;
  node.appendChild(body);
  paintAsk(node, m);


  const long = !m.pending && !m.error && !askWaiters.has(m.ask?.id) && (m.content || '').length > COLLAPSE_LIMIT;
  if (long) {
    const open = expandedMsgs.has(m.id);
    if (!open) node.classList.add('collapsed');
    const more = document.createElement('button');
    more.className = 'more-btn';
    more.dataset.more = m.id;
    more.textContent = open ? 'Свернуть' : 'Показать полностью';
    node.appendChild(more);
  }

  if (settings.ui?.journal !== false && m.events && m.events.length && !m.pending) {
    const info = m.events.map((ev) => toolEventInfo(ev));
    const sum = document.createElement('div');
    sum.className = 'turn-sum';
    sum.innerHTML = info.map((i) => '<span class="tsum">' + i.icon + ' ' + escapeHtml(i.label) + (i.detail ? ': ' + escapeHtml(String(i.detail)) : '') + '</span>').join('')
      + '<button class="mini-btn" data-journal-open="1">Журнал</button>';
    node.appendChild(sum);
  }

  if (!m.pending && m.content && !m.error) {
    const wrap = document.createElement('div');
    wrap.innerHTML = msgMenuHtml(m, isLast);
    node.appendChild(wrap.firstElementChild);
  }

  return node;
}

function pendingCardsHtml(desk) {
  if (!desk?.pending?.length) return '';
  return desk.pending
    .map((p) => (
      `<div class="pending-card" data-pid="${escapeHtml(p.id)}">` +
      '<div class="pc-title">ИИ просит разрешение</div>' +
      `<div class="pc-body">${escapeHtml(p.summary || describeOp(p))}</div>` +
      '<div class="pending-actions">' +
      `<button type="button" class="ok" data-paccept="${escapeHtml(p.id)}">Принять</button>` +
      `<button type="button" data-preject="${escapeHtml(p.id)}">Отклонить</button>` +
      '</div></div>'
    ))
    .join('');
}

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

function renderMessages() {
  hideSkeleton();
  const chat = currentChat();
  const msgs = chat ? chat.messages : [];
  el.welcome.hidden = msgs.length > 0;
  captureAskState(el.messages.querySelector('.ask-card.live'));
  el.messages.innerHTML = '';
  el.messages.classList.toggle('huge', msgs.length > VIRTUAL_MIN);
  loadObs?.disconnect();
  loadObs = null;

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
  // Окно ограничено с обеих сторон: якорь у начала истории больше не
  // рендерит весь хвост чата (было: slice от якоря до конца без лимита).
  const end = msgs.length > VIRTUAL_MIN ? Math.min(msgs.length, start + VIEW_MAX) : msgs.length;
  const slice = msgs.slice(start, end);

  // не даём служебным множествам расти бесконечно за сессию
  if (seenMessages.size > 4000) {
    let n = 0;
    for (const id of seenMessages) { seenMessages.delete(id); if (++n >= 1000) break; }
  }
  if (expandedMsgs.size > 2000) {
    let n = 0;
    for (const id of expandedMsgs) { expandedMsgs.delete(id); if (++n >= 500) break; }
  }

  const lastAiId = lastAssistantId(msgs);
  const frag = document.createDocumentFragment();
  if (start > 0) {
    const sent = document.createElement('button');
    sent.type = 'button';
    sent.className = 'load-earlier';
    sent.id = 'btnLoadEarlier';
    sent.textContent = '↑ более ранние сообщения (' + start + ')';
    sent.addEventListener('click', () => loadEarlierMessages());
    frag.appendChild(sent);
  }
  slice.forEach((m) => frag.appendChild(messageNode(m, m.id === lastAiId)));
  if (end < msgs.length) {
    const sentDown = document.createElement('button');
    sentDown.type = 'button';
    sentDown.className = 'load-earlier load-later';
    sentDown.id = 'btnLoadLater';
    sentDown.textContent = '↓ более поздние сообщения (' + (msgs.length - end) + ')';
    sentDown.addEventListener('click', () => loadLaterMessages());
    frag.appendChild(sentDown);
  }

  const cards = pendingCardsHtml(deskOf(chat));
  if (cards) {
    const wrap = document.createElement('div');
    wrap.innerHTML = cards;
    while (wrap.firstChild) frag.appendChild(wrap.firstChild);
  }

  el.messages.appendChild(frag);
  armLoadEarlierObserver();
}

function updateMessageNode(m) {
  const node = byDataId(el.messages, m.id);
  // сообщения вне текущего окна нет в DOM: данные уже в объекте,
  // при следующем рендере окна всё покажется. Возвращаем false для вызывающих.
  if (!node) return false;

  const chat = currentChat();
  const msgs = chat ? chat.messages : [];
  const isLast = lastAssistantId(msgs) === m.id;

  let rbox = node.querySelector('.reasoning');
  if (m.reasoning) {
    if (!rbox) {
      const head = node.querySelector('.ai-head');
      if (head) head.insertAdjacentHTML('afterend', reasoningHtml(m));
      rbox = node.querySelector('.reasoning');
      const rb0 = rbox?.querySelector('.reasoning-body');
      if (rb0) rb0._lastHtml = rb0.innerHTML;
    } else {
      const rb = rbox.querySelector('.reasoning-body');
      if (rb) {
        const html = renderMarkdown(m.reasoning).replace(/^<div class="md">|<\/div>$/g, '');
        if (rb._lastHtml !== html) { rb.innerHTML = html; rb._lastHtml = html; }
      }
      const rl = rbox.querySelector('.rl');
      if (rl) rl.textContent = m.pending ? 'Размышляет…' : 'Размышления';
      rbox.classList.toggle('thinking', !!m.pending);
      const rd = rbox.querySelector('.rd');
      if (rd) rd.textContent = !m.pending && m.ms ? `· ${Math.max(1, Math.round(m.ms / 1000))} с` : '';
      if (!m.pending && m.reasoningOpen === undefined) rbox.dataset.open = 'false';
    }
  }

  const body = node.querySelector('.ai-body');
  if (body) {
    const html = incrementalAiHtml(body, m) ?? aiBodyHtml(m);
    if (body._lastHtml !== html) {
      captureAskState(body.querySelector('.ask-card.live'));
      body.innerHTML = html;
      if (!m.pending) processEntityLinks(body);
      body._lastHtml = body.innerHTML;
    }
  }
  paintAsk(node, m);

  const long = !m.pending && !m.error && !askWaiters.has(m.ask?.id) && (m.content || '').length > COLLAPSE_LIMIT;
  let moreBtn = node.querySelector('.more-btn');
  if (long) {
    if (!moreBtn) {
      moreBtn = document.createElement('button');
      moreBtn.className = 'more-btn';
      moreBtn.dataset.more = m.id;
      const menuEl = node.querySelector('.msg-menu');
      if (menuEl) node.insertBefore(moreBtn, menuEl); else node.appendChild(moreBtn);
    }
    const open = expandedMsgs.has(m.id);
    node.classList.toggle('collapsed', !open);
    moreBtn.textContent = open ? 'Свернуть' : 'Показать полностью';
  } else if (moreBtn) {
    moreBtn.remove();
    node.classList.remove('collapsed');
  }

  let turnSum = node.querySelector('.turn-sum');
  if (settings.ui?.journal !== false && m.events && m.events.length && !m.pending) {
    if (!turnSum) {
      turnSum = document.createElement('div');
      turnSum.className = 'turn-sum';
      const menuEl2 = node.querySelector('.msg-menu');
      if (menuEl2) node.insertBefore(turnSum, menuEl2); else node.appendChild(turnSum);
    }
    turnSum.innerHTML = m.events.map((ev) => {
      const i = toolEventInfo(ev);
      return '<span class="tsum">' + i.icon + ' ' + escapeHtml(i.label) + (i.detail ? ': ' + escapeHtml(String(i.detail)) : '') + '</span>';
    }).join('') + '<button class="mini-btn" data-journal-open="1">Журнал</button>';
  } else if (turnSum) {
    turnSum.remove();
  }

  let actions = node.querySelector('.msg-menu');
  const wantActions = !m.pending && !!m.content && !m.error;
  if (wantActions) {
    if (!actions) node.insertAdjacentHTML('beforeend', msgMenuHtml(m, isLast));
    else if (actions.dataset.last !== String(!!isLast)) {
      const tmp = document.createElement('div');
      tmp.innerHTML = msgMenuHtml(m, isLast);
      actions.replaceWith(tmp.firstElementChild);
    }
  } else if (actions) {
    actions.remove();
  }

  noteDoneMessage(m);
  return true;
}

function renderAll({ keepScroll = true } = {}) {
  // По умолчанию позиция чтения сохраняется: раньше renderAll всегда
  // бросал вниз, и любая настройка/правка теряла место в длинном чате.
  const chatBefore = currentChat();
  const stick = keepScroll && chatBefore ? nearBottom() : false;
  const anchorId = (keepScroll && chatBefore && chatBefore.messages.length > VIRTUAL_MIN)
    ? firstVisibleMessageId()
    : null;
  const topBefore = el.scroller.scrollTop;
  renderMessages();
  renderChatList();
  updateModelPill();
  updateChatStats();
  updateSendState();
  updateUndoState();
  updateUsageLabel();
  applyLocationTint();
  document.documentElement.classList.toggle('no-grid', settings.ui?.movingGrid === false);
  document.documentElement.classList.toggle('compact', settings.ui?.compact === true);
  applyReading();
  applyAccent();
  renderMinimap(currentChat());
  renderStatusChips(currentChat());
  renderHudStrip();
  renderDiceTray();
  syncTocScrubber();
  if (!keepScroll) { scrollToBottom(false); return; }
  const chatNow = currentChat();
  if (!chatNow || chatNow !== chatBefore) return; // смену чата восстанавливает openChat/boot
  if (stick) { scrollToBottom(false); return; }
  const node = anchorId && byDataId(el.messages, anchorId);
  if (node) {
    const sc = el.scroller;
    sc.scrollTop += node.getBoundingClientRect().top - sc.getBoundingClientRect().top - 8;
    stabilizeScroll(node, chatNow, 8);
  } else {
    // якорь удалён/выпал из окна — пиксельная позиция всё равно ближе к правде,
    // чем прыжок в начало окна после innerHTML=''
    el.scroller.scrollTop = topBefore;
  }
}

let tagFilter = '';
let chatListLimit = 80;
let chatListKey = '';

function renderChatList() {
  const q = (el.search.value || '').trim().toLowerCase();
  const listKey = q + '|' + tagFilter;
  if (listKey !== chatListKey) { chatListKey = listKey; chatListLimit = 80; }
  const list = [...chats]
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .filter((c) => {
      if (tagFilter && !(c.tags || []).includes(tagFilter)) return false;
      if (!q) return true;
      if ((c.title || '').toLowerCase().includes(q)) return true;
      return c.messages.some((m) => (m.content || '').toLowerCase().includes(q));
    });

  const allTags = [...new Set(chats.flatMap((c) => c.tags || []))].sort();
  const filterBox = document.getElementById('tagFilter');
  if (filterBox) {
    filterBox.hidden = !allTags.length;
    filterBox.innerHTML = allTags.map((tg) => '<button class="tag tag-btn' + (tagFilter === tg ? ' active' : '') + '" data-tag-filter="' + escapeHtml(tg) + '">' + escapeHtml(tg) + '</button>').join('');
  }

  el.chatList.innerHTML = '';

  if (!list.length) {
    el.chatList.innerHTML = `<div class="chat-empty">${q ? 'Ничего не найдено' : 'Пока нет чатов.<br>Задайте первый вопрос — он появится здесь.'}</div>`;
    return;
  }

  const frag = document.createDocumentFragment();
  const seenFolders = new Set();
  const shownList = list.slice(0, chatListLimit);
  for (const c of shownList) {
    if (c.folderId) {
      if (seenFolders.has(c.folderId)) continue;
      seenFolders.add(c.folderId);
      const kids = list.filter((x) => x.folderId === c.folderId);
      const open = expandedFolders.has(c.folderId);
      const frow = document.createElement('div');
      frow.className = 'chat-row folder-row';
      frow.dataset.folder = c.folderId;
      frow.innerHTML = '<span class="folder-icon">' + (open ? '📂' : '📁') + '</span>' +
        '<div class="cr-main"><div class="cr-title"></div><div class="cr-time">' + kids.length + ' ветки</div></div>';
      frow.querySelector('.cr-title').textContent = c.folderTitle || c.title || 'Ветки';
      frag.appendChild(frow);
      if (!open) continue;
      for (const k of kids) frag.appendChild(chatRowEl(k));
      continue;
    }
    frag.appendChild(chatRowEl(c));
  }
  if (list.length > shownList.length) {
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'btn block chat-more';
    moreBtn.dataset.chatMore = '1';
    moreBtn.textContent = 'Показать ещё (' + (list.length - shownList.length) + ')';
    frag.appendChild(moreBtn);
  }
  el.chatList.appendChild(frag);
}

function chatRowEl(c) {
  const row = document.createElement('div');
  row.className = 'chat-row child' + (c.id === currentId ? ' active' : '');
  row.dataset.id = c.id;
  row.innerHTML =
    '<div class="cr-main"><div class="cr-title"></div><div class="cr-time"></div></div>' +
    '<button class="icon-btn cr-more" type="button" data-more aria-label="Действия">' +
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>' +
    '</button>';
  $('.cr-title', row).textContent = c.title || 'Новый чат';
  $('.cr-time', row).textContent = timeLabel(c.updatedAt || c.createdAt || Date.now());
  return row;
}

function updateChatStats() {
  const box = document.getElementById('chatStats');
  if (!box) return;
  const chat = currentChat();
  if (!chat || settings.ui?.chatStats === false) { box.hidden = true; return; }
  const n = chat.messages.filter((m) => m.content).length;
  if (!n) { box.hidden = true; return; }
  const usage = chat.usage || { in: 0, out: 0 };
  const total = (usage.in || 0) + (usage.out || 0);
  const approx = total || chat.messages.reduce((a, m) => a + estimateTokens(m.content || ''), 0);
  const sc = el.scroller;
  const pct = sc && sc.scrollHeight > sc.clientHeight
    ? Math.min(100, Math.max(0, Math.round((sc.scrollTop / (sc.scrollHeight - sc.clientHeight)) * 100)))
    : 100;
  const costStr = formatCost(usage.cost || 0, settings.costCurrency);
  box.textContent = n + ' сообщ · ~' + (approx >= 1000 ? (approx / 1000).toFixed(1) + 'k' : approx) + ' ток'
    + (costStr ? ' · ' + costStr : '') + ' · ' + pct + '%';
  box.hidden = false;
}

function updateModelPill() {
  el.modelName.textContent = activeModel();
  el.btnThink.setAttribute('aria-pressed', settings.deepThink ? 'true' : 'false');
}

function updateSendState() {
  const hint = document.getElementById('emptyHint');
  if (hint) {
    const hasMsgs = !!currentChat()?.messages.length;
    hint.hidden = !(hasMsgs && !busy && !el.input.value.trim());
  }
  el.btnSend.disabled = busy;
  el.btnSend.hidden = busy;
  el.btnStop.hidden = !busy;
}

function autoGrow() {
  el.input.style.height = 'auto';
  el.input.style.height = Math.min(el.input.scrollHeight, 168) + 'px';
}

/* -------------------------------- чаты -------------------------------- */

function createChat() {
  const c = {
    id: uid(), title: 'Новый чат', createdAt: Date.now(), updatedAt: Date.now(),
    messages: [], draft: '', desk: defaultDesk(),
  };
  chats.unshift(c);
  currentId = c.id;
  persist(c);
  return c;
}

function openChat(id) {
  if (busy) return;
  clearTimeout(draftTimer);
  const prev = currentChat();
  if (prev) {
    prev.draft = el.input.value;
    prev.scrollTop = el.scroller.scrollTop;
    if (Array.isArray(prev.messages) && prev.messages.length > VIRTUAL_MIN) {
      const aid = firstVisibleMessageId();
      if (aid) prev.scrollAnchorId = aid;
    }
    saveChat(prev);
  }
  currentId = id;
  const chat = currentChat();
  ensureDeskNormalized(chat);
  el.input.value = chat?.draft || '';
  autoGrow();
  saveCurrent(currentId);
  viewPendingAnchor = pendingAnchorFor(chat);
  if (chat && Array.isArray(chat.messages) && chat.messages.length > VIRTUAL_MIN && chat.scrollAnchorId && !viewPendingAnchor) {
    // якорь указывает на удалённое сообщение — не тащим его в будущее
    chat.scrollAnchorId = undefined;
    saveChat(chat);
  }
  renderAll();
  const restoredByAnchor = restoreAnchorScroll(chat);
  // Пиксельный fallback имеет смысл только у не-виртуальных чатов:
  // у больших раскладка окна другая, и старый scrollTop ведёт не туда.
  if (!restoredByAnchor && chat && chat.messages.length <= VIRTUAL_MIN && Number.isFinite(chat.scrollTop)) el.scroller.scrollTop = chat.scrollTop;
  placeReadDivider(chat);
  updateSendState();
  closeDrawer();
}

async function sendAnother() {
  if (busy) return;
  if (!settings.apiKey) { toast('Сначала укажите API-ключ'); openSettings(); return; }
  const chat = ensureChat();
  const seed = chat.messages.length ? '' : 'Начни сцену по материалам авторского стола. Напиши атмосферное открытие истории.';
  const asst = {
    id: uid(), role: 'assistant', content: '', reasoning: '', events: [],
    ts: Date.now(), pending: true, startedAt: Date.now(), model: activeModel(),
  };
  chat.desk = chat.desk || defaultDesk();
  asst.deskBase = cloneDeskLean(chat.desk);
  if (seed) asst.seed = seed;
  chat.messages.push(asst);
  chat.updatedAt = Date.now();
  resetViewToBottom(chat.messages);
  saveChat(chat);
  renderAll();
  scrollToBottom(true);
  await runCompletion(chat, asst);
}

function ensureChat() {
  return currentChat() || createChat();
}

async function sendMessage(rawText) {
  const text = (rawText ?? el.input.value).trim();
  if (busy) return;
  if (text) beep(760, 0.05);
  if (!text) { await sendAnother(); return; }

  if (!settings.apiKey) {
    toast('Сначала укажите API-ключ');
    openSettings();
    return;
  }

  const chat = ensureChat();
  chat.messages.push({ id: uid(), role: 'user', content: text, ts: Date.now() });
  if (chat.messages.filter((m) => m.role === 'user').length === 1) {
    chat.title = text.length > 52 ? `${text.slice(0, 52).trim()}…` : text;
  }
  chat.updatedAt = Date.now();
  chat.draft = '';

  const asst = {
    id: uid(), role: 'assistant', content: '', reasoning: '', events: [],
    ts: Date.now(), pending: true, startedAt: Date.now(), model: activeModel(),
  };
  chat.desk = chat.desk || defaultDesk();
  asst.deskBase = cloneDeskLean(chat.desk);
  chat.messages.push(asst);

  el.input.value = '';
  autoGrow();
  resetViewToBottom(chat.messages);
  saveChat(chat);
  renderAll();
  scrollToBottom(true);

  await runCompletion(chat, asst);
}

function cloneDesk(d) {
  if (!d) return d;
  try { return structuredClone(d); } catch { return JSON.parse(JSON.stringify(d)); }
}

/** Снимок стола для версий/deskBase: без картинки фона карты,
    иначе фон (до 900 КБ) размножается в каждом сообщении и экспорте. */
function cloneDeskLean(d) {
  const c = cloneDesk(d);
  if (c && c.map) c.map.bgImage = '';
  return c;
}

function buildHistory(chat, uptoIndex, fromIndex = 0) {
  return chat.messages
    .slice(fromIndex, uptoIndex)
    .filter((m) => !m.error && (m.content || '').trim())
    .map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.content }));
}

/**
 * Сборка запроса к модели — единственная точка для стриминга и для
 * экрана «Что видит модель». История, уже покрытая авто-конспектом
 * (summaryAt), в запрос не идёт: раньше она дублировалась вместе
 * с самим конспектом в системном промпте.
 */
function prepareRequest(chat, asst) {
  const desk = deskOf(chat);
  const idx = asst ? chat.messages.indexOf(asst) : chat.messages.length;
  const upto = idx < 0 ? chat.messages.length : idx;
  // Конспект применяем, только если он покрывает начало именно этой истории:
  // при регенерации/откате до границы summaryAt в промпт не кладём —
  // иначе модель видит события удалённой ветки (утечка будущего в прошлое).
  const covered = !!(chat.summary && chat.summaryAt && upto > chat.summaryAt);
  let from = covered ? chat.summaryAt : 0;
  if (covered) {
    // запрос не должен начинаться с ответа без вопроса
    let aligned = from;
    while (aligned < upto && chat.messages[aligned]?.role !== 'user') aligned++;
    if (aligned < upto) from = aligned;
  }
  const history = buildHistory(chat, upto, from);
  if (asst?.seed && !history.length) history.push({ role: 'user', content: asst.seed });
  const recentText = chat.messages
    .slice(Math.max(0, upto - 3), upto)
    .filter((m) => m.content && !m.error)
    .map((m) => m.content)
    .join('\n');
  const maxContext = Number(settings.maxContext) || 64000;
  const deskCtx = buildDeskContext(desk, { maxContext, recentText, enabled: settings.tools });
  const systemPrompt = [settings.systemPrompt, buildToolGuide(), covered ? `[РАНЕЕ В ИСТОРИИ]\n${chat.summary}` : '', deskCtx.text].filter((x) => x && x.trim()).join('\n\n');

  const model = activeModel();
  const reasoner = /reasoner/i.test(model);
  // «Опросник» живёт отдельно от систем стола: это инструмент диалога,
  // поэтому он доступен, даже когда все системы стола выключены.
  const askOn = !reasoner && settings.askTool !== false;
  const tools = reasoner ? [] : toolDefinitions(desk, { enabled: settings.tools });
  if (askOn) tools.push(askToolSchema());

  const built = buildPayload(history, {
    systemPrompt,
    maxContext,
    reserveOutput: Math.min(Number(settings.maxTokens) || 4096, Math.max(0, maxContext - 1500)),
    autoTrim: settings.autoTrim !== false,
    // схемы инструментов уходят в тот же запрос — учитываем их в бюджете
    toolsTokens: toolsTokens(tools),
  });
  return { desk, built, tools, model, reasoner, maxContext, deskTokens: deskCtx.tokens };
}

async function runCompletion(chat, asst) {
  busy = true;
  updateSendState();
  abort = new AbortController();

  const { desk, built, tools, model, reasoner } = prepareRequest(chat, asst);

  if (built.dropped > 0 && !trimWarned.has(chat.id)) {
    trimWarned.add(chat.id);
    toast(`Окно контекста: первые ${built.dropped} сообщений не отправлены (история сохранена)`, 5200);
  }

  const smoothOn = settings.smoothOutput === true;
  // Псевдо-стриминг: ответ сначала полностью пишется в фоне, затем плавно
  // выводится отрывками с той же скоростью, что у плавного вывода, —
  // без рывков сети. Во время «фона» виден только индикатор печати.
  const pseudoOn = settings.pseudoStream === true;
  const revealOn = smoothOn || pseudoOn;
  const smoothSpeed = Number(settings.smoothSpeed) || 80;
  let shown = 0;
  let revealRaf = 0;
  let flushFast = false;
  let revealResolve = null;
  let streamDone = false;
  let lastTick = performance.now();

  const revealDone = revealOn ? new Promise((res) => { revealResolve = res; }) : null;

  let lastRevealPaint = 0;
  const paintRevealed = (force = false) => {
    // полный markdown-рендер растущего текста каждый кадр — главный тормоз
    // на телефоне; красим не чаще 80 мс (финальный кадр — всегда)
    const now = performance.now();
    if (!force && !flushFast && now - lastRevealPaint < 80) return;
    lastRevealPaint = now;
    asst._display = (asst.content || '').slice(0, Math.floor(shown));
    const cap = captureScrollPos();
    updateMessageNode(asst);
    restoreScrollPos(cap);
    syncDownBtn();
  };

  const revealTick = () => {
    const now = performance.now();
    const dt = Math.min(0.12, (now - lastTick) / 1000);
    lastTick = now;
    const len = (asst.content || '').length;
    if (abort?.signal.aborted && shown < len) {
      shown = len;
      paintRevealed(true);
      if (revealResolve) { revealResolve(); revealResolve = null; }
      return;
    }
    if (pseudoOn && !streamDone) {
      // ещё пишем в фоне: держим пустой дисплей, вывод начнётся по готовности
      revealRaf = requestAnimationFrame(revealTick);
      return;
    }
    if (len > shown) {
      const backlog = len - shown;
      const rate = smoothSpeed * (1 + backlog / 600) * (flushFast ? 3 : 1);
      shown = Math.min(len, shown + rate * dt);
      paintRevealed();
    }
    if (flushFast && shown >= len) {
      shown = len;
      paintRevealed();
      if (revealResolve) { revealResolve(); revealResolve = null; }
      return;
    }
    revealRaf = requestAnimationFrame(revealTick);
  };

  if (revealOn) {
    asst._smooth = true;
    if (pseudoOn) asst._display = '';
    lastTick = performance.now();
    revealRaf = requestAnimationFrame(revealTick);
  }

  const messages = built.messages.slice();
  // Реальный usage провайдера суммируется по раундам (инструменты = несколько запросов)
  let roundUsage = null;
  // Хоть один запрос завершился ответом: за провальные попытки (401/сеть до
  // первого байта) токены и деньги не начисляем, иначе статистика росла бы
  // на размер всей истории за каждый неудачный пуск.
  let anyResolved = false;
  let lastPaint = 0;
  let raf = 0;
  let lastSave = 0;

  const paint = () => {
    raf = 0;
    const now = Date.now();
    if (now - lastPaint < 60) return;
    lastPaint = now;
    const cap = captureScrollPos();
    updateMessageNode(asst);
    restoreScrollPos(cap);
    syncDownBtn();
  };
  const schedulePaint = () => {
    if (!raf) raf = requestAnimationFrame(paint);
    const now = Date.now();
    // промежуточные сейвы стриминга редкие: каждый пишет весь чат в IDB, а финальный — в finally
    if (now - lastSave > 8000) {
      lastSave = now;
      saveChat(chat);
    }
  };

  try {
    for (let round = 0; round < 4; round++) {
      const res = await streamChat(
        {
          baseUrl: settings.baseUrl,
          apiKey: settings.apiKey,
          model,
          messages,
          temperature: reasoner ? undefined : settings.temperature,
          maxTokens: Number(settings.maxTokens) || 4096,
          // последний раунд — без инструментов: модель обязана дать текст,
          // а не оставлять цепочку оборванной после выполненных вызовов
          tools: round === 3 ? [] : tools,
        },
        (d) => {
          if (d.reasoning) {
            asst.reasoning += d.reasoning;
            if (!asst.reasoningMs) asst.reasoningMs = Date.now() - asst.startedAt;
          }
          if (d.content) asst.content += d.content;
          asst.pending = true;
          // в reveal-режимах paint по content-дельтам подавлен — сохраняем
          // текст периодически, иначе перезагрузка посреди генерации его теряет
          {
            const nowSave = Date.now();
            if (nowSave - lastSave > 8000) { lastSave = nowSave; saveChat(chat); }
          }
          if (!smoothOn && !pseudoOn) schedulePaint();
          else if (d.reasoning) schedulePaint(); // размышления показываем живьём и в reveal-режимах
        },
        abort.signal
      );
      anyResolved = true;

      if (res.usage) {
        roundUsage = roundUsage || { promptTokens: 0, completionTokens: 0, cacheHitTokens: 0, totalTokens: 0 };
        roundUsage.promptTokens += res.usage.promptTokens || 0;
        roundUsage.completionTokens += res.usage.completionTokens || 0;
        roundUsage.cacheHitTokens += res.usage.cacheHitTokens || 0;
        roundUsage.totalTokens += res.usage.totalTokens || 0;
      }

      if (!tools.length || !res.toolCalls?.length) break;

      messages.push({ role: 'assistant', content: res.content || '', tool_calls: res.toolCalls });
      asst.events = Array.isArray(asst.events) ? asst.events : [];
      for (const tc of res.toolCalls) {
        // «Стоп» во время ожидания опросника резолвит его как skipped —
        // остальные инструменты этого раунда уже не выполняем
        if (abort?.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        const evName = tc.function?.name || tc.name;
        const evArgs = safeParseArgs(tc.function?.arguments ?? tc.arguments);
        // Опросник останавливает цикл: ждём, пока пользователь ответит
        const out = evName === ASK_TOOL_NAME
          ? await handleAskTool(tc, chat, asst)
          : execToolCall(tc, chat, desk);
        const ev = { id: uid(), name: evName, args: evArgs, out, ts: Date.now(), at: (asst.content || '').length, visible: false };
        const slot = asst.events.filter((x) => x.visible === false).length;
        asst.events.push(ev);
        if (evName === 'roll_dice') beep(620, 0.1, 'triangle');
        setTimeout(() => {
          ev.visible = true;
          const c = currentChat();
          if (c && c.id === chat.id) {
            const cap = captureScrollPos();
            updateMessageNode(asst);
            restoreScrollPos(cap);
          }
        }, 320 + slot * 420);
        messages.push({
          role: 'tool',
          tool_call_id: tc.id || `call_${round}_${Math.random().toString(36).slice(2, 7)}`,
          content: JSON.stringify(out),
        });
      }
      saveChat(chat);
      const cap = captureScrollPos();
      renderMessages();
      restoreScrollPos(cap);
    }

    streamDone = true;
    if (!asst.content && !asst.reasoning) {
      asst.error = 'Модель вернула пустой ответ.';
      asst.errorHint = 'Попробуйте переформулировать запрос или сменить модель в настройках.';
    }
  } catch (e) {
    if (e.name === 'AbortError') {
      asst.stopped = true;
      if (!asst.content) asst.content = 'Ответ остановлен.';
    } else {
      asst.error = e.message || 'Неизвестная ошибка';
      asst.errorHint = e.hint || '';
    }
  } finally {
    streamDone = true;
    if (revealOn) {
      if (document.hidden && shown < (asst.content || '').length) {
        // RAF в фоновой вкладке мёртв: дорисовываем остаток сразу,
        // иначе busy висит до таймаутов
        shown = (asst.content || '').length;
        paintRevealed();
        if (revealResolve) { revealResolve(); revealResolve = null; }
      }
      if (pseudoOn) {
        // плавно выводим уже готовый текст; бюджет ожидания — по длине текста,
        // иначе длинный ответ на середине обрывается скачком в полный.
        // Вкладку могли скрыть уже во время ожидания (RAF мёртв) — проверяем в цикле.
        let waited = 0;
        const waitMs = 1500 + (asst.content || '').length * 6;
        while (shown < (asst.content || '').length && waited < waitMs) {
          if (document.hidden) {
            shown = (asst.content || '').length;
            paintRevealed();
            if (revealResolve) { revealResolve(); revealResolve = null; }
            break;
          }
          await Promise.race([revealDone, new Promise((r) => setTimeout(r, 300))]);
          waited += 300;
        }
        flushFast = true;
        if (shown < (asst.content || '').length) {
          await Promise.race([revealDone, new Promise((r) => setTimeout(r, 2500))]);
        }
      } else {
        flushFast = true;
        if (shown < (asst.content || '').length) {
          await Promise.race([revealDone, new Promise((r) => setTimeout(r, 2500))]);
        }
      }
      cancelAnimationFrame(revealRaf);
      asst._display = undefined;
      asst._smooth = false;
    }
    asst.pending = false;
    asst.ms = asst.ms || Date.now() - asst.startedAt;
    if (!asst.versions || !asst.versions.length) {
      asst.versions = [{ content: asst.content, reasoning: asst.reasoning || '', desk: cloneDeskLean(chat.desk) }];
      asst.vIndex = 0;
    }
    busy = false;
    abort = null;
    chat.updatedAt = Date.now();
    try {
      if (anyResolved) {
        const prices = { priceIn: settings.priceIn, priceOut: settings.priceOut, priceCache: settings.priceCache };
        const costBefore = totalChatsCost();
        // Легаси-чат без сохранённой стоимости: один раз бэкфиллим её по
        // накопленным токенам по текущим ценам, чтобы дальше счёт не терял историю
        chat.usage = chat.usage || { in: 0, out: 0, cache: 0, cost: 0 };
        const legacyCost = chat.usage.cost ? 0 : effectiveChatCost(chat);
        let inTok;
        let outTok;
        let cacheTok = 0;
        if (roundUsage && (roundUsage.promptTokens || roundUsage.completionTokens)) {
          inTok = roundUsage.promptTokens;
          outTok = roundUsage.completionTokens;
          cacheTok = roundUsage.cacheHitTokens;
        } else if (roundUsage && roundUsage.totalTokens) {
          inTok = roundUsage.totalTokens;
          outTok = 0;
        } else {
          inTok = estimateTokens([settings.systemPrompt || '', ...messages.map((m) => m.content || '')].join('\n'));
          outTok = estimateTokens(asst.content || '') + estimateTokens(asst.reasoning || '');
        }
        chat.usage.in += inTok;
        chat.usage.out += outTok;
        chat.usage.cache = (chat.usage.cache || 0) + cacheTok;
        const addCost = calcCost({ promptTokens: inTok, completionTokens: outTok, cacheHitTokens: cacheTok }, prices);
        chat.usage.cost = (chat.usage.cost || 0) + legacyCost + addCost;
        const limit = Number(settings.costLimit) || 0;
        if (limit > 0 && costBefore < limit && costBefore + addCost >= limit) {
          toast(`Бюджет учёта достигнут: потрачено ${formatCost(costBefore + addCost, settings.costCurrency)}. Проверьте цены в настройках или отключите лимит.`, 6000);
        }
      }
    } catch { /* ignore */ }
    updateChatStats();
    updateUsageLabel();
    if (chats.some((x) => x.id === chat.id)) saveChat(chat);
    {
      const cap = captureScrollPos();
      updateMessageNode(asst);
      restoreScrollPos(cap);
    }
    maybeAutoTitle(chat, asst);
    renderChatList();
    updateSendState();
    maybeSummarize(chat);
  }
}

function stopStreaming() {
  rejectAskWaiters();
  if (abort) abort.abort();
}

function deskConfigOf(d) {
  if (!d) return null;
  return {
    perms: cloneDesk(d.perms),
    hud: cloneDesk(d.hud),
    synergy: cloneDesk(d.synergy),
    mode: d.mode,
    relView: d.relView,
    relLabels: d.relLabels,
    loreOn: d.lore?.on,
    characterEnabled: d.characterEnabled,
    map: {
      enabled: d.map?.enabled, view: d.map?.view, move: d.map?.move,
      labels: d.map?.labels, cam: cloneDesk(d.map?.cam),
    },
    inventory: {
      enabled: d.inventory?.enabled,
      slotsEnabled: d.inventory?.slotsEnabled,
      money: { enabled: d.inventory?.money?.enabled, name: d.inventory?.money?.name },
      weight: { enabled: d.inventory?.weight?.enabled, limit: d.inventory?.weight?.limit },
      tagColors: cloneDesk(d.inventory?.tagColors),
    },
    world: { enabled: d.world?.enabled },
    rng: {
      crit: d.rng?.crit, critSides: d.rng?.critSides, critValue: d.rng?.critValue,
      sides: d.rng?.sides, count: d.rng?.count,
    },
    assistant: {
      apiKey: d.assistant?.apiKey, useMainKey: d.assistant?.useMainKey, model: d.assistant?.model,
      prompt: d.assistant?.prompt, seeHistory: d.assistant?.seeHistory, historyLimit: d.assistant?.historyLimit,
      perms: cloneDesk(d.assistant?.perms), configured: d.assistant?.configured,
    },
    concealEnabled: d.concealEnabled,
  };
}

function applyDeskConfig(d, cfg) {
  if (!d || !cfg) return d;
  if (cfg.perms) d.perms = { ...d.perms, ...cfg.perms };
  if (cfg.hud) d.hud = { ...d.hud, ...cfg.hud };
  if (cfg.synergy) d.synergy = { ...d.synergy, ...cfg.synergy };
  if (cfg.mode) d.mode = cfg.mode;
  if (cfg.relView) d.relView = cfg.relView;
  if (cfg.relLabels !== undefined) d.relLabels = cfg.relLabels;
  if (cfg.loreOn !== undefined) d.lore.on = cfg.loreOn;
  if (cfg.characterEnabled !== undefined) d.characterEnabled = cfg.characterEnabled;
  if (cfg.map) d.map = { ...d.map, ...cfg.map, cam: cfg.map.cam || d.map.cam };
  if (cfg.inventory) {
    d.inventory = {
      ...d.inventory,
      enabled: cfg.inventory.enabled,
      slotsEnabled: cfg.inventory.slotsEnabled,
      money: { ...d.inventory.money, ...cfg.inventory.money },
      weight: { ...d.inventory.weight, ...cfg.inventory.weight },
      tagColors: cfg.inventory.tagColors || d.inventory.tagColors,
    };
  }
  if (cfg.world) d.world = { ...d.world, enabled: cfg.world.enabled };
  if (cfg.rng) d.rng = { ...d.rng, ...cfg.rng };
  if (cfg.assistant) d.assistant = { ...d.assistant, ...cfg.assistant, messages: d.assistant.messages };
  if (cfg.concealEnabled !== undefined) d.concealEnabled = cfg.concealEnabled;
  return d;
}

function restoreDeskForGeneration(chat, snapshot, helperMessages) {
  const cfg = deskConfigOf(chat.desk);
  const bg = chat.desk?.map?.bgImage || '';
  chat.desk = normalizeDesk(cloneDesk(snapshot));
  if (bg && chat.desk?.map) chat.desk.map.bgImage = bg;
  applyDeskConfig(chat.desk, cfg);
  if (helperMessages) chat.desk.assistant.messages = cloneDesk(helperMessages);
  saveChat(chat);
}

async function regenerate(asstId) {
  if (busy) return;
  const chat = currentChat();
  if (!chat) return;
  const idx = chat.messages.findIndex((m) => m.id === asstId);
  if (idx < 0) return;
  const msg = chat.messages[idx];
  if (msg.pending) return;

  snapshotChat(chat, 'регенерация');
  if (idx < chat.messages.length - 1) chat.messages = chat.messages.slice(0, idx + 1);
  if (chat.summaryAt && idx + 1 < chat.summaryAt) { chat.summary = undefined; chat.summaryAt = undefined; }

  if (!Array.isArray(msg.versions) || !msg.versions.length) {
    msg.versions = [{ content: msg.content || '', reasoning: msg.reasoning || '' }];
    msg.vIndex = 0;
  }

  msg.events = [];
  let baseDesk = msg.deskBase;
  if (!baseDesk) {
    for (let i = idx - 1; i >= 0; i -= 1) {
      const pm = chat.messages[i];
      if (pm.role === 'assistant' && Array.isArray(pm.versions) && pm.versions.length) {
        const v = pm.versions[pm.vIndex || 0];
        if (v && v.desk) { baseDesk = v.desk; break; }
      }
    }
  }
  if (baseDesk) {
    restoreDeskForGeneration(chat, baseDesk, chat.desk?.assistant?.messages);
  }
  const prev = msg.content;
  msg.content = '';
  msg.reasoning = '';
  msg.pending = true;
  msg.error = null;
  msg.ask = undefined;
  msg.stopped = false;
  msg.startedAt = Date.now();
  chat.updatedAt = Date.now();
  renderAll();
  scrollToBottom(true);

  await runCompletion(chat, msg);

  if (msg.error) {
    msg.content = prev;
    msg.reasoning = msg.versions[msg.vIndex]?.reasoning || '';
    msg.error = null;
  } else {
    msg.versions.push({ content: msg.content, reasoning: msg.reasoning || '', desk: cloneDeskLean(chat.desk) });
    msg.vIndex = msg.versions.length - 1;
  }
  msg.pending = false;
  saveChat(chat);
  renderAll();
  updateUndoState();
  toast('Ответов: ' + msg.versions.length);
}

function switchVersion(id, dir) {
  if (guardBusy()) return;
  const chat = currentChat();
  const msg = chat.messages.find((m) => m.id === id);
  if (!msg || !msg.versions || msg.versions.length < 2) return;
  const n = msg.versions.length;
  msg.vIndex = ((msg.vIndex || 0) + dir + n) % n;
  msg.content = msg.versions[msg.vIndex].content;
  msg.reasoning = msg.versions[msg.vIndex].reasoning || '';
  const vDesk = msg.versions[msg.vIndex].desk;
  if (vDesk) restoreDeskForGeneration(chat, vDesk, chat.desk?.assistant?.messages);
  msg.updatedAt = Date.now();
  chat.updatedAt = Date.now();
  saveChat(chat);
  renderAll();
}

function continueStory() {
  const chat = currentChat();
  if (!chat || busy) return;
  const last = [...chat.messages].reverse().find((m) => m.role === 'assistant' && m.content);
  if (!last) {
    toast('Продолжать пока нечего');
    return;
  }
  sendMessage('Продолжи ровно с того места, где ты остановился. Не повторяй уже написанное, не начинай заново, не подводи итог.');
}

async function deleteChat(id) {
  const c = chats.find((x) => x.id === id);
  if (!c) return;
  if (busy && currentId === id) { toast('Дождитесь окончания ответа'); return; }
  chats = chats.filter((x) => x.id !== id);
  if (currentId === id) {
    currentId = chats[0]?.id || null;
    el.input.value = currentChat()?.draft || '';
  }
  addTombstone(id);
  await removeChat(c, chats);
  scheduleSyncPush();
  saveCurrent(currentId);
  renderAll();
  toast('Чат удалён');
}

/* ============================== авторский стол ============================== */

let deskView = 'grid';
let deskRaf = 0;
let asstAbort = null;

/** Ленивая загрузка UI-модулей стола: первый экран чата их не ждёт. */
let deskUiMod = null;
let invMod = null;
let relMod = null;
let deskModsPromise = null;
let relDragBound = false;
function loadDeskModules() {
  if (!deskModsPromise) {
    deskModsPromise = Promise.all([
      import('./desk-ui.js'),
      import('./inv-ui.js'),
      import('./graph-rel.js'),
    ]).then(([du, iv, gr]) => {
      deskUiMod = du;
      invMod = iv;
      relMod = gr;
      if (!relDragBound) {
        relDragBound = true;
        gr.bindRelationDrag({
          body: elDeskBody(),
          getChat: currentChat,
          getDesk: deskOf,
          save: saveChat,
          render: renderDesk,
          blocked: () => {
            const dsk = deskOf(currentChat());
            if (!dsk) return true;
            if (settings.conceal && dsk.mode === 'immersion') return true;
            return (dsk.relMode || 'view') !== 'edit';
          },
        });
      }
    }).catch((e) => {
      console.warn('desk modules load failed', e);
      deskModsPromise = null;
    });
  }
  return deskModsPromise;
}

const elDesk = () => $('#desk');
const elDeskBody = () => $('#deskBody');

const DESK_TITLES = {
  grid: 'Авторский стол',
  notebook: 'Блокнот',
  notes: 'Записки автора',
  lore: 'Лорбук',
  inv: 'Инвентарь',
  dice: 'Кубики',
  character: 'Персонаж',
  map: 'Карта мира',
  quests: 'Квесты',
  tables: 'Таблицы событий',
  world: 'Мир',
  cfg: 'Настройки стола',
  assistant: 'ИИ-помощник',
};

function deskOf(chat = currentChat()) {
  const d = deskOfRaw(chat);
  if (d) {
    d.concealEnabled = !!settings.conceal;
    if (!settings.conceal) d.mode = 'edit';
  }
  return d;
}

function deskOfRaw(chat = currentChat()) {
  if (!chat) return null;
  if (!chat.desk) {
    chat.desk = defaultDesk();
    saveChat(chat);
  }
  return chat.desk;
}

function recentTextForLore() {
  const chat = currentChat();
  if (!chat) return '';
  return chat.messages.slice(-3).map((m) => m.content || '').join('\n');
}

async function aiText(system, user, maxTokens = 900) {
  let out = '';
  await streamChat({
    baseUrl: settings.baseUrl,
    apiKey: settings.apiKey,
    model: activeModel(),
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    temperature: 0.3,
    maxTokens,
  }, (d) => { if (d.content) out += d.content; }, new AbortController().signal);
  return out.trim();
}

async function buildDossier(characterId) {
  const chat = currentChat();
  const desk = deskOf(chat);
  if (!desk) return;
  if (!settings.apiKey) { toast('Сначала укажите API-ключ'); return; }
  const ch = (desk.characters || []).find((c) => c.id === characterId);
  if (!ch) return;
  toast('Собираю досье…', 4000);
  const history = chat.messages.filter((m) => m.content).slice(-40)
    .map((m) => (m.role === 'user' ? 'Автор' : 'Модель') + ': ' + m.content).join('\n\n');
  try {
    const text = await aiText(
      'Ты литературный редактор. Составь краткое досье персонажа по фрагменту истории: внешность, характер, цели, тайны, отношения, манера речи. 6–10 предложений, без выдумок.',
      'Персонаж: ' + ch.name + '\n\nИстория:\n' + history,
      700
    );
    if (!text) { toast('Модель не ответила'); return; }
    if (ch.description && !(await uiConfirm('Заменить текущее описание досье?', { okText: 'Заменить', danger: false }))) return;
    ch.description = text;
    ch.updatedAt = Date.now();
    saveChat(chat);
    renderDesk();
    toast('Досье обновлено');
  } catch (e) {
    toast(e.message || 'Не удалось собрать досье', 4000);
  }
}

async function checkContinuity() {
  const chat = currentChat();
  const desk = deskOf(chat);
  if (!desk) return;
  if (!settings.apiKey) { toast('Сначала укажите API-ключ'); return; }
  toast('Проверяю континуитет…', 4000);
  const lore = (desk.lore.entries || []).map((e) => '- ' + e.name + ': ' + e.text).join('\n');
  const chars = (desk.characters || []).map((c) => '- ' + c.name + ': ' + c.description).join('\n');
  const history = chat.messages.filter((m) => m.content).slice(-24).map((m) => m.content).join('\n');
  try {
    const text = await aiText(
      'Ты редактор континуитета. Найди противоречия между каноном (лор, персонажи) и текстом истории. Верни список: что противоречит, где именно. Если противоречий нет — так и напиши. Кратко, по пунктам.',
      'КАНОН:\n' + lore + '\n' + chars + '\n\nТЕКСТ:\n' + history,
      800
    );
    openSheetHtml('Проверка континуитета', '<div class="detail"><div class="md">' + renderMarkdown(text || 'Нет ответа') + '</div></div>');
  } catch (e) {
    toast(e.message || 'Ошибка проверки', 4000);
  }
}

function openModeSheet() {
  const chat = currentChat();
  const desk = deskOf(chat);
  if (!desk) return;
  const mode = desk.mode === 'immersion' ? 'immersion' : 'edit';
  const toolNames = window.__dcTools ? window.__dcTools() : [];
  const concealTools = toolNames.filter((n) => n === 'hide_entity' || n === 'reveal_entity');
  openSheetHtml('Режим стола',
    '<div class="mode-sheet">'
    + '<div class="seg" role="group">'
    + '<button id="modeEdit" aria-pressed="' + (mode === 'edit') + '">Редактирование</button>'
    + '<button id="modeImm" aria-pressed="' + (mode === 'immersion') + '">Погружение</button>'
    + '</div>'
    + '<p class="tool-hint">В погружении скрытые локации, персонажи и связи не видны, прямые правки запрещены — только через модель. В редактировании видно и можно всё.</p>'
    + '<p class="tool-hint">Инструменты скрытия у модели: ' + (concealTools.length ? '<b class="ok-text">доступны</b>' : '<b class="warn-text">выключены</b>') + '</p>'
    + '<label class="check"><input type="checkbox" id="modeConceal"' + (settings.conceal ? ' checked' : '') + '><span>Система скрытия включена</span></label>'
    + '<p class="tool-hint">Если инструментов нет: проверьте, что «Система скрытия» включена и выбрана модель deepseek-chat (у reasoner инструменты отключены).</p>'
    + '</div>');

  document.getElementById('modeEdit')?.addEventListener('click', () => { desk.mode = 'edit'; saveChat(chat); closeEditor(); renderDesk(); renderAll(); });
  document.getElementById('modeImm')?.addEventListener('click', () => { desk.mode = 'immersion'; saveChat(chat); closeEditor(); renderDesk(); renderAll(); });
  document.getElementById('modeConceal')?.addEventListener('change', (e) => {
    settings = { ...settings, conceal: e.target.checked };
    saveSettings(settings);
    closeEditor();
    renderDesk();
    renderAll();
    toast(e.target.checked ? 'Система скрытия включена' : 'Система скрытия выключена');
  });
}

function withViewTransition(fn) {
  if (settings.ui?.viewTransitions === false || !document.startViewTransition) return fn();
  try { document.startViewTransition(fn); } catch { fn(); }
}

function openDesk(tool = 'grid') {
  if (!currentChat()) createChat();
  deskView = tool;
  elDesk().hidden = false;
  elDesk().classList.remove('dragging');
  elDesk().style.removeProperty('transform');
  requestAnimationFrame(() => elDesk().classList.add('open'));
  syncDesktopLayout();
  renderDesk();
}

function closeDesk() {
  const dsk = deskOf();
  if (dsk && dsk.query) dsk.query = '';
  const d = elDesk();
  d.classList.remove('open');
  d.classList.remove('dragging');
  d.style.removeProperty('transform');
  deskView = 'grid';
  setTimeout(() => {
    // не прятать стол, если за время анимации пользователь ушёл в другой его экран
    if (!d.classList.contains('open') && deskView === 'grid') { d.hidden = true; syncDesktopLayout(); }
  }, 280);
  syncDesktopLayout();
}

function deskBack() {
  if (deskView !== 'grid') {
    deskView = 'grid';
    renderDesk();
  } else {
    closeDesk();
  }
}

function scrollDeskBottom() {
  const b = elDeskBody();
  if (b) b.scrollTop = b.scrollHeight;
}

function renderDesk() {
  const chat = currentChat() || ensureDeskChat();
  const desk = deskOf(chat);
  if (!desk) return;
  if (elDesk().hidden) return;
  if (!deskUiMod || !invMod) {
    loadDeskModules().then(() => { if (!elDesk().hidden) renderDesk(); });
    return;
  }

  $('#deskTitle').textContent = DESK_TITLES[deskView] || 'Авторский стол';
  $('#deskSub').innerHTML = `<span>${escapeHtml(chat?.title || '')}</span>`;

  if (elDesk().hidden && desk.query) desk.query = '';
  const body = elDeskBody();
  const top = body.scrollTop;
  switch (deskView) {
    case 'notebook': body.innerHTML = deskUiMod.cardsToolHtml(desk, 'notebook'); break;
    case 'notes': body.innerHTML = deskUiMod.cardsToolHtml(desk, 'notes'); break;
    case 'lore': body.innerHTML = deskUiMod.loreHtml(desk, settings.ui); break;
    case 'inv': body.innerHTML = invMod.invHtml(desk, escapeHtml, tagChips, settings.ui); break;
    case 'dice': body.innerHTML = deskUiMod.diceHtml(desk); break;
    case 'tables': body.innerHTML = deskUiMod.tablesHtml(desk); break;
    case 'combat': body.innerHTML = deskUiMod.combatHtml(desk); break;
    case 'character': body.innerHTML = characterHtml(desk); break;
    case 'map': body.innerHTML = mapHtml(desk); break;
    case 'quests': body.innerHTML = deskUiMod.questsHtml(desk, settings.ui); break;
    case 'world': body.innerHTML = deskUiMod.worldHtml(desk, settings.ui); break;
    case 'cfg': body.innerHTML = deskCfgHtml(desk); break;
    case 'assistant': body.innerHTML = deskUiMod.assistantHtml(desk, settings); break;
    default: body.innerHTML = gridHtml(desk);
  }
  // Эксперименты/десктоп: быстрые вкладки (мобильный) или рельса инструментов (широкий экран)
  if (deskView !== 'grid') {
    if (document.body.classList.contains('wide-desktop') && settings.ui?.deskRail !== false) {
      body.innerHTML = '<div class="desk-split"><div class="desk-rail">' + deskToolsRailHtml() + '</div><div class="desk-pane">' + body.innerHTML + '</div></div>';
    } else if (settings.ui?.deskTabs === true) {
      body.innerHTML = deskQuickTabsHtml() + body.innerHTML;
    }
  }
  body.classList.toggle('immersion', !!(settings.conceal && desk.mode === 'immersion'));
  elDesk().dataset.mode = settings.conceal ? desk.mode : '';
  const modeBtn = document.getElementById('btnMode');
  if (modeBtn) {
    modeBtn.hidden = !settings.conceal;
    modeBtn.textContent = desk.mode === 'immersion' ? '🙈' : '👁';
    modeBtn.title = desk.mode === 'immersion' ? 'Погружение — нажмите для редактирования' : 'Редактирование — нажмите для погружения';
  }
  if (deskView === 'assistant') scrollDeskBottom();
  else body.scrollTop = top;
  applyLocationTint();
}

/* ------------------------------- сетка ------------------------------- */

const TILE_AREA = {
  add_lore: 'lore', lore_delete: 'lore',
  add_note: 'notes', note_delete: 'notes',
  inv_change: 'inv', inv_delete: 'inv', money_change: 'inv', add_slot: 'inv', weight_limit: 'inv',
  add_location: 'map', link_locations: 'map', move_to: 'map', location_delete: 'map',
  character_add: 'character', character_update: 'character', character_delete: 'character', relation_add: 'character', relation_delete: 'character',
  quest_add: 'quests', quest_delete: 'quests', quest_done: 'quests',
  world_set: 'world',
  roll_dice: 'dice', pick_random: 'dice',
};

function tileBadges(desk, id) {
  if (settings.ui?.badges === false) return '';
  const out = [];
  const pend = (desk.pending || []).filter((p) => TILE_AREA[p.kind] === id).length;
  if (pend) out.push('<span class="tile-badge warn">' + pend + '</span>');

  if (id === 'inv' && desk.inventory.enabled && desk.inventory.weight.enabled) {
    const active = (desk.characters || []).find((c) => c.id === desk.activeCharacter);
    const scope = desk.synergy?.charInventory
      ? desk.inventory.items.filter((i) => (i.owner || '') === (active?.id || ''))
      : desk.inventory.items;
    const total = scope.reduce((a, i) => a + (Number(i.weight) || 0) * (Number(i.qty) || 1), 0);
    const limit = (desk.synergy?.charInventory && active?.weightLimit) ? active.weightLimit : desk.inventory.weight.limit;
    if (total > limit) out.push('<span class="tile-badge danger">перегруз</span>');
  }

  if (settings.conceal && desk.mode === 'edit') {
    const hidden = id === 'map'
      ? (desk.map.nodes || []).filter((n) => n.hidden).length
      : id === 'character'
        ? (desk.characters || []).filter((c) => c.hidden).length
        : 0;
    if (hidden) out.push('<span class="tile-badge muted">скрыто ' + hidden + '</span>');
  }
  return out.join('');
}

function deskSearchResults(desk, q) {
  const needle = String(q || '').trim().toLowerCase();
  if (!needle) return '';
  const hits = [];
  const add = (icon, title, text, tool, meta) => {
    if (String(title || '').toLowerCase().includes(needle) || String(text || '').toLowerCase().includes(needle)) {
      hits.push({ icon, title, text, tool, meta });
    }
  };
  (desk.lore.entries || []).forEach((e) => add('📚', e.name, e.text, 'lore', 'лорбук'));
  (desk.notes || []).forEach((e) => add('🗒️', e.title, e.text, 'notes', 'записки'));
  (desk.inventory.items || []).forEach((e) => add('🎒', e.name, e.text, 'inv', 'инвентарь'));
  (desk.quests || []).forEach((e) => add('🎯', e.title, e.text, 'quests', 'квесты'));
  (desk.map.nodes || []).forEach((e) => add('🗺️', e.name, [e.text, e.note].filter(Boolean).join(' · '), 'map', 'карта'));
  (desk.characters || []).forEach((e) => add('🧝', e.name, e.description, 'character', 'персонажи'));

  const body = hits.length
    ? '<div class="list">' + hits.slice(0, 40).map((h) => `<div class="card search-hit">
        <div class="card-main">
          <div class="card-title">${h.icon} ${escapeHtml(h.title || '—')} <span class="card-meta">· ${h.meta}</span></div>
          ${h.text ? '<div class="card-text">' + escapeHtml(String(h.text).slice(0, 140)) + '</div>' : ''}
        </div>
        <div class="card-actions"><button class="mini-btn" data-a="tool" data-v="${h.tool}">Открыть</button></div>
      </div>`).join('') + '</div>'
    : '<div class="empty">Ничего не найдено.</div>';

  return '<div class="desk-search"><input id="deskSearch" type="search" placeholder="Поиск по столу…" value="' + escapeHtml(desk.query || '') + '"></div>' + body;
}

function gridHtml(desk) {
  const maxCtx = Number(settings.maxContext) || 64000;
  const ctx = buildDeskContext(desk, { maxContext: maxCtx, recentText: recentTextForLore(), enabled: settings.tools });
  const warn = ctx.tokens > maxCtx * 0.4;
  const as = desk.assistant;
  const asOn = assistantEnabled(desk, settings);
  const activeChar = (desk.characters || []).find((c) => c.id === desk.activeCharacter) || (desk.characters || [])[0];
  const here = (desk.map.nodes || []).find((n) => n.id === desk.map.current);
  const lastLore = (desk.lore.entries || [])[0];
  const doneQuests = (desk.quests || []).filter((q) => q.done).length;

  const all = [
    { t: 'lore', icon: ico('lore'), name: 'Лорбук', sub: lastLore ? lastLore.name : `${desk.lore.entries.length} записей` },
    { t: 'character', icon: ico('character'), name: 'Персонажи', sub: activeChar ? `${desk.characters.length} · ${activeChar.name || 'без имени'}` : 'не заданы' },
    { t: 'notes', icon: ico('notes'), name: 'Записки', sub: `${desk.notes.length} · ИИ видит` },
    { t: 'map', icon: ico('map'), name: 'Карта мира', sub: here ? `сейчас: ${here.name}` : (desk.map.nodes.length ? `${desk.map.nodes.length} локаций` : 'пусто') },
    { t: 'quests', icon: ico('quests'), name: 'Квесты', sub: `${desk.quests.filter((q) => !q.done).length} активных${doneQuests ? ' · ' + doneQuests + ' готово' : ''}` },
    { t: 'world', icon: ico('world'), name: 'Мир', sub: [desk.world.date, here?.time || desk.world.time, here?.weather || desk.world.weather].filter(Boolean).join(' · ') || 'время не задано' },
    { t: 'inv', icon: ico('inv'), name: 'Инвентарь', sub: desk.inventory.enabled ? `${desk.inventory.items.length} предметов` : 'выключен' },
    ...(desk.combat?.enabled ? [{ t: 'combat', icon: ico('combat'), name: 'Бой', sub: desk.combat.active ? `раунд ${desk.combat.round}` : 'не начат' }] : []),
    { t: 'dice', icon: ico('dice'), name: 'Кубики', sub: desk.rng.log[0] ? desk.rng.log[0].detail : 'журнал пуст' },
    { t: 'tables', icon: '📋', name: 'Таблицы', sub: (desk.tables || []).length ? (desk.tables || []).length + ' таблиц' : 'пока пусто' },
    { t: 'notebook', icon: ico('notebook'), name: 'Блокнот', sub: `${desk.notebook.length} записей · ИИ не видит` },
    { t: 'assistant', icon: ico('assistant'), name: 'ИИ-помощник', sub: asOn ? `${as.messages.length} сообщений` : 'не настроен' },
    { t: 'cfg', icon: ico('cfg'), name: 'Настройки стола', sub: 'инструменты и анимации' },
  ];

  const sections = [
    { title: 'История', ids: ['lore', 'character', 'notes'] },
    { title: 'Мир', ids: ['map', 'quests', 'world'] },
    { title: 'Имущество', ids: ['inv'] },
    { title: 'Инструменты', ids: ['dice', 'tables', 'combat', 'notebook', 'assistant', 'cfg'] },
  ];

  const tileHtml = (x) => `<button class="tile${x.t === 'inv' && !desk.inventory.enabled ? ' off' : ''}${x.t === 'assistant' && !asOn ? ' off' : ''}" data-a="tool" data-v="${x.t}">
      <span class="tile-icon">${x.icon}</span>
      <span class="tile-name">${x.name}</span>
      <span class="tile-sub"${settings.ui?.previews === false ? ' hidden' : ''}>${escapeHtml(x.sub)}</span>
      ${tileBadges(desk, x.t)}
    </button>`;

  if (desk.query && String(desk.query).trim()) {
    return '<div class="tool">' + deskSearchResults(desk, desk.query) + '</div>';
  }
  const searchBar = '<div class="desk-search"><input id="deskSearch" type="search" placeholder="Поиск по столу…" value="' + escapeHtml(desk.query || '') + '"></div>';

  const useSections = settings.ui?.deskSections !== false;
  if (!useSections) {
    const tiles = all.filter((x) => x.t === 'cfg' || toolVisible(x.t));
    return searchBar + '<div class="desk-grid">' + tiles.map(tileHtml).join('') + '</div>';
  }

  const blocks = sections.map((sec) => {
    const tiles = sec.ids.map((id) => all.find((x) => x.t === id)).filter((x) => x && (x.t === 'cfg' || toolVisible(x.t)));
    if (!tiles.length) return '';
    return '<section class="grid-section"><h4 class="grid-title">' + sec.title + '</h4><div class="grid-tiles">' + tiles.map(tileHtml).join('') + '</div></section>';
  }).join('');

  return searchBar + '<div class="desk-grid">' + blocks
    + (warn ? '<p class="grid-warn">Контекст стола занимает ~' + Math.round(ctx.tokens / maxCtx * 100) + '% окна — часть может не попасть в запрос.</p>' : '')
    + '</div>';
}

/* ------------------------------- инвентарь ------------------------------- */

/* --------------------------------- кубики --------------------------------- */

/** Итог броска «докручивается» случайными гранями, затем встаёт финальное число. */
function animateDiceResult(res) {
  const el = $('.dice-result');
  if (!el || !res) return;
  const final = String(res.total);
  const reduced = settings.animations === 'none' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (reduced) { el.textContent = final; return; }
  const parsed = parseDice(res.notation);
  const sides = parsed?.sides || 20;
  const t0 = performance.now();
  const dur = 380;
  const hasCrit = el.classList.contains('crit-flash') || el.classList.contains('crit-pulse') || el.classList.contains('crit-shake');
  if (!hasCrit) el.classList.add('rolling');
  const tick = (t) => {
    const p = Math.min(1, (t - t0) / dur);
    if (p < 1) {
      el.textContent = String(1 + Math.floor(Math.random() * sides));
      requestAnimationFrame(tick);
    } else {
      el.textContent = final;
      el.classList.remove('rolling');
    }
  };
  requestAnimationFrame(tick);
}

function maybeCrit(desk, res) {
  if (!res || !res.ok) return;
  const crit = (desk.rng.crit) || { value: 20, sides: 20, style: 'flash' };
  const parsed = parseDice(res.notation);
  if (!parsed) return;
  if (parsed.sides !== Number(crit.sides) || res.total !== Number(crit.value)) return;
  const el = $('.dice-result');
  if (el) {
    el.classList.remove('crit-flash', 'crit-pulse', 'crit-shake');
    void el.offsetWidth;
    el.classList.add('crit-' + (['flash', 'pulse', 'shake'].includes(crit.style) ? crit.style : 'flash'));
  }
  if (navigator.vibrate && navigator.userActivation?.isActive) navigator.vibrate([20, 30, 20]);
}

/* ------------------------------- помощник ------------------------------- */

/* -------------------------------- редактор -------------------------------- */

function closeEditor() {
  $('#deskEditor').hidden = true;
}

function openEditor({ title, fields, onSave }) {
  $('#editorTitle').textContent = title;
  const body = $('#editorBody');

  body.innerHTML = fields.map((f) => {
    if (f.type === 'textarea') {
      return `<section class="field"><label>${escapeHtml(f.label)}</label><textarea data-k="${f.key}" rows="${f.rows || 5}" placeholder="${escapeHtml(f.placeholder || '')}">${escapeHtml(f.value ?? '')}</textarea></section>`;
    }
    if (f.type === 'select') {
      return `<section class="field"><label>${escapeHtml(f.label)}</label><select data-k="${f.key}">${f.options.map((o) => `<option value="${escapeHtml(o)}"${o === f.value ? ' selected' : ''}>${escapeHtml(o)}</option>`).join('')}</select></section>`;
    }
    if (f.type === 'checkbox') {
      return `<label class="check"><input type="checkbox" data-k="${f.key}"${f.value ? ' checked' : ''}><span>${escapeHtml(f.label)}</span></label>`;
    }
    if (f.type === 'password') {
      return `<section class="field"><label>${escapeHtml(f.label)}</label><input type="password" data-k="${f.key}" value="${escapeHtml(f.value ?? '')}" placeholder="${escapeHtml(f.placeholder || '')}" autocomplete="off" spellcheck="false"></section>`;
    }
    if (f.type === 'number') {
      return `<section class="field"><label>${escapeHtml(f.label)}</label><input type="number" data-k="${f.key}" value="${escapeHtml(String(f.value ?? ''))}" min="${f.min ?? ''}" max="${f.max ?? ''}" step="${f.step ?? ''}"></section>`;
    }
    return `<section class="field"><label>${escapeHtml(f.label)}</label><input type="text" data-k="${f.key}" value="${escapeHtml(f.value ?? '')}" placeholder="${escapeHtml(f.placeholder || '')}"></section>`;
  }).join('') + '<div class="row-btns editor-actions"><button class="btn primary" id="editorSave">Сохранить</button></div>';

  $('#editorSave').onclick = async () => {
    const values = {};
    $$('[data-k]', body).forEach((n) => {
      values[n.dataset.k] = n.type === 'checkbox' ? n.checked : n.type === 'number' ? Number(n.value) : n.value;
    });
    const ok = await onSave(values);
    if (ok !== false) closeEditor();
  };

  $('#deskEditor').hidden = false;
}

function parseStats(text) {
  return String(text || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const i = line.indexOf(':');
      return i > 0
        ? { k: line.slice(0, i).trim(), v: line.slice(i + 1).trim() }
        : { k: line, v: '' };
    });
}

function parseTagList(text) {
  return String(text || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((part) => {
      const i = part.lastIndexOf(':');
      if (i > 0) {
        const raw = part.slice(i + 1).trim();
        if (/^#?[0-9a-f]{3,8}$/i.test(raw)) {
          return { name: part.slice(0, i).trim(), color: raw.startsWith('#') ? raw : '#' + raw };
        }
      }
      return { name: part, color: '' };
    });
}

function tagText(item) {
  return (item?.tags || []).map((t) => (typeof t === 'string' ? t : (t.color ? t.name + ':' + t.color : t.name))).join(', ');
}

function tagChips(item, escapeHtml) {
  const tags = item?.tags || [];
  if (!tags.length) return '';
  return '<div class="tags">' + tags.map((t) => {
    const name = typeof t === 'string' ? t : t.name;
    const color = typeof t === 'string' ? '' : t.color;
    return '<span class="tag" data-tag="' + escapeHtml(name) + '"' + (color ? ' style="color:' + escapeHtml(color) + ';border-color:' + escapeHtml(color) + '"' : '') + '>' + escapeHtml(name) + '</span>';
  }).join('') + '</div>';
}

function openEntryEditor(kind, id) {
  const chat = currentChat();
  const desk = deskOf(chat);
  if (!desk) return;

  const isLore = kind === 'lore';
  const isInv = kind === 'inv';
  const isNote = kind === 'notes';
  const arr = isLore ? desk.lore.entries : isInv ? desk.inventory.items : desk[kind];
  const item = arr.find((x) => x.id === id) || null;
  const advanced = desk.lore.mode === 'advanced';

  const fields = isLore
    ? [
      { key: 'name', label: 'Название', value: item?.name || '' },
      ...(advanced ? [{ key: 'category', label: 'Категория', type: 'select', options: ['', ...LORE_CATEGORIES], value: item?.category || '' }] : []),
      { key: 'text', label: 'Описание', type: 'textarea', rows: 6, value: item?.text || '' },
      ...(advanced ? [
        { key: 'tags', label: 'Теги через запятую', value: item?.tags || '' },
        { key: 'hidden', label: 'Скрыть из контекста модели', type: 'checkbox', value: !!item?.hidden },
      ] : []),
    ]
    : isInv
      ? [
        { key: 'name', label: 'Название', value: item?.name || '' },
        { key: 'qty', label: 'Количество', type: 'number', min: 0, value: item?.qty ?? 1 },
        { key: 'text', label: 'Описание', type: 'textarea', rows: 3, value: item?.text || '' },
        {
          key: 'stats',
          label: 'ТТХ (по строке «ключ: значение»)',
          type: 'textarea',
          rows: 3,
          placeholder: 'урон: 2d6\nредкость: редкий',
          value: (item?.stats || []).map((s) => `${s.k}: ${s.v}`).join('\n'),
        },
        ...(desk.inventory.weight.enabled ? [{ key: 'weight', label: 'Вес за штуку, кг', type: 'number', step: '0.1', value: item?.weight ?? 0 }] : []),
        ...(false ? [{ key: 'slot', label: 'Слот', type: 'select', options: ['', ...(desk.inventory.slots || []).map((s) => s.name)], value: (desk.inventory.slots || []).find((s) => s.id === item?.slot)?.name || '' }] : []),
        ...(desk.synergy?.charInventory ? [{ key: 'owner', label: 'Чей предмет', type: 'select', options: ['', ...(desk.characters || []).map((c) => c.name)], value: (desk.characters || []).find((c) => c.id === item?.owner)?.name || '' }] : []),
        { key: 'tags', label: 'Теги через запятую (можно «тег:#ffcc00»)', type: 'text', value: tagText(item) },
      ]
      : [
        { key: 'title', label: 'Заголовок', value: item?.title || '' },
        { key: 'text', label: 'Текст', type: 'textarea', rows: 6, value: item?.text || '' },
      ];

  openEditor({
    title: item ? 'Изменить' : isNote ? 'Новая записка' : isLore ? 'Новая запись' : 'Новый предмет',
    fields,
    onSave: async (v) => {
      if (isLore && !item) {
        const key = String(v.name || '').trim().toLowerCase();
        const dup = desk.lore.entries.find((e) => String(e.name || '').trim().toLowerCase() === key);
        if (dup && !(await uiConfirm('Запись «' + dup.name + '» уже есть. Создать ещё одну?', { okText: 'Создать ещё', danger: false }))) return false;
      }
      if (item) {
        if (isLore) { item.name = v.name || 'Без названия'; item.category = v.category || ''; item.tags = v.tags || ''; item.hidden = !!v.hidden; }
        else if (isInv) {
          item.name = v.name || 'Предмет';
          item.qty = Number(v.qty) || 0;
          item.weight = Number(v.weight) || 0;
          item.stats = parseStats(v.stats);
          item.tags = parseTagList(v.tags);
          if (Object.prototype.hasOwnProperty.call(v, 'slot')) {
            const slot = (desk.inventory.slots || []).find((s) => s.name === v.slot);
            item.slot = slot ? slot.id : '';
          }
          item.owner = (desk.characters || []).find((c) => c.name === v.owner)?.id || '';
        } else item.title = v.title || 'Без названия';
        item.text = v.text || '';
        item.updatedAt = Date.now();
      } else {
        if (isLore) desk.lore.entries.push({ id: uid(), name: v.name || 'Без названия', text: v.text || '', category: v.category || '', tags: v.tags || '', hidden: !!v.hidden, pinned: false, updatedAt: Date.now() });
        else if (isInv) desk.inventory.items.push({
          id: uid(), name: v.name || 'Предмет', qty: Number(v.qty) || 1, text: v.text || '',
          weight: Number(v.weight) || 0, stats: parseStats(v.stats),
          tags: parseTagList(v.tags),
          owner: (desk.characters || []).find((c) => c.name === v.owner)?.id || '',
          slot: (desk.inventory.slots || []).find((s) => s.name === v.slot)?.id || '',
          updatedAt: Date.now(),
        });
        else desk[kind].push({ id: uid(), title: v.title || 'Без названия', text: v.text || '', pinned: false, updatedAt: Date.now() });
      }
      saveChat(chat);
      renderDesk();
    },
  });
}

/* ------------------------------ журнал ------------------------------ */

function openJournal() {
  const desk = deskOf();
  if (!desk) return;
  const rows = desk.journal.length
    ? `<div class="list">${desk.journal.map((j) => `
      <div class="card">
        <div class="card-main">
          <div class="card-title">${escapeHtml(j.summary)}</div>
          <div class="card-meta">${new Date(j.ts).toLocaleString('ru-RU')} · ${escapeHtml(j.area)}${j.undone ? ' · отменено' : ''}</div>
        </div>
        ${j.undone ? '' : `<button class="mini-btn" data-undo="${escapeHtml(j.id)}">Отменить</button>`}
      </div>`).join('')}</div>`
    : '<div class="empty">Пока никаких правок. Здесь появятся изменения лорбука и инвентаря — каждое можно отменить.</div>';

  openSheetHtml('Журнал правок', rows);
}

/**
 * «Что видит модель»: точный запрос ближайшей генерации — системный
 * промпт с материалами стола, обрезанная история, схемы инструментов,
 * токены по каждому сообщению и полный JSON payload.
 */
function openRawPayload() {
  const chat = currentChat();
  if (!chat) { toast('Нет активного чата'); return; }
  const pendingAsst = [...chat.messages].reverse().find((m) => m.role === 'assistant' && m.pending) || null;
  const prep = prepareRequest(chat, pendingAsst);
  const msgs = prep.built.messages;
  const tokOf = (content) => estimateTokens(content) + MSG_OVERHEAD;
  const sysTok = msgs.filter((m) => m.role === 'system').reduce((a, m) => a + tokOf(m.content), 0);
  const histMsgs = msgs.filter((m) => m.role !== 'system');
  const histTok = histMsgs.reduce((a, m) => a + tokOf(m.content), 0);
  const toolsTok = toolsTokens(prep.tools);
  const total = sysTok + histTok + toolsTok;
  const reserve = Math.min(Number(settings.maxTokens) || 4096, Math.max(0, prep.maxContext - 1500));
  const pct = prep.maxContext ? Math.min(100, Math.round((total / prep.maxContext) * 100)) : 0;
  const fmt = (n) => '~' + Math.round(n).toLocaleString('ru-RU');
  const row = (k, v) => '<div class="raw-row"><span>' + escapeHtml(k) + '</span><b>' + v + '</b></div>';
  const roleName = { system: 'система', user: 'вы', assistant: 'модель', tool: 'инструмент' };

  const rows = msgs.map((m, i) => {
    const preview = String(m.content || '').replace(/\s+/g, ' ').trim().slice(0, 90);
    return '<details class="raw-msg" data-raw-idx="' + i + '"' + (i === 0 ? ' open' : '') + '><summary>'
      + '<span class="raw-role r-' + escapeHtml(m.role) + '">' + escapeHtml(roleName[m.role] || m.role) + '</span>'
      + '<span class="raw-tok">' + fmt(tokOf(m.content)) + ' ток.</span>'
      + '<span class="raw-preview">' + escapeHtml(preview || '…') + '</span>'
      + '</summary><pre class="raw-pre" hidden></pre></details>';
  }).join('');

  // temperature зеркалит api.js: там всегда число (для reasoner подставляется 0.7)
  const buildJson = () => {
    const jsonObj = {
      model: prep.model,
      messages: msgs,
      stream: true,
      temperature: typeof settings.temperature === 'number' ? settings.temperature : 0.7,
      max_tokens: Number(settings.maxTokens) || 4096,
    };
    if (prep.tools.length) { jsonObj.tools = prep.tools; jsonObj.tool_choice = 'auto'; }
    return JSON.stringify(jsonObj, null, 2);
  };

  const html = '<div class="detail raw-view">'
    + '<div class="raw-summary">'
    + row('Модель', escapeHtml(prep.model) + (prep.reasoner ? ' (reasoner: без инструментов)' : ''))
    + row('Системный промпт', fmt(sysTok) + ' ток.')
    + row('Материалы стола в нём', fmt(prep.deskTokens) + ' ток.')
    + row('История в запросе', histMsgs.length + ' сообщ. · ' + fmt(histTok) + (prep.built.dropped ? ' · отброшено ранних: ' + prep.built.dropped : ''))
    + row('Инструменты', prep.tools.length + ' схем · ' + fmt(toolsTok) + ' ток.')
    + row('Итого', fmt(total) + ' ток. из окна ' + prep.maxContext.toLocaleString('ru-RU'))
    + '</div>'
    + '<div class="raw-bar" aria-hidden="true"><i style="width:' + pct + '%"></i></div>'
    + '<p class="tool-hint">Оценки приблизительные (наш эстиматор ±15%): реальный токенизатор провайдера считает иначе. Каждый tool-раунд отправляет запрос заново. Резерв на ответ сейчас: ~' + reserve.toLocaleString('ru-RU') + ' ток.</p>'
    + rows
    + '<details class="raw-msg" data-raw-json="1"><summary><span class="raw-role r-system">JSON</span><span class="raw-tok">' + fmt(total) + ' ток.</span><span class="raw-preview">полный запрос как есть</span></summary>'
    + '<pre class="raw-pre" hidden></pre></details>'
    + '</div>';
  openSheetHtml('Что видит модель', html);
  // тела сообщений и JSON собираем лениво при первом раскрытии:
  // на длинных чатах полный innerHTML ломал бы вкладку
  const fillRaw = (det) => {
    const pre = det.querySelector('pre.raw-pre');
    if (!pre || pre.dataset.filled) return;
    pre.dataset.filled = '1';
    pre.hidden = false;
    pre.textContent = det.dataset.rawJson ? buildJson() : (msgs[Number(det.dataset.rawIdx)]?.content || '');
  };
  const editorBody = document.getElementById('editorBody');
  const firstDet = editorBody.querySelector('details.raw-msg');
  editorBody.querySelectorAll('details.raw-msg').forEach((det) => {
    det.addEventListener('toggle', () => { if (det.open) fillRaw(det); });
  });
  if (firstDet) fillRaw(firstDet);
}

function openSheetHtml(title, html) {
  $('#editorTitle').textContent = title;
  $('#editorBody').innerHTML = html;
  $('#deskEditor').hidden = false;
}

/** Краткая история версий для кнопки «Что нового» в настройках. Новые записи — сверху. */
const CHANGELOG = [
  {
    v: '1.35.0', date: '2026-12-14',
    items: [
      'Сохранность истории: если IndexedDB временно недоступна при запуске, первое сохранение больше не заменяет прежние чаты. Восстановление объединяет обе копии, а при недоступности основной истории синхронизация ждёт.',
      'Восстановленный из резервной копии чат больше не исчезает после синхронизации; одноимённые записи не склеиваются по времени.',
      '«Стоп» теперь обрывает и чтение ответа, и ожидание повторного запроса; повторы не отправляются после отмены.',
      'Модель умеет создавать связи между персонажами через relation_add; связи с самим собой и дубли отклоняются, правка идёт через права персонажей и журнал.',
      'При раздельном инвентаре ИИ меняет предметы только активного персонажа (раньше мог задеть одноимённые вещи других).',
      'Лорбук отправляется модели, пока занимает до 25% окна контекста (раньше потолок был 6000 токенов независимо от окна).',
      'Длинные варианты в опроснике видны целиком и уходят модели полностью.',
    ],
  },
  {
    v: '1.34.2', date: '2026-12-13',
    items: [
      'Оптимизации: ленивая загрузка модулей стола, инкрементальный рендер стриминга, per-message хранилище IndexedDB, минифицированная сборка для Pages, скриншоты в WebP.',
      'Фикс гонки закрытия стола: таймаут больше не прячет панель, если за время анимации открыли другой экран стола.',
    ],
  },
  {
    v: '1.34.1', date: '2026-12-13',
    items: [
      'Усиление синхронизации: снимок при выгрузке всегда получает метку времени не раньше облачного (страховка от расхождения часов устройств), ответы синхронизации не кэшируются.',
    ],
  },
  {
    v: '1.34.0', date: '2026-12-13',
    items: [
      'Синхронизация устройств через Cloudflare Worker + KV: шифрованный снимок по кодовой фразе, автоматическая выгрузка после изменений и подтяжка при старте (Настройки → Данные и копии).',
    ],
  },
  {
    v: '1.33.2', date: '2026-12-13',
    items: [
      'Эксперименты вынесены в отдельный блок настроек: палитра Ctrl+K, десктопная раскладка и рельса стола теперь включаются и выключаются по отдельности.',
    ],
  },
  {
    v: '1.33.1', date: '2026-12-13',
    items: [
      'Фикс ресайза: при возврате окна с широкого экрана на узкий панель чатов больше не остаётся невидимым слоем поверх приложения.',
    ],
  },
  {
    v: '1.33.0', date: '2026-12-13',
    items: [
      'Пресеты интерфейса в настройках: Минимальный, Обычный и Полный — одним нажатием.',
      'Эксперименты под тумблерами: пишущий экран, HUD-строка, лоток кубиков, ссылки-сущности, diff версий, фон-карта и другие.',
      'Десктопный интерфейс на широких экранах: чаты слева, стол — панелью справа, палитра Ctrl+K и ресайз панелей.',
    ],
  },
  {
    v: '1.32.3', date: '2026-12-13',
    items: [
      'Фикс смешанного кэша после обновления: разметка и код всегда проверяются на сервере, кнопка «Что нового» больше не останется без обработчика.',
    ],
  },
  {
    v: '1.32.2', date: '2026-12-13',
    items: [
      'Кнопка «Что нового» в настройках — эта самая история версий.',
    ],
  },
  {
    v: '1.32.1', date: '2026-12-13',
    items: [
      'Исправления по аудиту: битый импорт больше не ломает загрузку приложения и сам чат.',
      'Права модели не открываются на мусоре из импорта; ключ помощника не попадает в резервные копии.',
      'Импорт стола — с подтверждением; честное «не сохранено» при переполнении хранилища.',
      'Обрыв стрима больше не выдаётся за завершённый ответ.',
    ],
  },
  {
    v: '1.32.0', date: '2026-12-13',
    items: [
      'Учёт стоимости: цены за токены, валюта и бюджет — в настройках; суммы в статистике чата.',
      'Текст из системного «Поделиться» приходит в черновик нового чата.',
      'Усилены CSP, локальный сервер и прокси; добавлен CI и линтер.',
      'app.js порезан на модули: утилиты, иконки, диалоги, рендереры стола.',
    ],
  },
  {
    v: '1.31.1', date: '2026-12-12',
    items: [
      'Аудит сырого запроса: экран «Что видит модель» показывает точный payload.',
    ],
  },
  {
    v: '1.30.1', date: '2026-12-11',
    items: [
      'Страницы настроек по категориям, окно виртуализации 120 сообщений, тумблер фона.',
      'Мобильные и перф-фиксы.',
    ],
  },
  {
    v: '1.28.6', date: '2026-12-11',
    items: [
      'Оформление сообщений, мобильный аудит, таблицы и анимации.',
    ],
  },
  {
    v: '1.28.0', date: '2026-12-10',
    items: [
      'Псевдо-стриминг, фон карты, таблицы случайных событий, свои диалоги.',
    ],
  },
  {
    v: '1.27.1', date: '2026-12-10',
    items: [
      'Пошаговый опросник, настройки по категориям, виртуализация длинных чатов.',
    ],
  },
  {
    v: '1.26.1', date: '2026-12-09',
    items: [
      'Опросник ask_user, права ИИ на стол и надёжность хранения.',
    ],
  },
];

function openChangelog() {
  const html = '<div class="changelog">'
    + CHANGELOG.map((entry) => {
      const current = entry.v === APP_VERSION;
      return '<div class="card"><div class="card-main">'
        + '<div class="card-title">v' + escapeHtml(entry.v)
        + ' <span class="card-meta">' + escapeHtml(entry.date) + '</span>'
        + (current ? ' <span class="badge">сейчас</span>' : '')
        + '</div>'
        + '<ul class="changelog-list">'
        + entry.items.map((item) => '<li>' + escapeHtml(item) + '</li>').join('')
        + '</ul>'
        + '</div></div>';
    }).join('')
    + '</div>';
  openSheetHtml('Что нового', html);
}

/* ================= эксперименты и десктоп (1.33) ================= */

function renderHudStrip() {
  const elx = document.getElementById('hudStrip');
  if (!elx) return;
  if (settings.ui?.hudStrip !== true) { elx.hidden = true; elx.innerHTML = ''; return; }
  const desk = currentChat()?.desk;
  const chips = [];
  if (desk) {
    const node = desk.map?.enabled ? (desk.map.nodes || []).find((n) => n.id === desk.map.current) : null;
    if (node) chips.push({ tool: 'map', label: '📍 ' + node.name, extra: node.weather || desk.world?.weather || '' });
    const quest = (desk.quests || []).find((q) => !q.done);
    if (quest) chips.push({ tool: 'quests', label: '🎯 ' + quest.title, extra: '' });
    if (desk.inventory?.money?.enabled) {
      const active = (desk.characters || []).find((c) => c.id === desk.activeCharacter);
      const money = desk.synergy?.charInventory && active ? active.money : desk.inventory.money;
      chips.push({ tool: 'inv', label: `💰 ${money?.name || 'золото'}: ${money?.amount ?? 0}`, extra: '' });
    }
  }
  if (!chips.length) { elx.hidden = true; elx.innerHTML = ''; return; }
  elx.hidden = false;
  elx.innerHTML = chips.map((c) => `<button type="button" class="hud-chip" data-hud="${escapeHtml(c.tool)}">${escapeHtml(c.label)}${c.extra ? ' · ' + escapeHtml(c.extra) : ''}</button>`).join('');
}

function renderDiceTray() {
  const elx = document.getElementById('diceTray');
  if (!elx) return;
  if (settings.ui?.diceTray !== true || settings.tools?.dice === false) { elx.hidden = true; return; }
  const last = currentChat()?.desk?.rng?.last;
  elx.hidden = false;
  elx.innerHTML = `<span class="tray-last">${last ? '🎲 ' + escapeHtml(last.detail || String(last.total)) : 'Лоток кубиков'}</span>`
    + ['d20', 'd6', 'd100'].map((n) => `<button type="button" class="mini-btn" data-dicetray="${n}">${n}</button>`).join('')
    + '<button type="button" class="mini-btn" data-dicetray-open="1">Стол</button>';
}

function openWriter() {
  openSheetHtml('Пишущий экран',
    '<textarea id="writerText" class="writer-text" placeholder="Пишите сцену здесь — текст сразу попадает в композер"></textarea>'
    + '<div class="writer-row"><span id="writerCount" class="writer-count"></span>'
    + '<button type="button" class="btn primary" id="writerInsert">Вставить в композер</button></div>');
  const ta = document.getElementById('writerText');
  if (!ta) return;
  ta.value = el.input.value || '';
  const upd = () => {
    el.input.value = ta.value;
    autoGrow();
    const words = ta.value.trim() ? ta.value.trim().split(/\s+/).length : 0;
    const cnt = document.getElementById('writerCount');
    if (cnt) cnt.textContent = words + ' слов · ' + ta.value.length + ' симв.';
  };
  ta.addEventListener('input', upd);
  upd();
  document.getElementById('writerInsert')?.addEventListener('click', () => {
    $('#deskEditor').hidden = true;
    el.input.focus();
  });
  ta.focus();
}

function paletteItems(q = '') {
  const query = String(q || '').toLowerCase().trim();
  const items = [];
  for (const c of chats) items.push({ kind: 'chat', id: c.id, title: c.title || 'Без названия', hint: 'Чат' });
  for (const [id, label] of TOOL_LABELS) {
    if (toolVisible(id)) items.push({ kind: 'tool', id, title: label, hint: 'Авторский стол' });
  }
  items.push({ kind: 'action', id: 'newchat', title: 'Новый чат', hint: 'Действие' });
  items.push({ kind: 'action', id: 'settings', title: 'Настройки', hint: 'Действие' });
  items.push({ kind: 'action', id: 'changelog', title: 'Что нового', hint: 'Действие' });
  items.push({ kind: 'action', id: 'diagnostics', title: 'Диагностика', hint: 'Действие' });
  items.push({ kind: 'action', id: 'backup', title: 'Резервная копия', hint: 'Действие' });
  items.push({ kind: 'action', id: 'deskgrid', title: 'Авторский стол (сетка)', hint: 'Действие' });
  return query ? items.filter((i) => (i.title + ' ' + i.hint).toLowerCase().includes(query)) : items;
}

function runPaletteItem(kind, id) {
  $('#deskEditor').hidden = true;
  if (kind === 'chat') { if ($('#settings')) $('#settings').hidden = true; openChat(id); return; }
  if (kind === 'tool') { openDesk(id); return; }
  if (id === 'newchat') { createChat(); renderAll(); }
  else if (id === 'settings') openSettings();
  else if (id === 'changelog') openChangelog();
  else if (id === 'diagnostics') document.getElementById('btnDiagnostics')?.click();
  else if (id === 'backup') exportAll();
  else if (id === 'deskgrid') openDesk('grid');
}

function openPalette() {
  openSheetHtml('Команды и поиск',
    '<input id="palInput" class="pal-input" type="search" placeholder="Чат, инструмент стола, действие…" autocomplete="off">'
    + '<div id="palList" class="list"></div>');
  const input = document.getElementById('palInput');
  const list = document.getElementById('palList');
  if (!input || !list) return;
  const render = () => {
    const items = paletteItems(input.value).slice(0, 40);
    list.innerHTML = items.length
      ? items.map((i) => `<button type="button" class="card pal-item" data-palkind="${escapeHtml(i.kind)}" data-palid="${escapeHtml(i.id)}"><div class="card-main"><div class="card-title">${escapeHtml(i.title)}</div><div class="card-meta">${escapeHtml(i.hint)}</div></div></button>`).join('')
      : '<p class="tool-hint">Ничего не найдено</p>';
    list.querySelectorAll('[data-palkind]').forEach((b) => b.addEventListener('click', () => runPaletteItem(b.dataset.palkind, b.dataset.palid)));
  };
  input.addEventListener('input', render);
  render();
  input.focus();
}

/** Подсветка имён персонажей/локаций из стола в готовом тексте ИИ (эксперимент). */
function processEntityLinks(rootEl) {
  if (!rootEl || settings.ui?.entityLinks !== true) return;
  const desk = currentChat()?.desk;
  if (!desk) return;
  const ents = [];
  for (const c of desk.characters || []) {
    const name = String(c.name || '').trim();
    if (name.length >= 3) ents.push({ name, kind: 'character', id: c.id });
  }
  for (const n of desk.map?.nodes || []) {
    const name = String(n.name || '').trim();
    if (name.length >= 3) ents.push({ name, kind: 'map', id: n.id });
  }
  if (!ents.length) return;
  ents.sort((a, b) => b.name.length - a.name.length);
  const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      const p = node.parentElement;
      if (!p || p.closest('code, pre, a, button, .ent-link')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const textNodes = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode);
  for (const node of textNodes) {
    let rest = node.nodeValue;
    const frag = document.createDocumentFragment();
    let changed = false;
    while (rest) {
      let best = null;
      let bestIdx = -1;
      for (const e of ents) {
        const idx = rest.indexOf(e.name);
        if (idx >= 0 && (bestIdx < 0 || idx < bestIdx || (idx === bestIdx && e.name.length > best.name.length))) { best = e; bestIdx = idx; }
      }
      if (!best) break;
      if (bestIdx > 0) frag.appendChild(document.createTextNode(rest.slice(0, bestIdx)));
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ent-link';
      btn.dataset.entKind = best.kind;
      btn.dataset.entId = best.id;
      btn.textContent = best.name;
      frag.appendChild(btn);
      rest = rest.slice(bestIdx + best.name.length);
      changed = true;
    }
    if (changed) {
      if (rest) frag.appendChild(document.createTextNode(rest));
      node.replaceWith(frag);
    }
  }
}

/** Сравнение двух версий ответа: подсветка слов, которых нет в другой версии (без учёта порядка). */
function openVersionDiff(msgId) {
  const chat = currentChat();
  const m = chat?.messages.find((x) => x.id === msgId);
  const vs = m?.versions;
  if (!m || !Array.isArray(vs) || vs.length < 2) return;
  let curIdx = Math.min(Math.max(0, m.vIndex || 0), vs.length - 1);
  let prevIdx = curIdx > 0 ? curIdx - 1 : 0;
  if (curIdx === prevIdx) curIdx = prevIdx + 1;
  const render = (text, otherText, cls) => {
    const counts = new Map();
    for (const w of String(otherText || '').split(/\s+/).filter(Boolean)) counts.set(w, (counts.get(w) || 0) + 1);
    return String(text || '').split(/(\s+)/).map((tok) => {
      if (!tok.trim()) return escapeHtml(tok);
      const left = counts.get(tok) || 0;
      if (left > 0) { counts.set(tok, left - 1); return escapeHtml(tok); }
      return '<span class="' + cls + '">' + escapeHtml(tok) + '</span>';
    }).join('');
  };
  const prevV = vs[prevIdx] || {};
  const currV = vs[curIdx] || {};
  const html = '<p class="tool-hint">Подсветка по словам без учёта порядка: <span class="vd-add">новое</span> — только во второй версии, <span class="vd-del">убрано</span> — только в первой.</p>'
    + '<div class="vdiff-grid">'
    + '<div class="vdiff-col"><h4>Версия ' + (prevIdx + 1) + '</h4><div class="vdiff-text">' + render(prevV.content, currV.content, 'vd-del') + '</div></div>'
    + '<div class="vdiff-col"><h4>Версия ' + (curIdx + 1) + '</h4><div class="vdiff-text">' + render(currV.content, prevV.content, 'vd-add') + '</div></div>'
    + '</div>';
  openSheetHtml('Сравнение версий', html);
}

function showCoachIfFirst() {
  if (settings.ui?.coachMarks === false) return;
  let seen = false;
  try { seen = !!getMeta().coachSeen; } catch { return; }
  if (seen) return;
  const bar = document.getElementById('coachBar');
  if (bar) bar.hidden = false;
}

let tocChapters = [];
function updateTocHandle() {
  const h = document.getElementById('tocHandle');
  if (!h) return;
  const sc = el.scroller;
  const max = sc.scrollHeight - sc.clientHeight;
  const pct = max > 0 ? Math.min(1, Math.max(0, sc.scrollTop / max)) : 0;
  h.style.top = 'calc(' + (pct * 100).toFixed(1) + '% - 11px)';
  h.setAttribute('aria-valuenow', String(Math.round(pct * 100)));
}
function syncTocScrubber() {
  const elx = document.getElementById('tocScrubber');
  if (!elx) return;
  const on = settings.ui?.tocScrubber === true && (currentChat()?.messages?.length || 0) > 3;
  elx.hidden = !on;
  if (on) {
    tocChapters = extractChapters(currentChat());
    elx.hidden = tocChapters.length === 0;
    if (!elx.hidden) updateTocHandle();
  }
}
function initTocScrubber() {
  const rootEl = document.getElementById('tocScrubber');
  const handle = document.getElementById('tocHandle');
  if (!rootEl || !handle) return;
  let drag = null;
  handle.addEventListener('pointerdown', (e) => {
    if (settings.ui?.tocScrubber !== true) return;
    drag = { idx: -1 };
    try { handle.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    e.preventDefault();
  });
  handle.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const r = rootEl.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientY - r.top) / Math.max(1, r.height)));
    const idx = tocChapters.length ? Math.round(ratio * (tocChapters.length - 1)) : -1;
    drag.idx = idx;
    handle.style.top = 'calc(' + (ratio * 100).toFixed(1) + '% - 11px)';
    const lab = document.getElementById('tocLabel');
    if (lab && idx >= 0) { lab.hidden = false; lab.textContent = tocChapters[idx].text || ''; }
  });
  const end = () => {
    if (!drag) return;
    const idx = drag.idx;
    drag = null;
    const lab = document.getElementById('tocLabel');
    if (lab) lab.hidden = true;
    if (idx >= 0 && tocChapters[idx]) scrollToChapter(tocChapters[idx].msgId, tocChapters[idx].text);
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  let tick = false;
  el.scroller.addEventListener('scroll', () => {
    if (tick) return;
    tick = true;
    requestAnimationFrame(() => {
      tick = false;
      if (settings.ui?.tocScrubber === true && !document.getElementById('tocScrubber')?.hidden) updateTocHandle();
    });
  }, { passive: true });
}

/* ---------------- десктопный layout ≥1280 ---------------- */

const mqWide = window.matchMedia('(min-width: 1280px)');

function applyLayoutVars() {
  try {
    const saved = JSON.parse(localStorage.getItem('dc.layout.v1') || '{}');
    const clampNum = (v, dflt, lo, hi) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : dflt);
    document.documentElement.style.setProperty('--side-w', clampNum(saved.side, 300, 220, 420) + 'px');
    document.documentElement.style.setProperty('--desk-w', clampNum(saved.desk, 420, 340, 640) + 'px');
  } catch { /* ignore */ }
}
function persistLayoutVars() {
  const st = document.documentElement.style;
  const v = {
    side: parseInt(st.getPropertyValue('--side-w'), 10) || 300,
    desk: parseInt(st.getPropertyValue('--desk-w'), 10) || 420,
  };
  try { localStorage.setItem('dc.layout.v1', JSON.stringify(v)); } catch { /* ignore */ }
}
function syncDesktopLayout() {
  const wide = wideLayoutOn();
  document.body.classList.toggle('wide-desktop', wide);
  document.body.classList.toggle('wide-side', wide && !el.drawer.hidden);
  document.body.classList.toggle('wide-desk', wide && !elDesk().hidden);
}
function bindLayoutResizers() {
  const bind = (id, apply) => {
    const elx = document.getElementById(id);
    if (!elx) return;
    elx.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { elx.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      const move = (ev) => apply(ev.clientX);
      const up = () => {
        elx.removeEventListener('pointermove', move);
        elx.removeEventListener('pointerup', up);
        persistLayoutVars();
      };
      elx.addEventListener('pointermove', move);
      elx.addEventListener('pointerup', up);
    });
  };
  bind('sideResizer', (x) => {
    document.documentElement.style.setProperty('--side-w', Math.round(Math.min(420, Math.max(220, x))) + 'px');
  });
  bind('deskResizer', (x) => {
    document.documentElement.style.setProperty('--desk-w', Math.round(Math.min(640, Math.max(340, window.innerWidth - x))) + 'px');
  });
}

function deskToolsRailHtml() {
  return TOOL_LABELS
    .filter(([id]) => toolVisible(id))
    .map(([id, label]) => `<button type="button" class="rail-btn${deskView === id ? ' active' : ''}" data-a="tool" data-v="${escapeHtml(id)}">${escapeHtml(label)}</button>`)
    .join('');
}
function deskQuickTabsHtml() {
  return '<div class="desk-qtabs">'
    + TOOL_LABELS
      .filter(([id]) => toolVisible(id))
      .map(([id, label]) => `<button type="button" class="qtab${deskView === id ? ' active' : ''}" data-a="tool" data-v="${escapeHtml(id)}">${escapeHtml(label)}</button>`)
      .join('')
    + '</div>';
}

function bindNewUiWidgets() {
  document.getElementById('btnPalette')?.addEventListener('click', openPalette);
  document.getElementById('btnWriter')?.addEventListener('click', openWriter);
  document.getElementById('coachOk')?.addEventListener('click', () => {
    setMeta({ coachSeen: 1 });
    const bar = document.getElementById('coachBar');
    if (bar) bar.hidden = true;
  });
  document.getElementById('hudStrip')?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-hud]');
    if (chip) openDesk(chip.dataset.hud);
  });
  document.getElementById('diceTray')?.addEventListener('click', async (e) => {
    const openBtn = e.target.closest('[data-dicetray-open]');
    if (openBtn) { openDesk('dice'); return; }
    const rollBtn = e.target.closest('[data-dicetray]');
    if (!rollBtn) return;
    const chat = currentChat();
    const desk = deskOf(chat);
    if (!desk) return;
    const res = rollDice(rollBtn.dataset.dicetray);
    if (!res.ok) { toast(res.error || 'Не получилось бросить'); return; }
    desk.rng.last = res;
    desk.rng.log = desk.rng.log || [];
    desk.rng.log.unshift({ ts: Date.now(), notation: res.notation, detail: res.detail, total: res.total });
    if (desk.rng.log.length > 50) desk.rng.log.length = 50;
    saveChat(chat);
    renderDiceTray();
    toast('🎲 ' + res.detail, 3000);
  });
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'k') {
      if (settings.ui?.commandPalette !== true) return;
      e.preventDefault();
      openPalette();
      return;
    }
    if (mod && e.key === 'Enter' && document.activeElement === el.input) {
      e.preventDefault();
      if (!el.btnSend.disabled) el.btnSend.click();
    }
  });
  initTocScrubber();
  bindLayoutResizers();
  mqWide.addEventListener?.('change', () => {
    if (wideLayoutOn()) {
      if (el.drawer.hidden) el.drawer.hidden = false;
    } else {
      // обратно на узкий экран: drawer снова оверлей — прячем, иначе пустой
      // контейнер на весь экран перехватывал бы тапы при уехавшей панели
      el.drawer.hidden = true;
      el.drawer.classList.remove('open');
    }
    syncDesktopLayout();
    if (!elDesk().hidden) renderDesk();
  });
}

/* ------------------------------ вызов инструментов ------------------------------ */

/**
 * Единая точка проведения правок стола через права и журнал.
 * Область берётся из карты в desk.js (opArea): раньше здесь был свой
 * список WRITE, и удаления/квесты/мир/скрытие проходили мимо прав.
 */
function execToolCall(tc, chat, desk) {
  const name = tc.function?.name || tc.name;
  const args = safeParseArgs(tc.function?.arguments ?? tc.arguments);
  if (args === null) return { ok: false, error: 'Не удалось разобрать аргументы вызова (невалидный JSON).' };

  const area = opArea(name, args);
  if (!area) {
    const res = runToolCall(desk, name, args);
    saveChat(chat);
    return res;
  }

  const mapMode = desk.map.move || 'ask';
  if (name === 'move_to' && mapMode === 'manual') return { ok: false, error: 'Перемещение запрещено.' };
  if (name === 'move_to' && mapMode === 'ask') {
    const p = queuePending(desk, { kind: name, args });
    saveChat(chat);
    return { status: 'pending_confirmation', id: p.id, message: 'Перемещение ждёт подтверждения пользователя.' };
  }

  const permRaw = desk.perms?.[area];
  const mode = ['manual', 'ask', 'auto'].includes(permRaw) ? permRaw : 'ask';
  if (mode === 'manual') return { ok: false, error: 'Пользователь запретил правки стола.' };

  if (mode === 'ask') {
    const p = queuePending(desk, { kind: name, args });
    saveChat(chat);
    return { status: 'pending_confirmation', id: p.id, message: 'Изменение ожидает подтверждения пользователя.' };
  }

  const snap = snapshotArea(desk, area);
  const res = runToolCall(desk, name, args);
  if (res && res.ok) pushJournal(desk, { area, summary: res.summary, snapshot: snap });
  saveChat(chat);
  return res;
}

/* ------------------------------ опросник ------------------------------ */

/** Ответы, которые ждут генерацию: id карточки → { resolve, cleanup }. */
const askWaiters = new Map();
/** Состояние живой карточки (выбор, свободный текст, шаг) переживает перерисовки тела. */
const askDomState = new Map();

function captureAskState(card) {
  if (!card?.dataset?.ask) return;
  const rows = [...card.querySelectorAll('.ask-q')].map((li) => ({
    picks: [...li.querySelectorAll('.ask-opt[aria-pressed="true"]')].map((b) => b.textContent.trim()),
    free: li.querySelector('.ask-free')?.value || '',
  }));
  askDomState.set(card.dataset.ask, { idx: Number(card.dataset.askIdx || 0), rows });
}

function restoreAskState(card) {
  const st = card && askDomState.get(card.dataset.ask);
  if (!st) return;
  card.dataset.askIdx = st.idx;
  st.rows.forEach((row, qi) => {
    const li = card.querySelectorAll('.ask-q')[qi];
    if (!li) return;
    row.picks.forEach((label) => {
      const btn = [...li.querySelectorAll('.ask-opt')].find((b) => b.textContent.trim() === label);
      if (btn) { btn.setAttribute('aria-pressed', 'true'); btn.classList.add('picked'); }
    });
    const inp = li.querySelector('.ask-free');
    if (inp && row.free) inp.value = row.free;
  });
  refreshAskCard(card);
}

/**
 * Показывает карточку и ждёт ответа пользователя. Промис разрешается
 * из обработчика кнопки «Ответить»/«Пропустить» или отклоняется по «Стоп».
 */
async function handleAskTool(tc, chat, asst) {
  const args = safeParseArgs(tc.function?.arguments ?? tc.arguments);
  if (args === null) return { ok: false, error: 'Не удалось разобрать аргументы опросника.' };

  const norm = normalizeQuestions(args);
  if (!norm.ok) return { ok: false, error: norm.error };

  const ask = { id: uid(), intro: norm.intro, questions: norm.questions, answers: null, skipped: false };
  // ждём ответа ДО отрисовки: карточка должна сразу рисоваться «живой»,
  // с кнопками (иначе она выглядит как уже отвеченная)
  const answerPromise = waitForAnswer(ask);
  asst.ask = ask;
  asst.pending = false;
  saveChat(chat);
  if (byDataId(el.messages, asst.id)) updateMessageNode(asst);
  else renderMessages();
  const card = byDataId(el.messages, asst.id)?.querySelector('.ask-card.live');
  if (card) revealAsk(card);
  else scrollToBottom(true);
  beep(520, 0.08, 'sine');

  const payload = await answerPromise;

  // карточка остаётся в истории уже с ответом — как в агентских интерфейсах
  asst.ask = { ...ask, answers: payload.answers || null, skipped: payload.skipped === true };
  asst.pending = true;
  saveChat(chat);
  updateMessageNode(asst);
  return askToolResult(payload);
}

function waitForAnswer(ask) {
  return new Promise((resolve, reject) => {
    const signal = abort?.signal;
    const onAbort = () => {
      cleanup();
      reject(Object.assign(new Error('Вопрос отменён'), { name: 'AbortError' }));
    };
    const cleanup = () => {
      askWaiters.delete(ask.id);
      signal?.removeEventListener?.('abort', onAbort);
    };
    askWaiters.set(ask.id, { resolve, cleanup });
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

/**
 * Обновляет служебные элементы карточки по текущему выбору:
 * счётчики «выбрано N», прогресс-бар, доступность кнопки отправки и подсказку.
 */
function refreshAskCard(card) {
  if (!card) return;
  const items = [...card.querySelectorAll('.ask-q')];
  let answeredCount = 0;

  items.forEach((li, qi) => {
    const picks = li.querySelectorAll('.ask-opt[aria-pressed="true"]').length;
    const free = li.querySelector('.ask-free')?.value.trim() || '';
    const has = picks > 0 || !!free;
    if (has) answeredCount += 1;
    li.classList.toggle('answered', has);
    const tab = card.querySelector(`[data-ask-tab="${qi}"]`);
    if (tab) tab.classList.toggle('done', has);

    const countEl = li.querySelector('[data-ask-count]');
    if (countEl) {
      const max = li.querySelector('.ask-opts')?.dataset.max;
      countEl.textContent = 'Выбрано: ' + picks + (max ? ' из ' + max : '');
      countEl.classList.toggle('has', picks > 0);
    }
  });

  const bar = card.querySelector('[data-ask-progress]');
  if (bar && items.length) bar.style.width = Math.round((answeredCount / items.length) * 100) + '%';

  const send = card.querySelector('[data-ask-send]');
  if (send) {
    send.disabled = answeredCount === 0;
    send.classList.toggle('ready', answeredCount > 0);
  }
  const hint = card.querySelector('[data-ask-hint]');
  if (hint) {
    hint.textContent = answeredCount
      ? 'Отвечено: ' + answeredCount + ' из ' + items.length
      : 'Выберите вариант или напишите свой ответ';
  }
  syncAskSteps(card);
}

/**
 * Пошаговая навигация живой карточки: виден один вопрос, вкладки-вопросы
 * наверху переключают любой шаг, «Далее» на последнем шаге уступает
 * место кнопке отправки. Номер шага живёт в dataset карточки (не в данных).
 */
function syncAskSteps(card) {
  if (!card?.classList.contains('live')) return;
  const steps = [...card.querySelectorAll('.ask-q')];
  if (!steps.length) return;
  let idx = Number(card.dataset.askIdx || 0);
  idx = Math.min(Math.max(0, idx), steps.length - 1);
  card.dataset.askIdx = idx;
  steps.forEach((li, i) => { li.hidden = i !== idx; });
  card.querySelectorAll('[data-ask-tab]').forEach((tab, i) => {
    const cur = i === idx;
    tab.classList.toggle('current', cur);
    tab.setAttribute('aria-selected', cur ? 'true' : 'false');
  });
  const ind = card.querySelector('.ask-tab-ind');
  const curTab = card.querySelector('.ask-tab.current');
  if (ind && curTab) {
    ind.style.left = curTab.offsetLeft + 'px';
    ind.style.width = curTab.offsetWidth + 'px';
    const stepsEl = card.querySelector('.ask-steps');
    if (stepsEl && stepsEl.clientWidth) {
      const l = curTab.offsetLeft;
      const r = l + curTab.offsetWidth;
      if (l < stepsEl.scrollLeft) stepsEl.scrollLeft = Math.max(0, l - 4);
      else if (r > stepsEl.scrollLeft + stepsEl.clientWidth) stepsEl.scrollLeft = r - stepsEl.clientWidth + 4;
    }
  }
  const label = card.querySelector('[data-ask-step-label]');
  if (label) label.textContent = 'Вопрос ' + (idx + 1) + ' из ' + steps.length;
  const back = card.querySelector('[data-ask-back]');
  if (back) back.disabled = idx === 0;
  const next = card.querySelector('[data-ask-next]');
  if (next) next.hidden = idx >= steps.length - 1;
  const send = card.querySelector('[data-ask-send]');
  if (send) send.hidden = idx < steps.length - 1;
}

function revealAsk(card) {
  const tall = card.offsetHeight > el.scroller.clientHeight - 24;
  card.scrollIntoView({ block: tall ? 'start' : 'nearest', behavior: 'smooth' });
}

function askGoTo(card, idx) {
  if (!card) return;
  const prev = Number(card.dataset.askIdx || 0);
  card.dataset.askIdx = idx;
  syncAskSteps(card);
  revealAsk(card);
  const active = card.querySelectorAll('.ask-q')[Number(card.dataset.askIdx || 0)];
  if (active) {
    active.classList.remove('step-in', 'step-in-next', 'step-in-back');
    void active.offsetWidth;
    active.classList.add(idx < prev ? 'step-in-back' : 'step-in-next');
  }
}

/** Ответ из карточки: читает выбор вариантов и свободный текст. */
async function submitAsk(askId, skipped = false) {
  const waiter = askWaiters.get(askId);
  if (!waiter) { toast('Вопрос уже неактуален'); return; }
  const chat = currentChat();
  const msg = chat?.messages.find((m) => m.ask && m.ask.id === askId);
  if (!chat || !msg) return;

  let answers = [];
  if (!skipped) {
    const card = el.messages.querySelector(`.ask-card[data-ask="${askId}"]`);
    const rows = (msg.ask.questions || []).map((q, index) => {
      const picks = $$(`.ask-opt[data-ask-q="${index}"][aria-pressed="true"]`, card || document)
        .map((btn) => btn.textContent.trim());
      const freeEl = card?.querySelector(`[data-ask-free="${index}"]`);
      return { index, picks, free: freeEl ? freeEl.value : '' };
    });
    answers = collectAnswers(msg.ask.questions, rows);
    if (!answers.length) { toast('Выберите вариант или введите свой ответ'); return; }
  }

  // короткая анимация отправки: карточка «принимает» ответ, потом перерисуется в done
  const card = el.messages.querySelector(`.ask-card[data-ask="${askId}"]`);
  if (card && !card.classList.contains('sent')) {
    card.classList.add('sent');
    card.querySelectorAll('button, input').forEach((node) => { node.disabled = true; });
    await new Promise((r) => setTimeout(r, 380));
  }

  waiter.cleanup();
  waiter.resolve({ answers, skipped });
}

function rejectAskWaiters() {
  for (const [, waiter] of [...askWaiters]) {
    waiter.cleanup();
    waiter.resolve({ answers: [], skipped: true });
  }
  askWaiters.clear();
}

/**
 * Перерисовывает карточку опросника внутри сообщения.
 * Подпись сравнивается, чтобы не стирать ввод пользователя.
 */
function paintAsk(node, m) {
  if (!node) return;
  const body = node.querySelector('.ai-body');
  const summary = node.querySelector('.ask-summary');
  const cardInBody = body?.querySelector('.ask-card');
  if (!m?.ask) { summary?.remove(); cardInBody?.remove(); return; }

  const live = askWaiters.has(m.ask.id);
  const sig = askSignature(m.ask, live);

  if (live) {
    // ждём ответ: живая карточка — в теле сообщения, где модель спросила
    summary?.remove();
    if (!body) return;
    if (cardInBody && cardInBody.dataset.sig === sig) { refreshAskCard(cardInBody); return; }
    const html = askCardHtml(m.ask, escapeHtml, { live: true });
    if (!html) { cardInBody?.remove(); return; }
    captureAskState(cardInBody);
    if (cardInBody) cardInBody.outerHTML = html;
    else body.insertAdjacentHTML('beforeend', html);
    const card = body.querySelector('.ask-card');
    if (card) {
      card.dataset.sig = sig;
      restoreAskState(card);
      refreshAskCard(card);
      requestAnimationFrame(() => { if (card.isConnected) syncAskSteps(card); });
    }
    return;
  }

  // ответ получен (или пропущено): вместо большой карточки — одна строка
  // итога в самом начале сообщения, полная карточка — по клику
  cardInBody?.remove();
  if (summary && summary.dataset.sig === sig) return;
  const html = askSummaryHtml(m.ask, escapeHtml);
  if (!html) { summary?.remove(); return; }
  summary?.remove();
  const wrap = document.createElement('div');
  wrap.innerHTML = html;
  const el = wrap.firstElementChild;
  if (!el) return;
  el.dataset.sig = sig;
  const head = node.querySelector('.ai-head');
  if (head) head.after(el);
  else node.prepend(el);
}

/** Разворот/сворачивание итога опросника в начале сообщения. */
function toggleAskSummary(summary) {
  const detail = summary.querySelector('.ask-summary-detail');
  const btn = summary.querySelector('[data-ask-toggle]');
  if (!detail || !btn) return;
  const open = summary.classList.toggle('open');
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) {
    detail.hidden = false;
    if (!detail.firstElementChild) {
      const id = summary.dataset.askSummary;
      const msg = currentChat()?.messages.find((x) => x.ask && x.ask.id === id);
      if (msg) detail.innerHTML = askCardHtml(msg.ask, escapeHtml, { live: false });
    }
    requestAnimationFrame(() => { if (summary.classList.contains('open')) summary.classList.add('expanded'); });
  } else {
    summary.classList.remove('expanded');
    setTimeout(() => { if (!summary.classList.contains('open')) detail.hidden = true; }, 320);
  }
}


function acceptPending(id) {
  const chat = currentChat();
  const desk = deskOf(chat);
  const p = desk.pending.find((x) => x.id === id);
  if (!p) return;
  const area = opArea(p.kind, p.args) || 'lore';
  const snap = snapshotArea(desk, area);
  const res = runToolCall(desk, p.kind, p.args);
  desk.pending = desk.pending.filter((x) => x.id !== id);
  if (res.ok) pushJournal(desk, { area, summary: res.summary, snapshot: snap });
  saveChat(chat);
  renderAll();
  renderDesk();
  toast(res.ok ? 'Принято' : res.error || 'Не удалось');
}

function rejectPending(id) {
  const chat = currentChat();
  const desk = deskOf(chat);
  desk.pending = desk.pending.filter((x) => x.id !== id);
  saveChat(chat);
  renderAll();
  toast('Отклонено');
}

function undoJournalEntry(id) {
  const chat = currentChat();
  const desk = deskOf(chat);
  const j = desk.journal.find((x) => x.id === id);
  if (!j || j.undone) return;
  if (!restoreArea(desk, j.area, j.snapshot)) {
    toast('Не удалось отменить: неизвестная область правок');
    return;
  }
  j.undone = true;
  saveChat(chat);
  renderDesk();
  renderAll();
  toast('Отменено');
}

/* ------------------------------- помощник ------------------------------- */

function scheduleDeskPaint() {
  if (deskRaf) return;
  deskRaf = requestAnimationFrame(() => {
    deskRaf = 0;
    const as = deskOf()?.assistant;
    const msg = as?.messages[as.messages.length - 1];
    if (!msg) return;
    const node = elDeskBody().querySelector(`[data-mid="${cssEsc(msg.id)}"]`);
    if (!node) return;
    const md = node.querySelector('.md');
    if (md) md.outerHTML = renderMarkdown(msg.content);
    else node.innerHTML = renderMarkdown(msg.content);
    scrollDeskBottom();
  });
}

async function assistantSend(text) {
  const chat = currentChat();
  const desk = deskOf(chat);
  if (!desk) return;
  if (!assistantEnabled(desk, settings)) {
    toast('Сначала настройте помощника');
    openAssistantConfig();
    return;
  }
  if (asstAbort) { toast('Дождитесь ответа'); return; }

  const q = String(text || '').trim();
  if (!q) return;

  const as = desk.assistant;
  as.messages.push({ id: uid(), role: 'user', content: q, ts: Date.now() });
  const msg = { id: uid(), role: 'assistant', content: '', ts: Date.now(), pending: true };
  as.messages.push(msg);
  saveChat(chat);

  const input = $('#asstInput');
  if (input) input.value = '';
  renderDesk();
  scrollDeskBottom();

  const built = buildAssistantPayload({ desk, settings, chatMessages: chat.messages, enabled: settings.tools });
  const guide = buildToolGuide();
  if (guide && built.messages[0]?.role === 'system') built.messages[0].content += '\n\n' + guide;
  const asTools = toolDefinitions(desk, { assistant: true, enabled: settings.tools });
  const apiKey = as.useMainKey ? settings.apiKey : as.apiKey;
  const baseUrl = as.baseUrl || settings.baseUrl;
  const model = as.model || settings.model;

  asstAbort = new AbortController();
  try {
    const msgs = built.messages.slice();
    for (let round = 0; round < 3; round++) {
      const res = await streamChat(
        { baseUrl, apiKey, model, messages: msgs, temperature: 0.8, maxTokens: 2000, tools: round === 2 ? [] : asTools },
        (d) => { if (d.content) { msg.content += d.content; scheduleDeskPaint(); } },
        asstAbort.signal
      );
      if (!asTools.length || !res.toolCalls?.length) break;
      msgs.push({ role: 'assistant', content: res.content || '', tool_calls: res.toolCalls });
      for (const tc of res.toolCalls) {
        const nm = tc.function?.name || tc.name;
        const ar = safeParseArgs(tc.function?.arguments ?? tc.arguments);
        // Та же карта областей, что и в основном чате: помощник больше
        // не относит квесты/мир/скрытие к праву «карта» и не обходит журнал.
        const area = opArea(nm, ar);
        const permRawAs = as.perms?.[area];
        const mode = area ? (['manual', 'ask', 'auto'].includes(permRawAs) ? permRawAs : 'manual') : '';
        let out;
        if (ar === null) out = { ok: false, error: 'Не удалось разобрать аргументы вызова (невалидный JSON).' };
        else if (!area) out = runToolCall(desk, nm, ar);
        else if (mode === 'manual') out = { ok: false, error: 'Помощнику запрещено менять это.' };
        else if (mode === 'ask') { const p = queuePending(desk, { kind: nm, args: ar }); out = { status: 'pending_confirmation', id: p.id }; }
        else {
          const snap = snapshotArea(desk, area);
          out = runToolCall(desk, nm, ar);
          if (out && out.ok) pushJournal(desk, { area, summary: out.summary, snapshot: snap });
        }
        msgs.push({ role: 'tool', tool_call_id: tc.id || uid(), content: JSON.stringify(out) });
        saveChat(chat);
      }
    }
    if (!msg.content) msg.content = '_Пустой ответ._';
  } catch (e) {
    msg.error = e.name === 'AbortError' ? 'Остановлено' : (e.message || 'Ошибка');
  } finally {
    asstAbort = null;
    msg.pending = false;
    saveChat(chat);
    if (deskView === 'assistant') renderDesk();
    scrollDeskBottom();
  }
}

function openAssistantConfig() {
  const chat = currentChat();
  const desk = deskOf(chat);
  if (!desk) return;
  const as = desk.assistant;

  openEditor({
    title: 'ИИ-помощник',
    fields: [
      { key: 'useMainKey', label: 'Использовать основной ключ и модель', type: 'checkbox', value: !!as.useMainKey },
      { key: 'apiKey', label: 'Свой API-ключ (если не используется основной)', type: 'password', value: as.apiKey, placeholder: 'sk-…' },
      { key: 'baseUrl', label: 'Свой базовый URL (необязательно)', value: as.baseUrl, placeholder: settings.baseUrl },
      { key: 'model', label: 'Своя модель (необязательно)', value: as.model, placeholder: settings.model },
      { key: 'prompt', label: 'Промпт помощника', type: 'textarea', rows: 6, value: as.prompt },
      { key: 'seeHistory', label: 'Видит последние сообщения основного чата', type: 'checkbox', value: !!as.seeHistory },
      { key: 'historyLimit', label: 'Сколько сообщений чата видит', type: 'number', min: 2, max: 200, value: as.historyLimit },
      { key: 'permLore', label: 'Права помощника: лорбук', type: 'select', options: ['manual', 'ask', 'auto'], value: as.perms?.lore || 'manual' },
      { key: 'permNotes', label: 'Права помощника: записки', type: 'select', options: ['manual', 'ask', 'auto'], value: as.perms?.notes || 'manual' },
      { key: 'permInv', label: 'Права помощника: инвентарь', type: 'select', options: ['manual', 'ask', 'auto'], value: as.perms?.inv || 'manual' },
      { key: 'permChar', label: 'Права помощника: персонажи', type: 'select', options: ['manual', 'ask', 'auto'], value: as.perms?.char || 'manual' },
      { key: 'permMap', label: 'Права помощника: карта', type: 'select', options: ['manual', 'ask', 'auto'], value: as.perms?.map || 'manual' },
      { key: 'permQuests', label: 'Права помощника: квесты', type: 'select', options: ['manual', 'ask', 'auto'], value: as.perms?.quests || 'manual' },
      { key: 'permWorld', label: 'Права помощника: мир', type: 'select', options: ['manual', 'ask', 'auto'], value: as.perms?.world || 'manual' },
    ],
    onSave: (v) => {
      as.useMainKey = !!v.useMainKey;
      as.apiKey = (v.apiKey || '').trim();
      as.baseUrl = (v.baseUrl || '').trim();
      as.model = (v.model || '').trim();
      as.prompt = v.prompt || ASSISTANT_PRESETS.coauthor;
      as.seeHistory = !!v.seeHistory;
      as.historyLimit = clamp(Number(v.historyLimit) || 20, 2, 200);
      as.perms = {
        lore: v.permLore || 'manual',
        notes: v.permNotes || 'manual',
        inv: v.permInv || 'manual',
        char: v.permChar || 'manual',
        map: v.permMap || 'manual',
        quests: v.permQuests || 'manual',
        world: v.permWorld || 'manual',
      };
      as.configured = as.useMainKey ? !!settings.apiKey : !!as.apiKey;
      saveChat(chat);
      renderDesk();
      toast(as.configured ? 'Помощник настроен' : 'Нужен ключ или включите «основной ключ»');
    },
  });
}

function addCustomAction() {
  const chat = currentChat();
  const desk = deskOf(chat);
  openEditor({
    title: 'Своё быстрое действие',
    fields: [
      { key: 'label', label: 'Название на кнопке', value: '' },
      { key: 'prompt', label: 'Что отправить помощнику', type: 'textarea', rows: 3, value: '' },
    ],
    onSave: (v) => {
      if (!v.label || !v.prompt) return;
      desk.assistant.customActions.push({ id: uid(), label: String(v.label).slice(0, 24), prompt: v.prompt });
      saveChat(chat);
      renderDesk();
    },
  });
}

/* ------------------------------ персонаж ------------------------------ */

function toolVisible(id) {
  return settings.tools?.[id] !== false;
}

function characterHtml(desk) {
  const conceal = !!(settings.conceal && desk.mode === 'immersion');
  const chars = (desk.characters || []).filter((c) => !conceal || !c.hidden);
  const active = chars.find((c) => c.id === desk.activeCharacter) || chars[0] || null;

  const list = chars.length
    ? `<div class="list">${chars.map((c) => `
      <div class="card char-card${c.id === active?.id ? ' active' : ''}" data-a="charswitch" data-id="${c.id}">
        ${settings.ui?.avatars === false ? '' : c.avatar ? `<img class="char-avatar-img" src="${escapeHtml(c.avatar)}" alt="">` : `<span class="avatar"${c.color ? ` style="background:${escapeHtml(c.color)}"` : ''}>${escapeHtml(c.emoji || (c.name || '?').trim().charAt(0).toUpperCase())}</span>`}
        <div class="card-main">
          <div class="card-title">${c.id === active?.id ? '★ ' : ''}${escapeHtml(c.name || 'Без имени')}</div>
          ${c.description && deskUiMod ? deskUiMod.clampCardText(c.description) : ''}
          <div class="card-meta">${(() => {
            const own = (desk.inventory.items || []).filter((i) => (i.owner || '') === c.id);
            const w = own.reduce((a, i) => a + (Number(i.weight) || 0) * (Number(i.qty) || 1), 0);
            const money = c.money ? `💰 ${c.money.amount} ` : '';
            const invOff = c.invEnabled === false ? ' · инвентарь выкл' : '';
            return money + (desk.inventory.enabled ? `🎒 ${own.length} · ⚖ ${w.toFixed(1)}${c.weightLimit ? '/' + c.weightLimit : ''}` : `${(c.abilities || []).length} способностей`) + invOff;
          })()}</div>
        </div>
        <div class="card-actions">
          <button class="icon-btn small" data-a="charvis" data-id="${c.id}" aria-label="Скрыть/показать">${ico(c.hidden ? 'eyeOff' : 'eye')}</button>
          <button class="icon-btn small" data-a="charedit" data-id="${c.id}" aria-label="Изменить">${ico('edit')}</button>
          <button class="icon-btn small" data-a="chardel" data-id="${c.id}" aria-label="Удалить">${ico('trash')}</button>
        </div>
      </div>`).join('')}</div>`
    : '<div class="empty">Персонажей пока нет. Добавьте героя — модель будет знать его имя, характер и способности.</div>';

  const stats = active && (active.stats || []).length
    ? `<div class="tags">${active.stats.map((s) => `<span class="tag">${escapeHtml(s.k)}: ${escapeHtml(s.v)}</span>`).join('')}</div>`
    : '';

  const abQ = String(desk.abQuery || '').toLowerCase();
  const abList = active ? (active.abilities || []).filter((a) => !abQ || (a.name || '').toLowerCase().includes(abQ) || (a.text || '').toLowerCase().includes(abQ) || (a.tags || []).some((x) => String(x.name || x).toLowerCase().includes(abQ))) : [];
  const abilities = active && abList.length
    ? `<div class="list">${abList.map((a) => {
      const meta = (a.stats || []).map((s) => `${escapeHtml(s.k)}: ${escapeHtml(s.v)}`).join(' · ');
      return `<div class="card">
        <div class="card-main">
          <div class="card-title">${escapeHtml(a.name)}</div>
          ${a.text ? `<div class="card-text">${escapeHtml(a.text)}</div>` : ''}
          ${tagChips({ tags: a.tags }, escapeHtml)}
          ${meta ? `<div class="card-meta">${meta}</div>` : ''}
        </div>
        <div class="card-actions">
          <button class="icon-btn small" data-a="abedit" data-id="${escapeHtml(a.id)}" aria-label="Изменить">${ico('edit')}</button>
          <button class="icon-btn small" data-a="abdel" data-id="${escapeHtml(a.id)}" aria-label="Удалить">${ico('trash')}</button>
        </div>
      </div>`;
    }).join('')}</div>`
    : (active ? '<div class="empty">Способностей нет.</div>' : '');

  return `<div class="tool">
    <div class="tool-bar">
      <button class="btn primary" data-a="charnew" style="flex:0 0 auto;min-width:150px">＋ персонаж</button>
      <button class="mini-btn" data-a="charimport" style="flex:0 0 auto">Импорт карточки…</button>
      <div class="spacer-v"></div>
      <button class="mini-btn" data-a="chartoggle">${desk.characterEnabled ? 'Скрыть от ИИ' : 'Показать ИИ'}</button>
    </div>
    <p class="tool-hint">Права модели:
      <span class="seg" style="margin-left:4px">
        <button data-a="perm" data-area="char" data-v="manual" aria-pressed="${desk.perms.char === 'manual'}">вручную</button>
        <button data-a="perm" data-area="char" data-v="ask" aria-pressed="${desk.perms.char === 'ask'}">спрашивать</button>
        <button data-a="perm" data-area="char" data-v="auto" aria-pressed="${desk.perms.char === 'auto'}">свободно</button>
      </span>
    </p>
    ${list}
    ${active ? `<h3 class="tool-title">${escapeHtml(active.name || 'Персонаж')}</h3>
      ${active.description ? `<p class="tool-hint">${escapeHtml(active.description)}</p>` : ''}
      ${stats}
      ${settings.ui?.dossier === false ? '' : '<button class="mini-btn" data-a="dossier" data-id="' + (active?.id || '') + '">🧠 досье</button>'}
    <div class="tool-bar"><h3 class="tool-title" style="margin:0">Способности</h3><div class="spacer-v"></div>
      <input id="abSearch" type="search" placeholder="Поиск" value="${escapeHtml(desk.abQuery || '')}" style="width:120px">
        <button class="mini-btn" data-a="abnew">＋ способность</button></div>
      ${abilities}` : ''}

    ${relMod ? relMod.relationsSectionHtml(desk, escapeHtml) : ''}
    <p class="tool-hint">Активный персонаж попадает в контекст полностью; остальные — только по имени.</p>
  </div>`;
}

function activeCharacter(desk) {
  const chars = desk.characters || [];
  return chars.find((c) => c.id === desk.activeCharacter) || chars[0] || null;
}

async function downscaleAvatar(file) {
  const bmp = await createImageBitmap(file);
  const max = 160;
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(bmp.width * scale));
  cv.height = Math.max(1, Math.round(bmp.height * scale));
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  bmp.close?.();
  return cv.toDataURL('image/jpeg', 0.72);
}

async function handleCharacterCardFile(file, desk, chat) {
  let card = null;
  try { card = parseCharacterCard(await file.arrayBuffer()); } catch { card = null; }
  if (!card) { toast('Не удалось прочитать карточку: нужна PNG-карточка SillyTavern или JSON с именем персонажа'); return; }
  const mapped = characterFromCard(card);
  let avatar = '';
  if (file.type.startsWith('image/')) {
    try { avatar = await downscaleAvatar(file); } catch { avatar = ''; }
  }
  const dup = (desk.characters || []).some((c) => (c.name || '').toLowerCase() === mapped.name.toLowerCase());
  const loreCount = mapped.lore.length;
  openSheetHtml('Импорт карточки персонажа',
    (avatar ? '<div style="text-align:center;margin-bottom:8px"><img class="char-import-avatar" src="' + escapeHtml(avatar) + '" alt=""></div>' : '')
    + '<p class="tool-hint"><b>' + escapeHtml(mapped.name) + '</b>' + (dup ? ' — такой персонаж уже есть, будет добавлен ещё один.' : '') + '</p>'
    + (mapped.description
      ? '<p class="tool-hint">' + escapeHtml(mapped.description.slice(0, 600)) + (mapped.description.length > 600 ? '…' : '') + '</p>'
      : '<p class="tool-hint">Описание пустое.</p>')
    + (loreCount ? '<p class="tool-hint">В карточке есть лорбук: ' + loreCount + ' записей.</p>' : '')
    + '<div class="row-btns" style="margin-top:10px">'
    + '<button class="btn primary" id="charImportYes">' + (loreCount ? 'Добавить персонажа и лор' : 'Добавить персонажа') + '</button>'
    + (loreCount ? '<button class="btn" id="charImportNoLore">Только персонажа</button>' : '')
    + '<button class="btn" id="charImportCancel">Отмена</button></div>');

  const doImport = (withLore) => {
    const ch = {
      id: uid(), name: mapped.name, description: mapped.description, voice: '',
      hidden: false, invEnabled: true,
      money: { name: 'золото', amount: 0 }, weightLimit: 0,
      stats: [], abilities: [], avatar,
    };
    desk.characters = desk.characters || [];
    desk.characters.push(ch);
    desk.activeCharacter = ch.id;
    let loreAdded = 0;
    if (withLore && mapped.lore.length) {
      if (!desk.lore || !Array.isArray(desk.lore.entries)) desk.lore = { ...(desk.lore || {}), entries: [] };
      for (const e of mapped.lore) {
        if (desk.lore.entries.some((x) => (x.name || '').toLowerCase() === e.name.toLowerCase())) continue;
        desk.lore.entries.push({ id: uid(), name: e.name, text: e.text, category: 'Импорт карточки', tags: e.tags || '', hidden: false, pinned: false, updatedAt: Date.now() });
        loreAdded++;
      }
    }
    saveChat(chat);
    closeEditor();
    renderDesk();
    toast('Персонаж «' + mapped.name + '» добавлен' + (loreAdded ? ', лор: +' + loreAdded : ''));
  };
  document.getElementById('charImportYes')?.addEventListener('click', () => doImport(true));
  document.getElementById('charImportNoLore')?.addEventListener('click', () => doImport(false));
  document.getElementById('charImportCancel')?.addEventListener('click', () => closeEditor());
}

function openCharacterEditor(id) {
  const chat = currentChat();
  const desk = deskOf(chat);
  const ch = (desk.characters || []).find((c) => c.id === id) || null;

  openEditor({
    title: ch ? 'Персонаж' : 'Новый персонаж',
    fields: [
      { key: 'name', label: 'Имя', value: ch?.name || '' },
      { key: 'description', label: 'Описание', type: 'textarea', rows: 4, value: ch?.description || '' },
      { key: 'voice', label: 'Голос: одна фраза-пример речи (необязательно)', type: 'text', value: ch?.voice || '', placeholder: '«Ты опоздал, и это тебя выдаёт»' },
      { key: 'invEnabled', label: 'Инвентарь персонажа', type: 'checkbox', value: ch ? ch.invEnabled !== false : true },
      { key: 'emoji', label: 'Эмодзи персонажа (для графа)', type: 'text', value: ch?.emoji || '', placeholder: '🧝' },
      { key: 'color', label: 'Цвет узла (HEX)', type: 'text', value: ch?.color || '', placeholder: '#4d6bfe' },
      {
        key: 'stats',
        label: 'Характеристики (по строке «ключ: значение»)',
        type: 'textarea',
        rows: 4,
        placeholder: 'Сила: 7\nРаса: эльф\nСостояние: ранен',
        value: (ch?.stats || []).map((s) => `${s.k}: ${s.v}`).join('\n'),
      },
    ],
    onSave: (v) => {
      if (!v.name) { toast('Нужно имя персонажа'); return false; }
      if (ch) {
        ch.name = v.name;
        ch.description = v.description || '';
        ch.voice = v.voice || '';
        ch.invEnabled = v.invEnabled !== false;
        ch.emoji = v.emoji || '';
        ch.color = v.color || '';
        ch.stats = parseStats(v.stats);
      } else {
        const created = { id: uid(), name: v.name, description: v.description || '', voice: v.voice || '', emoji: v.emoji || '', color: v.color || '', invEnabled: v.invEnabled !== false, stats: parseStats(v.stats), abilities: [] };
        desk.characters.push(created);
        desk.activeCharacter = created.id;
      }
      saveChat(chat);
      renderDesk();
    },
  });
}

function openAbilityEditor(id) {
  const chat = currentChat();
  const desk = deskOf(chat);
  const ch = activeCharacter(desk);
  if (!ch) { toast('Сначала добавьте персонажа'); return; }
  const ability = (ch.abilities || []).find((a) => a.id === id) || null;

  openEditor({
    title: ability ? 'Способность' : 'Новая способность',
    fields: [
      { key: 'name', label: 'Название', value: ability?.name || '' },
      { key: 'text', label: 'Описание', type: 'textarea', rows: 3, value: ability?.text || '' },
      { key: 'tags', label: 'Теги через запятую', type: 'text', value: (ability?.tags || []).map((x) => x.name || x).join(', ') },
      {
        key: 'stats',
        label: 'ТТХ (по строке «ключ: значение»)',
        type: 'textarea',
        rows: 3,
        placeholder: 'урон: 2d6\nрадиус: 5 м\nзаряды: 3',
        value: (ability?.stats || []).map((s) => `${s.k}: ${s.v}`).join('\n'),
      },
    ],
    onSave: (v) => {
      if (!v.name) { toast('Нужно название способности'); return false; }
      if (ability) {
        ability.name = v.name;
        ability.text = v.text || '';
        ability.stats = parseStats(v.stats);
        ability.tags = parseTagList(v.tags);
      } else {
        ch.abilities.push({ id: uid(), name: v.name, text: v.text || '', stats: parseStats(v.stats), tags: parseTagList(v.tags) });
      }
      saveChat(chat);
      renderDesk();
    },
  });
}
/* --------------------------------- карта --------------------------------- */

function mapNodeName(desk, id) {
  return desk.map.nodes.find((n) => n.id === id)?.name || '';
}

function mapGraphHtml(desk) {
  const m = desk.map;
  const conceal = !!(desk.concealEnabled && desk.mode === 'immersion');
  const srcNodes = (m.nodes || []).filter((n) => !conceal || !n.hidden);
  const nodes = srcNodes.map((n, i) => {
    const angle = (i / Math.max(1, srcNodes.length)) * Math.PI * 2 - Math.PI / 2;
    return {
      ...n,
      px: Number.isFinite(n.x) ? n.x : 500 + Math.cos(angle) * 250,
      py: Number.isFinite(n.y) ? n.y : 320 + Math.sin(angle) * 210,
    };
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const camRaw = m.cam || {};
  const camNum = (v, dflt) => (Number.isFinite(Number(v)) ? Number(v) : dflt);
  const cam = {
    x: Math.max(-100000, Math.min(100000, camNum(camRaw.x, 0))),
    y: Math.max(-100000, Math.min(100000, camNum(camRaw.y, 0))),
    w: Math.min(20000, Math.max(100, camNum(camRaw.w, 1000))),
    h: Math.min(20000, Math.max(100, camNum(camRaw.h, 640))),
  };

  const edges = m.edges.map((e) => {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b) return '';
    const mx = (a.px + b.px) / 2;
    const my = (a.py + b.py) / 2;
    const route = e.from === m.current || e.to === m.current;
    return `<line x1="${a.px}" y1="${a.py}" x2="${b.px}" y2="${b.py}" data-from="${a.id}" data-to="${b.id}" class="mg-edge${route ? ' route' : ''}" marker-end="url(#${route ? 'mgArrowCur' : 'mgArrow'})"/>`
      + (m.labels !== false && e.label ? `<text x="${mx}" y="${my - 8}" data-lf="${a.id}" data-lt="${b.id}" class="mg-label">${escapeHtml(e.label)}</text>` : '');
  }).join('');

  const fogOn = settings.ui?.fog !== false && !(settings.conceal && desk.mode === 'edit');
  const glyphs = nodes.map((n) => {
    const cur = n.id === m.current;
    const fog = fogOn && n.seen === false && !cur;
    const fill = n.color ? ` style="fill:${safeColor(n.color)}"` : '';
    const hid = conceal && n.hidden;
    return `<g class="mg-node${cur ? ' cur' : ''}${fog ? ' fog' : ''}${hid ? ' hidden-node' : ''}" data-node="${n.id}">
      ${cur ? `<circle class="mg-cur-pulse" cx="${n.px}" cy="${n.py}" r="30"/>` : ''}
      <circle cx="${n.px}" cy="${n.py}" r="${cur ? 30 : 24}"${fill}/>
      ${n.emoji ? `<text x="${n.px}" y="${n.py + 8}" class="mg-emoji">${escapeHtml(n.emoji)}</text>` : ''}
      <text x="${n.px}" y="${n.py + 44}" class="mg-name">${fog ? '???' : escapeHtml(n.name)}</text>
    </g>`;
  }).join('');

  return `<svg id="mapGraph" viewBox="${cam.x} ${cam.y} ${cam.w} ${cam.h}" preserveAspectRatio="xMidYMid meet" class="mg-svg${cam.w > 1600 ? ' far' : ''}${desk.map.mode === 'edit' ? ' edit' : ''}">
    <defs><marker id="mgArrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z" fill="var(--line)"/></marker><marker id="mgArrowCur" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z" fill="var(--accent)"/></marker><pattern id="mgGrid" width="40" height="40" patternUnits="userSpaceOnUse">
      <path d="M 40 0 L 0 0 0 40" fill="none" stroke="var(--line-soft)" stroke-width="1"/>
    </pattern></defs>
    ${m.bgImage ? `<image href="${escapeHtml(m.bgImage)}" x="0" y="0" width="1000" height="640" preserveAspectRatio="xMidYMid slice" opacity="0.55"/>` : ''}
    <rect x="-50000" y="-50000" width="100000" height="100000" fill="url(#mgGrid)"/>
    <g class="mg-edges">${edges}</g>
    <g class="mg-nodes">${glyphs}</g>
  </svg>
  <p class="tool-hint">Тяните узлы пальцем — положение запомнится. Тап по узлу — карточка локации. Двойной тап — вписать всё.</p>
  <div class="graph-legend">
    <span><i class="lg lg-cur"></i>вы здесь</span>
    <span><i class="lg lg-fog"></i>неисследовано</span>
    <span><i class="lg lg-hidden"></i>скрыто</span>
    <span><i class="lg lg-edge"></i>путь</span>
  </div>`;
}

function mapHtml(desk) {
  const m = desk.map;
  const conceal = !!(desk.concealEnabled && desk.mode === 'immersion');
  const nodesVisible = (m.nodes || []).filter((n) => !conceal || !n.hidden);
  const here = m.nodes.find((n) => n.id === m.current);
  const graph = m.view === 'graph';

  if (!m.enabled) {
    return `<div class="tool">
      <div class="card"><div class="card-main">
        <div class="card-title">Карта отключена</div>
        <div class="card-text">Включите, чтобы вести географию мира: локации, пути, текущее положение.</div>
      </div></div>
      <button class="btn primary" data-a="maptoggle">Включить карту</button>
    </div>`;
  }

  const nodes = m.nodes.length
    ? `<div class="list">${nodesVisible.map((n) => {
      const links = m.edges
        .filter((e) => e.from === n.id || e.to === n.id)
        .map((e) => mapNodeName(desk, e.from === n.id ? e.to : e.from))
        .filter(Boolean);
      return `<div class="card">
        <div class="card-main">
          <div class="card-title">${n.id === m.current ? '📍 ' : ''}${escapeHtml(n.name)}</div>
          ${n.text ? `<div class="card-text">${escapeHtml(n.text)}</div>` : ''}
          ${n.note ? `<div class="card-meta">${escapeHtml(n.note)}</div>` : ''}
          <div class="card-meta">${links.length ? `пути: ${escapeHtml(links.join(', '))}` : 'путей нет'}</div>
        </div>
        <div class="card-actions">
          ${n.id === m.current ? '' : `<button class="mini-btn" data-a="mapmove" data-id="${n.id}">Перейти</button>`}
          <button class="icon-btn small" data-a="mapvis" data-id="${n.id}" aria-label="Скрыть/показать">${ico(n.hidden ? 'eyeOff' : 'eye')}</button>
          <button class="icon-btn small" data-a="mapedit" data-id="${n.id}" aria-label="Изменить">${ico('edit')}</button>
          <button class="icon-btn small" data-a="mapdel" data-id="${n.id}" aria-label="Удалить">${ico('trash')}</button>
        </div>
      </div>`;
    }).join('')}</div>`
    : emptyArt('map') + '<div class="empty">Карта пуста. Добавьте первую локацию — дальше модель сможет строить пути.</div>';

  return `<div class="tool">
    <div class="tool-bar">
      <div class="seg" role="group" aria-label="Вид карты">
        <button data-a="mapview" data-v="graph" aria-pressed="${graph}">Граф</button>
        <button data-a="mapview" data-v="list" aria-pressed="${!graph}">Список</button>
      </div>
      <div class="seg" role="group" aria-label="Режим графа">
        <button data-a="mapmode" data-v="view" aria-pressed="${(desk.map.mode || 'view') !== 'edit'}">Просмотр</button>
        <button data-a="mapmode" data-v="edit" aria-pressed="${desk.map.mode === 'edit'}">Правка</button>
      </div>
      <button class="mini-btn" data-a="maplabels">названия: ${desk.map.labels === false ? 'выкл' : 'вкл'}</button>
      <div class="spacer-v"></div>
      <button class="mini-btn" data-a="mapnew">＋ локация</button>
      <button class="mini-btn" data-a="maplink">＋ путь</button>
      <button class="mini-btn" data-a="mapbg" title="Картинка будет подложкой графа карты">🖼 фон</button>
      ${m.bgImage ? '<button class="mini-btn" data-a="mapbgdel">убрать фон</button>' : ''}
    </div>
    <p class="tool-hint">Вы здесь: <b>${here ? escapeHtml(here.name) : 'не задано'}</b></p>
    ${graph ? mapGraphHtml(desk) : nodes}
    <p class="tool-hint">Права модели на карту: <select id="mapMove" style="max-width:230px"><option value="manual"${desk.map.move === 'manual' ? ' selected' : ''}>вручную</option><option value="move"${desk.map.move === 'move' ? ' selected' : ''}>только перемещение</option><option value="ask"${(desk.map.move || 'ask') === 'ask' ? ' selected' : ''}>с подтверждением</option><option value="auto"${desk.map.move === 'auto' ? ' selected' : ''}>полная свобода</option></select></p>
    <p style="display:none"><span class="seg"><button data-a="perm" data-area="map" data-v="manual" aria-pressed="${desk.perms.map === 'manual'}">вручную</button><button data-a="perm" data-area="map" data-v="ask" aria-pressed="${desk.perms.map === 'ask'}">спрашивать</button><button data-a="perm" data-area="map" data-v="auto" aria-pressed="${desk.perms.map === 'auto'}">свободно</button></span></p>
    <p class="tool-hint">ИИ создаёт локации и пути в режиме «${desk.perms.map === 'manual' ? 'вручную' : desk.perms.map === 'ask' ? 'спрашивать' : 'свободно'}», а перемещается только с вашего подтверждения.</p>
    <button class="mini-btn" data-a="journal">Журнал правок (${desk.journal.length})</button>
  </div>`;
}

function openTableEditor(id) {
  const chat = currentChat();
  const desk = deskOf(chat);
  const table = (desk.tables || []).find((t) => t.id === id) || null;
  openEditor({
    title: table ? 'Таблица событий' : 'Новая таблица',
    fields: [
      { key: 'name', label: 'Название', value: table?.name || '', placeholder: 'Погода' },
      { key: 'notation', label: 'Формула броска', value: table?.notation || '1d100', placeholder: '1d100' },
      {
        key: 'entries', label: 'Строки «диапазон|текст» (по строке на диапазон)', type: 'textarea', rows: 10,
        value: (table?.rows || []).map((r) => r.from + (r.from !== r.to ? '-' + r.to : '') + '|' + r.text).join('\n'),
        placeholder: '1-20|Ясно и тепло\n21-50|Облачно\n51-80|Дождь\n81-100|Гроза',
      },
    ],
    onSave: async (v) => {
      const rows = parseTableText(v.entries || '');
      if (!String(v.name || '').trim()) { toast('Нужно название таблицы'); return false; }
      if (!parseDice(String(v.notation || '1d100').trim() || '1d100')) { toast('Не понял формулу броска — примеры: 1d100, 2d6'); return false; }
      const dupTable = (desk.tables || []).find((t) => t.id !== table?.id && t.name.toLowerCase() === String(v.name).trim().toLowerCase());
      if (dupTable) { toast('Таблица с таким именем уже есть'); return false; }
      if (!rows.length) { toast('Не нашлось ни одной строки вида «1-20|текст»'); return false; }
      const data = { name: String(v.name).trim().slice(0, 80), notation: String(v.notation || '1d100').trim() || '1d100', rows };
      if (table) Object.assign(table, data);
      else desk.tables.push({ id: uid(), ...data });
      saveChat(chat);
      renderDesk();
      toast(table ? 'Таблица обновлена' : 'Таблица создана');
      return true;
    },
  });
}

function openNodeEditor(id) {
  const chat = currentChat();
  const desk = deskOf(chat);
  const node = desk.map.nodes.find((n) => n.id === id) || null;

  openEditor({
    title: node ? 'Локация' : 'Новая локация',
    fields: [
      { key: 'name', label: 'Название', value: node?.name || '' },
      { key: 'text', label: 'Описание', type: 'textarea', rows: 3, value: node?.text || '' },
      { key: 'note', label: 'Что / кто здесь', type: 'textarea', rows: 2, value: node?.note || '' },
      { key: 'emoji', label: 'Эмодзи узла', type: 'text', value: node?.emoji || '', placeholder: '🏰' },
      { key: 'weather', label: 'Погода здесь (необязательно)', type: 'text', value: node?.weather || '', placeholder: 'шторм' },
      { key: 'time', label: 'Время суток здесь (необязательно)', type: 'text', value: node?.time || '', placeholder: 'ночь' },
      { key: 'color', label: 'Цвет узла (HEX)', type: 'text', value: node?.color || '', placeholder: '#4d6bfe' },
    ],
    onSave: (v) => {
      if (!v.name) { toast('Нужно название локации'); return false; }
      if (node) {
        node.name = v.name;
        node.text = v.text || '';
        node.note = v.note || '';
        node.emoji = v.emoji || '';
        node.weather = v.weather || '';
        node.time = v.time || '';
        node.color = v.color || '';
      } else {
        const created = { id: uid(), name: v.name, text: v.text || '', note: v.note || '', emoji: v.emoji || '', color: v.color || '', weather: v.weather || '', time: v.time || '', createdAt: Date.now(), seen: true };
        desk.map.nodes.push(created);
        if (!desk.map.current) desk.map.current = created.id;
      }
      saveChat(chat);
      renderDesk();
    },
  });
}

function openLinkEditor() {
  const chat = currentChat();
  const desk = deskOf(chat);
  if (desk.map.nodes.length < 2) {
    toast('Нужно хотя бы две локации');
    return;
  }
  const options = desk.map.nodes.map((n) => n.name);
  openEditor({
    title: 'Новый путь',
    fields: [
      { key: 'from', label: 'Откуда', type: 'select', options, value: options[0] },
      { key: 'to', label: 'Куда', type: 'select', options, value: options[1] || options[0] },
      { key: 'label', label: 'Чем соединены', value: 'дорога' },
    ],
    onSave: (v) => {
      const res = runToolCall(desk, 'link_locations', v);
      if (!res.ok) { toast(res.error || 'Не вышло'); return false; }
      saveChat(chat);
      renderDesk();
    },
  });
}

/* ---------------------------- настройки стола ---------------------------- */

const TOOL_LABELS = [
  ['notebook', 'Блокнот'],
  ['notes', 'Записки'],
  ['lore', 'Лорбук'],
  ['character', 'Персонаж'],
  ['inv', 'Инвентарь'],
  ['map', 'Карта'],
  ['quests', 'Квесты'],
  ['world', 'Мир'],
  ['dice', 'Кубики'],
  ['tables', 'Таблицы событий'],
  ['assistant', 'Помощник'],
];

function applyAnim() {
  // дефолт в store.js — 'none'; фолбэк обязан совпадать, иначе при отсутствующем ключе анимации включатся сами
  document.documentElement.dataset.anim = settings.animations || 'none';
}

function setNarrator(on) {
  settings.narrator = on;
  const all = Object.fromEntries(TOOL_LABELS.map(([id]) => [id, !on || id === 'notebook' || id === 'notes' || id === 'lore' || id === 'assistant']));
  settings.tools = all;
  saveSettings(settings);
}

function deskCfgHtml(desk) {
  const tools = TOOL_LABELS.map(([id, label]) => (
    `<label class="check"><input type="checkbox" data-tool="${id}"${toolVisible(id) ? ' checked' : ''}><span>${label}</span></label>`
  )).join('');

  return `<div class="tool">
    <label class="check">
      <input type="checkbox" data-a="narrator"${settings.narrator ? ' checked' : ''}>
      <span><b>Режим рассказчика</b><br><span class="tool-hint">Прячет персонажа, инвентарь, карту и кубики. Блокнот, записки, лорбук и помощник остаются.</span></span>
    </label>
    <div class="sep"></div>
    ${settings.conceal ? `<h3 class="tool-title">Режим</h3>
    <div class="seg" role="group">
      <button data-a="setmode" data-v="edit" aria-pressed="${desk.mode !== 'immersion'}">Редактирование</button>
      <button data-a="setmode" data-v="immersion" aria-pressed="${desk.mode === 'immersion'}">Погружение</button>
    </div>
    <p class="tool-hint">В погружении скрытые локации, персонажи и связи не видны, а прямые правки запрещены — только через модель. В редактировании видно и можно всё.</p>` : ''}
    <h3 class="tool-title">Боевой трекер</h3>
    <label class="check"><input type="checkbox" data-combat-toggle${desk.combat.enabled ? ' checked' : ''}><span>Включить инструмент «Бой»</span></label>
    <div class="sep"></div>
    <h3 class="tool-title">Синергии</h3>
    <label class="check"><input type="checkbox" data-syn="questDates"${desk.synergy.questDates ? ' checked' : ''}><span>Квесты со сроком (дата из «Мира»)</span></label>
    <label class="check"><input type="checkbox" data-syn="mapWeather"${desk.synergy.mapWeather ? ' checked' : ''}><span>У каждой локации свои время и погода</span></label>
    <label class="check"><input type="checkbox" data-syn="charInventory"${desk.synergy.charInventory ? ' checked' : ''}><span>У каждого персонажа свой инвентарь</span></label>
    <div class="sep"></div>
    <h3 class="tool-title">Инструменты</h3>
    <div class="check-grid">${tools}</div>
    <div class="sep"></div>
    <section class="field">
      <label for="animSelect">Анимации</label>
      <select id="animSelect">
        <option value="full"${settings.animations === 'full' ? ' selected' : ''}>Полные</option>
        <option value="lite"${settings.animations === 'lite' ? ' selected' : ''}>Умеренные</option>
        <option value="none"${settings.animations === 'none' ? ' selected' : ''}>Выключены</option>
      </select>
      <p class="hint">«Выключены» убирает все переходы — полезно на слабых телефонах.</p>
    </section>
    <p class="tool-hint">Настройки общие для всех чатов.</p>
  </div>`;
}

/* ------------------------------- действия стола ------------------------------- */

function openNodeDetails(id, kind) {
  const chat = currentChat();
  const desk = deskOf(chat);
  if (!desk) return;

  if (kind === 'map') {
    const node = (desk.map.nodes || []).find((n) => n.id === id);
    if (!node) return;
    const cur = desk.map.current === node.id;
    openSheetHtml(node.name || 'Локация',
      '<div class="detail">'
      + (node.emoji ? '<div class="detail-emoji">' + escapeHtml(node.emoji) + '</div>' : '')
      + (node.color ? '<div class="detail-color" style="background:' + safeColor(node.color) + '"></div>' : '')
      + (node.text ? '<p>' + escapeHtml(node.text) + '</p>' : '')
      + (node.note ? '<p class="tool-hint">' + escapeHtml(node.note) + '</p>' : '')
      + (node.weather || node.time ? '<p class="tool-hint">' + escapeHtml([node.time, node.weather].filter(Boolean).join(' · ')) + '</p>' : '')
      + '<div class="detail-actions">'
      + (cur ? '<span class="badge ok">вы здесь</span>' : '<button class="btn primary" id="detMove">Перейти сюда</button>')
      + '<button class="btn" id="detEdit">Изменить</button>'
      + '</div></div>');

    document.getElementById('detMove')?.addEventListener('click', () => {
      runToolCall(desk, 'move_to', { node: node.name });
      saveChat(chat); closeEditor(); renderDesk(); renderAll();
      toast('Переход: ' + node.name);
    });
    document.getElementById('detEdit')?.addEventListener('click', () => { closeEditor(); openNodeEditor(node.id); });
    return;
  }

  const ch = (desk.characters || []).find((c) => c.id === id);
  if (!ch) return;
  const rel = (desk.relations || []).filter((r) => r.from === ch.id || r.to === ch.id).map((r) => {
    const other = (desk.characters || []).find((c) => c.id === (r.from === ch.id ? r.to : r.from));
    return (r.label || 'связь') + ' — ' + (other?.name || '—');
  });
  openSheetHtml(ch.name || 'Персонаж',
    '<div class="detail">'
    + '<div class="detail-avatar"' + (ch.color ? ' style="background:' + safeColor(ch.color) + '"' : '') + '>' + escapeHtml(ch.emoji || (ch.name || '?').charAt(0)) + '</div>'
    + (ch.description ? '<p>' + escapeHtml(ch.description) + '</p>' : '')
    + (ch.voice ? '<p class="tool-hint">Голос: ' + escapeHtml(ch.voice) + '</p>' : '')
    + (ch.money ? '<p class="tool-hint">💰 ' + escapeHtml(String(ch.money.amount)) + ' ' + escapeHtml(ch.money.name) + '</p>' : '')
    + (rel.length ? '<p class="tool-hint">Связи: ' + escapeHtml(rel.join('; ')) + '</p>' : '')
    + '<div class="detail-actions">'
    + (ch.id === desk.activeCharacter ? '<span class="badge ok">активен</span>' : '<button class="btn primary" id="detChar">Сделать активным</button>')
    + '<button class="btn" id="detEdit">Изменить</button>'
    + '</div></div>');

  document.getElementById('detChar')?.addEventListener('click', () => {
    desk.activeCharacter = ch.id;
    saveChat(chat); closeEditor(); renderDesk();
    toast('Активный персонаж: ' + ch.name);
  });
  document.getElementById('detEdit')?.addEventListener('click', () => { closeEditor(); openCharacterEditor(ch.id); });
}

function bindSwipeCards(root) {
  let sw = null;

  root.addEventListener('pointerdown', (e) => {
    if (settings.ui?.swipeActions === false) return;
    if (settings.conceal && deskOf(currentChat())?.mode === 'immersion') return;
    const card = e.target.closest('[data-swipe]');
    if (!card || e.target.closest('button')) return;
    sw = { card, x: e.clientX, y: e.clientY, dx: 0, active: false, id: card.dataset.swipe };
  });

  root.addEventListener('pointermove', (e) => {
    if (!sw) return;
    const dx = e.clientX - sw.x;
    const dy = e.clientY - sw.y;
    if (!sw.active) {
      if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy)) return;
      sw.active = true;
      sw.card.classList.add('swiping');
    }
    sw.dx = dx;
    const shift = Math.max(-120, Math.min(120, dx));
    sw.card.style.transform = 'translateX(' + shift + 'px)';
    sw.card.classList.toggle('swipe-del', shift < -50);
    sw.card.classList.toggle('swipe-ok', shift > 50);
  }, { passive: true });

  const finish = async () => {
    if (!sw) return;
    const { card, dx, active, id } = sw;
    sw = null;
    card.classList.remove('swiping', 'swipe-del', 'swipe-ok');
    card.style.transform = '';
    if (!active || Math.abs(dx) < 70) return;

    const [kind, itemId] = String(id).split(':');
    const chat = currentChat();
    const desk = deskOf(chat);
    if (!desk) return;

    if (kind === 'item') {
      if (dx < 0) {
        if (!(await uiConfirm('Выбросить предмет?'))) return;
        runToolCall(desk, 'inv_delete', { name: (desk.inventory.items.find((i) => i.id === itemId) || {}).name || '' });
        saveChat(chat); renderDesk();
        toast('Предмет выброшен');
      } else {
        openEntryEditor('inv', itemId);
      }
      return;
    }

    if (kind === 'quest') {
      const q = (desk.quests || []).find((x) => x.id === itemId);
      if (!q) return;
      if (dx < 0) {
        if (!(await uiConfirm('Удалить квест?'))) return;
        desk.quests = desk.quests.filter((x) => x.id !== itemId);
        saveChat(chat); renderDesk();
        toast('Квест удалён');
      } else {
        q.done = !q.done;
        saveChat(chat); renderDesk();
        toast(q.done ? 'Квест выполнен' : 'Квест возвращён');
      }
    }
  };

  root.addEventListener('pointerup', finish, { passive: true });
  root.addEventListener('pointercancel', finish, { passive: true });
}

let deskAction = async (e) => {
  if (guardBusy()) return;
  const chat = currentChat();
  const desk = deskOf(chat);
  if (!desk) return;

  const btn = e.target.closest('[data-a]');
  if (!btn) return;
  const a = btn.dataset.a;

  if (settings.conceal && desk.mode === 'immersion') {
    const blocked = ['new', 'edit', 'del', 'pin', 'mapnew', 'mapedit', 'mapdel', 'maplink', 'charnew', 'charedit', 'chardel', 'relnew', 'reldel', 'qnew', 'qedit', 'qdel', 'qtoggle', 'slotnew', 'slotedit', 'slotdel', 'invtoggle', 'moneytoggle', 'weighttoggle', 'tagcolor', 'charmoney', 'charweight', 'mapvis', 'charvis', 'relvis'];
    if (blocked.includes(a)) { toast('Режим погружения: правки — через модель'); return; }
  }

  const save = () => { saveChat(chat); renderDesk(); };

  switch (a) {
    case 'tool': desk.query = ''; withViewTransition(() => { deskView = btn.dataset.v; renderDesk(); }); break;
    case 'back': withViewTransition(() => deskBack()); break;
    case 'undoentry': undoJournalEntry(btn.dataset.id); break;

    case 'charedit': openCharacterEditor(btn.dataset.id); break;
    case 'charnew': openCharacterEditor(null); break;
    case 'charimport': {
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = '.png,.json,image/png,application/json';
      inp.addEventListener('change', () => { const f = inp.files?.[0]; if (f) handleCharacterCardFile(f, desk, chat); });
      inp.click();
      break;
    }
    case 'chartoggle': desk.characterEnabled = !desk.characterEnabled; save(); break;
    case 'charswitch': desk.activeCharacter = btn.dataset.id; save(); break;
    case 'chardel': {
      if (!(await uiConfirm('Удалить персонажа?'))) break;
      desk.characters = desk.characters.filter((x) => x.id !== btn.dataset.id);
      if (desk.activeCharacter === btn.dataset.id) desk.activeCharacter = desk.characters[0]?.id || null;
      save();
      break;
    }

    case 'relview': desk.relView = btn.dataset.v; save(); break;
    case 'relnew': {
      const names = (desk.characters || []).map((c) => c.name).filter(Boolean);
      if (names.length < 2) { toast('Нужно хотя бы два персонажа'); break; }
      openEditor({ title: 'Связь', fields: [
        { key: 'from', label: 'От кого', type: 'select', options: names, value: names[0] },
        { key: 'to', label: 'К кому', type: 'select', options: names, value: names[1] },
        { key: 'label', label: 'Что за связь', value: 'союзники' },
      ], onSave: (v) => {
        const res = runToolCall(desk, 'relation_add', v);
        if (!res.ok) { toast(res.error); return false; }
        saveChat(chat);
        renderDesk();
      } });
      break;
    }
    case 'reldel': desk.relations = desk.relations.filter((r) => r.id !== btn.dataset.id); save(); break;
    case 'abnew': openAbilityEditor(null); break;
    case 'abedit': openAbilityEditor(btn.dataset.id); break;
    case 'abdel': {
      const ch = activeCharacter(desk);
      if (!ch) break;
      if (!(await uiConfirm('Удалить способность?'))) break;
      ch.abilities = ch.abilities.filter((x) => x.id !== btn.dataset.id);
      save();
      break;
    }

    case 'maptoggle': desk.map.enabled = !desk.map.enabled; save(); break;

    case 'qnew': openEditor({ title: 'Новый квест', fields: [
      { key: 'title', label: 'Название', value: '' },
      { key: 'text', label: 'Детали', type: 'textarea', rows: 2, value: '' },
      { key: 'priority', label: 'Приоритет', type: 'select', options: ['низкий', 'обычный', 'высокий'], value: 'обычный' },
      { key: 'due', label: 'Срок (дата в мире)', type: 'text', value: '', placeholder: '3 день Пепла' },
    ], onSave: (v) => { const r = runToolCall(desk, 'quest_add', v); if (!r.ok) { toast(r.error || 'Ошибка'); return false; } const q = desk.quests[desk.quests.length - 1]; q.priority = v.priority === 'высокий' ? 'high' : v.priority === 'низкий' ? 'low' : 'normal'; saveChat(chat); renderDesk(); } }); break;
    case 'qedit': {
      const q = desk.quests.find((x) => x.id === btn.dataset.id); if (!q) break;
      openEditor({ title: 'Квест', fields: [
        { key: 'title', label: 'Название', value: q.title },
        { key: 'text', label: 'Детали', type: 'textarea', rows: 2, value: q.text },
        { key: 'priority', label: 'Приоритет', type: 'select', options: ['низкий', 'обычный', 'высокий'], value: q.priority === 'high' ? 'высокий' : q.priority === 'low' ? 'низкий' : 'обычный' },
        { key: 'due', label: 'Срок (дата в мире)', type: 'text', value: q.due || '' },
      ], onSave: (v) => { q.title = v.title || q.title; q.text = v.text || ''; q.due = v.due || ''; q.priority = v.priority === 'высокий' ? 'high' : v.priority === 'низкий' ? 'low' : 'normal'; saveChat(chat); renderDesk(); } });
      break;
    }
    case 'qtoggle': {
      const q = desk.quests.find((x) => x.id === btn.dataset.id);
      if (q) { q.done = !q.done; save(); }
      break;
    }
    case 'qdel': desk.quests = desk.quests.filter((x) => x.id !== btn.dataset.id); save(); break;
    case 'worldtime': desk.world.time = btn.dataset.v; save(); break;
    case 'worldtoggle': desk.world.enabled = !desk.world.enabled; save(); break;
    case 'mapview': desk.map.view = btn.dataset.v; save(); break;
    case 'maplabels': desk.map.labels = desk.map.labels === false; save(); break;
    case 'mapmode': desk.map.mode = btn.dataset.v === 'edit' ? 'edit' : 'view'; save(); break;
    case 'relmode': desk.relMode = btn.dataset.v === 'edit' ? 'edit' : 'view'; save(); break;
    case 'mapvis': {
      const node = desk.map.nodes.find((n) => n.id === btn.dataset.id);
      if (node) { node.hidden = !node.hidden; save(); }
      break;
    }
    case 'charinv': {
      const ch = desk.characters.find((c) => c.id === btn.dataset.id);
      if (ch) { ch.invEnabled = true; save(); }
      break;
    }
    case 'charvis': {
      const ch = desk.characters.find((c) => c.id === btn.dataset.id);
      if (ch) { ch.hidden = !ch.hidden; save(); }
      break;
    }
    case 'relvis': {
      const r = desk.relations.find((x) => x.id === btn.dataset.id);
      if (r) { r.hidden = !r.hidden; save(); }
      break;
    }
    case 'setmode': desk.mode = btn.dataset.v === 'immersion' ? 'immersion' : 'edit'; save(); break;
    case 'rellabels': desk.relLabels = desk.relLabels === false; save(); break;
    case 'mapnew': openNodeEditor(null); break;
    case 'mapbg': {
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = 'image/*';
      inp.onchange = async () => {
        const f = inp.files?.[0];
        if (!f) return;
        try {
          const dataUrl = await fileToDataUrl(f);
          if (dataUrl.length > 900000) { toast('Картинка слишком большая — нужна поменьше'); return; }
          desk.map.bgImage = dataUrl;
          save();
          toast('Фон карты установлен');
        } catch { toast('Не удалось загрузить изображение'); }
      };
      inp.click();
      break;
    }
    case 'mapbgdel': desk.map.bgImage = ''; save(); toast('Фон карты убран'); break;
    case 'tablenew': openTableEditor(null); break;
    case 'tableedit': openTableEditor(btn.dataset.id); break;
    case 'tableroll': {
      const t = (desk.tables || []).find((x) => x.id === btn.dataset.id);
      const r = runToolCall(desk, 'roll_table', { name: t?.name || '' });
      save();
      toast(r.ok ? r.summary : (r.error || 'Не удалось бросить'), 4200);
      break;
    }
    case 'tabledel': {
      if (!(await uiConfirm('Удалить таблицу событий?'))) break;
      desk.tables = (desk.tables || []).filter((x) => x.id !== btn.dataset.id);
      save();
      break;
    }
    case 'mapedit': openNodeEditor(btn.dataset.id); break;
    case 'maplink': openLinkEditor(); break;
    case 'mapmove': {
      const node = desk.map.nodes.find((n) => n.id === btn.dataset.id);
      if (!node) break;
      desk.map.current = node.id;
      save();
      toast('Переход: ' + node.name);
      break;
    }
    case 'mapdel': {
      if (!(await uiConfirm('Удалить локацию и её пути?'))) break;
      desk.map.nodes = desk.map.nodes.filter((n) => n.id !== btn.dataset.id);
      desk.map.edges = desk.map.edges.filter((e) => e.from !== btn.dataset.id && e.to !== btn.dataset.id);
      if (desk.map.current === btn.dataset.id) desk.map.current = desk.map.nodes[0]?.id || null;
      save();
      break;
    }

    case 'new': openEntryEditor(btn.dataset.kind, null); break;
    case 'edit': openEntryEditor(btn.dataset.kind, btn.dataset.id); break;

    case 'del': {
      const kind = btn.dataset.kind;
      const id = btn.dataset.id;
      const arr = kind === 'lore' ? desk.lore.entries : kind === 'inv' ? desk.inventory.items : desk[kind];
      const item = arr.find((x) => x.id === id);
      if (!item) break;
      if (!(await uiConfirm(`Удалить «${item.name || item.title || 'запись'}»?`))) break;
      const snap = kind === 'lore' || kind === 'inv' ? snapshotArea(desk, kind) : null;
      if (kind === 'lore') desk.lore.entries = desk.lore.entries.filter((x) => x.id !== id);
      else if (kind === 'inv') desk.inventory.items = desk.inventory.items.filter((x) => x.id !== id);
      else desk[kind] = desk[kind].filter((x) => x.id !== id);
      if (snap) pushJournal(desk, { area: kind, summary: `Удалено: ${item.name}`, snapshot: snap });
      save();
      break;
    }

    case 'pin': {
      const kind = btn.dataset.kind;
      const arr = kind === 'lore' ? desk.lore.entries : desk[kind];
      const item = arr.find((x) => x.id === btn.dataset.id);
      if (item) { item.pinned = !item.pinned; save(); }
      break;
    }

    case 'loremode': desk.lore.mode = btn.dataset.v; save(); break;

    case 'perm': desk.perms[btn.dataset.area] = btn.dataset.v; save(); break;

    case 'invtoggle': desk.inventory.enabled = !desk.inventory.enabled; save(); break;
    case 'invchar': desk.activeCharacter = btn.dataset.id; save(); break;
    case 'slotstoggle': desk.inventory.slotsEnabled = !desk.inventory.slotsEnabled; save(); break;
    case 'tagcolor': openTagColor(btn.dataset.tag); break;
    case 'charweight': {
      const ch = (desk.characters || []).find((c) => c.id === desk.activeCharacter);
      if (!ch) { toast('Нет активного персонажа'); break; }
      openEditor({ title: 'Лимит веса', fields: [{ key: 'limit', label: 'Лимит, кг', type: 'number', min: 1, value: ch.weightLimit || desk.inventory.weight.limit }], onSave: (v) => { ch.weightLimit = Math.max(1, Number(v.limit) || 20); saveChat(chat); renderDesk(); } });
      break;
    }
    case 'charmoney': {
      const ch = (desk.characters || []).find((c) => c.id === desk.activeCharacter);
      if (!ch) { toast('Нет активного персонажа'); break; }
      openEditor({ title: 'Деньги персонажа', fields: [
        { key: 'name', label: 'Валюта', value: ch.money?.name || 'золото' },
        { key: 'amount', label: 'Количество', type: 'number', value: ch.money?.amount || 0 },
      ], onSave: (v) => { ch.money = { name: v.name || 'золото', amount: Number(v.amount) || 0 }; saveChat(chat); renderDesk(); } });
      break;
    }
    case 'weighttoggle': desk.inventory.weight.enabled = !desk.inventory.weight.enabled; save(); break;
    case 'moneytoggle': desk.inventory.money.enabled = !desk.inventory.money.enabled; save(); break;

    case 'equipslot': {
      const slot = (desk.inventory.slots || []).find((s) => s.id === btn.dataset.id);
      if (!slot) break;
      openEditor({ title: 'Слот', fields: [
        { key: 'name', label: 'Название', value: slot.name },
        { key: 'maxCount', label: 'Максимум предметов (0 — без лимита)', type: 'number', min: 0, value: slot.maxCount || 0 },
      ], onSave: (v) => { slot.name = v.name || slot.name; slot.maxCount = Math.max(0, Number(v.maxCount) || 0); saveChat(chat); renderDesk(); } });
      break;
    }
    case 'slotnew': {
      openEditor({
        title: 'Новый слот',
        fields: [
          { key: 'name', label: 'Название', value: '' },
          { key: 'maxCount', label: 'Максимум предметов (0 — без лимита)', type: 'number', min: 0, value: 0 },
          { key: 'maxWeight', label: 'Максимум кг (0 — без лимита)', type: 'number', min: 0, value: 0 },
        ],
        onSave: (v) => {
          const res = runToolCall(desk, 'add_slot', v);
          if (!res.ok) { toast(res.error || 'Не вышло'); return false; }
          saveChat(chat);
          renderDesk();
        },
      });
      break;
    }

    case 'slotedit': {
      const slot = (desk.inventory.slots || []).find((s) => s.id === btn.dataset.id);
      if (!slot) break;
      openEditor({
        title: 'Слот',
        fields: [
          { key: 'name', label: 'Название', value: slot.name },
          { key: 'maxCount', label: 'Максимум предметов (0 — без лимита)', type: 'number', min: 0, value: slot.maxCount || 0 },
          { key: 'maxWeight', label: 'Максимум кг (0 — без лимита)', type: 'number', min: 0, value: slot.maxWeight || 0 },
        ],
        onSave: (v) => {
          slot.name = v.name || slot.name;
          slot.maxCount = Number(v.maxCount) || 0;
          slot.maxWeight = Number(v.maxWeight) || 0;
          saveChat(chat);
          renderDesk();
        },
      });
      break;
    }

    case 'slotdel': {
      if (!(await uiConfirm('Удалить слот? Предметы останутся, но без слота.'))) break;
      desk.inventory.slots = (desk.inventory.slots || []).filter((s) => s.id !== btn.dataset.id);
      desk.inventory.items.forEach((i) => { if (i.slot === btn.dataset.id) i.slot = ''; });
      save();
      break;
    }

    case 'weightlimit': {
      openEditor({
        title: 'Лимит веса',
        fields: [{ key: 'limit', label: 'Лимит, кг', type: 'number', min: 1, value: desk.inventory.weight.limit }],
        onSave: (v) => { desk.inventory.weight.limit = Math.max(1, Number(v.limit) || 20); saveChat(chat); renderDesk(); },
      });
      break;
    }

    case 'moneyedit': {
      openEditor({
        title: 'Деньги',
        fields: [
          { key: 'name', label: 'Название валюты', value: desk.inventory.money.name },
          { key: 'amount', label: 'Количество', type: 'number', value: desk.inventory.money.amount },
        ],
        onSave: (v) => {
          desk.inventory.money.name = v.name || 'золото';
          desk.inventory.money.amount = Number(v.amount) || 0;
          saveChat(chat); renderDesk();
        },
      });
      break;
    }

    case 'rolldice': {
      const notation = $('#diceNotation')?.value || '1d20';
      const res = rollDice(notation);
      if (!res.ok) { toast(res.error); break; }
      desk.rng.last = { notation: res.notation, detail: res.detail, total: res.total };
      desk.rng.log.unshift({ id: uid(), ts: Date.now(), notation: res.notation, detail: res.detail, total: res.total });
      desk.rng.log = desk.rng.log.slice(0, 50);
      save();
      maybeCrit(desk, res);
      animateDiceResult(res);
      break;
    }

    case 'dossier': buildDossier(btn.dataset.id); break;
    case 'continuity': checkContinuity(); break;
    case 'combattoggle': desk.combat.enabled = !desk.combat.enabled; save(); break;
    case 'combatadd': openEditor({ title: 'Участник боя', fields: [
      { key: 'name', label: 'Имя', value: '' },
      { key: 'init', label: 'Инициатива', type: 'number', value: 10 },
      { key: 'hp', label: 'HP', type: 'number', value: 10 },
      { key: 'status', label: 'Состояние', value: '' },
    ], onSave: (v) => {
      const hp = Math.max(1, Number(v.hp) || 10);
      desk.combat.list.push({ id: uid(), name: v.name || 'Участник', init: Number(v.init) || 0, hp, maxHp: hp, status: v.status || '' });
      desk.combat.list.sort((a, b) => b.init - a.init);
      saveChat(chat); renderDesk();
    } }); break;
    case 'combatroll': {
      desk.combat.list.forEach((p) => { p.init = 1 + Math.floor(Math.random() * 20); });
      desk.combat.list.sort((a, b) => b.init - a.init);
      save();
      toast('Инициатива брошена');
      break;
    }
    case 'combatnext': {
      if (!desk.combat.list.length) { toast('Нет участников'); break; }
      desk.combat.active = true;
      desk.combat.turn = (desk.combat.turn + 1) % desk.combat.list.length;
      if (desk.combat.turn === 0) desk.combat.round += 1;
      save();
      break;
    }
    case 'combatend': desk.combat.active = !desk.combat.active; if (!desk.combat.active) { desk.combat.round = 1; desk.combat.turn = 0; } save(); break;
    case 'combatdel': desk.combat.list = desk.combat.list.filter((p) => p.id !== btn.dataset.id); save(); break;
    case 'combatdamage': {
      const p = desk.combat.list.find((x) => x.id === btn.dataset.id);
      if (!p) break;
      openEditor({ title: 'HP: ' + p.name, fields: [
        { key: 'delta', label: 'Изменение HP (минус — урон)', type: 'number', value: -1 },
        { key: 'status', label: 'Состояние', value: p.status || '' },
      ], onSave: (v) => {
        p.hp = Math.max(0, Math.min(p.maxHp, p.hp + (Number(v.delta) || 0)));
        p.status = v.status || '';
        saveChat(chat); renderDesk();
      } });
      break;
    }
    case 'quickdice': {
      const res = rollDice(btn.dataset.v);
      if (!res.ok) break;
      desk.rng.last = { notation: res.notation, detail: res.detail, total: res.total };
      desk.rng.log.unshift({ id: uid(), ts: Date.now(), notation: res.notation, detail: res.detail, total: res.total });
      desk.rng.log = desk.rng.log.slice(0, 50);
      save();
      maybeCrit(desk, res);
      animateDiceResult(res);
      break;
    }

    case 'rollnumber': {
      const opts = {
        min: Number($('#rngMin')?.value) || 1,
        max: Number($('#rngMax')?.value) || 100,
        step: Number($('#rngStep')?.value) || 1,
        count: Number($('#rngCount')?.value) || 1,
        modifier: Number($('#rngMod')?.value) || 0,
        advantage: $('#rngAdv')?.value || 'none',
      };
      const res = rollInt(opts);
      if (!res.ok) { toast(res.error); break; }
      Object.assign(desk.rng, { min: opts.min, max: opts.max, step: opts.step, count: opts.count, modifier: opts.modifier, advantage: opts.advantage });
      desk.rng.last = { notation: `число ${opts.min}…${opts.max}`, detail: res.detail, total: res.total };
      desk.rng.log.unshift({ id: uid(), ts: Date.now(), notation: `число ${opts.min}…${opts.max}`, detail: res.detail, total: res.total });
      desk.rng.log = desk.rng.log.slice(0, 50);
      save();
      break;
    }

    case 'pickrandom': {
      const raw = $('#pickList')?.value || '';
      desk.rng.pickList = raw;
      const res = pickRandom(raw);
      if (!res.ok) { toast(res.error); break; }
      desk.rng.last = { notation: `выбор из ${res.pool}`, detail: res.choice, total: res.choice };
      desk.rng.log.unshift({ id: uid(), ts: Date.now(), notation: `выбор из ${res.pool}`, detail: res.choice, total: res.choice });
      desk.rng.log = desk.rng.log.slice(0, 50);
      save();
      break;
    }

    case 'clearlog': desk.rng.log = []; desk.rng.last = null; save(); break;

    case 'journal': openJournal(); break;

    case 'asstcfg': openAssistantConfig(); break;
    case 'asstclear': {
      if (!(await uiConfirm('Очистить переписку с помощником?'))) break;
      desk.assistant.messages = [];
      save();
      break;
    }
    case 'qa': assistantSend(btn.dataset.q); break;
    case 'qaadd': addCustomAction(); break;
    case 'asstsend': {
      const v = $('#asstInput')?.value || '';
      assistantSend(v);
      break;
    }

    default: break;
  }
}

/* ---------------------- история правок сообщений ---------------------- */

function snapshotChat(chat, label) {
  chat.snapshots = Array.isArray(chat.snapshots) ? chat.snapshots : [];
  chat.snapshots.unshift({
    ts: Date.now(),
    label,
    // снимки стола внутри версий не тащим в undo-копию: они раздували хранилище
    // кратно (каждый откат дублировал все desk-снимки всех сообщений)
    messages: JSON.parse(JSON.stringify(chat.messages.map((m) => {
      if (!Array.isArray(m.versions)) return m;
      return { ...m, versions: m.versions.map((v) => ({ ...v, desk: undefined })) };
    }))),
    summary: chat.summary,
    summaryAt: chat.summaryAt,
  });
  chat.snapshots = chat.snapshots.slice(0, 6);
}


function renderMinimap(chat) {
  const box = el.minimap;
  if (!box) return;
  const desk = chat?.desk;
  const concealing = !!(desk?.concealEnabled && desk?.mode === 'immersion');
  const nodes = (desk?.map?.nodes || []).filter((n) => !concealing || !n.hidden);
  const show = settings.ui?.minimap !== false && desk?.map?.enabled && nodes.length > 0;
  if (!show) { box.hidden = true; return; }

  const W = 104; const Hh = 74;
  const xs = nodes.map((n) => Number.isFinite(n.x) ? n.x : 500);
  const ys = nodes.map((n) => Number.isFinite(n.y) ? n.y : 320);
  const minX = Math.min(...xs); const maxX = Math.max(...xs) || minX + 1;
  const minY = Math.min(...ys); const maxY = Math.max(...ys) || minY + 1;
  const pad = 8;
  const sx = (x) => pad + ((x - minX) / (maxX - minX || 1)) * (W - pad * 2);
  const sy = (y) => pad + ((y - minY) / (maxY - minY || 1)) * (Hh - pad * 2);

  const lines = (desk.map.edges || []).map((e) => {
    const a = nodes.find((n) => n.id === e.from);
    const b = nodes.find((n) => n.id === e.to);
    if (!a || !b) return '';
    return '<line x1="' + sx(a.x ?? 500) + '" y1="' + sy(a.y ?? 320) + '" x2="' + sx(b.x ?? 500) + '" y2="' + sy(b.y ?? 320) + '" stroke="var(--line)" stroke-width="1"/>';
  }).join('');

  const dots = nodes.map((n) => {
    const cur = n.id === desk.map.current;
    return '<circle cx="' + sx(n.x ?? 500) + '" cy="' + sy(n.y ?? 320) + '" r="' + (cur ? 3.4 : 2.1) + '" fill="' + (safeColor(n.color) || (cur ? 'var(--accent)' : 'var(--muted)')) + '"' + (cur ? ' class="mm-cur"' : '') + '/>';
  }).join('');

  const pos = settings.minimapPos;
  if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
    box.style.left = Math.max(6, Math.min(window.innerWidth - W - 6, pos.x)) + 'px';
    box.style.top = Math.max(6, Math.min(window.innerHeight - Hh - 6, pos.y)) + 'px';
    box.style.bottom = 'auto';
  } else {
    box.style.left = '';
    box.style.top = '';
    box.style.bottom = '';
  }
  const cam = desk.map.cam || { x: 0, y: 0, w: 1000, h: 640 };
  const spanX = (maxX - minX) || 1;
  const spanY = (maxY - minY) || 1;
  const vx = pad + ((cam.x - minX) / spanX) * (W - pad * 2);
  const vy = pad + ((cam.y - minY) / spanY) * (Hh - pad * 2);
  const vw = Math.max(8, (cam.w / spanX) * (W - pad * 2));
  const vh = Math.max(6, (cam.h / spanY) * (Hh - pad * 2));
  const viewRect = '<rect class="mm-view" x="' + vx + '" y="' + vy + '" width="' + vw + '" height="' + vh + '" rx="2"/>';
  box.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + Hh + '" width="' + W + '" height="' + Hh + '">' + lines + dots + viewRect + '</svg>';
  box.hidden = false;
}

function renderStatusChips(chat) {
  const box = el.statusChips;
  if (!box) return;
  const desk = chat?.desk;
  if (settings.ui?.statusChips === false || !desk) { box.hidden = true; return; }

  const chips = [];
  const here = (desk.map?.nodes || []).find((n) => n.id === desk.map?.current && !(desk.concealEnabled && desk.mode === 'immersion' && n.hidden));
  const immersionChips = !!(desk.concealEnabled && desk.mode === 'immersion');
  const activeRaw2 = (desk.characters || []).find((c) => c.id === desk.activeCharacter);
  const active = activeRaw2 && !(immersionChips && activeRaw2.hidden) ? activeRaw2 : null;
  const push = (icon, text, tool) => chips.push('<button class="status-chip" data-status="' + tool + '">' + icon + ' ' + escapeHtml(text) + '</button>');

  if (desk.hud?.location && here) push('📍', here.name, 'map');
  if (desk.hud?.time && desk.world?.enabled) {
    const time = [here?.time || desk.world.time, here?.weather || desk.world.weather].filter(Boolean).join(' · ');
    if (time) push('🕯️', time, 'world');
  }
  if (desk.hud?.money && desk.inventory?.enabled && desk.inventory.money?.enabled && !(active && active.invEnabled === false)) {
    const money = (desk.synergy?.charInventory && active) ? (active.money || { name: 'золото', amount: 0 }) : desk.inventory.money;
    push('💰', String(money.amount), 'inv');
  }
  const activeQuests = (desk.quests || []).filter((q) => !q.done).length;
  if (activeQuests) push('🎯', String(activeQuests), 'quests');

  box.innerHTML = chips.join('');
  box.hidden = !chips.length;
}

function applyLocationTint() {
  const chat = currentChat();
  const dsk = chat?.desk;
  const immersion = !!(dsk?.concealEnabled && dsk?.mode === 'immersion');
  const node = dsk?.map?.nodes?.find((n) => n.id === dsk.map.current);
  const color = (node && !(immersion && node.hidden)) ? (node.color || '') : '';
  document.documentElement.style.setProperty('--loc', color || 'transparent');
  document.documentElement.classList.toggle('has-loc', !!color);
  // эксперимент: фон-карта погружения — картинка карты под лентой чата
  const bd = document.getElementById('mapBackdrop');
  if (bd) {
    const show = settings.ui?.mapBackdrop === true && immersion && !!dsk?.map?.bgImage;
    bd.hidden = !show;
    if (show) {
      const url = 'url("' + dsk.map.bgImage + '")';
      if (bd.style.backgroundImage !== url) bd.style.backgroundImage = url;
    }
  }
}

/** Эффективная стоимость чата: сохранённая, а для легаси без поля cost — по токенам и кэшу по текущим ценам. */
function effectiveChatCost(c) {
  const u = c?.usage;
  if (!u) return 0;
  if (u.cost > 0) return u.cost;
  return calcCost(
    { promptTokens: u.in || 0, completionTokens: u.out || 0, cacheHitTokens: u.cache || 0 },
    { priceIn: settings.priceIn, priceOut: settings.priceOut, priceCache: settings.priceCache }
  );
}

function totalChatsCost() {
  return chats.reduce((s, c) => s + effectiveChatCost(c), 0);
}

function updateUsageLabel() {
  const el = $('.drawer-ver');
  if (!el) return;
  const sum = chats.reduce((a, c) => ({ i: a.i + (c.usage?.in || 0), o: a.o + (c.usage?.out || 0) }), { i: 0, o: 0 });
  const total = sum.i + sum.o;
  const costStr = formatCost(totalChatsCost(), settings.costCurrency);
  el.textContent = total
    ? 'Deep Chat v' + APP_VERSION + ' · ~' + total.toLocaleString('ru-RU') + ' ток' + (costStr ? ' · ~' + costStr : '')
    : 'Deep Chat v' + APP_VERSION + ' · неофициальный клиент';
}

function updateUndoState() {
  const btn = $('#btnUndo');
  if (!btn) return;
  const chat = currentChat();
  const has = !!(chat?.snapshots?.length);
  btn.disabled = !has;
  btn.title = has ? `Отменить: ${chat.snapshots[0].label}` : 'Нечего отменять';
}

function undoChat() {
  if (guardBusy()) return;
  const chat = currentChat();
  if (!chat?.snapshots?.length) {
    toast('Нечего отменять');
    return;
  }
  const last = chat.snapshots.shift();
  chat.messages = last.messages;
  if ('summary' in last) { if (last.summary === undefined) delete chat.summary; else chat.summary = last.summary; }
  if ('summaryAt' in last) { if (last.summaryAt === undefined) delete chat.summaryAt; else chat.summaryAt = last.summaryAt; }
  chat.updatedAt = Date.now();
  saveChat(chat);
  renderAll();
  toast(`Отменено: ${last.label}`);
}

async function deleteMessage(id, force = false) {
  if (guardBusy()) return;
  const chat = currentChat();
  if (!force && !(await uiConfirm('Удалить сообщение? Действие можно отменить кнопкой ↶.'))) return;
  const idx = chat.messages.findIndex((m) => m.id === id);
  if (idx < 0) return;
  snapshotChat(chat, 'удаление сообщения');
  chat.messages.splice(idx, 1);
  scrubAnchors(chat);
  if (chat.summaryAt && idx < chat.summaryAt) chat.summaryAt--;
  if (chat.summaryAt !== undefined && chat.summaryAt <= 0) { chat.summaryAt = undefined; chat.summary = undefined; }
  chat.updatedAt = Date.now();
  saveChat(chat);
  renderAll();
  toast('Сообщение удалено');
}

async function rollbackTo(id) {
  if (guardBusy()) return;
  const chat = currentChat();
  const idx = chat.messages.findIndex((m) => m.id === id);
  if (idx < 0) return;
  const tail = chat.messages.length - idx - 1;
  if (tail <= 0) {
    toast('Это последнее сообщение');
    return;
  }
  if (!(await uiConfirm(`Удалить ${tail} сообщений после этого?`))) return;
  snapshotChat(chat, `откат (−${tail})`);
  chat.messages = chat.messages.slice(0, idx + 1);
  if (chat.summaryAt && idx + 1 < chat.summaryAt) { chat.summary = undefined; chat.summaryAt = undefined; }
  scrubAnchors(chat);
  chat.updatedAt = Date.now();
  saveChat(chat);
  renderAll();
  toast(`Откатили на ${tail} назад`);
}

function openEditMessage(id) {
  if (guardBusy()) return;
  const chat = currentChat();
  const msg = chat.messages.find((m) => m.id === id);
  if (!msg) return;
  openEditor({
    title: msg.role === 'user' ? 'Изменить сообщение' : 'Изменить ответ',
    fields: [
      { key: 'content', label: 'Текст', type: 'textarea', rows: 8, value: msg.content },
    ],
    onSave: (v) => {
      snapshotChat(chat, 'правка сообщения');
      msg.content = v.content || '';
      // правка покрытого конспектом сообщения делает конспект устаревшим
      const eIdx = chat.messages.indexOf(msg);
      if (chat.summaryAt && eIdx >= 0 && eIdx < chat.summaryAt) { chat.summary = undefined; chat.summaryAt = undefined; }
      msg.updatedAt = Date.now();
      chat.updatedAt = Date.now();
      saveChat(chat);
      renderAll();
      toast('Сохранено');
    },
  });
}

function stripMarkdown(src) {
  return String(src || '')
    .replace(/```[\s\S]*?```/g, (b) => b.replace(/```[a-z]*\n?/gi, '').replace(/```/g, ''))
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '• ')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .trim();
}

async function copyToClipboard(text) {
  if (await copyText(text)) toast('Скопировано');
  else toast('Не удалось скопировать');
}

function openMessageMenu(id) {
  if (guardBusy()) return;
  const chat = currentChat();
  const msg = chat?.messages.find((m) => m.id === id);
  if (!msg) return;
  openSheetHtml(
    msg.role === 'user' ? 'Ваше сообщение' : 'Ответ модели',
    `<div class="list">
      <button class="btn" data-msg="edit" data-id="${id}">Изменить текст</button>
      <button class="btn" data-msg="branch" data-id="${id}">Создать развилку</button>
      <button class="btn" data-msg="color" data-id="${id}">Цвет текста</button>
      <button class="btn" data-msg="pin" data-id="${id}">${msg.pinned ? 'Снять закладку' : 'Закладка'}</button>
      <button class="btn" data-msg="copy" data-id="${id}">Копировать (Markdown)</button>
      <button class="btn" data-msg="copytext" data-id="${id}">Копировать как текст</button>
      <button class="btn" data-msg="rollback" data-id="${id}">Откатить сюда (удалить всё после)</button>
      <button class="btn danger" data-msg="del" data-id="${id}">Удалить сообщение</button>
    </div>`
  );
}

async function maybeSummarize(chat) {
  if (settings.autoSummary === false) return;
  const total = chat.messages.length;
  const covered = chat.summaryAt || 0;
  if (total < 30 || total - covered < 16) return;
  if (summarizingChats.has(chat.id)) return;
  summarizingChats.add(chat.id);
  const upto = total - 8;
  // Берём непокрытое с начала диапазона, по целым сообщениям до ~12000 знаков:
  // summaryAt двигается ровно за взятыми — дыр между конспектом и историей нет.
  const chunk = [];
  let accLen = 0;
  for (let i = covered; i < upto; i++) {
    const m = chat.messages[i];
    if (!m?.content) continue;
    const line = `${m.role === 'user' ? 'Автор' : 'Модель'}: ${m.content}`;
    if (chunk.length && accLen + line.length > 12000) break;
    chunk.push({ idx: i, line });
    accLen += line.length + 2;
  }
  if (!chunk.length) { summarizingChats.delete(chat.id); return; }

  const text = chunk.map((c) => c.line).join('\n\n');
  try {
    let out = '';
    await streamChat(
      {
        baseUrl: settings.baseUrl,
        apiKey: settings.apiKey,
        model: settings.model || 'deepseek-chat',
        messages: [
          { role: 'system', content: 'Ты архивист истории. Сожми фрагмент в 5–8 предложений: сюжет, герои, важные обещания и детали. Без оценок и вступлений.' },
          { role: 'user', content: text },
        ],
        temperature: 0.3,
        maxTokens: 600,
      },
      (d) => { if (d.content) out += d.content; },
      new AbortController().signal
    );
    if (out.trim()) {
      let merged = [chat.summary, out.trim()].filter(Boolean).join('\n');
      if (merged.length > 8000) {
        const cut = merged.indexOf('. ', merged.length - 8000);
        merged = cut > 0 ? merged.slice(cut + 2) : merged.slice(-8000);
      }
      chat.summary = merged;
      chat.summaryAt = chunk[chunk.length - 1].idx + 1;
      saveChat(chat);
    }
  } catch { /* тихо */ } finally {
    summarizingChats.delete(chat.id);
  }
}

function openMessageList() {
  const chat = currentChat();
  if (!chat || !chat.messages.length) { toast('Пока нет сообщений'); return; }
  const rows = chat.messages.map((m, i) => `
    <button class="msg-nav" data-goto="${m.id}">
      <span class="msg-nav-i">${m.role === 'user' ? '🙋' : '🤖'}</span>
      <span class="msg-nav-t">${escapeHtml((m.content || (m.reasoning ? 'размышления…' : '')).slice(0, 70))}</span>
      <span class="msg-nav-n">${i + 1}</span>
    </button>`).join('');
  openSheetHtml('Лента сообщений', `<div class="list">${rows}</div>`);
}

function scrollToMessage(id) {
  ensureMessageRendered(id);
  const node = byDataId(el.messages, id);
  if (!node) return;
  node.scrollIntoView({ block: 'center', behavior: 'smooth' });
  node.classList.remove('flash');
  void node.offsetWidth;
  node.classList.add('flash');
}

function extractChapters(chat) {
  const out = [];
  if (!chat || !Array.isArray(chat.messages)) return out;
  chat.messages.forEach((m, i) => {
    if (m.role !== 'assistant' || !m.content) return;
    let inFence = false;
    for (const line of String(m.content).split('\n')) {
      if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
      if (inFence) continue;
      const mm = line.match(/^(#{2,3})\s+(.*?)\s*#*\s*$/);
      if (!mm) continue;
      const text = mm[2].replace(/[*_`~]/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim();
      if (text) out.push({ level: mm[1].length, text, msgId: m.id, msgIndex: i });
    }
  });
  return out;
}

function scrollToChapter(msgId, text) {
  ensureMessageRendered(msgId);
  const node = byDataId(el.messages, msgId);
  if (node) {
    const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const heads = [...node.querySelectorAll('.ai-body h2, .ai-body h3')];
    const target = heads.find((h) => norm(h.textContent) === norm(text))
      || heads.find((h) => norm(text) && norm(h.textContent).includes(norm(text).slice(0, 30)));
    if (target) {
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      target.classList.remove('flash-h');
      void target.offsetWidth;
      target.classList.add('flash-h');
      return;
    }
  }
  scrollToMessage(msgId);
}

function openChatToc() {
  const chat = currentChat();
  if (!chat) return;
  const chapters = extractChapters(chat);
  if (!chapters.length) {
    openSheetHtml('Оглавление', '<div class="empty">Заголовков глав (##) в истории пока нет. Попросите ИИ оформлять главы заголовками — они появятся здесь.</div>');
    return;
  }
  openSheetHtml('Оглавление',
    '<div class="list toc-list">' + chapters.map((c, j) =>
      '<button class="msg-nav toc-item lvl' + c.level + '" data-toc-msg="' + c.msgId + '" data-toc-text="' + escapeHtml(c.text) + '">'
      + '<span class="toc-n">' + (j + 1) + '</span>'
      + '<span class="msg-nav-t">' + escapeHtml(c.text) + '</span>'
      + '<span class="msg-nav-n">' + (c.msgIndex + 1) + '</span></button>').join('')
    + '</div>');
}

function branchChat(id) {
  if (guardBusy()) return;
  const chat = currentChat();
  const idx = chat.messages.findIndex((m) => m.id === id);
  if (idx < 0) return;
  const isUser = chat.messages[idx].role === 'user';
  const keep = chat.messages.slice(0, isUser ? idx : idx + 1);
  const draft = isUser ? chat.messages[idx].content : '';

  const folderId = chat.folderId || uid();
  const folderTitle = chat.folderTitle || chat.title || 'История';
  chat.folderId = folderId;
  chat.folderTitle = folderTitle;
  saveChat(chat);

  const fork = {
    id: uid(),
    title: `${(chat.title || 'История').slice(0, 40)} · ветка`,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messages: JSON.parse(JSON.stringify(keep)),
    draft,
    desk: chat.desk ? JSON.parse(JSON.stringify(chat.desk)) : undefined,
    ...(chat.summary && chat.summaryAt && keep.length > chat.summaryAt ? { summary: chat.summary, summaryAt: chat.summaryAt } : {}),
    snapshots: [],
    parentId: chat.id,
    folderId,
    folderTitle,
  };
  chats.unshift(fork);
  currentId = fork.id;
  persist(fork);
  el.input.value = draft;
  autoGrow();
  renderAll();
  toast('Ветка создана — сообщение не отправлено');
}

function openTagColor(name) {
  const chat = currentChat();
  const desk = deskOf(chat);
  if (!desk) return;
  const palette = ['', '#ff7b7b', '#ffcf7a', '#9ee493', '#7fd6f0', '#82aaff', '#c9a0ff', '#ff9ecf', '#ffffff'];
  openSheetHtml('Цвет тега «' + name + '»', '<div class="swatches">' + palette.map((c) =>
    '<button class="swatch" data-tagcolor="' + (c || '') + '" style="background:' + (c || 'var(--elev-2)') + '">' + (c ? '' : '×') + '</button>'
  ).join('') + '</div><p class="tool-hint">Цвет применяется ко всем предметам с этим тегом.</p>');

  document.querySelectorAll('[data-tagcolor]').forEach((b) => b.addEventListener('click', () => {
    if (!desk.inventory.tagColors) desk.inventory.tagColors = {};
    if (b.dataset.tagcolor) desk.inventory.tagColors[name] = b.dataset.tagcolor;
    else delete desk.inventory.tagColors[name];
    saveChat(chat);
    renderDesk();
    closeEditor();
  }));
}

function openTextColor(id) {
  if (guardBusy()) return;
  const chat = currentChat();
  const msg = chat.messages.find((m) => m.id === id);
  if (!msg) return;
  const palette = ['', '#ff7b7b', '#ffcf7a', '#9ee493', '#7fd6f0', '#82aaff', '#c9a0ff', '#ff9ecf'];
  openSheetHtml('Цвет текста', '<div class="swatches">' + palette.map((c) =>
    '<button class="swatch" data-color="' + (c || '') + '" style="background:' + (c || 'var(--elev-2)') + '">' + (c ? '' : '×') + '</button>'
  ).join('') + '</div><section class="field"><label>Или HEX-код</label><input id="colorHex" type="text" value="' + escapeHtml(msg.color || '') + '" placeholder="#ffcc00"></section><button class="btn primary" id="colorApply">Применить</button>');

  document.querySelectorAll('[data-color]').forEach((b) => b.addEventListener('click', () => {
    msg.color = b.dataset.color || '';
    saveChat(chat);
    renderAll();
    closeEditor();
  }));
  const ap = document.getElementById('colorApply');
  if (ap) ap.addEventListener('click', () => {
    const v = document.getElementById('colorHex')?.value.trim() || '';
    msg.color = /^#?[0-9a-fA-F]{3,8}$/.test(v) ? (v.startsWith('#') ? v : '#' + v) : '';
    saveChat(chat);
    renderAll();
    closeEditor();
  });
}

const drawerPanel = () => $('.drawer-panel', el.drawer);
const drawerBackdrop = () => $('.drawer-backdrop', el.drawer);

let drawerHideTimer = null;
let drawerSettleTimer = null;

function openDrawer() {
  if (wideLayoutOn() && !el.drawer.hidden) { closeDrawer(); return; }
  clearTimeout(drawerHideTimer);
  el.drawer.hidden = false;
  renderChatList();
  updateUsageLabel();
  refreshBackupNote();
  el.drawer.classList.remove('dragging');
  requestAnimationFrame(() => el.drawer.classList.add('open'));
  syncDesktopLayout();
}

function closeDrawer() {
  el.drawer.classList.remove('open');
  el.drawer.classList.remove('dragging');
  el.search.value = '';
  clearTimeout(drawerHideTimer);
  drawerHideTimer = setTimeout(() => {
    if (!el.drawer.classList.contains('open')) { el.drawer.hidden = true; syncDesktopLayout(); }
  }, 260);
  syncDesktopLayout();
}

function beginDrag() {
  el.drawer.hidden = false;
  el.drawer.classList.remove('open');
  el.drawer.classList.add('dragging');
  renderChatList();
  refreshBackupNote();
}

function settleDrag(open) {
  const panel = drawerPanel();
  const back = drawerBackdrop();
  el.drawer.classList.remove('dragging');
  panel.style.transform = `translateX(${open ? '0%' : '-100%'})`;
  back.style.opacity = open ? '0.55' : '0';
  clearTimeout(drawerSettleTimer);
  drawerSettleTimer = setTimeout(() => {
    el.drawer.classList.toggle('open', open);
    panel.style.removeProperty('transform');
    back.style.removeProperty('opacity');
    clearTimeout(drawerHideTimer);
    if (!open) el.drawer.hidden = true;
  }, 270);
}

/* ------------------------------ настройки ------------------------------ */

const UI_LABELS = {
  deskSections: 'Секции стола',
  previews: 'Превью плиток',
  badges: 'Бейджи внимания',
  graphHighlight: 'Подсветка графов',
  weightBar: 'Полоса веса',
  avatars: 'Аватары',
  detailSheet: 'Панель деталей',
  minimap: 'Мини-карта',
  kanban: 'Канбан квестов',
  timeline: 'Таймлайн мира',
  statusChips: 'Статус-чипы',
  journal: 'Журнал хода',
  fog: 'Туман войны',
  movingGrid: 'Движущаяся сетка',
  viewTransitions: 'Переходы экранов',
  swipeActions: 'Свайп-действия',
  chatStats: 'Счётчик сообщений',
  compact: 'Компактный режим',
  sound: 'Звук и вибрация',
  autoTitle: 'Автоназвания чатов',
  dossier: 'ИИ-досье персонажа',
  continuity: 'Проверка континуитета',
  zenWriter: 'Пишущий экран',
  hudStrip: 'HUD-строка над композером',
  entityLinks: 'Ссылки-сущности в тексте',
  coachMarks: 'Подсказки жестов (один раз)',
  tocScrubber: 'Ползунок оглавления',
  deskTabs: 'Быстрые вкладки стола',
  mapBackdrop: 'Фон-карта в погружении',
  locAccent: 'Акцент следует за локацией',
  diceTray: 'Лоток кубиков',
  versionDiff: 'Сравнение версий (diff)',
  commandPalette: 'Командная палитра (Ctrl+K)',
  desktopLayout: 'Десктопная раскладка (широкий экран)',
  deskRail: 'Рельса инструментов стола на десктопе',
};

const UI_CHAT_KEYS = ['minimap', 'statusChips', 'journal', 'movingGrid', 'viewTransitions', 'swipeActions', 'chatStats', 'compact', 'sound', 'autoTitle'];
const UI_DESK_KEYS = ['deskSections', 'previews', 'badges', 'graphHighlight', 'weightBar', 'avatars', 'detailSheet', 'kanban', 'timeline', 'fog', 'dossier', 'continuity'];
// Эксперименты живут отдельным блоком в настройках, а не в общих списках интерфейса
const EXP_UI_KEYS = ['zenWriter', 'hudStrip', 'entityLinks', 'coachMarks', 'tocScrubber', 'deskTabs', 'mapBackdrop', 'locAccent', 'diceTray', 'versionDiff', 'commandPalette', 'desktopLayout', 'deskRail'];

/** Пресеты интерфейса: меняют только оформление/поведение, не ключ/модель/промпт/стол. */
const UI_PRESETS = {
  minimal: {
    label: 'Минимальный',
    desc: 'Ничего лишнего: только чат.',
    animations: 'none', smoothOutput: false, pseudoStream: false, askTool: false, autoSummary: false,
    ui: {
      ...Object.fromEntries([...UI_CHAT_KEYS, ...UI_DESK_KEYS, ...EXP_UI_KEYS].map((k) => [k, false])),
      bgAnim: false, bookMode: false, msgAvatars: false, density: 'normal', bubbleStyle: 'bubbles',
    },
  },
  default: {
    label: 'Обычный',
    desc: 'Заводские настройки интерфейса.',
    animations: DEFAULT_SETTINGS.animations, smoothOutput: false, pseudoStream: false, askTool: true, autoSummary: false,
    ui: { ...DEFAULT_SETTINGS.ui },
  },
  full: {
    label: 'Полный',
    desc: 'Все интерфейсные возможности и эксперименты включены.',
    animations: 'full', smoothOutput: true, pseudoStream: false, askTool: true, autoSummary: false,
    ui: {
      minimap: true, statusChips: true, journal: true, movingGrid: true, viewTransitions: true,
      swipeActions: true, chatStats: true, compact: false, sound: true, autoTitle: true,
      deskSections: true, previews: true, badges: true, graphHighlight: true, weightBar: true,
      avatars: true, detailSheet: true, kanban: true, timeline: true, fog: true,
      dossier: true, continuity: true, bgAnim: true, bookMode: false, msgAvatars: true,
      zenWriter: true, hudStrip: true, entityLinks: true, coachMarks: true, tocScrubber: true,
      deskTabs: true, mapBackdrop: true, locAccent: true, diceTray: true, versionDiff: true,
      commandPalette: true, desktopLayout: true, deskRail: true,
    },
  },
};

function refreshUiPresetButtons() {
  $$('.uipreset-btn').forEach((btn) => {
    const p = UI_PRESETS[btn.dataset.presetUi];
    if (!p) return;
    const uiMatch = Object.entries(p.ui).every(([k, v]) => settings.ui?.[k] === v);
    const topMatch = ['animations', 'smoothOutput', 'pseudoStream', 'askTool', 'autoSummary']
      .every((k) => p[k] === undefined || settings[k] === p[k]);
    const active = uiMatch && topMatch;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

async function applyUiPreset(name) {
  const p = UI_PRESETS[name];
  if (!p) return;
  if (!(await uiConfirm(`Применить пресет «${p.label}»? ${p.desc}\nТекущие настройки интерфейса будут заменены. Ключ, модель, промпт и материалы стола не изменятся.`, { okText: 'Применить', danger: false }))) return;
  settings = { ...settings, ui: { ...settings.ui, ...p.ui } };
  for (const k of ['animations', 'smoothOutput', 'pseudoStream', 'askTool', 'autoSummary']) {
    if (p[k] !== undefined) settings[k] = p[k];
  }
  saveSettings(settings);
  fillSettingsForm();
  applyTheme(settings.theme);
  applyAccent();
  applyReading();
  applyAnim();
  syncExperimental();
  renderAll();
  toast(`Пресет «${p.label}» применён`);
}

/** Применяет экспериментальные тумблеры: классы на html + видимость виджетов. */
function syncExperimental() {
  const ui = settings.ui || {};
  const root = document.documentElement;
  const classMap = [
    ['zenWriter', 'exp-zen'], ['hudStrip', 'exp-hud'], ['entityLinks', 'exp-entities'],
    ['tocScrubber', 'exp-toc'], ['deskTabs', 'exp-deskTabs'], ['mapBackdrop', 'exp-mapbd'],
    ['locAccent', 'exp-locacc'], ['diceTray', 'exp-dice'], ['versionDiff', 'exp-vdiff'],
  ];
  for (const [k, cls] of classMap) root.classList.toggle(cls, ui[k] === true);
  const show = (id, on) => { const elx = document.getElementById(id); if (elx) elx.hidden = !on; };
  show('btnWriter', ui.zenWriter === true);
  show('tocScrubber', ui.tocScrubber === true);
  show('btnPalette', ui.commandPalette === true);
  if (ui.hudStrip !== true) show('hudStrip', false);
  else renderHudStrip();
  if (ui.diceTray !== true) show('diceTray', false);
  else renderDiceTray();
  applyLocationTint();
  syncDesktopLayout();
}

/** Десктопная раскладка включена тумблером и экран широкий. */
function wideLayoutOn() {
  return mqWide.matches && settings.ui?.desktopLayout !== false;
}

function fillSettingsForm() {
  $('#skKey').value = settings.apiKey || '';
  $('#skBase').value = settings.baseUrl || '';
  $('#skModel').value = settings.model || 'deepseek-chat';
  $('#skTemp').value = String(settings.temperature ?? 0.75);
  $('#tempVal').textContent = String(settings.temperature ?? 0.75);
  $('#skMax').value = String(settings.maxTokens ?? 4096);
  if ($('#skPriceIn')) $('#skPriceIn').value = settings.priceIn ? String(settings.priceIn) : '';
  if ($('#skPriceOut')) $('#skPriceOut').value = settings.priceOut ? String(settings.priceOut) : '';
  if ($('#skPriceCache')) $('#skPriceCache').value = settings.priceCache ? String(settings.priceCache) : '';
  if ($('#skCostCurrency')) $('#skCostCurrency').value = settings.costCurrency || '$';
  if ($('#skCostLimit')) $('#skCostLimit').value = settings.costLimit ? String(settings.costLimit) : '';
  if ($('#skSyncUrl')) $('#skSyncUrl').value = settings.syncUrl || '';
  if ($('#skSyncPass')) $('#skSyncPass').value = settings.syncPass || '';
  $('#skSys').value = settings.systemPrompt || '';
  $('#skAutoTrim').checked = settings.autoTrim !== false;
  if ($('#skAutoSummary')) $('#skAutoSummary').checked = settings.autoSummary === true;
  $('#skSmooth').checked = settings.smoothOutput === true;
  if ($('#skPseudoStream')) $('#skPseudoStream').checked = settings.pseudoStream === true;
  $('#skSmoothSpeed').value = String(settings.smoothSpeed || 80);
  $('#skMenuMode').value = settings.menuMode || 'long';
  $('#skConceal').checked = settings.conceal === true;
  if ($('#skAskTool')) $('#skAskTool').checked = settings.askTool !== false;
  if ($('#skFont')) {
    $('#skFont').value = settings.font || 'system';
    $('#skFontSize').value = String(settings.fontSize || 15);
    $('#skLineHeight').value = String(settings.lineHeight || 1.6);
    $('#skDensity').value = settings.ui?.density || 'normal';
    $('#skBubbleStyle').value = settings.ui?.bubbleStyle || 'bubbles';
    $('#skBgIntensity').value = settings.ui?.bgIntensity || 'low';
    $('#skBgPattern').value = settings.ui?.bgPattern || 'waves';
    $('#skBookMode').checked = settings.ui?.bookMode === true;
    $('#skMsgAvatars').checked = settings.ui?.msgAvatars !== false;
    if ($('#skBgAnim')) $('#skBgAnim').checked = settings.ui?.bgAnim !== false;
  }
  const accent = $('#skAccent');
  if (accent) accent.value = /^#[0-9a-f]{6}$/i.test(settings.accent || '') ? settings.accent : '#4d6bfe';
  markGenrePresets();
  const guidesOn = $('#skGuides');
  if (guidesOn) guidesOn.checked = settings.toolGuides?.enabled !== false;
  const guideBox = $('#toolGuides');
  if (guideBox) {
    guideBox.innerHTML = Object.entries(TOOL_GUIDE_DEFAULTS).map(([key, def]) => {
      const val = settings.toolPrompts?.[key];
      const text = (val === undefined || val === null) ? def : val;
      return '<div class="guide-row"><label>' + TOOL_GUIDE_TITLES[key] + '</label>'
        + '<textarea data-guide="' + key + '" rows="2">' + escapeHtml(text) + '</textarea>'
        + '<button type="button" class="mini-btn" data-guide-reset="' + key + '">Сброс</button></div>';
    }).join('');
  }
  // Тумблеры интерфейса делим на столовые и чатовые — раньше все 22 жили
  // одним списком в «Интерфейсе стола», хотя половина относится к чату.
  // sound/compact и все эксперименты читаются как ===true, остальные тумблеры — «выкл только если false».
  // Генератор обязан показывать фактическое состояние, а не «вкл при отсутствии ключа».
  const UI_ON_ONLY = new Set(['sound', 'compact', ...EXP_UI_KEYS]);
  const uiChecked = (k) => (UI_ON_ONLY.has(k) ? settings.ui?.[k] === true : settings.ui?.[k] !== false);
  const fillUiBox = (box, keys) => {
    if (!box) return;
    box.innerHTML = keys.filter((k) => UI_LABELS[k]).map((k) =>
      '<label class="check"><input type="checkbox" data-ui="' + k + '"' + (uiChecked(k) ? ' checked' : '') + '><span>' + UI_LABELS[k] + '</span></label>'
    ).join('');
    box.querySelectorAll('[data-ui]').forEach((cb) => cb.addEventListener('change', () => {
      settings = { ...settings, ui: { ...settings.ui, [cb.dataset.ui]: cb.checked } };
      saveSettings(settings);
      syncExperimental();
      refreshUiPresetButtons();
      renderDesk();
      renderAll();
    }));
  };
  fillUiBox($('#uiToggles'), UI_DESK_KEYS);
  fillUiBox($('#uiTogglesChat'), UI_CHAT_KEYS);
  fillUiBox($('#expToggles'), EXP_UI_KEYS);
  $('#skMaxCtx').value = String(settings.maxContext ?? 64000);
  applyTheme(settings.theme || 'dark');
  syncExperimental();
  refreshUiPresetButtons();
}

async function refreshStorage() {
  const info = await storageInfo();
  const modeEl = $('#storageMode');
  const badgeEl = $('#storageBadge');
  const usageEl = $('#storageUsage');
  const barEl = $('#storageBar');
  const hintEl = $('#storageHint');

  if (!modeEl) return;

  modeEl.textContent = info.mode === 'idb' ? 'IndexedDB' : 'localStorage';
  usageEl.textContent = formatBytes(info.usage || 0);

  const pct = info.quota ? Math.min(100, (info.usage / info.quota) * 100) : 0;
  barEl.style.width = `${Math.max(1.5, pct)}%`;

  if (info.persistent) {
    badgeEl.textContent = 'постоянное';
    badgeEl.className = 'badge ok';
    hintEl.textContent = `Браузер обещал не удалять данные. Резервная копия всё равно нужна: очистка браузера стирает всё. Объём: ${formatBytes(info.quota || 0)}.`;
  } else {
    badgeEl.textContent = 'может быть удалено';
    badgeEl.className = 'badge warn';
    hintEl.textContent = 'Браузер может вытеснить данные при нехватке места (особенно Safari на iOS). Установите приложение на экран «Домой» и скачайте резервную копию.';
  }
}

async function refreshBackupNote() {
  if (!el.backupNote) return;
  const meta = getMeta();
  const last = Number(meta.lastBackupAt) || 0;
  const days = last ? Math.floor((Date.now() - last) / 86400000) : null;
  const stale = !last || days >= 14;

  el.backupNote.hidden = !stale;
  if (!stale) return;
  el.backupText.textContent = last
    ? `Копия: ${days} дн. назад — пора обновить`
    : 'Резервная копия ещё не создавалась';
}

function openSettings() {
  fillSettingsForm();
  el.settings.hidden = false;
  showSettingsPage(settingsPage);
  el.btnModel.classList.add('open');
  $('#testResult').textContent = '';
  $('#testResult').className = 'test-result';
  ensurePersistent().then(() => refreshStorage());
  refreshStorage();
}

function closeSettings() {
  el.settings.hidden = true;
  el.btnModel.classList.remove('open');
}

/* ------------------------------- экспорт/импорт ------------------------------- */

/** Копия для экспорта без API-ключа помощника: файл бэкапа не должен уносить секреты. */
function scrubbedForExport(chat) {
  const copy = JSON.parse(JSON.stringify(chat));
  if (copy?.desk?.assistant) copy.desk.assistant.apiKey = '';
  return copy;
}

function exportChat(kind) {
  const chat = currentChat();
  if (!chat || !chat.messages.length) {
    toast('Нечего экспортировать');
    return;
  }

  if (kind === 'json') {
    download(`${safeName(chat.title)}.json`, JSON.stringify(scrubbedForExport(chat), null, 2), 'application/json');
    toast('JSON сохранён');
    return;
  }

  if (kind === 'html') {
    downloadBookHtml(chat);
    return;
  }

  const lines = [
    `# ${chat.title}`,
    '',
    `_Модель: ${chat.messages.find((m) => m.model)?.model || activeModel()} · ${new Date(chat.createdAt).toLocaleString('ru-RU')}_`,
    '',
  ];
  for (const m of chat.messages) {
    if (m.role === 'user') {
      lines.push('**Вы:**', '', m.content, '');
    } else if (m.content) {
      if (m.reasoning) lines.push('<details><summary>Размышления</summary>', '', m.reasoning, '', '</details>', '');
      lines.push('**Deep Chat:**', '', m.content, '');
    }
  }
  download(`${safeName(chat.title)}.md`, lines.join('\n'), 'text/markdown');
  toast('Markdown сохранён');
}

const BOOK_CSS = `
:root{color-scheme:light dark}
body{margin:0;font-family:Georgia,'Times New Roman',serif;line-height:1.65;background:#f7f3ea;color:#262019}
@media (prefers-color-scheme:dark){body{background:#14161c;color:#e6e1d5}}
main{max-width:700px;margin:0 auto;padding:32px 18px 80px}
h1{font-size:28px;line-height:1.25}
.meta{opacity:.65;font-size:14px;margin-bottom:24px}
.toc{background:rgba(127,127,127,.12);border-radius:12px;padding:14px 18px;margin-bottom:28px}
.toc h2{margin:0 0 8px;font-size:18px}
.toc ol{margin:0;padding-left:22px}
.toc li.lvl3{margin-left:18px;font-size:.92em}
.toc a{color:inherit;text-decoration:none}
.toc a:hover{text-decoration:underline}
.who{font-family:system-ui,sans-serif;font-size:11px;letter-spacing:.08em;text-transform:uppercase;opacity:.55;margin:26px 0 4px}
.msg.user{background:rgba(127,127,127,.10);border-left:3px solid rgba(127,127,127,.4);padding:6px 14px;border-radius:0 10px 10px 0}
.msg h2,.msg h3{scroll-margin-top:16px}
pre{overflow-x:auto;background:rgba(127,127,127,.14);padding:10px 12px;border-radius:8px}
code{font-family:ui-monospace,Consolas,monospace;font-size:.88em}
img{max-width:100%}
blockquote{border-left:3px solid rgba(127,127,127,.4);margin-left:0;padding-left:14px;opacity:.9}
`.trim();

function downloadBookHtml(chat) {
  const esc = escapeHtml;
  const chapters = extractChapters(chat);
  const allIds = [];
  const parts = [];
  for (const m of chat.messages) {
    if (m.role === 'user') {
      if (m.content) parts.push('<div class="msg user"><div class="who">Вы</div>' + renderMarkdown(m.content) + '</div>');
      continue;
    }
    if (!m.content && !m.reasoning) continue;
    let html = renderMarkdown(m.content || '');
    html = html.replace(/<h([23])(\s[^>]*)?>/g, (mm, lvl, attrs) => {
      const id = 'ch' + allIds.length;
      allIds.push(id);
      return '<h' + lvl + (attrs || '') + ' id="' + id + '">';
    });
    let block = '<div class="msg ai"><div class="who">Deep Chat</div>';
    if (m.reasoning) block += '<details><summary>Размышления</summary>' + renderMarkdown(m.reasoning) + '</details>';
    block += html + '</div>';
    parts.push(block);
  }
  const toc = chapters.length
    ? '<nav class="toc"><h2>Оглавление</h2><ol>' + chapters.map((c, i) =>
        '<li class="lvl' + c.level + '"><a href="#' + (allIds[i] || '') + '">' + esc(c.text) + '</a></li>').join('') + '</ol></nav>'
    : '';
  const model = chat.messages.find((m) => m.model)?.model || activeModel();
  const doc = '<!doctype html>\n<html lang="ru">\n<head>\n<meta charset="utf-8">\n'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
    + '<title>' + esc(chat.title || 'Чат') + '</title>\n<style>\n' + BOOK_CSS + '\n</style>\n</head>\n<body><main>\n'
    + '<h1>' + esc(chat.title || 'Чат') + '</h1>\n'
    + '<div class="meta">Модель: ' + esc(model) + ' · ' + esc(new Date(chat.createdAt).toLocaleString('ru-RU')) + ' · сообщений: ' + chat.messages.length + '</div>\n'
    + toc + '\n' + parts.join('\n') + '\n</main></body>\n</html>';
  download(`${safeName(chat.title)}.html`, doc, 'text/html');
  toast('HTML-книга сохранена');
}

/* --------------------------- синхронизация (Cloudflare KV) --------------------------- */

let syncTimer = null;
let syncRunning = false;

function setSyncStatus(txt) {
  const elx = document.getElementById('syncStatus');
  if (elx) elx.textContent = txt || '';
}
function syncConfigured() {
  return !!(settings.syncUrl?.trim() && settings.syncPass);
}
function cleanHistory(list) {
  return list.filter((raw) => raw && typeof raw.id === 'string' && Array.isArray(raw.messages))
    .map((raw) => ({ ...normalize(raw), desk: raw.desk ? normalizeDesk(raw.desk) : defaultDesk() }));
}
function addTombstone(id) {
  const list = getTombstones().filter((x) => x.id !== id);
  list.push({ id, ts: Date.now() });
  setMeta({ syncTombstones: list.slice(-500) });
}
function scheduleSyncPush() {
  if (!syncConfigured()) return;
  setMeta({ syncDirty: 1 });
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => { syncNow(false); }, 60000);
}

/**
 * Синхронизация: сначала подтягиваем облачный снимок (если он новее последнего
 * синхронизированного), сливаем по чатам и tombstones, затем выгружаем свой.
 * @param {boolean} manual — ручной запуск: форсируем проверку облака и пуш
 */
async function syncNow(manual = false) {
  if (syncRunning) return false;
  if (storageMode() === 'local') {
    const msg = 'Синхронизация приостановлена: основная история недоступна. Повторите после восстановления IndexedDB.';
    setSyncStatus(msg);
    if (manual) toast(msg, 6000);
    return false;
  }
  const base = normalizeSyncUrl(settings.syncUrl);
  const pass = settings.syncPass || '';
  if (!base || !pass) {
    if (manual) {
      setSyncStatus('Заполните адрес воркера и кодовую фразу');
      toast('Сначала укажите адрес воркера и кодовую фразу в «Данные и копии»');
    }
    return false;
  }
  syncRunning = true;
  setSyncStatus('Синхронизация…');
  try {
    if (manual && pass.length < 8) toast('Кодовая фраза короткая — защищённость снимка целиком на ней', 4000);
    const head = await getSyncMeta(base, pass);
    const lastAt = Number(getMeta().syncLastAt) || 0;
    let mergedChanged = false;

    if (head.exists && (manual || head.updatedAt > lastAt)) {
      const env = await getSnapshot(base, pass);
      if (env) {
        let payload;
        try {
          payload = await decryptSnapshot(env, pass);
        } catch {
          throw new Error('Не удалось расшифровать снимок — проверьте кодовую фразу');
        }
        const remoteChats = cleanHistory(Array.isArray(payload.chats) ? payload.chats : []);
        const remoteTombs = Array.isArray(payload.deleted) ? payload.deleted : [];
        const merged = mergeHistory(chats, remoteChats, [...getTombstones(), ...remoteTombs]);
        mergedChanged = !!(merged.added || merged.updated || merged.removed);
        if (mergedChanged) {
          chats = merged.chats.sort((a, b) => b.updatedAt - a.updatedAt);
          if (currentId && !chats.some((c) => c.id === currentId)) currentId = chats[0]?.id || null;
          el.input.value = currentChat()?.draft || '';
          const savedOk = await saveChats(chats);
          if (savedOk === false) throw new Error('Не удалось сохранить после синхронизации (хранилище переполнено)');
          saveCurrent(currentId);
          renderAll();
        }
        setMeta({ syncTombstones: merged.tombstones });
      }
    }

    const needPush = manual || getMeta().syncDirty === 1 || mergedChanged || !head.exists;
    if (needPush) {
      const payload = {
        app: 'deep-chat',
        version: 2,
        exportedAt: new Date().toISOString(),
        chats: chats.map(scrubbedForExport),
        deleted: getTombstones(),
      };
      // монотонный updatedAt: если часы этого устройства отстают, снимок всё равно новее облачного
      const envelope = await encryptSnapshot(payload, pass, { updatedAt: Math.max(Date.now(), (head?.updatedAt || 0) + 1) });
      await putSnapshot(base, pass, envelope);
      setMeta({ syncLastAt: envelope.updatedAt, syncDirty: 0 });
    } else {
      setMeta({ syncLastAt: Math.max(lastAt, head.updatedAt || 0) });
    }
    setSyncStatus('Синхронизировано ' + new Date().toLocaleTimeString('ru-RU'));
    if (manual) toast('Синхронизация выполнена');
    return true;
  } catch (e) {
    console.warn('sync failed', e);
    setSyncStatus('Ошибка синхронизации: ' + (e.message || String(e)));
    if (manual) toast('Синхронизация не удалась: ' + (e.message || e), 5000);
    return false;
  } finally {
    syncRunning = false;
  }
}

function exportAll() {
  if (!chats.length) {
    toast('Пока нечего сохранять');
    return;
  }
  const payload = {
    app: 'deep-chat',
    version: 2,
    exportedAt: new Date().toISOString(),
    chats: chats.map(scrubbedForExport),
  };
  download(`deep-chat-копия-${dateStamp()}.json`, JSON.stringify(payload, null, 2), 'application/json');
  setMeta({ lastBackupAt: Date.now() });
  refreshBackupNote();
  refreshStorage();
  toast(`Копия: ${chats.length} чатов`);
}

async function importAll(file) {
  if (guardBusy()) return;
  try {
    if (file.size > 64 * 1024 * 1024) throw new Error('Файл слишком большой (лимит 64 МБ)');
    const text = await file.text();
    const data = JSON.parse(text);
    const list = Array.isArray(data) ? data : data?.chats;
    if (!Array.isArray(list)) throw new Error('В файле нет списка чатов');
    if (list.length > 5000) throw new Error('В файле слишком много чатов (лимит 5000)');

    const merged = mergeHistory(chats, cleanHistory(list), getTombstones(), { importing: true });
    const { added, updated } = merged;
    const savedOk = await saveChats(merged.chats);
    if (!savedOk) throw new Error('Не удалось сохранить импорт: хранилище переполнено');
    chats = merged.chats;
    setMeta({ syncTombstones: merged.tombstones });
    if (added || updated) scheduleSyncPush();
    renderAll();
    toast(`Импорт: добавлено ${added}, обновлено ${updated}`, 4200);
  } catch (e) {
    toast(`Не удалось импортировать: ${e.message}`, 4200);
  }
}

/* --------------------------- экспорт/импорт стола --------------------------- */

function exportDesk() {
  const chat = currentChat();
  const desk = deskOf(chat);
  if (!chat || !desk) return;
  const payload = {
    app: 'deep-chat-desk',
    version: 1,
    exportedAt: new Date().toISOString(),
    chat: { id: chat.id, title: chat.title },
    desk: scrubbedForExport(chat).desk,
  };
  download(`стол-${safeName(chat.title)}-${dateStamp()}.json`, JSON.stringify(payload, null, 2), 'application/json');
  toast('Стол сохранён в файл');
}

async function importDesk(file) {
  if (guardBusy()) return;
  const chat = currentChat();
  if (!chat) return;
  try {
    if (file.size > 32 * 1024 * 1024) throw new Error('Файл слишком большой (лимит 32 МБ)');
    const data = JSON.parse(await file.text());
    const deskSrc = (data && typeof data === 'object') ? (data.desk || data) : null;
    const DESK_KEYS = ['notebook', 'notes', 'lore', 'inventory', 'characters', 'map', 'quests', 'assistant', 'journal', 'rng', 'tables', 'world'];
    if (!deskSrc || typeof deskSrc !== 'object' || !DESK_KEYS.some((k) => k in deskSrc)) {
      throw new Error('В файле нет данных стола');
    }
    if (!(await uiConfirm(`Заменить текущий стол чата «${chat.title || 'Без названия'}» импортированным? Текущий стол и журнал правок будут заменены.`, { okText: 'Заменить', danger: true }))) return;
    chat.desk = normalizeDesk(deskSrc);
    saveChat(chat);
    $('#deskMenu').hidden = true;
    renderDesk();
    renderAll();
    toast('Стол импортирован');
  } catch (e) {
    toast(`Не удалось импортировать стол: ${e.message}`, 4000);
  }
}

/* ------------------------------- меню чата ------------------------------- */

const COMMANDS = [
  { cmd: '/roll', hint: 'Бросок: /roll 2d6+3' },
  { cmd: '/lore', hint: 'Открыть лорбук' },
  { cmd: '/note', hint: 'Открыть записки' },
  { cmd: '/inv', hint: 'Открыть инвентарь' },
  { cmd: '/quest', hint: 'Добавить квест: /quest Найти маяк' },
  { cmd: '/time', hint: 'Время суток: /time вечер' },
  { cmd: '/help', hint: 'Список команд' },
];

function hideCmdPalette() {
  const p = document.getElementById('cmdPalette');
  if (p) p.hidden = true;
}

function updateCmdPalette() {
  const p = document.getElementById('cmdPalette');
  if (!p) return;
  const val = el.input.value;
  if (!val.startsWith('/') || val.includes('\n')) { p.hidden = true; return; }
  const token = val.split(' ')[0].toLowerCase();
  const list = COMMANDS.filter((c) => c.cmd.startsWith(token) || token === '/');
  if (!list.length) { p.hidden = true; return; }
  p.innerHTML = list.map((c) => '<button type="button" class="cmd-item" data-cmd="' + c.cmd + '"><b>' + c.cmd + '</b><span>' + c.hint + '</span></button>').join('');
  p.hidden = false;
}

function runCommand(raw) {
  const text = String(raw || '').trim();
  const [cmd, ...rest] = text.split(/\s+/);
  const arg = rest.join(' ');
  const chat = currentChat();
  const desk = deskOf(chat);
  hideCmdPalette();
  el.input.value = '';
  autoGrow();
  updateSendState();

  if (cmd === '/roll') {
    if (!desk) return;
    const res = runToolCall(desk, 'roll_dice', { notation: arg || '1d20' });
    if (res.ok) { saveChat(chat); toast('🎲 ' + res.detail + ' = ' + res.total, 4000); }
    else toast(res.error || 'Неверная формула');
    return;
  }
  if (cmd === '/quest') {
    if (!desk || !arg) { toast('Формат: /quest Название'); return; }
    const res = runToolCall(desk, 'quest_add', { title: arg });
    saveChat(chat);
    toast(res.ok ? 'Квест добавлен' : res.error || 'Ошибка');
    return;
  }
  if (cmd === '/time') {
    if (!desk || !arg) { toast('Формат: /time вечер'); return; }
    desk.world.time = arg;
    saveChat(chat);
    renderDesk();
    toast('Время: ' + arg);
    return;
  }
  if (cmd === '/lore' || cmd === '/note' || cmd === '/inv') {
    openDesk(cmd === '/lore' ? 'lore' : cmd === '/note' ? 'notes' : 'inv');
    return;
  }
  if (cmd === '/help') {
    openSheetHtml('Команды', '<div class="list">' + COMMANDS.map((c) => '<div class="card"><div class="card-main"><div class="card-title">' + c.cmd + '</div><div class="card-text">' + c.hint + '</div></div></div>').join('') + '</div>');
    return;
  }
  toast('Неизвестная команда: ' + cmd);
}

function maybeAutoTitle(chat, asst) {
  if (settings.ui?.autoTitle === false) return;
  if (chat.autoTitled) return;
  const text = stripMarkdown(asst.content || '').trim();
  if (!text) return;
  const firstUser = chat.messages.find((m) => m.role === 'user');
  const looksDefault = !chat.title || chat.title === 'Новый чат'
    || (firstUser && chat.title === firstUser.content.slice(0, 52).trim() + (firstUser.content.length > 52 ? '…' : ''));
  if (!looksDefault) return;
  const sentence = text.split(/[.!?\n]/)[0].trim();
  const title = (sentence || text).slice(0, 52).trim();
  if (title) {
    chat.title = title;
    chat.autoTitled = true;
    saveChat(chat);
    renderChatList();
  }
}

function printChat() {
  const chat = currentChat();
  if (!chat) return;
  const box = document.getElementById('printView');
  if (!box) return;
  box.innerHTML = '<h1>' + escapeHtml(chat.title || 'Deep Chat') + '</h1>'
    + '<p class="pdate">' + new Date(chat.createdAt || Date.now()).toLocaleDateString('ru-RU') + '</p>'
    + chat.messages.filter((m) => m.content).map((m) =>
      '<section class="pmsg ' + (m.role === 'user' ? 'pu' : 'pa') + '">'
      + '<div class="prole">' + (m.role === 'user' ? 'Автор' : 'Модель') + '</div>'
      + '<div class="ptext">' + renderMarkdown(m.content) + '</div></section>').join('');
  document.body.classList.add('printing');
  setTimeout(() => {
    window.print();
    setTimeout(() => document.body.classList.remove('printing'), 600);
  }, 120);
}

function openMessageSearch(global = false) {
  const chat = currentChat();
  if (!global && (!chat || !chat.messages.length)) { toast('Пока нет сообщений'); return; }
  if (global && !chats.length) { toast('Чатов пока нет'); return; }
  openSheetHtml(global ? 'Поиск по всем чатам' : 'Поиск по сообщениям',
    '<div class="seg search-scope" role="group" aria-label="Область поиска">'
    + '<button type="button" data-scope="chat">Этот чат</button>'
    + '<button type="button" data-scope="all">Все чаты</button>'
    + '</div>'
    + '<input id="msgSearch" type="search" placeholder="Найти в этом чате…" style="width:100%;margin:10px 0">'
    + '<div id="msgSearchList" class="list"></div>');

  const input = document.getElementById('msgSearch');
  const list = document.getElementById('msgSearchList');
  const scopeBtns = [...input.parentElement.querySelectorAll('[data-scope]')];
  let scope = global ? 'all' : 'chat';

  const syncScope = () => {
    scopeBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.scope === scope)));
    input.placeholder = scope === 'all' ? 'Найти во всех чатах…' : 'Найти в этом чате…';
    const t = document.getElementById('editorTitle');
    if (t) t.textContent = scope === 'all' ? 'Поиск по всем чатам' : 'Поиск по сообщениям';
  };

  const findIn = (c, q, plain) => {
    const qLower = q.toLowerCase();
    const out = [];
    (c?.messages || []).forEach((m, i) => {
      const text = plain ? stripMarkdown(m.content || '') : (m.content || '');
      const at = text.toLowerCase().indexOf(qLower);
      if (at < 0) return;
      const from = Math.max(0, at - 40);
      const snippet = (from > 0 ? '…' : '') + text.slice(from, at + q.length + 60) + '…';
      out.push({ m, i, snippet, at: at - from + (from > 0 ? 1 : 0) });
    });
    return out;
  };

  const hitHtml = (hit, q, chatId) => {
    const before = hit.snippet.slice(0, hit.at);
    const word = hit.snippet.slice(hit.at, hit.at + q.length);
    const after = hit.snippet.slice(hit.at + q.length);
    return '<button class="msg-nav gs-item" data-goto="' + hit.m.id + '"' + (chatId ? ' data-chat="' + chatId + '"' : '') + '>'
      + '<span class="msg-nav-i">' + (hit.m.role === 'user' ? '🙋' : '🤖') + '</span>'
      + '<span class="msg-nav-t">' + escapeHtml(before) + '<mark>' + escapeHtml(word) + '</mark>' + escapeHtml(after) + '</span>'
      + '<span class="msg-nav-n">' + (hit.i + 1) + '</span></button>';
  };

  const render = () => {
    const q = String(input.value || '').trim();
    if (!q) { list.innerHTML = '<p class="tool-hint">Введите слово или фразу.</p>'; return; }
    if (scope === 'chat') {
      const hits = findIn(currentChat(), q, false);
      list.innerHTML = hits.length
        ? hits.slice(0, 50).map((h) => hitHtml(h, q)).join('')
        : '<div class="empty">Ничего не найдено.</div>';
      return;
    }
    let total = 0;
    const groups = [];
    for (const c of chats) {
      if (total >= 80) break;
      const hits = findIn(c, q, true);
      if (hits.length) { groups.push({ c, hits }); total += hits.length; }
    }
    if (!total) { list.innerHTML = '<div class="empty">Ничего не найдено.</div>'; return; }
    let html = '';
    let shown = 0;
    for (const g of groups) {
      if (shown >= 80) break;
      html += '<div class="gs-head">' + escapeHtml(g.c.title || 'Без названия') + '<span class="gs-count">' + g.hits.length + '</span></div>';
      for (const h of g.hits) {
        if (shown >= 80) break;
        html += hitHtml(h, q, g.c.id);
        shown++;
      }
    }
    list.innerHTML = html;
  };

  scopeBtns.forEach((b) => b.addEventListener('click', () => { scope = b.dataset.scope; syncScope(); render(); }));
  input.addEventListener('input', render);
  syncScope();
  render();
  input.focus();
}

function openPinnedList() {
  const chat = currentChat();
  if (!chat) return;
  const pinned = chat.messages.filter((m) => m.pinned);
  openSheetHtml('Закладки',
    pinned.length
      ? '<div class="list">' + pinned.map((m, i) => '<button class="msg-nav" data-goto="' + m.id + '">'
        + '<span class="msg-nav-i">📌</span>'
        + '<span class="msg-nav-t">' + escapeHtml(stripMarkdown(m.content || '').slice(0, 80)) + '</span>'
        + '<span class="msg-nav-n">' + (i + 1) + '</span></button>').join('') + '</div>'
      : emptyArt('pins') + '<div class="empty">Пока нет закладок. Зажмите сообщение → «Закладка».</div>');
}

function openChatTags() {
  const chat = currentChat();
  if (!chat) return;
  openEditor({
    title: 'Теги чата',
    fields: [{ key: 'tags', label: 'Теги через запятую', value: (chat.tags || []).join(', ') }],
    onSave: (v) => {
      chat.tags = String(v.tags || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 12);
      saveChat(chat);
      renderChatList();
      renderAll();
      toast('Теги обновлены');
    },
  });
}

function openChatMenu(id) {
  menuChatId = id;
  const c = chats.find((x) => x.id === id);
  el.menuTitle.textContent = c ? (c.title || 'Чат') : 'Чат';
  el.chatMenu.hidden = false;
}

function closeChatMenu() {
  el.chatMenu.hidden = true;
  menuChatId = null;
}

/* -------------------------------- свайпы -------------------------------- */

function ensureDeskChat() {
  if (!currentChat()) {
    createChat();
    renderAll();
  }
  return currentChat();
}

function beginDeskDrag() {
  const d = elDesk();
  ensureDeskChat();
  d.hidden = false;
  d.classList.remove('open');
  d.classList.add('dragging');
  if (!d.querySelector('.desk-grid')) renderDesk();
}

function applyDrawerDrag(p) {
  const clamped = Math.max(0, Math.min(1, p));
  drawerPanel().style.transform = `translateX(${(-100 + clamped * 100).toFixed(2)}%)`;
  drawerBackdrop().style.opacity = String((clamped * 0.55).toFixed(3));
  return clamped;
}

/** Стол живёт справа: p = 0 за правым краем, 1 — на экране */
function applyDeskDrag(p) {
  const clamped = Math.max(0, Math.min(1, p));
  elDesk().style.transform = `translateX(${((1 - clamped) * 100).toFixed(2)}%)`;
  return clamped;
}

let deskSettleTimer = null;
function settleDesk(open) {
  const d = elDesk();
  d.classList.remove('dragging');
  if (open) {
    d.style.transform = 'translateX(0)';
    clearTimeout(deskSettleTimer);
    deskSettleTimer = setTimeout(() => {
      d.classList.add('open');
      d.style.removeProperty('transform');
    }, 280);
  } else {
    d.style.transform = 'translateX(100%)';
    clearTimeout(deskSettleTimer);
    deskSettleTimer = setTimeout(() => {
      d.classList.remove('open');
      d.style.transform = '';
      d.hidden = true;
    }, 280);
  }
}

function bindSwipe() {
  const blocked = '.code-block, .md table, input, textarea, select, [contenteditable], .variant-scroll, .ask-steps, .status-chips, .char-tabs, .quick-row, .mg-svg, .minimap';
  let drag = null;

  const anySheetOpen = () => !el.settings.hidden || !el.chatMenu.hidden || !$('#deskMenu').hidden || !$('#deskEditor').hidden;

  document.addEventListener('touchstart', (e) => {
    drag = null;
    if (wideLayoutOn()) return; // на широких экранах панели не свайпаются, а докнуты
    if (e.touches.length !== 1) return;
    if (anySheetOpen()) return;

    const target = e.target;
    const t = e.touches[0];
    const base = { x: t.clientX, y: t.clientY, lastX: t.clientX, lastT: Date.now(), vx: 0, decided: false, active: false, progress: 0 };

    if (target.closest('.drawer-panel')) {
      drag = { ...base, mode: 'drawer-close' };
      return;
    }

    if (target.closest('.desk')) {
      if (deskView !== 'grid' || target.closest(blocked)) return;
      drag = { ...base, mode: 'desk-close', progress: 1 };
      return;
    }

    if (target.closest(blocked) || target.closest('.sheet') || !el.drawer.hidden) return;
    // открывающие свайпы — только от краёв экрана, иначе горизонтальные
    // скроллеры в середине (вкладки опросника, чипы) уводят в шторки
    const edgeW = window.innerWidth || 390;
    if (t.clientX >= 72 && t.clientX <= edgeW - 72) return;

    drag = { ...base, mode: 'pick' };
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!drag || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - drag.x;
    const dy = t.clientY - drag.y;
    const nowMs = Date.now();
    const dtMs = nowMs - drag.lastT;
    if (dtMs > 0) drag.vx = drag.vx * 0.7 + ((t.clientX - drag.lastX) / dtMs) * 0.3;
    drag.lastX = t.clientX;
    drag.lastT = nowMs;

    if (!drag.decided) {
      if (Math.abs(dx) < 9) return;
      if (Math.abs(dy) > Math.abs(dx) * 1.2) { drag = null; return; }

      let mode = drag.mode;
      if (mode === 'pick') mode = dx > 0 ? 'drawer-open' : 'desk-open';
      if (mode === 'drawer-close' && dx > 0) { drag = null; return; }   // панель закрываем движением влево
      if (mode === 'desk-close' && dx < 0) { drag = null; return; }     // стол закрываем движением вправо

      drag.mode = mode;
      drag.decided = true;
      drag.active = true;
      if (mode === 'drawer-open') beginDrag();
      else if (mode === 'desk-open') beginDeskDrag();
    }

    const W = window.innerWidth || 390;
    if (drag.mode === 'drawer-open') drag.progress = applyDrawerDrag(Math.abs(dx) / W);
    else if (drag.mode === 'drawer-close') drag.progress = applyDrawerDrag(1 - Math.abs(dx) / W);
    else if (drag.mode === 'desk-open') drag.progress = applyDeskDrag(Math.abs(dx) / W);
    else if (drag.mode === 'desk-close') drag.progress = applyDeskDrag(1 - Math.abs(dx) / W);

    if (e.cancelable) e.preventDefault();
  }, { passive: false });

  const finish = () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (!d.active) return;

    // Открытие — если вытянули на 35% ширины экрана (закрытие — от 30%),
    // либо быстрый флик в нужную сторону даже с меньшего расстояния.
    const OPEN_AT = 0.35;
    const CLOSE_AT = 0.3;
    const dragged = 1 - d.progress;
    const vx = d.vx || 0;
    const flickOpen = Math.abs(vx) > 0.45 && ((d.mode === 'drawer-open' && vx > 0) || (d.mode === 'desk-open' && vx < 0));
    const flickClose = Math.abs(vx) > 0.45 && ((d.mode === 'drawer-close' && vx < 0) || (d.mode === 'desk-close' && vx > 0));

    if (d.mode === 'drawer-open') settleDrag(d.progress >= OPEN_AT || (flickOpen && d.progress > 0.1));
    else if (d.mode === 'drawer-close') settleDrag(dragged < CLOSE_AT || (flickClose && dragged < 0.45));
    else if (d.mode === 'desk-open') settleDesk(d.progress >= OPEN_AT || (flickOpen && d.progress > 0.1));
    else if (d.mode === 'desk-close') settleDesk(dragged < CLOSE_AT || (flickClose && dragged < 0.45));
  };

  document.addEventListener('touchend', finish, { passive: true });
  document.addEventListener('touchcancel', () => {
    if (drag?.active) {
      if (drag.mode.startsWith('drawer')) settleDrag(drag.mode === 'drawer-close');
      else settleDesk(drag.mode === 'desk-close');
    }
    drag = null;
  }, { passive: true });
}

/** Закрытие шторки свайпом вниз по её шапке (как в системных приложениях). */
function bindSheetSwipeDown() {
  let drag = null;
  const closeById = (id) => {
    if (id === 'settings') closeSettings();
    else if (id === 'deskEditor') closeEditor();
    else if (id === 'deskMenu') $('#deskMenu').hidden = true;
    else if (id === 'chatMenu') closeChatMenu();
  };
  document.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return;
    const head = e.target.closest('.sheet-head');
    if (!head || e.target.closest('button')) return;
    const panel = head.closest('.sheet-panel');
    const sheet = head.closest('.sheet');
    const body = sheet?.querySelector('.sheet-body');
    if (!panel || !sheet || (body && body.scrollTop > 2)) return;
    drag = { panel, sheet, y: e.clientY, dy: 0 };
    panel.style.transition = 'none';
  }, { passive: true });
  document.addEventListener('pointermove', (e) => {
    if (!drag) return;
    drag.dy = e.clientY - drag.y;
    if (drag.dy > 0) drag.panel.style.transform = 'translateY(' + drag.dy + 'px)';
  }, { passive: true });
  const end = () => {
    if (!drag) return;
    const { panel, sheet, dy } = drag;
    drag = null;
    panel.style.transition = '';
    panel.style.transform = '';
    if (dy > 90) closeById(sheet.id);
  };
  document.addEventListener('pointerup', end, { passive: true });
  document.addEventListener('pointercancel', end, { passive: true });
}

/* -------------------------------- события -------------------------------- */

/* Страницы настроек: корень-список категорий -> подстраница секции.
   Последняя открытая страница запоминается между открытиями. */
let settingsPage = null;
let settingsPagesBound = false;

function showSettingsPage(page) {
  settingsPage = page;
  const root = document.getElementById('settingsRoot');
  const back = document.getElementById('btnSettingsBack');
  const title = document.getElementById('settingsTitle');
  $$('.set-group.set-page').forEach((g) => g.classList.toggle('active', g.dataset.setGroup === page));
  if (root) root.hidden = !!page;
  if (back) back.hidden = !page;
  if (title) {
    const g = page ? $(`.set-group[data-set-group="${page}"]`) : null;
    title.textContent = page ? (g?.querySelector('.set-group-title')?.textContent || 'Настройки') : 'Настройки';
  }
  try { localStorage.setItem('dc.settings.page.v1', page || ''); } catch { /* ignore */ }
  const body = document.querySelector('#settings .sheet-body');
  if (body) body.scrollTop = 0;
  try {
    const target = page ? back : root?.querySelector('.set-root-row');
    target?.focus?.({ preventScroll: true });
  } catch { /* ignore */ }
}

function bindSettingsPages() {
  if (settingsPagesBound) return;
  settingsPagesBound = true;
  const root = document.getElementById('settingsRoot');
  if (root && !root.children.length) {
    $$('.set-group.set-page').forEach((g) => {
      const name = g.dataset.setGroup;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'set-root-row';
      btn.dataset.setPage = name;
      btn.setAttribute('aria-label', g.querySelector('.set-group-title')?.textContent || name);
      const PAGE_ICONS = { api: '🔑', model: '⚙️', look: '🎨', desk: '🧰', data: '💾', app: '🛠' };
      btn.innerHTML = '<span class="set-group-ico" aria-hidden="true">' + escapeHtml(g.querySelector('.set-group-ico')?.textContent || PAGE_ICONS[name] || '•') + '</span>'
        + '<span class="set-root-texts"><span class="set-root-title">' + escapeHtml(g.querySelector('.set-group-title')?.textContent || name) + '</span>'
        + '<span class="set-root-sub">' + escapeHtml(g.querySelector('.set-group-sub')?.textContent || '') + '</span></span>'
        + '<span class="set-root-chev" aria-hidden="true">›</span>';
      btn.addEventListener('click', () => showSettingsPage(name));
      root.appendChild(btn);
    });
  }
  $('#btnSettingsBack')?.addEventListener('click', () => showSettingsPage(null));
  try {
    const saved = localStorage.getItem('dc.settings.page.v1');
    if (saved && $(`.set-group[data-set-group="${saved}"]`)) settingsPage = saved;
  } catch { /* ignore */ }
}

function bindSettings() {
  bindSettingsPages();
  const save = (patch) => {
    settings = { ...settings, ...patch };
    saveSettings(settings);
    updateModelPill();
    updateSendState();
    updateUsageLabel();
    updateChatStats();
  };

  $('#skKey').addEventListener('input', (e) => save({ apiKey: e.target.value.trim() }));
  $('#skBase').addEventListener('input', (e) => save({ baseUrl: e.target.value.trim() }));
  $('#skModel').addEventListener('input', (e) => save({ model: e.target.value.trim() || 'deepseek-chat' }));
  $('#skSys').addEventListener('input', (e) => save({ systemPrompt: e.target.value }));
  $('#skTemp').addEventListener('input', (e) => {
    $('#tempVal').textContent = e.target.value;
    save({ temperature: Number(e.target.value) });
  });
  $('#skMax').addEventListener('input', (e) => save({ maxTokens: clamp(Number(e.target.value) || 4096, 64, 65536) }));
  $('#skMax').addEventListener('change', (e) => { const v = clamp(Number(e.target.value) || 4096, 64, 65536); e.target.value = String(v); save({ maxTokens: v }); });
  const priceVal = (v) => { const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) && n > 0 ? Math.min(n, 1e7) : 0; };
  $('#skPriceIn')?.addEventListener('input', (e) => save({ priceIn: priceVal(e.target.value) }));
  $('#skPriceOut')?.addEventListener('input', (e) => save({ priceOut: priceVal(e.target.value) }));
  $('#skPriceCache')?.addEventListener('input', (e) => save({ priceCache: priceVal(e.target.value) }));
  $('#skCostCurrency')?.addEventListener('input', (e) => save({ costCurrency: e.target.value.trim().slice(0, 5) || '$' }));
  $('#skCostLimit')?.addEventListener('input', (e) => save({ costLimit: priceVal(e.target.value) }));
  $('#skMaxCtx').addEventListener('input', (e) => save({ maxContext: clamp(Number(e.target.value) || 64000, 4000, 1000000) }));
  $('#skMaxCtx').addEventListener('change', (e) => { const v = clamp(Number(e.target.value) || 64000, 4000, 1000000); e.target.value = String(v); save({ maxContext: v }); });
  $('#skAutoTrim').addEventListener('change', (e) => save({ autoTrim: e.target.checked }));
  $('#skAutoSummary')?.addEventListener('change', (e) => save({ autoSummary: e.target.checked }));
  $('#skSmooth').addEventListener('change', (e) => save({ smoothOutput: e.target.checked }));
  $('#skPseudoStream')?.addEventListener('change', (e) => save({ pseudoStream: e.target.checked }));
  $('#skSmoothSpeed').addEventListener('change', (e) => save({ smoothSpeed: Number(e.target.value) || 80 }));
  $('#skMenuMode').addEventListener('change', (e) => save({ menuMode: e.target.value }));
  $('#skConceal').addEventListener('change', (e) => { save({ conceal: e.target.checked }); renderDesk(); renderAll(); });
  $('#skAskTool')?.addEventListener('change', (e) => save({ askTool: e.target.checked }));

  $('#btnEye').addEventListener('click', () => {
    const f = $('#skKey');
    f.type = f.type === 'password' ? 'text' : 'password';
  });

  $$('.presets button', el.settings).forEach((b) => {
    b.addEventListener('click', () => {
      $('#skBase').value = b.dataset.base;
      save({ baseUrl: b.dataset.base });
    });
  });

  $('#presetChips').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-preset]');
    if (!btn) return;
    const key = btn.dataset.preset;
    const text = key === 'clear' ? '' : PROMPT_PRESETS[key] || '';
    $('#skSys').value = text;
    save({ systemPrompt: text });
    toast(key === 'clear' ? 'Промпт очищен' : 'Шаблон применён');
  });

  $('#themeGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-theme]');
    if (!btn) return;
    applyTheme(btn.dataset.theme, { save: true });
  });

  $('#btnTest').addEventListener('click', async () => {
    const out = $('#testResult');
    out.className = 'test-result';
    out.textContent = 'Проверяю…';
    if (!settings.apiKey) {
      out.className = 'test-result bad';
      out.textContent = 'Сначала вставьте API-ключ.';
      return;
    }
    const res = await checkConnection({ baseUrl: settings.baseUrl, apiKey: settings.apiKey });
    out.className = `test-result ${res.ok ? 'ok' : 'bad'}`;
    out.textContent = res.message;
  });

  $('#skSyncUrl')?.addEventListener('input', (e) => save({ syncUrl: e.target.value.trim() }));
  $('#skSyncPass')?.addEventListener('input', (e) => save({ syncPass: e.target.value }));
  $('#btnSyncNow')?.addEventListener('click', () => syncNow(true));

  $('#btnBackup').addEventListener('click', exportAll);
  $('#btnBackupDrawer').addEventListener('click', exportAll);
  $('#btnDiagnostics')?.addEventListener('click', async () => {
    const info = await storageInfo().catch(() => ({}));
    const sw = navigator.serviceWorker?.controller ? 'активен' : 'нет';
    const msgs = chats.reduce((a, c) => a + c.messages.length, 0);
    const desks = chats.filter((c) => c.desk).length;
    openSheetHtml('Диагностика',
      '<div class="detail">'
      + '<p>Версия: <b>' + APP_VERSION + '</b></p>'
      + '<p>Чатов: <b>' + chats.length + '</b> · сообщений: <b>' + msgs + '</b> · столов: <b>' + desks + '</b></p>'
      + '<p>Хранилище: <b>' + (info.mode === 'idb' ? 'IndexedDB' : 'localStorage') + '</b> · занято: <b>' + formatBytes(info.usage || 0) + '</b></p>'
      + '<p>Service worker: <b>' + sw + '</b></p>'
      + '<p>Онлайн: <b>' + (navigator.onLine ? 'да' : 'нет') + '</b></p>'
      + '<div class="detail-actions">'
      + '<button class="btn" id="diagCopy">Скопировать</button>'
      + '<button class="btn danger" id="diagReset">Сбросить кэш</button>'
      + '</div></div>');
    document.getElementById('diagCopy')?.addEventListener('click', () => {
      copyToClipboard('Deep Chat ' + APP_VERSION + ' | chats ' + chats.length + ' | msgs ' + msgs + ' | ' + (info.mode || '') + ' | ' + formatBytes(info.usage || 0) + ' | SW ' + sw);
    });
    document.getElementById('diagReset')?.addEventListener('click', async () => {
      try {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
        location.reload();
      } catch { toast('Не удалось сбросить кэш'); }
    });
  });

  $('#btnUpdate').addEventListener('click', forceUpdate);
  $('#btnChangelog')?.addEventListener('click', openChangelog);
  $$('.uipreset-btn').forEach((b) => b.addEventListener('click', () => applyUiPreset(b.dataset.presetUi)));
  $('#btnImport').addEventListener('click', () => $('#importFile').click());
  $('#importFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) await importAll(file);
  });

  $('#btnExportMd').addEventListener('click', () => exportChat('md'));
  $('#btnExportJson').addEventListener('click', () => exportChat('json'));
  $('#btnExportHtml').addEventListener('click', () => exportChat('html'));

  $('#btnSettingsExport')?.addEventListener('click', () => {
    const copy = { ...settings };
    delete copy.apiKey;
    delete copy.syncPass;
    const blob = new Blob([JSON.stringify({ v: 1, settings: copy }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'deep-chat-settings.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    toast('Настройки сохранены в файл (без ключей)');
  });

  $('#btnSettingsImport')?.addEventListener('click', () => $('#settingsImportFile')?.click());
  $('#settingsImportFile')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      if (f.size > 1024 * 1024) throw new Error('Файл слишком большой (лимит 1 МБ)');
      const data = JSON.parse(await f.text());
      const src = data.settings || data;
      if (!src || typeof src !== 'object') throw new Error('bad file');
      // принимаем только известные поля с совпадающими типами; apiKey из файла не берём
      const clean = {};
      for (const [k, def] of Object.entries(DEFAULT_SETTINGS)) {
        if (k === 'apiKey' || k === 'syncPass' || !(k in src)) continue;
        const val = src[k];
        if (def && typeof def === 'object' && !Array.isArray(def)) {
          if (val && typeof val === 'object') clean[k] = { ...def, ...val };
        } else if (typeof val === typeof def) {
          clean[k] = val;
        }
      }
      if (clean.maxContext !== undefined) clean.maxContext = clamp(Number(clean.maxContext) || 64000, 4000, 1000000);
      if (clean.maxTokens !== undefined) clean.maxTokens = clamp(Number(clean.maxTokens) || 4096, 64, 65536);
      for (const pk of ['priceIn', 'priceOut', 'priceCache', 'costLimit']) {
        if (clean[pk] !== undefined) clean[pk] = Number.isFinite(Number(clean[pk])) && Number(clean[pk]) > 0 ? Math.min(Number(clean[pk]), 1e7) : 0;
      }
      if (clean.costCurrency !== undefined) clean.costCurrency = String(clean.costCurrency).trim().slice(0, 5) || '$';
      // Смена адреса API из файла — точка увода ключа: подтверждаем явно, адрес показываем
      if (clean.baseUrl && clean.baseUrl !== settings.baseUrl) {
        if (!(await uiConfirm(`Файл настроек меняет адрес API:\n${settings.baseUrl}\n→\n${clean.baseUrl}\n\nВаш API-ключ будет отправляться на новый адрес. Продолжить?`, { okText: 'Сменить адрес', danger: true }))) {
          e.target.value = '';
          return;
        }
      }
      if (clean.ui && 'bgAnim' in clean.ui) clean.ui.bgAnim = !(clean.ui.bgAnim === false || clean.ui.bgAnim === 'false');
      settings = { ...settings, ...clean, ui: { ...settings.ui, ...(clean.ui || {}) } };
      saveSettings(settings);
      fillSettingsForm();
      applyTheme(settings.theme || 'dark');
      applyAnim();
      renderAll();
      toast('Настройки импортированы');
    } catch {
      toast('Не удалось прочитать файл настроек');
    }
    e.target.value = '';
  });

  $('#btnMinimapReset')?.addEventListener('click', () => {
    settings = { ...settings, minimapPos: null };
    saveSettings(settings);
    renderMinimap(currentChat());
    toast('Позиция мини-карты сброшена');
  });

  const saveUi = (patch) => { settings = { ...settings, ui: { ...settings.ui, ...patch } }; saveSettings(settings); applyReading(); renderAll(); };
  $('#skFont')?.addEventListener('change', (e) => { settings = { ...settings, font: e.target.value }; saveSettings(settings); applyReading(); });
  $('#skFontSize')?.addEventListener('input', (e) => { settings = { ...settings, fontSize: Number(e.target.value) || 15 }; saveSettings(settings); applyReading(); });
  $('#skLineHeight')?.addEventListener('change', (e) => { settings = { ...settings, lineHeight: Number(e.target.value) || 1.6 }; saveSettings(settings); applyReading(); });
  $('#skDensity')?.addEventListener('change', (e) => saveUi({ density: e.target.value }));
  $('#skBubbleStyle')?.addEventListener('change', (e) => saveUi({ bubbleStyle: e.target.value }));
  $('#skBgIntensity')?.addEventListener('change', (e) => saveUi({ bgIntensity: e.target.value }));
  $('#skBgPattern')?.addEventListener('change', (e) => saveUi({ bgPattern: e.target.value }));
  $('#skBookMode')?.addEventListener('change', (e) => setBookMode(e.target.checked));
  $('#skMsgAvatars')?.addEventListener('change', (e) => saveUi({ msgAvatars: e.target.checked }));
  $('#skBgAnim')?.addEventListener('change', (e) => saveUi({ bgAnim: e.target.checked }));

  $('#skAccent')?.addEventListener('input', (e) => { settings = { ...settings, accent: e.target.value }; saveSettings(settings); applyAccent(); });
  $('#btnAccentReset')?.addEventListener('click', () => { settings = { ...settings, accent: '' }; saveSettings(settings); applyAccent(); const a = $('#skAccent'); if (a) a.value = '#4d6bfe'; markGenrePresets(); toast('Акцент сброшен'); });
  $$('.preset-btn').forEach((b) => b.addEventListener('click', () => applyGenrePreset(b.dataset.preset)));

  $('#skGuides')?.addEventListener('change', (e) => {
    settings = { ...settings, toolGuides: { ...(settings.toolGuides || {}), enabled: e.target.checked } };
    saveSettings(settings);
    toast(e.target.checked ? 'Инструкции включены' : 'Инструкции отключены');
  });

  let guideTimer = null;
  $('#toolGuides')?.addEventListener('input', (e) => {
    const area = e.target.closest('[data-guide]');
    if (!area) return;
    clearTimeout(guideTimer);
    guideTimer = setTimeout(() => {
      settings = { ...settings, toolPrompts: { ...(settings.toolPrompts || {}), [area.dataset.guide]: area.value } };
      saveSettings(settings);
    }, 500);
  });

  $('#toolGuides')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-guide-reset]');
    if (!btn) return;
    const key = btn.dataset.guideReset;
    const prompts = { ...(settings.toolPrompts || {}) };
    delete prompts[key];
    settings = { ...settings, toolPrompts: prompts };
    saveSettings(settings);
    const area = btn.parentElement.querySelector('[data-guide]');
    if (area) area.value = TOOL_GUIDE_DEFAULTS[key] || '';
    toast('Инструкция сброшена');
  });

  $('#btnClearAll').addEventListener('click', async () => {
    if (guardBusy()) return;
    if (!(await uiConfirm('Удалить все чаты? Сначала лучше скачать резервную копию.'))) return;
    for (const c of chats) addTombstone(c.id);
    chats = [];
    currentId = null;
    await clearChats();
    saveCurrent(null);
    renderAll();
    closeSettings();
    scheduleSyncPush();
    toast('Все чаты удалены');
  });
}

function bindEvents() {
  bindNewUiWidgets();
  el.btnNew.addEventListener('click', () => {
    if (busy) { toast('Дождитесь ответа или остановите его'); return; }
    createChat();
    el.input.value = '';
    renderAll();
    el.input.focus();
  });

  el.btnNewDrawer.addEventListener('click', () => {
    if (busy) { toast('Дождитесь ответа или остановите его'); return; }
    createChat();
    el.input.value = '';
    renderAll();
    closeDrawer();
    el.input.focus();
  });

  el.btnDrawer.addEventListener('click', openDrawer);
  $$('[data-close-drawer]', el.drawer).forEach((n) => n.addEventListener('click', closeDrawer));

  el.btnSettings.addEventListener('click', () => { closeDrawer(); openSettings(); });
  $$('[data-close-sheet]', el.settings).forEach((n) => n.addEventListener('click', closeSettings));
  $$('[data-close-menu]', el.chatMenu).forEach((n) => n.addEventListener('click', closeChatMenu));

  el.btnModel.addEventListener('click', openSettings);
  let chatSearchT = null;
  el.search.addEventListener('input', () => { clearTimeout(chatSearchT); chatSearchT = setTimeout(renderChatList, 140); });

  /* ---- авторский стол ---- */
  $('#btnDesk').addEventListener('click', () => {
    if (wideLayoutOn() && !elDesk().hidden) closeDesk();
    else openDesk('grid');
  });
  $('#deskBack').addEventListener('click', deskBack);
  $('#deskMenuBtn').addEventListener('click', () => { $('#deskMenu').hidden = false; });
  $$('[data-close-deskmenu]').forEach((n) => n.addEventListener('click', () => { $('#deskMenu').hidden = true; }));
  elDeskBody().addEventListener('click', (e) => {
    const g = e.target.closest('.mg-node');
    if (!g) {
      elDeskBody().querySelectorAll('.mg-svg .focus').forEach((n) => n.classList.remove('focus'));
      elDeskBody().querySelectorAll('.mg-svg .dim').forEach((n) => n.classList.remove('dim'));
      return;
    }
    const svg = g.closest('.mg-svg');
    const id = g.dataset.node || g.dataset.rnode;
    const isMap = !!g.dataset.node;
    const focusOn = !g.classList.contains('focus');

    const highlight = settings.ui?.graphHighlight !== false;
    svg.querySelectorAll('.mg-node').forEach((n) => n.classList.remove('focus'));
    if (highlight) svg.querySelectorAll('.mg-node').forEach((n) => n.classList.toggle('dim', focusOn && n !== g));
    if (highlight) svg.querySelectorAll('line').forEach((ln) => {
      const mine = isMap
        ? (ln.dataset.from === id || ln.dataset.to === id)
        : (ln.dataset.rf === id || ln.dataset.rt === id);
      ln.classList.toggle('hi', focusOn && mine);
    });
    if (focusOn && highlight) g.classList.add('focus');

    if (settings.ui?.detailSheet !== false && focusOn) openNodeDetails(id, isMap ? 'map' : 'char');
  });

  bindSwipeCards(elDeskBody());
  elDeskBody().addEventListener('click', (e) => {
    const tag = e.target.closest('.tag[data-tag]');
    if (tag) {
      e.preventDefault();
      e.stopPropagation();
      openTagColor(tag.dataset.tag);
    }
  }, true);
  elDeskBody().addEventListener('dblclick', (e) => {
    if (e.target.closest('.mg-node')) return;
    const svg = e.target.closest('.mg-svg');
    if (!svg) return;
    const chat = currentChat();
    const desk = deskOf(chat);
    if (!desk) return;
    const isRel = svg.id === 'relGraph';
    const nodes = isRel ? (desk.characters || []) : (desk.map.nodes || []);
    const pts = nodes.map((n) => ({
      x: isRel ? (Number.isFinite(n.relX) ? n.relX : 500) : (Number.isFinite(n.x) ? n.x : 500),
      y: isRel ? (Number.isFinite(n.relY) ? n.relY : 320) : (Number.isFinite(n.y) ? n.y : 320),
    }));
    let cam = { x: 0, y: 0, w: 1000, h: 640 };
    if (pts.length) {
      const minX = Math.min(...pts.map((p) => p.x));
      const maxX = Math.max(...pts.map((p) => p.x));
      const minY = Math.min(...pts.map((p) => p.y));
      const maxY = Math.max(...pts.map((p) => p.y));
      const pad = 90;
      const w = Math.max(320, (maxX - minX) + pad * 2);
      const h = Math.max(220, (maxY - minY) + pad * 2);
      cam = { x: minX - pad, y: minY - pad, w, h };
    }
    animateGraphCam(svg, cam);
    toast('Граф вписан в экран');
  });

  elDeskBody().addEventListener('click', (e) => {
    const ex = e.target.closest('[data-expand]');
    if (!ex) return;
    e.preventDefault();
    const txt = ex.previousElementSibling;
    if (txt && txt.classList.contains('card-text')) {
      const open = txt.classList.toggle('clamp');
      ex.textContent = open ? 'Показать полностью' : 'Свернуть';
    }
  });
  elDeskBody().addEventListener('click', async (e) => {
    const ct = e.target.closest('[data-copy-table]');
    if (ct) {
      const t = ct.closest('.table-wrap')?.querySelector('.md-table');
      if (t) {
        await copyText(tableToMarkdown(t));
        if (!ct.dataset.prevLabel) ct.dataset.prevLabel = ct.textContent;
        ct.textContent = 'Скопировано';
        ct.classList.add('copied');
        setTimeout(() => { ct.textContent = ct.dataset.prevLabel; delete ct.dataset.prevLabel; ct.classList.remove('copied'); }, 1400);
        toast('Таблица скопирована');
      }
      return;
    }
    const dt = e.target.closest('[data-download-table]');
    if (dt) {
      const t = dt.closest('.table-wrap')?.querySelector('.md-table');
      if (t) {
        const blob = new Blob(['\ufeff' + tableToCsv(t)], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'table.csv';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1500);
      }
      return;
    }
    const cc = e.target.closest('[data-copy]');
    if (cc) {
      const code = cc.closest('.code-block')?.querySelector('code');
      if (code) {
        await copyText(code.textContent);
        const prev = cc.textContent;
        cc.textContent = 'Скопировано';
        setTimeout(() => { cc.textContent = prev; }, 1400);
      }
    }
  });
  elDeskBody().addEventListener('click', deskAction);

  // bindRelationDrag подключается в loadDeskModules() вместе с graph-rel.js

  let panDrag = null;
  const graphModeOf = (svg) => {
    const dsk = deskOf(currentChat());
    if (!dsk) return 'view';
    if (settings.conceal && dsk.mode === 'immersion') return 'view';
    return svg && svg.id === 'relGraph' ? (dsk.relMode || 'view') : (dsk.map.mode || 'view');
  };

  elDeskBody().addEventListener('pointerdown', (e) => {
    const svg = e.target.closest('.mg-svg');
    if (!svg || e.target.closest('.mg-node')) return;
    if (graphModeOf(svg) !== 'view') return;
    const vb = svg.viewBox.baseVal;
    panDrag = { svg, sx: e.clientX, sy: e.clientY, vb: { x: vb.x, y: vb.y, w: vb.width, h: vb.height }, moved: false };
  });
  elDeskBody().addEventListener('touchmove', (e) => {
    const svg = e.target.closest('.mg-svg');
    if (!svg) return;
    // в просмотре графом можно скроллить страницу; блокируем только пинч
    // и перетаскивание узла в режиме правки
    if (e.touches.length > 1 || (graphModeOf(svg) === 'edit' && e.target.closest('.mg-node'))) e.preventDefault();
  }, { passive: false });

  document.addEventListener('gesturestart', (e) => {
    if (e.target.closest && e.target.closest('.mg-svg')) e.preventDefault();
  }, { passive: false });

  document.addEventListener('pointermove', (e) => {
    if (!panDrag) return;
    const rect = panDrag.svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const kx = panDrag.vb.w / rect.width;
    const ky = panDrag.vb.h / rect.height;
    panDrag.svg.setAttribute('viewBox',
      (panDrag.vb.x - (e.clientX - panDrag.sx) * kx) + ' ' + (panDrag.vb.y - (e.clientY - panDrag.sy) * ky) + ' ' + panDrag.vb.w + ' ' + panDrag.vb.h);
    panDrag.svg.classList.toggle('far', panDrag.vb.w > 1600);
    if (Math.hypot(e.clientX - panDrag.sx, e.clientY - panDrag.sy) > 4) panDrag.moved = true;
  }, { passive: true });
  document.addEventListener('pointerup', () => {
    if (!panDrag) return;
    const d = panDrag;
    panDrag = null;
    if (!d.moved) return;
    const vb = d.svg.viewBox.baseVal;
    const cam = { x: vb.x, y: vb.y, w: vb.width, h: vb.height };
    const chat = currentChat();
    const desk = deskOf(chat);
    if (!desk) return;
    if (d.svg.id === 'relGraph') desk.relCam = cam;
    else desk.map.cam = cam;
    saveChat(chat);
  }, { passive: true });

  let graphDrag = null;
  elDeskBody().addEventListener('pointerdown', (e) => {
    if (settings.conceal && deskOf(currentChat())?.mode === 'immersion') return;
    const g = e.target.closest('.mg-node');
    if (!g) return;
    const svg = g.closest('.mg-svg');
    if (graphModeOf(svg) !== 'edit') return;
    if (!g) return;
    graphDrag = { id: g.dataset.node, moved: false, x: e.clientX, y: e.clientY, svg: g.closest('svg') };
    e.preventDefault();
  });
  document.addEventListener('pointermove', (e) => {
    if (!graphDrag) return;
    const dx = e.clientX - graphDrag.x;
    const dy = e.clientY - graphDrag.y;
    if (!graphDrag.moved && Math.hypot(dx, dy) < 5) return;
    graphDrag.moved = true;
    const rect = graphDrag.svg.getBoundingClientRect();
    const vb = graphDrag.svg.viewBox.baseVal;
    const px = vb.x + ((e.clientX - rect.left) / rect.width) * vb.width;
    const py = vb.y + ((e.clientY - rect.top) / rect.height) * vb.height;
    const g = graphDrag.svg.querySelector('[data-node="' + graphDrag.id + '"]');
    if (g) {
      const c = g.querySelector('circle');
      const tx = g.querySelector('text');
      if (c) { c.setAttribute('cx', px); c.setAttribute('cy', py); }
      if (tx) { tx.setAttribute('x', px); tx.setAttribute('y', py + 44); }
    }
    graphDrag.px = px;
    graphDrag.py = py;

    // линии и подписи тянутся за узлом
    graphDrag.svg.querySelectorAll('line[data-from], line[data-to]').forEach((ln) => {
      if (ln.dataset.from !== graphDrag.id && ln.dataset.to !== graphDrag.id) return;
      const circle = (id) => graphDrag.svg.querySelector('[data-node="' + id + '"] circle');
      const from = circle(ln.dataset.from);
      const to = circle(ln.dataset.to);
      if (!from || !to) return;
      ln.setAttribute('x1', from.getAttribute('cx'));
      ln.setAttribute('y1', from.getAttribute('cy'));
      ln.setAttribute('x2', to.getAttribute('cx'));
      ln.setAttribute('y2', to.getAttribute('cy'));
      const label = graphDrag.svg.querySelector('text[data-lf="' + ln.dataset.from + '"][data-lt="' + ln.dataset.to + '"]');
      if (label) {
        const x1 = Number(from.getAttribute('cx'));
        const y1 = Number(from.getAttribute('cy'));
        const x2 = Number(to.getAttribute('cx'));
        const y2 = Number(to.getAttribute('cy'));
        label.setAttribute('x', (x1 + x2) / 2);
        label.setAttribute('y', (y1 + y2) / 2 - 8);
      }
    });
  });
  document.addEventListener('pointerup', () => {
    if (!graphDrag) return;
    const d = graphDrag;
    graphDrag = null;
    if (!d.moved) { openNodeEditor(d.id); return; }
    const chat = currentChat();
    const desk = deskOf(chat);
    const node = desk?.map.nodes.find((n) => n.id === d.id);
    if (node) {
      node.x = Math.round(d.px);
      node.y = Math.round(d.py);
      saveChat(chat);
      renderDesk();
    }
  });
  // --- пинч-зум графа ---
  const gPointers = new Map();
  let gPinch = null;

  elDeskBody().addEventListener('pointerdown', (e) => {
    const svg = e.target.closest('.mg-svg');
    if (!svg) return;
    if (graphModeOf(svg) !== 'view') return;
    gPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (gPointers.size === 2) {
      const [a, b] = [...gPointers.values()];
      const vb = svg.viewBox.baseVal;
      gPinch = {
        dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        cx: vb.x + vb.width / 2,
        cy: vb.y + vb.height / 2,
        ar: vb.width ? vb.height / vb.width : 0.64,
        box: { x: vb.x, y: vb.y, w: vb.width, h: vb.height },
        svg,
      };
      graphDrag = null;
      panDrag = null;
    }
  }, true);

  document.addEventListener('pointermove', (e) => {
    if (!gPointers.has(e.pointerId)) return;
    gPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!gPinch || gPointers.size < 2) return;
    const [a, b] = [...gPointers.values()];
    const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    const k = gPinch.dist / dist;
    const w = gPinch.box.w * k;
    const h = w * (gPinch.ar || 0.64);
    const x = gPinch.cx - w / 2;
    const y = gPinch.cy - h / 2;
    gPinch.svg.setAttribute('viewBox', `${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)}`);
    gPinch.svg.classList.toggle('far', w > 1600);
    gPinch.moved = true;
  }, { passive: true });

  /** Плавный перелёт камеры графа к viewBox (dblclick «вписать всё»). */
  function animateGraphCam(svg, to) {
    if (!svg) return;
    const vb = svg.viewBox.baseVal;
    const from = { x: vb.x, y: vb.y, w: vb.width, h: vb.height };
    const reduced = settings.animations === 'none' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      svg.setAttribute('viewBox', `${to.x} ${to.y} ${to.w} ${to.h}`);
      persistCam(svg);
      return;
    }
    const id = (svg._camAnim = (svg._camAnim || 0) + 1);
    const t0 = performance.now();
    const dur = 300;
    const tick = (t) => {
      if (svg._camAnim !== id || !svg.isConnected || panDrag?.svg === svg || gPinch?.svg === svg) return;
      const p = Math.min(1, (t - t0) / dur);
      const e = 1 - Math.pow(1 - p, 3);
      const cur = {
        x: from.x + (to.x - from.x) * e,
        y: from.y + (to.y - from.y) * e,
        w: from.w + (to.w - from.w) * e,
        h: from.h + (to.h - from.h) * e,
      };
      svg.setAttribute('viewBox', `${cur.x} ${cur.y} ${cur.w} ${cur.h}`);
      svg.classList.toggle('far', cur.w > 1600);
      if (p < 1) requestAnimationFrame(tick);
      else persistCam(svg);
    };
    requestAnimationFrame(tick);
  }

  const persistCam = (svg) => {
    if (!svg) return;
    const vb = svg.viewBox.baseVal;
    const chat = currentChat();
    const desk = deskOf(chat);
    if (!desk) return;
    const cam = { x: vb.x, y: vb.y, w: vb.width, h: vb.height };
    if (svg.id === 'relGraph') desk.relCam = cam;
    else desk.map.cam = cam;
    saveChat(chat);
  };

  document.addEventListener('pointerup', (e) => {
    gPointers.delete(e.pointerId);
    if (gPointers.size < 2) { if (gPinch && gPinch.moved) persistCam(gPinch.svg); gPinch = null; }
  }, { passive: true });
  document.addEventListener('pointercancel', (e) => {
    gPointers.delete(e.pointerId);
    if (gPointers.size < 2) gPinch = null;
  }, { passive: true });

  elDeskBody().addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset && t.dataset.tool) {
      settings.tools = { ...(settings.tools || {}), [t.dataset.tool]: t.checked };
      saveSettings(settings);
      renderDesk();
    } else if (t.dataset && t.dataset.a === 'narrator') {
      setNarrator(t.checked);
      renderDesk();
    } else if (t.id === 'critValue' || t.id === 'critSides' || t.id === 'critStyle') {
      const chat = currentChat();
      const desk = deskOf(chat);
      if (desk) {
        desk.rng.crit = {
          value: Number(document.getElementById('critValue')?.value) || 20,
          sides: Number(document.getElementById('critSides')?.value) || 20,
          style: document.getElementById('critStyle')?.value || 'flash',
        };
        saveChat(chat);
      }
    } else if (t.id === 'worldDate' || t.id === 'worldTime' || t.id === 'worldWeather') {
      const chat = currentChat();
      const desk = deskOf(chat);
      if (desk) {
        desk.world.date = document.getElementById('worldDate')?.value || '';
        desk.world.time = document.getElementById('worldTime')?.value || '';
        desk.world.weather = document.getElementById('worldWeather')?.value || '';
        saveChat(chat);
      }
    } else if (t.id === 'mapMove') {
      const chat = currentChat();
      const desk = deskOf(chat);
      if (desk) { desk.map.move = t.value; saveChat(chat); }
    } else if (t.dataset && t.dataset.combatToggle !== undefined) {
      const chat = currentChat();
      const desk = deskOf(chat);
      if (desk) { desk.combat.enabled = t.checked; saveChat(chat); renderDesk(); }
    } else if (t.dataset && t.dataset.syn) {
      const chat = currentChat();
      const desk = deskOf(chat);
      if (desk) {
        desk.synergy = { ...desk.synergy, [t.dataset.syn]: t.checked };
        saveChat(chat);
      }
    } else if (t.id === 'animSelect') {
      settings.animations = t.value;
      saveSettings(settings);
      applyAnim();
    }
  });
  // Поиск по столу перерендеривает экран на каждый символ — дебаунсим,
  // иначе на слабых телефонах клавиатура дёргается на каждой букве.
  let searchDebounceT = null;
  elDeskBody().addEventListener('input', (e) => {
    const sid = e.target.id;
    if (sid === 'abSearch' || sid === 'deskSearch' || sid === 'invSearch') {
      const val = e.target.value;
      const chatIdAtInput = currentChat()?.id || null;
      clearTimeout(searchDebounceT);
      searchDebounceT = setTimeout(() => {
        if (currentChat()?.id !== chatIdAtInput) return;
        const chat = currentChat();
        const desk = deskOf(chat);
        if (!desk) return;
        if (sid === 'abSearch') { desk.abQuery = val; saveChat(chat); }
        else if (sid === 'deskSearch') desk.query = val;
        else desk.invQuery = val;
        renderDesk();
        const box = document.getElementById(sid);
        if (box) { box.focus(); try { box.setSelectionRange(box.value.length, box.value.length); } catch { /* ignore */ } }
      }, 220);
      return;
    }
    if (e.target.id === 'asstInput') {
      e.target.style.height = 'auto';
      e.target.style.height = `${Math.min(e.target.scrollHeight, 130)}px`;
    }
  });
  elDeskBody().addEventListener('keydown', (e) => {
    if (e.target.id === 'asstInput' && e.key === 'Enter' && !e.shiftKey && !isTouch) {
      e.preventDefault();
      assistantSend(e.target.value);
    }
  });
  $$('[data-close-editor]').forEach((n) => n.addEventListener('click', closeEditor));
  $('#editorBody').addEventListener('click', (e) => {
    const b = e.target.closest('[data-undo]');
    if (b) { undoJournalEntry(b.dataset.undo); closeEditor(); openJournal(); return; }

    const toc = e.target.closest('[data-toc-msg]');
    if (toc) { closeEditor(); scrollToChapter(toc.dataset.tocMsg, toc.dataset.tocText); return; }

    const go = e.target.closest('[data-goto]');
    if (go) {
      closeEditor();
      const cid = go.dataset.chat;
      if (cid && cid !== currentChat()?.id) openChat(cid);
      scrollToMessage(go.dataset.goto);
      return;
    }

    const m = e.target.closest('[data-msg]');
    if (!m) return;
    const chat = currentChat();
    const id = m.dataset.id;
    const act = m.dataset.msg;
    closeEditor();
    if (act === 'edit') openEditMessage(id);
    else if (act === 'del') { deleteMessage(id); }
    else if (act === 'rollback') rollbackTo(id);
    else if (act === 'branch') branchChat(id);
    else if (act === 'color') openTextColor(id);
    else if (act === 'copy') { const m = chat.messages.find((x) => x.id === id); if (m) copyToClipboard(m.content || ''); }
    else if (act === 'pin') { const msg = chat.messages.find((x) => x.id === id); if (msg) { msg.pinned = !msg.pinned; saveChat(chat); renderMessages(); toast(msg.pinned ? 'Закладка добавлена' : 'Закладка снята'); } }
    else if (act === 'copytext') { const m = chat.messages.find((x) => x.id === id); if (m) copyToClipboard(stripMarkdown(m.content || '')); }
  });

  $('#btnDeskExport').addEventListener('click', exportDesk);
  $('#btnDeskImport').addEventListener('click', () => $('#deskImportFile').click());
  $('#deskImportFile').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) await importDesk(f);
  });
  $('#btnDeskJournal').addEventListener('click', () => { $('#deskMenu').hidden = true; openJournal(); });
  $('#btnDeskClear').addEventListener('click', async () => {
    if (guardBusy()) return;
    const chat = currentChat();
    if (!chat || !(await uiConfirm('Очистить стол? Блокнот, записки, лорбук и инвентарь будут удалены.'))) return;
    chat.desk = defaultDesk();
    saveChat(chat);
    $('#deskMenu').hidden = true;
    renderDesk();
    renderAll();
    toast('Стол очищен');
  });

  document.getElementById('tagFilter')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tag-filter]');
    if (!b) return;
    tagFilter = tagFilter === b.dataset.tagFilter ? '' : b.dataset.tagFilter;
    renderChatList();
  });

  el.chatList.addEventListener('click', (e) => {
    if (e.target.closest('[data-chat-more]')) {
      chatListLimit += 80;
      renderChatList();
      return;
    }
    const folder = e.target.closest('[data-folder]');
    if (folder) {
      const id = folder.dataset.folder;
      if (expandedFolders.has(id)) expandedFolders.delete(id); else expandedFolders.add(id);
      renderChatList();
      return;
    }
    const more = e.target.closest('[data-more]');
    if (more) {
      e.stopPropagation();
      openChatMenu(more.closest('.chat-row').dataset.id);
      return;
    }
    const row = e.target.closest('.chat-row');
    if (row) openChat(row.dataset.id);
  });

  $('#btnChatSearch').addEventListener('click', () => { closeChatMenu(); openMessageSearch(); });
  $('#btnRawPayload').addEventListener('click', () => { closeChatMenu(); openRawPayload(); });
  $('#btnChatGlobalSearch').addEventListener('click', () => { closeChatMenu(); openMessageSearch(true); });
  $('#btnChatToc').addEventListener('click', () => { closeChatMenu(); openChatToc(); });
  $('#btnChatPins').addEventListener('click', () => { closeChatMenu(); openPinnedList(); });
  $('#btnChatTags').addEventListener('click', () => { closeChatMenu(); openChatTags(); });
  $('#btnPrintChat').addEventListener('click', () => { closeChatMenu(); printChat(); });
  document.getElementById('cmdPalette')?.addEventListener('click', (e) => { const b = e.target.closest('[data-cmd]'); if (b) runCommand(b.dataset.cmd); });
  $('#btnExitBook').addEventListener('click', () => setBookMode(false));
  $('#btnChatFocus').addEventListener('click', () => { closeChatMenu(); document.body.classList.toggle('focus-mode'); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    document.body.classList.remove('focus-mode');
    if (settings.ui?.bookMode) setBookMode(false);
  });
  $('#btnRename').addEventListener('click', async () => {
    const c = chats.find((x) => x.id === menuChatId);
    closeChatMenu();
    if (!c) return;
    const name = await uiPrompt('Название чата', c.title || '');
    if (name === null) return;
    c.title = name.trim() || 'Без названия';
    c.updatedAt = Date.now();
    saveChat(c);
    renderChatList();
    toast('Переименовано');
  });

  $('#btnDeleteChat').addEventListener('click', async () => {
    const id = menuChatId;
    const c = chats.find((x) => x.id === id);
    closeChatMenu();
    if (!c) return;
    if (!(await uiConfirm(`Удалить чат «${c.title}»?`))) return;
    await deleteChat(id);
  });

  el.input.addEventListener('input', () => {
    updateCmdPalette();
    autoGrow();
    updateSendState();
    saveDraftSoon();
  });

  el.input.addEventListener('keydown', (e) => {
    const pal = document.getElementById('cmdPalette');
    if (pal && !pal.hidden && (e.key === 'Enter' || e.key === 'Tab')) {
      const first = pal.querySelector('[data-cmd]');
      if (first) { e.preventDefault(); runCommand(first.dataset.cmd); return; }
    }
    if (e.key === 'Escape') hideCmdPalette();
    if (e.key === 'Enter') {
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); sendMessage(); return; }
      if (e.shiftKey) return;
      if (!isTouch) { e.preventDefault(); sendMessage(); }
    }
  });

  el.btnSend.addEventListener('click', () => sendMessage());
  $('#btnUndo').addEventListener('click', undoChat);
  // мини-карта: перетаскивание и сохранение позиции
  let minimapDrag = null;
  let minimapTapAt = 0;
  el.minimap.addEventListener('pointerdown', (e) => {
    const r = el.minimap.getBoundingClientRect();
    minimapDrag = { dx: e.clientX - r.left, dy: e.clientY - r.top, moved: false, sx: e.clientX, sy: e.clientY };
    try { el.minimap.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
    e.preventDefault();
  });
  el.minimap.addEventListener('pointermove', (e) => {
    if (!minimapDrag) return;
    if (Math.hypot(e.clientX - minimapDrag.sx, e.clientY - minimapDrag.sy) > 4) minimapDrag.moved = true;
    const w = el.minimap.offsetWidth;
    const h = el.minimap.offsetHeight;
    const bottomPad = window.matchMedia('(max-width: 600px)').matches ? 12 : 6;
    const x = Math.min(window.innerWidth - w - 6, Math.max(6, e.clientX - minimapDrag.dx));
    const y = Math.min(window.innerHeight - h - bottomPad, Math.max(6, e.clientY - minimapDrag.dy));
    el.minimap.style.left = x + 'px';
    el.minimap.style.top = y + 'px';
    el.minimap.style.bottom = 'auto';
  });
  const endMinimap = () => {
    if (!minimapDrag) return;
    const moved = minimapDrag.moved;
    minimapDrag = null;
    if (!moved) { minimapTapAt = Date.now(); openDesk('map'); return; }
    minimapTapAt = Date.now();
    const r = el.minimap.getBoundingClientRect();
    settings = { ...settings, minimapPos: { x: Math.round(r.left), y: Math.round(r.top) } };
    saveSettings(settings);
  };
  el.minimap.addEventListener('pointerup', endMinimap);
  el.minimap.addEventListener('pointercancel', endMinimap);

  $('#btnNav').addEventListener('click', openMessageList);
  $('#btnMode').addEventListener('click', openModeSheet);
  $('#minimap').addEventListener('click', (e) => {
    // тап уже открыл стол в pointerup — клик следом не должен двигать камеру
    if (Date.now() - minimapTapAt < 600) return;
    const chat = currentChat();
    const desk = deskOf(chat);
    if (!desk || !desk.map.nodes.length) { openDesk('map'); return; }
    const box = el.minimap;
    const rect = box.getBoundingClientRect();
    const nodes = desk.map.nodes;
    const xs = nodes.map((n) => Number.isFinite(n.x) ? n.x : 500);
    const ys = nodes.map((n) => Number.isFinite(n.y) ? n.y : 320);
    const minX = Math.min(...xs); const maxX = Math.max(...xs);
    const minY = Math.min(...ys); const maxY = Math.max(...ys);
    const W = 104; const Hh = 74; const pad = 8;
    const relX = (e.clientX - rect.left - pad) / (W - pad * 2);
    const relY = (e.clientY - rect.top - pad) / (Hh - pad * 2);
    const cam = desk.map.cam || { x: 0, y: 0, w: 1000, h: 640 };
    desk.map.cam = {
      x: minX + relX * (maxX - minX || 1) - cam.w / 2,
      y: minY + relY * (maxY - minY || 1) - cam.h / 2,
      w: cam.w, h: cam.h,
    };
    saveChat(chat);
    renderDesk();
    toast('Камера перемещена');
  });
  $('#minimap').addEventListener('dblclick', () => openDesk('map'));
  $('#statusChips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-status]');
    if (!chip) return;
    openDesk(chip.dataset.status);
  });
  el.btnStop.addEventListener('click', stopStreaming);

  el.btnThink.addEventListener('click', () => {
    settings.deepThink = !settings.deepThink;
    saveSettings(settings);
    updateModelPill();
    toast(settings.deepThink ? 'Глубокое размышление включено' : 'Обычный режим');
  });

  el.chips.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    el.input.value = chip.dataset.prompt || '';
    autoGrow();
    updateSendState();
    sendMessage();
  });

  let lastTap = { id: null, ts: 0 };
  el.messages.addEventListener('click', (e) => {
    if (settings.menuMode !== 'double') return;
    const node = e.target.closest('.msg');
    if (!node) return;
    if (e.target.closest('button, a, .code-block')) return;
    const now = Date.now();
    if (lastTap.id === node.dataset.id && now - lastTap.ts < 340) {
      openMessageMenu(node.dataset.id);
      lastTap = { id: null, ts: 0 };
    } else {
      lastTap = { id: node.dataset.id, ts: now };
    }
  });

  let lpTimer = null;
  let lpStart = null;
  el.messages.addEventListener('pointerdown', (e) => {
    const node = e.target.closest('.msg');
    if (!node) return;
    if (settings.menuMode === 'double') return;
    if (e.target.closest('button, a, .code-block, .md table')) return;
    lpStart = { x: e.clientX, y: e.clientY };
    clearTimeout(lpTimer);
    lpTimer = setTimeout(() => {
      if (navigator.vibrate && navigator.userActivation?.isActive) navigator.vibrate(12);
      openMessageMenu(node.dataset.id);
      lpTimer = null;
    }, 480);
  });
  document.addEventListener('pointermove', (e) => {
    if (!lpTimer || !lpStart) return;
    if (Math.hypot(e.clientX - lpStart.x, e.clientY - lpStart.y) > 9) {
      clearTimeout(lpTimer);
      lpTimer = null;
    }
  }, { passive: true });
  document.addEventListener('pointerup', () => { clearTimeout(lpTimer); lpTimer = null; }, { passive: true });
  document.addEventListener('pointercancel', () => { clearTimeout(lpTimer); lpTimer = null; }, { passive: true });
  document.addEventListener('contextmenu', (e) => {
    const node = e.target.closest('.msg');
    if (!node) return;
    e.preventDefault();
    if (settings.menuMode === 'double') return;
    openMessageMenu(node.dataset.id);
  });

  let scrollSaveTimer = null;
  let scrollIdleTimer = null;
  let resizeAnchorTimer = null;
  window.addEventListener('resize', () => {
    renderMinimap(currentChat());
    // смена ориентации/тулбара сдвигает раскладку — возвращаем якорь,
    // только если пользователь всё ещё на нём
    clearTimeout(resizeAnchorTimer);
    resizeAnchorTimer = setTimeout(() => {
      const c = currentChat();
      if (c && c.messages.length > VIRTUAL_MIN && c.scrollAnchorId && firstVisibleMessageId() === c.scrollAnchorId) {
        restoreAnchorScroll(c);
      }
    }, 180);
  });

  // Клавиатура: --kb поднимает composer/шторки/диалоги над ней
  // (на iOS layout viewport от клавиатуры не меняется).
  const vv = window.visualViewport;
  let kbRaf = false;
  let kbWasBottom = false;
  const applyKb = () => {
    if (!vv || kbRaf) return;
    kbRaf = true;
    requestAnimationFrame(() => {
      kbRaf = false;
      // пинч-зум страницы тоже уменьшает visualViewport — без фокуса в поле
      // это не клавиатура, высоту не трогаем
      const ae = document.activeElement;
      const editing = !!ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || ae.isContentEditable);
      const kb = editing ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
      document.documentElement.style.setProperty('--kb', kb > 80 ? Math.round(kb) + 'px' : '0px');
      if (kb > 80 && (kbWasBottom || nearBottom())) scrollToBottom(false);
      if (kb <= 80) kbWasBottom = false;
    });
  };
  vv?.addEventListener('resize', applyKb);
  vv?.addEventListener('scroll', applyKb);
  document.addEventListener('focusin', (e) => {
    const t0 = e.target;
    if (t0?.matches?.('input, textarea, select') || t0?.isContentEditable) kbWasBottom = nearBottom();
    const t = e.target;
    if (!t?.matches?.('input, textarea, select')) return;
    if (!t.closest('.sheet-panel, .ui-dialog')) return;
    setTimeout(() => { try { t.scrollIntoView({ block: 'center' }); } catch { /* ignore */ } }, 380);
  });

  el.scroller.addEventListener('scroll', () => {
    const chatIdAtScroll = currentChat()?.id || null;
    if (!document.documentElement.classList.contains('scrolling')) document.documentElement.classList.add('scrolling');
    clearTimeout(scrollIdleTimer);
    scrollIdleTimer = setTimeout(() => document.documentElement.classList.remove('scrolling'), 150);
    clearTimeout(scrollSaveTimer);
    scrollSaveTimer = setTimeout(() => {
      // пишем только в тот чат, из которого скроллили: таймер без захвата
      // вписывал позицию нового чата в старый при быстром переключении
      const c = chats.find((x) => x.id === chatIdAtScroll);
      if (c && currentId === chatIdAtScroll) {
        c.scrollTop = el.scroller.scrollTop;
        if (Array.isArray(c.messages) && c.messages.length > VIRTUAL_MIN) {
          const aid = firstVisibleMessageId();
          if (aid) c.scrollAnchorId = aid;
        }
      }
      updateChatStats();
    }, 250);
    syncDownBtn();
  }, { passive: true });
  $('#btnDown').addEventListener('click', () => { stickBottom = true; scrollToBottom(true); });
  el.scroller.addEventListener('wheel', () => { stickBottom = false; }, { passive: true });
  el.scroller.addEventListener('touchstart', () => { stickBottom = false; }, { passive: true });

  el.messages.addEventListener('click', async (e) => {
    // --- эксперименты: entity-ссылки и diff версий ---
    const ent = e.target.closest('[data-ent-kind]');
    if (ent) { openNodeDetails(ent.dataset.entId, ent.dataset.entKind); return; }
    const vdiff = e.target.closest('[data-vdiff]');
    if (vdiff) { openVersionDiff(vdiff.dataset.vdiff); return; }
    // --- опросник ---
    const askToggle = e.target.closest('[data-ask-toggle]');
    if (askToggle) {
      const s = askToggle.closest('.ask-summary');
      if (s) toggleAskSummary(s);
      return;
    }
    const askTab = e.target.closest('[data-ask-tab]');
    if (askTab) { askGoTo(askTab.closest('.ask-card'), Number(askTab.dataset.askTab)); return; }
    const askBack = e.target.closest('[data-ask-back]');
    if (askBack && !askBack.disabled) {
      const c = askBack.closest('.ask-card');
      askGoTo(c, Number(c?.dataset.askIdx || 0) - 1);
      return;
    }
    const askNext = e.target.closest('[data-ask-next]');
    if (askNext) {
      const c = askNext.closest('.ask-card');
      askGoTo(c, Number(c?.dataset.askIdx || 0) + 1);
      return;
    }
    const askOpt = e.target.closest('[data-ask-opt]:not(:disabled)');
    if (askOpt) {
      const group = askOpt.closest('.ask-opts');
      const card = askOpt.closest('.ask-card');
      const on = askOpt.getAttribute('aria-pressed') === 'true';
      const isMulti = group?.classList.contains('multi');

      // множественный выбор с лимитом: сверх максимума — отказ с анимацией
      if (!on && isMulti) {
        const max = Number(group?.dataset.max || 0);
        const selected = group?.querySelectorAll('.ask-opt[aria-pressed="true"]').length || 0;
        if (max && selected >= max) {
          askOpt.classList.remove('shake');
          void askOpt.offsetWidth;
          askOpt.classList.add('shake');
          toast('Можно выбрать не больше ' + max + (max === 1 ? ' вариант' : max < 5 ? ' варианта' : ' вариантов'));
          return;
        }
      }

      if (!isMulti) {
        group?.querySelectorAll('.ask-opt').forEach((b) => {
          b.setAttribute('aria-pressed', 'false');
          b.classList.remove('picked');
        });
      }
      askOpt.setAttribute('aria-pressed', on ? 'false' : 'true');
      askOpt.classList.toggle('picked', !on);
      try { if (navigator.vibrate && navigator.userActivation?.isActive) navigator.vibrate(6); } catch { /* ignore */ }
      refreshAskCard(card);
      return;
    }
    const askSend = e.target.closest('[data-ask-send]');
    if (askSend) { submitAsk(askSend.dataset.askSend); return; }
    const askSkip = e.target.closest('[data-ask-skip]');
    if (askSkip) { submitAsk(askSkip.dataset.askSkip, true); return; }

    const jb = e.target.closest('[data-journal-open]');
    if (jb) { openJournal(); return; }
    const more = e.target.closest('[data-more]');
    if (more) {
      const id = more.dataset.more;
      const node = more.closest('.msg');
      if (expandedMsgs.has(id)) {
        expandedMsgs.delete(id);
        node?.classList.add('collapsed');
        more.textContent = 'Показать полностью';
      } else {
        expandedMsgs.add(id);
        node?.classList.remove('collapsed');
        more.textContent = 'Свернуть';
      }
      return;
    }
    const pa = e.target.closest('[data-paccept]');
    if (pa) { acceptPending(pa.dataset.paccept); return; }
    const pr = e.target.closest('[data-preject]');
    if (pr) { rejectPending(pr.dataset.preject); return; }

    const vp = e.target.closest('[data-vprev]');
    if (vp) { switchVersion(vp.dataset.vprev, -1); return; }
    const vn = e.target.closest('[data-vnext]');
    if (vn) { switchVersion(vn.dataset.vnext, 1); return; }
    const em = e.target.closest('[data-editmsg]');
    if (em) { openEditMessage(em.closest('.msg')?.dataset.id); return; }
    const rb = e.target.closest('[data-rollback]');
    if (rb) { rollbackTo(rb.closest('.msg')?.dataset.id); return; }
    const dm = e.target.closest('[data-delmsg]');
    if (dm) { deleteMessage(dm.closest('.msg')?.dataset.id); return; }


    const copyTableBtn = e.target.closest('[data-copy-table]');
    if (copyTableBtn) {
      const t = copyTableBtn.closest('.table-wrap')?.querySelector('.md-table');
      if (t) {
        await copyText(tableToMarkdown(t));
        if (!copyTableBtn.dataset.prevLabel) copyTableBtn.dataset.prevLabel = copyTableBtn.textContent;
        copyTableBtn.textContent = 'Скопировано';
        copyTableBtn.classList.add('copied');
        setTimeout(() => { copyTableBtn.textContent = copyTableBtn.dataset.prevLabel; delete copyTableBtn.dataset.prevLabel; copyTableBtn.classList.remove('copied'); }, 1400);
        toast('Таблица скопирована');
      }
      return;
    }
    const dlTableBtn = e.target.closest('[data-download-table]');
    if (dlTableBtn) {
      const t = dlTableBtn.closest('.table-wrap')?.querySelector('.md-table');
      if (t) {
        const blob = new Blob(['\ufeff' + tableToCsv(t)], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'table.csv';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1500);
      }
      return;
    }

    const copyCode = e.target.closest('[data-copy]');
    if (copyCode) {
      const code = copyCode.closest('.code-block')?.querySelector('code');
      if (code) {
        await copyText(code.textContent);
        copyCode.textContent = 'Скопировано';
        setTimeout(() => { copyCode.textContent = 'Копировать'; }, 1400);
      }
      return;
    }

    const copyMsg = e.target.closest('[data-copy-msg]');
    if (copyMsg) {
      const node = copyMsg.closest('.msg');
      const msg = currentChat()?.messages.find((m) => m.id === node?.dataset.id);
      if (msg) {
        await copyText(msg.content);
        toast('Скопировано');
      }
      return;
    }

    const cont = e.target.closest('[data-continue]');
    if (cont) { continueStory(); return; }

    const regen = e.target.closest('[data-regen]');
    if (regen) {
      regenerate(regen.closest('.msg')?.dataset.id);
      return;
    }

    const retry = e.target.closest('[data-retry]');
    if (retry) {
      regenerate(retry.closest('.msg')?.dataset.id);
      return;
    }

    const toggle = e.target.closest('[data-toggle-reasoning]');
    if (toggle) {
      const box = toggle.closest('.reasoning');
      const open = box.dataset.open === 'true';
      box.dataset.open = open ? 'false' : 'true';
      const msg = currentChat()?.messages.find((m) => m.id === box.closest('.msg')?.dataset.id);
      if (msg) { msg.reasoningOpen = !open; saveChat(currentChat()); }
    }
  });

  // ввод свободного ответа сразу обновляет прогресс и кнопку отправки
  el.messages.addEventListener('input', (e) => {
    const input = e.target.closest?.('.ask-free');
    if (input) refreshAskCard(input.closest('.ask-card'));
  });

  // Enter в поле свободного ответа = «Далее», на последнем вопросе — отправить
  el.messages.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const input = e.target.closest?.('.ask-free');
    if (!input) return;
    e.preventDefault();
    const card = input.closest('.ask-card');
    if (!card) return;
    const idx = Number(card.dataset.askIdx || 0);
    const total = card.querySelectorAll('.ask-q').length;
    if (idx < total - 1) askGoTo(card, idx + 1);
    else if (card.dataset.ask) submitAsk(card.dataset.ask);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('#deskEditor').hidden) closeEditor();
    else if (!$('#deskMenu').hidden) $('#deskMenu').hidden = true;
    else if (!el.settings.hidden) { if (settingsPage) showSettingsPage(null); else closeSettings(); }
    else if (!el.chatMenu.hidden) closeChatMenu();
    else if (!elDesk().hidden) closeDesk();
    else if (!el.drawer.hidden) closeDrawer();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) persist();
  });

  window.addEventListener('beforeunload', () => persist());

  bindSwipe();
  bindSheetSwipeDown();
}

/* --------------------------------- PWA --------------------------------- */

async function forceUpdate() {
  toast('Сбрасываю кэш и обновляю…', 3000);
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
    if (globalThis.caches) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } catch { /* ignore */ }

  const url = new URL(location.href);
  url.searchParams.set('fresh', String(Date.now()));
  location.replace(url.toString());
}

function bindPWA() {
  const btn = $('#btnInstall');

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    btn.classList.remove('hidden');
  });

  btn.addEventListener('click', async () => {
    if (!deferredPrompt) {
      toast('Меню браузера → «Установить приложение»');
      return;
    }
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    btn.classList.add('hidden');
    refreshStorage();
  });

  const banner = document.getElementById('updateBanner');
  const reloadBtn = document.getElementById('btnReloadApp');
  let waitingWorker = null;

  reloadBtn?.addEventListener('click', () => {
    if (waitingWorker) waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    else location.reload();
  });

  navigator.serviceWorker?.addEventListener('controllerchange', () => location.reload());

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js').then((reg) => {
      const check = () => {
        if (reg.waiting && navigator.serviceWorker.controller) {
          waitingWorker = reg.waiting;
          if (banner) banner.hidden = false;
        }
      };
      check();
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        nw?.addEventListener('statechange', () => {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) {
            waitingWorker = nw;
            if (banner) banner.hidden = false;
          }
        });
      });
    }).catch(() => { /* офлайн не критичен */ });
  }
}

/* --------------------------------- boot --------------------------------- */

async function boot() {
  applyLayoutVars();
  showSkeletonIfSlow();
  const loaded = await initChats();
  chats = loaded.chats;
  if (!chats.some((c) => c.id === currentId)) currentId = chats[0]?.id || null;
  if (currentId) saveCurrent(currentId);
  // битый стол одного чата не должен кирпичить загрузку всего приложения;
  // нормализуем сейчас только текущий — остальные при первом открытии (ensureDeskNormalized)
  for (const c of chats) { if (!c.desk) c.desk = defaultDesk(); }
  ensureDeskNormalized(currentChat());

  hideSkeleton();
  bindSettings();
  bindEvents();
  bindPWA();
  const params = new URLSearchParams(location.search);
  const shared = parseShareParams(params);
  if (!shared && ['text', 'title', 'url'].some((k) => params.has(k))) {
    // пустой/битый шаринг: параметры всё равно вычищаем из адреса и истории,
    // остальные параметры (new/desk/open) при этом сохраняем
    for (const k of ['text', 'title', 'url']) params.delete(k);
    const qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
  }
  if (shared) {
    // поделились текстом из другого приложения: новый чат + текст в черновик.
    // URL чистим сразу — в нём может быть сам текст, ему не место в истории браузера
    const c = createChat();
    c.draft = shared.text;
    persist(c);
    el.input.value = shared.text; // renderAll черновик в поле не подставляет — это делает openChat
    history.replaceState(null, '', location.pathname);
    setTimeout(() => toast('Поделённый текст — в черновике нового чата'), 300);
  } else if (params.has('new')) {
    createChat();
    history.replaceState(null, '', location.pathname);
  } else if (params.get('desk') === '1') {
    openDesk('grid');
    history.replaceState(null, '', location.pathname);
  } else if (params.get('open') === 'last' && chats.length) {
    const last = [...chats].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
    if (last && last.id !== currentId) { currentId = last.id; saveCurrent(currentId); }
    history.replaceState(null, '', location.pathname);
  }

  if (wideLayoutOn()) el.drawer.hidden = false;
  fillSettingsForm();
  applyTheme(settings.theme || 'dark');
  applyAnim();
  syncDesktopLayout();
  // Восстановление позиции — тем же путём, что в openChat: раньше boot
  // всегда открывал низ ленты, хотя scrollAnchorId лежал в хранилище.
  viewPendingAnchor = pendingAnchorFor(currentChat());
  renderAll();
  const bootChat = currentChat();
  if (bootChat) {
    const restored = restoreAnchorScroll(bootChat);
    if (!restored && bootChat.messages.length <= VIRTUAL_MIN && Number.isFinite(bootChat.scrollTop)) {
      el.scroller.scrollTop = bootChat.scrollTop;
    }
    placeReadDivider(bootChat);
  }
  autoGrow();
  updateSendState();
  refreshBackupNote();
  showCoachIfFirst();
  if (syncConfigured()) setTimeout(() => { syncNow(false); }, 1500);

  const verEl = $('#appVersion');
  if (verEl) verEl.textContent = `v${APP_VERSION}`;


  if (loaded.migrated > 0) {
    toast(`История перенесена в надёжное хранилище: ${loaded.migrated} чатов`, 4200);
  }

  if (loaded.mode === 'local') {
    storageWarned = true;
    toast('IndexedDB недоступен: история хранится в localStorage (лимит ~5 МБ). Скачайте резервную копию!', 7000);
  }

  ensurePersistent().then(() => refreshStorage());

  if (!settings.apiKey) {
    setTimeout(() => {
      toast('Укажите API-ключ в настройках', 3600);
      openSettings();
    }, 600);
  }
}

boot();


/* Отладочный доступ для автотестов: только локально или с ?debug=1,
   чтобы в проде на GitHub Pages эти хуки не были активны. */
const DC_DEBUG = ['localhost', '127.0.0.1', '::1'].includes(location.hostname)
  || new URLSearchParams(location.search).has('debug');
if (DC_DEBUG && typeof window !== 'undefined') {
  window.__dcState = () => ({ chat: currentChat(), desk: currentChat()?.desk });
  window.__dcTools = () => toolDefinitions(deskOf(currentChat()), { enabled: settings.tools }).map((x) => x.function.name);
  window.__dcRefresh = () => { renderAll(); renderDesk(); };
  window.__dcSkeleton = () => { el.messages.innerHTML = skeletonHtml(3); el.messages.dataset.skeleton = '1'; };
  window.__dcUpdate = (id) => { const m = currentChat()?.messages.find((x) => x.id === id); if (m) updateMessageNode(m); };
  window.__dcSet = (patch) => { settings = { ...settings, ...patch }; saveSettings(settings); updateSendState(); return settings; };
  window.__dcTool = (name, args) => execToolCall({ function: { name, arguments: JSON.stringify(args || {}) } }, currentChat(), currentChat()?.desk);
  window.__dcMsg = (role, content) => {
    if (!currentChat()) createChat();
    currentChat().messages.push({ id: uid(), role, content, ts: Date.now() });
    saveChat(currentChat());
    renderAll();
  };
}
