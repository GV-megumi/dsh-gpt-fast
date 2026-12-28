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
const request = Object.freeze({ provider, model, sessionId, messages: Object.freeze([]),
  signal: new AbortController().signal, toolHistory: { tools: [], updates: [] } });
const payload = { model, stream: true, input: [{ role: 'user', content: 'Example' }] };
const post = { method: 'POST', body: JSON.stringify(payload) };
const tier = init => JSON.parse(init.body).service_tier;

function fixture(t) {
  const hooks = {}, disposers = [];
  const state = {
    channels: { [provider]: { namespace, sessions: [key] } },
    row: { provider, settingsNs: namespace, settingsPath: ['providers', provider] },
    profile: { api: 'openai-responses' },
  };
  const ctx = {
    on(name, listener) { hooks[name] = listener; },
    effect(start) { disposers.push(start()); },
    llm: { listConfigurableProviders: () => [state.row] },
    settings: { describe(options) {
      assert.deepEqual(options, { redactSecrets: true });
      return [{ ns: namespace, value: { providers: { [provider]: state.profile } } }];
    } },
  };
  const captured = [];
  const original = (input, init) => {
    captured.push({ input, init });
    if (state.error) throw state.error;
    return init;
  };
  const runtime = { fetch: original };
  installPriority(ctx, () => state.channels, routeGuard(ctx), runtime);
  const dispose = () => disposers.splice(0).reverse().forEach(stop => stop());
  t.after(dispose);
  const stream = (input, produce) => hooks['llm/stream'](input, produce);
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
  return { runtime, state, captured, hooks, stream, prepare, send, dispose, original };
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
  const inputs = Array.from({ length: 60 }, (_, i) => Object.freeze({ ...request, sessionId: i % 3 ? `other-${i}` : sessionId }));
  const results = await Promise.all(inputs.map(input => send({ input })));
  results.forEach((result, i) => assert.equal(tier(result), i % 3 ? undefined : 'priority'));
  assert.equal(runtime.fetch(url, post), post);
});

test('skip other channels, non-GPT models, unscoped, one-shot and auxiliary requests', async t => {
  const { send } = fixture(t);
  for (const patch of [{ provider: 'other' }, { sessionId: undefined }, { purpose: 'session-title' },
    { purpose: 'summary' }, { model: 'other' }, { signal: undefined }, { signal: AbortSignal.abort() }]) {
    assert.equal(await send({ input: Object.freeze({ ...request, ...patch }) }), post);
  }
  assert.equal(await send({ input: { ...request } }), post);
  const { toolHistory, ...oneShot } = request;
  assert.equal(await send({ input: Object.freeze(oneShot) }), post);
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
  state.profile.api = 'openai-responses';
  hooks['loader/volatile-update']();
  assert.equal(tier(await send()), 'priority');
  state.row = null;
  assert.equal(await send(), post);
});

test('only the built-in OpenAI provider can inherit the catalog protocol', () => {
  const allowed = routeGuard({ on() {}, llm: { listConfigurableProviders: () => [
    { provider: 'openai', settingsNs: 'row', settingsPath: [] },
    { provider: 'other', settingsNs: 'row', settingsPath: [] },
  ] }, settings: { describe: () => [{ ns: 'row', value: {} }] } });
  assert.equal(allowed('openai', 'row'), true);
  assert.equal(allowed('other', 'row'), false);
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
  assert.equal(await send({ address, input: Object.freeze({ ...request, sessionId: 'not-enabled' }) }), post);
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
