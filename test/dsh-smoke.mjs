// Optional offline integration check, run in the installed DSH Node runtime.
// Real Cordis waterfalls + pi-ai + OpenAI SDK. No user data or upstream traffic.
// --bili: use the installed billion-context interceptor with a loopback-only sink.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { apply, Config } from '../index.js';
import { sessionKey } from '../request.js';

const requireDSH = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
const load = name => import(pathToFileURL(requireDSH.resolve('@deepseek-ai/' + name)).href);
const { Context } = await load('cordis');
const { LlmRuntime, markAgentLoopRequest } = await load('dsh-llm');
const { SettingsForms } = await load('dsh-settings');
const { updateVolatile } = await load('cosmokit');
const pi = await load('dsh-llm-pi-ai');
const ctx = new Context();
const provider = 'demo', model = 'gpt-6.3-astra';
const relay = process.argv.includes('--bili');
const endpoint = 'https://example.invalid/v1/responses';
const calls = [];
const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
const original = globalThis.fetch;
const capture = async (url, init) => {
  assert.equal(String(url), endpoint);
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
  const target = '/bili/' + endpoint;
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.url, target);
      assert.equal(req.method, 'POST');
      const body = Buffer.concat(await Array.fromAsync(req)).toString();
      const reply = await capture(endpoint, { body });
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
      assert.equal(String(input), origin + target);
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
    forms,
    allow: (sessions, expected = revision) => forms.mutate(ns, [
      { op: 'set', path, value: { namespace: 'llm-pi-ai', sessions } },
    ], expected),
    revoke: () => forms.mutate(ns, [{ op: 'unset', path }], revision),
  };
}

async function send(sessionId) {
  const tools = [{ name: 'example', description: 'Test', parameters: { type: 'object', properties: {} } }];
  const signal = AbortSignal.timeout(5000);
  const call = await ctx.llm.prepareCall({ provider, model }, signal);
  const request = markAgentLoopRequest(Object.freeze({ ...call.config, sessionId, messages: Object.freeze(messages),
    tools, toolHistory: { tools, updates: [] }, signal }));
  const chunks = await Array.fromAsync(call.stream(request));
  const finish = chunks.at(-1);
  assert.equal(finish?.reason?.kind, 'stop', JSON.stringify(finish?.reason));
  return calls.at(-1);
}

let stopRelay;
try {
  if (relay) stopRelay = await setupRelay();
  else globalThis.fetch = capture;
  new LlmRuntime(ctx);
  ctx.provide('credentials', { resolve: async () => ({ value: 'offline-fixture' }) });
  const providers = { [provider]: {
    apiKeyEnv: 'TEST_FIXTURE', baseURL: 'https://example.invalid/v1', api: 'openai-responses', models: [{ id: model }],
  } };
  const config = Config({});
  const settings = settingsFixture(config, providers);
  ctx.provide('settings', settings.forms);
  pi.apply(ctx, pi.Config({ providers }));
  const baseline = await send('alpha');
  apply(ctx, config);
  assert.deepEqual(await send('alpha'), baseline);
  await settings.allow([]);
  assert.deepEqual(await send('alpha'), baseline);
  const enabled = [sessionKey(provider, 'alpha')];
  await settings.allow(enabled);
  await assert.rejects(settings.allow([], 0), { name: 'SettingsConflictError' });
  const fast = await send('alpha');
  const normal = await send('beta');
  assert.equal(fast.service_tier, 'priority', 'missing priority on the enabled chat');
  assert.deepEqual(fast, { ...baseline, service_tier: 'priority' });
  assert.equal(normal.service_tier, undefined);
  const ids = fast.input.filter(item => item.call_id).map(item => item.call_id);
  assert.deepEqual(ids, [callId, callId]);
  await settings.allow([]);
  assert.deepEqual(await send('alpha'), baseline);
  await settings.allow(enabled);
  await settings.revoke();
  assert.deepEqual(config.channels.get(), {});
  assert.deepEqual(await send('alpha'), baseline);
  assert.equal(calls.length, 7);
  console.log('DSH settings + adapter OK:', relay ? 'billion-context' : 'direct',
    'tiers:', calls.map(body => body.service_tier ?? '-').join(' '), 'call_id lengths:', ids.map(x => x.length));
} finally {
  await ctx.fiber.dispose();
  const restored = relay || globalThis.fetch === capture;
  Object.defineProperty(globalThis, 'fetch', originalDescriptor);
  await stopRelay?.();
  assert.ok(restored, 'fetch was not restored');
}
