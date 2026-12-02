const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const WORKSPACE = 'chrome-extension://fixture/sidebar/sidebar.html?view=workspace';

function createClock() {
  let now = 0;
  let nextId = 1;
  const timers = [];
  return {
    setTimeout(fn, delay = 0) {
      const id = nextId++;
      timers.push({ id, fn, at: now + delay });
      return id;
    },
    clearTimeout(id) {
      const index = timers.findIndex((timer) => timer.id === id);
      if (index !== -1) timers.splice(index, 1);
    },
    advance(ms) {
      now += ms;
      for (let guard = 0; guard < 1000; guard += 1) {
        const due = timers.filter((timer) => timer.at <= now).sort((left, right) => left.at - right.at || left.id - right.id);
        if (!due.length) return;
        const timer = due[0];
        const index = timers.indexOf(timer);
        if (index !== -1) timers.splice(index, 1);
        timer.fn();
      }
      throw new Error('Clock advance did not settle');
    },
    pending() {
      return timers.length;
    }
  };
}

async function flush() {
  for (let step = 0; step < 20; step += 1) await new Promise((resolve) => setImmediate(resolve));
}

function worker({ tabs = [], close = true, timeout = 15000, clock = null, failOpen = false, logger = console } = {}) {
  const listeners = {};
  const calls = [];
  const staged = {};
  const event = (name) => ({ addListener: (listener) => { listeners[name] = listener; } });
  const context = vm.createContext({
    console: logger, URL, crypto: require('node:crypto'), setTimeout: clock ? clock.setTimeout : setTimeout, clearTimeout: clock ? clock.clearTimeout : clearTimeout,
    chrome: {
      action: { onClicked: event('action') },
      runtime: { onInstalled: event('install'), onConnect: event('connect'), onMessage: event('message'), getURL: (path) => 'chrome-extension://fixture/' + path },
      contextMenus: {
        onClicked: event('selection'),
        create: (menu, callback) => { calls.push({ menu }); callback(); }
      },
      sidePanel: {
        open: async (options) => {
          calls.push({ open: options });
          if (failOpen) throw new Error('no gesture');
        },
        ...(close ? { close: async (options) => { calls.push({ close: options }); } } : {})
      },
      tabs: {
        query: async ({ windowId }) => tabs.filter((tab) => tab.windowId === windowId),
        create: async (options) => { const tab = { id: 100, ...options }; tabs.push(tab); calls.push({ create: options }); return tab; },
        update: async (id, options) => { calls.push({ update: id, ...options }); return tabs.find((tab) => tab.id === id); },
        get: async (id) => { const tab = tabs.find((tab) => tab.id === id); if (!tab) throw new Error('Tab removed'); return tab; }
      },
      storage: { session: { set: async (data) => { calls.push({ stored: true, keys: Object.keys(data) }); Object.assign(staged, data); }, get: async () => staged } }
    }
  });
  vm.runInContext(readFileSync(resolve(__dirname, '..', 'background.js'), 'utf8').replace('const NAVIGATION_TIMEOUT = 15000;', `const NAVIGATION_TIMEOUT = ${timeout};`), context);
  const page = (view, windowId, tabId, reply = () => ({}), documentId = `${view}-${tabId}`) => {
    const handlers = {};
    const port = {
      name: 'sidemind-page', sender: { documentId, ...(tabId ? { tab: { id: tabId, windowId } } : {}) },
      onMessage: { addListener: (fn) => { handlers.message = fn; } },
      onDisconnect: { addListener: (fn) => { handlers.disconnect = fn; } },
      postMessage: (message) => { calls.push({ delivered: message }); const response = reply(message); if (response) queueMicrotask(() => handlers.message({ type: 'navigated', requestId: message.requestId, ...response })); }
    };
    listeners.connect(port);
    handlers.message({ type: 'ready', view, windowId });
    return handlers;
  };
  const dispatch = (message, sender = {}) => {
    let responded = false;
    let accepted;
    const pending = new Promise((resolve) => {
      accepted = listeners.message(message, sender, (value) => { responded = true; resolve(value); });
    });
    return { accepted, get responded() { return responded; }, pending };
  };
  const navigate = (view, sessionId = 'chat', windowId = 7, sender = {}) => dispatch({
    namespace: 'sidemind-navigation', type: 'switch', view, sessionId, windowId, anchor: { messageId: 'q', offset: 0.4 }
  }, sender).pending;
  return { listeners, calls, staged, page, navigate, dispatch };
}

test('the toolbar action opens the panel and install registers a selection-only menu', async () => {
  const { listeners, calls } = worker();
  listeners.action({ windowId: 7 });
  listeners.install();
  assert.equal(calls[0].open.windowId, 7);
  assert.equal(calls[1].menu.id, 'ask-sidemind');
  assert.deepEqual(Array.from(calls[1].menu.contexts), ['selection']);
  const manifest = JSON.parse(readFileSync(resolve(__dirname, '..', 'manifest.json'), 'utf8'));
  assert.equal(manifest.commands._execute_action.suggested_key.default, 'Alt+Shift+S');
  assert.equal(manifest.permissions.includes('contextMenus'), true);
});

test('selected text is staged per window while opening starts within the gesture', async () => {
  const { listeners, calls, staged } = worker();
  await listeners.selection({ menuItemId: 'ask-sidemind', selectionText: 'A passage', pageUrl: 'https://example.com' }, { windowId: 7, title: 'Article' });
  await listeners.selection({ menuItemId: 'ask-sidemind', selectionText: 'Other passage', frameUrl: 'https://example.org/frame' }, { windowId: 8 });
  assert.equal(calls[0].open.windowId, 7);
  assert.equal(calls[1].stored, true);
  assert.equal(staged['selection:7'].text, 'A passage');
  assert.equal(staged['selection:8'].url, 'https://example.org/frame');
});

test('large selections are bounded and non-web URLs are omitted', async () => {
  const { listeners, staged } = worker();
  await listeners.selection({ menuItemId: 'ask-sidemind', selectionText: 'x'.repeat(25000), pageUrl: 'javascript:alert(1)' }, { windowId: 1 });
  assert.equal(staged['selection:1'].text.length, 20000);
  assert.equal(staged['selection:1'].truncated, true);
  assert.equal(staged['selection:1'].url, '');
});

test('unrelated context menu events do not open or stage anything', async () => {
  const { listeners, calls } = worker();
  await listeners.selection({ menuItemId: 'other', selectionText: 'Ignore' }, { windowId: 1 });
  await listeners.selection({ menuItemId: 'ask-sidemind' }, { windowId: 1 });
  assert.equal(calls.length, 0);
});

test('navigation reuses only this window’s workspace and closes the sidebar after target acknowledgement', async () => {
  const tabs = [
    { id: 5, windowId: 7, active: true, url: 'https://example.com/article' },
    { id: 10, windowId: 7, url: 'chrome-extension://fixture/sidebar/sidebar.html?view=workspace#session=old' },
    { id: 11, windowId: 8, url: 'chrome-extension://fixture/sidebar/sidebar.html?view=workspace' }
  ];
  const fixture = worker({ tabs });
  const port = fixture.page('workspace', 7, 10, () => null);
  const navigating = fixture.navigate('workspace');
  await new Promise(setImmediate);
  assert.equal(fixture.calls.some((call) => call.close || call.update), false);
  const delivered = fixture.calls.find((call) => call.delivered).delivered;
  assert.equal(delivered.sessionId, 'chat');
  assert.equal(delivered.anchor.messageId, 'q');
  port.message({ type: 'navigated', requestId: delivered.requestId });
  assert.equal((await navigating).ok, true);
  assert.equal(fixture.calls.some((call) => call.create), false);
  assert.equal(fixture.calls.find((call) => call.update).update, 10);
  assert.equal(fixture.calls.at(-1).close.windowId, 7);
  assert.equal(fixture.staged['workspace-return:7'], 5);
});

test('a busy workspace is left on its conversation and the source sidebar remains open', async () => {
  const fixture = worker({ tabs: [{ id: 10, windowId: 7, url: 'chrome-extension://fixture/sidebar/sidebar.html?view=workspace' }] });
  fixture.page('workspace', 7, 10, () => ({ error: 'Generating a response. Stop it before switching views.' }));
  const result = await fixture.navigate('workspace');
  assert.equal(result.ok, false);
  assert.match(result.error, /Generating/);
  assert.equal(fixture.calls.some((call) => call.close || call.update || call.create), false);
});

test('new workspaces carry only the session in the URL and older Chrome keeps the sidebar open', async () => {
  const fixture = worker({ tabs: [{ id: 5, windowId: 7, active: true }], close: false });
  const navigating = fixture.navigate('workspace', 'chat with space');
  await new Promise(setImmediate);
  assert.equal(fixture.calls.find((call) => call.create).create.url, 'chrome-extension://fixture/sidebar/sidebar.html?view=workspace#session=chat%20with%20space');
  fixture.page('workspace', 7, 100);
  const result = await navigating;
  assert.equal(result.ok, true);
  assert.equal(result.closed, false);
});

test('returning to the sidebar waits for readiness and restores the original web tab', async () => {
  const fixture = worker({ tabs: [{ id: 5, windowId: 7 }, { id: 10, windowId: 7 }] });
  fixture.staged['workspace-return:7'] = 5;
  const navigating = fixture.navigate('sidebar', 'chat', 7, { documentId: 'workspace-10', tab: { id: 10, windowId: 7 } });
  await new Promise(setImmediate);
  assert.equal(fixture.calls.some((call) => call.update), false);
  fixture.page('sidebar', 7);
  assert.equal((await navigating).ok, true);
  assert.equal(fixture.calls.find((call) => call.update).update, 5);
});

test('a target load timeout reports failure without closing or navigating the source', async () => {
  const fixture = worker({ timeout: 20 });
  const result = await fixture.navigate('workspace');
  assert.equal(result.ok, false);
  assert.match(result.error, /did not load/);
  assert.equal(fixture.calls.some((call) => call.close || call.update), false);
});

test('switches in one window run one at a time and a failure does not jam the next', async () => {
  const tabs = [
    { id: 5, windowId: 7, active: true, url: 'https://example.com/a' },
    { id: 10, windowId: 7, url: WORKSPACE }
  ];
  const fixture = worker({ tabs });
  const page = fixture.page('workspace', 7, 10, () => null);
  const first = fixture.navigate('workspace', 'first');
  const second = fixture.navigate('workspace', 'second');
  await flush();
  assert.deepEqual(fixture.calls.filter((call) => call.delivered).map((call) => call.delivered.sessionId), ['first']);
  assert.equal(fixture.calls.some((call) => call.update || call.close), false);
  page.message({ type: 'navigated', requestId: fixture.calls.find((call) => call.delivered).delivered.requestId, error: 'Generating a response. Stop it before switching views.' });
  assert.equal((await first).ok, false);
  await flush();
  assert.deepEqual(fixture.calls.filter((call) => call.delivered).map((call) => call.delivered.sessionId), ['first', 'second']);
  assert.equal(fixture.calls.some((call) => call.close), false);
  page.message({ type: 'navigated', requestId: fixture.calls.filter((call) => call.delivered)[1].delivered.requestId });
  assert.equal((await second).ok, true);
  assert.equal(fixture.calls.filter((call) => call.close).length, 1);
  const third = fixture.navigate('workspace', 'third');
  await flush();
  assert.deepEqual(fixture.calls.filter((call) => call.delivered).map((call) => call.delivered.sessionId), ['first', 'second', 'third']);
  page.message({ type: 'navigated', requestId: fixture.calls.filter((call) => call.delivered).at(-1).delivered.requestId });
  assert.equal((await third).ok, true);
});

test('navigation in one window does not block or alter another window', async () => {
  const tabs = [
    { id: 5, windowId: 7, active: true, url: 'https://example.com/a' },
    { id: 10, windowId: 7, url: WORKSPACE },
    { id: 6, windowId: 8, active: true, url: 'https://example.com/b' },
    { id: 11, windowId: 8, url: WORKSPACE }
  ];
  const fixture = worker({ tabs });
  const slow = fixture.page('workspace', 7, 10, () => null);
  fixture.page('workspace', 8, 11);
  const first = fixture.navigate('workspace', 'left', 7);
  const second = fixture.navigate('workspace', 'right', 8);
  assert.equal((await second).ok, true);
  assert.equal(fixture.calls.some((call) => call.update === 11), true);
  assert.equal(fixture.calls.some((call) => call.close && call.close.windowId === 8), true);
  assert.equal(fixture.calls.some((call) => call.update === 10 || (call.close && call.close.windowId === 7)), false);
  assert.equal(fixture.staged['workspace-return:8'], 6);
  slow.message({ type: 'navigated', requestId: fixture.calls.find((call) => call.delivered?.sessionId === 'left').delivered.requestId });
  assert.equal((await first).ok, true);
  assert.equal(fixture.calls.some((call) => call.update === 10), true);
  assert.equal(fixture.staged['workspace-return:7'], 5);
});

test('invalid switches are refused immediately and a sender cannot steer another window', async () => {
  const tabs = [
    { id: 5, windowId: 7, active: true, url: 'https://example.com/a' },
    { id: 10, windowId: 7, url: WORKSPACE },
    { id: 6, windowId: 8, active: true, url: 'https://example.com/b' },
    { id: 11, windowId: 8, url: WORKSPACE }
  ];
  const fixture = worker({ tabs });
  const ignored = fixture.dispatch({ type: 'switch', view: 'workspace', sessionId: 'chat', windowId: 8 });
  assert.equal(ignored.accepted, undefined);
  assert.equal(ignored.responded, false);
  for (const message of [
    { namespace: 'sidemind-navigation', type: 'switch', view: 'popup', sessionId: 'chat', windowId: 7 },
    { namespace: 'sidemind-navigation', type: 'switch', view: 'workspace', sessionId: 'a'.repeat(201), windowId: 7 },
    { namespace: 'sidemind-navigation', type: 'switch', view: 'workspace', sessionId: 7, windowId: 7 },
    { namespace: 'sidemind-navigation', type: 'switch', view: 'workspace', sessionId: 'chat', windowId: '7' },
    { namespace: 'sidemind-navigation', type: 'switch', view: 'workspace', sessionId: 'chat', windowId: 7.5 }
  ]) {
    const rejected = fixture.dispatch(message, { tab: { id: 10, windowId: message.windowId } });
    assert.equal(rejected.accepted, undefined, JSON.stringify(message));
    const refusal = await rejected.pending;
    assert.equal(refusal.ok, false, JSON.stringify(message));
    assert.equal(refusal.error, 'Invalid navigation target.');
  }
  assert.equal(fixture.calls.some((call) => call.create || call.update || call.close || call.stored || call.delivered), false);
  fixture.page('workspace', 7, 10);
  fixture.page('workspace', 8, 11);
  const sent = fixture.dispatch({
    namespace: 'sidemind-navigation', type: 'switch', view: 'workspace', sessionId: 'kept', windowId: 8,
    anchor: { messageId: 'q', offset: 0.4 }
  }, { tab: { id: 10, windowId: 7 } });
  assert.equal(sent.accepted, true);
  const result = await sent.pending;
  assert.equal(result.ok, true);
  assert.equal(result.tabId, 10);
  assert.equal(fixture.calls.some((call) => call.update === 11), false);
  assert.equal(fixture.staged['workspace-return:7'], 5);
  assert.equal(fixture.staged['workspace-return:8'], undefined);
});

test('acknowledgement waits out the timeout, ignores the wrong port, and a disconnect only cancels its own waiter', async () => {
  const clock = createClock();
  const tabs = [
    { id: 5, windowId: 7, active: true, url: 'https://example.com/a' },
    { id: 10, windowId: 7, url: WORKSPACE },
    { id: 6, windowId: 8, active: true, url: 'https://example.com/b' },
    { id: 11, windowId: 8, url: WORKSPACE }
  ];
  const fixture = worker({ tabs, clock });
  const target = fixture.page('workspace', 7, 10, () => null);
  const stranger = fixture.page('workspace', 7, 99, () => null);
  const other = fixture.page('workspace', 8, 11, () => null);
  const navigating = fixture.navigate('workspace', 'chat', 7);
  const elsewhere = fixture.navigate('workspace', 'other', 8);
  await flush();
  const requestId = fixture.calls.find((call) => call.delivered?.sessionId === 'chat').delivered.requestId;
  stranger.message({ type: 'navigated', requestId });
  stranger.disconnect();
  await flush();
  let settled = false;
  navigating.then(() => { settled = true; }, () => { settled = true; });
  await flush();
  assert.equal(settled, false);
  assert.equal(fixture.calls.some((call) => call.update || call.close), false);
  other.message({ type: 'navigated', requestId: fixture.calls.find((call) => call.delivered?.sessionId === 'other').delivered.requestId });
  assert.equal((await elsewhere).ok, true);
  assert.equal(fixture.calls.some((call) => call.update === 11), true);
  assert.equal(settled, false);
  clock.advance(14999);
  await flush();
  assert.equal(settled, false);
  clock.advance(1);
  const result = await navigating;
  assert.equal(result.ok, false);
  assert.match(result.error, /did not become ready/);
  target.message({ type: 'navigated', requestId });
  await flush();
  assert.equal(fixture.calls.some((call) => call.update === 10 || (call.close && call.close.windowId === 7)), false);
});

test('selection storage stays bounded and is not queued behind navigation', async () => {
  const schemes = [
    ['https://example.com/a', 'https://example.com/a'],
    ['HTTP://Example.com/B', 'HTTP://Example.com/B'],
    ['http://127.0.0.1:8080/x', 'http://127.0.0.1:8080/x'],
    ['javascript:alert(1)', ''],
    ['data:text/html,hi', ''],
    ['file:///tmp/a', ''],
    ['chrome://settings', ''],
    ['chrome-extension://abc/page.html', ''],
    ['blob:https://example.com/uuid', ''],
    ['about:blank', ''],
    [' https://example.com', '']
  ];
  const schemeFixture = worker();
  for (const [pageUrl, expected] of schemes) {
    await schemeFixture.listeners.selection({ menuItemId: 'ask-sidemind', selectionText: pageUrl, pageUrl }, { windowId: 3, title: '  Article\n\tTitle  ' });
    assert.equal(schemeFixture.staged['selection:3'].url, expected, pageUrl);
    assert.equal(schemeFixture.staged['selection:3'].title, ' Article Title ');
    assert.deepEqual(schemeFixture.calls.filter((call) => call.keys).at(-1).keys, ['selection:3']);
  }
  await schemeFixture.listeners.selection({
    menuItemId: 'ask-sidemind', selectionText: 'Frame', frameUrl: 'javascript:alert(1)', pageUrl: 'https://example.com/real'
  }, { windowId: 3, title: 'Frame' });
  assert.equal(schemeFixture.staged['selection:3'].url, '');

  const logs = [];
  const failed = worker({ failOpen: true, logger: { log() {}, warn() {}, error: (...args) => logs.push(args.join(' ')) } });
  await failed.listeners.selection({ menuItemId: 'ask-sidemind', selectionText: 'Quoted', pageUrl: 'https://example.com' }, { windowId: 1, title: 'Post' });
  assert.match(logs.join('\n'), /Opening selected text/);
  assert.equal(failed.calls.some((call) => call.open), true);

  const tabs = [
    { id: 5, windowId: 7, active: true, url: 'https://example.com' },
    { id: 10, windowId: 7, url: WORKSPACE }
  ];
  const fixture = worker({ tabs });
  const page = fixture.page('workspace', 7, 10, () => null);
  const navigating = fixture.navigate('workspace');
  await flush();
  await fixture.listeners.selection({ menuItemId: 'ask-sidemind', selectionText: 'Quoted', pageUrl: 'https://example.com/post' }, { windowId: 7, title: 'Post' });
  assert.equal(fixture.staged['selection:7'].text, 'Quoted');
  assert.deepEqual(fixture.calls.filter((call) => call.keys?.includes('selection:7')).at(-1).keys, ['selection:7']);
  assert.equal(fixture.calls.some((call) => call.update || call.close), false);
  page.message({ type: 'navigated', requestId: fixture.calls.find((call) => call.delivered).delivered.requestId });
  assert.equal((await navigating).ok, true);
});

test('workspace matching ignores lookalikes and encodes the session only in the hash', async () => {
  const base = 'chrome-extension://fixture/sidebar/sidebar.html';
  const lookalikes = worker({
    tabs: [
      { id: 1, windowId: 7, active: true, url: 'https://example.com' },
      { id: 12, windowId: 7, url: `${base}?view=workspace2` },
      { id: 13, windowId: 7, url: 'chrome-extension://evil/sidebar/sidebar.html?view=workspace' },
      { id: 14, windowId: 7, url: 'https://example.com/sidebar/sidebar.html?view=workspace' },
      { id: 15, windowId: 7, url: `${base}#view=workspace` }
    ]
  });
  const creating = lookalikes.navigate('workspace', 'a/b?c#d<script>');
  await flush();
  assert.equal(lookalikes.calls.find((call) => call.create).create.url, `${base}?view=workspace#session=${encodeURIComponent('a/b?c#d<script>')}`);
  assert.equal(lookalikes.calls.find((call) => call.create).create.active, false);
  lookalikes.page('workspace', 7, 100);
  assert.equal((await creating).tabId, 100);
  assert.equal(lookalikes.calls.some((call) => [12, 13, 14, 15].includes(call.update)), false);

  const pending = worker({
    tabs: [{ id: 16, windowId: 7, active: true, url: '', pendingUrl: WORKSPACE }]
  });
  pending.page('workspace', 7, 16);
  const reused = await pending.navigate('workspace');
  assert.equal(reused.tabId, 16);
  assert.equal(pending.calls.some((call) => call.create), false);
  assert.equal(pending.staged['workspace-return:7'], undefined);
});

test('returning to the sidebar ignores itself, another window, and a closed tab', async () => {
  const occupied = worker({ tabs: [{ id: 4, windowId: 7 }] });
  occupied.staged['workspace-return:7'] = 4;
  occupied.page('sidebar', 7, 10, () => null, 'workspace-10');
  const waiting = occupied.navigate('sidebar', 'chat', 7, { documentId: 'workspace-10', tab: { id: 10, windowId: 7 } });
  await flush();
  assert.equal(occupied.calls.some((call) => call.delivered || call.update), false);
  occupied.page('sidebar', 7, 2);
  assert.equal((await waiting).ok, true);
  assert.equal(occupied.calls.find((call) => call.delivered).delivered.sessionId, 'chat');
  assert.equal(occupied.calls.find((call) => call.update).update, 4);

  const moved = worker({ tabs: [{ id: 5, windowId: 8 }, { id: 10, windowId: 7 }] });
  moved.staged['workspace-return:7'] = 5;
  moved.page('sidebar', 7, 3);
  assert.equal((await moved.navigate('sidebar', 'chat', 7, { documentId: 'workspace-10', tab: { id: 10, windowId: 7 } })).ok, true);
  assert.equal(moved.calls.some((call) => call.update), false);

  const closed = worker({ tabs: [{ id: 10, windowId: 7 }] });
  closed.staged['workspace-return:7'] = 404;
  closed.page('sidebar', 7, 3);
  assert.equal((await closed.navigate('sidebar', 'chat', 7, { documentId: 'workspace-10', tab: { id: 10, windowId: 7 } })).ok, true);
  assert.equal(closed.calls.some((call) => call.update), false);
});
