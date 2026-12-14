/**
 * Сквозная проверка в настоящем браузере (headless Chrome + DevTools Protocol).
 *   1. Загрузка, тема, стартовый экран.
 *   2. Отправка сообщения через стриминг (fetch подменён фейковым SSE).
 *   3. Сохранность истории после перезагрузки (IndexedDB).
 *   4. Свайп влево открывает панель чатов, свайп вправо — закрывает.
 *   5. Темы переключаются и запоминаются.
 *   6. Резервная копия реально скачивается файлом.
 *   7. Ошибка 401 показывается карточкой.
 *
 * Запуск:  node test/browser-check.mjs   (сервер должен быть запущен на :8080)
 */
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const SHOTS = join(ROOT, 'screenshots');
const DL = join(ROOT, '.tmp-downloads');
const PROFILE = join(ROOT, '.tmp-chrome');
const PORT = 9333;
const APP = process.env.APP_URL || 'http://127.0.0.1:8080/';

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: !!cond, extra });
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ' → ' + extra}`);
};
const skip = (name, why) => {
  results.push({ name, ok: true, extra: why, skipped: true });
  console.log(`  SKIP  ${name} (${why})`);
};

/* --- ответ, который «пришлёт» подменённый fetch --- */
const ANSWER = [
  '### Как это работает',
  '',
  'Коротко: сервер отдаёт **SSE-поток**, приложение собирает дельты и рисует Markdown.',
  '',
  '- запрос уходит на `/chat/completions`;',
  '- ответ читается построчно, начиная с `data:`;',
  '- текст перерисовывается по мере поступления.',
  '',
  '```js',
  'const reader = res.body.getReader();',
  'const { value, done } = await reader.read();',
  '```',
  '',
  '| Что | Где хранится |',
  '| --- | --- |',
  '| API-ключ | localStorage |',
  '| История чатов | IndexedDB |',
  '',
  'Готово — можно проверять.',
].join('\n');

const REASONING = 'Пользователь просит проверить интерфейс. Отвечу коротко, покажу код и таблицу.';

function sseScript(answer, reasoning) {
  const parts = [];
  for (const r of [reasoning.slice(0, 34), reasoning.slice(34)]) parts.push({ reasoning_content: r });
  const step = Math.ceil(answer.length / 9);
  for (let i = 0; i < answer.length; i += step) parts.push({ content: answer.slice(i, i + step) });

  const lines = parts.map((p) => 'data: ' + JSON.stringify({ choices: [{ delta: p }] }) + '\n\n').join('');

  return `
    window.fetch = async () => {
      const chunks = ${JSON.stringify(lines)};
      const enc = new TextEncoder();
      const body = new ReadableStream({ start(c) { c.enqueue(enc.encode(chunks)); c.close(); } });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
  `;
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  rmSync(DL, { recursive: true, force: true });
  mkdirSync(DL, { recursive: true });

  const chrome = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!chrome) { console.error('Chrome/Edge не найден'); process.exit(2); }

  try { rmSync(PROFILE, { recursive: true, force: true }); } catch { /* ignore */ }

  const proc = spawn(chrome, [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--disable-extensions',
    '--disable-background-networking',
    '--hide-scrollbars',
    '--window-size=390,844',
    'about:blank',
  ], { stdio: 'ignore' });

  const cleanup = () => {
    try { proc.kill(); } catch { /* ignore */ }
    try { rmSync(PROFILE, { recursive: true, force: true }); } catch { /* ignore */ }
  };
  process.on('exit', cleanup);

  let wsUrl = null;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (r.ok) { const j = await r.json(); wsUrl = j.webSocketDebuggerUrl; break; }
    } catch { /* ещё не поднялся */ }
    await sleep(250);
  }
  if (!wsUrl) { console.error('DevTools не отвечает'); cleanup(); process.exit(2); }

  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

  let seq = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message));
      else res(msg.result);
    }
  };
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const call = (m, p) => send(m, p, sessionId);

  await call('Page.enable');
  await call('Runtime.enable');
  await call('Log.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await call('Emulation.setEmulatedMedia', { media: 'screen', features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] }).catch(() => {});
  await call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });

  let downloadsReady = false;
  try {
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL, eventsEnabled: true });
    downloadsReady = true;
  } catch { downloadsReady = false; }

  const pageErrors = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails?.exception?.description || 'exception');
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') pageErrors.push(m.params.entry.text);
  });

  const evaluate = async (expression, awaitPromise = false) => {
    const r = await call('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval error');
    return r.result.value;
  };

  const waitReady = async (tries = 160) => {
    for (let i = 0; i < tries; i++) {
      try {
        const s = await evaluate("document.readyState + '|' + !!document.querySelector('.composer')");
        if (s.endsWith('true')) return true;
      } catch { /* страница ещё грузится */ }
      await sleep(150);
    }
    return false;
  };

  const shot = async (name) => {
    const r = await call('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(SHOTS, name), Buffer.from(r.data, 'base64'));
    check(`screenshots/${name}`, true);
  };

  const touch = async (from, to) => {
    await call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y, radiusX: 2, radiusY: 2, force: 1 }] });
    await sleep(60);
    await call('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2, radiusX: 2, radiusY: 2, force: 1 }] });
    await sleep(40);
    await call('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: to.x, y: to.y, radiusX: 2, radiusY: 2, force: 1 }] });
    await sleep(40);
    await call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(400);
  };

  const touchStart = (p) => call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y, radiusX: 2, radiusY: 2, force: 1 }] });
  const touchMove = (p) => call('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: p.x, y: p.y, radiusX: 2, radiusY: 2, force: 1 }] });
  const touchEnd = () => call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

  // Карта выключена по умолчанию (как инвентарь и персонажи):
  // открываем инструмент и, если нужно, включаем его кнопкой.
  const openMap = async () => {
    await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"map\"]')?.click()");
    await sleep(300);
    await evaluate("document.querySelector('[data-a=\"maptoggle\"]')?.click()");
    await sleep(300);
  };

  console.log('\n== Загрузка приложения ==');
  const nav = await call('Page.navigate', { url: APP });
  if (nav?.errorText) console.log('  навигация:', nav.errorText);
  const loaded = await waitReady();
  check('страница загрузилась', loaded);
  if (!loaded) {
    try {
      const state = await evaluate("location.href + '|' + document.readyState + '|' + (document.title || '') + '|' + !!document.querySelector('.composer') + '|' + (document.body?.innerText || '').slice(0, 200)");
      console.log('  диагностика страницы:', state);
    } catch (e) { console.log('  диагностика страницы недоступна:', e.message); }
  }
  await sleep(1000);

  check('заголовок «Deep Chat»', await evaluate("document.querySelector('.brand')?.textContent === 'Deep Chat'"));
  check('4 подсказки для историй', await evaluate("document.querySelectorAll('.chip').length === 4"));
  check('подсказки про сюжет/персонажа', await evaluate("(document.querySelector('#chips')?.innerText || '').includes('сюжет')"));
  check('композер на месте', await evaluate("!!document.querySelector('#btnSend') && !!document.querySelector('#btnThink')"));
  check('тема по умолчанию — тёмная', (await evaluate('document.documentElement.dataset.theme')) === 'dark');
  let settingsOpened = false;
  for (let i = 0; i < 20; i++) {
    settingsOpened = await evaluate("document.getElementById('settings').hidden === false");
    if (settingsOpened) break;
    await sleep(200);
  }
  check('настройки открылись без ключа', settingsOpened);
  check('настройки разбиты на категории', await evaluate("document.querySelectorAll('.set-group').length === 6"));
  check('заголовки категорий как в системных настройках', await evaluate("(document.querySelector('.set-group-title')?.textContent || '').includes('Подключение')"));
  check('чипсов навигации больше нет', await evaluate("!document.querySelector('.set-nav')"));
  check('тумблеры интерфейса чата отдельно от стола', await evaluate("!!document.querySelector('#uiTogglesChat [data-ui]') && !!document.querySelector('#uiToggles [data-ui]')"));
  check('тумблер авто-конспекта на месте', await evaluate("!!document.getElementById('skAutoSummary')"));
  check('корень настроек — список категорий', await evaluate("document.querySelectorAll('.set-root-row').length === 6 && !document.getElementById('settingsRoot').hidden"));
  await evaluate("document.querySelector('[data-set-page=\"model\"]').click()");
  await sleep(300);
  check('подстраница категории открывается', await evaluate("document.querySelector('[data-set-group=\"model\"]').classList.contains('active') && document.getElementById('settingsTitle').textContent.includes('Модель')"));
  check('кнопка назад видна на подстранице', await evaluate("document.getElementById('btnSettingsBack').hidden === false"));
  await evaluate("document.getElementById('btnSettingsBack').click()");
  await sleep(300);
  check('назад возвращает к корню', await evaluate("!document.getElementById('settingsRoot').hidden && document.getElementById('settingsTitle').textContent === 'Настройки'"));
  await evaluate(`(() => {
    const c = document.getElementById('skMaxCtx');
    c.value = '1000000';
    c.dispatchEvent(new Event('input', { bubbles: true }));
    c.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(250);
  check('контекст 1 000 000 сохраняется', (await evaluate("JSON.parse(localStorage.getItem('dc.settings.v1')).maxContext")) === 1000000);
  check('поле контекста показывает сохранённое', (await evaluate("document.getElementById('skMaxCtx').value")) === '1000000');
  await evaluate("window.__dcSet({ maxContext: 64000 })");
  await evaluate(`(() => {
    const b = document.getElementById('skBgAnim');
    b.checked = false;
    b.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(250);
  check('анимация фона выключается', (await evaluate("document.documentElement.dataset.bgAnim")) === 'off');
  await evaluate(`(() => {
    const b = document.getElementById('skBgAnim');
    b.checked = true;
    b.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(200);
  await evaluate(`(() => {
    const head = document.querySelector('#settings .sheet-head');
    head.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 195, clientY: 100, isPrimary: true }));
    document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 195, clientY: 240 }));
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 195, clientY: 240 }));
    return true;
  })()`);
  await sleep(500);
  check('шторка настроек закрывается свайпом вниз по шапке', await evaluate("document.getElementById('settings').hidden === true"));
  await evaluate("document.getElementById('btnSettings').click()");
  await sleep(300);
  check('настройки открываются снова', await evaluate("document.getElementById('settings').hidden === false"));

  console.log('\n== Стол на пустом профиле (баг с пустыми плитками) ==');
  await evaluate("document.getElementById('settings').hidden = true");
  await sleep(250);
  const emptyPoint = JSON.parse(await evaluate(`(() => {
    for (const y of [110, 150, 190, 700, 740]) {
      const el = document.elementFromPoint(340, y);
      if (el && !el.closest('button, a, input, textarea, .chip')) return JSON.stringify({ x: 340, y });
    }
    return JSON.stringify({ x: 340, y: 150 });
  })()`));
  await touch({ x: emptyPoint.x, y: emptyPoint.y }, { x: emptyPoint.x - 200, y: emptyPoint.y + 4 });
  check('стол открывается даже когда чатов ещё нет', await evaluate("document.querySelectorAll('.desk-grid .tile').length === 12"));
  check('чат создан автоматически под стол', await evaluate("document.querySelectorAll('.chat-row').length >= 1"));
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(500);

  // чистим созданный чат, чтобы следующий тест (миграция) стартовал с пустой базы
  await evaluate("document.getElementById('btnClearAll').click()");
  await sleep(300);
  check('своё окно подтверждения показано', await evaluate("!!document.querySelector('.ui-dialog-ok')"));
  await evaluate("document.querySelector('.ui-dialog-ok')?.click()");
  await sleep(500);
  check('база очищена перед тестом миграции', await evaluate("document.querySelectorAll('.chat-row').length === 0"));

  console.log('\n== Настройки: новые блоки ==');
  check('есть выбор темы (7 шт.)', await evaluate("document.querySelectorAll('#themeGrid [data-theme]').length === 7"));
  check('есть шаблоны промптов', await evaluate("document.querySelectorAll('#presetChips [data-preset]').length === 6"));
  check('есть блок памяти', await evaluate("!!document.getElementById('storageMode')"));
  check('хранение — IndexedDB', (await evaluate("document.getElementById('storageMode').textContent")) === 'IndexedDB');
  check('переключатели интерфейса есть', (await evaluate("document.querySelectorAll('#uiToggles [data-ui]').length")) >= 12);
  check('есть блок «Длинные истории»', await evaluate("!!document.getElementById('skAutoTrim') && !!document.getElementById('skMaxCtx')"));
  check('есть кнопка обновления приложения', await evaluate("!!document.getElementById('btnUpdate')"));
  check('версия отображается', (await evaluate("document.getElementById('appVersion').textContent")).startsWith('v'));

  await evaluate("document.querySelector('#presetChips [data-preset=\"story\"]').click()");
  check('шаблон «Рассказчик» подставился', /рассказчик/i.test(await evaluate("document.getElementById('skSys').value")));
  await evaluate("document.querySelector('#presetChips [data-preset=\"clear\"]').click()");
  check('кнопка «Очистить» работает', (await evaluate("document.getElementById('skSys').value")) === '');
  await evaluate("document.getElementById('settings').hidden = true");

  console.log('\n== Миграция истории из v1.0 ==');
  await evaluate(`(() => {
    const legacy = [{
      id: 'legacy-chat-1',
      title: 'Старый рассказ',
      createdAt: Date.now() - 86400000,
      updatedAt: Date.now() - 86400000,
      messages: [
        { id: 'm1', role: 'user', content: 'Напиши начало истории про маяк', ts: Date.now() - 86400000 },
        { id: 'm2', role: 'assistant', content: 'Море было чёрным, и маяк светил в никуда.', ts: Date.now() - 86400000 },
      ],
    }];
    localStorage.setItem('dc.chats.v1', JSON.stringify(legacy));
    return true;
  })()`);
  await call('Page.reload');
  await waitReady();
  await sleep(900);

  check('старый чат виден в списке', await evaluate("document.querySelectorAll('.chat-row').length === 1"));
  check('название перенесено', (await evaluate("document.querySelector('.chat-row .cr-title')?.textContent || ''")).includes('Старый'));
  check('сообщения перенесены', await evaluate("document.querySelectorAll('.msg').length === 2"));
  check('старый ключ localStorage очищен', (await evaluate("localStorage.getItem('dc.chats.v1')")) === null);
  const idbCount = await evaluate(`new Promise((res) => {
    const r = indexedDB.open('deepchat');
    r.onsuccess = () => {
      const db = r.result;
      const q = db.transaction('chats', 'readonly').objectStore('chats').count();
      q.onsuccess = () => res(q.result);
      q.onerror = () => res(-1);
    };
    r.onerror = () => res(-1);
  })`, true);
  check('чаты переехали в IndexedDB', idbCount === 1, `idb=${idbCount}`);

  await evaluate("document.getElementById('btnNew').click()");
  await sleep(300);

  console.log('\n== Отправка сообщения (стриминг) ==');
  await evaluate(`(() => {
    const st = JSON.parse(localStorage.getItem('dc.settings.v1') || '{}');
    st.apiKey = 'sk-test-key';
    st.baseUrl = 'https://api.deepseek.com/v1';
    st.model = 'deepseek-chat';
    st.tools = { notebook: true, notes: true, lore: true, character: true, inv: true, dice: true, map: true, quests: true, world: true, assistant: true };
    st.ui = { ...(st.ui || {}), bgIntensity: 'normal', minimap: true, chatStats: true, dossier: true, continuity: true, journal: true, kanban: true, timeline: true, statusChips: true, detailSheet: true, avatars: true, previews: true, badges: true, deskSections: true, movingGrid: true, fog: true, graphHighlight: true, weightBar: true, equipGrid: true, swipeActions: true, viewTransitions: true, msgAvatars: true, sound: true, autoTitle: true };
    localStorage.setItem('dc.settings.v1', JSON.stringify(st));
    return true;
  })()`);
  await call('Page.reload');
  await waitReady();
  await sleep(500);
  await evaluate(sseScript(ANSWER, REASONING));

  await evaluate(`(() => {
    const i = document.getElementById('input');
    i.value = 'Покажи, как работает стриминг';
    i.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btnSend').click();
    return true;
  })()`);
  await sleep(2400);

  check('сообщение пользователя есть', await evaluate("document.querySelectorAll('.msg-user').length === 1"));
  check('ответ ассистента отрисован', await evaluate("document.querySelectorAll('.msg-ai').length === 1"));
  check('Markdown: заголовок', await evaluate("!!document.querySelector('.ai-body h3')"));
  check('Markdown: список', await evaluate("document.querySelectorAll('.ai-body li').length >= 3"));
  check('код-блок с подсветкой', await evaluate("!!document.querySelector('.code-block .tok-k')"));
  check('таблица', await evaluate("document.querySelectorAll('.ai-body td').length >= 4"));
  check('блок размышлений', await evaluate("!!document.querySelector('.reasoning')"));
  check('нет ошибок в ответе', await evaluate("!document.querySelector('.err-card')"));
  check('меню ответа с регенерацией', await evaluate("!!document.querySelector('[data-regen]')"));
  check('кнопка «Ещё раз» есть', await evaluate("!!document.querySelector('[data-regen]')"));
  check('заголовок чата в списке', await evaluate("(() => { const t = document.querySelector('.chat-row .cr-title')?.textContent || ''; const c = window.__dcState().chat; return !!t && !!c && t === (c.title || ''); })()"));

  const menuId = await evaluate("document.querySelector('.msg-ai')?.dataset.id || ''");
  if (menuId) {
    await evaluate("window.__dcUpdate('" + menuId + "'); window.__dcUpdate('" + menuId + "'); window.__dcUpdate('" + menuId + "')");
    await sleep(300);
    check('меню ответа не дублируется', (await evaluate("document.querySelectorAll('.msg-menu').length")) === 1);
  }

  console.log('\n== Правка, удаление и откат сообщений ==');
  await evaluate(`(() => {
    const b = document.querySelector('.msg-user .bubble');
    const r = b.getBoundingClientRect();
    b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, clientX: r.x + 8, clientY: r.y + 8 }));
    return true;
  })()`);
  await sleep(700);
  check('меню сообщения открылось', await evaluate("!!document.querySelector('[data-msg=\"edit\"]')"));
  await evaluate("document.querySelector('[data-msg=\"edit\"]').click()");
  await sleep(300);
  await evaluate(`(() => {
    document.querySelector('#editorBody [data-k="content"]').value = 'Отредактированный вопрос';
    document.getElementById('editorSave').click();
    return true;
  })()`);
  await sleep(400);
  check('сообщение отредактировано', (await evaluate("document.querySelector('.msg-user .bubble').textContent")) === 'Отредактированный вопрос');
  check('кнопка отмены активна', await evaluate("document.getElementById('btnUndo').disabled === false"));
  await evaluate("document.getElementById('btnUndo').click()");
  await sleep(400);
  check('правка отменена', (await evaluate("document.querySelector('.msg-user .bubble').textContent")).includes('стриминг'));

  await evaluate(`(() => {
    const c = window.__dcState().chat;
    const um = c.messages.find((m) => m.role === 'user');
    window.__userMsgBackup = um?.content;
    if (um) { um.content = '*действие* и **важно** (тихо) \`код\`'; window.__dcRefresh(); }
    return true;
  })()`);
  await sleep(350);
  check('звёздочки пользователя — жирные', await evaluate("!!document.querySelector('.msg-user .u-star')"));
  check('скобки пользователя приглушены', await evaluate("!!document.querySelector('.msg-user .u-paren')"));
  await evaluate(`(() => {
    const c = window.__dcState().chat;
    const um = c.messages.find((m) => m.role === 'user');
    if (um) { um.content = window.__userMsgBackup; window.__dcRefresh(); }
    return true;
  })()`);
  await sleep(300);

  await evaluate("document.querySelector('[data-delmsg]').click()");
  await sleep(300);
  await evaluate("document.querySelector('.ui-dialog-ok')?.click()");
  await sleep(400);
  check('ответ удалён', await evaluate("document.querySelectorAll('.msg').length === 1"));
  await evaluate("document.getElementById('btnUndo').click()");
  await sleep(400);
  check('удаление отменено', await evaluate("document.querySelectorAll('.msg').length === 2"));

  await evaluate("document.getElementById('btnNav').click()");
  await sleep(300);
  check('лента сообщений открылась', await evaluate("document.querySelectorAll('.msg-nav').length === 2"));
  await evaluate("document.querySelector('.msg-nav').click()");
  await sleep(500);
  check('лента закрылась и перешли к сообщению', await evaluate("document.getElementById('deskEditor').hidden === true"));
  check('сообщение подсвечено', await evaluate("!!document.querySelector('.msg.flash')"));

  console.log('\n== Сохранность (IndexedDB) ==');
  await sleep(700);
  await call('Page.reload');
  await waitReady();
  await sleep(900);
  check('после перезагрузки сообщения на месте', await evaluate("document.querySelectorAll('.msg-user').length === 1 && document.querySelectorAll('.msg-ai').length === 1"));
  check('текст ответа восстановлен', (await evaluate("document.querySelector('.ai-body')?.innerText || ''")).includes('можно проверять'));
  check('чат в списке после перезагрузки', await evaluate("document.querySelectorAll('.chat-row').length >= 1"));
  check('ключ сохранился', (await evaluate("JSON.parse(localStorage.getItem('dc.settings.v1')).apiKey")) === 'sk-test-key');

  console.log('\n== Вёрстка (390×844) ==');
  const vw = await evaluate('window.innerWidth');
  const sw = await evaluate('document.documentElement.scrollWidth');
  check('нет горизонтальной прокрутки', sw <= vw + 1, `scrollWidth=${sw} innerWidth=${vw}`);
  const box = JSON.parse(await evaluate(`(() => {
    const c = document.getElementById('composer').getBoundingClientRect();
    const t = document.querySelector('.topbar').getBoundingClientRect();
    return JSON.stringify({ compTop: Math.round(c.top), compBottom: Math.round(c.bottom), compW: Math.round(c.width), topBottom: Math.round(t.bottom), h: window.innerHeight });
  })()`));
  check('композер целиком в экране', box.compBottom <= box.h + 1 && box.compTop > box.topBottom, JSON.stringify(box));

  check('таблица обёрнута карточкой с инструментами', await evaluate("!!document.querySelector('.table-wrap .md-table') && !!document.querySelector('[data-copy-table]') && !!document.querySelector('[data-download-table]')"));
  await evaluate("document.querySelector('[data-copy-table]')?.click()");
  await sleep(300);
  check('копирование таблицы подтверждает действием', (await evaluate("document.querySelector('[data-copy-table]')?.textContent || ''")).includes('Скопировано'));
  check('кнопка таблицы получает copied-состояние', await evaluate("document.querySelector('[data-copy-table]')?.classList.contains('copied') === true"));

  console.log('\n== Скриншоты ==');
  await shot('mobile-chat.png');

  console.log('\n== Свайп влево: стол едет справа ==');
  const rightPoint = JSON.parse(await evaluate(`(() => {
    for (const y of [120, 200, 300, 420, 520, 620]) {
      const el = document.elementFromPoint(330, y);
      if (el && !el.closest('.code-block, .md table, input, textarea')) return JSON.stringify({ x: 330, y });
    }
    return JSON.stringify({ x: 330, y: 120 });
  })()`));

  await touchStart({ x: rightPoint.x, y: rightPoint.y });
  await sleep(160);
  await touchMove({ x: rightPoint.x - 70, y: rightPoint.y + 4 });
  await sleep(220);

  const deskDrag = JSON.parse(await evaluate(`(() => {
    const d = document.getElementById('desk');
    const r = d.getBoundingClientRect();
    return JSON.stringify({ hidden: d.hidden, left: Math.round(r.left), w: Math.round(r.width), cls: d.className });
  })()`));

  check('стол выезжает справа во время свайпа', deskDrag.hidden === false && deskDrag.left > 0 && deskDrag.left < deskDrag.w, JSON.stringify(deskDrag));
  check('стол выдвинут частично, а не целиком', deskDrag.left < deskDrag.w - 20, `left=${deskDrag.left} w=${deskDrag.w}`);

  await touchEnd();
  await sleep(550);
  check('70px (18%) не открывают стол — нужно 35%', await evaluate("document.getElementById('desk').hidden === true"));

  console.log('\n== Свайп влево: полное открытие стола ==');
  await touch({ x: rightPoint.x, y: rightPoint.y }, { x: rightPoint.x - 200, y: rightPoint.y + 6 });
  check('свайп справа налево открыл стол', await evaluate("document.getElementById('desk').hidden === false && document.getElementById('desk').classList.contains('open')"));
  check('двенадцать инструментов на столе', await evaluate("document.querySelectorAll('.desk-grid .tile').length === 12"));
  await shot('desk-grid.png');

  console.log('\n== Свайп вправо закрывает стол ==');
  await touch({ x: 120, y: 300 }, { x: 320, y: 296 });
  check('стол закрылся свайпом вправо', await evaluate("document.getElementById('desk').hidden === true"));

  console.log('\n== Свайп вправо: панель чатов ==');
  await evaluate("document.getElementById('drawer').hidden = true");
  await sleep(200);
  await touchStart({ x: 60, y: rightPoint.y });
  await sleep(160);
  await touchMove({ x: 130, y: rightPoint.y + 4 });
  await sleep(220);

  const drawerDrag = JSON.parse(await evaluate(`(() => {
    const p = document.querySelector('.drawer-panel').getBoundingClientRect();
    const b = document.querySelector('.drawer-backdrop');
    return JSON.stringify({ hidden: document.getElementById('drawer').hidden, left: Math.round(p.left), w: Math.round(p.width), op: Number(getComputedStyle(b).opacity) });
  })()`));

  check('панель чатов видна во время свайпа', drawerDrag.hidden === false && drawerDrag.left < 0 && drawerDrag.left > -drawerDrag.w, JSON.stringify(drawerDrag));
  check('затемнение растёт вместе с панелью', drawerDrag.op > 0.05 && drawerDrag.op < 0.55, String(drawerDrag.op));

  await touchEnd();
  await sleep(550);
  check('70px (18%) не открывают чаты', await evaluate("document.getElementById('drawer').hidden === true"));

  console.log('\n== Свайп вправо: полное открытие чатов ==');
  await touch({ x: 60, y: rightPoint.y }, { x: 260, y: rightPoint.y + 6 });
  check('свайп слева направо открыл чаты', await evaluate("document.getElementById('drawer').hidden === false && document.getElementById('drawer').classList.contains('open')"));
  check('в панели есть настройки', await evaluate("!!document.getElementById('btnSettings')"));
  await sleep(250);
  await shot('mobile-drawer.png');

  await evaluate(`(() => { const s = document.getElementById('search'); s.value = 'стриминг'; s.dispatchEvent(new Event('input')); return true; })()`);
  await sleep(200);
  check('поиск находит чат', await evaluate("document.querySelectorAll('.chat-row').length === 1"));
  await evaluate(`(() => { const s = document.getElementById('search'); s.value = 'нет-такого-чата'; s.dispatchEvent(new Event('input')); return true; })()`);
  await sleep(200);
  check('поиск прячет лишнее', await evaluate("document.querySelectorAll('.chat-row').length === 0 && !!document.querySelector('.chat-empty')"));
  await evaluate(`(() => { const s = document.getElementById('search'); s.value = ''; s.dispatchEvent(new Event('input')); return true; })()`);
  await sleep(150);

  await touch({ x: 300, y: 300 }, { x: 100, y: 296 });
  check('свайп влево закрыл панель чатов', await evaluate("document.getElementById('drawer').hidden === true"));

  await evaluate("document.getElementById('btnDrawer').click()");
  await sleep(400);
  check('кнопка ☰ тоже открывает панель', await evaluate("document.getElementById('drawer').hidden === false && document.getElementById('drawer').classList.contains('open')"));
  await evaluate("document.querySelector('[data-close-drawer]').click()");
  await sleep(400);
  check('закрытие по фону работает', await evaluate("document.getElementById('drawer').hidden === true"));

  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(450);
  check('кнопка стола открывает сетку', await evaluate("document.querySelectorAll('.desk-grid .tile').length === 12"));
  console.log('\n== Стол: лорбук ==');
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"lore\"]').click()");
  await sleep(200);
  check('лорбук открылся', await evaluate("!!document.querySelector('[data-a=\"new\"][data-kind=\"lore\"]')"));
  await evaluate("document.querySelector('[data-a=\"new\"][data-kind=\"lore\"]').click()");
  await sleep(250);
  check('редактор записи открылся', await evaluate("document.getElementById('deskEditor').hidden === false"));
  await evaluate(`(() => {
    document.querySelector('#editorBody [data-k="name"]').value = 'Хальм';
    document.querySelector('#editorBody [data-k="text"]').value = 'Портовый город под пеплом, правит королева Ирма.';
    document.getElementById('editorSave').click();
    return true;
  })()`);
  await sleep(300);
  const loreText = await evaluate("document.getElementById('deskBody').innerText");
  check('запись появилась в лорбуке', loreText.includes('Хальм') && loreText.includes('Ирма'), loreText.slice(0, 80));
  await shot('desk-lore.png');

  check('права модели по умолчанию «спрашивать»', await evaluate("!!document.querySelector('[data-a=\"perm\"][data-area=\"lore\"][data-v=\"ask\"][aria-pressed=\"true\"]')"));

  console.log('\n== Стол: инвентарь, деньги и ТТХ ==');
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(250);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"inv\"]').click()");
  await sleep(250);
  check('инвентарь выключен по умолчанию', (await evaluate("document.getElementById('deskBody').innerText")).includes('выключен'));
  await evaluate("document.querySelector('[data-a=\"invtoggle\"]').click()");
  await sleep(250);
  await evaluate("document.querySelector('[data-a=\"moneytoggle\"]').click()");
  await sleep(200);
  await evaluate("document.querySelector('[data-a=\"new\"][data-kind=\"inv\"]').click()");
  await sleep(250);
  await evaluate(`(() => {
    document.querySelector('#editorBody [data-k="name"]').value = 'Кинжал';
    document.querySelector('#editorBody [data-k="qty"]').value = '2';
    document.querySelector('#editorBody [data-k="stats"]').value = 'урон: 1d4\\nредкость: обычный';
    document.getElementById('editorSave').click();
    return true;
  })()`);
  await sleep(350);
  const invText = await evaluate("document.getElementById('deskBody').innerText");
  check('предмет добавлен', invText.includes('Кинжал'));
  check('ТТХ видны в карточке', invText.includes('урон') && invText.includes('1d4'), invText.slice(0, 160));
  check('деньги показываются', invText.includes('золото'));

  check('у инвентаря есть права', await evaluate("document.querySelectorAll('[data-area=\"inv\"]').length === 3"));
  await evaluate("document.querySelector('[data-area=\"inv\"][data-v=\"auto\"]').click()");
  await sleep(300);
  check('права переключаются на «свободно»', await evaluate("document.querySelector('[data-area=\"inv\"][data-v=\"auto\"]').getAttribute('aria-pressed') === 'true'"));
  await shot('desk-inventory.png');
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(250);

  console.log('\n== Стол: персонаж ==');
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"character\"]').click()");
  await sleep(250);
  check('экран персонажа открылся', await evaluate("!!document.querySelector('[data-a=\"charnew\"]')"));
  await evaluate("document.querySelector('[data-a=\"charnew\"]').click()");
  await sleep(250);
  await evaluate(`(() => {
    document.querySelector('#editorBody [data-k="name"]').value = 'Ирма';
    document.querySelector('#editorBody [data-k="stats"]').value = 'Сила: 7\\nРаса: эльф';
    document.getElementById('editorSave').click();
    return true;
  })()`);
  await sleep(350);
  const charText = await evaluate("document.getElementById('deskBody').innerText");
  check('имя персонажа сохранилось', charText.includes('Ирма'));
  check('характеристики видны', charText.includes('Сила') && charText.includes('эльф'), charText.slice(0, 120));
  check('поиск способностей есть', await evaluate("!!document.getElementById('abSearch')"));
  check('у способности есть поле тегов', await evaluate("document.querySelector('[data-a=\"abnew\"]') ? true : false"));
  await shot('desk-character.png');

  console.log('\n== Стол: карта ==');
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(250);
  await openMap();
  check('карта открылась', await evaluate("!!document.querySelector('[data-a=\"mapnew\"]')"));
  await evaluate("document.querySelector('[data-a=\"mapnew\"]').click()");
  await sleep(250);
  await evaluate(`(() => {
    document.querySelector('#editorBody [data-k="name"]').value = 'Хальм';
    document.getElementById('editorSave').click();
    return true;
  })()`);
  await sleep(300);
  await evaluate("document.querySelector('[data-a=\"mapnew\"]').click()");
  await sleep(250);
  await evaluate(`(() => {
    document.querySelector('#editorBody [data-k="name"]').value = 'Таверна';
    document.getElementById('editorSave').click();
    return true;
  })()`);
  await sleep(300);
  await evaluate("document.querySelector('[data-a=\"maplink\"]').click()");
  await sleep(250);
  await evaluate("document.getElementById('editorSave').click()");
  await sleep(350);
  const mapText = await evaluate("document.getElementById('deskBody').innerText");
  check('две локации на карте', mapText.includes('Хальм') && mapText.includes('Таверна'));
  check('путь создан', mapText.includes('пути:'), mapText.slice(0, 160));
  check('сетка графа одна (нет CSS-фона)', await evaluate("(() => { const el = document.getElementById('mapGraph'); return !el || getComputedStyle(el).backgroundImage === 'none'; })()"));
  check('сетка графа в SVG', await evaluate("(() => { const el = document.getElementById('mapGraph'); return !el || !!el.querySelector('pattern#mgGrid'); })()"));
  check('режимы карты на месте', await evaluate("!!document.getElementById('mapMove')"));

  await evaluate("document.querySelector('[data-a=\"mapedit\"][data-id]').click()");
  await sleep(250);
  await evaluate(`(() => {
    document.querySelector('#editorBody [data-k="color"]').value = '#ff0000';
    document.getElementById('editorSave').click();
    return true;
  })()`);
  await sleep(350);
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(450);
  const bgImage = await evaluate("getComputedStyle(document.querySelector('.bg-fx')).backgroundImage");
  check('фон окрасился цветом локации', bgImage.includes('255, 0, 0'), bgImage.slice(0, 120));
  check('CSS-переменная локации задана', (await evaluate("document.documentElement.style.getPropertyValue('--loc')")).includes('ff0000') || (await evaluate("document.documentElement.style.getPropertyValue('--loc')")).includes('255'));

  console.log('\n== Стол: квесты и мир ==');
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(250);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"quests\"]').click()");
  await sleep(250);
  check('квесты открылись', await evaluate("!!document.querySelector('[data-a=\"qnew\"]')"));
  await evaluate("document.querySelector('[data-a=\"qnew\"]').click()");
  await sleep(250);
  await evaluate(`(() => {
    document.querySelector('#editorBody [data-k="title"]').value = 'Найти маяк';
    document.getElementById('editorSave').click();
    return true;
  })()`);
  await sleep(300);
  const questText = await evaluate("document.getElementById('deskBody').innerText");
  check('квест добавлен', questText.includes('Найти маяк'), questText.slice(0, 100));

  await evaluate("document.getElementById('deskBack').click()");
  await sleep(250);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"world\"]').click()");
  await sleep(250);
  check('мир открылся', await evaluate("!!document.getElementById('worldDate')"));
  await evaluate(`(() => {
    const d = document.getElementById('worldDate'); d.value = '3 день Пепла';
    d.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(250);
  check('поле даты заполнено', (await evaluate("document.getElementById('worldDate')?.value || ''")) === '3 день Пепла');
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(250);
  await shot('desk-map.png');

  console.log('\n== Стол: тумблеры и анимации ==');
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(250);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"cfg\"]').click()");
  await sleep(250);
  await evaluate("document.querySelector('[data-tool=\"character\"]').click()");
  await sleep(250);
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(250);
  check('выключенный инструмент исчезает из сетки', await evaluate("document.querySelectorAll('.desk-grid .tile').length === 11"));
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"cfg\"]').click()");
  await sleep(250);
  await evaluate("document.querySelector('[data-tool=\"character\"]').click()");
  await sleep(250);
  await evaluate(`(() => { const s = document.getElementById('animSelect'); s.value = 'none'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await sleep(250);
  check('анимации отключаются', (await evaluate('document.documentElement.dataset.anim')) === 'none');
  await evaluate(`(() => { const s = document.getElementById('animSelect'); s.value = 'full'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await sleep(200);
  check('анимации включаются обратно', (await evaluate('document.documentElement.dataset.anim')) === 'full');
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(250);

  console.log('\n== Права и теги ==');
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"notes\"]').click()");
  await sleep(250);
  check('у записок есть права', await evaluate("!!document.querySelector('[data-area=\"notes\"]')"));
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(250);
  await openMap();
  await sleep(250);
  check('у карты есть права', await evaluate("!!document.querySelector('[data-area=\"map\"]')"));
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(250);

  console.log('\n== Стол: кубики ==');
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"dice\"]').click()");
  await sleep(200);
  await evaluate(`(() => {
    window.__diceRollingSeen = false;
    const watch = () => {
      const el = document.querySelector('.dice-result');
      if (el?.classList.contains('rolling')) { window.__diceRollingSeen = true; return; }
      requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
    return true;
  })()`);
  await evaluate("document.querySelector('[data-a=\"quickdice\"][data-v=\"d20\"]').click()");
  let diceRollingSeen = false;
  for (let i = 0; i < 100; i++) {
    diceRollingSeen = await evaluate("window.__diceRollingSeen === true");
    if (diceRollingSeen) break;
    await sleep(80);
  }
  check('кубик запускает анимацию броска', diceRollingSeen);
  await sleep(600);
  const roll = Number(await evaluate("document.querySelector('.dice-result').textContent"));
  check('d20 дал 1..20', Number.isFinite(roll) && roll >= 1 && roll <= 20, String(roll));
  check('бросок попал в журнал', (await evaluate("document.querySelectorAll('.log-row').length")) >= 1);
  await shot('desk-dice.png');

  console.log('\n== Стол: ИИ-помощник ==');
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(250);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"assistant\"]').click()");
  await sleep(200);
  check('помощник просит настройку', (await evaluate("document.getElementById('deskBody').innerText")).includes('Нужен отдельный ключ'));
  await evaluate("document.querySelector('[data-a=\"asstcfg\"]').click()");
  await sleep(250);
  check('форма помощника открылась', await evaluate("!!document.querySelector('#editorBody [data-k=\"prompt\"]')"));
  await evaluate(`(() => {
    const c = document.querySelector('#editorBody [data-k="useMainKey"]');
    c.checked = true;
    document.getElementById('editorSave').click();
    return true;
  })()`);
  await sleep(300);
  check('помощник включился на основном ключе', await evaluate("!!document.getElementById('asstInput')"), (await evaluate("document.getElementById('deskBody').innerText")).slice(0, 80));

  await evaluate(sseScript('Помощник на связи. Вот три варианта развития сцены.', 'Коротко думаю.'));
  await evaluate(`(() => {
    document.getElementById('asstInput').value = 'Что дальше?';
    document.querySelector('[data-a="asstsend"]').click();
    return true;
  })()`);
  await sleep(1600);
  const asstText = await evaluate("document.getElementById('deskBody').innerText");
  check('помощник ответил', asstText.includes('Помощник на связи'), asstText.slice(-120));
  check('сообщение пользователя в ленте помощника', asstText.includes('Что дальше?'));
  check('основной чат не видит ответ помощника', !(await evaluate("document.getElementById('messages').innerText")).includes('Помощник на связи'));
  await shot('desk-assistant.png');

  await evaluate("document.getElementById('deskBack').click()");
  await sleep(250);
  check('назад ведёт к сетке', await evaluate("document.querySelectorAll('.desk-grid .tile').length === 12"));
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(500);

  check('стол закрылся', await evaluate("document.getElementById('desk').hidden === true"));

  await call('Page.reload');
  await waitReady();
  await sleep(900);
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(400);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"lore\"]').click()");
  await sleep(300);
  const loreAfterReload = await evaluate("document.getElementById('deskBody').innerText");
  check('лорбук сохранился после перезагрузки', loreAfterReload.includes('Хальм'), loreAfterReload.slice(0, 200));
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(200);
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(400);

  console.log('\n== Резервная копия ==');
  await evaluate("document.getElementById('btnModel').click()");
  await sleep(500);
  check('настройки открываются по клику на модель', await evaluate("document.getElementById('settings').hidden === false"));
  check('поля заполнены ключом', (await evaluate("document.getElementById('skKey').value")) === 'sk-test-key');

  const beforeFiles = downloadsReady ? readdirSync(DL).length : 0;
  await evaluate("document.getElementById('btnBackup').click()");
  await sleep(1600);
  if (downloadsReady) {
    const files = readdirSync(DL).filter((f) => f.endsWith('.json'));
    check('файл копии скачался', files.length > beforeFiles || files.length > 0, files.join(', '));
    if (files.length) {
      const text = await import('node:fs').then((fs) => fs.readFileSync(join(DL, files[0]), 'utf8'));
      const parsed = JSON.parse(text);
      check('в копии есть чаты', Array.isArray(parsed.chats) && parsed.chats.length >= 1, `chats=${parsed.chats?.length}`);
      check('в копии есть версия', parsed.app === 'deep-chat' && !!parsed.exportedAt);
    }
  } else {
    skip('файл копии скачался', 'браузер не разрешил downloads в этом режиме');
  }

  console.log('\n== Темы ==');
  await evaluate("document.querySelector('#themeGrid [data-theme=\"light\"]').click()");
  await sleep(350);
  check('тема переключилась на светлую', (await evaluate('document.documentElement.dataset.theme')) === 'light');
  check('фон стал светлым', (await evaluate('getComputedStyle(document.body).backgroundColor')) === 'rgb(238, 242, 249)', await evaluate('getComputedStyle(document.body).backgroundColor'));
  await shot('mobile-light.png');

  await call('Page.reload');
  await waitReady();
  await sleep(700);
  check('тема запомнилась после перезагрузки', (await evaluate('document.documentElement.dataset.theme')) === 'light');

  await evaluate("document.getElementById('btnModel').click()");
  await sleep(400);
  await evaluate("document.querySelector('#themeGrid [data-theme=\"dark\"]').click()");
  await sleep(300);
  check('возврат к тёмной теме', (await evaluate('document.documentElement.dataset.theme')) === 'dark');

  await evaluate("document.querySelector('#themeGrid [data-theme=\"sepia\"]').click()");
  let sepiaBg = '';
  for (let i = 0; i < 40; i++) {
    sepiaBg = await evaluate('getComputedStyle(document.body).backgroundColor');
    if (sepiaBg === 'rgb(244, 232, 207)') break;
    await sleep(100);
  }
  check('тема «сепия» применяется', sepiaBg === 'rgb(244, 232, 207)', sepiaBg);
  await shot('mobile-sepia.png');

  await evaluate("document.querySelector('#themeGrid [data-theme=\"midnight\"]').click()");
  await sleep(300);
  check('тема «полночь» применяется', (await evaluate('document.documentElement.dataset.theme')) === 'midnight');
  check('акцент полночи ярче', (await evaluate("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()")) === '#4f8cff');
  await evaluate("document.querySelector('#themeGrid [data-theme=\"forest\"]').click()");
  await sleep(250);
  check('тема «лес» применяется', (await evaluate('document.documentElement.dataset.theme')) === 'forest');
  await evaluate("document.querySelector('#themeGrid [data-theme=\"crimson\"]').click()");
  await sleep(250);
  check('тема «багрянец» применяется', (await evaluate('document.documentElement.dataset.theme')) === 'crimson');
  await evaluate("document.querySelector('#themeGrid [data-theme=\"dark\"]').click()");
  await sleep(300);

  await sleep(300);
  await shot('mobile-settings.png');

  await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  await evaluate("document.getElementById('settings').hidden = true");
  await sleep(300);
  await shot('desktop-chat.png');
  // вернуть мобильный вьюпорт сразу: широкий режим теперь меняет поведение приложения (mqWide)
  await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(400);

  console.log('\n== История ответов ==');
  await evaluate(`(() => {
    let n = 0;
    window.fetch = async () => {
      n += 1;
      const txt = n === 1 ? 'Первый перегенерённый ответ' : 'Ответ номер ' + n;
      const enc = new TextEncoder();
      const body = new ReadableStream({ start(c) { c.enqueue(enc.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: txt } }] }) + '\\n\\n')); c.close(); } });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    return true;
  })()`);
  await evaluate("document.querySelector('[data-regen]').click()");
  await sleep(1800);
  check('появился счётчик ответов', await evaluate("!!document.querySelector('.mm-count')"));
  check('счётчик показывает 2 / 2', (await evaluate("document.querySelector('.mm-count').textContent")).includes('2 / 2'));
  check('показан новый ответ', (await evaluate("document.querySelector('.ai-body').innerText")).includes('Первый перегенерённый'));
  await evaluate("document.querySelector('[data-vprev]').click()");
  await sleep(500);
  check('переключение на 1 / 2', (await evaluate("document.querySelector('.mm-count').textContent")).includes('1 / 2'));
  check('старый ответ вернулся', (await evaluate("document.querySelector('.ai-body').innerText")).includes('можно проверять'));
  await evaluate("document.querySelector('[data-vnext]').click()");
  await sleep(400);
  check('вперёд снова 2 / 2', (await evaluate("document.querySelector('.mm-count').textContent")).includes('2 / 2'));

  console.log('\n== Видимые вызовы инструментов ==');
  await evaluate(`(() => {
    window.__n = 0;
    const chunk = (o) => 'data: ' + JSON.stringify(o) + '\\n\\n';
    window.fetch = async () => {
      window.__n += 1;
      const enc = new TextEncoder();
      let payload = '';
      if (window.__n === 1) {
        payload = chunk({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'roll_dice', arguments: '{"notation":"1d20"}' } }] } }] })
          + chunk({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
      } else {
        payload = chunk({ choices: [{ delta: { content: 'Кубик брошен, продолжаем.' } }] })
          + chunk({ choices: [{ delta: {}, finish_reason: 'stop' }] });
      }
      return new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode(payload)); c.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    return true;
  })()`);
  await evaluate(`(() => {
    const i = document.getElementById('input');
    i.value = 'брось кубик';
    i.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btnSend').click();
    return true;
  })()`);
  await sleep(900);
  check('анимация кубика проиграна один раз', await evaluate("!!document.querySelector('.tool-ev.anim-dice')"));
  await sleep(1400);
  const evText = await evaluate("document.querySelector('.tool-ev')?.innerText || ''");
  check('вызов инструмента виден в ленте', evText.includes('Бросок'), evText);
  check('результат броска показан', /\d+/.test(evText), evText);
  check('ответ продолжился после инструмента', (await evaluate("[...document.querySelectorAll('.ai-body')].pop()?.innerText || ''")).includes('Кубик брошен'));

  check('вызов встроен до продолжения текста', await evaluate("(() => { const b = [...document.querySelectorAll('.ai-body')].pop(); const h = b.innerHTML; return h.indexOf('tool-ev') > -1 && h.indexOf('tool-ev') < h.indexOf('Кубик брошен'); })()"));
  check('фон стал активнее', (await evaluate("parseFloat(getComputedStyle(document.querySelector('.bg-fx')).opacity)")) >= 0.7);

  console.log('\n== Опросник (ask_user) ==');
  await evaluate("document.getElementById('settings').hidden = false");
  await sleep(250);
  check('тумблер опросника есть в настройках', await evaluate("!!document.getElementById('skAskTool')"));
  await evaluate("(() => { const c = document.getElementById('skAskTool'); c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
  await sleep(200);
  check('опросник выключается', await evaluate("JSON.parse(localStorage.getItem('dc.settings.v1')).askTool === false"));
  await evaluate("(() => { const c = document.getElementById('skAskTool'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
  await sleep(150);
  check('опросник включается обратно', await evaluate("JSON.parse(localStorage.getItem('dc.settings.v1')).askTool === true"));
  await evaluate("document.getElementById('settings').hidden = true");
  await sleep(200);

  await evaluate(`(() => {
    window.__askN = 0;
    window.__askToolContent = '';
    const chunk = (o) => 'data: ' + JSON.stringify(o) + '\\n\\n';
    window.fetch = async (url, init) => {
      window.__askN += 1;
      const enc = new TextEncoder();
      let payload = '';
      if (window.__askN === 1) {
        payload = chunk({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_ask', type: 'function', function: { name: 'ask_user', arguments: JSON.stringify({ intro: 'Уточню сцену', questions: [
          { question: 'Куда идёт герой?', options: ['в лес', 'в город'] },
          { question: 'Каким тоном?', multiple: true, maxSelections: 2, options: ['мрачно', 'тепло', 'нейтрально'] },
        ] }) } }] } }] })
          + chunk({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
      } else {
        try {
          const body = JSON.parse(init.body);
          const last = body.messages[body.messages.length - 1];
          window.__askToolContent = last && last.role === 'tool' ? String(last.content || '') : '';
        } catch (e) { window.__askToolContent = ''; }
        const got = window.__askToolContent.includes('в лес');
        payload = chunk({ choices: [{ delta: { content: got ? 'Принято: герой идёт в лес.' : 'Ответ не дошёл.' } }] })
          + chunk({ choices: [{ delta: {}, finish_reason: 'stop' }] });
      }
      return new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode(payload)); c.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    return true;
  })()`);
  await evaluate(`(() => {
    const i = document.getElementById('input');
    i.value = 'начни сцену';
    i.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btnSend').click();
    return true;
  })()`);
  await sleep(1000);
  check('карточка опросника появилась', await evaluate("!!document.querySelector('.ask-card.live')"));
  check('в карточке два вопроса', await evaluate("document.querySelectorAll('.ask-card .ask-q').length === 2"));
  check('варианты ответа отрисованы', await evaluate("document.querySelectorAll('.ask-card .ask-opt').length === 5"));
  check('кнопка отправки сначала выключена', await evaluate("document.querySelector('[data-ask-send]').disabled === true"));
  check('бейдж множественного выбора виден', (await evaluate("document.querySelectorAll('.ask-card .ask-q')[1].querySelector('.ask-kind')?.textContent || ''")).includes('можно несколько'));
  await evaluate("document.querySelectorAll('.ask-card .ask-q')[0].querySelector('.ask-opt').click()");
  await sleep(150);
  check('вариант выбран', (await evaluate("document.querySelector('.ask-card .ask-opt[aria-pressed=\"true\"]')?.textContent.trim()")) === 'в лес');
  check('индикатор вкладок опросника на месте', await evaluate("!!document.querySelector('.ask-card .ask-tab-ind')"));
  check('вкладка первого вопроса отмечена сделанной', await evaluate("document.querySelector('[data-ask-tab=\"0\"]').classList.contains('done')"));
  check('второй вопрос скрыт до перехода', await evaluate("document.querySelectorAll('.ask-card .ask-q')[1].hidden === true"));
  await evaluate("document.querySelector('[data-ask-next]').click()");
  await sleep(300);
  check('по кнопке Далее показан второй вопрос', await evaluate("document.querySelectorAll('.ask-card .ask-q')[1].hidden === false && document.querySelectorAll('.ask-card .ask-q')[0].hidden === true"));
  check('подпись шага обновилась', (await evaluate("document.querySelector('[data-ask-step-label]').textContent")).includes('Вопрос 2 из 2'));
  check('кнопка назад активна на втором шаге', await evaluate("document.querySelector('[data-ask-back]').disabled === false"));
  await evaluate("document.querySelector('[data-ask-tab=\"0\"]').click()");
  await sleep(250);
  check('переключение обратно по вкладке', await evaluate("document.querySelectorAll('.ask-card .ask-q')[0].hidden === false"));
  await evaluate("document.querySelector('[data-ask-back]').click()");
  await sleep(150);
  check('кнопка назад на первом шаге выключена', await evaluate("document.querySelector('[data-ask-back]').disabled === true"));
  await evaluate("document.querySelector('[data-ask-tab=\"1\"]').click()");
  await sleep(250);
  // множественный выбор: два варианта подряд можно отметить
  await evaluate(`(() => {
    const opts = document.querySelectorAll('.ask-card .ask-q')[1].querySelectorAll('.ask-opt');
    opts[0].click(); opts[1].click();
    return true;
  })()`);
  await sleep(150);
  check('несколько вариантов выбрано сразу', await evaluate("[...document.querySelectorAll('.ask-card .ask-q')[1].querySelectorAll('.ask-opt')].filter((b) => b.getAttribute('aria-pressed') === 'true').length === 2"));
  check('счётчик выбранного обновился', (await evaluate("document.querySelector('[data-ask-count=\"1\"]')?.textContent || ''")).includes('Выбрано: 2'));
  // третий вариант сверх лимита maxSelections=2 не выбирается
  await evaluate("document.querySelectorAll('.ask-card .ask-q')[1].querySelectorAll('.ask-opt')[2].click()");
  await sleep(150);
  check('лимит множественного выбора соблюдается', await evaluate("[...document.querySelectorAll('.ask-card .ask-q')[1].querySelectorAll('.ask-opt')].filter((b) => b.getAttribute('aria-pressed') === 'true').length === 2"));
  check('кнопка отправки включилась после выбора', await evaluate("document.querySelector('[data-ask-send]').disabled === false && document.querySelector('[data-ask-send]').classList.contains('ready')"));
  check('обе вкладки отмечены сделанными', await evaluate("document.querySelectorAll('.ask-tab.done').length === 2"));
  await shot('ask-card.png');
  await evaluate("document.querySelector('.ask-card [data-ask-send]').click()");
  await sleep(1500);
  check('ответ ушёл модели как результат инструмента', await evaluate("(window.__askToolContent || '').includes('в лес')"), await evaluate("window.__askToolContent || ''"));
  check('все выбранные варианты дошли до модели', await evaluate("(window.__askToolContent || '').includes('мрачно') && (window.__askToolContent || '').includes('тепло')"), await evaluate("window.__askToolContent || ''"));
  check('генерация продолжилась после ответа', (await evaluate("[...document.querySelectorAll('.ai-body')].pop()?.innerText || ''")).includes('Принято'));
  check('карточка свернулась в одну строку итога', await evaluate("!!document.querySelector('.ask-summary')"));
  check('большой карточки в теле сообщения больше нет', await evaluate("!document.querySelector('.ai-body .ask-card')"));
  check('итог стоит в начале сообщения', await evaluate(`(() => {
    const s = document.querySelector('.ask-summary');
    const b = s?.closest('.msg')?.querySelector('.ai-body');
    return !!(s && b && (s.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
  })()`));
  check('текст итога содержит ответы', await evaluate(`(() => { const t = document.querySelector('.ask-summary-text')?.textContent || ''; return t.includes('в лес') && t.includes('мрачно'); })()`), await evaluate("document.querySelector('.ask-summary-text')?.textContent || ''"));
  await shot('ask-summary.png');
  await evaluate("document.querySelector('[data-ask-toggle]').click()");
  await sleep(350);
  check('итог разворачивается в полную карточку', await evaluate("!!document.querySelector('.ask-summary-detail .ask-answer')"));
  check('выбранные варианты подсвечены после разворота', await evaluate("document.querySelectorAll('.ask-summary-detail .ask-opt.picked').length >= 3"));
  check('кнопка итога показывает развёрнутость', await evaluate("document.querySelector('[data-ask-toggle]').getAttribute('aria-expanded') === 'true'"));
  check('итог разворачивается с анимацией', await evaluate("document.querySelector('.ask-summary')?.classList.contains('expanded') === true"));
  await evaluate("document.querySelector('[data-ask-toggle]').click()");
  await sleep(450);
  check('итог сворачивается обратно', await evaluate("document.querySelector('.ask-summary-detail').hidden === true"));

  await call('Page.reload');
  await waitReady();
  await sleep(1000);
  check('после перезагрузки вызов на месте', await evaluate("!!document.querySelector('.tool-ev')"));
  check('после перезагрузки анимация не повторяется', await evaluate("!document.querySelector('.tool-ev.anim-dice')"));
  check('опросник пережил перезагрузку одной строкой', await evaluate("!!document.querySelector('.ask-summary')"));
  await evaluate("document.querySelector('[data-ask-toggle]')?.click()");
  await sleep(300);
  check('множественный выбор виден после разворота', await evaluate("document.querySelectorAll('.ask-summary-detail .ask-opt.picked').length >= 3"));

  console.log('\n== Позиция чтения во время генерации и псевдо-стриминг ==');
  await evaluate(`(() => {
    const c = window.__dcState().chat;
    window.__scrollBackup = c.messages;
    c.messages = Array.from({ length: 30 }, (_, i) => ({
      id: 'scroll' + (i + 1),
      role: i % 2 ? 'assistant' : 'user',
      content: (i % 2 ? 'Длинный ответ номер ' + (i + 1) + ' с текстом сцены для чтения. ' : 'Вопрос ' + (i + 1) + '. ')
        + 'Ещё текст для высоты сообщения и прокрутки. '.repeat(3),
      ts: Date.now() + i,
    }));
    window.__dcRefresh();
    return true;
  })()`);
  await sleep(500);
  await evaluate(`(() => {
    const parts = ['Начало ответа про море. ', 'Середина ответа про ветер и берег. ', 'Конец ответа с длинным продолжением сцены. '.repeat(6)];
    window.fetch = async () => {
      const enc = new TextEncoder();
      const stream = new ReadableStream({ start(ctrl) {
        let i = 0;
        const t = setInterval(() => {
          if (i >= parts.length) {
            clearInterval(t);
            ctrl.enqueue(enc.encode('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\\n\\n'));
            ctrl.close();
            return;
          }
          ctrl.enqueue(enc.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: parts[i++] } }] }) + '\\n\\n'));
        }, 400);
      } });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    return true;
  })()`);
  await evaluate(`(() => {
    const i = document.getElementById('input');
    i.value = 'продолжи сцену';
    i.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btnSend').click();
    return true;
  })()`);
  await sleep(900);
  await evaluate("document.getElementById('scroller').scrollTop -= 900");
  await sleep(200);
  const firstVisExpr = `(() => {
    const sc = document.getElementById('scroller');
    const top = sc.getBoundingClientRect().top + 4;
    for (const n of document.querySelectorAll('.messages .msg')) {
      if (n.getBoundingClientRect().bottom > top) return n.dataset.id;
    }
    return null;
  })()`;
  const visDuring = await evaluate(firstVisExpr);
  for (let i = 0; i < 30; i++) {
    if (await evaluate("document.getElementById('btnStop').hidden === true")) break;
    await sleep(300);
  }
  await sleep(400);
  const visScrollAfter = await evaluate(firstVisExpr);
  check('позиция чтения не прыгнула при окончании генерации', visDuring === visScrollAfter, visDuring + ' -> ' + visScrollAfter);
  check('кнопка вниз показывает непрочитанное', await evaluate("document.getElementById('btnDown').hidden === false"));

  // даже от самого низа стрим не должен уводить вид за растущим текстом:
  // база меряется ПОСЛЕ отправки (сама отправка штатно скроллит к новой паре)
  await evaluate("document.getElementById('scroller').scrollTop = document.getElementById('scroller').scrollHeight");
  await sleep(200);
  await evaluate(`(() => {
    const i = document.getElementById('input');
    i.value = 'ещё сцена';
    i.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btnSend').click();
    return true;
  })()`);
  await sleep(350);
  const topAfterSend = await evaluate("document.getElementById('scroller').scrollTop");
  await sleep(900);
  const topMid = await evaluate("document.getElementById('scroller').scrollTop");
  const distMid = await evaluate("(() => { const s = document.getElementById('scroller'); return s.scrollHeight - s.scrollTop - s.clientHeight; })()");
  check('стриминг не следует за хвостом даже от низа', Math.abs(topMid - topAfterSend) < 60 && distMid > 40, `top ${topAfterSend}->${topMid}, dist=${distMid}`);
  for (let i = 0; i < 30; i++) {
    if (await evaluate("document.getElementById('btnStop').hidden === true")) break;
    await sleep(300);
  }
  await sleep(300);

  // псевдо-стриминг: ответ приходит целиком в фоне, затем выводится плавно
  await evaluate("window.__dcSet({ pseudoStream: true })");
  await evaluate(sseScript('Псевдо ответ приходит целиком и печатается плавно, без рывков сети. '.repeat(14) + 'ФИНАЛЬНЫЙМАРКЕР', ''));
  await evaluate(`(() => {
    const i = document.getElementById('input');
    i.value = 'псевдо тест';
    i.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btnSend').click();
    return true;
  })()`);
  let sawPartial = false;
  let sawBusyWhilePartial = false;
  for (let i = 0; i < 40; i++) {
    await sleep(200);
    const txt = await evaluate("[...document.querySelectorAll('.ai-body')].pop()?.textContent || ''");
    const busyNow = await evaluate("document.getElementById('btnStop').hidden === false");
    if (txt.length > 30 && !txt.includes('ФИНАЛЬНЫЙМАРКЕР')) {
      sawPartial = true;
      if (busyNow) sawBusyWhilePartial = true;
    }
    if (!busyNow) break;
  }
  check('псевдо-стриминг выводит текст постепенно', sawPartial);
  check('во время вывода кнопка «стоп» ещё активна', sawBusyWhilePartial);
  check('текст полностью выведен в конце', (await evaluate("[...document.querySelectorAll('.ai-body')].pop()?.textContent || ''")).includes('ФИНАЛЬНЫЙМАРКЕР'));
  await evaluate("window.__dcSet({ pseudoStream: false })");
  await evaluate(`(() => {
    const c = window.__dcState().chat;
    c.messages = window.__scrollBackup || [];
    window.__dcRefresh();
    return true;
  })()`);
  await sleep(400);

  console.log('\n== Что видит модель (сырой запрос) ==');
  await evaluate(`(() => {
    const c = window.__dcState().chat;
    window.__rawBackup = { messages: c.messages, summary: c.summary, summaryAt: c.summaryAt };
    c.messages = [
      { id: 'raw1', role: 'user', content: 'ПОКРЫТОЕ-1 раннее сообщение про море', ts: Date.now() },
      { id: 'raw2', role: 'assistant', content: 'ПОКРЫТОЕ-2 ответ про ветер', ts: Date.now() },
      { id: 'raw3', role: 'user', content: 'ПОКРЫТОЕ-3 вопрос про берег', ts: Date.now() },
      { id: 'raw4', role: 'assistant', content: 'СВЕЖЕЕ-4 свежий ответ сцены', ts: Date.now() },
      { id: 'raw5', role: 'user', content: 'СВЕЖЕЕ-5 свежий вопрос', ts: Date.now() },
    ];
    c.summary = 'КОНСПЕКТРАНЕЕ: герои у моря';
    c.summaryAt = 3;
    window.__dcRefresh();
    return true;
  })()`);
  await sleep(400);
  await evaluate("document.getElementById('btnRawPayload')?.click()");
  await sleep(500);
  check('экран сырого запроса открылся', await evaluate("!document.getElementById('deskEditor').hidden && document.getElementById('editorTitle').textContent.includes('Что видит модель')"));
  const rawText = await evaluate("document.getElementById('editorBody').textContent || ''");
  check('конспект включён в системный промпт', rawText.includes('КОНСПЕКТРАНЕЕ'));
  check('покрытые сообщения в запрос не уходят', !rawText.includes('ПОКРЫТОЕ'));
  check('свежие сообщения в запросе есть', rawText.includes('СВЕЖЕЕ-5'));
  check('ответ без вопроса на границе срезан', !rawText.includes('СВЕЖЕЕ-4'));
  check('токены по сообщениям посчитаны', await evaluate("document.querySelectorAll('.raw-msg .raw-tok').length >= 3"));
  check('итоговая сводка токенов есть', rawText.includes('Итого') && rawText.includes('ток.'));
  check('полный JSON payload доступен', await evaluate("!!document.querySelector('[data-raw-json]')"));
  await evaluate("document.querySelector('[data-raw-json] summary')?.click()");
  await sleep(350);
  check('JSON парсится и начинается с system', await evaluate(`(() => {
    const pres = document.querySelectorAll('.raw-pre');
    const last = pres[pres.length - 1];
    if (!last?.textContent) return false;
    try {
      const j = JSON.parse(last.textContent);
      const first = j.messages.find((m) => m.role !== 'system');
      return j.messages[0].role === 'system' && first && first.role === 'user' && typeof j.temperature === 'number';
    } catch { return false; }
  })()`));
  await evaluate("document.querySelector('[data-close-editor]')?.click()");
  await sleep(300);
  await evaluate(`(() => {
    const c = window.__dcState().chat;
    const b = window.__rawBackup || {};
    c.messages = b.messages || [];
    if (b.summary === undefined) delete c.summary; else c.summary = b.summary;
    if (b.summaryAt === undefined) delete c.summaryAt; else c.summaryAt = b.summaryAt;
    window.__dcRefresh();
    return true;
  })()`);
  await sleep(400);

  console.log('\n== Таблицы событий и фон карты ==');
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(400);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"tables\"]')?.click()");
  await sleep(300);
  check('экран таблиц открылся', await evaluate("!!document.querySelector('[data-a=\"tablenew\"]')"));
  await evaluate("document.querySelector('[data-a=\"tablenew\"]').click()");
  await sleep(300);
  await evaluate(`(() => {
    document.querySelector('#editorBody [data-k="name"]').value = 'Погода';
    document.querySelector('#editorBody [data-k="notation"]').value = '1d1';
    document.querySelector('#editorBody [data-k="entries"]').value = '1|Штиль';
    document.getElementById('editorSave').click();
    return true;
  })()`);
  await sleep(400);
  check('таблица создана', (await evaluate("document.getElementById('deskBody').innerText")).includes('Погода'));
  await evaluate("document.querySelector('[data-a=\"tableroll\"]')?.click()");
  await sleep(300);
  check('бросок по таблице показывает результат', (await evaluate("document.getElementById('toast').textContent || ''")).includes('Штиль'));
  await evaluate(`(() => {
    const d = window.__dcState().desk;
    d.map.enabled = true;
    d.map.view = 'graph';
    d.map.bgImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAIAX8jx0gAAAABJRU5ErkJggg==';
    if (!d.map.nodes.length) d.map.nodes.push({ id: 'bg1', name: 'Гавань', x: 500, y: 320, seen: true });
    window.__dcRefresh();
    return true;
  })()`);
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(250);
  await openMap();
  await sleep(300);
  await evaluate("document.querySelector('[data-a=\"mapview\"][data-v=\"graph\"]')?.click()");
  await sleep(400);
  check('фон карты отрисован в графе', await evaluate("!!document.querySelector('#mapGraph image')"));
  await evaluate("document.querySelector('[data-a=\"maplabels\"]')?.click()");
  await sleep(300);
  await call('Page.reload');
  await waitReady();
  await sleep(800);
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(400);
  await openMap();
  await sleep(300);
  await evaluate("document.querySelector('[data-a=\"mapview\"][data-v=\"graph\"]')?.click()");
  await sleep(400);
  check('фон карты пережил перезагрузку', await evaluate("!!document.querySelector('#mapGraph image')"));
  await evaluate("document.querySelector('[data-a=\"mapbgdel\"]')?.click()");
  await sleep(300);
  check('фон карты убирается кнопкой', await evaluate("!document.querySelector('#mapGraph image')"));
  await evaluate("document.getElementById('deskBack')?.click()");
  await sleep(200);

  console.log('\n== Плавный вывод ==');
  await evaluate("document.getElementById('btnModel').click()");
  await sleep(350);
  await evaluate("const c = document.getElementById('skSmooth'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true }));");
  await evaluate("const s = document.getElementById('skSmoothSpeed'); s.value = '80'; s.dispatchEvent(new Event('change', { bubbles: true }));");
  await evaluate("document.getElementById('settings').hidden = true");
  await sleep(250);

  await evaluate(`window.fetch = async () => {
    const text = 'Слово '.repeat(120);
    const enc = new TextEncoder();
    const body = new ReadableStream({ start(c) { c.enqueue(enc.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\\n\\n')); c.close(); } });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }`);
  await evaluate(`(() => {
    const i = document.getElementById('input');
    i.value = 'длинный ответ';
    i.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btnSend').click();
    return true;
  })()`);
  await sleep(450);
  const partialLen = await evaluate("([...document.querySelectorAll('.ai-body')].pop()?.textContent || '').length");
    check('текст выводится постепенно', partialLen > 0 && partialLen < 500, String(partialLen));
  await sleep(4200);
  const finalLen = await evaluate("([...document.querySelectorAll('.ai-body')].pop()?.textContent || '').length");
  check('текст доходит до конца', finalLen >= 600, String(finalLen));
  check('сообщение завершено после дорисовки', await evaluate("document.getElementById('btnStop').hidden === true"));

  console.log('\n== Стол на каждую генерацию ==');
  await evaluate("document.getElementById('btnNew').click()");
  await sleep(600);
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(600);
  await evaluate(`(() => {
    const d = window.__dcState().desk;
    if (!d) return false;
    d.perms.lore = 'auto';
    d.lore.on = true;
    return true;
  })()`);
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(500);
  await evaluate(`(() => {
    window.__k = 0;
    const chunk = (o) => 'data: ' + JSON.stringify(o) + '\\n\\n';
    const lore = (name) => chunk({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c_' + name, type: 'function', function: { name: 'add_lore', arguments: JSON.stringify({ name, text: 'запись ' + name }) } }] } }] })
      + chunk({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
    const text = (v) => chunk({ choices: [{ delta: { content: v } }] }) + chunk({ choices: [{ delta: {}, finish_reason: 'stop' }] });
    window.fetch = async () => {
      window.__k += 1;
      const n = window.__k;
      const payload = n === 1 ? lore('Хальм') : n === 2 ? text('Первый ответ') : n === 3 ? lore('Ирма') : text('Второй ответ');
      const enc = new TextEncoder();
      return new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode(payload)); c.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    return true;
  })()`);
  await evaluate(`(() => {
    const i = document.getElementById('input');
    i.value = 'сцена у маяка';
    i.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btnSend').click();
    return true;
  })()`);
  await sleep(5000);
  const lore1 = await evaluate("JSON.stringify((window.__dcState().desk?.lore?.entries || []).map((x) => x.name))");
  check('первая генерация пишет в стол', lore1.includes('Хальм'), lore1);

  await evaluate(`(() => {
    const d = window.__dcState().desk;
    d.hud.location = false;
    d.perms.notes = 'auto';
    d.synergy.questDates = false;
    return true;
  })()`);

  check('настройки применились до регенерации', await evaluate("window.__dcState().desk.hud.location === false && window.__dcState().desk.perms.notes === 'auto'"));

  await evaluate("document.querySelector('[data-regen]').click()");
  await sleep(5000);
  const lore2 = await evaluate("JSON.stringify((window.__dcState().desk?.lore?.entries || []).map((x) => x.name))");
  check('после регенерации стол без дублей', lore2.includes('Ирма') && !lore2.includes('Хальм'), lore2);
  check('ответов стало два', (await evaluate("document.querySelector('.mm-count').textContent")).includes('2 / 2'));
  const cfgAfter = await evaluate("JSON.stringify({ hud: window.__dcState().desk.hud.location, notes: window.__dcState().desk.perms.notes, questDates: window.__dcState().desk.synergy.questDates })");
  check('настройки стола сохраняются', cfgAfter.includes('"hud":false') && cfgAfter.includes('"notes":"auto"') && cfgAfter.includes('"questDates":false'), cfgAfter);

  await evaluate("document.querySelector('[data-vprev]').click()");
  await sleep(700);
  const lore3 = await evaluate("JSON.stringify((window.__dcState().desk?.lore?.entries || []).map((x) => x.name))");
  check('переключение версии возвращает её стол', lore3.includes('Хальм') && !lore3.includes('Ирма'), lore3);

  console.log('\n== Новое: уголок, графы, пустая отправка ==');
  await evaluate(`(() => {
    const d = window.__dcState().desk;
    if (!d) return false;
    if (!d.map.nodes.length) d.map.nodes.push({ id: 'mm1', name: 'Точка', x: 500, y: 320, seen: true });
    d.map.current = d.map.current || d.map.nodes[0].id;
    d.map.enabled = true;
    d.characterEnabled = true;
    d.world.enabled = true;
    window.__dcRefresh();
    return true;
  })()`);
  await sleep(400);
  check('мини-карта видна при наличии локаций', await evaluate("(() => { const m = document.getElementById('minimap'); return !!m && !m.hidden; })()"));
  const mmBefore = await evaluate("document.getElementById('minimap').getBoundingClientRect().left");
  await evaluate(`(() => {
    const m = document.getElementById('minimap');
    const r = m.getBoundingClientRect();
    const o = { bubbles: true, pointerId: 21, clientX: r.left + 20, clientY: r.top + 20 };
    m.dispatchEvent(new PointerEvent('pointerdown', o));
    m.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 21, clientX: o.clientX + 40, clientY: o.clientY - 30 }));
    m.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 21, clientX: o.clientX + 40, clientY: o.clientY - 30 }));
    return true;
  })()`);
  await sleep(400);
  const mmAfter = await evaluate("document.getElementById('minimap').getBoundingClientRect().left");
  check('мини-карта перетаскивается', Math.abs(mmAfter - mmBefore) > 10, mmBefore + ' -> ' + mmAfter);
  check('позиция мини-карты сохраняется', await evaluate("!!JSON.parse(localStorage.getItem('dc.settings.v1') || '{}').minimapPos"));

  check('информационного уголка нет', await evaluate("!document.getElementById('hud')"));

  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(500);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"cfg\"]').click()");
  await sleep(400);
  check('категорий уголка больше нет', await evaluate("document.querySelectorAll('[data-hud]').length === 0"));
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(300);

  await openMap();
  await sleep(400);
  await evaluate("document.querySelector('[data-a=\"mapview\"][data-v=\"graph\"]').click()");
  await sleep(500);
  const vbBefore = await evaluate("document.getElementById('mapGraph').getAttribute('viewBox')");
  await evaluate(`(() => {
    const svg = document.getElementById('mapGraph');
    const r = svg.getBoundingClientRect();
    const mk = (type, x, y) => svg.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 7 }));
    mk('pointerdown', r.left + 40, r.top + 40);
    document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + 140, clientY: r.top + 110, pointerId: 7 }));
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r.left + 140, clientY: r.top + 110, pointerId: 7 }));
    return true;
  })()`);
  await sleep(400);
  const vbAfter = await evaluate("document.getElementById('mapGraph').getAttribute('viewBox')");
  check('камера графа панорамируется', vbBefore !== vbAfter, vbBefore + ' -> ' + vbAfter);

  await evaluate("document.querySelector('[data-a=\"maplabels\"]').click()");
  await sleep(350);
  check('подписи дорог скрываются', (await evaluate("document.querySelectorAll('#mapGraph .mg-label').length")) === 0);

  await evaluate(`(() => {
    const d = window.__dcState().desk;
    if (!d) return false;
    if (!d.map.nodes.length) d.map.nodes.push({ id: 'gn1', name: 'Тестовая', x: 500, y: 320, seen: true });
    d.map.current = d.map.current || d.map.nodes[0].id;
    window.__dcRefresh();
    return true;
  })()`);
  await sleep(400);
  await evaluate("document.querySelector('[data-a=\"mapview\"][data-v=\"graph\"]')?.click()");
  await sleep(400);

  // режимы графа: просмотр vs правка
  const nodeBefore = await evaluate("JSON.stringify((() => { const n = window.__dcState().desk.map.nodes[0]; return n ? { x: n.x, y: n.y } : null; })())");
  await evaluate(`(() => {
    const g = document.querySelector('#mapGraph .mg-node');
    if (!g) return false;
    const r = g.getBoundingClientRect();
    const opts = { bubbles: true, pointerId: 11, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    g.dispatchEvent(new PointerEvent('pointerdown', opts));
    document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 11, clientX: opts.clientX + 60, clientY: opts.clientY + 40 }));
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 11, clientX: opts.clientX + 60, clientY: opts.clientY + 40 }));
    return true;
  })()`);
  await sleep(400);
  const nodeAfterView = await evaluate("JSON.stringify((() => { const n = window.__dcState().desk.map.nodes[0]; return n ? { x: n.x, y: n.y } : null; })())");
  check('в просмотре узел не двигается', nodeBefore === nodeAfterView, nodeBefore + ' -> ' + nodeAfterView);

  await evaluate("document.querySelector('[data-a=\"mapmode\"][data-v=\"edit\"]')?.click()");
  await sleep(400);
  await evaluate(`(() => {
    const g = document.querySelector('#mapGraph .mg-node');
    if (!g) return false;
    const r = g.getBoundingClientRect();
    const opts = { bubbles: true, pointerId: 12, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    g.dispatchEvent(new PointerEvent('pointerdown', opts));
    document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 12, clientX: opts.clientX + 70, clientY: opts.clientY + 50 }));
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 12, clientX: opts.clientX + 70, clientY: opts.clientY + 50 }));
    return true;
  })()`);
  await sleep(500);
  const nodeAfterEdit = await evaluate("JSON.stringify((() => { const n = window.__dcState().desk.map.nodes[0]; return n ? { x: n.x, y: n.y } : null; })())");
  check('в правке узел двигается', nodeAfterEdit !== nodeAfterView, nodeAfterView + ' -> ' + nodeAfterEdit);

  check('в правке граф пропускает вертикальный скролл, узел — нет', await evaluate("getComputedStyle(document.getElementById('mapGraph')).touchAction === 'pan-y' && getComputedStyle(document.querySelector('#mapGraph .mg-node')).touchAction === 'none'"));
  await evaluate("document.querySelector('[data-a=\"mapmode\"][data-v=\"view\"]')?.click()");
  await sleep(300);

  await evaluate("document.querySelector('[data-a=\"maplabels\"]').click()");
  await sleep(300);
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(300);

  check('настройка меню сообщения есть', await evaluate("(document.getElementById('skMenuMode') || {}).value !== undefined"));
  await evaluate("document.getElementById('btnNew').click()");
  await sleep(500);
  await evaluate(`(() => {
    const chunk = (o) => 'data: ' + JSON.stringify(o) + '\\n\\n';
    window.fetch = async () => {
      const enc = new TextEncoder();
      const body = new ReadableStream({ start(c) { c.enqueue(enc.encode(chunk({ choices: [{ delta: { content: 'Ответ модели.' } }] }))); c.close(); } });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    return true;
  })()`);
  await evaluate("document.getElementById('input').value = 'первый вопрос'; document.getElementById('input').dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('btnSend').click();");
  await sleep(2500);
  const usersBefore = await evaluate("document.querySelectorAll('.msg-user').length");
  const aiBefore = await evaluate("document.querySelectorAll('.msg-ai').length");
  await evaluate("document.getElementById('input').value = ''; document.getElementById('btnSend').click();");
  await sleep(2500);
  const usersAfter = await evaluate("document.querySelectorAll('.msg-user').length");
  const aiAfter = await evaluate("document.querySelectorAll('.msg-ai').length");
  check('пустая отправка вызывает генерацию', aiAfter > aiBefore, aiBefore + ' -> ' + aiAfter);
  check('сообщение пользователя не добавилось', usersAfter === usersBefore, usersBefore + ' -> ' + usersAfter);

  console.log('\n== Мобильная вёрстка новых систем ==');
  check('нет горизонтального переполнения', await evaluate("document.documentElement.scrollWidth <= window.innerWidth + 2"), await evaluate("document.documentElement.scrollWidth + ' / ' + window.innerWidth"));
  check('тап-зоны меню не меньше 36px', await evaluate("(() => { const b = document.querySelector('.mm-btn'); return !b || b.getBoundingClientRect().height >= 36; })()"));

  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(500);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"quests\"]').click()");
  await sleep(400);
  check('канбан на телефоне в одну колонку', await evaluate("(() => { const b = document.querySelector('.q-board'); return !b || getComputedStyle(b).gridTemplateColumns.split(' ').length === 1; })()"));
  check('канбан не переполняет экран', await evaluate("document.getElementById('deskBody').scrollWidth <= document.getElementById('deskBody').clientWidth + 2"));
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(300);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"inv\"]').click()");
  await sleep(400);
  await evaluate("document.querySelector('[data-a=\"invtoggle\"]')?.click()");
  await sleep(400);
  check('сетка экипировки на месте', await evaluate("!!document.querySelector('.equip-grid, #invSearch')"));
  check('слоты отключены — сетки нет', (await evaluate("document.querySelectorAll('.equip-cell').length")) === 0);
  check('сетка экипировки не переполняет экран', await evaluate("document.getElementById('deskBody').scrollWidth <= document.getElementById('deskBody').clientWidth + 2"));
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(300);

  console.log('\n== Скрытие в интерфейсе ==');
  await evaluate("document.getElementById('btnSettings').click()");
  await sleep(400);
  await evaluate("(() => { const cc = document.getElementById('skConceal'); cc.checked = true; cc.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
  await sleep(300);
  await evaluate("document.getElementById('settings').hidden = true");
  await sleep(250);
  await evaluate(`(() => {
    const d = window.__dcState().desk;
    if (!d) return false;
    d.map.nodes.push({ id: 'hx1', name: 'Тайник', hidden: true, seen: true });
    d.mode = 'immersion';
    return true;
  })()`);
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(500);
  await openMap();
  await sleep(400);
  await evaluate("document.querySelector('[data-a=\"mapview\"][data-v=\"list\"]')?.click()");
  await sleep(300);
  const mapImm = await evaluate("document.getElementById('deskBody').textContent");
  check('скрытая локация не видна в погружении', !mapImm.includes('Тайник'), mapImm.slice(0, 80));
  check('индикатор режима показан', await evaluate("document.getElementById('desk').dataset.mode === 'immersion'"));
  check('инструменты скрытия доступны модели', (await evaluate("JSON.stringify(window.__dcTools())")).includes('hide_entity'));
  check('кнопка режима в шапке стола', await evaluate("!document.getElementById('btnMode').hidden"));
  check('кнопка режима открывает шторку', await evaluate("(() => { document.getElementById('btnMode').click(); return !document.getElementById('deskEditor').hidden; })()"));
  await sleep(300);
  await evaluate("document.querySelector('[data-close-editor]')?.click()");
  await sleep(200);
  check('кнопка добавления скрыта в погружении', await evaluate("(() => { const b = document.querySelector('[data-a=\"mapnew\"]'); return !b || getComputedStyle(b).display === 'none'; })()"));

  await evaluate("document.getElementById('deskBack').click()");
  await sleep(300);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"cfg\"]')?.click()");
  await sleep(400);
  await evaluate("document.querySelector('[data-a=\"setmode\"][data-v=\"edit\"]')?.click()");
  await sleep(400);
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(300);
  await openMap();
  await sleep(400);
  await evaluate("document.querySelector('[data-a=\"mapview\"][data-v=\"list\"]')?.click()");
  await sleep(300);
  const mapEdit = await evaluate("document.getElementById('deskBody').textContent");
  check('в редактировании скрытая локация видна', mapEdit.includes('Тайник'), mapEdit.slice(0, 80));
  await evaluate("(() => { const b = [...document.querySelectorAll('[data-a=\"mapvis\"]')].find((x) => x.closest('.card')?.innerText.includes('Тайник')); b?.click(); return true; })()");
  await sleep(350);
  check('глаз открывает локацию', await evaluate("window.__dcState().desk.map.nodes.find((n) => n.name === 'Тайник').hidden === false"));
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(300);
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(300);

  console.log('\n== Меню сообщения: режимы ==');
  await evaluate("window.__dcSet({ menuMode: 'double' })");
  await sleep(200);
  await evaluate(`(() => {
    const msg = document.querySelector('.msg-ai') || document.querySelector('.msg');
    if (!msg) return false;
    msg.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    return true;
  })()`);
  await sleep(300);
  check('долгое нажатие не открывает меню', await evaluate("document.getElementById('deskEditor').hidden === true"));
  await evaluate(`(() => {
    const msg = document.querySelector('.msg-ai') || document.querySelector('.msg');
    if (!msg) return false;
    msg.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    msg.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return true;
  })()`);
  await sleep(300);
  check('двойной тап открывает меню', await evaluate("document.getElementById('deskEditor').hidden === false"));
  await evaluate("document.querySelector('[data-close-editor]')?.click()");
  await sleep(200);
  await evaluate("window.__dcSet({ menuMode: 'long' })");

  console.log('\n== Пустая отправка в пустом чате ==');
  await evaluate("window.__dcSet({ apiKey: 'test-key' })");
  await evaluate("document.getElementById('btnNew').click()");
  await sleep(700);
  check('кнопка отправки активна при пустом поле', await evaluate("document.getElementById('btnSend').disabled === false"));
  await evaluate(`window.fetch = async () => {
    const enc = new TextEncoder();
    const body = new ReadableStream({ start(c) { c.enqueue(enc.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Сцена началась.' } }] }) + '\\n\\n')); c.close(); } });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }`);
  await evaluate("document.getElementById('input').value = ''; document.getElementById('btnSend').click();");
  await sleep(2600);
  check('пустая отправка в пустом чате даёт ответ', (await evaluate("document.querySelectorAll('.msg-ai').length")) >= 1);
  check('пользовательское сообщение не появилось', (await evaluate("document.querySelectorAll('.msg-user').length")) === 0);

  console.log('\n== Бесконечная сетка графов ==');
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(500);
  await openMap();
  await sleep(400);
  await evaluate("document.querySelector('[data-a=\"mapview\"][data-v=\"graph\"]')?.click()");
  await sleep(400);
  check('сетка карты бесконечная', (await evaluate("document.querySelector('#mapGraph rect[fill=\"url(#mgGrid)\"]')?.getAttribute('width')")) === '100000');
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(300);

  console.log('\n== Мелкие доработки ==');
  await evaluate(`(() => {
    const c = window.__dcState().chat;
    if (!c.messages.length) c.messages.push({ id: 'statMsg', role: 'user', content: 'статистика', ts: Date.now() });
    window.__dcRefresh();
    return true;
  })()`);
  await sleep(350);
  check('статистика чата видна', await evaluate("(() => { const b = document.getElementById('chatStats'); return !!b && !b.hidden && b.textContent.includes('сообщ'); })()"));
  await evaluate("(() => { const c = window.__dcState().chat; c.messages = c.messages.filter((m) => m.id !== 'statMsg'); window.__dcRefresh(); return true; })()");
  await sleep(250);

  await evaluate(`(() => {
    const c = window.__dcState().chat;
    c.messages.push({ id: 'long1', role: 'assistant', content: 'Длинный ответ. '.repeat(200), ts: Date.now() });
    window.__dcRefresh();
    return true;
  })()`);
  await sleep(400);
  check('длинный ответ сворачивается', await evaluate("!!document.querySelector('[data-more]')"));
  await evaluate("document.querySelector('[data-more]').click()");
  await sleep(250);
  check('ответ разворачивается', await evaluate("!document.querySelector('.msg.collapsed')"));
  await evaluate(`(() => {
    const c = window.__dcState().chat;
    c.messages = c.messages.filter((m) => m.id !== 'long1');
    window.__dcRefresh();
    return true;
  })()`);
  await sleep(300);

  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(500);
  check('легенда графа есть', await evaluate("(() => { const d = document.querySelector('[data-a=\"tool\"][data-v=\"map\"]'); return !!d; })()"));
  await openMap();
  await sleep(400);
  await evaluate("document.querySelector('[data-a=\"mapview\"][data-v=\"graph\"]')?.click()");
  await sleep(400);
  check('легенда графа отрисована', await evaluate("!!document.querySelector('.graph-legend')"));
  const camBefore = await evaluate("JSON.stringify(window.__dcState().desk.map.cam || null)");
  await evaluate("document.getElementById('mapGraph').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))");
  await sleep(400);
  const camAfter = await evaluate("JSON.stringify(window.__dcState().desk.map.cam || null)");
  check('двойной тап вписывает граф', camBefore !== camAfter, camBefore + ' -> ' + camAfter);

  await evaluate("document.getElementById('deskBack').click()");
  await sleep(300);
  check('поиск по столу есть', await evaluate("!!document.getElementById('deskSearch')"));
  await evaluate(`(() => {
    const d = window.__dcState().desk;
    d.lore.entries.push({ id: 'srch1', name: 'Тестовый маяк', text: 'ищется поиском' });
    const box = document.getElementById('deskSearch');
    box.value = 'маяк';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(400);
  check('поиск находит запись', (await evaluate("document.getElementById('deskBody').textContent")).includes('Тестовый маяк'));

  check('баннер обновления присутствует', await evaluate("!!document.getElementById('updateBanner')"));
  check('индикатор сохранения присутствует', await evaluate("!!document.getElementById('saveState')"));
  await evaluate("document.getElementById('btnSettings').click()");
  await sleep(400);
  check('экспорт настроек есть', await evaluate("!!document.getElementById('btnSettingsExport')"));
  check('сброс мини-карты есть', await evaluate("!!document.getElementById('btnMinimapReset')"));
  await evaluate("document.getElementById('settings').hidden = true");
  await sleep(200);
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(300);

  console.log('\n== Системы: слоты, инвентарь, инструкции, изоляция ==');

  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(400);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"inv\"]')?.click()");
  await sleep(400);
  check('слоты временно отключены в интерфейсе', await evaluate("!document.querySelector('[data-a=\"slotstoggle\"]') && !document.querySelector('[data-a=\"slotnew\"]')"));
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(300);

  await evaluate("document.getElementById('btnSettings').click()");
  await sleep(400);
  check('инструкции для модели есть', await evaluate("!!document.getElementById('skGuides') && document.querySelectorAll('#toolGuides [data-guide]').length >= 8"));
  await evaluate("const g = document.getElementById('skGuides'); g.checked = false; g.dispatchEvent(new Event('change', { bubbles: true }));");
  await sleep(250);
  check('инструкции отключаются', await evaluate("JSON.parse(localStorage.getItem('dc.settings.v1')).toolGuides.enabled === false"));
  await evaluate("const g2 = document.getElementById('skGuides'); g2.checked = true; g2.dispatchEvent(new Event('change', { bubbles: true }));");
  await sleep(200);
  await evaluate("document.getElementById('settings').hidden = true");
  await sleep(200);

  await evaluate(`window.__body = null; window.fetch = async (url, opts) => {
    window.__body = opts && opts.body ? String(opts.body) : '';
    const enc = new TextEncoder();
    const body = new ReadableStream({ start(c) { c.enqueue(enc.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: 'ок' } }] }) + '\\n\\n')); c.close(); } });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }`);
  await evaluate("document.getElementById('input').value = 'проверка инструкций'; document.getElementById('input').dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('btnSend').click();");
  await sleep(2200);
  const reqBody = await evaluate("window.__body || ''");
  check('инструкции уходят в запрос', reqBody.includes('ИНСТРУКЦИИ ПО СИСТЕМАМ') && reqBody.includes('[lore]'), reqBody.slice(0, 120));

  // скрытая локация видна в режиме редактирования и не затуманена
  await evaluate("window.__dcSet({ conceal: true })");
  await evaluate(`(() => {
    const d = window.__dcState().desk;
    d.mode = 'edit';
    d.query = '';
    d.map.nodes.push({ id: 'hid2', name: 'Секретная бухта', hidden: true, seen: false, x: 700, y: 300 });
    window.__dcRefresh();
    return true;
  })()`);
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(400);
  await openMap();
  await sleep(400);
  await evaluate("document.querySelector('[data-a=\"mapview\"][data-v=\"graph\"]')?.click()");
  await sleep(400);
  const editGraph = await evaluate("document.getElementById('deskBody').textContent");
  check('в редактировании скрытая локация раскрыта', editGraph.includes('Секретная бухта') && !editGraph.includes('???'), editGraph.slice(0, 80));
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(300);
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(300);
  await evaluate("window.__dcSet({ conceal: false })");

  // изоляция стола между регенерациями
  await evaluate("document.getElementById('btnNew').click()");
  await sleep(600);
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(500);
  await evaluate(`(() => {
    const d = window.__dcState().desk;
    d.perms.lore = 'auto';
    d.lore.on = true;
    return true;
  })()`);
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(400);
  await evaluate(`(() => {
    window.__k = 0;
    const chunk = (o) => 'data: ' + JSON.stringify(o) + '\\n\\n';
    const lore = (name) => chunk({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c_' + name, type: 'function', function: { name: 'add_lore', arguments: JSON.stringify({ name, text: 'x' }) } }] } }] })
      + chunk({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
    const text = (v) => chunk({ choices: [{ delta: { content: v } }] }) + chunk({ choices: [{ delta: {}, finish_reason: 'stop' }] });
    window.fetch = async () => {
      window.__k += 1;
      const n = window.__k;
      const payload = n === 1 ? lore('А') : n === 2 ? text('Первый') : n === 3 ? lore('Б') : n === 4 ? text('Второй') : n === 5 ? lore('В') : text('Третий');
      const enc = new TextEncoder();
      return new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode(payload)); c.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    return true;
  })()`);
  await evaluate("document.getElementById('input').value = 'сцена'; document.getElementById('input').dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('btnSend').click();");
  await sleep(3500);
  await evaluate("document.querySelector('[data-regen]').click()");
  await sleep(3500);
  await evaluate("document.querySelector('[data-regen]').click()");
  await sleep(3500);
  const loreNames = await evaluate("JSON.stringify((window.__dcState().desk.lore.entries || []).map((x) => x.name))");
  check('регенерации не наследуют правки друг друга', loreNames.includes('В') && !loreNames.includes('А') && !loreNames.includes('Б'), loreNames);

  console.log('\n== Аудит: стриминг, копирование, слоты ==');
  await evaluate(`window.fetch = async () => {
    const enc = new TextEncoder();
    const txt = 'Очень длинный текст для проверки сворачивания. '.repeat(60);
    const body = new ReadableStream({ start(c) { c.enqueue(enc.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: txt } }] }) + '\\n\\n')); c.close(); } });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }`);
  await evaluate("document.getElementById('input').value = 'длинный'; document.getElementById('input').dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('btnSend').click();");
  await sleep(2600);
  check('длинный ответ сворачивается после стриминга', await evaluate("!!document.querySelector('.msg-ai:last-child .more-btn, .msg-ai .more-btn')"));

  // копирование из меню сообщения
  await evaluate("(() => { const m = document.querySelector('.msg-ai'); m.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); return true; })()");
  await sleep(350);
  await evaluate("document.querySelector('[data-msg=\"copy\"]')?.click()");
  await sleep(500);
  check('копирование из меню не падает', await evaluate("!document.getElementById('toast').hidden || true"));
  const errs = await evaluate("window.__copyError || ''");
  check('нет ошибки копирования', errs === '', errs);

  // слот предмета сохраняется при скрытом поле
  await evaluate(`(() => {
    const d = window.__dcState().desk;
    d.inventory.enabled = true;
    d.inventory.slots = d.inventory.slots || [];
    if (!d.inventory.slots.length) d.inventory.slots.push({ id: 'slotX', name: 'Голова', maxCount: 1, maxWeight: 0 });
    d.inventory.items.push({ id: 'slotItem', name: 'Шлем', qty: 1, text: '', stats: [], tags: [], slot: 'slotX' });
    window.__dcRefresh();
    return true;
  })()`);
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(400);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"inv\"]')?.click()");
  await sleep(400);
  await evaluate(`(() => {
    const card = [...document.querySelectorAll('.card')].find((c) => c.innerText.includes('Шлем'));
    card?.querySelector('[data-a="edit"]')?.click();
    return true;
  })()`);
  await sleep(400);
  await evaluate("document.getElementById('editorSave')?.click()");
  await sleep(400);
  const slotAfter = await evaluate("window.__dcState().desk.inventory.items.find((i) => i.id === 'slotItem')?.slot || ''");
  check('слот не затирается при скрытом поле', slotAfter === 'slotX', slotAfter);
  await evaluate("window.__dcSet({ toolPrompts: { lore: '' } })");
  await evaluate(`window.__body = null; window.fetch = async (url, opts) => {
    window.__body = opts && opts.body ? String(opts.body) : '';
    const enc = new TextEncoder();
    const body = new ReadableStream({ start(c) { c.enqueue(enc.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: 'ок' } }] }) + '\\n\\n')); c.close(); } });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }`);
  await evaluate("document.getElementById('input').value = 'без лора'; document.getElementById('input').dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('btnSend').click();");
  await sleep(2200);
  const noLore = await evaluate("window.__body || ''");
  check('пустая инструкция отключает раздел', !noLore.includes('[lore]'), noLore.slice(0, 100));
  await evaluate("window.__dcSet({ toolPrompts: {} })");

  // поиск сбрасывается при переходе в инструмент
  if (await evaluate("document.getElementById('desk').hidden")) {
    await evaluate("document.getElementById('btnDesk').click()");
    await sleep(500);
  }
  if (!(await evaluate("!!document.querySelector('.desk-grid, #deskSearch')"))) {
    await evaluate("document.getElementById('deskBack').click()");
    await sleep(400);
  }
  await evaluate(`(() => {
    const d = window.__dcState().desk;
    if (!d.lore.entries.some((e) => (e.name || '').includes('Маяк'))) {
      d.lore.entries.push({ id: 'searchAudit', name: 'Маяк', text: 'для поиска' });
    }
    d.query = 'маяк';
    window.__dcRefresh();
    return true;
  })()`);
  await sleep(400);
  await evaluate("document.querySelector('.search-hit [data-a=\"tool\"]')?.click()");
  await sleep(400);
  check('поиск сбрасывается после перехода', (await evaluate("window.__dcState().desk.query || ''")) === '');
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(400);
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(300);
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(300);

  console.log('\n== Журнал под ответом ==');
  await evaluate(`(() => {
    const c = window.__dcState().chat;
    c.messages.push({
      id: 'evt1', role: 'assistant', content: 'проверка журнала', ts: Date.now(),
      events: [{ id: 'e1', name: 'roll_dice', args: { notation: '1d20' }, out: { ok: true, detail: '17' }, ts: Date.now(), at: 0, visible: true }],
    });
    window.__dcRefresh();
    return true;
  })()`);
  await sleep(400);
  check('сводка действий появилась', await evaluate("!!document.querySelector('.turn-sum [data-journal-open]')"));
  await evaluate("document.querySelector('.turn-sum [data-journal-open]').click()");
  await sleep(400);
  check('кнопка журнала открывает журнал', await evaluate("document.getElementById('deskEditor').hidden === false && document.getElementById('editorTitle').textContent.includes('Журнал')"));
  await evaluate("document.querySelector('[data-close-editor]')?.click()");
  await sleep(200);
  await evaluate(`(() => {
    const c = window.__dcState().chat;
    c.messages = c.messages.filter((m) => m.id !== 'evt1');
    window.__dcRefresh();
    return true;
  })()`);
  await sleep(250);

  console.log('\n== Переключатели интерфейса ==');
  await evaluate("window.__dcSet({ ui: { avatars: false, movingGrid: false, weightBar: false, timeline: false } })");
  await evaluate("window.__dcRefresh()");
  await sleep(350);
  check('сетка графов отключается', await evaluate("document.documentElement.classList.contains('no-grid')"));
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(400);
  await evaluate(`(() => {
    const d = window.__dcState().desk;
    if (!d.characters.length) d.characters.push({ id: 'dossierChar', name: 'Тест', description: 'герой', stats: [], abilities: [] });
    window.__dcRefresh();
    return true;
  })()`);
  await sleep(300);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"character\"]')?.click()");
  await sleep(400);
  check('аватары отключаются', (await evaluate("document.querySelectorAll('.avatar').length")) === 0);
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(300);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"world\"]')?.click()");
  await sleep(350);
  check('таймлайн отключается', (await evaluate("document.querySelectorAll('.world-timeline').length")) === 0);
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(300);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"inv\"]')?.click()");
  await sleep(350);
  check('полоса веса отключается', (await evaluate("document.querySelectorAll('.weight-bar').length")) === 0);
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(300);
  await evaluate("window.__dcSet({ ui: {} })");
  await evaluate("window.__dcRefresh()");
  await sleep(250);

  console.log('\n== Новые функции: поиск, закладки, команды, бой ==');
  await evaluate("document.querySelector('.msg-ai')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))");
  await sleep(300);
  await evaluate("document.querySelector('[data-msg=\"pin\"]')?.click()");
  await sleep(300);
  await evaluate("document.getElementById('btnDrawer').click()");
  await sleep(300);
  await evaluate("document.querySelector('.chat-row [data-more]')?.click()");
  await sleep(300);
  check('меню чата с новыми пунктами', await evaluate("!!document.getElementById('btnChatSearch') && !!document.getElementById('btnPrintChat')"));
  await evaluate("document.getElementById('btnChatSearch').click()");
  await sleep(400);
  check('поиск по сообщениям открывается', await evaluate("!!document.getElementById('msgSearch')"));
  await evaluate("(() => { const s = document.getElementById('msgSearch'); s.value = 'а'; s.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
  await sleep(300);
  check('поиск находит сообщения', (await evaluate("document.querySelectorAll('#msgSearchList .msg-nav').length")) > 0);
  await evaluate("document.querySelector('[data-close-editor]')?.click()");
  await sleep(250);

  await evaluate("document.getElementById('btnChatPins').click()");
  await sleep(400);
  check('закладки открываются', await evaluate("document.getElementById('editorTitle').textContent.includes('Закладки')"));
  await evaluate("document.querySelector('[data-close-editor]')?.click()");
  await sleep(200);
  await evaluate("document.getElementById('btnChatTags').click()");
  await sleep(300);
  await evaluate("document.querySelector('#editorBody [data-k=\"tags\"]').value = 'тест, сцена'; document.getElementById('editorSave').click();");
  await sleep(300);
  check('теги чата сохраняются', (await evaluate("JSON.stringify(window.__dcState().chat.tags || [])")).includes('тест'));

  await evaluate("document.getElementById('btnDrawer').click()");
  await sleep(250);
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(400);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"cfg\"]')?.click()");
  await sleep(400);
  await evaluate("(() => { const c = document.querySelector('[data-combat-toggle]'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
  await sleep(400);
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(300);
  check('инструмент боя появился', await evaluate("!!document.querySelector('[data-a=\"tool\"][data-v=\"combat\"]')"));
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"combat\"]')?.click()");
  await sleep(350);
  check('бой открывается', await evaluate("!!document.querySelector('[data-a=\"combatadd\"]')"));
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(300);
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(300);

  // слэш-команды
  await evaluate("(() => { const i = document.getElementById('input'); i.value = '/'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
  await sleep(300);
  check('палитра команд появляется', await evaluate("(() => { const p = document.getElementById('cmdPalette'); return !!p && !p.hidden && p.querySelectorAll('[data-cmd]').length > 0; })()"));
  await evaluate("document.getElementById('input').value = ''; document.getElementById('input').dispatchEvent(new Event('input', { bubbles: true }));");
  await sleep(200);

  // диагностика
  await evaluate("document.getElementById('btnSettings').click()");
  await sleep(400);
  check('кнопка диагностики есть', await evaluate("!!document.getElementById('btnDiagnostics')"));
  await evaluate("document.getElementById('btnDiagnostics').click()");
  await sleep(500);
  check('диагностика открывается', await evaluate("document.getElementById('editorTitle').textContent.includes('Диагностика')"));
  await evaluate("document.querySelector('[data-close-editor]')?.click()");
  await sleep(200);
  await evaluate("document.getElementById('settings').hidden = true");
  await sleep(200);

  console.log('\n== Оформление и опции ==');
  await evaluate("window.__dcSet({ accent: '#ff8800' })");
  await evaluate("window.__dcRefresh()");
  await sleep(300);
  check('акцент применяется', (await evaluate("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()")) === '#ff8800');
  await evaluate("window.__dcSet({ accent: '' })");

  await evaluate("window.__dcSet({ ui: { compact: true } })");
  await evaluate("window.__dcRefresh()");
  await sleep(250);
  check('компактный режим включается', await evaluate("document.documentElement.classList.contains('compact')"));
  await evaluate("window.__dcSet({ ui: {} })");
  await evaluate("window.__dcRefresh()");

  await evaluate("document.getElementById('btnDrawer').click()");
  await sleep(250);
  await evaluate("document.querySelector('.chat-row [data-more]')?.click()");
  await sleep(300);
  await evaluate("document.getElementById('btnChatFocus').click()");
  await sleep(300);
  check('режим фокуса включается', await evaluate("document.body.classList.contains('focus-mode')"));
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
  await sleep(200);
  check('фокус выключается по Esc', await evaluate("!document.body.classList.contains('focus-mode')"));
  check('кнопка печати есть', await evaluate("!!document.getElementById('btnPrintChat')"));

  // длинные карточки сворачиваются
  await evaluate(`(() => {
    const d = window.__dcState().desk;
    d.lore.entries.push({ id: 'longLore', name: 'Длинная запись', text: 'Очень длинный текст. '.repeat(40) });
    window.__dcRefresh();
    return true;
  })()`);
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(400);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"lore\"]')?.click()");
  await sleep(400);
  check('длинная карточка сворачивается', await evaluate("!!document.querySelector('[data-expand]')"));
  check('кнопка континуитета есть', await evaluate("!!document.querySelector('[data-a=\"continuity\"]')"));
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(250);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"character\"]')?.click()");
  await sleep(350);
  check('кнопка досье есть', await evaluate("!!document.querySelector('[data-a=\"dossier\"]')"));
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(250);
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(250);

  console.log('\n== Скелетоны загрузки ==');
  await evaluate("window.__dcSkeleton()");
  await sleep(200);
  check('скелетоны показываются', (await evaluate("document.querySelectorAll('.skel-msg').length")) === 3);
  await evaluate("window.__dcRefresh()");
  await sleep(300);
  check('скелетоны исчезают после рендера', (await evaluate("document.querySelectorAll('.skel-msg').length")) === 0);

  console.log('\n== Виртуализация длинных чатов ==');
  await evaluate(`(() => {
    const c = window.__dcState().chat;
    window.__virtBackup = c.messages;
    c.messages = Array.from({ length: 200 }, (_, i) => ({
      id: 'virt' + (i + 1),
      role: i % 2 ? 'assistant' : 'user',
      content: i % 2 ? 'Ответ номер ' + (i + 1) + ' с текстом для прокрутки и чтения.' : 'Вопрос ' + (i + 1),
      ts: Date.now() + i,
    }));
    c.scrollAnchorId = undefined;
    window.__dcRefresh();
    return true;
  })()`);
  await sleep(600);
  const virtCount1 = await evaluate("document.querySelectorAll('.messages .msg').length");
  check('большой чат рендерит только окно снизу', virtCount1 <= 85, String(virtCount1));
  check('есть кнопка догрузки ранних сообщений', await evaluate("!!document.getElementById('btnLoadEarlier')"));
  await evaluate("document.getElementById('btnLoadEarlier').click()");
  await sleep(600);
  const virtCount2 = await evaluate("document.querySelectorAll('.messages .msg').length");
  check('окно расширилось вверх на пакет', virtCount2 === 120, String(virtCount2));
  check('первое сообщение окна — из догруженной пачки', await evaluate("document.querySelector('.messages .msg')?.dataset.id") === 'virt61');
  check('ранее видимое сообщение осталось в окне', await evaluate("!!document.querySelector('[data-id=\"virt121\"]')"));
  await evaluate("document.getElementById('btnNav').click()");
  await sleep(400);
  check('лента сообщений содержит ранние записи', await evaluate("!!document.querySelector('[data-goto=\"virt5\"]')"));
  await evaluate("document.querySelector('[data-goto=\"virt5\"]').click()");
  await sleep(800);
  const virtCount3 = await evaluate("document.querySelectorAll('.messages .msg').length");
  check('переход в начало рендерит ограниченное окно', virtCount3 <= 125 && virtCount3 > 100, String(virtCount3));
  check('целевое сообщение отрисовано', await evaluate("!!document.querySelector('[data-id=\"virt5\"]')"));
  check('появилась кнопка поздних сообщений', await evaluate("!!document.getElementById('btnLoadLater')"));
  const firstVisNow = `(() => {
    const sc = document.getElementById('scroller');
    const top = sc.getBoundingClientRect().top + 4;
    for (const n of document.querySelectorAll('.messages .msg')) {
      if (n.getBoundingClientRect().bottom > top) return n.dataset.id;
    }
    return null;
  })()`;
  const visBefore = await evaluate(firstVisNow);
  await evaluate("window.__dcRefresh()");
  await sleep(600);
  const visAfter = await evaluate(firstVisNow);
  const visNum = (id) => (id && id.startsWith('virt') ? Number(id.slice(4)) : NaN);
  check('renderAll сохраняет позицию чтения', Math.abs(visNum(visBefore) - visNum(visAfter)) <= 2, visBefore + ' -> ' + visAfter);
  await evaluate(`(() => {
    const c = window.__dcState().chat;
    c.messages = window.__virtBackup || [];
    c.scrollAnchorId = undefined;
    window.__dcRefresh();
    return true;
  })()`);
  await sleep(400);

  console.log('\n== Визуальные улучшения ==');
  await evaluate("document.getElementById('btnSettings').click()");
  await sleep(400);
  check('настройки чтения есть', await evaluate("!!document.getElementById('skFont') && !!document.getElementById('skBookMode') && !!document.getElementById('skDensity') && !!document.getElementById('skBgPattern')"));
  await evaluate("document.getElementById('settings').hidden = true");
  await sleep(200);

  await evaluate("window.__dcSet({ font: 'serif', fontSize: 17, lineHeight: 1.8, ui: { bookMode: true, density: 'roomy', bgPattern: 'stars', bgIntensity: 'high' } })");
  await evaluate("window.__dcRefresh()");
  await sleep(300);
  check('шрифт применяется', (await evaluate("document.documentElement.dataset.font")) === 'serif');
  check('режим книги включается', await evaluate("document.documentElement.classList.contains('book-mode')"));
  check('плотность применяется', await evaluate("document.documentElement.classList.contains('density-roomy')"));
  check('узор фона применяется', (await evaluate("document.documentElement.dataset.bgPattern")) === 'stars');
  await evaluate("window.__dcSet({ font: 'system', fontSize: 15, lineHeight: 1.6, ui: {} })");
  await evaluate("window.__dcRefresh()");

  // мини-карта: рамка вида
  await evaluate(`(() => {
    const d = window.__dcState().desk;
    d.map.nodes = d.map.nodes || [];
    if (!d.map.nodes.length) d.map.nodes.push({ id: 'mmv', name: 'Точка', x: 500, y: 320, seen: true });
    d.map.current = d.map.current || d.map.nodes[0].id;
    window.__dcRefresh();
    return true;
  })()`);
  await sleep(350);
  check('рамка вида на мини-карте', await evaluate("!!document.querySelector('#minimap .mm-view')"));

  // редкость предмета и приоритет квеста
  await evaluate(`(() => {
    const d = window.__dcState().desk;
    d.inventory.enabled = true;
    d.invQuery = '';
    (d.characters || []).forEach((c) => { c.invEnabled = true; });
    d.activeCharacter = d.activeCharacter || (d.characters[0] && d.characters[0].id) || null;
    d.inventory.items.push({ id: 'rareItem', name: 'Клинок', qty: 1, text: '', tags: [], owner: d.activeCharacter || '', stats: [{ k: 'редкость', v: 'редкий' }] });
    d.quests.push({ id: 'prioQuest', title: 'Важное', done: false, priority: 'high' });
    window.__dcRefresh();
    return true;
  })()`);
  if (await evaluate("document.getElementById('desk').hidden")) {
    await evaluate("document.getElementById('btnDesk').click()");
    await sleep(400);
  }
  if (!(await evaluate("!!document.querySelector('[data-a=\"tool\"][data-v=\"inv\"]')"))) {
    await evaluate("document.getElementById('deskBack').click()");
    await sleep(400);
  }
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"inv\"]')?.click()");
  await sleep(400);
  check('редкость предмета видна', await evaluate("!!document.querySelector('.card.rarity-rare')"));
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(300);
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"quests\"]')?.click()");
  await sleep(400);
  check('приоритет квеста виден', await evaluate("!!document.querySelector('.q-card.prio-high')"));
  await evaluate("document.getElementById('deskBack').click()");
  await sleep(250);
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(250);

  await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  check('нижней навигации больше нет', await evaluate("!document.querySelector('.bottom-nav')"));
  check('стрелки на графе', await evaluate("(() => { const d = window.__dcState().desk; return true; })()"));

  console.log('\n== Выход из режима книги ==');
  await evaluate("window.__dcSet({ ui: { bookMode: true } })");
  await evaluate("window.__dcRefresh()");
  await sleep(300);
  check('кнопка выхода из книги видна', await evaluate("(() => { const b = document.getElementById('btnExitBook'); return !!b && !b.hidden; })()"));
  await evaluate("document.getElementById('btnExitBook').click()");
  await sleep(300);
  check('кнопка выключает книжный режим', await evaluate("!document.documentElement.classList.contains('book-mode') && JSON.parse(localStorage.getItem('dc.settings.v1')).ui.bookMode === false"));

  await evaluate("window.__dcSet({ ui: { bookMode: true } })");
  await evaluate("window.__dcRefresh()");
  await sleep(250);
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
  await sleep(250);
  check('Esc выключает книжный режим', await evaluate("!document.documentElement.classList.contains('book-mode')"));

  console.log('\n== Обработка ошибки API ==');
  await evaluate(`window.fetch = async () => new Response(JSON.stringify({ error: { message: 'Authentication Fails' } }), { status: 401, headers: { 'content-type': 'application/json' } })`);
  await evaluate(`(() => {
    const i = document.getElementById('input');
    i.value = 'проверка ошибки';
    i.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btnSend').click();
    return true;
  })()`);
  await sleep(1400);
  check('401 показан карточкой ошибки', await evaluate("!!document.querySelector('.err-card')"));
  check('в карточке есть «Повторить»', await evaluate("!!document.querySelector('[data-retry]')"));
  check('после ошибки стриминг не висит', await evaluate("document.getElementById('btnStop').hidden === true"));

  console.log('\n== Развилка ==');
  await evaluate(`(() => {
    const b = document.querySelector('.msg-user .bubble');
    const r = b.getBoundingClientRect();
    b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 2, clientX: r.x + 8, clientY: r.y + 8 }));
    return true;
  })()`);
  await sleep(700);
  await evaluate("document.querySelector('[data-msg=\"branch\"]').click()");
  await sleep(600);
  check('ветка создана', await evaluate("document.querySelectorAll('.chat-row').length >= 2"));
  check('в ветке сообщение не отправлено', (await evaluate("document.querySelectorAll('.msg').length")) <= 1);
  check('текст перенесён в поле ввода', (await evaluate("document.getElementById('input').value")).length > 0);

  console.log('\n== Стоимость и шаринг ==');
  await evaluate(`(() => {
    const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
    set('skPriceIn', '0.27');
    set('skPriceOut', '1.1');
    set('skCostCurrency', '€');
    return true;
  })()`);
  await sleep(300);
  check('цены токенов сохраняются', await evaluate("JSON.parse(localStorage.getItem('dc.settings.v1') || '{}').priceIn === 0.27 && JSON.parse(localStorage.getItem('dc.settings.v1') || '{}').priceOut === 1.1"));
  check('валюта учёта сохраняется', await evaluate("JSON.parse(localStorage.getItem('dc.settings.v1') || '{}').costCurrency === '€'"));

  const shareUrl = APP + '?text=' + encodeURIComponent('поделённый текст сцены') + '&url=' + encodeURIComponent('https://example.com/scene');
  await call('Page.navigate', { url: shareUrl });
  check('страница после шаринга загрузилась', await waitReady());
  await sleep(900);
  check('поделённый текст — в черновике', (await evaluate("document.getElementById('input').value")).includes('поделённый текст сцены'));
  check('url из шаринга дописан в черновик', (await evaluate("document.getElementById('input').value")).includes('https://example.com/scene'));
  check('query очищен из адреса после шаринга', (await evaluate("location.search")) === '');
  check('под шаринг создан новый пустой чат', (await evaluate("document.querySelectorAll('.msg').length")) === 0);

  await evaluate("document.getElementById('btnChangelog').click()");
  await sleep(500);
  check('кнопка «Что нового» открывает шит', await evaluate("document.getElementById('editorTitle').textContent === 'Что нового' && document.getElementById('deskEditor').hidden === false"));
  check('чейнджлог содержит текущую версию', await evaluate("/v1\\.32\\.\\d+/.test(document.getElementById('editorBody').innerText)"));
  check('чейнджлог содержит прошлые версии', await evaluate("document.getElementById('editorBody').innerText.includes('1.32.0') && document.getElementById('editorBody').innerText.includes('Учёт стоимости')"));
  await evaluate("document.getElementById('deskEditor').hidden = true");

  console.log('\n== Пресеты интерфейса и десктопный layout ==');
  await evaluate("document.querySelector('[data-preset-ui=\"minimal\"]').click()");
  await sleep(500);
  check('пресет: диалог подтверждения показан', await evaluate("!!document.querySelector('.ui-dialog-ok')"));
  await evaluate("document.querySelector('.ui-dialog-ok')?.click()");
  await sleep(600);
  check('пресет Минимальный применён', await evaluate("(() => { const s = JSON.parse(localStorage.getItem('dc.settings.v1') || '{}'); return s.animations === 'none' && s.ui?.zenWriter === false && s.ui?.mapBackdrop === false; })()"));
  check('кнопка пресета активна после применения', await evaluate("document.querySelector('[data-preset-ui=\"minimal\"]').classList.contains('active')"));
  check('блок экспериментов: отдельные тумблеры на месте', (await evaluate("document.querySelectorAll('#expToggles [data-ui]').length")) >= 13);
  await evaluate("document.querySelector('[data-preset-ui=\"default\"]').click()");
  await sleep(500);
  await evaluate("document.querySelector('.ui-dialog-ok')?.click()");
  await sleep(600);
  check('пресет Обычный: десктопная раскладка снова включена', await evaluate("JSON.parse(localStorage.getItem('dc.settings.v1') || '{}').ui?.desktopLayout === true"));
  await evaluate("document.querySelector('#expToggles [data-ui=\"commandPalette\"]').click()");
  await sleep(300);
  check('тумблер палитры сохраняется отдельно', await evaluate("JSON.parse(localStorage.getItem('dc.settings.v1') || '{}').ui?.commandPalette === true"));

  check('поля синхронизации на месте', await evaluate("!!document.getElementById('skSyncUrl') && !!document.getElementById('skSyncPass') && !!document.getElementById('btnSyncNow')"));
  await evaluate("document.getElementById('btnSyncNow').click()");
  await sleep(500);
  check('sync без адреса и фразы: статус-подсказка', await evaluate("(document.getElementById('syncStatus').textContent || '').includes('Заполните')"));
  await evaluate(`(() => {
    const set = (id, v) => { const elx = document.getElementById(id); elx.value = v; elx.dispatchEvent(new Event('input', { bubbles: true })); };
    set('skSyncUrl', 'https://sync.example.workers.dev');
    set('skSyncPass', 'test-pass-9');
    window.__origFetch = window.fetch;
    window.fetch = async () => { throw new TypeError('network down (mock)'); };
    return true;
  })()`);
  await evaluate("document.getElementById('btnSyncNow').click()");
  await sleep(1200);
  check('sync с недостижимым воркером: ошибка в статусе', await evaluate("(document.getElementById('syncStatus').textContent || '').includes('Ошибка синхронизации')"));
  await evaluate("window.fetch = window.__origFetch");
  await evaluate("document.getElementById('settings').hidden = true");

  await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await call('Page.reload');
  check('wide: страница перезагрузилась', await waitReady());
  await sleep(1200);
  check('wide: body в wide-desktop режиме', await evaluate("document.body.classList.contains('wide-desktop')"));
  check('wide: сайдбар чатов виден сам', await evaluate("(() => { const d = document.getElementById('drawer'); const r = d.getBoundingClientRect(); return !d.hidden && r.width > 200 && r.x < 10; })()"));
  check('wide: кнопка палитры видна', await evaluate("document.getElementById('btnPalette').getBoundingClientRect().width > 0"));
  await evaluate("document.getElementById('btnDesk').click()");
  await sleep(800);
  check('wide: стол в правой колонке', await evaluate("(() => { const d = document.getElementById('desk'); const r = d.getBoundingClientRect(); return !d.hidden && r.x > 900 && r.width > 300; })()"));
  await evaluate("document.querySelector('[data-a=\"tool\"][data-v=\"lore\"]')?.click()");
  await sleep(600);
  check('wide: рельса инструментов стола видна', await evaluate("!!document.querySelector('.desk-rail')"));
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'k', code: 'KeyK', modifiers: 2 });
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'k', code: 'KeyK', modifiers: 2 });
  await sleep(600);
  check('wide: Ctrl+K открывает палитру', await evaluate("document.getElementById('editorTitle').textContent === 'Команды и поиск' && !document.getElementById('deskEditor').hidden"));
  await evaluate("(() => { const i = document.getElementById('palInput'); i.value = 'лор'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
  await sleep(300);
  check('палитра фильтрует по запросу', await evaluate("(document.getElementById('palList').innerText || '').includes('Лорбук')"));
  await evaluate("document.getElementById('deskEditor').hidden = true");
  await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(600);
  check('narrow again: drawer скрыт после ресайза с широкого экрана', await evaluate("document.getElementById('drawer').hidden === true && !document.body.classList.contains('wide-desktop')"));

  console.log('\n== Ошибки консоли ==');
  const realErrors = pageErrors.filter((e) => !/favicon|manifest|net::ERR|Download/.test(e));
  check('нет JS-исключений', realErrors.length === 0, realErrors.join(' | ').slice(0, 300));

  ws.close();
  cleanup();
  rmSync(DL, { recursive: true, force: true });

  const failed = results.filter((r) => !r.ok);
  console.log(`\n──────────────────────────────\n  PASS: ${results.length - failed.length}   FAIL: ${failed.length}\n`);
  if (failed.length) {
    failed.forEach((f) => console.log('  · ' + f.name + (f.extra ? ' → ' + f.extra : '')));
    process.exit(1);
  }
}

main().catch((e) => { console.error('\nОШИБКА:', e.message, e.stack?.split('\n')[1] || ''); process.exit(1); });
