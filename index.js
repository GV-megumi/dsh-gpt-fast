import z from '@deepseek-ai/schemastery';
import { boolean } from 'zod';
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

// A valid grant yields an opaque permit, stable only while the underlying
// route is unchanged. Cache no credential values or strong profile references.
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
  return (provider, namespace, expected) => {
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
    return !!decision.endpoint && (expected === undefined || decision.endpoint === expected) && decision.permit;
  };
}

// An ordinary fork may have neither a parent ID nor an origin in the UI.
// Share one host-only header check for the preview and the first-turn write.
function independent(header, inherited) {
  return !!header?.id && header.isSeeded === false && inherited === 0 && header.origin == null
    && header.parentSession == null && (header.delegationDepth ?? 0) === 0;
}

const flag = boolean();
export const blankProjection = {
  key: 'dshGptFastBlank', stateVersion: 1, stateSchema: flag,
  init: independent,
  apply: (blank, event) => blank && event.type !== 'turn/start',
  wire: { viewSchema: flag, view: blank => blank, summary: false },
};

// Opening or resuming a workspace is not a choice. Sample on the committed
// first turn, even if assembly subsequently fails before a request is made.
export function installDefaults(ctx, channels, allowed) {
  const pending = new WeakMap();
  async function snapshot(id) {
    try {
      const candidates = [];
      for (const [provider, channel] of Object.entries(channels())) {
        if (channel.newChats !== true) continue;
        const key = sessionKey(provider, id);
        if (choice(channel, key) !== undefined) continue;
        const permit = allowed(provider, channel.namespace);
        if (permit) candidates.push({ provider, key, namespace: channel.namespace, permit });
      }
      if (!candidates.length) return;
      // The editor serializes this with user writes. Merge with the latest
      // state inside the lock; never replay a revoked grant or overwrite a click.
      await ctx.get('configEditor').edit(ctx.fiber.entry, current => {
        const next = { ...current.channels };
        for (const { provider, key, namespace, permit } of candidates) {
          const channel = next[provider];
          if (channel?.namespace !== namespace || channel.newChats !== true
              || choice(channel, key) !== undefined || allowed(provider, namespace) !== permit) continue;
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
    pending.set(session, snapshot(session.id));
  });
  // An abort after turn/start can skip the first pre-step. Wait at the first
  // step that actually runs on this live Session, even if it is a later turn.
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const session = agent.session;
    const write = pending.get(session);
    if (write) {
      await write;
      pending.delete(session);
    }
    return next();
  }, { prepend: true });
}

export async function apply(ctx, config) {
  await ctx.sessionProjections.register(blankProjection);
  ctx.effect(() => ctx.settings.configure({ auto: false }, ctx.fiber));
  // These controls authorize potentially billable priority processing. Keep
  // them user-only, behind Settings' existing access and revision checks.
  const channels = () => config.channels.get();
  const allowed = routeGuard(ctx);
  installDefaults(ctx, channels, allowed);
  installPriority(ctx, channels, allowed);
}
