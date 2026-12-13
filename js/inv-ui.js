/**
 * Редизайн инвентаря: выбор персонажа, его деньги и лимит веса,
 * слоты (отключаемые), теги с цветами, поиск.
 */
import { safeColor } from './desk.js';
export function invHtml(desk, escapeHtml, tagChips, ui = {}) {
  const inv = desk.inventory;
  const slotsOn = false; // система слотов временно отключена
  const chars = desk.characters || [];
  const active = chars.find((c) => c.id === desk.activeCharacter) || chars[0] || null;
  const perChar = !!desk.synergy?.charInventory;

  if (perChar && active && active.invEnabled === false) {
    return `<div class="tool">
      <div class="card"><div class="card-main">
        <div class="card-title">Инвентарь отключён</div>
        <div class="card-text">У персонажа «${escapeHtml(active.name || '—')}» инвентарь отключён.</div>
      </div></div>
      <button class="btn primary" data-a="charinv" data-id="${escapeHtml(active.id)}">Включить инвентарь персонажа</button>
    </div>`;
  }

  if (!inv.enabled) {
    return `<div class="tool">
      <div class="card"><div class="card-main">
        <div class="card-title">Инвентарь выключен</div>
        <div class="card-text">Включите, когда понадобится РПГ-режим: предметы, вес, деньги, слоты.</div>
      </div></div>
      <button class="btn primary" data-a="invtoggle">Включить инвентарь</button>
    </div>`;
  }

  const q = String(desk.invQuery || '').toLowerCase();
  const scoped = perChar
    ? inv.items.filter((i) => (i.owner || '') === (active?.id || ''))
    : inv.items;
  const items = q
    ? scoped.filter((i) => (i.name || '').toLowerCase().includes(q)
      || (i.tags || []).some((tg) => String(tg.name || tg).toLowerCase().includes(q)))
    : scoped;

  const totalWeight = items.reduce((a, it) => a + (Number(it.weight) || 0) * (Number(it.qty) || 1), 0);
  const limit = Number(perChar && active?.weightLimit ? active.weightLimit : inv.weight.limit) || 0;
  const money = perChar && active ? (active.money || { name: 'золото', amount: 0 }) : inv.money;
  const weightPct = limit > 0 ? Math.min(100, (totalWeight / limit) * 100) : 0;


  const charTabs = perChar ? `<div class="char-tabs">${chars.map((c) => `
      <button class="char-tab${c.id === active?.id ? ' active' : ''}" data-a="invchar" data-id="${escapeHtml(c.id)}">
        ${c.emoji ? `<span class="ct-emoji">${escapeHtml(c.emoji)}</span>` : ''}${escapeHtml(c.name || 'Без имени')}
      </button>`).join('') || '<span class="tool-hint">Нет персонажей — предметы общие.</span>'}</div>` : '';

  const slotMap = new Map((inv.slots || []).map((s) => [s.id, s.name]));
  const groups = new Map();
  for (const it of items) {
    const key = slotsOn && it.slot ? it.slot : '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }

  const rarityOf = (it) => {
    const st = (it.stats || []).find((x) => /редк|rarity/i.test(x.k));
    const val = String(st ? st.v : '').toLowerCase();
    if (/легенд|legend/.test(val)) return 'legendary';
    if (/эпич|epic/.test(val)) return 'epic';
    if (/редк|rare/.test(val)) return 'rare';
    return 'common';
  };
  const itemIcon = (it) => {
    const s = (it.name || '').toLowerCase();
    if (/меч|клин|топор|копь|лук|кинжал/.test(s)) return '⚔️';
    if (/брон|щит|шлем|кольчуг/.test(s)) return '🛡️';
    if (/зель|эликсир|яд/.test(s)) return '🧪';
    if (/ключ/.test(s)) return '🗝️';
    if (/хлеб|еда|мясо|яблок|вода/.test(s)) return '🍞';
    if (/книг|свит|карт/.test(s)) return '📜';
    return '•';
  };

  const itemCard = (it) => {
    const colorTag = (it.tags || []).find((tg) => (inv.tagColors || {})[tg.name] || tg.color);
    const color = safeColor(colorTag ? ((inv.tagColors || {})[colorTag.name] || colorTag.color) : '');
    return `<div class="card swipe-card rarity-${rarityOf(it)}" data-swipe="item:${escapeHtml(it.id)}" data-swipe-left="del" data-swipe-right="edit">
      <div class="card-main">
        <div class="card-title"><span class="item-ico">${itemIcon(it)}</span><span${color ? ` style="color:${escapeHtml(color)}"` : ''}>${escapeHtml(it.name)}</span>${Number(it.qty) > 1 ? ` ×${it.qty}` : ''}</div>
        ${it.text ? `<div class="card-text">${escapeHtml(it.text)}</div>` : ''}
        ${tagChips(it, escapeHtml)}
        ${(it.stats || []).length ? `<div class="card-meta">${it.stats.map((s) => escapeHtml(s.k) + ': ' + escapeHtml(s.v)).join(' · ')}</div>` : ''}
        <div class="card-meta">${[
          inv.weight.enabled && it.weight ? `${Number(it.weight) || 0} кг/шт` : '',
          !perChar && chars.length && it.owner ? `владелец: ${escapeHtml(chars.find((c) => c.id === it.owner)?.name || '—')}` : '',
          slotsOn && it.slot ? `слот: ${escapeHtml(slotMap.get(it.slot) || '')}` : '',
        ].filter(Boolean).join(' · ')}</div>
      </div>
      <div class="card-actions">
        <button class="icon-btn small" data-a="edit" data-kind="inv" data-id="${escapeHtml(it.id)}" aria-label="Изменить">✎</button>
        <button class="icon-btn small" data-a="del" data-kind="inv" data-id="${escapeHtml(it.id)}" aria-label="Удалить">🗑</button>
      </div>
    </div>`;
  };

  const BASE_ORDER = ['Голова', 'Торс', 'Руки', 'Ноги', 'Пояс', 'Спина', 'В руках'];
  const slotRank = (name) => {
    const i = BASE_ORDER.findIndex((b) => String(name || '').toLowerCase().startsWith(b.toLowerCase()));
    return i < 0 ? 100 : i;
  };
  const slotsSorted = [...(inv.slots || [])].sort((a, b) => slotRank(a.name) - slotRank(b.name));

  const itemGlyph = (it) => {
    const emoji = (it.tags || []).map((tg) => tg.emoji).find(Boolean);
    return emoji || '•';
  };
  const itemColor = (it) => {
    const tg = (it.tags || []).find((x) => (inv.tagColors || {})[x.name] || x.color);
    return tg ? safeColor((inv.tagColors || {})[tg.name] || tg.color) : '';
  };

  const slotCell = (slot) => {
    const list = (groups.get(slot.id) || []);
    const over = slot.maxCount && list.length > slot.maxCount;
    const chips = list.map((it) => `<span class="eq-item"${itemColor(it) ? ` style="color:${escapeHtml(itemColor(it))}"` : ''}>${escapeHtml(itemGlyph(it))} ${escapeHtml(it.name)}${Number(it.qty) > 1 ? ' ×' + it.qty : ''}</span>`).join('');
    return `<button class="equip-cell${list.length ? ' filled' : ''}${over ? ' over' : ''}" data-a="equipslot" data-id="${escapeHtml(slot.id)}">
      <span class="eq-name">${escapeHtml(slot.name)}</span>
      <span class="eq-items">${chips || '<span class="eq-empty">пусто</span>'}</span>
      ${slot.maxCount ? `<span class="eq-count${over ? ' warn' : ''}">${list.length}/${slot.maxCount}</span>` : ''}
    </button>`;
  };

  const gridOn = slotsOn && (ui?.equipGrid !== false);

  let body = '';
  if (gridOn && !items.length) {
    body = '<div class="equip-grid">' + slotsSorted.map(slotCell).join('') + '</div>'
      + '<p class="tool-hint">Слотов: ' + slotsSorted.length + '. Добавьте предмет кнопкой «＋ предмет» или попросите модель.</p>';
  } else if (!items.length) {
    body = '<div class="empty">Пока пусто.</div>';
  } else if (gridOn) {
    const loose = groups.get('') || [];
    body = '<div class="equip-grid">' + slotsSorted.map(slotCell).join('') + '</div>';
    if (loose.length) {
      body += '<div class="slot-head">Без слота<span class="slot-count">' + loose.length + '</span></div>'
        + '<div class="list">' + loose.map(itemCard).join('') + '</div>';
    }
  } else if (slotsOn) {
    for (const [slotId, list] of groups) {
      const name = slotId ? (slotMap.get(slotId) || 'слот') : 'Без слота';
      const slot = (inv.slots || []).find((s) => s.id === slotId);
      const over = slot?.maxCount && list.length > slot.maxCount;
      body += `<div class="slot-head">${escapeHtml(name)}${over ? ' <span class="badge warn">перегруз</span>' : ''}<span class="slot-count">${list.length}${slot?.maxCount ? '/' + slot.maxCount : ''}</span></div>`
        + `<div class="list">${list.map(itemCard).join('')}</div>`;
    }
  } else {
    body = `<div class="list">${items.map(itemCard).join('')}</div>`;
  }

  const tags = [...new Set(inv.items.flatMap((i) => (i.tags || []).map((t) => t.name)))].filter(Boolean);
  const tagsBlock = tags.length ? `
    <div class="tag-bar">${tags.map((name) => {
      const c = safeColor((inv.tagColors || {})[name] || '');
      return `<button class="tag tag-btn" data-a="tagcolor" data-tag="${escapeHtml(name)}"${c ? ` style="border-color:${c};color:${c}"` : ''}>${escapeHtml(name)}</button>`;
    }).join('')}</div>` : '';

  return `<div class="tool">
    ${charTabs}
    <div class="tool-bar">
      <input id="invSearch" type="search" placeholder="Поиск по названию и тегам" value="${escapeHtml(desk.invQuery || '')}" style="flex:1;min-width:150px">
      <button class="mini-btn" data-a="new" data-kind="inv">＋ предмет</button>
    </div>
    <div class="inv-stats">
      <span>Вес: <b>${totalWeight.toFixed(1)}</b> / ${inv.weight.enabled ? limit + ' кг' : '—'}
        ${inv.weight.enabled && totalWeight > limit ? '<span class="badge warn">перегруз</span>' : ''}</span>
      ${inv.weight.enabled && ui?.weightBar !== false ? `<div class="weight-bar${totalWeight > limit ? ' over' : totalWeight > limit * 0.8 ? ' near' : ''}" title="Вес: ${totalWeight.toFixed(1)} из ${limit} кг"><div class="weight-fill" style="width:${weightPct.toFixed(1)}%"></div></div>` : ''}
      ${inv.money.enabled ? `<span>${escapeHtml(money.name)}: <b>${Number(money.amount) || 0}</b></span>` : ''}
      <span class="spacer-v"></span>
      <button class="mini-btn" data-a="${perChar ? 'charweight' : 'weightlimit'}">лимит</button>
      <button class="mini-btn" data-a="${perChar ? 'charmoney' : 'moneyedit'}">деньги</button>
      <button class="mini-btn" data-a="moneytoggle">${inv.money.enabled ? 'деньги: вкл' : 'деньги: выкл'}</button>
      <button class="mini-btn" data-a="weighttoggle">${inv.weight.enabled ? 'вес: вкл' : 'вес: выкл'}</button>

    </div>
    ${tagsBlock}
    <p class="tool-hint">Права модели на инвентарь, слоты и деньги:
      <span class="seg" style="margin-left:4px">
        <button data-a="perm" data-area="inv" data-v="manual" aria-pressed="${desk.perms.inv === 'manual'}">вручную</button>
        <button data-a="perm" data-area="inv" data-v="ask" aria-pressed="${desk.perms.inv === 'ask'}">спрашивать</button>
        <button data-a="perm" data-area="inv" data-v="auto" aria-pressed="${desk.perms.inv === 'auto'}">свободно</button>
      </span>
    </p>
    ${body}

    <button class="mini-btn" data-a="journal">Журнал правок (${desk.journal.length})</button>
  </div>`;
}
