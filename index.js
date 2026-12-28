import z from '@deepseek-ai/schemastery';
import { installPriority } from './request.js';

export const inject = ['llm', 'settings'];

// An entry grants access to the switch, not to priority processing. Only
// explicitly enabled sessions have a fingerprint in that channel's list.
export const Config = z.object({
  channels: z.dict(z.object({
    namespace: z.string().required(),
    sessions: z.array(z.string()).default([]),
  })).default({}).volatile(),
});

// Same route names can be supplied by different rows. Trust the active row,
// not a stale permission for a row it replaced. Cache only protocol decisions.
export function routeGuard(ctx) {
  const decisions = new Map();
  ctx.on('settings/document-updated', () => decisions.clear());
  ctx.on('loader/volatile-update', () => decisions.clear());
  return (provider, namespace) => {
    const row = ctx.llm.listConfigurableProviders().find(item => item.provider === provider);
    if (!row || row.error || row.settingsNs !== namespace) return false;
    const key = JSON.stringify([namespace, row.settingsPath, provider]);
    if (!decisions.has(key)) {
      const value = ctx.settings.describe({ redactSecrets: true }).find(item => item.ns === namespace)?.value;
      const profile = row.settingsPath.reduce((obj, field) => obj?.[field], value);
      if (!profile) return false;
      // The built-in OpenAI catalog uses Responses for GPT models. Other
      // routes need to select this protocol explicitly.
      decisions.set(key, profile.api === 'openai-responses' || (provider === 'openai' && profile.api == null));
    }
    return decisions.get(key);
  };
}

export function apply(ctx, config) {
  ctx.effect(() => ctx.settings.configure({ auto: false }, ctx.fiber));
  // These controls authorize potentially billable priority processing. Keep
  // them user-only, behind Settings' existing access and revision checks.
  installPriority(ctx, () => config.channels.get(), routeGuard(ctx));
}
