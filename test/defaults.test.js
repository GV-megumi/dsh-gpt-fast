import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blankProjection, Config, installDefaults } from '../index.js';
import { createClientState } from '../client-state.js';
import { createPolicy } from '../policy.js';
import { sessionKey } from '../request.js';

const { choice, manualChoice } = createPolicy();
const namespace = 'llm-pi-ai';
const base = { namespace, sessions: [] };
const nonIndependent = [
  { isSeeded: true }, { isSeeded: undefined }, { origin: 'side' }, { origin: 'rewind' },
  { origin: 'subagent' }, { parentSession: 'p' }, { delegationDepth: 2 },
];

// Simulate the config editor's serialized raw document, including the absence
// of fields that are present only in the effective schema defaults.
function fixture(channels = { a: base, b: base }) {
  const state = { raw: { channels: structuredClone(channels), untouched: 123 }, writes: 0, warnings: 0 };
  const current = () => Config(structuredClone(state.raw)).channels.get();
  const entry = {};
  const events = {};
  let queue = Promise.resolve();
  const editor = { edit(target, change) {
    assert.equal(target, entry);
    queue = queue.then(async () => {
      await state.beforeCommit?.();
      state.raw = change(state.raw);
      state.writes++;
    });
    return queue;
  } };
  const waitForChoice = installDefaults({
    on(event, fn) { events[event] = fn; },
    fiber: { entry }, get(name) { if (name === 'configEditor') return editor; },
    settings: { describe() {} }, logger: { warn() { state.warnings++; } },
  }, current, (provider, ns) => {
    if (provider === state.blocked || ns !== namespace) return;
    const route = state.route;
    return () => provider !== state.blocked && route === state.route;
  });
  const sessions = new Map();
  function session(id, patch) {
    if (!sessions.has(id) || patch) sessions.set(id, { id, inheritedEventCount: 0, header: { id, isSeeded: false, ...patch } });
    return sessions.get(id);
  }
  function open(id, source = 'startup', patch) {
    const agent = { id, session: session(id, patch) };
    return events['agent/created']?.({ source, agent });
  }
  function begin(id, turn = 1) {
    events['session/event']?.(session(id), { type: 'turn/start', data: { turn } });
  }
  function step(id, turn = 1, next = async () => ({ kind: 'enter', messages: [] })) {
    const run = events['agent/pre-step'];
    return run ? run({ agent: { id, session: session(id) }, turn, step: 1 }, next) : next();
  }
  async function start(id, turn = 1) {
    begin(id, turn);
    return step(id, turn);
  }
  function click(id, action, provider = 'a', target = 'chat') {
    state.raw.channels[provider] = manualChoice(current()[provider], { key: sessionKey(provider, id), action, target });
  }
  const read = (id, provider = 'a') => choice(current()[provider], sessionKey(provider, id));
  return { state, open, begin, step, start, click, read, current, waitForChoice };
}

for (const reuse of ['live', 'resume']) {
  test(`reused ${reuse} blank in workspace B follows A until its first turn`, async () => {
    const f = fixture();
    await f.open('B', 'startup', { cwd: '/workspace/b' });
    f.click('A', 'enable');
    const current = reuse === 'live' ? f : fixture(JSON.parse(JSON.stringify(f.state.raw.channels)));
    if (reuse === 'resume') await current.open('B', 'resume', { cwd: '/workspace/b' });
    assert.equal(current.state.writes, 0);
    await current.start('B');
    assert.equal(current.read('B'), true);
    current.click('A', 'disable');
    await current.start('B', 2);
    assert.equal(current.read('B'), true);
    assert.equal(current.current().a.newChats, false);
  });
}

test('opening does not pin a default; a manual off or on does, even after restart', async () => {
  const first = fixture();
  first.click('A', 'enable');
  await first.open('untouched');
  await first.open('manual-on');
  await first.open('manual-off');
  assert.equal(first.state.writes, 0);
  first.click('manual-on', 'enable');
  first.click('manual-off', 'disable');
  const restarted = fixture(first.state.raw.channels);
  await restarted.start('untouched');
  await restarted.start('manual-on');
  restarted.click('A', 'enable');
  await restarted.start('manual-off');
  await restarted.start('untouched', 2);
  assert.equal(restarted.read('untouched'), undefined);
  assert.equal(restarted.read('manual-on'), true);
  assert.equal(restarted.read('manual-off'), false);
  assert.equal(restarted.state.writes, 0);
});

test('1 on → first turn 3 on → visit 2 off → 4 on → 4 off → 5 off, including restart', async () => {
  const first = fixture();
  await first.start('1');
  await first.start('2');
  assert.equal(first.state.writes, 0);
  first.click('1', 'enable');
  await first.start('3');
  await first.open('2', 'resume');
  const { start, read, click, current, state, open } = fixture(JSON.parse(JSON.stringify(first.state.raw.channels)));
  await start('4');
  assert.deepEqual(['1', '2', '3', '4'].map(id => !!read(id)), [true, false, true, true]);
  click('4', 'disable');
  await start('5');
  await open('3', 'resume');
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

test('skip later turns, mere activation, forks, nested agents, side chats and rewinds', async () => {
  const { state, start, click, open, step } = fixture();
  click('parent', 'enable');
  for (const source of ['clear', 'resume', 'compact', 'startup']) await open(source, source);
  for (const patch of [...nonIndependent, { id: 'another' }]) {
    await open('excluded', 'startup', patch);
    await start('excluded');
    assert.equal(state.writes, 0, JSON.stringify(patch));
  }
  await start('old', 2);
  await step('no-turn-start');
  assert.equal(state.writes, 0);
});

test('blank preview excludes the same origins as the first-turn write', () => {
  const header = { id: 'B', isSeeded: false };
  const { init, apply, wire } = blankProjection;
  assert.equal(wire.summary, false);
  for (const patch of nonIndependent) assert.equal(init({ ...header, ...patch }, 0), false);
  assert.equal(init(header, 1), false);
  let state = init(header, 0);
  for (const type of ['session/end-seed', 'model/selected']) state = apply(state, { type });
  assert.equal(wire.view(state), true);
  state = apply(state, { type: 'turn/start', data: { turn: 1 } });
  assert.equal(wire.view(state), 'starting', 'the editor is still writing');
  for (const type of ['step/start', 'turn/end', 'session/end-seed', 'turn/start']) {
    state = apply(state, { type });
    assert.equal(wire.view(state), false);
  }
});

test('only an independent first turn can wait; an early end is not a commit signal', () => {
  const { apply, wire } = blankProjection;
  const first = { type: 'turn/start', data: { turn: 1 } };
  assert.equal(apply(false, first), false);
  assert.equal(apply(true, { type: 'turn/start', data: { turn: 2 } }), false);
  const waiting = apply(true, first);
  assert.equal(wire.view(apply(waiting, { type: 'agent/inbox/spliced' })), 'starting');
  const interrupted = apply(waiting, { type: 'turn/end' });
  assert.equal(wire.view(interrupted), 'early-end');
  assert.equal(apply(interrupted, { type: 'turn/start', data: { turn: 2 } }), interrupted);
  for (const beforeStep of [waiting, interrupted]) {
    const done = apply(beforeStep, { type: 'step/start' });
    assert.equal(wire.view(done), false);
    assert.equal(apply(done, first), false);
  }
});

test('stopping before pre-step keeps the preview pending until success or failure, even without another turn', async () => {
  const { chatChoice, SYNCING, UNSELECTED } = createClientState(createPolicy());
  for (const fail of [false, true]) {
    const { state, begin, click, current, waitForChoice } = fixture();
    const gate = Promise.withResolvers();
    state.beforeCommit = async () => { await gate.promise; if (fail) throw new Error('read-only'); };
    click('root', 'enable');
    begin('abort');
    const flag = blankProjection.apply('starting', { type: 'turn/end' });
    const preview = settled => chatChoice(current().a, sessionKey('a', 'abort'), 'engaged', flag, settled);
    assert.equal(preview(false), SYNCING);
    let completed = false;
    const waiting = Promise.resolve(waitForChoice('abort')).then(() => { completed = true; });
    assert.equal(waitForChoice('other'), undefined);
    await Promise.resolve();
    assert.equal(completed, false);
    gate.resolve();
    await waiting;
    assert.equal(waitForChoice('abort'), undefined, 'release references after settlement');
    assert.equal(preview(true), fail ? UNSELECTED : true);
  }
});

test('the first step waits for its own snapshot; a later default never promotes an earlier send', async () => {
  const { begin, step, click, read, state } = fixture();
  begin('off');
  click('root', 'enable');
  begin('on');
  const decision = { kind: 'reject' };
  let entered = 0;
  assert.equal(await step('on', 1, async () => {
    entered++;
    assert.equal(read('on'), true);
    return decision;
  }), decision);
  await step('off');
  assert.equal(read('off'), undefined);
  assert.equal(entered, 1);
  assert.equal(state.writes, 1);
  await assert.rejects(step('on', 1, async () => { throw new Error('native failure'); }), /native failure/);
});

test('an abort before the first pre-step cannot race the next turn past its pending snapshot', async () => {
  const { begin, step, click, read, state } = fixture();
  const gate = Promise.withResolvers();
  state.beforeCommit = () => gate.promise;
  click('root', 'enable');
  begin('retry'); // The driver aborts between turn/start and pre-step.
  begin('retry', 2);
  const retry = step('retry', 2, async () => read('retry'));
  const unrelated = await step('other', 2, async () => 'entered');
  assert.equal(unrelated, 'entered', 'another session must not wait for this write');
  assert.equal(state.writes, 0);
  gate.resolve();
  assert.equal(await retry, true, 'the first request must see the persisted choice');
  assert.equal(state.writes, 1);
});

test('concurrent first turns merge all enabled providers once; re-announcement is idempotent', async () => {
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

test('a first-turn snapshot cannot cross a provider replacement at the same name and URL', async () => {
  const { click, start, state, read } = fixture();
  click('root', 'enable');
  state.route = Symbol();
  state.beforeCommit = () => { state.route = Symbol(); };
  await start('during-change');
  state.beforeCommit = undefined;
  await start('after-change');
  assert.equal(read('during-change'), undefined);
  assert.equal(read('after-change'), true);
});

test('v0.1.4 snapshots stay pinned; used chats without an entry do not start following', async () => {
  const { click, current, read, start, state } = fixture({ a: {
    namespace, sessions: [sessionKey('a', 'old-on')], excluded: [sessionKey('a', 'child')], newChats: false,
  } });
  await start('old-on');
  click('root', 'enable');
  await start('old-off', 2);
  await start('old-blank');
  assert.deepEqual(['old-on', 'old-off', 'child', 'old-blank'].map(id => read(id)), [true, undefined, false, true]);
  assert.equal(state.writes, 1);
  assert.equal(current().a.newChats, true);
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
