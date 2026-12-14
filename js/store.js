/**
 * Хранилище приложения.
 * Чаты — в IndexedDB (большая квота, защита от вытеснения),
 * настройки и мелкие метаданные — в localStorage.
 * Если IndexedDB недоступен (старый браузер, приватный режим), всё
 * прозрачно откатывается на localStorage.
 */
import * as db from './db.js';

const K_CHATS_LEGACY = 'dc.chats.v1';
const K_SETTINGS = 'dc.settings.v1';
const K_CURRENT = 'dc.current.v1';
const K_META = 'dc.meta.v1';

export const DEFAULT_SETTINGS = {
  apiKey: '',
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  temperature: 0.75,
  maxTokens: 4096,
  systemPrompt: '',
  deepThink: false,
  theme: 'dark',
  animations: 'none',
  autoSummary: false,
  smoothOutput: false,
  pseudoStream: false,
  smoothSpeed: 80,
  menuMode: 'long',
  narrator: false,
  // «Опросник» — модель может задавать уточняющие вопросы с вариантами
  askTool: true,
  // Инструменты стола видны сразу: сами системы (карта, инвентарь,
  // персонажи, мир) всё равно выключены и включаются кнопкой на своём экране.
  // Скрывать плитки нельзя — стол выглядел пустым на первом запуске.
  tools: { notebook: true, notes: true, lore: true, character: true, inv: true, dice: true, map: true, quests: true, world: true, assistant: true, tables: true },
  maxContext: 64000,
  // Цены провайдера за 1 млн токенов (валюта — costCurrency). 0 = не заданы:
  // тогда деньги не считаются, только токены. priceCache=0 → кэш по входной цене.
  priceIn: 0,
  priceOut: 0,
  priceCache: 0,
  costCurrency: '$',
  // Бюджет в единицах costCurrency по всем чатам; 0 = без предупреждения.
  // Предупреждение показывается один раз при переходе через порог.
  costLimit: 0,
  // Синхронизация (Cloudflare Worker+KV): URL воркера и кодовая фраза.
  // syncPass — секрет уровня API-ключа: в экспорты и синхронизацию не попадает.
  syncUrl: '',
  syncPass: '',
  autoTrim: true,
  conceal: false,
  accent: '',
  font: 'system',
  fontSize: 15,
  lineHeight: 1.6,
  toolGuides: { enabled: false },
  toolPrompts: {},
  minimapPos: null,
  ui: {
    deskSections: false,
    previews: false,
    badges: false,
    graphHighlight: false,
    weightBar: false,
    equipGrid: false,
    avatars: false,
    detailSheet: false,
    minimap: false,
    kanban: false,
    timeline: false,
    statusChips: false,
    journal: false,
    fog: false,
    movingGrid: false,
    viewTransitions: false,
    swipeActions: false,
    density: 'normal',
    bubbleStyle: 'bubbles',
    bgAnim: true,
    bookMode: false,
    msgAvatars: false,
    bgIntensity: 'low',
    bgPattern: 'waves',
    chatStats: false,
    compact: false,
    sound: false,
    autoTitle: false,
    dossier: false,
    continuity: false,
    // Экспериментальные интерфейсы (по умолчанию выключены, кроме coach-подсказок)
    zenWriter: false,
    hudStrip: false,
    entityLinks: false,
    coachMarks: true,
    tocScrubber: false,
    deskTabs: false,
    mapBackdrop: false,
    locAccent: false,
    diceTray: false,
    versionDiff: false,
    commandPalette: false,
    desktopLayout: true,
    deskRail: true,
  },
};

let mode = 'idb';

export function storageMode() {
  return mode;
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
}

/* ------------------------------ localStorage ------------------------------ */

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (e) {
    console.warn('localStorage write failed', e);
    return false;
  }
}

export function loadSettings() {
  const s = readJSON(K_SETTINGS, {});
  const src = (s && typeof s === 'object') ? s : {};
  return {
    ...DEFAULT_SETTINGS,
    ...src,
    tools: { ...DEFAULT_SETTINGS.tools, ...(src.tools || {}) },
    toolGuides: { ...DEFAULT_SETTINGS.toolGuides, ...(src.toolGuides || {}) },
    ui: { ...DEFAULT_SETTINGS.ui, ...(src.ui || {}) },
  };
}

export function saveSettings(settings) {
  return writeJSON(K_SETTINGS, settings);
}

export function loadCurrent() {
  try {
    return localStorage.getItem(K_CURRENT) || null;
  } catch {
    return null;
  }
}

export function saveCurrent(id) {
  try {
    if (id) localStorage.setItem(K_CURRENT, id);
    else localStorage.removeItem(K_CURRENT);
  } catch {
    /* ignore */
  }
}

export function getMeta() {
  return readJSON(K_META, {});
}

export function setMeta(patch) {
  return writeJSON(K_META, { ...getMeta(), ...patch });
}

/* --------------------------------- чаты --------------------------------- */

/** id уходят в атрибуты HTML и в CSS-селекторы — принимаем только безопасные. */
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const safeId = (v) => (typeof v === 'string' && ID_RE.test(v) ? v : '');

export function normalize(chat) {
  const c = { ...chat };
  c.id = safeId(c.id) || uid();
  const seenMsgIds = new Set();
  c.messages = Array.isArray(c.messages)
    ? c.messages
      .filter((m) => m && typeof m.role === 'string' && typeof m.content === 'string')
      .map((m) => {
        // служебные поля стриминга не должны переживать сохранение:
        // _display может содержать обрезанный/пустой текст и калечить
        // сообщение после перезагрузки; дубли id — перегенерируем
        const mm = { ...m };
        delete mm._display;
        delete mm._smooth;
        mm.pending = false;
        if (mm.ask !== undefined && (!mm.ask || typeof mm.ask !== 'object' || Array.isArray(mm.ask))) delete mm.ask;
        const id = safeId(mm.id);
        mm.id = id && !seenMsgIds.has(id) ? id : uid();
        seenMsgIds.add(mm.id);
        return mm;
      })
    : [];
  c.title = typeof c.title === 'string' && c.title.trim() ? c.title : 'Без названия';
  // конспект и его граница из импорта могут быть любого вида — приводим к инварианту
  c.summary = typeof c.summary === 'string' && c.summary.trim() ? c.summary.slice(0, 8000) : undefined;
  const saNum = Math.floor(Number(c.summaryAt));
  c.summaryAt = (c.summary && Number.isFinite(saNum) && saNum > 0) ? Math.min(saNum, c.messages.length) : undefined;
  if (!c.summary) c.summaryAt = undefined;
  // якорь скролла подставляется в селекторы при восстановлении позиции —
  // битое значение из импорта не должно ронять открытие чата
  c.scrollAnchorId = (safeId(c.scrollAnchorId) && seenMsgIds.has(c.scrollAnchorId)) ? c.scrollAnchorId : undefined;
  // Теги чата нужны UI списку чатов как массив строк: число из импорта роняло renderChatList
  c.tags = Array.isArray(c.tags)
    ? [...new Set(c.tags.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim().slice(0, 40)))].slice(0, 20)
    : [];
  // История правок сообщений (undo): только массив снимков с массивом сообщений
  if (Array.isArray(c.snapshots)) {
    c.snapshots = c.snapshots
      .filter((s) => s && typeof s === 'object')
      .slice(0, 6)
      .map((s) => ({
        ...s,
        ts: Number(s.ts) || Date.now(),
        label: String(s.label ?? ''),
        messages: Array.isArray(s.messages)
          ? s.messages.filter((m) => m && typeof m === 'object' && typeof m.role === 'string' && typeof m.content === 'string')
          : [],
      }));
  } else {
    delete c.snapshots;
  }
  // Версии ответов: только объекты со строковыми полями; desk внутри нормализуется при восстановлении
  if (Array.isArray(c.versions)) {
    c.versions = c.versions
      .filter((v) => v && typeof v === 'object')
      .slice(0, 20)
      .map((v) => ({
        ...v,
        content: typeof v.content === 'string' ? v.content : '',
        reasoning: typeof v.reasoning === 'string' ? v.reasoning : '',
        desk: (v.desk && typeof v.desk === 'object' && !Array.isArray(v.desk)) ? v.desk : undefined,
      }));
  } else {
    delete c.versions;
  }
  // usage из импорта мог быть мусором («x», Infinity) — суммы в UI
  // превращались в строки/NaN; приводим к конечным неотрицательным числам с капом
  if (c.usage && typeof c.usage === 'object') {
    const num = (v, cap) => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? Math.min(n, cap) : 0;
    };
    c.usage = {
      in: num(c.usage.in, 1e12),
      out: num(c.usage.out, 1e12),
      cache: num(c.usage.cache, 1e12),
      cost: num(c.usage.cost, 1e12),
    };
    if (!c.usage.in && !c.usage.out && !c.usage.cache && !c.usage.cost) delete c.usage;
  } else {
    delete c.usage;
  }
  c.createdAt = Number(c.createdAt) || Date.now();
  c.updatedAt = Number(c.updatedAt) || c.createdAt;
  return c;
}

function valid(chat) {
  return chat && typeof chat === 'object' && typeof chat.id === 'string' && Array.isArray(chat.messages);
}

function normalizedList(list) {
  return Array.isArray(list) ? list.filter(valid).map(normalize) : [];
}

export function getTombstones() {
  const t = getMeta().syncTombstones;
  return Array.isArray(t) ? t.filter((x) => x && typeof x.id === 'string' && Number.isFinite(Number(x.ts))) : [];
}

function forgetFallback() {
  try { localStorage.removeItem(K_CHATS_LEGACY); } catch { /* ignore */ }
}

// Загружаем историю до записи и обновляем только известные записи. При равных
// датах резервная версия может содержать новый черновик без изменения updatedAt.
async function recoverChats(local) {
  const stored = normalizedList(await db.loadAllChats());
  const byId = new Map(stored.map((c) => [c.id, c]));
  const writes = new Map();
  for (const c of local) {
    const prev = byId.get(c.id);
    if (!prev || c.updatedAt >= prev.updatedAt) {
      byId.set(c.id, c);
      writes.set(c.id, c);
    }
  }
  const deleted = [];
  for (const { id, ts } of getTombstones()) {
    if (byId.get(id)?.updatedAt <= Number(ts)) {
      byId.delete(id);
      writes.delete(id);
      deleted.push(id);
    }
  }
  if (writes.size || deleted.length) await db.patchChats([...writes.values()], deleted);
  return { chats: [...byId.values()], migrated: writes.size };
}

export async function initChats() {
  const local = normalizedList(readJSON(K_CHATS_LEGACY, []));
  lastIdbProbe = 0;
  try {
    const loaded = await recoverChats(local);
    mode = 'idb';
    if (local.length) forgetFallback();
    return { ...loaded, mode };
  } catch (e) {
    console.warn('Не удалось загрузить или объединить историю IndexedDB', e);
    mode = 'local';
    return { chats: local, migrated: 0, mode };
  }
}

let lastIdbProbe = 0;
let saving = Promise.resolve();

// Сохранения могут приходить параллельно (стрим, черновик, смена чата).
// Следующая запись не должна обгонять объединение двух хранилищ.
function enqueueSave(write) {
  const result = saving.then(write);
  saving = result.catch(() => {});
  return result;
}

async function saveFallback(chats) {
  const saved = writeJSON(K_CHATS_LEGACY, chats);
  const now = Date.now();
  if (now - lastIdbProbe < 30000) return saved;
  lastIdbProbe = now;
  try {
    const recovered = await recoverChats(chats);
    // Сохраняем ссылки на активные чаты, в том числе созданные во время записи.
    const current = new Map(chats.map((c) => [c.id, c]));
    for (const c of recovered.chats) {
      const existing = current.get(c.id);
      if (!existing) chats.push(c);
      else if (existing.updatedAt < c.updatedAt) Object.assign(existing, c);
    }
    mode = 'idb';
    forgetFallback();
    return true;
  } catch {
    return saved;
  }
}

export function saveChats(chats, changed = null) {
  return enqueueSave(async () => {
    if (changed && !chats.some((c) => c.id === changed.id)) return true;
    if (mode === 'local') return saveFallback(chats);
    try {
      if (changed) await db.putChat(changed);
      else await db.putChats(chats);
      return true;
    } catch (e) {
      console.warn('IndexedDB save failed, fallback to localStorage', e);
      mode = 'local';
      return writeJSON(K_CHATS_LEGACY, chats);
    }
  });
}

/** Запись одного сообщения (промежуточные сейвы стриминга). В режиме local
    пишет всю историю — там нет частичной записи; в idb пишет только это сообщение. */
export function saveMessage(list, chat, id) {
  return enqueueSave(async () => {
    if (!chat || !Array.isArray(chat.messages)) return true;
    if (mode === 'local') return saveFallback(list);
    try {
      const idx = chat.messages.findIndex((m) => m.id === id);
      if (idx >= 0) await db.putMessage(chat.id, chat.messages[idx], idx);
      return true;
    } catch (e) {
      console.warn('IndexedDB partial save failed, fallback to localStorage', e);
      mode = 'local';
      return writeJSON(K_CHATS_LEGACY, list);
    }
  });
}

export function removeChat(chat, remain) {
  return enqueueSave(async () => {
    if (mode === 'local') return saveFallback(remain);
    try {
      await db.removeChat(chat.id);
      return true;
    } catch {
      mode = 'local';
      return writeJSON(K_CHATS_LEGACY, remain);
    }
  });
}

export function clearChats() {
  return enqueueSave(async () => {
    if (mode === 'idb') await db.clearChats();
    forgetFallback();
  });
}

export async function ensurePersistent() {
  return db.ensurePersistent();
}

export async function storageInfo() {
  const info = await db.storageInfo();
  return { ...info, mode };
}

export { formatBytes } from './db.js';
