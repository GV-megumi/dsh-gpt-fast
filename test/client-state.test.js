import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { createPolicy } from '../policy.js';
import { createClientState } from '../client-state.js';

const policy = createPolicy();
const { providerState, channelState, openBlank, chatChoice, rootStatus, watchRoutes } = createClientState(policy);
const provider = 'gpt-route', model = 'gpt-6.3-astra', ns = 'llm-pi-ai';
const active = { provider, settingsNs: ns, settingsPath: ['providers', provider] };
const overlay = { provider, settingsNs: 'other', settingsPath: [] };
const grant = { namespace: ns, sessions: ['main'], newChats: true };
const form = { status: 'ready', value: { channels: { [provider]: grant } } };
const profile = { api: 'openai-responses', baseURL: 'https://demo.invalid/v1/' };
const mirror = { status: 'ready', error: null, view: { namespaces: [
  { ns, value: { providers: { [provider]: profile } } },
  { ns: 'other', value: { ...profile, baseURL: 'https://other.invalid/v1' } },
] } };
const routes = row => ({ status: 'ready', rows: new Map([[provider, row]]) });

test('menu and bolt follow the current channel only in a confirmed live blank', () => {
  const session = { sessionId: 'B', openState: 'open', blank: true };
  const live = openBlank(session, 'B');
  assert.equal(live, true);
  assert.equal(chatChoice(grant, 'B', live, true), true);
  assert.equal(chatChoice({ ...grant, newChats: false }, 'B', live, true), undefined);
  assert.equal(chatChoice(grant, 'B', live, undefined), null, 'wait for the host instead of guessing');
  assert.equal(chatChoice(grant, 'B', live, false), false, 'a fork can look blank');
  assert.equal(chatChoice(undefined, 'B', live, true), undefined, 'no active grant');
  for (const patch of [{ sessionId: 'A' }, { openState: 'loading' }, { running: true }, { removed: true },
    { promptAttempted: true }, { awaitingFirstTurn: true }, { subagent: {} }, { blank: false }]) {
    const inactive = openBlank({ ...session, ...patch }, 'B');
    assert.equal(inactive, false);
    assert.equal(chatChoice(grant, 'B', inactive, true), undefined);
  }
});

test('a newly opened menu does not report off while it computes the current fingerprint', () => {
  for (const open of [true, false]) {
    assert.equal(chatChoice(grant, undefined, open, true), null, 'still reading');
    assert.equal(chatChoice(grant, 'main', open, true), true, 'matches the active bolt');
    assert.equal(chatChoice(grant, null, open, true), undefined, 'Web Crypto unavailable, not pending');
    assert.equal(chatChoice(undefined, undefined, open, true), undefined, 'no grant, no menu row');
  }
});

test('old saved choices and explicit blank opt-outs outrank changes from another workspace', () => {
  const channels = { ...grant, excluded: ['pinned-off'] };
  for (const blank of [true, false, undefined]) {
    assert.equal(chatChoice(channels, 'pinned-off', true, blank), false);
    assert.equal(chatChoice({ ...channels, newChats: false }, 'main', true, blank), true);
    assert.equal(chatChoice(channels, 'child', false, blank), undefined, 'preserve root inheritance');
  }
});

test('a shadow row cannot expose the original grant, even if both profiles still exist', () => {
  const resolve = row => channelState(form, mirror, routes(row), provider, model).channel;
  assert.equal(resolve(active), grant);
  for (const row of [overlay, undefined, { ...active, error: 'bad' }, { ...active, settingsPath: [] },
    { ...active, settingsPath: ['providers', 'wrong'] }]) assert.equal(resolve(row), undefined);
  assert.equal(channelState(form, mirror, routes(active), provider, 'other').channel, undefined);
  assert.equal(policy.routeEndpoint(overlay, 'other', mirror.view.namespaces), 'https://other.invalid/v1/responses');
  assert.equal(resolve(active), grant);
});

test('a ready settings mirror with an error offers recovery, not a stale Fast state', () => {
  const result = channelState(form, { ...mirror, error: 'offline' }, routes(active), provider, model);
  assert.equal(result.failed, true);
  assert.equal(result.channel, undefined);
  assert.equal(policy.choice(result.channel, 'main'), undefined);
  const off = policy.manualChoice(result.saved, { key: 'child', target: 'child', action: 'disable' });
  assert.equal(policy.choice(off, 'child'), false);
  assert.equal(off.newChats, true);
  assert.equal(result.saved.newChats, true);
  assert.deepEqual(channelState(form, mirror, { status: 'loading' }, provider, model), {});
  assert.equal(channelState(form, mirror, routes(active), provider, model).channel, grant);
});

test('failed refresh never offers an opt-out against a shadowed, stale or unverifiable grant', () => {
  const error = { ...mirror, error: 'timeout' };
  for (const directory of [routes(overlay), routes(undefined), routes({ ...active, error: 'invalid' }),
    routes({ ...active, settingsPath: ['providers', 'wrong'] }), { status: 'error' }, { status: 'loading' },
    { ...routes(active), revision: 7 }]) {
    const result = channelState({ ...form, revision: 6 }, error, directory, provider, model);
    assert.equal(result.failed, true);
    assert.equal(result.channel ?? result.saved, undefined, 'retry only, never mutate a stale grant');
  }
  const missing = channelState(form, mirror, { status: 'error' }, provider, model);
  assert.equal(missing.failed, true);
  assert.equal(missing.saved, undefined);
});

test('provider editor and model menu require the same live, current snapshots', () => {
  const ready = { ...form, revision: 9 };
  const directory = { ...routes(active), revision: 9 };
  for (const [settings, hints] of [[{ ...mirror, status: 'idle' }, directory],
    [mirror, { ...directory, revision: 10 }], [mirror, { status: 'loading' }],
    [mirror, routes({ ...active, provider: 'another' })]]) {
    assert.deepEqual(providerState(ready, settings, hints, provider), {});
    assert.deepEqual(channelState(ready, settings, hints, provider, model), {});
  }
  assert.equal(providerState(ready, mirror, directory, provider).grant, grant);
  assert.equal(channelState(ready, mirror, directory, provider, model).channel, grant);
  assert.equal(providerState(ready, mirror, routes(overlay), provider).grant, undefined);
});

test('cached root selection does not light the bolt during failure or retry', () => {
  assert.equal(rootStatus('error', false, true), 'error');
  assert.equal(rootStatus('loading', true, true), 'loading');
  assert.equal(rootStatus('loading', false, true), 'loading');
  assert.equal(rootStatus('ready', true, true), 'ready');
  assert.equal(rootStatus('ready', false, false), 'unknown');
  assert.equal(rootStatus('idle', false, false), 'loading');
});

function directoryFixture() {
  const hooks = new Map();
  const on = (event, fn) => { hooks.set(event, fn); return () => hooks.delete(event); };
  const state = { declared: [active], registered: [{ id: provider }], reads: [] };
  const llm = {
    listProviders: async () => ({ ok: true, value: state.registered }),
    listConfigurableProviders: async () => state.answer ?? { ok: true, value: state.declared },
  };
  const store = watchRoutes({ remote: { llm, $on: on }, on, effect(fn) { state.dispose = fn(); } },
    { ensure: async options => { state.reads.push(options.refresh); } });
  return { hooks, state, store };
}

test('join active routes, invalidate immediately, ignore out-of-order reads and clean up', async () => {
  const { hooks, state, store } = directoryFixture();
  let changes = 0;
  const stop = store.subscribe(() => changes++);
  await tick();
  assert.equal(store.getSnapshot().rows.get(provider), active);
  const delayed = Promise.withResolvers();
  state.answer = delayed.promise;
  hooks.get('llm/adapters-updated')();
  assert.equal(store.getSnapshot().status, 'loading');
  state.answer = null;
  state.declared = [overlay];
  hooks.get('settings/document-updated')(ns);
  await tick();
  delayed.resolve({ ok: true, value: [active] });
  await tick();
  assert.equal(store.getSnapshot().rows.get(provider), overlay);
  state.registered = [];
  hooks.get('llm/models-updated')();
  await tick();
  assert.equal(store.getSnapshot().rows.size, 0);
  assert.ok(changes >= 3);
  stop();
  state.dispose();
  assert.equal(hooks.size, 0);
});

test('connection or directory failure clears the old grant; explicit retry refreshes settings too', async () => {
  const { hooks, state, store } = directoryFixture();
  await tick();
  state.answer = { ok: false, error: { message: 'offline' } };
  hooks.get('connection/reset')();
  await tick();
  assert.deepEqual(store.getSnapshot(), { status: 'error' });
  state.answer = null;
  await store.retry();
  assert.equal(state.reads.at(-1), true);
  assert.equal(store.getSnapshot().rows.get(provider), active);
  const delayed = Promise.withResolvers();
  state.answer = delayed.promise;
  const later = store.retry();
  state.dispose();
  delayed.resolve({ ok: true, value: [overlay] });
  await later;
  assert.equal(store.getSnapshot().rows, undefined);
});

test('a newer settings notification blocks stale view until the form catches up', async () => {
  const { hooks, state, store } = directoryFixture();
  await tick();
  const resolve = revision => channelState({ ...form, revision }, mirror, store.getSnapshot(), provider, model).channel;
  assert.equal(resolve(4), grant);
  hooks.get('settings/document-updated')('dsh-gpt-fast', 6);
  hooks.get('settings/document-updated')('dsh-gpt-fast', 5);
  assert.equal(resolve(4), undefined);
  assert.equal(resolve(5), undefined);
  assert.equal(resolve(6), grant);
  hooks.get('connection/reset')();
  await tick();
  assert.equal(resolve(0), grant);
  state.dispose();
});
