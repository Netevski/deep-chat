/**
 * Граф связей персонажей: рендер + перетаскивание узлов.
 * Вынесен отдельно, чтобы не раздувать app.js.
 */
import { safeColor } from './desk.js';

/** Экранирование значения для CSS-селектора с атрибутом. */
const cssEscVal = (v) => (window.CSS?.escape ? CSS.escape(String(v)) : String(v).replace(/["\\[\]]/g, '\\$&'));

export function relationsSectionHtml(desk, escapeHtml) {
  const graph = desk.relView === 'graph';
  // immersion нужен фильтру ниже — раньше он объявлялся после него,
  // и раздел «Связи» падал с ReferenceError, как только появлялась первая связь
  const immersion = !!(desk.concealEnabled && desk.mode === 'immersion');
  const relsAll = desk.relations || [];
  const relations = relsAll.filter((r) => !immersion || !r.hidden);
  const chars = (desk.characters || []).filter((c) => !immersion || !c.hidden);

  const list = relations.length
    ? '<div class="list">' + relations.map((r) => {
      const nm = (id) => chars.find((c) => c.id === id)?.name || '—';
      return '<div class="card"><div class="card-main">'
        + '<div class="card-title">' + escapeHtml(nm(r.from)) + ' → ' + escapeHtml(nm(r.to)) + '</div>'
        + '<div class="card-meta">' + escapeHtml(r.label || '') + (r.hidden ? ' <span class="badge muted">скрыта</span>' : '') + '</div>'
        + '</div><div class="card-actions">'
        + '<button class="icon-btn small" data-a="relvis" data-id="' + escapeHtml(r.id) + '">' + (r.hidden ? '🙈' : '👁') + '</button>'
        + '<button class="icon-btn small" data-a="reldel" data-id="' + escapeHtml(r.id) + '">🗑</button>'
        + '</div></div>';
    }).join('') + '</div>'
    : '<p class="tool-hint">Связей пока нет: союзники, враги, долги.</p>';

  return `
    <div class="tool-bar"><h3 class="tool-title" style="margin:0">Связи</h3>
      <div class="seg" style="margin-left:6px">
        <button data-a="relview" data-v="list" aria-pressed="${!graph}">Список</button>
        <button data-a="relview" data-v="graph" aria-pressed="${graph}">Граф</button>
      </div>
      <div class="spacer-v"></div>
      <div class="seg" role="group" aria-label="Режим графа связей">
        <button data-a="relmode" data-v="view" aria-pressed="${(desk.relMode || 'view') !== 'edit'}">Просмотр</button>
        <button data-a="relmode" data-v="edit" aria-pressed="${desk.relMode === 'edit'}">Правка</button>
      </div>
      <button class="mini-btn" data-a="rellabels">названия: ${desk.relLabels === false ? 'выкл' : 'вкл'}</button>
      <button class="mini-btn" data-a="relnew">＋ связь</button></div>
    ${graph ? graphHtml(desk, escapeHtml, relations) : list}
  `;
}

export function graphHtml(desk, escapeHtml, relations = null) {
  const chars = desk.characters || [];
  if (!chars.length) return '<div class="empty">Добавьте персонажей, чтобы увидеть граф связей.</div>';
  // Раньше здесь использовалась переменная `relations` из другой функции —
  // граф падал с ReferenceError. Теперь список приходит параметром.
  const rels = Array.isArray(relations) ? relations : (desk.relations || []);

  const nodes = chars.map((c, i) => {
    const a = (i / Math.max(1, chars.length)) * Math.PI * 2 - Math.PI / 2;
    return {
      ...c,
      px: Number.isFinite(c.relX) ? c.relX : 500 + Math.cos(a) * 250,
      py: Number.isFinite(c.relY) ? c.relY : 320 + Math.sin(a) * 210,
    };
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const rawCam = desk.relCam || {};
  const camNum = (v, dflt) => (Number.isFinite(Number(v)) ? Number(v) : dflt);
  const cam = {
    x: Math.max(-100000, Math.min(100000, camNum(rawCam.x, 0))),
    y: Math.max(-100000, Math.min(100000, camNum(rawCam.y, 0))),
    w: Math.min(20000, Math.max(100, camNum(rawCam.w, 1000))),
    h: Math.min(20000, Math.max(100, camNum(rawCam.h, 640))),
  };

  const edges = rels.map((r) => {
    const a = byId.get(r.from);
    const b = byId.get(r.to);
    if (!a || !b) return '';
    const mx = (a.px + b.px) / 2;
    const my = (a.py + b.py) / 2;
    return `<line x1="${a.px}" y1="${a.py}" x2="${b.px}" y2="${b.py}" data-rf="${escapeHtml(a.id)}" data-rt="${escapeHtml(b.id)}" class="mg-edge${r.hidden ? ' hidden-rel' : ''}" marker-end="url(#rgArrow)"/>`
      + (desk.relLabels !== false && r.label ? `<text x="${mx}" y="${my - 8}" data-rlf="${escapeHtml(a.id)}" data-rlt="${escapeHtml(b.id)}" class="mg-label">${escapeHtml(r.label)}</text>` : '');
  }).join('');

  const glyphs = nodes.map((n) => {
    const fillColor = safeColor(n.color);
    const fill = fillColor ? ` style="fill:${fillColor}"` : '';
    return `<g class="mg-node" data-rnode="${escapeHtml(n.id)}">
      <circle cx="${n.px}" cy="${n.py}" r="26"${fill}/>
      ${n.emoji ? `<text x="${n.px}" y="${n.py + 9}" class="mg-emoji">${escapeHtml(n.emoji)}</text>` : ''}
      <text x="${n.px}" y="${n.py + 46}" class="mg-name">${escapeHtml(n.name || '—')}</text>
    </g>`;
  }).join('');

  return `<svg id="relGraph" viewBox="${cam.x} ${cam.y} ${cam.w} ${cam.h}" preserveAspectRatio="xMidYMid meet" class="mg-svg${cam.w > 1600 ? ' far' : ''}${desk.relMode === 'edit' ? ' edit' : ''}">
    <defs><marker id="rgArrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z" fill="var(--line)"/></marker><pattern id="rgGrid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M 40 0 L 0 0 0 40" fill="none" stroke="var(--line-soft)" stroke-width="1"/></pattern></defs>
    <rect x="-50000" y="-50000" width="100000" height="100000" fill="url(#rgGrid)"/>
    <g class="mg-edges">${edges}</g><g class="mg-nodes">${glyphs}</g></svg>
    <p class="tool-hint">Один палец — панорама, два — масштаб, двойной тап — вписать всё. Узлы тянутся в режиме «Правка».</p>
    <div class="graph-legend">
      <span><i class="lg lg-cur"></i>активный</span>
      <span><i class="lg lg-hidden"></i>скрытая связь</span>
      <span><i class="lg lg-edge"></i>связь</span>
    </div>`;
}

function toSvg(svg, e) {
  const rect = svg.getBoundingClientRect();
  const vb = svg.viewBox.baseVal;
  if (!rect.width || !rect.height) return { x: vb.x, y: vb.y };
  return {
    x: vb.x + ((e.clientX - rect.left) / rect.width) * vb.width,
    y: vb.y + ((e.clientY - rect.top) / rect.height) * vb.height,
  };
}

/** Перетаскивание узлов графа связей. */
export function bindRelationDrag({ body, getChat, getDesk, save, render, blocked }) {
  let drag = null;

  body.addEventListener('pointerdown', (e) => {
    if (blocked && blocked()) return;
    const g = e.target.closest('[data-rnode]');
    if (!g) return;
    drag = { id: g.dataset.rnode, moved: false, x: e.clientX, y: e.clientY, svg: g.closest('svg') };
    e.preventDefault();
  });

  document.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
    drag.moved = true;
    const { x, y } = toSvg(drag.svg, e);
    const g = drag.svg.querySelector(`[data-rnode="${cssEscVal(drag.id)}"]`);
    if (!g) return;
    const c = g.querySelector('circle');
    const em = g.querySelector('.mg-emoji');
    const nm = g.querySelector('.mg-name');
    if (c) { c.setAttribute('cx', x); c.setAttribute('cy', y); }
    if (em) { em.setAttribute('x', x); em.setAttribute('y', y + 9); }
    if (nm) { nm.setAttribute('x', x); nm.setAttribute('y', y + 46); }

    drag.svg.querySelectorAll('line[data-rf]').forEach((ln) => {
      if (ln.dataset.rf !== drag.id && ln.dataset.rt !== drag.id) return;
      const circle = (id) => drag.svg.querySelector(`[data-rnode="${cssEscVal(id)}"] circle`);
      const a = circle(ln.dataset.rf);
      const b = circle(ln.dataset.rt);
      if (!a || !b) return;
      const ax = a.getAttribute('cx'); const ay = a.getAttribute('cy');
      const bx = b.getAttribute('cx'); const by = b.getAttribute('cy');
      ln.setAttribute('x1', ax); ln.setAttribute('y1', ay);
      ln.setAttribute('x2', bx); ln.setAttribute('y2', by);
      const lb = drag.svg.querySelector(`text[data-rlf="${cssEscVal(ln.dataset.rf)}"][data-rlt="${cssEscVal(ln.dataset.rt)}"]`);
      if (lb) {
        lb.setAttribute('x', (Number(ax) + Number(bx)) / 2);
        lb.setAttribute('y', (Number(ay) + Number(by)) / 2 - 8);
      }
    });

    drag.px = x;
    drag.py = y;
  }, { passive: true });

  document.addEventListener('pointerup', () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (!d.moved) return;
    const chat = getChat();
    const desk = getDesk(chat);
    const ch = desk?.characters.find((c) => c.id === d.id);
    if (ch) {
      ch.relX = Math.round(d.px);
      ch.relY = Math.round(d.py);
      save(chat);
      render();
    }
  }, { passive: true });
}
