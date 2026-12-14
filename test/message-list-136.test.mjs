import assert from 'node:assert/strict';
import { createMessageList, VIRTUAL_MIN, VIRTUAL_WINDOW, VIRTUAL_BATCH, VIEW_MAX } from '../js/message-list.js';

// ---------- фейки DOM ----------
function fakeNode(id, top, h = 100) {
  return {
    dataset: { id },
    isConnected: true,
    _top: top,
    _h: h,
    getBoundingClientRect() { return { top: this._top, bottom: this._top + this._h }; },
    before() {},
  };
}

function makeHarness({ chat = null, msgs = [] } = {}) {
  const state = { chat, renderCalls: 0 };
  const scroller = {
    scrollTop: 0,
    scrollHeight: 100000,
    clientHeight: 800,
    _top: 0,
    scrollToCalls: [],
    getBoundingClientRect() { return { top: this._top, bottom: this._top + this.clientHeight }; },
    scrollTo(opts) { this.scrollToCalls.push(opts); this.scrollTop = opts.top; },
  };
  const messages = {
    children: [],
    dataset: {},
    _nodes: new Map(), // id -> fakeNode
    _list: [],         // видимые .msg узлы по порядку
    _html: '',
    set innerHTML(v) {
      this._html = v;
      if (v === '') { this.children = []; this.dataset = {}; }
      else this.children = [{}, {}, {}];
    },
    get innerHTML() { return this._html; },
    querySelector(sel) {
      const m = /data-id="([^"]*)"/.exec(sel);
      return m ? (this._nodes.get(m[1]) || null) : null;
    },
    querySelectorAll(sel) { return sel === '.msg' ? this._list : []; },
  };
  const list = createMessageList({
    el: { scroller, messages },
    getCurrentChat: () => state.chat,
    renderMessages: () => { state.renderCalls++; },
    byDataId: (root, id) => root._nodes.get(id) || null,
  });
  // чат: id c1, сообщения m0..m(n-1), роли чередуются user/assistant
  const makeMsgs = (n, prefix = 'm') => Array.from({ length: n }, (_, i) => ({
    id: prefix + i, role: i % 2 ? 'assistant' : 'user', content: 'x' + i,
  }));
  const setChat = (n, extra = {}) => {
    state.chat = { id: 'c1', messages: makeMsgs(n), ...extra };
    return state.chat;
  };
  return { list, state, scroller, messages, setChat, makeMsgs, msgs };
}

// ---------- константы ----------
{
  assert.equal(VIRTUAL_MIN, 120);
  assert.equal(VIRTUAL_WINDOW, 80);
  assert.equal(VIRTUAL_BATCH, 60);
  assert.equal(VIEW_MAX, 120);
}

// ---------- фабрика: обязательные deps ----------
{
  assert.throws(() => createMessageList(), /обязательны/);
  assert.throws(() => createMessageList({}), /обязательны/);
  assert.throws(() => createMessageList({ el: { scroller: {}, messages: {} }, getCurrentChat: () => null }), /обязательны/);
}

// ---------- viewStartIndex: не сбрасывает окно при новом хвосте ----------
{
  const h = makeHarness();
  const chat = h.setChat(200);
  // первое окно — нижнее (последние VIRTUAL_WINDOW)
  assert.equal(h.list.viewStartIndex(chat.messages), 120);
  // зафиксировали якорь окна на m120 (как renderMessages после viewStartIndex)
  // — эмулируем через setPendingAnchor + onChatRendered ниже; здесь напрямую:
  // окно НЕ сбрасывается при новом хвосте: якорь m120 находится на индексе 120 и после push
  chat.messages.push({ id: 'm200', role: 'assistant', content: 'новое' });
  h.list.setPendingAnchor('m120');
  // напрямую окно ещё не зафиксировал никто: viewAnchorId пуст -> нижнее окно сдвигается на 121.
  // Фиксация якоря происходит в onChatRendered; проверяем её там.
  assert.equal(h.list.viewStartIndex(chat.messages), 121);
}

// ---------- viewStartIndex + onChatRendered: якорь окна не уезжает при новом хвосте ----------
{
  const h = makeHarness();
  const chat = h.setChat(200);
  h.list.setPendingAnchor('m40'); // окно от якоря m40
  const start = h.list.onChatRendered(chat, chat.messages);
  assert.equal(start, 40);
  assert.equal(h.list.viewPendingAnchor, null); // pending потреблён
  // новый хвост: окно остаётся на m40, НЕ съезжает к низу
  chat.messages.push({ id: 'm200', role: 'assistant', content: 'новое' });
  chat.messages.push({ id: 'm201', role: 'assistant', content: 'новое2' });
  assert.equal(h.list.viewStartIndex(chat.messages), 40);
}

// ---------- viewStartIndex: якорь удалён -> ближайший индекс ----------
{
  const h = makeHarness();
  const chat = h.setChat(200);
  h.list.setPendingAnchor('m100');
  assert.equal(h.list.onChatRendered(chat, chat.messages), 100);
  // удаляем якорное сообщение m100 (сдвиг массива)
  chat.messages.splice(100, 1);
  // ближайший выживший индекс: min(max(viewAnchorIdx,0), len-VIRTUAL_WINDOW) = min(100, 199-80=119) = 100
  assert.equal(h.list.viewStartIndex(chat.messages), 100);
  assert.equal(chat.messages[100].id, 'm101'); // якорь перепривязан к следующему сообщению
}

// ---------- viewStartIndex: удаление якоря у нижнего окна клампится к len-WINDOW ----------
{
  const h = makeHarness();
  const chat = h.setChat(130);
  h.list.setPendingAnchor('m120');
  assert.equal(h.list.onChatRendered(chat, chat.messages), 120);
  // удаляем последние 10 включая якорь m120: len 120 <= VIRTUAL_MIN -> 0
  chat.messages.splice(120, 10);
  assert.equal(chat.messages.length, 120);
  assert.equal(h.list.viewStartIndex(chat.messages), 0);
}

// ---------- resetViewToBottom ----------
{
  const h = makeHarness();
  const chat = h.setChat(200);
  h.list.setPendingAnchor('m10');
  assert.equal(h.list.onChatRendered(chat, chat.messages), 10);
  h.list.resetViewToBottom(chat.messages);
  // якорь сброшен в null -> нижнее окно
  assert.equal(h.list.viewStartIndex(chat.messages), 120);
  // с пустым списком не падает
  h.list.resetViewToBottom(null);
  assert.equal(h.list.viewStartIndex(null), 0);
  assert.equal(h.list.viewStartIndex([]), 0);
  assert.equal(h.list.viewStartIndex(undefined), 0);
}

// ---------- pendingAnchorFor: якорь минус 40, короткие чаты -> null ----------
{
  const h = makeHarness();
  const big = { messages: h.makeMsgs(200), scrollAnchorId: 'm100' };
  assert.equal(h.list.pendingAnchorFor(big), 'm60'); // 100 - 40
  const near0 = { messages: h.makeMsgs(200), scrollAnchorId: 'm10' };
  assert.equal(h.list.pendingAnchorFor(near0), 'm0'); // минус 40 клампится к 0
  // короткий чат (<= VIRTUAL_MIN) -> null даже с якорем
  const small = { messages: h.makeMsgs(VIRTUAL_MIN), scrollAnchorId: 'm50' };
  assert.equal(h.list.pendingAnchorFor(small), null);
  // нет якоря / якорь удалён / null-чат
  assert.equal(h.list.pendingAnchorFor({ messages: h.makeMsgs(200) }), null);
  assert.equal(h.list.pendingAnchorFor({ messages: h.makeMsgs(200), scrollAnchorId: 'ghost' }), null);
  assert.equal(h.list.pendingAnchorFor(null), null);
  assert.equal(h.list.pendingAnchorFor({}), null);
}

// ---------- scrubAnchors: чистка якорей после удаления ----------
{
  const h = makeHarness();
  const chat = h.setChat(200, { scrollAnchorId: 'ghost' });
  h.list.setPendingAnchor('m30');
  h.list.onChatRendered(chat, chat.messages);
  h.list.scrubAnchors(chat);
  assert.equal(chat.scrollAnchorId, undefined); // удалённое сообщение -> якорь сброшен
  // живой якорь не трогаем
  const chat2 = h.setChat(200, { scrollAnchorId: 'm5' });
  h.list.scrubAnchors(chat2);
  assert.equal(chat2.scrollAnchorId, 'm5');
  // окно: якорь окна m30 ещё существует -> окно не сдвигается
  assert.equal(h.list.viewStartIndex(chat.messages), 30);
  // null не падает
  h.list.scrubAnchors(null);
}

// ---------- ensureMessageRendered: цель вне окна -> рендер, внутри -> нет ----------
{
  const h = makeHarness();
  h.setChat(200);
  h.list.onChatRendered(h.state.chat, h.state.chat.messages); // окно 120..200
  const before = h.state.renderCalls;
  h.list.ensureMessageRendered('m150'); // внутри окна [120, 240)
  assert.equal(h.state.renderCalls, before);
  h.list.ensureMessageRendered('m10'); // вне окна выше -> окно вокруг цели idx-40 = 0.. -> рендер
  assert.equal(h.state.renderCalls, before + 1);
  assert.equal(h.list.viewStartIndex(h.state.chat.messages), 0);
  h.list.ensureMessageRendered('ghost'); // нет такого сообщения -> тихо
  assert.equal(h.state.renderCalls, before + 1);
  // короткий чат -> всегда no-op
  const h2 = makeHarness();
  h2.setChat(10);
  h2.list.ensureMessageRendered('m1');
  assert.equal(h2.state.renderCalls, 0);
}

// ---------- scrollToBottom / nearBottom ----------
{
  const h = makeHarness();
  h.scroller.scrollHeight = 5000;
  h.scroller.clientHeight = 800;
  h.list.scrollToBottom(false);
  assert.deepEqual(h.scroller.scrollToCalls.at(-1), { top: 5000, behavior: 'auto' });
  h.list.scrollToBottom(true);
  assert.deepEqual(h.scroller.scrollToCalls.at(-1), { top: 5000, behavior: 'smooth' });
  h.scroller.scrollTop = 5000;
  assert.equal(h.list.nearBottom(), true);
  h.scroller.scrollTop = 0;
  assert.equal(h.list.nearBottom(), false);
}

// ---------- capture/restore при stick ----------
{
  const h = makeHarness();
  const chat = h.setChat(200);
  h.list.onChatRendered(chat, chat.messages);
  h.scroller.scrollTop = 1234;
  // без stick: снимок {top, anchorId} (якоря в DOM нет -> anchorId null)
  const cap = h.list.captureScrollPos();
  assert.equal(cap.stick, undefined);
  assert.equal(cap.top, 1234);
  assert.equal(cap.anchorId, null);
  // restore без якоря -> scrollTop = cap.top
  h.scroller.scrollTop = 0;
  h.list.restoreScrollPos(cap);
  assert.equal(h.scroller.scrollTop, 1234);
  // со stick: снимок {stick:true}, restore -> scrollToBottom(false)
  h.list.stickToBottom();
  assert.equal(h.list.stickBottom, true);
  assert.deepEqual(h.list.captureScrollPos(), { stick: true });
  h.scroller.scrollHeight = 7777;
  h.list.restoreScrollPos({ stick: true });
  assert.deepEqual(h.scroller.scrollToCalls.at(-1), { top: 7777, behavior: 'auto' });
  // clearStickBottom
  h.list.clearStickBottom();
  assert.equal(h.list.stickBottom, false);
  // restore(null) — no-op, не падает
  h.list.restoreScrollPos(null);
}

// ---------- capture по якорю + restore по узлу ----------
{
  const h = makeHarness();
  const chat = h.setChat(200);
  // видимые узлы: m120..m199, каждый высотой 100, скроллер top=0, scrollTop=500
  const nodes = [];
  for (let i = 120; i < 200; i++) {
    const n = fakeNode('m' + i, (i - 120) * 100);
    h.messages._nodes.set('m' + i, n);
    nodes.push(n);
  }
  h.messages._list = nodes;
  h.scroller.scrollTop = 500; // первое видимое: top+4=4 -> m120 (bottom 100 > 4)
  const cap = h.list.captureScrollPos();
  assert.equal(cap.anchorId, 'm120');
  // узел m120 уехал на 10px вниз относительно скроллера -> restore докрутит +10-8=+2
  h.messages._nodes.get('m120')._top = 10;
  h.list.restoreScrollPos(cap);
  assert.equal(h.scroller.scrollTop, 502);
}

// ---------- firstVisibleMessageId: бинарный поиск ----------
{
  const h = makeHarness();
  h.messages._list = [fakeNode('a', 0), fakeNode('b', 100), fakeNode('c', 200)];
  h.scroller._top = 0;
  assert.equal(h.list.firstVisibleMessageId(), 'a');
  h.scroller._top = 150; // top+4=154 -> c (bottom 300), b bottom=200>154 -> на самом деле b
  assert.equal(h.list.firstVisibleMessageId(), 'b');
  h.scroller._top = 1000;
  assert.equal(h.list.firstVisibleMessageId(), null);
  h.messages._list = [];
  assert.equal(h.list.firstVisibleMessageId(), null);
}

// ---------- setPendingAnchor / геттер viewPendingAnchor ----------
{
  const h = makeHarness();
  assert.equal(h.list.viewPendingAnchor, null);
  h.list.setPendingAnchor('m42');
  assert.equal(h.list.viewPendingAnchor, 'm42');
  h.list.setPendingAnchor(null);
  assert.equal(h.list.viewPendingAnchor, null);
}

// ---------- onChatRendered: смена чата сбрасывает счётчик и окно ----------
{
  const h = makeHarness();
  const c1 = h.setChat(200); // id c1
  // большое сообщение ИИ вне окна внизу -> noteDoneMessage инкрементит (nearBottom false)
  h.scroller.scrollTop = 0;
  h.scroller.scrollHeight = 100000;
  h.scroller.clientHeight = 800;
  h.list.onChatRendered(c1, c1.messages);
  assert.equal(h.list.downChatId, 'c1');
  // тот же чат повторно: сообщения уже в downDoneIds -> счётчик не растёт
  const u1 = h.list.downUnread;
  h.list.onChatRendered(c1, c1.messages);
  assert.equal(h.list.downUnread, u1);
  // новый чат: downUnread сброшен, окно от pending-якоря нового чата
  const c2 = { id: 'c2', messages: h.makeMsgs(200, 'n') };
  h.state.chat = c2;
  h.list.setPendingAnchor('n50');
  const start = h.list.onChatRendered(c2, c2.messages);
  assert.equal(start, 50);
  assert.equal(h.list.downChatId, 'c2');
}

// ---------- skeleton: hide при dataset.skeleton, show по таймеру ----------
{
  const h = makeHarness();
  // прямая установка скелетона (как window.__dcSkeleton в app.js)
  h.messages.innerHTML = h.list.skeletonHtml(3);
  h.messages.dataset.skeleton = '1';
  assert.ok(h.messages.innerHTML.includes('skel-msg'));
  h.list.hideSkeleton();
  assert.equal(h.messages.innerHTML, '');
  assert.equal(h.messages.dataset.skeleton, undefined);
  // hide на чистом боксе — no-op
  h.list.hideSkeleton();
  assert.equal(h.messages.innerHTML, '');
  // skeletonHtml: 3 блока по умолчанию, count уважается
  assert.equal((h.list.skeletonHtml().match(/skel-msg/g) || []).length, 3);
  assert.equal((h.list.skeletonHtml(1).match(/skel-msg/g) || []).length, 1);
  assert.equal((h.list.skeletonHtml(5).match(/skel-msg/g) || []).length, 5);
  // showSkeletonIfSlow: таймер 120мс; детей нет -> скелетон появляется, дети есть -> нет
  const timers = [];
  const realST = globalThis.setTimeout;
  const realCT = globalThis.clearTimeout;
  globalThis.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  globalThis.clearTimeout = () => {};
  try {
    h.list.showSkeletonIfSlow();
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 120);
    timers[0].fn();
    assert.equal(h.messages.dataset.skeleton, '1');
    assert.ok(h.messages.innerHTML.includes('skel-msg'));
    // дети есть -> второй показ ничего не меняет
    const htmlBefore = h.messages.innerHTML;
    h.list.showSkeletonIfSlow();
    timers.at(-1).fn();
    assert.equal(h.messages.innerHTML, htmlBefore);
    // hideSkeleton снимает таймер (clearTimeout вызван) и чистит бокс
    h.list.hideSkeleton();
    assert.equal(h.messages.dataset.skeleton, undefined);
  } finally {
    globalThis.setTimeout = realST;
    globalThis.clearTimeout = realCT;
  }
}

// ---------- arm/disarm observer в Node: без document/window — тихо ----------
{
  const h = makeHarness();
  h.list.armLoadEarlierObserver(); // document undefined в Node -> no-op
  h.list.disarmLoadEarlierObserver();
  h.list.disarmLoadEarlierObserver(); // повторный disarm тоже no-op
}

// ---------- restoreAnchorScroll: нет якоря/узла -> false ----------
{
  const h = makeHarness();
  globalThis.requestAnimationFrame = () => {};
  const chat = h.setChat(200);
  assert.equal(h.list.restoreAnchorScroll(chat), false); // нет scrollAnchorId
  assert.equal(h.list.restoreAnchorScroll(null), false);
  const small = { messages: h.makeMsgs(10), scrollAnchorId: 'm3' };
  assert.equal(h.list.restoreAnchorScroll(small), false); // короткий чат
  const ghost = { messages: h.makeMsgs(200), scrollAnchorId: 'ghost' };
  assert.equal(h.list.restoreAnchorScroll(ghost), false); // узла в DOM нет
  // узел есть -> true +5905... adj: sc.scrollTop += node.top - sc.top - 8
  const withAnchor = { messages: h.makeMsgs(200), scrollAnchorId: 'm130' };
  h.messages._nodes.set('m130', fakeNode('m130', 108));
  h.scroller.scrollTop = 1000;
  h.state.chat = withAnchor;
  assert.equal(h.list.restoreAnchorScroll(withAnchor), true);
  assert.equal(h.scroller.scrollTop, 1000 + 108 - 0 - 8);
  delete globalThis.requestAnimationFrame;
}

// ---------- placeReadDivider в Node без document: не падает на коротком/пустом ----------
{
  const h = makeHarness();
  h.list.placeReadDivider(null); // saved undefined -> return
  h.list.placeReadDivider({ scrollTop: 30 }); // <= 40 -> return
  h.list.placeReadDivider({ messages: h.makeMsgs(10), scrollTop: 0 });
}

// ---------- loadEarlier/loadLater без чата -> тихо; с чатом — сдвиг окна ----------
{
  const h = makeHarness();
  globalThis.requestAnimationFrame = (fn) => fn();
  h.list.loadEarlierMessages(); // нет текущего чата
  h.list.loadLaterMessages();
  const chat = h.setChat(200);
  h.list.onChatRendered(chat, chat.messages); // окно 120..200 (VIEW_MAX=120 -> весь хвост виден)
  const before = h.state.renderCalls;
  h.list.loadLaterMessages(); // уже у конца -> no-op
  assert.equal(h.state.renderCalls, before);
  // окно от якоря m10: сдвиг вверх на VIRTUAL_BATCH
  const h2 = makeHarness();
  globalThis.requestAnimationFrame = (fn) => fn();
  const chat2 = h2.setChat(300);
  h2.list.setPendingAnchor('m150');
  h2.list.onChatRendered(chat2, chat2.messages); // окно 150..270
  const r0 = h2.state.renderCalls;
  h2.list.loadEarlierMessages();
  assert.equal(h2.state.renderCalls, r0 + 1);
  assert.equal(h2.list.viewStartIndex(chat2.messages), 150 - VIRTUAL_BATCH);
  // loadLater обратно
  h2.list.loadLaterMessages();
  assert.equal(h2.list.viewStartIndex(chat2.messages), 150);
  delete globalThis.requestAnimationFrame;
}

console.log('message-list-136: ok');
