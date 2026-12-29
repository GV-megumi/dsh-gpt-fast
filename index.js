import z from '@deepseek-ai/schemastery';
import { literal } from 'zod';
import { createPolicy } from './policy.js';
import { installPriority, sessionKey } from './request.js';

export const inject = ['llm', 'settings', 'sessionProjections'];
const { choice, routeEndpoint } = createPolicy();

// Existing grants have no recorded last manual action. Upgrade with no
// implicit default, keeping their explicit selections intact.
export const Config = z.object({
  channels: z.dict(z.object({
    namespace: z.string().required(),
    sessions: z.array(z.string()).default([]),
    excluded: z.array(z.string()).default([]),
    newChats: z.boolean().default(false),
  })).default({}).volatile(),
});

// pi-ai rebuilds its adapter snapshot from the immutable providers dictionary.
// A volatile edit replaces it BEFORE settings notifications, even for a change
// of credential reference alone. Compare identity only; never read a key.
function routeSource(ctx, row) {
  let owner;
  for (const entry of ctx.get('loader')?.entries() ?? []) {
    if (entry.options.id !== row.settingsNs || !entry.fiber) continue;
    if (owner) return; // ambiguous namespace
    owner = entry;
  }
  if (!owner || !Array.isArray(row.settingsPath)) return;
  if (!row.settingsPath.length) {
    // The native standalone row updates its registration from this config.
    // Custom registrars can replace credentials without changing their row.
    if (owner.options.name !== '@deepseek-ai/dsh-llm-pi-ai/provider') return;
    return owner.options.config;
  }
  return owner.fiber.effectiveConfig?.providers?.get()?.[row.provider];
}

// One validated route, two lifetimes: a single prepared request and a choice
// being saved for this chat. Neither retains a credential or a strong profile reference.
export function routeGuard(ctx) {
  const decisions = new Map();
  for (const event of ['llm/adapters-updated', 'credentials/reference-updated', 'credentials/record-updated']) {
    ctx.on(event, () => decisions.clear());
  }
  ctx.on('llm/models-updated', provider => decisions.delete(provider));
  ctx.on('settings/document-updated', namespace => {
    for (const [provider, decision] of decisions) {
      if (!namespace || decision.namespace === namespace) decisions.delete(provider);
    }
  });
  function resolve(provider, namespace) {
    if (!ctx.llm.listProviders().some(row => row.id === provider)) return false;
    const row = ctx.llm.listConfigurableProviders().find(item => item?.provider === provider);
    if (!row || row.error || row.settingsNs !== namespace) return false;
    const source = routeSource(ctx, row);
    if (!source || typeof source !== 'object') return false;
    const address = JSON.stringify([row.settingsPath, row.defaultBaseURL]);
    let decision = decisions.get(provider);
    if (!decision || decision.source.deref() !== source || decision.namespace !== namespace || decision.address !== address) {
      const endpoint = routeEndpoint(row, namespace, ctx.settings.describe({ redactSecrets: true }));
      decision = { namespace, address, endpoint, source: new WeakRef(source), permit: Symbol() };
      decisions.set(provider, decision);
    }
    return decision.endpoint && decision;
  }

  function requestPermit(provider, namespace, expected) {
    const route = resolve(provider, namespace);
    return !!route && (expected === undefined || route.endpoint === expected) && route.permit;
  }

  // Credential notifications are global. They must invalidate in-flight
  // requests, but do not by themselves mean this provider was replaced.
  function captureRoute(provider, namespace) {
    const initial = resolve(provider, namespace);
    if (!initial) return;
    return () => {
      const current = resolve(provider, namespace);
      const source = initial.source.deref();
      return !!current && !!source && source === current.source.deref()
        && initial.address === current.address && initial.endpoint === current.endpoint;
    };
  }
  return { requestPermit, captureRoute };
}

// An ordinary fork may have neither a parent ID nor an origin in the UI.
// Share one host-only header check for the preview and the first-turn write.
function independent(header, inherited) {
  return !!header?.id && header.isSeeded === false && inherited === 0 && header.origin == null
    && header.parentSession == null && (header.delegationDepth ?? 0) === 0;
}

// The host commits turn/start before the editor runs and step/start only
// after pre-step has waited for it. An abort can skip that barrier entirely.
const phase = literal([true, 'starting', 'early-end', false]);
export const blankProjection = {
  key: 'dshGptFastBlank', stateVersion: 3, stateSchema: phase,
  init: independent,
  apply(state, event) {
    if (state === 'starting' && event.type === 'turn/end') return 'early-end';
    if (state === 'early-end' || state === 'starting') return event.type === 'step/start' ? false : state;
    if (event.type === 'turn/start') return state === true && event.data.turn === 1 ? 'starting' : false;
    return state;
  },
  wire: { viewSchema: phase, view: state => state, summary: false },
};

// Opening or resuming a workspace is not a choice. Sample on the committed
// first turn, even if assembly subsequently fails before a request is made.
export function installDefaults(ctx, channels, captureRoute) {
  const pending = new Map();
  async function snapshot(id) {
    try {
      const candidates = [];
      for (const [provider, channel] of Object.entries(channels())) {
        if (channel.newChats !== true) continue;
        const key = sessionKey(provider, id);
        if (choice(channel, key) !== undefined) continue;
        const stillCurrent = captureRoute(provider, channel.namespace);
        if (stillCurrent) candidates.push({ provider, key, namespace: channel.namespace, stillCurrent });
      }
      if (!candidates.length) return;
      // The editor serializes this with user writes. Merge with the latest
      // state inside the lock; never replay a revoked grant or overwrite a click.
      await ctx.get('configEditor').edit(ctx.fiber.entry, current => {
        const next = { ...current.channels };
        for (const { provider, key, namespace, stillCurrent } of candidates) {
          const channel = next[provider];
          if (channel?.namespace !== namespace || channel.newChats !== true
              || choice(channel, key) !== undefined || !stillCurrent()) continue;
          next[provider] = { ...channel, sessions: [...(channel.sessions ?? []), key] };
        }
        return { ...current, channels: next };
      });
      // As in SettingsForms.mutate, publish the new revision before preparation.
      ctx.settings.describe({ redactSecrets: true });
    } catch {
      // Never veto a turn or fall back to the global default at request time.
      ctx.logger?.warn('GPT Fast: could not save the first-turn selection. Check the Fast switch.');
    }
  }

  ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/start' || event.data.turn !== 1 || session.header?.id !== session.id
        || !independent(session.header, session.inheritedEventCount)) return;
    const id = session.id;
    const write = snapshot(id);
    pending.set(id, write);
    const release = () => { if (pending.get(id) === write) pending.delete(id); };
    void write.then(release, release);
  });
  // An abort after turn/start can skip the first pre-step. Wait at the first
  // step that actually runs, even if it is a later turn.
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const write = pending.get(agent.session?.id);
    if (write) await write;
    return next();
  }, { prepend: true });
  return id => pending.get(id);
}

export async function apply(ctx, config) {
  await ctx.sessionProjections.register(blankProjection);
  ctx.effect(() => ctx.settings.configure({ auto: false }, ctx.fiber));
  // These controls authorize potentially billable priority processing. Keep
  // them user-only, behind Settings' existing access and revision checks.
  const channels = () => config.channels.get();
  const { captureRoute, requestPermit } = routeGuard(ctx);
  const waitForChoice = installDefaults(ctx, channels, captureRoute);
  // The log alone cannot say when an early-ended turn's editor settled.
  // Owner-only barrier: no configuration, session contents or write capability.
  ctx.inject(['connection', 'webServer'], scope => {
    scope.connection.rpc.handle('/dsh-gpt-fast', async (method, id, signal, peer) => {
      if (peer.principal.kind !== 'owner' || method !== 'settled' || typeof id !== 'string' || !id || id.length > 256) {
        return { ok: false, error: { code: 'dsh-gpt-fast/invalid', message: 'Invalid Fast status request.', details: {} } };
      }
      signal.throwIfAborted();
      await waitForChoice(id);
      signal.throwIfAborted();
      return { ok: true, value: null };
    });
  });
  installPriority(ctx, channels, requestPermit);
}
