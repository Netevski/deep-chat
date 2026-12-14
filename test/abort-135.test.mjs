import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { streamChat } from '../js/api.js';

const opts = { baseUrl: 'https://api.invalid/v1', apiKey: 'test', model: 'test', messages: [] };
const json = JSON.stringify({ choices: [{ message: { reasoning_content: 'r', content: 'ok' } }] });
const sse = 'data: {"choices":[{"delta":{"reasoning_content":"r","content":"ok"}}]}\n\ndata: [DONE]\n\n';
const jsonResponse = () => new Response(json, { headers: { 'content-type': 'application/json' } });

// Управляем только таймерами клиента: ни реальной сети, ни ожидания 60 секунд.
async function scenario(name, run) {
  const { fetch, setTimeout, clearTimeout } = globalThis;
  const timers = new Map();
  const ctl = new AbortController();
  const calls = [];
  const deltas = [];
  const start = (respond, onDelta = () => {}) => {
    globalThis.fetch = async (_url, init) => {
      calls.push(init);
      return respond(init);
    };
    return streamChat(opts, (delta) => { deltas.push(delta); onDelta(); }, ctl.signal);
  };
  const fire = (ms) => {
    assert.deepEqual([...timers.values()], [ms]);
    const [fn] = timers.keys();
    timers.delete(fn);
    fn();
  };
  const stopped = async (pending, count = 1) => {
    const settled = await Promise.race([
      assert.rejects(pending, { name: 'AbortError' }).then(() => true),
      nextTurn().then(() => false),
    ]);
    assert.ok(settled, `${name}: отмена зависла`);
    assert.equal(calls.length, count, name);
  };
  try {
    globalThis.setTimeout = (fn, ms) => { timers.set(fn, ms); return fn; };
    globalThis.clearTimeout = (fn) => timers.delete(fn);
    await run({ ctl, calls, deltas, start, stopped, timers, fire });
    assert.equal(timers.size, 0, `${name}: остался таймер`);
    for (const signal of [ctl.signal, ...calls.map(c => c.signal)]) {
      assert.equal(getEventListeners(signal, 'abort').length, 0, `${name}: остался слушатель`);
    }
    console.log(`OK: ${name}`);
  } finally {
    Object.assign(globalThis, { fetch, setTimeout, clearTimeout });
  }
}

await scenario('отмена до старта', async ({ ctl, start, stopped }) => {
  ctl.abort('stop');
  await stopped(start(jsonResponse), 0);
});

await scenario('отмена во время fetch', async ({ ctl, start, calls, stopped }) => {
  const pending = start(({ signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new TypeError('closed')), { once: true });
  }));
  ctl.abort();
  await stopped(pending);
  assert.equal(calls[0].signal.aborted, true);
});

await scenario('отмена во время чтения SSE', async ({ ctl, start, calls, deltas, timers, stopped }) => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"часть"}}]}\n\n'));
    },
    cancel() { cancelled = true; },
  });
  const pending = start(() => new Response(body));
  await nextTurn();
  assert.deepEqual(deltas, [{ content: 'часть' }]);
  assert.equal(timers.size, 0);
  ctl.abort();
  await stopped(pending);
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});

for (const status of [200, 400, 503, 401]) {
  await scenario(`отмена при чтении тела HTTP ${status}`, async ({ ctl, start, stopped, calls, deltas, timers }) => {
    let finish;
    const pending = start(() => ({
      ok: status === 200, status, headers: new Headers({ 'content-type': 'application/json' }), body: {},
      text: () => new Promise(resolve => { finish = resolve; }),
    }));
    await nextTurn();
    assert.equal(typeof finish, 'function');
    assert.equal(timers.size, 0);
    ctl.abort();
    await stopped(pending);
    assert.equal(calls[0].signal.aborted, true);
    finish(status === 400 ? 'unknown field stream_options' : json);
    await nextTurn();
    assert.equal(calls.length, 1);
    assert.deepEqual(deltas, []);
  });
}

for (const format of ['SSE', 'JSON']) {
  await scenario(`отмена из onDelta: ${format}`, async ({ ctl, start, stopped, deltas }) => {
    const pending = start(format === 'SSE' ? () => new Response(sse) : jsonResponse, () => ctl.abort());
    await stopped(pending);
    assert.deepEqual(deltas, [{ reasoning: 'r' }]);
  });
}

for (const failure of ['сбой сети', 'HTTP 429']) {
  await scenario(`отмена в паузе перед повтором: ${failure}`, async ({ ctl, start, stopped, timers }) => {
    const pending = start(() => {
      if (failure === 'сбой сети') throw new TypeError('network');
      return new Response('busy', { status: 429 });
    });
    await nextTurn();
    assert.deepEqual([...timers.values()], [600]);
    ctl.abort();
    await stopped(pending);
  });
}

await scenario('отмена между таймером и повтором', async ({ ctl, start, fire, stopped }) => {
  const pending = start(() => new Response('busy', { status: 502 }));
  await nextTurn();
  fire(600);
  ctl.abort();
  await stopped(pending);
});

await scenario('таймаут подключения допускает успешный повтор', async ({ ctl, calls, start, fire }) => {
  const pending = start(() => calls.length === 1 ? new Promise(() => {}) : jsonResponse());
  fire(60000);
  await nextTurn();
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(ctl.signal.aborted, false);
  fire(600);
  assert.equal((await pending).content, 'ok');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].signal.aborted, false);
});

await scenario('исчерпание повторов сохраняет ошибку HTTP и снимает слушатели', async ({ start, calls, ctl, fire }) => {
  const pending = start(() => new Response('busy', { status: 503 }));
  for (const ms of [600, 1200]) {
    await nextTurn();
    assert.equal(getEventListeners(ctl.signal, 'abort').length, 1);
    fire(ms);
  }
  await assert.rejects(pending, { name: 'ApiError', status: 503, raw: 'busy' });
  assert.equal(calls.length, 3);
});

await scenario('успешный SSE после отказа от stream_options', async ({ start, calls }) => {
  const result = await start(() => calls.length === 1
    ? new Response('unknown field stream_options', { status: 400 }) : new Response(sse));
  assert.equal(result.content, 'ok');
  assert.equal(calls.length, 2);
  assert.equal('stream_options' in JSON.parse(calls[1].body), false);
});
