// Optional offline integration check, run in the installed DSH Node runtime.
// Real Cordis waterfalls + pi-ai + OpenAI SDK. No user data or upstream traffic.
// --bili: use the installed billion-context interceptor with a loopback-only sink.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { apply, Config, inject } from '../index.js';
import { createClientState } from '../client-state.js';
import { createPolicy } from '../policy.js';
import { sessionKey } from '../request.js';

const requireDSH = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
const load = name => import(pathToFileURL(requireDSH.resolve('@deepseek-ai/' + name)).href);
const { Context } = await load('cordis');
const { Loader } = await load('cordis-plugin-loader');
const { agentEvents } = await load('dsh-agent');
const { SessionDataService, ArraySessionData } = await load('dsh-session-data');
const { SessionStore } = await load('dsh-session-store');
const { SessionProjectionRegistry } = await load('dsh-session-projection');
const { markAgentLoopRequest } = await load('dsh-llm');
const { SettingsForms } = await load('dsh-settings');
const { updateVolatile } = await load('cosmokit');
const ctx = new Context();
class MemoryData extends SessionDataService {
  async createData(header) {
    return new ArraySessionData({ header, inheritedEventCount: 0, events: [] }, this);
  }
}

// Real SessionStore, append dispatch and projection registry; the data backend
// lives entirely in memory and cannot open sessions from the user's profile.
const detach = [];
async function open(id, mode = 'create', meta = {}) {
  const store = ctx.get('sessions');
  const data = await ctx.get('sessionData').create(id, { cwd: '/work/' + id, ...meta });
  const session = store.prepare(data, { mode });
  detach.push(store.enter(session));
  store.announce(session);
  await agentEvents(ctx, { id, session }).serial('agent/created', { source: mode === 'create' ? 'startup' : 'resume' });
  return session;
}
const blank = session => ctx.get('sessionProjections').getProjections(session).values.dshGptFastBlank;
async function firstTurn(session) {
  const signal = AbortSignal.timeout(5000);
  session.append('turn/start', { turn: 1 });
  const expected = { kind: 'enter', messages: [messages[0]], startsRequestSeries: true };
  const result = await agentEvents(ctx, { id: session.id, session }).waterfall('agent/pre-step', {
    signal, messages: expected.messages, modelSelection: { provider, model }, turn: 1, step: 1,
  }, async () => expected);
  assert.equal(result, expected);
}

const provider = 'demo', model = 'gpt-6.3-astra';
const relay = process.argv.includes('--bili');
const endpoint = 'https://example.invalid/v1/responses';
const overlay = 'https://overlay.invalid/v1/responses';
let expectedEndpoint = endpoint;
const calls = [];
const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
const original = globalThis.fetch;
const capture = async (url, init) => {
  assert.equal(String(url), expectedEndpoint);
  calls.push(JSON.parse(init.body));
  const item = { id: 'msg_example', type: 'message', role: 'assistant', status: 'in_progress', content: [] };
  const part = { type: 'output_text', text: '', annotations: [] };
  const done = { ...item, status: 'completed', content: [{ ...part, text: 'ok' }] };
  const completed = { type: 'response.completed', response: {
    id: 'resp_test', model, status: 'completed', output: [done],
    usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 },
  } };
  const events = [
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.content_part.added', output_index: 0, content_index: 0, part },
    { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: 'ok' },
    { type: 'response.output_item.done', output_index: 0, item: done },
    completed,
  ];
  return new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
};

// Run in an isolated process: the real interceptor installs its own global
// fetch accessor and reorders wrappers registered after it. No proxy is started.
async function setupRelay() {
  const resolve = createRequire(join(process.env.DSH_PROFILE_DIR, 'package.json')).resolve;
  const { installDshIntercepts } = await import(pathToFileURL(resolve('billion-context/dsh')).href);
  const target = () => '/bili/' + expectedEndpoint;
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.url, target());
      assert.equal(req.method, 'POST');
      const body = Buffer.concat(await Array.fromAsync(req)).toString();
      const reply = await capture(expectedEndpoint, { body });
      res.writeHead(200, Object.fromEntries(reply.headers));
      res.end(await reply.text());
    } catch (error) {
      res.writeHead(400);
      res.end(error.message);
    }
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  const stop = () => new Promise(ok => server.close(ok));
  try {
    const origin = 'http://127.0.0.1:' + server.address().port;
    globalThis.fetch = (input, init) => {
      assert.equal(String(input), origin + target());
      return original(input, init);
    };
    installDshIntercepts({ origin });
    return stop;
  } catch (error) {
    await stop();
    throw error;
  }
}

const callId = 'call_' + 'a'.repeat(32);
const itemId = 'fc_' + 'b'.repeat(50);
const id = `${callId}|${itemId}`;
assert.equal(id.length, 91);
const replayState = {
  response: { kind: 'pi-ai', version: 2, api: 'openai-responses', provider, model, stopReason: 'toolUse' },
  blocks: [{ type: 'tool-call' }],
};
const messages = [
  { role: 'user', id: 'm1', content: [{ type: 'text', text: 'Check example' }], source: { kind: 'user' } },
  { role: 'assistant', id: 'm2', content: [{ type: 'tool-call', id, name: 'example', arguments: '{}' }],
    source: { kind: 'model', provider, model, replayState } },
  { role: 'tool', id: 'm3', toolCallId: id, source: { kind: 'tool', callId: id }, content: [{ type: 'text', text: 'ok' }] },
];

// Run the installed settings path/revision logic against a memory-only editor.
// Do not start the profile loader, open a profile or write its settings.
function settingsFixture(config, providers) {
  const ns = 'dsh-gpt-fast';
  const entry = { options: { id: ns }, fiber: { runtime: { Config } } };
  let document = {}, revision = 0;
  const configEditor = {
    entries: () => [entry],
    async edit(target, change) {
      assert.equal(target, entry);
      const candidate = change(document, {});
      updateVolatile(config.channels, Config(structuredClone(candidate)).channels);
      document = candidate;
      revision++;
    },
  };
  const forms = Object.create(SettingsForms.prototype);
  forms.ownerContext = { configEditor };
  forms.configure = () => () => {};
  forms.describe = () => [{ ns, revision }, { ns: 'llm-pi-ai', value: { providers } }];
  const path = ['channels', provider];
  return {
    forms, entry, configEditor,
    click: (id, action, target = 'chat') => forms.mutate(ns, [{ op: 'set', path,
      value: createPolicy().manualChoice(config.channels.get()[provider], { key: sessionKey(provider, id), action, target }),
    }], revision),
    allow: (sessions, expected = revision, excluded) => forms.mutate(ns, [
      { op: 'set', path, value: { namespace: 'llm-pi-ai', sessions, ...(excluded && { excluded }) } },
    ], expected),
    revoke: () => forms.mutate(ns, [{ op: 'unset', path }], revision),
  };
}

async function prepare(sessionId) {
  const signal = AbortSignal.timeout(5000);
  const config = await agentEvents(ctx, { id: sessionId }).waterfall('agent/request',
    { signal, turn: 1, step: 1 }, () => Promise.resolve(Object.freeze({ provider, model })));
  return { signal, call: await ctx.llm.prepareCall(config, signal) };
}

async function send(sessionId, options = {}) {
  const tools = [{ name: 'example', description: 'Test', parameters: { type: 'object', properties: {} } }];
  const { signal, call } = options.prepared ?? await prepare(sessionId);
  const request = markAgentLoopRequest(Object.freeze({ ...call.config, sessionId, messages: Object.freeze(messages),
    tools, toolHistory: { tools, updates: [] }, signal }));
  const chunks = await Array.fromAsync(call.stream(options.unmarked ? Object.freeze({ ...request }) : request));
  const finish = chunks.at(-1);
  assert.equal(finish?.reason?.kind, 'stop', JSON.stringify(finish?.reason));
  return calls.at(-1);
}

let stopRelay;
try {
  if (relay) stopRelay = await setupRelay();
  else globalThis.fetch = capture;
  // Resolve the *host* module as production does. No second LLM package or
  // local replacement for its process-private agent-loop identity marker.
  await ctx.plugin(Loader, { baseUrl: pathToFileURL(join(process.env.DSH_INSTALL_DIR, 'package.json')).href });
  const loader = ctx.get('loader');
  await loader.create({ id: 'llm', name: '@deepseek-ai/dsh-llm' });
  await loader.await();
  assert.equal(loader.resolve('llm').moduleNamespace.markAgentLoopRequest, markAgentLoopRequest);
  const fixtureRefs = [];
  let duringResolve;
  ctx.provide('credentials', { resolve: async ref => {
    fixtureRefs.push(ref);
    if (duringResolve) await duringResolve();
    return { value: ref === 'SECOND_FIXTURE' ? 'offline-second' : 'offline-first' };
  } });
  const providers = { [provider]: {
    apiKeyEnv: 'TEST_FIXTURE', baseURL: 'https://example.invalid/v1', api: 'openai-responses', models: [{ id: model }],
  } };
  const config = Config({});
  const settings = settingsFixture(config, providers);
  const { chatChoice } = createClientState(createPolicy());
  function showsFast(session) {
    const eligible = blank(session);
    return chatChoice(config.channels.get()[provider], sessionKey(provider, session.id), true, eligible) === true;
  }
  await ctx.plugin(MemoryData);
  await ctx.plugin(SessionStore);
  await ctx.plugin(SessionProjectionRegistry);
  ctx.provide('settings', settings.forms);
  ctx.provide('configEditor', settings.configEditor);
  const root = { id: 'alpha', model: { current: () => ({ provider, model }) } };
  const child = { id: 'child' };
  const agents = new Map([root, child, { id: 'beta' }].map(agent => [agent.id, agent]));
  ctx.provide('agents', { get: id => agents.get(id) });
  ctx.provide('subagents', { rootOf: agent => agent === child ? root : agent });
  await loader.create({ id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers } });
  await loader.await();
  const baseline = await send('alpha');
  const childBaseline = await send('child');
  const live = await open('live-blank'); // already open at hot installation
  const old = await open('old');
  await firstTurn(old);
  assert.equal(blank(live), undefined);
  const plugin = ctx.plugin({ inject, apply(scope) {
    Object.defineProperty(scope.fiber, 'entry', { value: settings.entry, configurable: true });
    return apply(scope, config);
  } });
  await plugin;
  assert.deepEqual(await send('alpha'), baseline);
  await settings.allow([]);
  assert.deepEqual(await send('alpha'), baseline);
  // Previously unopened, reused live and restored blanks must converge;
  // neither a real prior turn nor a manual opt-out may be overwritten.
  await firstTurn(await open('beta'));
  assert.equal(showsFast(live), false);
  await settings.click('alpha', 'enable');
  const three = await open('three');
  const restoredBlank = await open('restored-blank', 'restore');
  const fork = await open('fork', 'create', { isSeeded: true });
  const newChild = await open('new-child', 'create', { origin: 'subagent', parentSession: 'alpha' });
  const four = await open('four');
  await settings.click('child', 'disable', 'child');
  const before = [old, live, restoredBlank, three, fork, newChild].map(blank);
  assert.equal(ctx.get('sessionProjections').summaryKeys().has('dshGptFastBlank'), false);
  assert.deepEqual([old, live, restoredBlank, three, fork, newChild].map(showsFast),
    [false, true, true, true, false, false], 'preview uses the actual host projection, not just a blank list row');
  for (const session of [three, four, live, restoredBlank, fork, newChild]) await firstTurn(session);
  const tiers = async ids => {
    const results = [];
    for (const id of ids) results.push((await send(id)).service_tier);
    return results;
  };
  assert.deepEqual(await tiers(['live-blank', 'restored-blank', 'old']),
    ['priority', 'priority', undefined], 'other workspaces: live blank / restored blank / used chat');
  assert.deepEqual(before, [false, true, true, true, false, false], 'only independent blanks preview the default');
  assert.equal(blank(restoredBlank), false);
  assert.deepEqual(await tiers(['alpha', 'beta', 'three', 'four', 'fork', 'new-child']),
    ['priority', undefined, 'priority', 'priority', undefined, undefined], 'first turn snapshot');
  const five = await open('five');
  const pinnedOff = await open('pinned-off');
  assert.deepEqual([live, five, pinnedOff].map(showsFast), [true, true, true]);
  await settings.click('pinned-off', 'disable');
  assert.deepEqual([live, five, pinnedOff].map(showsFast), [true, false, false]);
  await settings.click('four', 'disable');
  await firstTurn(five);
  await settings.click('alpha', 'enable');
  assert.deepEqual([live, five, pinnedOff].map(showsFast), [true, false, false]);
  await firstTurn(pinnedOff);
  assert.deepEqual(await tiers(['pinned-off', 'live-blank']), [undefined, 'priority']);
  assert.deepEqual(await tiers(['alpha', 'beta', 'three', 'four', 'five']),
    ['priority', undefined, 'priority', undefined, undefined], 'default off is not retroactive');
  const enabled = [sessionKey(provider, 'alpha')];
  await settings.allow(enabled);
  await assert.rejects(settings.allow([], 0), { name: 'SettingsConflictError' });
  const fast = await send('alpha');
  const normal = await send('beta');
  assert.equal(fast.service_tier, 'priority', 'missing priority on the enabled chat');
  assert.deepEqual(fast, { ...baseline, service_tier: 'priority' });
  assert.equal(normal.service_tier, undefined);
  const copied = await send('alpha', { unmarked: true });
  loader.builtins.shadow = { inject: ['piAiProviders'], apply(owner) {
    owner.piAiProviders.register(provider, { ...providers[provider], baseURL: 'https://overlay.invalid/v1' });
  } };
  await loader.create({ id: 'overlay', name: 'cordis:shadow' });
  await loader.await();
  expectedEndpoint = overlay;
  const shadow = await send('alpha');
  // The Fast revision has not moved. A failed mirror must still withhold
  // the old owner's opt-out; the settings revision would not reject it.
  const active = ctx.llm.listConfigurableProviders().find(row => row.provider === provider);
  assert.equal(active.settingsNs, 'overlay');
  const namespaces = settings.forms.describe();
  const revision = namespaces[0].revision;
  const failed = createClientState(createPolicy()).channelState(
    { status: 'ready', revision, value: { channels: config.channels.get() } },
    { status: 'ready', error: 'timeout', view: { namespaces } },
    { status: 'ready', revision, rows: new Map([[provider, active]]) }, provider, model);
  assert.deepEqual(failed, { failed: true }, 'retry only on a different provider row');
  const prepared = await prepare('alpha');
  loader.remove('overlay');
  await loader.await();
  const stale = await send('alpha', { prepared });
  expectedEndpoint = endpoint;
  const restored = await send('alpha');
  assert.deepEqual([copied, shadow, stale, restored].map(b => b.service_tier),
    [undefined, undefined, undefined, 'priority'], 'unmarked / shadow / old prepared / restored');
  // A different provider row may use exactly the same URL, but its own
  // credential reference. A prepared call still targets that prior row.
  loader.builtins.sameURL = { inject: ['piAiProviders'], apply(owner) {
    owner.piAiProviders.register(provider, { ...providers[provider], apiKeyEnv: 'SECOND_FIXTURE' });
  } };
  await loader.create({ id: 'shared', name: 'cordis:sameURL' });
  await loader.await();
  const shared = await prepare('alpha');
  loader.remove('shared');
  await loader.await();
  assert.deepEqual(await send('alpha', { prepared: shared }), baseline, 'same URL, obsolete row');
  assert.deepEqual(await send('alpha'), fast, 'fresh request after shared URL overlay');
  // A credential reference can change in place without a directory event.
  // Use the real volatile Loader update and record only the fixture names.
  let adapterChanges = 0;
  const stopCounting = ctx.on('llm/adapters-updated', () => { adapterChanges++; });
  async function replaceReference(apiKeyEnv) {
    const changed = { ...providers[provider], apiKeyEnv };
    await loader.update('llm-pi-ai', { config: { providers: { [provider]: changed } } });
    await loader.await();
    providers[provider] = changed;
  }
  await settings.revoke();
  const beforeGrant = await prepare('alpha');
  await replaceReference('SECOND_FIXTURE');
  ctx.emit('settings/document-updated', 'llm-pi-ai', 2);
  await settings.allow(enabled);
  const oldA = await send('alpha', { prepared: beforeGrant });
  const newB = await send('alpha');
  const beforeRefresh = await prepare('alpha');
  await replaceReference('TEST_FIXTURE');
  // Stream before the Settings mirror learns of the change. Fast stayed on.
  const oldB = await send('alpha', { prepared: beforeRefresh });
  const newA = await send('alpha');
  assert.deepEqual(fixtureRefs.slice(-4), ['TEST_FIXTURE', 'SECOND_FIXTURE', 'SECOND_FIXTURE', 'TEST_FIXTURE']);
  assert.deepEqual([oldA, newB, oldB, newA].map(item => item.service_tier),
    [undefined, 'priority', undefined, 'priority'], 'same row: grant after prepare / fresh / silent credential swap / fresh');
  assert.deepEqual([oldA, newB, oldB, newA], [baseline, fast, baseline, fast]);
  // The stream already has a permit, but the SDK has not called fetch yet.
  duringResolve = () => replaceReference('SECOND_FIXTURE');
  assert.deepEqual(await send('alpha'), baseline, 'changed during native credential resolution');
  duringResolve = undefined;
  assert.deepEqual(await send('alpha'), fast);
  assert.deepEqual(fixtureRefs.slice(-2), ['TEST_FIXTURE', 'SECOND_FIXTURE']);
  await replaceReference('TEST_FIXTURE');
  stopCounting();
  assert.equal(adapterChanges, 0);
  const ids = fast.input.filter(item => item.call_id).map(item => item.call_id);
  assert.deepEqual(ids, [callId, callId]);
  const inherited = { ...childBaseline, service_tier: 'priority' };
  assert.deepEqual(await send('child'), inherited, 'child must inherit priority and keep its own native payload');
  const childKey = sessionKey(provider, 'child');
  await settings.allow(enabled, undefined, [childKey]);
  assert.deepEqual(await send('child'), childBaseline, 'an explicit opt-out must override the root');
  assert.deepEqual(await send('alpha'), fast);
  await settings.allow(enabled, undefined, []);
  assert.deepEqual(await send('child'), inherited, 'reset resumes inheritance');
  await settings.allow([]);
  assert.deepEqual(await send('alpha'), baseline);
  assert.deepEqual(await send('child'), childBaseline);
  await settings.allow([childKey]);
  assert.deepEqual(await send('child'), inherited, 'saved child opt-in survives root opt-out');
  assert.deepEqual(await send('alpha'), baseline);
  await settings.allow(enabled);
  await settings.revoke();
  assert.deepEqual(config.channels.get(), {});
  assert.deepEqual(await send('alpha'), baseline);
  assert.deepEqual(await send('child'), childBaseline);
  // Stop only Fast, with settings still opted in. A relay owns the outer
  // fetch accessor, so check the captured body instead of function identity.
  await settings.allow(enabled);
  assert.deepEqual(await send('child'), inherited);
  await plugin.dispose();
  assert.equal(blank(live), undefined, 'Fast projection must leave with the plugin');
  if (!relay) assert.equal(globalThis.fetch, capture, 'fetch was not restored');
  assert.deepEqual(await send('alpha'), baseline, 'root still received priority after disable');
  assert.deepEqual(await send('child'), childBaseline, 'child still received priority after disable');
  assert.equal(calls.length, 47);
  console.log('DSH settings + adapter OK:', relay ? 'billion-context' : 'direct',
    'tiers:', calls.map(body => body.service_tier ?? '-').join(' '), 'call_id lengths:', ids.map(x => x.length));
} finally {
  for (const leave of detach) leave();
  await ctx.fiber.dispose();
  Object.defineProperty(globalThis, 'fetch', originalDescriptor);
  await stopRelay?.();
}
