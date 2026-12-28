import z from '@deepseek-ai/schemastery';
import { createPolicy } from './policy.js';
import { installPriority, sessionKey } from './request.js';

export const inject = ['llm', 'settings'];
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

// Startup also covers forks. Only an unseeded, independent session gets a
// one-time snapshot. A reused blank, resume, clear or compact is not new.
export function installDefaults(ctx, channels, allowed) {
  ctx.on('agent/created', async ({ agent, source, signal }) => {
    const header = agent.session?.header;
    if (source !== 'startup' || !agent.id || header?.id !== agent.id || header.isSeeded !== false
        || header.origin != null || header.parentSession != null || header.delegationDepth > 0 || signal?.aborted) return;
    try {
      const candidates = [];
      for (const [provider, channel] of Object.entries(channels())) {
        if (channel.newChats !== true || !allowed(provider, channel.namespace)) continue;
        const key = sessionKey(provider, agent.id);
        if (choice(channel, key) === undefined) candidates.push({ provider, key, namespace: channel.namespace });
      }
      if (!candidates.length) return;
      // The editor serializes this with user writes. Merge with the latest
      // state inside the lock; never replay a revoked grant or overwrite a click.
      await ctx.get('configEditor').edit(ctx.fiber.entry, current => {
        const next = { ...current.channels };
        for (const { provider, key, namespace } of candidates) {
          const channel = next[provider];
          if (signal?.aborted || channel?.namespace !== namespace || channel.newChats !== true
              || choice(channel, key) !== undefined || !allowed(provider, namespace)) continue;
          next[provider] = { ...channel, sessions: [...(channel.sessions ?? []), key] };
        }
        return { ...current, channels: next };
      });
      // As in SettingsForms.mutate, publish the new revision before first input.
      ctx.settings.describe({ redactSecrets: true });
    } catch {
      // An editor failure must not veto agent creation or promote an old chat.
      ctx.logger?.warn('GPT Fast: could not initialize new chat settings. Check the Fast switch.');
    }
  });
}

export function apply(ctx, config) {
  ctx.effect(() => ctx.settings.configure({ auto: false }, ctx.fiber));
  // These controls authorize potentially billable priority processing. Keep
  // them user-only, behind Settings' existing access and revision checks.
  const channels = () => config.channels.get();
  const allowed = routeGuard(ctx);
  installDefaults(ctx, channels, allowed);
  installPriority(ctx, channels, allowed);
}
