import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Config, installDefaults } from '../index.js';
import { createPolicy } from '../policy.js';
import { sessionKey } from '../request.js';

const { choice, manualChoice } = createPolicy();
const namespace = 'llm-pi-ai';
const base = { namespace, sessions: [] };

// Simulate the config editor's serialized raw document, including the absence
// of fields that are present only in the effective schema defaults.
function fixture(channels = { a: base, b: base }) {
  const state = { raw: { channels: structuredClone(channels), untouched: 123 }, writes: 0, warnings: 0 };
  const current = () => Config(structuredClone(state.raw)).channels.get();
  const entry = {};
  let announce, queue = Promise.resolve();
  const editor = { edit(target, change) {
    assert.equal(target, entry);
    queue = queue.then(() => {
      state.beforeCommit?.();
      state.raw = change(state.raw);
      state.writes++;
    });
    return queue;
  } };
  installDefaults({
    on(event, fn) { assert.equal(event, 'agent/created'); announce = fn; },
    fiber: { entry }, get(name) { if (name === 'configEditor') return editor; },
    settings: { describe() {} }, logger: { warn() { state.warnings++; } },
  }, current, (provider, ns) => provider !== state.blocked && ns === namespace);
  function start(id, source = 'startup', patch = {}, signal) {
    return announce({ source, signal, agent: { id, session: { header: { id, isSeeded: false, ...patch } } } });
  }
  function click(id, action, provider = 'a', target = 'chat') {
    state.raw.channels[provider] = manualChoice(current()[provider], { key: sessionKey(provider, id), action, target });
  }
  const read = (id, provider = 'a') => choice(current()[provider], sessionKey(provider, id));
  return { state, start, click, read, current };
}

test('1 on → new 3 on → visit 2 off → new 4 on → 4 off → new 5 off, including restart', async () => {
  const first = fixture();
  await first.start('1');
  await first.start('2');
  assert.equal(first.state.writes, 0);
  first.click('1', 'enable');
  await first.start('3');
  await first.start('2', 'resume');
  const { start, read, click, current, state } = fixture(JSON.parse(JSON.stringify(first.state.raw.channels)));
  await start('4');
  assert.deepEqual(['1', '2', '3', '4'].map(id => !!read(id)), [true, false, true, true]);
  click('4', 'disable');
  await start('5');
  await start('3', 'resume');
  assert.deepEqual(['1', '2', '3', '4', '5'].map(id => !!read(id)), [true, false, true, false, false]);
  assert.equal(current().a.newChats, false);
  assert.equal(state.writes, 1);
  assert.equal(state.raw.untouched, 123);
  assert.deepEqual(current().a.sessions, ['1', '3'].map(id => sessionKey('a', id)));
});

test('default is per provider, never inferred from existing grants, children or reset', async () => {
  const { start, read, click, current, state } = fixture({ a: { ...base, sessions: [sessionKey('a', 'old')] }, b: base });
  await start('fresh');
  assert.equal(read('old'), true);
  assert.equal(read('fresh'), undefined);
  click('old', 'enable', 'b');
  click('child', 'enable', 'a', 'child');
  click('child', 'disable', 'b', 'child');
  assert.equal(read('child', 'b'), false);
  click('child', 'follow', 'b', 'child');
  assert.equal(read('child', 'b'), undefined);
  assert.equal(current().a.newChats, false);
  assert.equal(current().b.newChats, true);
  await start('after');
  assert.equal(read('after'), undefined);
  assert.equal(read('after', 'b'), true);
  assert.equal(read('fresh', 'b'), undefined);
  state.blocked = 'b';
  await start('hidden');
  state.blocked = undefined;
  assert.equal(read('hidden', 'b'), undefined);
  state.raw.channels.b = { ...base };
  await start('regranted');
  assert.equal(read('regranted', 'b'), undefined);
  assert.equal(read('after', 'b'), undefined);
});

test('skip existing sessions, forks, nested agents, side chats, rewinds and aborted creations', async () => {
  const { state, start, click } = fixture();
  click('parent', 'enable');
  for (const source of ['clear', 'resume', 'compact', 'unknown']) await start(source, source);
  for (const patch of [{ isSeeded: true }, { isSeeded: undefined }, { origin: 'subagent' }, { origin: 'rewind' },
    { origin: 'side' }, { parentSession: 'p' }, { delegationDepth: 2 }, { id: 'another' }]) {
    await start('excluded', 'startup', patch);
  }
  await start('aborted', 'startup', {}, AbortSignal.abort());
  assert.equal(state.writes, 0);
});

test('concurrent creation merges all enabled providers once; re-announcement is idempotent', async () => {
  const { start, state, click, current } = fixture();
  click('root', 'enable', 'a');
  click('root', 'enable', 'b');
  await Promise.all(['X', 'Y', 'Z'].map(id => start(id)));
  await start('X');
  assert.equal(state.writes, 3);
  for (const provider of ['a', 'b']) {
    assert.deepEqual(current()[provider].sessions, ['root', 'X', 'Y', 'Z'].map(id => sessionKey(provider, id)));
  }
});

test('late opt-out, deletion, ownership change, or editor failure never enables a new chat', async () => {
  for (const change of [channels => { delete channels.a; }, channels => { channels.a.namespace = 'replaced'; },
    channels => { channels.a.newChats = false; }, channels => { channels.a.excluded = [sessionKey('a', 'X')]; },
    () => { throw new Error('read-only'); }]) {
    const { start, click, state, read } = fixture();
    click('root', 'enable');
    state.beforeCommit = () => change(state.raw.channels);
    await start('X');
    assert.notEqual(read('X'), true);
    assert.equal(state.writes + state.warnings, 1);
  }
});

test('a saved opt-out wins over a duplicate opt-in on both sides of the wire', () => {
  const both = { sessions: ['K', 'K'], excluded: ['K'], newChats: true };
  assert.equal(choice(both, 'K'), false);
  assert.equal(choice(both, 'unknown'), undefined);
  const child = { key: 'K', target: 'child' };
  assert.deepEqual(manualChoice(both, { ...child, action: 'enable' }), { sessions: ['K'], excluded: [], newChats: true });
  assert.deepEqual(manualChoice(both, { ...child, action: 'follow' }), { sessions: [], excluded: [], newChats: true });
});

test('missing or ambiguous actions cannot silently change a default', () => {
  for (const change of [{ action: 'follow', target: 'chat' }, { action: 'enable' }, { target: 'child' },
    { action: false, target: 'chat' }, { action: 'disable', target: 'child', key: '' }]) {
    assert.throws(() => manualChoice(base, { key: 'K', ...change }), TypeError);
  }
});
