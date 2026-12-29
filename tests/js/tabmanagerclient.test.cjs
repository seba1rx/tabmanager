'use strict';

// Unit tests for assets/seba1rx_tabmanagerclient.js (useLiveness, sessionLost,
// tabStatus.check). No dependencies: node:test + a vm context with fake
// browser globals. Run with: node --test tests/js/

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(
    path.join(__dirname, '..', '..', 'assets', 'seba1rx_tabmanagerclient.js'),
    'utf8'
);
const TAB_ID = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';

/**
 * Loads the client in a fresh context and runs init().
 *
 * @param {{ indexed?: boolean, visible?: boolean }} options
 */
async function loadClient({ indexed = true, visible = true } = {}) {
    const document = new EventTarget();
    document.visibilityState = visible ? 'visible' : 'hidden';
    document.cookie = '';

    const storage = new Map([['unique-tab-id', TAB_ID]]);
    const timers = new Set();
    let nextTimer = 1;
    const fetchCalls = [];
    const status = { indexed };

    const context = {
        document,
        console,
        CustomEvent,
        EventTarget,
        Promise,
        Date,
        Object,
        RegExp,
        Math,
        navigator: { sendBeacon: () => true },
        sessionStorage: {
            getItem: (k) => storage.get(k) ?? null,
            setItem: (k, v) => storage.set(k, String(v)),
        },
        setTimeout: (fn) => { fn(); return 0; },
        setInterval: () => { const id = nextTimer++; timers.add(id); return id; },
        clearInterval: (id) => { timers.delete(id); },
        fetch: async (url, init) => {
            fetchCalls.push({ url, method: init?.method });
            return { ok: true, json: async () => ({ indexed: status.indexed }) };
        },
        addEventListener: () => {},
    };
    context.window = context;
    vm.createContext(context);
    vm.runInContext(SOURCE + '\n;globalThis.TabManagerClient = TabManagerClient;', context);

    const client = context.TabManagerClient;
    await client.init();
    fetchCalls.length = 0;

    const lost = [];
    document.addEventListener('tabmanager:session-lost', (e) => lost.push(e.detail));

    return {
        client,
        document,
        fetchCalls,
        lost,
        status,
        beating: () => client.heartbeat._timer !== null,
        setVisible(v) {
            document.visibilityState = v ? 'visible' : 'hidden';
            document.dispatchEvent(new Event('visibilitychange'));
        },
    };
}

const flush = () => new Promise((r) => setImmediate(r));
const emit = (source, type, detail) => source.dispatchEvent(new CustomEvent(type, { detail }));
const statusCalls = (env) => env.fetchCalls.filter((c) => c.url === '/tabmanager/tab-status').length;

test('without useLiveness the heartbeat runs while visible (unchanged behavior)', async () => {
    const env = await loadClient();
    assert.equal(env.beating(), true);

    env.setVisible(false);
    assert.equal(env.beating(), false);

    env.setVisible(true);
    await flush();
    assert.equal(env.beating(), true);
    assert.equal(statusCalls(env), 1);
});

test('connected stops the heartbeat; disconnected and unavailable bring it back', async () => {
    const env = await loadClient();
    const ws = new EventTarget();
    env.client.useLiveness(ws);
    assert.equal(env.beating(), true, 'nothing changes until connected');

    emit(ws, 'connected', { reconnected: false });
    assert.equal(env.beating(), false);
    assert.equal(env.client.liveness.connected, true);

    emit(ws, 'disconnected');
    await flush();
    assert.equal(env.beating(), true);

    emit(ws, 'connected', { reconnected: false });
    assert.equal(env.beating(), false);

    emit(ws, 'unavailable');
    await flush();
    assert.equal(env.beating(), true);
    assert.equal(statusCalls(env), 2, 'each fallback checks the tab before beating');
});

test('available does nothing: it waits for connected', async () => {
    const env = await loadClient();
    const ws = new EventTarget();
    env.client.useLiveness(ws);
    emit(ws, 'connected', { reconnected: false });
    emit(ws, 'disconnected');
    await flush();
    env.client.heartbeat.stop();
    env.fetchCalls.length = 0;

    emit(ws, 'available');
    await flush();
    assert.equal(env.beating(), false);
    assert.equal(env.fetchCalls.length, 0);
});

test('disconnected does not start the heartbeat while the tab is hidden', async () => {
    const env = await loadClient();
    const ws = new EventTarget();
    env.client.useLiveness(ws);
    emit(ws, 'connected', { reconnected: false });

    env.setVisible(false);
    emit(ws, 'disconnected');
    assert.equal(env.beating(), false);
});

test('visibilitychange does not restart the heartbeat while connected', async () => {
    const env = await loadClient();
    const ws = new EventTarget();
    env.client.useLiveness(ws);
    emit(ws, 'connected', { reconnected: false });

    env.setVisible(false);
    env.setVisible(true);
    await flush();

    assert.equal(statusCalls(env), 1, 'the tab-status check still runs');
    assert.equal(env.beating(), false);
    assert.equal(env.fetchCalls.filter((c) => c.url === '/tabmanager/heartbeat').length, 0);
});

test('reconnected runs tabStatus.check(); first connection does not', async () => {
    const env = await loadClient();
    const ws = new EventTarget();
    env.client.useLiveness(ws);

    emit(ws, 'connected', { reconnected: false });
    await flush();
    assert.equal(statusCalls(env), 0);

    emit(ws, 'disconnected');
    emit(ws, 'connected', { reconnected: true });
    await flush();
    assert.equal(statusCalls(env), 1);
    assert.deepEqual(env.lost, []);
});

test('reconnection that finds the tab gone dispatches session-lost', async () => {
    const env = await loadClient();
    const ws = new EventTarget();
    env.client.useLiveness(ws);
    emit(ws, 'connected', { reconnected: false });
    emit(ws, 'disconnected');

    env.status.indexed = false;
    emit(ws, 'connected', { reconnected: true });
    await flush();

    assert.equal(env.lost.length, 1);
    assert.equal(env.lost[0].tabId, TAB_ID);
});

test('heartbeat does not come back on disconnected after the session was lost', async () => {
    const env = await loadClient();
    const ws = new EventTarget();
    env.client.useLiveness(ws);
    emit(ws, 'connected', { reconnected: false });

    env.client.sessionLost();
    emit(ws, 'disconnected');
    assert.equal(env.beating(), false);
});

test('useLiveness(null) detaches the source and restores the heartbeat', async () => {
    const env = await loadClient();
    const ws = new EventTarget();
    env.client.useLiveness(ws);
    emit(ws, 'connected', { reconnected: false });
    assert.equal(env.beating(), false);

    env.client.useLiveness(null);
    assert.equal(env.beating(), true);
    assert.equal(env.client.liveness.connected, false);

    emit(ws, 'connected', { reconnected: false });
    assert.equal(env.beating(), true, 'old source is no longer listened to');
});

test('sessionLost() stops the heartbeat and dispatches the event with the tab id', async () => {
    const env = await loadClient();
    assert.equal(env.beating(), true);

    env.client.sessionLost();

    assert.equal(env.beating(), false);
    assert.equal(env.lost.length, 1);
    assert.equal(env.lost[0].tabId, TAB_ID);
});

test('tabStatus.check() goes through sessionLost() when the tab is not indexed', async () => {
    const env = await loadClient({ indexed: false });
    const result = await env.client.tabStatus.check();

    assert.equal(result, false);
    assert.equal(env.lost.length, 1);
    assert.equal(env.beating(), false);
});

test('visibilitychange to visible on a lost tab dispatches once and keeps the heartbeat off', async () => {
    const env = await loadClient();
    env.setVisible(false);
    env.status.indexed = false;
    env.setVisible(true);
    await flush();

    assert.equal(env.lost.length, 1);
    assert.equal(env.beating(), false);
});

test('fallback after a deletion while connected dispatches session-lost and keeps the heartbeat off', async () => {
    const env = await loadClient();
    const ws = new EventTarget();
    env.client.useLiveness(ws);
    emit(ws, 'connected', { reconnected: false });

    env.status.indexed = false;
    emit(ws, 'disconnected');
    await flush();

    assert.equal(env.lost.length, 1);
    assert.equal(env.beating(), false, 'a beat would re-create the tab empty');
    assert.equal(env.fetchCalls.filter((c) => c.url === '/tabmanager/heartbeat').length, 0);
});

test('useLiveness() again while connected restarts the heartbeat until the new source connects', async () => {
    const env = await loadClient();
    const ws = new EventTarget();
    env.client.useLiveness(ws);
    emit(ws, 'connected', { reconnected: false });
    assert.equal(env.beating(), false);

    const ws2 = new EventTarget();
    env.client.useLiveness(ws2);
    assert.equal(env.client.liveness.connected, false);
    assert.equal(env.beating(), true);

    emit(ws2, 'connected', { reconnected: false });
    assert.equal(env.beating(), false);
});

test('sessionLost() dispatches once per loss', async () => {
    const env = await loadClient();
    env.client.sessionLost();
    env.client.sessionLost();
    assert.equal(env.lost.length, 1);

    // The tab is indexed again (e.g. re-registered): a new loss dispatches again
    await env.client.tabStatus.check();
    env.client.sessionLost();
    assert.equal(env.lost.length, 2);
});

test('concurrent tabStatus.check() calls share one request', async () => {
    const env = await loadClient();
    const [a, b] = await Promise.all([env.client.tabStatus.check(), env.client.tabStatus.check()]);
    assert.equal(a, true);
    assert.equal(b, true);
    assert.equal(statusCalls(env), 1);
});

test('resume followed by visibilitychange on a lost tab dispatches session-lost once', async () => {
    const env = await loadClient();
    env.setVisible(false);
    env.status.indexed = false;

    env.document.dispatchEvent(new Event('resume'));
    env.setVisible(true);
    await flush();

    assert.equal(statusCalls(env), 1, 'the second check reuses the one in flight');
    assert.equal(env.lost.length, 1);
    assert.equal(env.beating(), false);
});

test('resume (Page Lifecycle) runs tabStatus.check()', async () => {
    const env = await loadClient();
    env.document.dispatchEvent(new Event('resume'));
    await flush();
    assert.equal(statusCalls(env), 1);
});
