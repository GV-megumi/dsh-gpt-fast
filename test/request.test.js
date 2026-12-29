import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { Config, routeGuard } from '../index.js';
import { installPriority, sessionKey } from '../request.js';

const provider = 'demo';
const model = 'gpt-6.3-astra';
const namespace = 'llm-pi-ai';
const sessionId = 'chat-one';
const baseURL = 'https://example.invalid/v1/';
const url = baseURL + 'responses';
const key = sessionKey(provider, sessionId);
const native = new WeakSet();
function loopRequest(patch = {}) {
  const input = Object.freeze({ provider, model, sessionId, messages: Object.freeze([]),
    signal: new AbortController().signal, toolHistory: { tools: [], updates: [] }, ...patch });
  native.add(input);
  return input;
}
const request = loopRequest();
const payload = { model, stream: true, input: [{ role: 'user', content: 'Example' }] };
const post = { method: 'POST', body: JSON.stringify(payload) };
const tier = init => JSON.parse(init.body).service_tier;

function fixture(t) {
  const hooks = {}, disposers = [];
  class LlmRuntime {}
  const entry = { options: { name: '@deepseek-ai/dsh-llm' },
    moduleNamespace: { default: LlmRuntime, isAgentLoopRequest: request => native.has(request) } };
  const state = {
    channels: { [provider]: { namespace, sessions: [key] } },
    row: { provider, settingsNs: namespace, settingsPath: ['providers', provider] },
    profile: { api: 'openai-responses', baseURL },
    services: { loader: { entries: () => [entry, owner] } },
    otherProfiles: {},
  };
  const owner = { options: { id: namespace }, fiber: { effectiveConfig: {
    providers: { get: () => ({ [provider]: state.profile, ...state.otherProfiles }) },
  } } };
  const ctx = {
    get: name => state.services[name],
    on(name, listener) {
      const previous = hooks[name];
      hooks[name] = previous ? (...args) => { previous(...args); return listener(...args); } : listener;
    },
    effect(start) { disposers.push(start()); },
    llm: Object.assign(new LlmRuntime(), {
      listProviders: () => state.dormant ? [] : [provider, ...Object.keys(state.otherProfiles)].map(id => ({ id })),
      listConfigurableProviders: () => [state.row, ...Object.keys(state.otherProfiles).map(id =>
        ({ provider: id, settingsNs: namespace, settingsPath: ['providers', id] }))],
    }),
    settings: { describe(options) {
      assert.deepEqual(options, { redactSecrets: true });
      return [{ ns: namespace, value: { providers: { [provider]: state.profile, ...state.otherProfiles } } }];
    } },
  };
  const captured = [];
  const original = (input, init) => {
    captured.push({ input, init });
    if (state.error) throw state.error;
    return init;
  };
  const runtime = { fetch: original };
  const { requestPermit, captureRoute } = routeGuard(ctx);
  installPriority(ctx, () => state.channels, requestPermit, runtime);
  const dispose = () => disposers.splice(0).reverse().forEach(stop => stop());
  t.after(dispose);
  const stream = (input, produce) => {
    const original = { provider: input.provider, model: input.model };
    const proposal = hooks['agent/request']({ agent: { id: input.sessionId }, signal: input.signal }, () => original);
    assert.equal(proposal, original);
    return hooks['llm/stream'](input, produce);
  };
  function prepare(input = request, patch = {}) {
    const headers = new Headers({ 'x-test': 'same' });
    const out = hooks['llm-pi-ai/request-headers']({ ...input, baseURL, ...patch }, headers, () => headers);
    assert.equal(out, headers);
    assert.deepEqual([...out], [['x-test', 'same']]);
  }
  async function send({ input = request, meta, address = url, init = post } = {}) {
    const result = await Array.fromAsync(stream(input, async function* () {
      await tick();
      prepare(input, meta);
      await tick();
      yield runtime.fetch(address, init);
    }));
    return result[0];
  }
  return { runtime, state, captured, hooks, stream, prepare, send, dispose, original, requestPermit, captureRoute };
}

test('default off; a provider grant alone never enables a chat; revocation is live', async t => {
  const { state, send } = fixture(t);
  state.channels = Config({}).channels.get();
  assert.equal(await send(), post);
  state.channels = Config({ channels: { [provider]: { namespace } } }).channels.get();
  assert.equal(await send(), post);
  state.channels = { [provider]: { namespace, sessions: [key] } };
  assert.equal(tier(await send()), 'priority');
  state.channels[provider].sessions = [];
  assert.equal(await send(), post);
  delete state.channels[provider];
  assert.equal(await send(), post);
});

// Model a live DSH tree. Ordinary forks also carry parentSession, but rootOf
// deliberately returns the fork itself. A nested child needs no live creator.
function tree(t) {
  const fixtureState = fixture(t);
  const { state, send } = fixtureState;
  state.selection = { provider, model };
  const root = { id: sessionId, model: { current: () => state.selection } };
  const child = { id: 'child', session: { header: { origin: 'subagent', parentSession: sessionId } } };
  const nested = { id: 'nested', session: { header: { origin: 'subagent', parentSession: 'gone' } } };
  const fork = { id: 'fork', session: { header: { parentSession: sessionId } } };
  const live = new Map([root, child, nested, fork].map(agent => [agent.id, agent]));
  state.services.agents = live;
  state.services.subagents = { rootOf: agent => agent === child || agent === nested ? root : agent };
  const ask = (id, patch = {}, opts = {}) => send({ input: loopRequest({ sessionId: id, ...patch }), ...opts });
  return { ...fixtureState, live, ask };
}

test('managed descendants follow live root Fast without copying preferences to children or forks', async t => {
  const { state, ask } = tree(t);
  const channel = state.channels[provider];
  const results = await Promise.all([sessionId, 'child', 'nested', 'fork', 'unknown'].map(id => ask(id)));
  assert.deepEqual(results.map(tier), ['priority', 'priority', 'priority', undefined, undefined]);
  assert.deepEqual(channel.sessions, [key]);
  channel.sessions = [];
  assert.equal(await ask('child'), post);
  channel.sessions = [key];
  assert.equal(tier(await ask('nested')), 'priority');
  delete state.channels[provider];
  assert.equal(await ask('child'), post);
});

test('both the selected root route and actual child route must qualify, even across providers', async t => {
  const { state, ask, hooks } = tree(t);
  const other = { provider: 'second', model: 'gpt-other' };
  const init = { ...post, body: JSON.stringify({ ...payload, model: other.model, reasoning: { effort: 'low' } }) };
  const sendOther = () => ask('child', other, { init });
  state.otherProfiles.second = { api: 'openai-responses', baseURL };
  assert.equal(await sendOther(), init);
  state.channels.second = { namespace, sessions: [] };
  assert.deepEqual(JSON.parse((await sendOther()).body), { ...JSON.parse(init.body), service_tier: 'priority' });
  state.channels.second.namespace = 'replaced';
  assert.equal(await sendOther(), init);
  state.channels.second.namespace = namespace;
  state.selection = other; // A saved preference on the inactive route is not consent.
  assert.equal(await ask('child'), post);
  state.channels.second.sessions = [sessionKey('second', sessionId)];
  assert.equal(tier(await ask('child')), 'priority');
  state.otherProfiles.second.api = 'openai-completions';
  hooks['settings/document-updated']();
  assert.equal(await ask('child'), post);
  state.selection = { provider, model };
  assert.equal(await sendOther(), init);
  state.selection = { provider, model: 'non-gpt' };
  assert.equal(await ask('child'), post);
});

test('an explicit child choice overrides inheritance only for that child and provider', async t => {
  const { state, ask } = tree(t);
  const childKey = sessionKey(provider, 'child');
  state.channels = Config({ channels: { [provider]: { namespace, sessions: [key], excluded: [childKey] } } }).channels.get();
  assert.equal(await ask('child'), post);
  assert.equal(tier(await ask('nested')), 'priority');
  state.channels = Config({ channels: { [provider]: { namespace, sessions: [childKey] } } }).channels.get();
  assert.equal(tier(await ask('child')), 'priority');
  assert.equal(await ask('nested'), post);
  assert.equal(await ask(sessionId), post);
});

test('a child opt-out stays on its provider when switching away and back', async t => {
  const { state, ask } = tree(t);
  const other = { provider: 'second', model: 'gpt-other' };
  const init = { ...post, body: JSON.stringify({ ...payload, model: other.model }) };
  state.otherProfiles.second = { api: 'openai-responses', baseURL };
  state.channels.second = { namespace, sessions: [] };
  state.channels[provider].excluded = [sessionKey(provider, 'child')];
  assert.equal(await ask('child'), post);
  assert.equal(tier(await ask('child', other, { init })), 'priority');
  assert.equal(await ask('child'), post);
  assert.equal(tier(await ask(sessionId)), 'priority');
});

test('inheritance cannot bypass child identity, request guards or missing live ownership', async t => {
  const { state, ask, live } = tree(t);
  for (const patch of [{ purpose: 'summary' }, { signal: AbortSignal.abort() }]) {
    assert.equal(await ask('child', patch), post);
  }
  const other = { ...post, body: JSON.stringify({ ...payload, model: 'other' }) };
  assert.equal(await ask('child', { model: 'other' }, { init: other }), other);
  assert.equal(await ask('child', {}, { meta: { sessionId } }), post);
  const explicit = { ...post, body: JSON.stringify({ ...payload, service_tier: 'default' }) };
  assert.equal(await ask('child', {}, { init: explicit }), explicit);
  state.selection = undefined;
  assert.equal(await ask('child'), post);
  state.selection = { provider, model };
  state.services.subagents.rootOf = () => { throw new Error('owner no longer resident'); };
  assert.equal(await ask('child'), post);
  delete state.services.subagents;
  assert.equal(await ask('child'), post);
  live.clear();
  assert.equal(tier(await ask(sessionId)), 'priority');
});

test('browser and host fingerprints agree, including Unicode and separator characters', async () => {
  for (const pair of [[provider, sessionId], ['通道/1', 'a|b🤝']]) {
    const bytes = new TextEncoder().encode(JSON.stringify(pair));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    assert.equal(sessionKey(...pair), Buffer.from(digest).toString('hex'));
  }
  assert.notEqual(sessionKey('a|b', 'c'), sessionKey('a', 'b|c'));
});

test('only the outer object changes; preserve JSON bytes, tools, headers and abort signal', async t => {
  const { send, captured } = fixture(t);
  const body = '{ "model":"gpt-6.3-astra", "stream": true, "input":[{"call_id":"call_a","arguments":"{}","n":9007199254740993}] }\r\n';
  const init = Object.freeze({ ...post, body, signal: request.signal, headers: new Headers({ 'x-test': 'same' }) });
  const out = await send({ init, address: new URL(url + '?v=1') });
  assert.equal(out.body, body.slice(0, -3) + ',"service_tier":"priority"}\r\n');
  assert.equal(out.headers, init.headers);
  assert.equal(out.signal, init.signal);
  assert.equal(captured.length, 1);
  assert.equal(init.body, body);
});

test('concurrent chats using one endpoint do not share state', async t => {
  const { send, runtime } = fixture(t);
  const inputs = Array.from({ length: 60 }, (_, i) => loopRequest({ sessionId: i % 3 ? `other-${i}` : sessionId }));
  const results = await Promise.all(inputs.map(input => send({ input })));
  results.forEach((result, i) => assert.equal(tier(result), i % 3 ? undefined : 'priority'));
  assert.equal(runtime.fetch(url, post), post);
});

test('skip other channels, non-GPT models, unscoped, one-shot and auxiliary requests', async t => {
  const { send } = fixture(t);
  for (const patch of [{ provider: 'other' }, { sessionId: undefined }, { purpose: 'session-title' },
    { purpose: 'summary' }, { signal: undefined }, { signal: AbortSignal.abort() }]) {
    assert.equal(await send({ input: loopRequest(patch) }), post);
  }
  const other = { ...post, body: JSON.stringify({ ...payload, model: 'other' }) };
  assert.equal(await send({ input: loopRequest({ model: 'other' }), init: other }), other);
  assert.equal(await send({ input: { ...request } }), post);
  const { toolHistory, ...oneShot } = request;
  assert.equal(await send({ input: Object.freeze(oneShot) }), post);
});

test('a frozen copy of a native request has no billing authority', async t => {
  const { send } = fixture(t);
  assert.equal(tier(await send()), 'priority');
  assert.equal(await send({ input: Object.freeze({ ...request }) }), post);
});

test('if the live marker is absent or belongs to another runtime, do not infer it', async t => {
  const { send, state } = fixture(t);
  const loader = state.services.loader;
  delete state.services.loader;
  assert.equal(await send(), post);
  const [entry] = loader.entries();
  state.services.loader = loader;
  const mod = entry.moduleNamespace;
  entry.moduleNamespace = { ...mod, default: class OtherRuntime {} };
  assert.equal(await send(), post);
  entry.moduleNamespace = mod;
  assert.equal(tier(await send()), 'priority');
});

test('do not authorize an earlier prepared address, even when metadata and fetch agree', async t => {
  const { send, state, hooks } = fixture(t);
  const old = 'https://stale.invalid/v1';
  for (const prefix of ['', 'http://127.0.0.1:5000/bili/']) {
    assert.equal(await send({ meta: { baseURL: old }, address: prefix + old + '/responses' }), post);
  }
  assert.equal(tier(await send()), 'priority');
  state.profile.baseURL = old;
  hooks['llm/adapters-updated']();
  assert.equal(await send(), post);
  assert.equal(tier(await send({ meta: { baseURL: old }, address: old + '/responses' })), 'priority');
});

test('enabling Fast after preparation never upgrades an outstanding request, including inherited choices', async t => {
  for (const id of [sessionId, 'child']) {
    const { state, hooks, prepare, runtime, ask } = tree(t);
    const input = loopRequest({ sessionId: id });
    const proposal = { provider, model };
    state.channels[provider].sessions = [];
    assert.equal(await hooks['agent/request']({ agent: { id }, signal: input.signal }, async () => proposal), proposal);
    state.channels[provider].sessions = [key];
    const output = hooks['llm/stream'](input, async function* () {
      prepare(input);
      yield runtime.fetch(url, post);
    });
    assert.equal((await Array.fromAsync(output))[0], post);
    assert.equal(tier(await ask(id)), 'priority');
  }
});

test('broadcasts retire prepared requests, not a first-turn choice on the same route', t => {
  const { hooks, requestPermit, captureRoute } = fixture(t);
  const sameRoute = captureRoute(provider, namespace);
  for (const [event, subject] of [['credentials/record-updated', 'other:account'],
    ['credentials/reference-updated', 'OTHER_FIXTURE'], ['llm/adapters-updated'],
    ['settings/document-updated', namespace], ['llm/models-updated', provider]]) {
    const before = requestPermit(provider, namespace);
    hooks[event](subject);
    assert.equal(sameRoute(), true, event);
    assert.notEqual(requestPermit(provider, namespace), before, event);
  }
});

test('queued choices reject a changed owner, source, path, endpoint, protocol or inactive channel', t => {
  for (const change of [state => { state.row.settingsNs = 'shadow'; },
    state => { state.profile = { ...state.profile, apiKeyEnv: 'SECOND_FIXTURE' }; },
    state => { state.row.settingsPath = ['providers', 'wrong']; },
    state => { state.row.defaultBaseURL = 'https://other.invalid/v1'; },
    state => { state.profile.baseURL = 'https://other.invalid/v1'; },
    state => { state.profile.api = 'other'; }, state => { state.dormant = true; }]) {
    const { hooks, state, captureRoute } = fixture(t);
    const sameRoute = captureRoute(provider, namespace);
    assert.equal(sameRoute(), true);
    change(state);
    hooks['credentials/record-updated']('other:account');
    assert.equal(sameRoute(), false, String(change));
  }
});

test('in-place provider or credential changes invalidate only the pending attempt, including before fetch', async t => {
  for (const [event, ...args] of [['settings/document-updated', namespace, 3],
    ['credentials/reference-updated', 'TEST_FIXTURE'], ['credentials/record-updated', 'fixture']]) {
    for (const stage of ['prepared', 'headers']) {
      const { hooks, prepare, runtime, send } = fixture(t);
      await hooks['agent/request']({ agent: { id: sessionId }, signal: request.signal }, async () => ({ provider, model }));
      if (stage === 'prepared') hooks[event]?.(...args);
      const pair = hooks['llm/stream'](request, async function* () {
        prepare();
        if (stage === 'headers') hooks[event]?.(...args);
        yield runtime.fetch(url, post);
      });
      assert.equal((await Array.fromAsync(pair))[0], post, `${event} at ${stage}`);
      assert.equal(tier(await send()), 'priority');
    }
  }
});

test('revocation, route withdrawal and namespace changes during a stream take effect before fetch', async t => {
  for (const change of [state => { state.channels = {}; }, state => { state.dormant = true; },
    state => { state.row.settingsNs = 'shadow'; }]) {
    const { state, stream, prepare, runtime } = fixture(t);
    const pair = stream(request, async function* () {
      prepare();
      change(state);
      yield runtime.fetch(url, post);
    });
    assert.equal((await Array.fromAsync(pair))[0], post);
  }
});

test('each request observes its own preparation, including retries sharing a turn signal', async t => {
  const { hooks, prepare, runtime, send, stream } = fixture(t);
  const invoke = async () => (await Array.fromAsync(hooks['llm/stream'](request, async function* () {
    prepare();
    yield runtime.fetch(url, post);
  })))[0];
  assert.equal(await invoke(), post);
  hooks['agent/request']({ agent: { id: 'another-session' }, signal: request.signal }, () => ({}));
  assert.equal(await invoke(), post);
  hooks['agent/request']({ agent: { id: sessionId }, signal: request.signal }, () => ({}));
  hooks['llm/adapters-updated']();
  assert.equal(await invoke(), post);
  const step = stream(request, async function* () {
    prepare();
    hooks['llm/adapters-updated']();
    yield runtime.fetch(url, post);
  });
  assert.equal((await Array.fromAsync(step))[0], post);
  assert.equal(tier(await send()), 'priority');
});

test('validate current row ownership and protocol; settings failures preserve normal access', async t => {
  const { state, send, hooks } = fixture(t);
  assert.equal(tier(await send()), 'priority');
  state.row.settingsNs = 'other';
  assert.equal(await send(), post);
  state.row.settingsNs = namespace;
  for (const api of ['openai-completions', 'openai-codex-responses', undefined]) {
    state.profile.api = api;
    hooks['settings/document-updated'](namespace, 2);
    assert.equal(await send(), post);
  }
  state.profile = { ...state.profile, api: 'openai-responses' };
  assert.equal(tier(await send()), 'priority');
  state.row = null;
  assert.equal(await send(), post);
});

test('only the built-in OpenAI provider can inherit the catalog protocol', () => {
  const row = { options: { id: 'row', name: '@deepseek-ai/dsh-llm-pi-ai/provider', config: {} }, fiber: {} };
  const { requestPermit: allowed } = routeGuard({ on() {}, get: () => ({ entries: () => [row] }),
    llm: { listProviders: () => [{ id: 'openai' }, { id: 'other' }], listConfigurableProviders: () => [
    { provider: 'openai', settingsNs: 'row', settingsPath: [], defaultBaseURL: 'https://api.openai.com/v1' },
    { provider: 'other', settingsNs: 'row', settingsPath: [] },
  ] }, settings: { describe: () => [{ ns: 'row', value: {} }] } });
  const permit = allowed('openai', 'row');
  assert.ok(permit);
  assert.equal(allowed('openai', 'row'), permit);
  row.options.config = {};
  assert.notEqual(allowed('openai', 'row'), permit);
  assert.equal(allowed('other', 'row'), false);
  // A custom registrar can silently change its route without changing the
  // loader row. Its config identity cannot vouch for the prepared request.
  row.options.name = 'example-dynamic-registrar';
  assert.equal(allowed('openai', 'row'), false);
});

test('skip missing or mismatched adapter metadata and other endpoints', async t => {
  const { send, stream, runtime } = fixture(t);
  const unprepared = stream(request, async function* () { yield runtime.fetch(url, post); });
  assert.equal((await Array.fromAsync(unprepared))[0], post);
  for (const meta of [{ baseURL: 'bad' }, { baseURL: 'ftp://example.invalid/v1/' }, { sessionId: 'other' },
    { model: 'gpt-other' }, { provider: 'other' }, { purpose: 'one-shot' }]) {
    assert.equal(await send({ meta }), post);
  }
  for (const address of ['https://elsewhere.invalid/v1/responses', baseURL + 'chat/completions', url + '/compact', 'invalid']) {
    assert.equal(await send({ address }), post);
  }
});

test('recognize the exact Responses destination behind a local billion-context relay', async t => {
  const { send, captured } = fixture(t);
  const relay = 'http://127.0.0.1:47001/bili/';
  for (const address of [relay + url, new URL(relay + url + '?v=1'),
    'http://[::1]:8000/bili/responses/' + url, 'http://localhost:61001/bili/' + url]) {
    const init = { ...post, body: JSON.stringify({ ...payload, x_bili_msg_ids: ['1'] }) };
    const out = await send({ address, init });
    assert.equal(tier(out), 'priority');
    assert.deepEqual(JSON.parse(out.body), { ...JSON.parse(init.body), service_tier: 'priority' });
    assert.equal(captured.at(-1).input, address);
  }
  for (const address of [relay + 'https://other.invalid/v1/responses', relay + url + '/compact',
    relay + 'http://example.invalid/v1/responses', relay + encodeURIComponent(url),
    'https://relay.invalid/bili/' + url, 'http://127.0.0.1.evil.invalid/bili/' + url,
    'http://localhost:61001/other/' + url, 'http://localhost:61001/?url=' + url,
    'http://user@127.0.0.1:47001/bili/' + url, 'ftp://localhost/bili/' + url]) {
    assert.equal(await send({ address }), post);
  }
  const address = relay + url;
  assert.equal(await send({ address, input: loopRequest({ sessionId: 'not-enabled' }) }), post);
  assert.equal(await send({ address, meta: { provider: 'other' } }), post);
  const explicit = { ...post, body: JSON.stringify({ ...payload, service_tier: 'default' }) };
  assert.equal(await send({ address, init: explicit }), explicit);
});

test('respect explicit tiers, signed and nonstandard payloads; fix stale content length', async t => {
  const { send } = fixture(t);
  const bodies = [{ service_tier: 'default' }, { service_tier: null }, { service_tier: 'flex' },
    { model: 'gpt-other' }, { stream: false }, { input: 'other' }].map(patch => ({ body: JSON.stringify({ ...payload, ...patch }) }));
  for (const patch of [...bodies, { method: 'PUT' }, { body: null }, { body: '{' }, { headers: { digest: 'signed' } },
    { headers: { 'content-encoding': 'gzip' } }, { headers: { 'content-digest': 'signed' } }]) {
    const init = { ...post, ...patch };
    assert.equal(await send({ init }), init);
  }
  const headers = new Headers({ 'Content-Length': '1', 'X-Test': 'preserved' });
  const out = await send({ init: { ...post, headers } });
  assert.equal(out.headers.has('content-length'), false);
  assert.equal(headers.get('content-length'), '1');
  assert.equal(out.headers.get('x-test'), 'preserved');
});

test('one attempt consumes its match even if the body is not editable', async t => {
  const { stream, runtime, prepare } = fixture(t);
  const pair = stream(request, async function* () {
    prepare();
    yield runtime.fetch(url, { ...post, body: '{' });
    yield runtime.fetch(url, post);
  });
  assert.equal((await Array.fromAsync(pair))[1], post);
});

test('nested auxiliary streams, consumer code and late callbacks remain unmodified', async t => {
  const { stream, runtime, prepare, send } = fixture(t);
  const late = Promise.withResolvers();
  let eventual;
  const outer = stream(request, async function* () {
    prepare();
    eventual = late.promise.then(() => { prepare(); return runtime.fetch(url, post); });
    yield await send({ input: { ...request, purpose: 'session-title' } });
    yield runtime.fetch(url, post);
  });
  const seen = [];
  for await (const result of outer) {
    assert.equal(runtime.fetch(url, post), post);
    seen.push(tier(result));
  }
  assert.deepEqual(seen, [undefined, 'priority']);
  late.resolve();
  assert.equal(await eventual, post);
});

test('cancellation returns the native iterator and fetch errors are not replayed', async t => {
  const { state, captured, stream, prepare, send, runtime } = fixture(t);
  let cleaned = false;
  const source = stream(request, async function* () {
    try { prepare(); yield 'chunk'; }
    finally { cleaned = true; assert.equal(runtime.fetch(url, post), post); }
  });
  for await (const chunk of source) { assert.equal(chunk, 'chunk'); break; }
  assert.equal(cleaned, true);
  state.error = new Error('offline');
  await assert.rejects(send(), state.error);
  assert.equal(captured.length, 2);
});

test('disposal restores the original fetch and never overwrites a later wrapper', async t => {
  const a = fixture(t);
  a.dispose();
  assert.equal(a.runtime.fetch, a.original);
  const b = fixture(t);
  const saved = b.runtime.fetch;
  const wrapper = (...args) => saved(...args);
  b.runtime.fetch = wrapper;
  b.dispose();
  assert.equal(b.runtime.fetch, wrapper);
  assert.equal(await b.send(), post);
});
