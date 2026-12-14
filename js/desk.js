/**
 * Авторский стол — модель данных, кубики и логика контекста.
 * Чистые функции без DOM: их удобно тестировать отдельно.
 */
import { estimateTokens, truncateToTokens } from './context.js';

export const DESK_VERSION = 1;

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/* ------------------------------ структура ------------------------------ */

export const LORE_CATEGORIES = ['персонаж', 'место', 'фракция', 'предмет', 'правило', 'событие'];

export const ASSISTANT_PRESETS = {
  coauthor: 'Ты — соавтор автора. Помогаешь придумывать сюжетные повороты, сцены, реплики и детали мира. Отвечаешь конкретно, вариантами, без общих слов. Не переписываешь чужие тексты без просьбы.',
  editor: 'Ты — литературный редактор. Находишь слабые места: провисания темпа, штампы, нелогичности, «сказал» вместо действия. Показываешь конкретные правки и переписанный фрагмент. Сохраняешь авторский голос.',
  gm: 'Ты — ведущий ролевой игры и хранитель мира. Следишь за каноном лорбука и инвентаря, предлагаешь последствия решений игрока. Не играешь за игрока.',
};

export const QUICK_ACTIONS = [
  { id: 'variants', label: '3 варианта', prompt: 'Предложи три разных варианта развития текущей сцены: коротко, по одному абзацу, с разными последствиями.' },
  { id: 'cut', label: 'Сократить', prompt: 'Сократи последний фрагмент на 30–40%, сохранив смысл, голос и самые сильные детали. Покажи результат и коротко объясни, что убрал.' },
  { id: 'logic', label: 'Проверить логику', prompt: 'Проверь последнюю сцену на логические дыры, несостыковки с лорбуком и провисания темпа. Список замечаний и конкретные правки.' },
  { id: 'npc', label: 'Придумать NPC', prompt: 'Придумай второстепенного персонажа для этой сцены: имя, роль, цель, тайна, манера речи. Пять строк максимум.' },
  { id: 'place', label: 'Описать место', prompt: 'Опиши локацию, где происходит действие: три-четыре предложения, через детали и ощущения, без штампов.' },
];

function statsArray(input) {
  if (!input) return [];
  if (Array.isArray(input)) {
    return input.filter((x) => x && (x.k || x.key)).map((x) => ({ k: String(x.k ?? x.key), v: String(x.v ?? x.value ?? '') }));
  }
  if (typeof input === 'object') {
    return Object.entries(input).filter(([k]) => k).map(([k, v]) => ({ k: String(k), v: String(v ?? '') }));
  }
  return [];
}

/** Теги предметов: строки или объекты, максимум 20, без пустых и дублей. */
function tagsArray(input) {
  const list = Array.isArray(input)
    ? input
    : (typeof input === 'string' && input.trim() ? input.split(/[,;]/) : []);
  const seen = new Set();
  return list
    .map((t) => {
      if (typeof t === 'string') return { name: t.trim() };
      const name = String(t?.name || '').trim();
      const color = safeColor(t?.color);
      return name ? { name, ...(color ? { color } : {}) } : null;
    })
    .filter((t) => {
      if (!t || !t.name) return false;
      const key = t.name.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 20);
}

/**
 * Цвета приходят из импорта стола и из ответов модели, а попадают в
 * `style="…"` — поэтому пропускаем только заведомо безопасные значения.
 */
const COLOR_RE = /^(#[0-9a-f]{3,8}|var\(--[\w-]{1,40}\))$/i;

export function safeColor(value) {
  const s = String(value ?? '').trim();
  return COLOR_RE.test(s) ? s : '';
}

/**
 * id попадают в атрибуты HTML (`data-id="…"`) и в CSS-селекторы,
 * поэтому всё, что пришло из импортированного стола, проверяем.
 */
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function safeId(value) {
  return typeof value === 'string' && ID_RE.test(value) ? value : '';
}

/** Приводит id записи к безопасному виду (новый id, если старый подозрительный). */
function keepId(obj) {
  obj.id = safeId(obj.id) || uid();
  return obj;
}

/**
 * Какая область стола меняется операцией и нужно ли проводить её
 * через права и журнал. Раньше этот список жил только в app.js и новые
 * операции (удаления, квесты, мир, скрытие) в него не попадали —
 * модель правила их без подтверждения и без возможности отмены.
 */
export const OP_AREAS = {
  add_lore: 'lore', lore_delete: 'lore',
  add_note: 'notes', note_delete: 'notes',
  inv_change: 'inv', money_change: 'inv', inv_delete: 'inv', weight_limit: 'inv', add_slot: 'inv',
  add_location: 'map', link_locations: 'map', move_to: 'map', location_delete: 'map',
  character_add: 'char', character_update: 'char', character_delete: 'char', relation_add: 'char', relation_delete: 'char',
  quest_add: 'quests', quest_done: 'quests', quest_delete: 'quests',
  world_set: 'world',
  hide_entity: 'conceal', reveal_entity: 'conceal',
};

/** Область правки для вызова инструмента ('' — операция только читает данные). */
export function opArea(name, args) {
  if (name === 'hide_entity' || name === 'reveal_entity') {
    return String(args?.kind || '') === 'location' ? 'map' : 'char';
  }
  return OP_AREAS[name] || '';
}

/** Система слотов временно отключена (данные сохраняются). */
export const SLOTS_ENABLED = false;
export const BASE_SLOTS = [
  { id: 'head', name: 'Голова', maxCount: 1, maxWeight: 0 },
  { id: 'torso', name: 'Торс', maxCount: 2, maxWeight: 0 },
  { id: 'hands', name: 'Руки', maxCount: 2, maxWeight: 0 },
  { id: 'legs', name: 'Ноги', maxCount: 2, maxWeight: 0 },
  { id: 'belt', name: 'Пояс', maxCount: 3, maxWeight: 0 },
  { id: 'back', name: 'Спина / рюкзак', maxCount: 6, maxWeight: 0 },
  { id: 'held', name: 'В руках', maxCount: 2, maxWeight: 0 },
];

export function defaultDesk() {
  return {
    v: DESK_VERSION,
    notebook: [],
    notes: [],
    lore: { mode: 'simple', entries: [] },
    characters: [],
    activeCharacter: null,
    characterEnabled: false,
    quests: [],
    tables: [],
    inventoryFilter: '',
    world: { enabled: false, date: '', time: '', weather: '' },
    relations: [],
    relView: 'list',
    relMode: 'view',
    hud: { money: false, time: false, location: false },
    mode: 'edit',
    combat: { enabled: false, active: false, round: 1, turn: 0, list: [] },
    synergy: { questDates: false, mapWeather: false, charInventory: false },
    inventory: {
      enabled: false,
      money: { enabled: false, name: 'золото', amount: 0 },
      weight: { enabled: false, limit: 20 },
      slotsEnabled: false,
      slotLimits: { count: true, weight: false },
      slots: JSON.parse(JSON.stringify(BASE_SLOTS)),
      tagColors: {},
      items: [],
    },
    map: {
      enabled: false,
      view: 'list',
      move: 'ask',
      mode: 'view',
      nodes: [],
      edges: [],
      current: null,
      moveConfirm: true,
      bgImage: '',
    },
    rng: { min: 1, max: 100, step: 1, count: 1, modifier: 0, advantage: 'none', log: [], last: null },
    assistant: {
      apiKey: '', baseUrl: '', model: '', useMainKey: false, prompt: ASSISTANT_PRESETS.coauthor,
      seeHistory: false, historyLimit: 20, messages: [], customActions: [], configured: false,
      perms: { lore: 'manual', notes: 'manual', inv: 'manual', char: 'manual', map: 'manual', quests: 'manual', world: 'manual' },
    },
    perms: { lore: 'ask', inv: 'ask', notes: 'ask', map: 'ask', char: 'ask', quests: 'ask', world: 'ask', conceal: 'ask' },
    journal: [],
    pending: [],
  };
}

/** Дозаполняет стол, сохранённый старой версией или частично. */
export function normalizeDesk(raw) {
  const base = defaultDesk();
  if (!raw || typeof raw !== 'object') return base;

  const d = {
    ...base,
    ...raw,
    lore: { ...base.lore, ...(raw.lore || {}) },
    inventory: {
      ...base.inventory,
      ...(raw.inventory || {}),
      money: { ...base.inventory.money, ...((raw.inventory || {}).money || {}) },
      weight: { ...base.inventory.weight, ...((raw.inventory || {}).weight || {}) },
    },
    rng: { ...base.rng, ...(raw.rng || {}) },
    characters: Array.isArray(raw.characters) ? raw.characters.filter((c) => c && typeof c === 'object') : [],
    activeCharacter: raw.activeCharacter || null,
    // Флаг появился позже: если в сохранённом столе есть персонажи, а флага
    // нет — система была включена, и выключать её молча нельзя.
    characterEnabled: raw.characterEnabled === true
      || (raw.characterEnabled === undefined && Array.isArray(raw.characters) && raw.characters.length > 0),
    map: { ...base.map, ...(raw.map || {}) },
    assistant: { ...base.assistant, ...(raw.assistant || {}) },
    perms: { ...base.perms, ...(raw.perms || {}) },
  };

  // Поля из импорта могли быть числами/null — рендер и поиск по ним
  // вызывали .toLowerCase()/.map() и роняли весь чат, поэтому коэрсим строки здесь
  for (const key of ['notebook', 'notes']) {
    d[key] = Array.isArray(raw[key])
      ? raw[key].filter((x) => x && typeof x === 'object').map((x) => keepId({ ...x, title: String(x.title ?? ''), text: String(x.text ?? '') }))
      : [];
  }
  d.lore.entries = Array.isArray(d.lore.entries)
    ? d.lore.entries.filter((x) => x && typeof x === 'object').map((x) => keepId({
      ...x,
      name: String(x.name ?? ''), text: String(x.text ?? ''),
      category: String(x.category ?? ''), tags: String(x.tags ?? ''),
      pinned: !!x.pinned, hidden: !!x.hidden,
    }))
    : [];
  d.inventory.items = Array.isArray(d.inventory.items) ? d.inventory.items.filter((x) => x && typeof x === 'object') : [];
  {
    // сообщения помощника: id дубли в импорте приводили к краске не в тот узел
    const seenMsgIds = new Set();
    d.assistant.messages = Array.isArray(d.assistant.messages)
      ? d.assistant.messages.filter((m) => m && typeof m === 'object' && m.role && typeof m.content === 'string')
        .map((m) => {
          const mm = keepId({ ...m });
          if (seenMsgIds.has(mm.id)) mm.id = uid();
          seenMsgIds.add(mm.id);
          return mm;
        })
      : [];
  }
  d.assistant.customActions = Array.isArray(d.assistant.customActions)
    ? d.assistant.customActions.filter((a) => a && typeof a === 'object')
      .map((a) => ({ ...a, label: String(a.label ?? ''), prompt: String(a.prompt ?? '') }))
      .filter((a) => a.label.trim() || a.prompt.trim())
      .slice(0, 30)
    : [];
  // журнал и отложенные правки тоже приходят из импорта: их id уходят в data-* атрибуты
  d.journal = Array.isArray(d.journal)
    ? d.journal.filter((j) => j && typeof j === 'object')
      .map((j) => keepId({ ...j, area: typeof j.area === 'string' ? j.area : '', summary: String(j.summary ?? ''), undone: !!j.undone }))
      .slice(0, 100)
    : [];
  d.pending = Array.isArray(d.pending)
    ? d.pending.filter((p) => p && typeof p === 'object')
      .map((p) => keepId({ ...p, area: typeof p.area === 'string' ? p.area : '' }))
      .slice(0, 50)
    : [];
  d.rng.log = Array.isArray(d.rng.log) ? d.rng.log.slice(0, 50) : [];

  // миграция старого одиночного персонажа
  if (raw.character && typeof raw.character === 'object' && !d.characters.length) {
    const legacy = raw.character;
    if (legacy.name || legacy.description || (legacy.stats || []).length || (legacy.abilities || []).length) {
      d.characters = [{ id: uid(), name: legacy.name || '', description: legacy.description || '', stats: legacy.stats || [], abilities: legacy.abilities || [] }];
      d.activeCharacter = d.characters[0].id;
    }
  }
  d.characters = d.characters.map((c) => {
    // {...c} — чтобы не терять поля, которых нет в списке (emoji, color,
    // координаты узла графа relX/relY). Раньше они стирались при каждом
    // запуске: normalizeDesk вызывается для всех чатов на старте.
    const out = {
      ...c,
      hidden: !!c.hidden,
      invEnabled: c.invEnabled !== false,
      id: safeId(c.id) || uid(),
      name: String(c.name || ''),
      description: String(c.description || ''),
      voice: typeof c.voice === 'string' ? c.voice : '',
      emoji: typeof c.emoji === 'string' ? c.emoji.slice(0, 12) : '',
      color: safeColor(c.color),
      money: { name: String(c.money?.name || 'золото'), amount: Number.isFinite(Number(c.money?.amount)) ? Math.max(0, Number(c.money.amount)) : 0 },
      weightLimit: Number.isFinite(Number(c.weightLimit)) && Number(c.weightLimit) > 0 ? Number(c.weightLimit) : 0,
      stats: statsArray(c.stats),
      abilities: Array.isArray(c.abilities)
        ? c.abilities.filter((x) => x && typeof x === 'object').map((a) => ({
          ...a,
          id: safeId(a.id) || uid(),
          name: String(a.name ?? ''), text: String(a.text ?? ''),
          stats: statsArray(a.stats),
          tags: (Array.isArray(a.tags) ? a.tags : [])
            .map((t) => {
              if (typeof t === 'string') return t;
              const col = safeColor(t?.color);
              return t?.name ? { name: String(t.name), ...(col ? { color: col } : {}) } : null;
            })
            .filter((t) => (typeof t === 'string' ? t.trim() : t !== null)),
        }))
        : [],
    };
    // аватар — только dataURL картинки из файла/PNG-карточки: внешний URL
    // из импорта превратился бы в трекер загрузки при открытии персонажа
    if (!(typeof c.avatar === 'string' && /^data:image\//i.test(c.avatar) && c.avatar.length < 160000)) delete out.avatar;
    for (const key of ['relX', 'relY']) {
      if (Number.isFinite(Number(c[key]))) out[key] = Number(c[key]);
      else delete out[key];
    }
    return out;
  });
  if (!d.characters.some((c) => c.id === d.activeCharacter)) {
    d.activeCharacter = d.characters[0]?.id || null;
  }
  d.map.nodes = Array.isArray(d.map.nodes)
    ? d.map.nodes.filter((n) => n && typeof n === 'object').map((n) => keepId({
      ...n, hidden: !!n.hidden, seen: n.seen !== false,
      name: String(n.name ?? ''), note: String(n.note ?? ''),
    }))
    : [];
  d.map.edges = Array.isArray(d.map.edges)
    ? d.map.edges.filter((e) => e && safeId(e.from) && safeId(e.to)).map((e) => ({ ...e, from: safeId(e.from), to: safeId(e.to) }))
    : [];

  // Слоты тоже приходят из импорта: id — в атрибуты, имя/лимиты — в разметку
  if (Array.isArray(d.inventory.slots) && d.inventory.slots.length) {
    const numOr0 = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
    d.inventory.slots = d.inventory.slots
      .filter((s) => s && typeof s === 'object')
      .map((s) => ({
        id: safeId(s.id) || uid(),
        name: String(s.name || 'Слот').slice(0, 60),
        maxCount: numOr0(s.maxCount),
        maxWeight: numOr0(s.maxWeight),
      }));
  }
  if (!Array.isArray(d.inventory.slots) || !d.inventory.slots.length) {
    d.inventory.slots = JSON.parse(JSON.stringify(BASE_SLOTS));
  }
  d.inventory.tagColors = (d.inventory.tagColors && typeof d.inventory.tagColors === 'object') ? d.inventory.tagColors : {};
  // Деньги/вес/количество из импорта могли быть строками — в UI они
  // подставляются в разметку, поэтому приводим к числам при нормализации
  d.inventory.money.amount = Number.isFinite(Number(d.inventory.money.amount)) ? Math.max(0, Number(d.inventory.money.amount)) : 0;
  d.inventory.weight.limit = Number.isFinite(Number(d.inventory.weight.limit)) ? Math.max(0, Number(d.inventory.weight.limit)) : 20;
  d.inventory.items.forEach((it) => {
    keepId(it);
    // теги/ТТХ из импорта могли быть мусором ([null], строка вместо массива) —
    // рендер инвентаря падал на .name/.k; прогоняем через те же коэрсии, что и редактор
    it.name = String(it.name ?? '');
    it.text = String(it.text ?? '');
    it.tags = tagsArray(it.tags);
    it.stats = statsArray(it.stats);
    it.owner = typeof it.owner === 'string' ? it.owner : '';
    it.slot = typeof it.slot === 'string' ? it.slot : '';
    it.weight = Number.isFinite(Number(it.weight)) && Number(it.weight) > 0 ? Math.min(Number(it.weight), 1e6) : 0;
    it.qty = Number.isFinite(Number(it.qty)) && Number(it.qty) > 0 ? Math.min(Number(it.qty), 1e6) : 1;
  });

  d.synergy = { ...base.synergy, ...(d.synergy || {}) };
  d.quests = Array.isArray(d.quests)
    ? d.quests.filter((q) => q && typeof q === 'object').map((q) => keepId({
      ...q,
      title: String(q.title ?? ''), text: String(q.text ?? ''),
      due: typeof q.due === 'string' ? q.due : '',
      done: !!q.done,
      priority: ['low', 'normal', 'high'].includes(q.priority) ? q.priority : 'normal',
    }))
    : [];
  {
    const seenTableNames = new Set();
    d.tables = Array.isArray(d.tables)
      ? d.tables
        .filter((t) => t && typeof t === 'object' && typeof t.name === 'string' && t.name.trim())
        .map((t) => keepId({
          ...t,
          name: t.name.trim().slice(0, 80),
          notation: typeof t.notation === 'string' && t.notation.trim() ? t.notation.trim().slice(0, 20) : '1d100',
          rows: (Array.isArray(t.rows) ? t.rows : [])
            .map((r) => ({ from: Math.round(Number(r?.from)), to: Math.round(Number(r?.to)), text: String(r?.text || '').trim().slice(0, 300) }))
            .filter((r) => Number.isSafeInteger(r.from) && Number.isSafeInteger(r.to) && r.to >= r.from && r.text)
            .slice(0, 100),
        }))
        .filter((t) => {
          // битая формула или пустая таблица не должна попадать ни в
          // контекст, ни в инструменты модели; дубли имён недостижимы
          if (!parseDice(t.notation) || !t.rows.length) return false;
          const key = t.name.toLowerCase();
          if (seenTableNames.has(key)) return false;
          seenTableNames.add(key);
          return true;
        })
        .slice(0, 50)
      : [];
  }
  // мир: поля подставляются в value-атрибуты и контекст — только строки/булевы
  {
    const wIn = (d.world && typeof d.world === 'object' && !Array.isArray(d.world)) ? d.world : {};
    const ws = (v) => (typeof v === 'string' ? v : (Number.isFinite(Number(v)) && v !== null && typeof v !== 'object' ? String(v) : ''));
    d.world = {
      enabled: !!wIn.enabled,
      date: ws(wIn.date), time: ws(wIn.time), weather: ws(wIn.weather),
    };
  }
  d.relations = Array.isArray(d.relations)
    ? d.relations.filter((r) => r && safeId(r.from) && safeId(r.to)).map((r) => keepId({ ...r, hidden: !!r.hidden }))
    : [];
  d.assistant.perms = { ...base.assistant.perms, ...((d.assistant || {}).perms || {}) };
  // Права только из вайтлиста, иначе мусор из импорта уезжал fail-open в автоисполнение:
  // неизвестное значение → ask у основного стола, manual у помощника.
  {
    const PERM_OK = ['manual', 'ask', 'auto'];
    for (const k of Object.keys(d.perms || {})) {
      if (!PERM_OK.includes(d.perms[k])) d.perms[k] = 'ask';
    }
    for (const k of Object.keys(d.assistant.perms || {})) {
      if (!PERM_OK.includes(d.assistant.perms[k])) d.assistant.perms[k] = 'manual';
    }
    // строковые поля помощника: prompt вызывал .trim() в сборке payload
    const asIs = (d.assistant && typeof d.assistant === 'object') ? d.assistant : {};
    d.assistant.prompt = typeof asIs.prompt === 'string' ? asIs.prompt : String(asIs.prompt ?? '');
    d.assistant.baseUrl = String(asIs.baseUrl ?? '');
    d.assistant.model = String(asIs.model ?? '');
    d.assistant.apiKey = String(asIs.apiKey ?? '');
    d.assistant.useMainKey = !!asIs.useMainKey;
    d.assistant.seeHistory = !!asIs.seeHistory;
    d.assistant.configured = !!asIs.configured;
    const hl = Number(asIs.historyLimit);
    d.assistant.historyLimit = Number.isFinite(hl) ? Math.min(200, Math.max(0, hl)) : 20;
  }
  d.map.nodes.forEach((n) => {
    n.color = safeColor(n.color);
    if (typeof n.emoji !== 'string') n.emoji = '';
  });
  // фон карты — dataURL картинки; ограничиваем размер, чтобы импорт
  // не раздувал копию стола на мегабайты
  d.map.bgImage = (typeof d.map.bgImage === 'string' && /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(d.map.bgImage) && d.map.bgImage.length <= 900000)
    ? d.map.bgImage
    : '';

  // Генератор чисел: значения приходят из импорта и уходят в атрибуты формы,
  // поэтому приводим их к числам, а не храним как есть.
  d.rng = { ...base.rng, ...(d.rng || {}) };
  const num = (v, dflt, lo, hi) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
  };
  d.rng.min = num(d.rng.min, 1, -1000000, 1000000);
  d.rng.max = num(d.rng.max, 100, -1000000, 1000000);
  d.rng.step = num(d.rng.step, 1, 1, 1000000);
  d.rng.count = num(d.rng.count, 1, 1, 20);
  d.rng.modifier = num(d.rng.modifier, 0, -10000, 10000);
  // единый словарь с UI и rollInt (none/high/low); старые adv/dis мигрируем
  d.rng.advantage = { none: 'none', high: 'high', low: 'low', adv: 'high', dis: 'low' }[d.rng.advantage] || 'none';
  // crit уходит в value-атрибуты формы и в class крита — только числа и вайтлист стиля
  {
    const critRaw = (d.rng.crit && typeof d.rng.crit === 'object') ? d.rng.crit : {};
    d.rng.crit = {
      value: num(critRaw.value, 20, 0, 1000000),
      sides: num(critRaw.sides, 20, 1, 1000),
      style: ['flash', 'pulse', 'shake'].includes(critRaw.style) ? critRaw.style : 'flash',
    };
  }
  if (d.rng.last && typeof d.rng.last === 'object') {
    d.rng.last = { notation: String(d.rng.last.notation || ''), detail: String(d.rng.last.detail || ''), total: Number.isFinite(Number(d.rng.last.total)) ? Number(d.rng.last.total) : 0 };
  } else {
    d.rng.last = null;
  }

  // Цвета тегов тоже подставляются в стили
  const tagColors = {};
  for (const [name, value] of Object.entries(d.inventory.tagColors || {})) {
    const color = safeColor(value);
    if (name && color) tagColors[name] = color;
  }
  d.inventory.tagColors = tagColors;
  if (!d.lore.mode) d.lore.mode = 'simple';
    d.mode = d.mode === 'immersion' ? 'immersion' : 'edit';
  d.map.mode = d.map.mode === 'edit' ? 'edit' : 'view';
  {
    const cIn = (d.combat && typeof d.combat === 'object' && !Array.isArray(d.combat)) ? d.combat : {};
    const cNum = (v, dflt, min = 0) => (Number.isFinite(Number(v)) ? Math.max(min, Number(v)) : dflt);
    d.combat = {
      enabled: !!cIn.enabled, active: !!cIn.active,
      round: Math.max(1, Math.round(cNum(cIn.round, 1))),
      turn: Math.max(0, Math.round(cNum(cIn.turn, 0))),
      list: [],
    };
    if (Array.isArray(cIn.list)) {
      d.combat.list = cIn.list
        .filter((p) => p && typeof p === 'object')
        .map((p) => keepId({
          ...p,
          name: String(p.name ?? ''),
          hp: cNum(p.hp, 0), maxHp: cNum(p.maxHp, 0), init: cNum(p.init, 0),
          status: String(p.status ?? ''),
        }));
    }
    if (d.combat.list.length) d.combat.turn = Math.min(d.combat.turn, d.combat.list.length - 1);
    else d.combat.turn = 0;
  }
  d.relMode = d.relMode === 'edit' ? 'edit' : 'view';
  d.concealEnabled = !!d.concealEnabled;
return d;
}

/* -------------------------------- кубики -------------------------------- */

/** "2d6+3" → {count:2, sides:6, modifier:3}; null если не разобрать. */
export function parseDice(notation) {
  const s = String(notation || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!s) return null;
  const m = s.match(/^(\d{0,3})d(\d{1,4})([+-]\d{1,3})?$/);
  if (!m) return null;
  const count = m[1] === '' ? 1 : Number(m[1]);
  const sides = Number(m[2]);
  const modifier = m[3] ? Number(m[3]) : 0;
  if (!count || count > 100 || !sides || sides > 1000) return null;
  return { count, sides, modifier };
}

export function formatRoll({ count, sides, modifier }) {
  return `${count}d${sides}${modifier ? (modifier > 0 ? `+${modifier}` : modifier) : ''}`;
}

export function rollDice(notation) {
  const parsed = parseDice(notation);
  if (!parsed) return { ok: false, error: `Не понял формулу «${notation}». Примеры: d20, 2d6+3, 1d100.` };

  const rolls = [];
  for (let i = 0; i < parsed.count; i++) rolls.push(1 + Math.floor(Math.random() * parsed.sides));
  const sum = rolls.reduce((a, b) => a + b, 0);
  const total = sum + parsed.modifier;

  return {
    ok: true,
    notation: formatRoll(parsed),
    rolls,
    modifier: parsed.modifier,
    total,
    detail: `${formatRoll(parsed)} = [${rolls.join(', ')}]${parsed.modifier ? (parsed.modifier > 0 ? ` + ${parsed.modifier}` : ` − ${Math.abs(parsed.modifier)}`) : ''} = ${total}`,
  };
}

/** Целое в диапазоне с шагом, возможно несколько чисел. */
export function rollInt({ min = 1, max = 100, step = 1, count = 1, modifier = 0, advantage = 'none' } = {}) {
  const lo = Number(min);
  const hi = Number(max);
  const st = Math.max(1, Number(step) || 1);
  const n = Math.max(1, Math.min(20, Number(count) || 1));
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) {
    return { ok: false, error: 'Максимум должен быть больше минимума.' };
  }

  const draw = () => {
    const span = Math.floor((hi - lo) / st);
    return lo + Math.floor(Math.random() * (span + 1)) * st;
  };

  let values = [];
  if (advantage === 'high' || advantage === 'low') {
    const a = draw();
    const b = draw();
    values = [advantage === 'high' ? Math.max(a, b) : Math.min(a, b)];
  } else {
    for (let i = 0; i < n; i++) values.push(draw());
  }

  const sum = values.reduce((x, y) => x + y, 0) + Number(modifier || 0);
  return {
    ok: true,
    values,
    modifier: Number(modifier || 0),
    total: sum,
    detail: `${values.join(', ')}${modifier ? (modifier > 0 ? ` + ${modifier}` : ` − ${Math.abs(modifier)}`) : ''} = ${sum}`,
  };
}

export function pickRandom(list) {
  const arr = (Array.isArray(list) ? list : String(list || '').split('\n'))
    .map((s) => String(s).trim())
    .filter(Boolean);
  if (!arr.length) return { ok: false, error: 'Список пуст.' };
  const index = Math.floor(Math.random() * arr.length);
  return { ok: true, choice: arr[index], index, pool: arr.length };
}

/* ------------------------------- контекст ------------------------------- */

function entryLine(e, advanced) {
  const head = advanced
    ? `### ${e.name}${e.category ? ` (${e.category})` : ''}${e.tags ? ` [${e.tags}]` : ''}`
    : `### ${e.name}`;
  return `${head}\n${e.text || ''}`.trim();
}

function pickLoreEntries(lore, { budgetTokens, recentText }) {
  const visible = lore.entries.filter((e) => !e.hidden);
  const total = visible.reduce((a, e) => a + estimateTokens(entryLine(e, lore.mode === 'advanced')), 0);
  if (total <= budgetTokens) return { entries: visible, trimmed: 0 };

  const hay = String(recentText || '').toLowerCase();
  const pinned = visible.filter((e) => e.pinned);
  const matched = visible.filter((e) => !e.pinned && hay.includes(String(e.name || '').toLowerCase()));

  const selected = [];
  let used = 0;
  for (const e of [...pinned, ...matched]) {
    const t = estimateTokens(entryLine(e, lore.mode === 'advanced'));
    if (used + t > budgetTokens && selected.length) break;
    used += t;
    selected.push(e);
  }
  return { entries: selected, trimmed: visible.length - selected.length };
}

function inventoryBlocked(d) {
  if (!d.synergy || !d.synergy.charInventory) return false;
  const active = (d.characters || []).find((c) => c.id === d.activeCharacter);
  return !!(active && active.invEnabled === false);
}

/** Стол уже нормализован на границах (boot/импорт/восстановление) — горячие пути
    на каждый запрос не гоняют normalizeDesk по всему столу повторно. */
function deskShapeOk(d) {
  return !!d && typeof d === 'object'
    && !!d.lore && Array.isArray(d.lore.entries)
    && !!d.inventory && Array.isArray(d.inventory.items)
    && !!d.map && Array.isArray(d.map.nodes)
    && !!d.rng && !!d.assistant && !!d.perms;
}
const asIsDesk = (desk) => (deskShapeOk(desk) ? desk : normalizeDesk(desk));

export function buildDeskContext(desk, {
  maxContext = 64000, loreBudget = Math.floor(maxContext / 4), notesBudget = 3000,
  tablesBudget = 1500, totalBudget = Math.max(16000, loreBudget + 6000), recentText = '', enabled = {},
} = {}) {
  const parts = [];
  const d = asIsDesk(desk);

  // Лорбук
  if (enabled.lore !== false && d.lore.entries.length) {
    const { entries, trimmed } = pickLoreEntries(d.lore, { budgetTokens: loreBudget, recentText });
    if (entries.length) {
      parts.push(
        '[ЛОРБУК — канон мира. Не противоречь ему]\n' +
        entries.map((e) => entryLine(e, d.lore.mode === 'advanced')).join('\n\n') +
        (trimmed ? `\n\n(ещё ${trimmed} записей не поместились в контекст)` : '')
      );
    }
  }

  // Записки автора (с бюджетом: закреплённые идут первыми)
  if (enabled.notes !== false && d.notes.length) {
    const budget = Number.isFinite(notesBudget) ? notesBudget : Math.round(loreBudget * 0.5);
    const sorted = d.notes
      .slice()
      .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
    const lines = [];
    let used = 0;
    let skipped = 0;
    for (const n of sorted) {
      const line = `- ${n.title || 'Без названия'}: ${n.text || ''}`.trim();
      const t = estimateTokens(line);
      if (lines.length && used + t > budget) { skipped++; continue; }
      lines.push(line);
      used += t;
    }
    parts.push(
      `[ЗАПИСКИ АВТОРА — пожелания к стилю и сюжету]\n${lines.join('\n')}` +
      (skipped ? `\n\n(ещё ${skipped} записок не поместилось в бюджет контекста)` : '')
    );
  }

  // Персонажи
  if (enabled.character !== false && d.characterEnabled && d.characters.length) {
    const active = d.characters.find((c) => c.id === d.activeCharacter) || d.characters[0];
    const lines = [];
    if (active.name) lines.push(`Активный персонаж: ${active.name}${active.hidden ? ' [скрыт от игрока]' : ''}`);
    if (active.description) lines.push(active.description);
    if (active.stats.length) {
      lines.push(`Характеристики: ${active.stats.map((s) => `${s.k}: ${s.v}`).join(', ')}`);
    }
    for (const a of active.abilities) {
      const meta = (a.stats || []).map((s) => `${s.k}: ${s.v}`).join(', ');
      lines.push(`- Способность «${a.name}»${meta ? ` (${meta})` : ''}: ${a.text || ''}`);
    }
    if (active.voice) lines.push(`Пример речи (подражай стилю): «${active.voice}»`);
    const others = d.characters.filter((c) => c.id !== active.id).map((c) => (c.name || '') + (c.hidden ? ' [скрыт от игрока]' : '')).filter(Boolean);
    if (others.length) lines.push(`Другие персонажи в истории: ${others.join(', ')}`);
    if (d.relations.length) {
      const name = (id) => d.characters.find((c) => c.id === id)?.name || '';
      const rel = d.relations
        .map((r) => `${name(r.from)} → ${name(r.to)}: ${r.label}${r.hidden ? ' [скрыта от игрока]' : ''}`)
        .filter((s) => !s.startsWith(' →'));
      if (rel.length) lines.push(`Связи: ${rel.join('; ')}`);
    }
    parts.push(`[ПЕРСОНАЖ]\n${lines.join('\n')}`);
  }

  // Квесты
  if (enabled.quests !== false && d.quests.length) {
    const list = d.quests.map((q) => `- [${q.done ? 'x' : ' '}] ${q.title}${q.text ? `: ${q.text}` : ''}${d.synergy.questDates && q.due ? ` (срок: ${q.due})` : ''}`);
    parts.push(`[КВЕСТЫ]\n${list.join('\n')}`);
  }

  // Таблицы случайных событий (с бюджетом: таблицы не должны вытеснять
  // историю из окна целиком, как это было с лорбуком до бюджетов)
  if (enabled.tables !== false && (d.tables || []).length) {
    const lines = [];
    let usedT = 0;
    let skippedT = 0;
    for (const t of d.tables) {
      const raw = `- ${t.name} (${t.notation}): ${(t.rows || []).map((r) => `${r.from}–${r.to} ${r.text}`).join('; ')}`;
      let line = raw;
      if (raw.length > 2400) {
        const cutAt = raw.lastIndexOf('; ', 2400);
        line = (cutAt > 100 ? raw.slice(0, cutAt) : raw.slice(0, 2400)) + '…';
      }
      const cost = estimateTokens(line);
      if (lines.length && usedT + cost > tablesBudget) {
        skippedT = d.tables.length - lines.length;
        break;
      }
      lines.push(line);
      usedT += cost;
    }
    if (lines.length) {
      parts.push(`[ТАБЛИЦЫ СЛУЧАЙНЫХ СОБЫТИЙ — бросай roll_table по имени таблицы, результат — канон]\n${lines.join('\n')}`
        + (skippedT ? `\n\n(ещё ${skippedT} таблиц не поместилось в контекст)` : ''));
    }
  }

  // Мир: время и погода
  if (enabled.world !== false && d.world.enabled && (d.world.date || d.world.time || d.world.weather)) {
    const hereNode = d.synergy.mapWeather ? d.map.nodes.find((n) => n.id === d.map.current) : null;
    const w = [d.world.date, hereNode?.time || d.world.time, hereNode?.weather || d.world.weather].filter(Boolean).join(' · ');
    parts.push(`[МИР] Сейчас: ${w}. Учитывай время суток и погоду в описаниях.`);
  }

  // Инвентарь (только если включён)
  if (enabled.inv !== false && !inventoryBlocked(d) && d.inventory.enabled && (d.inventory.items.length || d.inventory.money.enabled)) {
    const scope = d.synergy.charInventory ? d.inventory.items.filter((x) => (x.owner || '') === (d.activeCharacter || '')) : d.inventory.items;
    const lines = scope.map((it) => {
      const qty = Number(it.qty) || 1;
      const qtyText = qty > 1 ? ` ×${qty}` : '';
      let w = '';
      if (d.inventory.weight.enabled && it.weight) {
        const unit = Number(it.weight) || 0;
        w = qty > 1
          ? ` (${unit} кг за штуку, итого ${(unit * qty).toFixed(1)} кг)`
          : ` (${unit} кг)`;
      }
      const stats = (it.stats || []).map((s) => `${s.k}: ${s.v}`).join(', ');
      const tags = (it.tags || []).map((t) => t.name || t).filter(Boolean).join(', ');
      return `- ${it.name}${qtyText}${w}${it.text ? `: ${it.text}` : ''}${stats ? ` | ТТХ: ${stats}` : ''}${tags ? ` [теги: ${tags}]` : ''}`;
    });

    if (d.inventory.money.enabled) {
      const active = d.characters.find((c) => c.id === d.activeCharacter);
      const money = (d.synergy.charInventory && active) ? active.money : d.inventory.money;
      lines.push(`- Деньги: ${money?.name || d.inventory.money.name} — ${money?.amount || 0}`);
    }
    if (d.inventory.weight.enabled) {
      const total = scope.reduce((a, it) => a + (Number(it.weight) || 0) * (Number(it.qty) || 1), 0);
      const active = d.characters.find((c) => c.id === d.activeCharacter);
      const limit = (d.synergy.charInventory && active && active.weightLimit) ? active.weightLimit : d.inventory.weight.limit;
      lines.push(`- Общий вес: ${total.toFixed(1)} из ${limit} кг`);
    }
    if (SLOTS_ENABLED && d.inventory.slotsEnabled) {
      for (const slot of d.inventory.slots) {
        const inside = d.inventory.items.filter((it) => it.slot === slot.id);
        if (!inside.length) continue;
        const lim = [];
        if (slot.maxCount) lim.push(`до ${slot.maxCount} шт`);
        if (slot.maxWeight) lim.push(`до ${slot.maxWeight} кг`);
        lines.push(`- Слот «${slot.name}»${lim.length ? ` (${lim.join(', ')})` : ''}: ${inside.map((i) => i.name).join(', ')}`);
      }
    }

    parts.push(
      '[ИНВЕНТАРЬ ПЕРСОНАЖА]\n' +
      'Вес указан ЗА ОДНУ единицу (за штуку), не суммарный.\n' +
      'Деньги меняй только инструментом money_change (delta), не добавляй «монеты» предметом.\n' +
      lines.join('\n')
    );
  }

  // Карта мира
  if (enabled.map !== false && d.map.enabled && d.map.nodes.length) {
    const byId = new Map(d.map.nodes.map((n) => [n.id, n]));
    const here = byId.get(d.map.current);
    const neighbours = (id) => d.map.edges
      .filter((e) => e.from === id || e.to === id)
      .map((e) => byId.get(e.from === id ? e.to : e.from))
      .filter(Boolean)
      .map((n) => n.name);

    const shown = d.map.nodes.slice(0, 40).map((n) => {
      const links = neighbours(n.id);
      const mark = n.id === d.map.current ? ' ← персонаж здесь' : '';
      const notes = n.note ? ` — ${n.note}` : '';
      return `- ${n.name}${n.hidden ? ' [скрыта от игрока]' : ''}${mark}${links.length ? ` [пути: ${links.join(', ')}]` : ''}${notes}`;
    });

    parts.push(
      `[КАРТА МИРА]\nТекущая локация: ${here ? here.name : 'не задана'}\n` +
      `${shown.join('\n')}\n` +
      'Новые места добавляй через add_location, пути — link_locations, переход — move_to. Не телепортируй персонажа без пути.'
    );
  }

  if (d.concealEnabled) {
    parts.push(
      '[СКРЫТИЕ]\nСущности с пометкой [скрыто/скрыт/скрыта от игрока] не видны игроку в режиме погружения. ' +
      'Управляй видимостью инструментами hide_entity и reveal_entity (kind: location | character | relation). ' +
      'Прячь то, что герой ещё не должен знать, и открывай, когда тайна раскрывается. Текущий режим игрока: ' +
      (d.mode === 'immersion' ? 'погружение (правки только через тебя)' : 'редактирование (игрок видит всё)') + '.'
    );
  }

  if (d.combat && d.combat.enabled && d.combat.active && d.combat.list.length) {
    const rows = d.combat.list.map((p) => '- ' + p.name + ': инициатива ' + p.init + ', HP ' + p.hp + '/' + p.maxHp + (p.status ? ' (' + p.status + ')' : ''));
    const current = d.combat.list[d.combat.turn] || d.combat.list[0];
    parts.push('[БОЙ]\nРаунд ' + d.combat.round + ', ход: ' + (current ? current.name : '—') + '\n' + rows.join('\n') + '\nУчитывай порядок ходов и состояние участников.');
  }

  // Правила случайности
  parts.push(
    '[СЛУЧАЙНОСТЬ]\nБроски кубиков и случайный выбор делай ТОЛЬКО инструментами roll_dice и pick_random. ' +
    'Результат броска — канон, не переигрывай его.'
  );

  let text = parts.join('\n\n');
  let tokens = estimateTokens(text);
  // Разделы без собственных бюджетов (персонажи, квесты, инвентарь, карта, бой)
  // суммарно не должны вытеснять историю целиком: общий потолок контекста стола.
  // Порядок частей сохранён — режется хвост, служебные правила случайности
  // при этом могут попасть под обрезку, но это лучше, чем гарантированный 400.
  if (Number.isFinite(totalBudget) && totalBudget > 0 && tokens > totalBudget) {
    text = truncateToTokens(text, totalBudget) + '\n\n[…часть материалов стола не поместилась в контекст]';
    tokens = estimateTokens(text);
  }
  return { text, tokens, parts };
}

/* ------------------------------ права и журнал ------------------------------ */

export function snapshotArea(desk, area) {
  const d = normalizeDesk(desk);
  if (area === 'lore') return JSON.parse(JSON.stringify(d.lore.entries));
  if (area === 'inv') return JSON.parse(JSON.stringify({ items: d.inventory.items, money: d.inventory.money, slots: d.inventory.slots }));
  if (area === 'notes') return JSON.parse(JSON.stringify(d.notes));
  if (area === 'map') return JSON.parse(JSON.stringify({ nodes: d.map.nodes, edges: d.map.edges, current: d.map.current }));
  if (area === 'char') return JSON.parse(JSON.stringify({ characters: d.characters, activeCharacter: d.activeCharacter, relations: d.relations }));
  if (area === 'quests') return JSON.parse(JSON.stringify(d.quests));
  if (area === 'world') return JSON.parse(JSON.stringify(d.world));
  if (area === 'combat') return JSON.parse(JSON.stringify(d.combat));
  return null;
}

/** @returns {boolean} true, если область известная и откат применён */
export function restoreArea(desk, area, snapshot) {
  if (!desk || !snapshot || typeof snapshot !== 'object') return false;
  const clone = (v) => JSON.parse(JSON.stringify(v));
  // Снапшот мог прийти из импортированного журнала: id/имена/цвета в нём не
  // санитизированы, а дальше попадают в innerHTML. Поэтому восстановленную
  // область прогоняем через normalizeDesk, как и любой импорт, и берём
  // обратно только уже безопасные значения.
  const base = normalizeDesk(desk);
  const cand = { ...base };
  if (area === 'lore') cand.lore = { ...base.lore, entries: Array.isArray(snapshot) ? clone(snapshot) : [] };
  else if (area === 'inv') {
    cand.inventory = {
      ...base.inventory,
      items: Array.isArray(snapshot.items) ? clone(snapshot.items) : [],
      money: { ...base.inventory.money, ...(snapshot.money || {}) },
      slots: Array.isArray(snapshot.slots) ? clone(snapshot.slots) : base.inventory.slots,
    };
  }
  else if (area === 'notes') cand.notes = Array.isArray(snapshot) ? clone(snapshot) : [];
  else if (area === 'quests') cand.quests = Array.isArray(snapshot) ? clone(snapshot) : [];
  else if (area === 'combat') cand.combat = { ...base.combat, ...clone(snapshot) };
  else if (area === 'world') cand.world = { ...base.world, ...(clone(snapshot) || {}) };
  else if (area === 'char') {
    cand.characters = Array.isArray(snapshot.characters) ? clone(snapshot.characters) : [];
    cand.activeCharacter = snapshot.activeCharacter || null;
    // удаление персонажа вычищает его связи — откат должен вернуть и их
    if (Array.isArray(snapshot.relations)) cand.relations = clone(snapshot.relations);
  } else if (area === 'map') {
    cand.map = {
      ...base.map,
      nodes: Array.isArray(snapshot.nodes) ? clone(snapshot.nodes) : [],
      edges: Array.isArray(snapshot.edges) ? clone(snapshot.edges) : [],
      current: snapshot.current || null,
    };
  } else return false;

  const nd = normalizeDesk(cand);
  const put = (v) => clone(v);
  if (area === 'lore') desk.lore.entries = put(nd.lore.entries);
  else if (area === 'inv') {
    desk.inventory.items = put(nd.inventory.items);
    desk.inventory.money = put(nd.inventory.money);
    desk.inventory.slots = put(nd.inventory.slots);
  } else if (area === 'notes') desk.notes = put(nd.notes);
  else if (area === 'quests') desk.quests = put(nd.quests);
  else if (area === 'combat') desk.combat = put(nd.combat);
  else if (area === 'world') desk.world = put(nd.world);
  else if (area === 'char') {
    desk.characters = put(nd.characters);
    desk.activeCharacter = nd.activeCharacter;
    desk.relations = put(nd.relations);
  } else if (area === 'map') {
    desk.map.nodes = put(nd.map.nodes);
    desk.map.edges = put(nd.map.edges);
    desk.map.current = nd.map.current && nd.map.nodes.some((n) => n.id === nd.map.current) ? nd.map.current : null;
  }
  return true;
}

export function pushJournal(desk, { area, summary, snapshot }) {
  desk.journal.unshift({ id: uid(), ts: Date.now(), area, summary, snapshot, undone: false });
  if (desk.journal.length > 40) desk.journal.length = 40;
}

/* ---------------------------- инструменты модели ---------------------------- */

const SCHEMAS = {
  hide_entity: {
    type: 'function',
    function: {
      name: 'hide_entity',
      description: 'Скрыть от игрока локацию, персонажа или связь. Используй, когда факт должен оставаться тайной.',
      parameters: { type: 'object', properties: {
        kind: { type: 'string', enum: ['location', 'character', 'relation'] },
        name: { type: 'string', description: 'Название локации или имя персонажа' },
        from: { type: 'string' }, to: { type: 'string' },
      }, required: ['kind'] },
    },
  },
  reveal_entity: {
    type: 'function',
    function: {
      name: 'reveal_entity',
      description: 'Открыть игроку ранее скрытую локацию, персонажа или связь.',
      parameters: { type: 'object', properties: {
        kind: { type: 'string', enum: ['location', 'character', 'relation'] },
        name: { type: 'string' },
        from: { type: 'string' }, to: { type: 'string' },
      }, required: ['kind'] },
    },
  },

  lore_delete: {
    type: 'function',
    function: {
      name: 'lore_delete',
      description: 'Удалить запись лорбука по названию. Используй, когда факт устарел или ошибочен.',
      parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    },
  },
  note_delete: {
    type: 'function',
    function: {
      name: 'note_delete',
      description: 'Удалить авторскую записку по заголовку.',
      parameters: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
    },
  },
  inv_delete: {
    type: 'function',
    function: {
      name: 'inv_delete',
      description: 'Удалить предмет из инвентаря по названию.',
      parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    },
  },
  quest_delete: {
    type: 'function',
    function: {
      name: 'quest_delete',
      description: 'Удалить квест по названию.',
      parameters: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
    },
  },
  character_delete: {
    type: 'function',
    function: {
      name: 'character_delete',
      description: 'Удалить персонажа по имени.',
      parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    },
  },
  location_delete: {
    type: 'function',
    function: {
      name: 'location_delete',
      description: 'Удалить локацию с карты по названию (вместе с её путями).',
      parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    },
  },
  relation_add: {
    type: 'function',
    function: {
      name: 'relation_add',
      description: 'Добавить связь между двумя существующими персонажами по именам. Не дублируй связь в обратном направлении.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Имя первого персонажа' },
          to: { type: 'string', description: 'Имя второго персонажа' },
          label: { type: 'string', description: 'Характер связи, например «союзники»' },
        },
        required: ['from', 'to'],
      },
    },
  },
  relation_delete: {
    type: 'function',
    function: {
      name: 'relation_delete',
      description: 'Удалить связь между персонажами.',
      parameters: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] },
    },
  },

  roll_dice: {
    type: 'function',
    function: {
      name: 'roll_dice',
      description: 'Бросить кубики. Используй для проверок, атак, случайных исходов. Формат: d20, 2d6+3, 1d100.',
      parameters: {
        type: 'object',
        properties: {
          notation: { type: 'string', description: 'Формула броска, например 2d6+3' },
          reason: { type: 'string', description: 'Короткое пояснение, зачем бросок' },
        },
        required: ['notation'],
      },
    },
  },
  pick_random: {
    type: 'function',
    function: {
      name: 'pick_random',
      description: 'Случайно выбрать один вариант из списка. Используй, когда нужен непредвзятый выбор.',
      parameters: {
        type: 'object',
        properties: {
          options: { type: 'array', items: { type: 'string' }, description: 'Варианты выбора' },
          reason: { type: 'string' },
        },
        required: ['options'],
      },
    },
  },
  roll_table: {
    type: 'function',
    function: {
      name: 'roll_table',
      description: 'Бросить по таблице случайных событий автора (погода, случайные встречи, повороты сюжета). Результат — канон, не переигрывай его.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Название таблицы из списка в контексте' },
        },
        required: ['name'],
      },
    },
  },
  add_lore: {
    type: 'function',
    function: {
      name: 'add_lore',
      description: 'Добавить или обновить запись в лорбуке (канон мира).',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Название записи' },
          text: { type: 'string', description: 'Описание' },
          category: { type: 'string', description: 'персонаж, место, фракция, предмет, правило или событие' },
          tags: { type: 'string', description: 'Теги через запятую' },
        },
        required: ['name', 'text'],
      },
    },
  },
  add_note: {
    type: 'function',
    function: {
      name: 'add_note',
      description: 'Добавить записку автора (пожелание к стилю или сюжету).',
      parameters: {
        type: 'object',
        properties: { title: { type: 'string' }, text: { type: 'string' } },
        required: ['title', 'text'],
      },
    },
  },
  inv_change: {
    type: 'function',
    function: {
      name: 'inv_change',
      description: 'Изменить инвентарь: добавить, обновить или убрать предмет. Для денег используй money_change, а не предмет «монеты».',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'update', 'remove'] },
          name: { type: 'string' },
          qty: { type: 'number', description: 'Количество (по умолчанию 1)' },
          text: { type: 'string', description: 'Обычное описание предмета' },
          weight: { type: 'number', description: 'Вес ОДНОЙ единицы (за штуку), не сумма по всем' },
          stats: { type: 'object', description: 'ТТХ: произвольные пары ключ-значение, например {"урон":"2d6","редкость":"редкий"}' },
          slot: { type: 'string', description: 'Название слота' },
          tags: { type: 'array', items: { type: 'string' }, description: 'Теги предмета' },
        },
        required: ['action', 'name'],
      },
    },
  },
  money_change: {
    type: 'function',
    function: {
      name: 'money_change',
      description: 'Изменить баланс денег персонажа на delta (отрицательная — трата). Баланс не может уйти в минус: если денег не хватает, операция отклоняется.',
      parameters: {
        type: 'object',
        properties: {
          delta: { type: 'number', description: 'На сколько изменить баланс: -15 — потратить, +30 — получить' },
          reason: { type: 'string', description: 'За что: ночлег, награда, взятка' },
        },
        required: ['delta'],
      },
    },
  },
  add_location: {
    type: 'function',
    function: {
      name: 'add_location',
      description: 'Добавить локацию на карту мира (или обновить существующую).',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          text: { type: 'string', description: 'Описание локации' },
          note: { type: 'string', description: 'Что или кто здесь находится' },
        },
        required: ['name'],
      },
    },
  },
  link_locations: {
    type: 'function',
    function: {
      name: 'link_locations',
      description: 'Создать путь между двумя локациями.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Название локации-начала' },
          to: { type: 'string', description: 'Название локации-конца' },
          label: { type: 'string', description: 'Чем соединены: дорога, дверь, портал' },
        },
        required: ['from', 'to'],
      },
    },
  },
  move_to: {
    type: 'function',
    function: {
      name: 'move_to',
      description: 'Переместить персонажа в локацию по её названию.',
      parameters: {
        type: 'object',
        properties: { node: { type: 'string', description: 'Название локации' } },
        required: ['node'],
      },
    },
  },
  add_slot: {
    type: 'function',
    function: {
      name: 'add_slot',
      description: 'Добавить новый слот инвентаря (например «седельные сумки») с лимитами.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          maxCount: { type: 'number', description: 'Максимум предметов, 0 — без лимита' },
          maxWeight: { type: 'number', description: 'Максимум кг, 0 — без лимита' },
        },
        required: ['name'],
      },
    },
  },
  weight_limit: {
    type: 'function',
    function: {
      name: 'weight_limit',
      description: 'Изменить максимальный переносимый вес персонажа.',
      parameters: {
        type: 'object',
        properties: { limit: { type: 'number', description: 'Новый лимит в кг' } },
        required: ['limit'],
      },
    },
  },
  quest_add: {
    type: 'function',
    function: {
      name: 'quest_add',
      description: 'Добавить квест или цель в журнал заданий.',
      parameters: {
        type: 'object',
        properties: { title: { type: 'string' }, text: { type: 'string' }, due: { type: 'string', description: 'Срок в свободной форме, если задан (дату сверяет синергия «Квесты со сроком»)' } },
        required: ['title'],
      },
    },
  },
  quest_done: {
    type: 'function',
    function: {
      name: 'quest_done',
      description: 'Отметить квест выполненным по названию.',
      parameters: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
    },
  },
  world_set: {
    type: 'function',
    function: {
      name: 'world_set',
      description: 'Установить дату, время суток или погоду в мире.',
      parameters: {
        type: 'object',
        properties: { date: { type: 'string' }, time: { type: 'string' }, weather: { type: 'string' } },
        required: [],
      },
    },
  },
  character_add: {
    type: 'function',
    function: {
      name: 'character_add',
      description: 'Добавить нового персонажа в историю (герой, NPC, спутник).',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          stats: { type: 'object', description: 'Характеристики: {"Сила":"7","Раса":"эльф"}' },
        },
        required: ['name'],
      },
    },
  },
  character_update: {
    type: 'function',
    function: {
      name: 'character_update',
      description: 'Обновить существующего персонажа по имени: описание или характеристики.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          stats: { type: 'object' },
        },
        required: ['name'],
      },
    },
  },
};

/** Набор инструментов с учётом прав: при 'manual' запись недоступна. */
export function toolDefinitions(desk, { assistant = false, enabled = {} } = {}) {
  const d = asIsDesk(desk);
  const on = (key) => enabled[key] !== false;
  const tools = [];
  const perms = assistant ? { ...d.perms, ...(d.assistant.perms || {}) } : d.perms;

  if (on('dice')) tools.push(SCHEMAS.roll_dice, SCHEMAS.pick_random);
  if (on('tables') && (d.tables || []).length) tools.push(SCHEMAS.roll_table);
  if (on('lore') && perms.lore !== 'manual') tools.push(SCHEMAS.add_lore);
  if (on('notes') && perms.notes !== 'manual') tools.push(SCHEMAS.add_note);

  if (on('inv') && d.inventory.enabled && !inventoryBlocked(d) && perms.inv !== 'manual') {
    tools.push(SCHEMAS.inv_change);
    if (d.inventory.money.enabled) tools.push(SCHEMAS.money_change);
    if (SLOTS_ENABLED && d.inventory.slotsEnabled) tools.push(SCHEMAS.add_slot);
    if (d.inventory.weight.enabled) tools.push(SCHEMAS.weight_limit);
  }

  if (on('map') && d.map.enabled && d.map.move !== 'manual') {
    const mode = d.map.move || 'ask';
    if (mode !== 'move') tools.push(SCHEMAS.add_location, SCHEMAS.link_locations);
    tools.push(SCHEMAS.move_to);
  }

  if (on('character') && perms.char !== 'manual') {
    tools.push(SCHEMAS.character_add, SCHEMAS.character_update, SCHEMAS.relation_add);
  }

  if (on('quests') && perms.quests !== 'manual') {
    tools.push(SCHEMAS.quest_add, SCHEMAS.quest_done);
  }

  if (on('world') && d.world.enabled && perms.world !== 'manual') {
    tools.push(SCHEMAS.world_set);
  }


  if (on('lore') && perms.lore !== 'manual') tools.push(SCHEMAS.lore_delete);
  if (on('notes') && perms.notes !== 'manual') tools.push(SCHEMAS.note_delete);
  if (on('inv') && d.inventory.enabled && !inventoryBlocked(d) && perms.inv !== 'manual') tools.push(SCHEMAS.inv_delete);
  if (on('quests') && perms.quests !== 'manual') tools.push(SCHEMAS.quest_delete);
  if (on('character') && perms.char !== 'manual') tools.push(SCHEMAS.character_delete, SCHEMAS.relation_delete);
  if (on('map') && d.map.enabled && (d.map.move || 'ask') !== 'manual') tools.push(SCHEMAS.location_delete);


  if (d.concealEnabled && perms.conceal !== 'manual') tools.push(SCHEMAS.hide_entity, SCHEMAS.reveal_entity);

  return tools;
}

function findLore(desk, name) {
  const key = String(name || '').trim().toLowerCase();
  return desk.lore.entries.find((e) => String(e.name || '').trim().toLowerCase() === key);
}

function findCharacter(desk, name) {
  const key = typeof name === 'string' ? name.trim().toLowerCase() : '';
  return key && desk.characters.find((c) => String(c.name || '').trim().toLowerCase() === key);
}

function connects(r, a, b) {
  return (r.from === a.id && r.to === b.id) || (r.from === b.id && r.to === a.id);
}

function slotIdByName(desk, name) {
  const key = String(name || '').trim().toLowerCase();
  if (!key) return '';
  const slot = desk.inventory.slots.find((s) => s.name.toLowerCase() === key);
  return slot ? slot.id : '';
}

// null — общий инвентарь, '' — предметы без владельца в раздельном режиме.
function inventoryOwner(d) {
  return d.synergy?.charInventory ? (d.activeCharacter || '') : null;
}

/**
 * Разбор карточки персонажа SillyTavern: PNG (чанки tEXt/iTXt с ключами
 * «chara»/«ccv3», base64-JSON) или «голый» JSON. Возвращает карточку или null.
 */
export function parseCharacterCard(input) {
  try {
    const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (!buf.length) return null;
    // карточка с аватаром в разумных пределах; гигантский файл повесит вкладку байт-в-байт сборкой строк
    if (buf.length > 16 * 1024 * 1024) return null;
    if (buf[0] === 0x7b) { // '{' — JSON-файл
      return normalizeCard(JSON.parse(new TextDecoder().decode(buf)));
    }
    if (!(buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)) return null;
    const byteStr = (bytes) => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return s; };
    let rawChara = null;
    let rawCcv3 = null;
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let off = 8;
    while (off + 12 <= buf.length) {
      const len = view.getUint32(off);
      const type = byteStr(buf.subarray(off + 4, off + 8));
      const dataStart = off + 8;
      const dataEnd = dataStart + len;
      if (dataEnd + 4 > buf.length) break;
      if (type === 'tEXt') {
        const data = buf.subarray(dataStart, dataEnd);
        const zero = data.indexOf(0);
        if (zero > 0) {
          const keyword = byteStr(data.subarray(0, zero));
          const text = byteStr(data.subarray(zero + 1));
          if (keyword === 'chara') rawChara = text;
          else if (keyword === 'ccv3') rawCcv3 = text;
        }
      } else if (type === 'iTXt') {
        const parsed = parseITXt(buf.subarray(dataStart, dataEnd));
        if (parsed) {
          if (parsed.keyword === 'chara') rawChara = parsed.text;
          else if (parsed.keyword === 'ccv3') rawCcv3 = parsed.text;
        }
      }
      if (type === 'IEND') break;
      off = dataEnd + 4;
    }
    const raw = rawCcv3 || rawChara;
    if (!raw) return null;
    const bin = atob(raw.replace(/\s+/g, ''));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return normalizeCard(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return null;
  }
}

function parseITXt(data) {
  // keyword\0, флаг сжатия, метод сжатия, язык\0, перевод\0, текст (UTF-8)
  let i = data.indexOf(0);
  if (i <= 0) return null;
  const keyword = new TextDecoder().decode(data.subarray(0, i));
  i++;
  const compressed = data[i];
  i += 2;
  if (compressed) return null;
  let j = data.indexOf(0, i);
  if (j < 0) return null;
  i = j + 1;
  j = data.indexOf(0, i);
  if (j < 0) return null;
  i = j + 1;
  return { keyword, text: new TextDecoder().decode(data.subarray(i)) };
}

function normalizeCard(json) {
  if (!json || typeof json !== 'object') return null;
  const d = (json.data && typeof json.data === 'object') ? json.data : json;
  const str = (v) => (typeof v === 'string' ? v : '');
  const name = str(d.name).trim();
  if (!name) return null;
  const book = (d.character_book && typeof d.character_book === 'object') ? d.character_book : null;
  const bookEntries = book && Array.isArray(book.entries) ? book.entries : [];
  return {
    name,
    description: str(d.description),
    personality: str(d.personality),
    scenario: str(d.scenario),
    first_mes: str(d.first_mes || d.firstMsg),
    mes_example: str(d.mes_example),
    system_prompt: str(d.system_prompt),
    post_history_instructions: str(d.post_history_instructions),
    creator: str(d.creator),
    tags: Array.isArray(d.tags) ? d.tags.map(String).slice(0, 20) : [],
    lore: bookEntries.slice(0, 50).map((e) => {
      const keys = Array.isArray(e.keys) ? e.keys.map(String) : (e.key ? [String(e.key)] : []);
      return {
        name: str(e.name).trim() || keys[0] || 'Запись карточки',
        text: str(e.content).slice(0, 4000),
        tags: keys.join(', '),
      };
    }).filter((e) => e.text),
  };
}

/** Приведение карточки к персонажу стола и записям лорбука. */
export function characterFromCard(card) {
  const cap = (s, n) => String(s || '').trim().slice(0, n);
  const parts = [];
  if (card.description) parts.push(cap(card.description, 2500));
  if (card.personality) parts.push('Характер: ' + cap(card.personality, 1200));
  if (card.scenario) parts.push('Сценарий: ' + cap(card.scenario, 1200));
  if (card.system_prompt) parts.push('Инструкции: ' + cap(card.system_prompt, 1200));
  const greeting = cap(card.first_mes, 600);
  if (greeting) parts.push('Первая реплика (пример голоса): ' + greeting);
  return {
    name: card.name,
    description: parts.join('\n\n').slice(0, 6000),
    lore: card.lore || [],
  };
}

/** Чистое применение операции к столу (без журнала и подтверждений). */
export function applyOp(desk, op) {
  const d = desk;

  if (op.kind === 'add_lore') {
    const { name, text, category = '', tags = '' } = op.args;
    const existing = findLore(d, name);
    if (existing) {
      existing.text = text;
      if (category) existing.category = category;
      if (tags) existing.tags = tags;
      existing.updatedAt = Date.now();
      return { ok: true, area: 'lore', summary: `Лорбук: обновлена запись «${name}»`, data: existing };
    }
    const entry = {
      id: uid(), name: String(name).trim(), text: String(text || ''), category, tags: String(tags || ''),
      hidden: false, pinned: false, updatedAt: Date.now(),
    };
    d.lore.entries.push(entry);
    return { ok: true, area: 'lore', summary: `Лорбук: добавлена запись «${name}»`, data: entry };
  }

  if (op.kind === 'add_note') {
    const note = { id: uid(), title: String(op.args.title || 'Без названия'), text: String(op.args.text || ''), pinned: false, updatedAt: Date.now() };
    d.notes.push(note);
    return { ok: true, area: 'notes', summary: `Записки: добавлена «${note.title}»`, data: note };
  }

  if (op.kind === 'money_change') {
    if (inventoryBlocked(d)) return { ok: false, error: 'У этого персонажа инвентарь отключён.' };
    const inv = d.inventory;
    if (!inv.money.enabled) return { ok: false, error: 'Система денег выключена.' };
    const delta = Number(op.args.delta);
    if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 1e12) return { ok: false, error: 'Нужна ненулевая сумма delta.' };
    const active = d.synergy.charInventory ? d.characters.find((c) => c.id === d.activeCharacter) : null;
    const holder = active ? (active.money = active.money || { name: 'золото', amount: 0 }) : inv.money;
    const cur = Number(holder.amount) || 0;
    const next = cur + delta;
    if (next < 0) return { ok: false, error: 'Недостаточно денег: ' + cur + ', нужно ' + Math.abs(delta) + '.' };
    holder.amount = next;
    return { ok: true, area: 'inv', summary: 'Деньги' + (active ? ' ' + active.name : '') + ': ' + (delta > 0 ? '+' : '') + delta + ' → ' + next, data: { amount: next } };
  }

  if (op.kind === 'weight_limit') {
    if (inventoryBlocked(d)) return { ok: false, error: 'У этого персонажа инвентарь отключён.' };
    if (!d.inventory.weight.enabled) return { ok: false, error: 'Система веса выключена.' };
    const limit = Number(op.args.limit);
    if (!Number.isFinite(limit) || limit <= 0) return { ok: false, error: 'Лимит должен быть больше нуля.' };
    const active = d.synergy.charInventory ? d.characters.find((c) => c.id === d.activeCharacter) : null;
    if (active) { active.weightLimit = limit; return { ok: true, area: 'inv', summary: 'Лимит веса ' + active.name + ': ' + limit + ' кг' }; }
    d.inventory.weight.limit = limit;
    return { ok: true, area: 'inv', summary: 'Лимит веса: ' + limit + ' кг' };
  }

  if (op.kind === 'add_location') {
    const name = String(op.args.name || '').trim();
    if (!name) return { ok: false, error: 'Нужно название локации.' };
    const existing = d.map.nodes.find((n) => n.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      if (op.args.text) existing.text = String(op.args.text);
      if (op.args.note) existing.note = String(op.args.note);
      return { ok: true, area: 'map', summary: 'Карта: обновлена «' + name + '»', data: existing };
    }
    const node = { id: uid(), name, text: String(op.args.text || ''), note: String(op.args.note || ''), createdAt: Date.now(), seen: false };
    d.map.nodes.push(node);
    if (!d.map.current) d.map.current = node.id;
    return { ok: true, area: 'map', summary: 'Карта: добавлена «' + name + '»', data: node };
  }

  if (op.kind === 'link_locations') {
    const find = (n) => d.map.nodes.find((x) => x.name.toLowerCase() === String(n || '').trim().toLowerCase());
    const a = find(op.args.from);
    const b = find(op.args.to);
    if (!a || !b) return { ok: false, error: 'Одна из локаций не найдена.' };
    if (a.id === b.id) return { ok: false, error: 'Нельзя связать локацию с самой собой.' };
    const exists = d.map.edges.some((e) => (e.from === a.id && e.to === b.id) || (e.from === b.id && e.to === a.id));
    if (exists) return { ok: true, area: 'map', summary: 'Карта: путь уже есть' };
    const edge = { id: uid(), from: a.id, to: b.id, label: String(op.args.label || '') };
    d.map.edges.push(edge);
    return { ok: true, area: 'map', summary: 'Карта: путь «' + a.name + '» ↔ «' + b.name + '»', data: edge };
  }

  if (op.kind === 'move_to') {
    const name = String(op.args.node || '').trim().toLowerCase();
    const node = d.map.nodes.find((n) => n.name.toLowerCase() === name);
    if (!node) return { ok: false, error: 'Локация «' + op.args.node + '» не найдена.' };
    d.map.current = node.id;
    node.seen = true;
    return { ok: true, area: 'map', summary: 'Переход: «' + node.name + '»', data: node };
  }

  if (op.kind === 'add_slot') {
    if (!SLOTS_ENABLED) return { ok: false, error: 'Система слотов временно отключена.' };
    const name = String(op.args.name || '').trim();
    if (!name) return { ok: false, error: 'Нужно название слота.' };
    if (d.inventory.slots.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
      return { ok: false, error: 'Слот «' + name + '» уже есть.' };
    }
    const slot = { id: uid(), name, maxCount: Number(op.args.maxCount) || 0, maxWeight: Number(op.args.maxWeight) || 0 };
    d.inventory.slots.push(slot);
    return { ok: true, area: 'inv', summary: 'Инвентарь: новый слот «' + name + '»', data: slot };
  }


  if (op.kind === 'lore_delete') {
    const key = String(op.args.name || '').trim().toLowerCase();
    const before = d.lore.entries.length;
    d.lore.entries = d.lore.entries.filter((e) => String(e.name || '').toLowerCase() !== key);
    if (d.lore.entries.length === before) return { ok: false, error: 'Запись «' + op.args.name + '» не найдена.' };
    return { ok: true, area: 'lore', summary: 'Лорбук: удалено «' + op.args.name + '»' };
  }

  if (op.kind === 'note_delete') {
    const key = String(op.args.title || '').trim().toLowerCase();
    const before = d.notes.length;
    d.notes = d.notes.filter((n) => String(n.title || '').toLowerCase() !== key);
    if (d.notes.length === before) return { ok: false, error: 'Записка не найдена.' };
    return { ok: true, area: 'notes', summary: 'Записка удалена: ' + op.args.title };
  }

  if (op.kind === 'quest_delete') {
    const key = String(op.args.title || '').trim().toLowerCase();
    const before = d.quests.length;
    d.quests = d.quests.filter((q) => String(q.title || '').toLowerCase() !== key);
    if (d.quests.length === before) return { ok: false, error: 'Квест не найден.' };
    return { ok: true, area: 'quests', summary: 'Квест удалён: ' + op.args.title };
  }

  if (op.kind === 'character_delete') {
    const key = String(op.args.name || '').trim().toLowerCase();
    const ch = d.characters.find((c) => String(c.name || '').toLowerCase() === key);
    if (!ch) return { ok: false, error: 'Персонаж не найден.' };
    d.characters = d.characters.filter((c) => c.id !== ch.id);
    if (d.activeCharacter === ch.id) d.activeCharacter = d.characters[0]?.id || null;
    d.relations = d.relations.filter((r) => r.from !== ch.id && r.to !== ch.id);
    return { ok: true, area: 'char', summary: 'Персонаж удалён: ' + ch.name };
  }

  if (op.kind === 'location_delete') {
    const key = String(op.args.name || '').trim().toLowerCase();
    const node = d.map.nodes.find((n) => String(n.name || '').toLowerCase() === key);
    if (!node) return { ok: false, error: 'Локация не найдена.' };
    d.map.nodes = d.map.nodes.filter((n) => n.id !== node.id);
    d.map.edges = d.map.edges.filter((e) => e.from !== node.id && e.to !== node.id);
    if (d.map.current === node.id) d.map.current = d.map.nodes[0]?.id || null;
    return { ok: true, area: 'map', summary: 'Локация удалена: ' + node.name };
  }

  if (op.kind === 'relation_add' || op.kind === 'relation_delete') {
    const a = findCharacter(d, op.args?.from);
    const b = findCharacter(d, op.args?.to);
    if (!a || !b) return { ok: false, error: 'Персонаж не найден.' };
    if (op.kind === 'relation_add') {
      if (a.id === b.id) return { ok: false, error: 'Нельзя связать персонажа с самим собой.' };
      if (d.relations.some((r) => connects(r, a, b))) return { ok: false, error: 'Связь уже существует.' };
      const { label = '' } = op.args;
      if (typeof label !== 'string') return { ok: false, error: 'Описание связи должно быть строкой.' };
      const relation = { id: uid(), from: a.id, to: b.id, label: label.trim() };
      d.relations.push(relation);
      const summary = `Связь добавлена: ${a.name} → ${b.name}${relation.label ? ': ' + relation.label : ''}`;
      return { ok: true, area: 'char', summary, data: relation };
    }
    const before = d.relations.length;
    d.relations = d.relations.filter((r) => !connects(r, a, b));
    if (d.relations.length === before) return { ok: false, error: 'Связь не найдена.' };
    return { ok: true, area: 'char', summary: 'Связь удалена: ' + a.name + ' — ' + b.name };
  }


  if (op.kind === 'hide_entity' || op.kind === 'reveal_entity') {
    const hide = op.kind === 'hide_entity';
    const kind = String(op.args.kind || '');
    const nm = String(op.args.name || '').trim().toLowerCase();
    if (kind === 'location') {
      const node = d.map.nodes.find((n) => String(n.name || '').toLowerCase() === nm);
      if (!node) return { ok: false, error: 'Локация не найдена.' };
      node.hidden = hide;
      return { ok: true, area: 'map', summary: (hide ? 'Скрыта' : 'Открыта') + ' локация: ' + node.name };
    }
    if (kind === 'character') {
      const ch = d.characters.find((c) => String(c.name || '').toLowerCase() === nm);
      if (!ch) return { ok: false, error: 'Персонаж не найден.' };
      ch.hidden = hide;
      return { ok: true, area: 'char', summary: (hide ? 'Скрыт' : 'Открыт') + ' персонаж: ' + ch.name };
    }
    if (kind === 'relation') {
      const a = findCharacter(d, op.args.from);
      const b = findCharacter(d, op.args.to);
      if (!a || !b) return { ok: false, error: 'Персонаж не найден.' };
      const rel = d.relations.find((r) => connects(r, a, b));
      if (!rel) return { ok: false, error: 'Связь не найдена.' };
      rel.hidden = hide;
      return { ok: true, area: 'char', summary: (hide ? 'Скрыта' : 'Открыта') + ' связь: ' + a.name + ' — ' + b.name };
    }
    return { ok: false, error: 'Неизвестный тип сущности.' };
  }

  if (op.kind === 'quest_add') {
    const title = String(op.args.title || '').trim();
    if (!title) return { ok: false, error: 'Нужно название квеста.' };
    const q = { id: uid(), title, text: String(op.args.text || ''), due: String(op.args.due || ''), done: false, ts: Date.now() };
    d.quests.push(q);
    return { ok: true, area: 'quests', summary: `Квест: ${title}`, data: q };
  }

  if (op.kind === 'quest_done') {
    const key = String(op.args.title || '').trim().toLowerCase();
    const q = d.quests.find((x) => x.title.toLowerCase() === key);
    if (!q) return { ok: false, error: `Квест «${op.args.title}» не найден.` };
    q.done = true;
    return { ok: true, area: 'quests', summary: `Квест выполнен: ${q.title}` };
  }

  if (op.kind === 'world_set') {
    if (op.args.date !== undefined) d.world.date = String(op.args.date);
    if (op.args.time !== undefined) d.world.time = String(op.args.time);
    if (op.args.weather !== undefined) d.world.weather = String(op.args.weather);
    return { ok: true, area: 'world', summary: 'Мир: обновлено время/погода' };
  }

  if (op.kind === 'character_add') {
    const name = String(op.args.name || '').trim();
    if (!name) return { ok: false, error: 'Нужно имя персонажа.' };
    if (d.characters.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
      return { ok: false, error: `Персонаж «${name}» уже есть в истории.` };
    }
    const ch = { id: uid(), name, description: String(op.args.description || ''), stats: statsArray(op.args.stats), abilities: [] };
    d.characters.push(ch);
    if (!d.activeCharacter) d.activeCharacter = ch.id;
    return { ok: true, area: 'char', summary: `Персонаж: добавлен «${name}»`, data: ch };
  }

  if (op.kind === 'character_update') {
    const key = String(op.args.name || '').trim().toLowerCase();
    const ch = d.characters.find((c) => c.name.toLowerCase() === key);
    if (!ch) return { ok: false, error: `Персонаж «${op.args.name}» не найден.` };
    if (op.args.description !== undefined) ch.description = String(op.args.description);
    if (op.args.stats !== undefined) ch.stats = statsArray(op.args.stats);
    return { ok: true, area: 'char', summary: `Персонаж: обновлён «${ch.name}»`, data: ch };
  }

  if (op.kind === 'inv_change' || op.kind === 'inv_delete') {
    // При подтверждении app.js передаёт сам объект p.args. Владелец берётся
    // только из записи очереди, а не из произвольных аргументов модели.
    const pending = d.pending?.find((p) => p.kind === op.kind && p.args === op.args);
    const activeOwner = inventoryOwner(d);
    const owner = pending?.inventoryOwner === undefined ? activeOwner : pending.inventoryOwner;
    if ((owner === null) !== (activeOwner === null)) {
      return { ok: false, error: 'Режим инвентаря изменился. Повторите операцию.' };
    }
    if (owner !== null) {
      const character = d.characters.find((c) => c.id === owner);
      if (!character && (owner || d.activeCharacter)) return { ok: false, error: 'Владелец предмета не найден.' };
      if (character?.invEnabled === false) return { ok: false, error: 'У этого персонажа инвентарь отключён.' };
    }
    const name = String(op.args?.name || '').trim();
    if (!name) return { ok: false, error: 'Нужно название предмета (name).' };
    const key = name.toLowerCase();
    const inScope = (it) => owner === null || (it.owner || '') === owner;
    if (op.kind === 'inv_delete') {
      const remaining = d.inventory.items.filter((it) => !inScope(it) || String(it.name || '').toLowerCase() !== key);
      if (remaining.length === d.inventory.items.length) return { ok: false, error: 'Предмет не найден.' };
      d.inventory.items = remaining;
      return { ok: true, area: 'inv', summary: `Инвентарь: удалён «${name}»` };
    }
    const action = String(op.args.action || '').trim();
    const item = d.inventory.items.find((it) => inScope(it) && String(it.name || '').trim().toLowerCase() === key);
    if (!item && (action === 'remove' || action === 'update')) return { ok: false, error: `Предмет «${name}» не найден.` };
    if (action === 'remove') {
      d.inventory.items = d.inventory.items.filter((x) => x !== item);
      return { ok: true, area: 'inv', summary: `Инвентарь: убран «${name}»`, data: null };
    }
    if (action === 'update') {
      if (op.args.qty !== undefined) { const qn = Number(op.args.qty); item.qty = Number.isFinite(qn) && qn > 0 ? Math.min(qn, 1e6) : 0; }
      if (op.args.text !== undefined) item.text = String(op.args.text);
      if (op.args.weight !== undefined) { const wn = Number(op.args.weight); item.weight = Number.isFinite(wn) && wn > 0 ? Math.min(wn, 1e6) : 0; }
      if (op.args.stats !== undefined) item.stats = statsArray(op.args.stats);
      if (op.args.tags !== undefined) item.tags = tagsArray(op.args.tags);
      if (op.args.slot !== undefined) item.slot = slotIdByName(d, op.args.slot);
      item.updatedAt = Date.now();
      return { ok: true, area: 'inv', summary: `Инвентарь: изменён «${name}»`, data: item };
    }
    // add
    if (item) {
      const addN = Number(op.args.qty);
      const addQty = Number.isFinite(addN) ? addN : 1;
      item.qty = Math.max(0, Math.min(1e6, (Number(item.qty) || 1) + addQty));
      if (op.args.tags !== undefined) item.tags = tagsArray(op.args.tags);
      item.updatedAt = Date.now();
      return { ok: true, area: 'inv', summary: `Инвентарь: «${name}» ×${item.qty}`, data: item };
    }
    const created = {
      id: uid(), name,
      qty: (Number.isFinite(Number(op.args.qty)) && Number(op.args.qty) > 0) ? Math.min(Number(op.args.qty), 1e6) : 1,
      text: String(op.args.text || ''),
      weight: (Number.isFinite(Number(op.args.weight)) && Number(op.args.weight) > 0) ? Math.min(Number(op.args.weight), 1e6) : 0,
      stats: statsArray(op.args.stats), tags: tagsArray(op.args.tags),
      owner: owner ?? '',
      slot: slotIdByName(d, op.args.slot), updatedAt: Date.now(),
    };
    d.inventory.items.push(created);
    return { ok: true, area: 'inv', summary: `Инвентарь: добавлен «${name}»`, data: created };
  }

  return { ok: false, error: 'Неизвестная операция.' };
}

/** Ожидающая подтверждения правка (режим «спрашивать»). */
export function queuePending(desk, op) {
  const d = desk;
  const item = { id: uid(), ts: Date.now(), kind: op.kind, args: op.args, summary: describeOp(op) };
  if (op.kind === 'inv_change' || op.kind === 'inv_delete') {
    item.args = { ...op.args };
    item.inventoryOwner = inventoryOwner(d);
    const owner = d.characters.find((c) => c.id === item.inventoryOwner);
    if (owner) item.summary += ` (${owner.name})`;
  }
  d.pending.push(item);
  return item;
}

export function describeOp(op) {
  const a = op.args || {};
  switch (op.kind) {
    case 'add_lore': return `Лорбук: ${a.name || '—'}`;
    case 'lore_delete': return `Лорбук: удалить «${a.name || '—'}»`;
    case 'add_note': return `Записки: ${a.title || '—'}`;
    case 'note_delete': return `Записки: удалить «${a.title || '—'}»`;
    case 'money_change': return `Деньги: ${Number(a.delta) > 0 ? '+' : ''}${a.delta}`;
    case 'weight_limit': return `Лимит веса: ${a.limit} кг`;
    case 'inv_change': {
      const map = { add: 'добавить', update: 'изменить', remove: 'убрать' };
      return `Инвентарь: ${map[a.action] || a.action || 'правка'} «${a.name || '—'}»`;
    }
    case 'inv_delete': return `Инвентарь: удалить «${a.name || '—'}»`;
    case 'add_location': return `Карта: ${a.name || '—'}`;
    case 'link_locations': return `Карта: путь ${a.from || '?'} → ${a.to || '?'}`;
    case 'move_to': return `Карта: переход в «${a.node || '—'}»`;
    case 'location_delete': return `Карта: удалить «${a.name || '—'}»`;
    case 'character_add': return `Персонаж: ${a.name || '—'}`;
    case 'character_update': return `Персонаж: правка «${a.name || '—'}»`;
    case 'character_delete': return `Персонаж: удалить «${a.name || '—'}»`;
    case 'relation_add': return `Связь: добавить ${a.from || '?'} → ${a.to || '?'}${a.label ? ': ' + a.label : ''}`;
    case 'relation_delete': return `Связь: удалить ${a.from || '?'} → ${a.to || '?'}`;
    case 'quest_add': return `Квест: ${a.title || '—'}`;
    case 'quest_done': return `Квест выполнен: ${a.title || '—'}`;
    case 'quest_delete': return `Квест: удалить «${a.title || '—'}»`;
    case 'world_set': return 'Мир: время, дата или погода';
    case 'hide_entity': return `Скрыть ${a.kind || 'запись'}: ${a.name || a.from || '—'}`;
    case 'reveal_entity': return `Открыть ${a.kind || 'запись'}: ${a.name || a.from || '—'}`;
    case 'add_slot': return `Слот: ${a.name || '—'}`;
    default: return 'Правка стола';
  }
}

/**
 * Разбор строк таблицы из редактора: «1-20|текст», «21–30: текст» или «5|текст».
 * @returns {Array<{from:number,to:number,text:string}>}
 */
export function parseTableText(text) {
  const rows = [];
  for (const line of String(text || '').split('\n')) {
    // число (можно отрицательное), необязательный диапазон, разделитель, текст.
    // (?![\d.]) после чисел отсекает дроби («1.5|текст» — не диапазон).
    const m = line.match(/^\s*(-?\d+)(?![\d.])\s*(?:[-\u2013\u2014]\s*(-?\d+)(?![\d.]))?\s*(?:\||:|\u2014|-)?\s*([^\s|:][^\n]*?)\s*$/);
    if (!m) continue;
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : from;
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to < from) continue;
    const txt = m[3].trim();
    if (!txt) continue;
    rows.push({ from, to, text: txt.slice(0, 300) });
    if (rows.length >= 100) break;
  }
  return rows.sort((a, b) => a.from - b.from);
}

/** Бросок по таблице случайных событий (инструмент roll_table). */
export function rollTable(desk, args = {}) {
  const d = desk;
  const name = String(args?.name || args?.table || '').trim();
  const table = (d.tables || []).find((t) => String(t.name).toLowerCase() === name.toLowerCase());
  if (!table) return { ok: false, error: `Таблица «${name || '?'}» не найдена.` };
  const roll = rollDice(table.notation || '1d100');
  if (!roll.ok) return { ok: false, error: `У таблицы «${table.name}» битая формула (${table.notation}): ${roll.error}` };
  const row = (table.rows || []).find((r) => roll.total >= r.from && roll.total <= r.to);
  if (!d.rng || typeof d.rng !== 'object') d.rng = { log: [], last: null };
  if (!Array.isArray(d.rng.log)) d.rng.log = [];
  const detail = `${table.name}: ${roll.detail}` + (row ? ` → ${row.text}` : '');
  d.rng.log.unshift({ id: uid(), ts: Date.now(), notation: roll.notation, detail, by: 'ИИ' });
  d.rng.log = d.rng.log.slice(0, 50);
  d.rng.last = { notation: roll.notation, detail, total: roll.total };
  if (!row) {
    // промах мимо диапазонов — не ошибка инструмента: модель не должна
    // перебрасывать «невыгодный» результат, это тоже исход броска
    return {
      ok: true,
      summary: `Таблица «${table.name}»: выпало ${roll.total} — вне всех диапазонов`,
      detail,
      data: { table: table.name, total: roll.total, notation: roll.notation, result: null },
    };
  }
  return {
    ok: true,
    summary: `Таблица «${table.name}»: ${roll.total} — ${row.text}`,
    detail,
    data: { table: table.name, total: roll.total, notation: roll.notation, result: row.text },
  };
}

/** Выполняет вызов инструмента. Возвращает результат для модели. */
export function runToolCall(desk, name, args) {
  const d = desk;

  // Битая JSON-строка больше не превращается в «инструмент без аргументов»:
  // иначе inv_change без параметров создавал предмет с именем «undefined».
  if (args === null) return { ok: false, error: 'Не удалось разобрать аргументы вызова (невалидный JSON).' };
  if (!d.rng || typeof d.rng !== 'object') d.rng = { log: [], last: null };
  if (!Array.isArray(d.rng.log)) d.rng.log = [];

  if (name === 'roll_dice') {
    const res = rollDice(args?.notation);
    if (res.ok) {
      d.rng.log.unshift({ id: uid(), ts: Date.now(), notation: res.notation, detail: res.detail, total: res.total, by: 'ИИ' });
      d.rng.log = d.rng.log.slice(0, 50);
      d.rng.last = { notation: res.notation, detail: res.detail, total: res.total };
    }
    return res;
  }

  if (name === 'pick_random') {
    const res = pickRandom(args?.options);
    if (res.ok) {
      d.rng.log.unshift({ id: uid(), ts: Date.now(), notation: `выбор из ${res.pool}`, detail: res.choice, by: 'ИИ' });
      d.rng.log = d.rng.log.slice(0, 50);
    }
    return res;
  }



  if (name === 'roll_table') return rollTable(d, args);
  if (name === 'hide_entity' || name === 'reveal_entity') return applyOp(d, { kind: name, args: args || {} });
  if (name === 'lore_delete') return applyOp(d, { kind: 'lore_delete', args: args || {} });
  if (name === 'note_delete') return applyOp(d, { kind: 'note_delete', args: args || {} });
  if (name === 'inv_delete') return applyOp(d, { kind: 'inv_delete', args: args || {} });
  if (name === 'quest_delete') return applyOp(d, { kind: 'quest_delete', args: args || {} });
  if (name === 'character_delete') return applyOp(d, { kind: 'character_delete', args: args || {} });
  if (name === 'location_delete') return applyOp(d, { kind: 'location_delete', args: args || {} });
  if (name === 'relation_add' || name === 'relation_delete') return applyOp(d, { kind: name, args: args || {} });
  if (name === 'add_lore') return applyOp(d, { kind: 'add_lore', args: args || {} });
  if (name === 'add_note') return applyOp(d, { kind: 'add_note', args: args || {} });
  if (name === 'inv_change') return applyOp(d, { kind: 'inv_change', args: args || {} });
  if (name === 'money_change') return applyOp(d, { kind: 'money_change', args: args || {} });
  if (name === 'add_location') return applyOp(d, { kind: 'add_location', args: args || {} });
  if (name === 'link_locations') return applyOp(d, { kind: 'link_locations', args: args || {} });
  if (name === 'move_to') return applyOp(d, { kind: 'move_to', args: args || {} });
  if (name === 'add_slot') return applyOp(d, { kind: 'add_slot', args: args || {} });
  if (name === 'weight_limit') return applyOp(d, { kind: 'weight_limit', args: args || {} });
  if (name === 'character_add') return applyOp(d, { kind: 'character_add', args: args || {} });
  if (name === 'quest_add') return applyOp(d, { kind: 'quest_add', args: args || {} });
  if (name === 'quest_done') return applyOp(d, { kind: 'quest_done', args: args || {} });
  if (name === 'world_set') return applyOp(d, { kind: 'world_set', args: args || {} });
  if (name === 'character_update') return applyOp(d, { kind: 'character_update', args: args || {} });

  return { ok: false, error: `Неизвестный инструмент «${name}».` };
}

/**
 * Разбор аргументов от модели (она присылает строку JSON).
 * Пустая строка — «аргументов нет» ({}), битый JSON — null:
 * вызывающая сторона обязана вернуть модели ошибку, а не выполнять
 * инструмент с пустыми аргументами.
 */
export function safeParseArgs(raw) {
  if (raw === undefined || raw === null || raw === '') return {};
  if (typeof raw === 'object') return raw;
  try {
    const out = JSON.parse(String(raw));
    return out && typeof out === 'object' ? out : null;
  } catch {
    return null;
  }
}

/* ------------------------------- помощник ------------------------------- */

export function assistantEnabled(desk, settings) {
  const d = normalizeDesk(desk);
  if (!d.assistant.configured) return false;
  if (d.assistant.useMainKey) return !!settings?.apiKey;
  return !!d.assistant.apiKey;
}

export function buildAssistantPayload({ desk, chatMessages, settings, enabled = {} }) {
  const d = normalizeDesk(desk);
  const as = d.assistant;

  const system = [
    as.prompt?.trim() || ASSISTANT_PRESETS.coauthor,
    '',
    '[Ты — помощник автора в отдельной вкладке «Авторский стол». Твои ответы НЕ видит основная модель и не попадают в историю. Не считай себя персонажем истории.]',
  ].join('\n');

  const deskCtx = buildDeskContext(d, {
    enabled,
    maxContext: Number(settings?.maxContext) || 64000,
    recentText: as.messages.slice(-3).map((m) => m.content || '').join('\n'),
  });
  const parts = [{ role: 'system', content: `${system}\n\n${deskCtx.text}` }];

  if (as.seeHistory && Array.isArray(chatMessages) && chatMessages.length) {
    const limit = Math.max(2, Number(as.historyLimit) || 20);
    const tail = chatMessages
      .filter((m) => m.content && !m.error)
      .slice(-limit)
      .map((m) => `${m.role === 'user' ? 'Автор' : 'Основная модель'}: ${m.content}`)
      .join('\n\n');
    if (tail) parts.push({ role: 'system', content: `[ПОСЛЕДНИЕ СООБЩЕНИЯ ОСНОВНОГО ЧАТА]\n${tail}` });
  }

  for (const m of as.messages) {
    if (!m.content) continue;
    parts.push({ role: m.role === 'user' ? 'user' : 'assistant', content: m.content });
  }

  return { messages: parts, deskTokens: deskCtx.tokens };
}
