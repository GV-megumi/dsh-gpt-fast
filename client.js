// Classic DSH client entry. No client packages are loaded beyond host React.
window.__ModuleLoader__.load({
  id: 'dsh-gpt-fast',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'dsh-gpt-fast';
    const PI = 'llm-pi-ai';
    const messages = {
      zh: {
        allow: 'Fast 模式',
        revoke: '关闭会清除此渠道所有会话的 Fast 设置。',
        fast: 'Fast',
        usage: '本会话从下一次请求起使用优先处理，可能额外收费。',
        on: '已开启 Fast 模式',
        saving: '正在保存…',
        failed: 'Fast 设置未能保存，请核对开关状态后重试。',
        readOnly: '当前设置为只读。',
        insecure: '请在桌面端、本机或 HTTPS 页面上使用 Fast。',
      },
      en: {
        allow: 'Fast mode',
        revoke: 'Turning this off clears Fast for all chats on this provider.',
        fast: 'Fast',
        usage: 'Request priority for this chat starting with the next request. Extra charges may apply.',
        on: 'Fast mode is on',
        saving: 'Saving…',
        failed: 'Could not save Fast mode. Check the switch and try again.',
        readOnly: 'Settings are read-only.',
        insecure: 'Use Desktop, localhost, or HTTPS to enable Fast.',
      },
    };

    const style = `
      .gpt-fast-control{display:flex;align-items:center;gap:8px;box-sizing:border-box;width:100%;min-width:0;
        background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:start;border:0;cursor:pointer}
      .gpt-fast-control:disabled{cursor:default;opacity:.6}
      /* DSH 0.4 shares this slot between the list and the editor, with no open prop. */
      .gpt-fast-provider{display:none}
      li[class*="_rowCardOpen"] .gpt-fast-provider{display:block}
      .gpt-fast-card{padding:2px 0;min-height:28px;font-size:14px;line-height:20px}
      .gpt-fast-menu{padding:6px 8px;min-height:34px;border-radius:8px;font-size:14px;line-height:20px}
      .gpt-fast-menu:is(:hover,:focus-visible):not(:disabled){background:var(--dsw-alias-bg-layer-2)}
      .gpt-fast-control:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-1px}
      .gpt-fast-copy{flex:1;min-width:0;overflow-wrap:anywhere}
      .gpt-fast-hint{display:block;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);margin-top:2px}
      .gpt-fast-track{flex:none;box-sizing:border-box;width:36px;height:20px;border-radius:999px;padding:2px;
        background:var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));corner-shape:round}
      .gpt-fast-thumb{display:block;width:16px;height:16px;border-radius:50%;corner-shape:round;
        background:var(--dsw-alias-switch-thumb,var(--dsw-alias-bg-base))}
      .gpt-fast-control[aria-checked=true] .gpt-fast-track{background:var(--dsw-alias-brand-primary)}
      .gpt-fast-control[aria-checked=true] .gpt-fast-thumb{transform:translateX(16px);
        background:var(--dsw-alias-label-primary-foreground,var(--dsw-alias-bg-base))}
      @media(prefers-reduced-motion:no-preference){.gpt-fast-thumb{transition:transform 120ms ease}}
    `;

    function Bolt({ on, label }) {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 16 16', fill: 'currentColor',
        style: { flex: 'none', color: on ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-secondary)' },
        ...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true }),
      }, label && h('title', null, label), h('path', { d: 'M9.3 1a.7.7 0 0 1 1.2.6L9.3 6H13a.7.7 0 0 1 .53 1.15L6.7 15a.7.7 0 0 1-1.2-.6L6.7 10H3a.7.7 0 0 1-.53-1.15z' }));
    }

    function useSource(source) {
      return React.useSyncExternalStore(
        React.useCallback(fn => source.subscribe(fn), [source]),
        () => source.getSnapshot(),
      );
    }

    // Keep raw session IDs out of the shared settings document. The host uses
    // the same UTF-8 encoding. Never render a previous session's pending key.
    function useSessionKey(provider, sessionId) {
      const input = provider && sessionId ? JSON.stringify([provider, sessionId]) : null;
      const [result, setResult] = React.useState(null);
      React.useEffect(() => {
        if (!input) return;
        let current = true;
        async function compute() {
          const digest = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
          const key = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
          if (current) setResult({ input, key });
        }
        compute().catch(() => { if (current) setResult({ input, key: null }); });
        return () => { current = false; };
      }, [input]);
      return input && result?.input === input ? result.key : undefined;
    }

    function profileOf(view, namespace, provider) {
      const value = view?.namespaces.find(row => row.ns === namespace)?.value;
      // Standalone rows expose their volatile fields directly. The host
      // verifies the registered provider and its namespace again at dispatch.
      return namespace === PI ? value?.providers?.[provider] : value;
    }

    function supportsResponses(provider, profile) {
      return profile && (profile.api === 'openai-responses' || (provider === 'openai' && profile.api == null));
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, messages), 'dsh-gpt-fast: translations');
      const form = ctx.configForms.get(NS);
      const settings = ctx.configForms.describe();

      function useChannel(provider, model) {
        const state = useSource(form);
        const { view } = useSource(settings);
        const channels = state.value?.channels;
        const channel = state.status === 'ready' && channels && Object.hasOwn(channels, provider)
          ? channels[provider] : undefined;
        const allowed = channel && /^gpt-/i.test(model)
          && supportsResponses(provider, profileOf(view, channel.namespace, provider));
        return { state, channel: allowed ? channel : undefined };
      }

      // All changes go through the host's revision-checked Settings queue.
      // Apply a single path op, not a replacement of another channel's state.
      function Control({ t, provider, state, checked, change, menu, locked, reason, reportFailure }) {
        const [pending, setPending] = React.useState(false);
        const [failed, setFailed] = React.useState(false);
        const busy = React.useRef(false);
        const unavailable = !state.writable ? t('readOnly') : reason;
        const label = t(menu ? 'fast' : 'allow');
        const hint = unavailable || (menu ? t('usage') : checked ? t('revoke') : undefined);
        async function save() {
          if (busy.current || locked || unavailable) return;
          busy.current = true;
          setPending(true);
          setFailed(false);
          try {
            const path = ['channels', provider];
            const op = change ? { op: 'set', path, value: change } : { op: 'unset', path };
            if (!await form.mutate([op], state.revision)) throw new Error('Settings refused');
          } catch {
            setFailed(true);
            reportFailure?.(t('failed'));
          } finally {
            busy.current = false;
            setPending(false);
          }
        }
        return h(React.Fragment, null,
          h('style', null, style),
          h('button', {
            type: 'button', role: 'switch', className: `gpt-fast-control gpt-fast-${menu ? 'menu' : 'card'}`,
            'aria-checked': checked, 'aria-label': label, 'aria-description': hint, 'aria-busy': pending,
            disabled: !!(locked || unavailable), 'aria-disabled': !!(locked || unavailable || pending),
            title: menu ? hint : unavailable, onClick: save,
          }, menu && h(Bolt, { on: checked }),
          h('span', { className: 'gpt-fast-copy' }, label),
          pending && h('span', { role: 'status', className: 'gpt-fast-hint' }, t('saving')),
          h('span', { className: 'gpt-fast-track', 'aria-hidden': true }, h('span', { className: 'gpt-fast-thumb' }))),
          failed && !menu && h('span', { role: 'alert', style: { color: 'var(--dsw-alias-state-error-primary)' } }, t('failed')));
      }

      function ProviderCard({ provider: row, configured, t }) {
        const state = useSource(form);
        const { view } = useSource(settings);
        if (!configured || state.status !== 'ready') return null;
        const provider = row.provider;
        const ns = view?.namespaces.find(item => item.ns === row.settingsNs);
        const profile = row.settingsPath.reduce((obj, key) => obj?.[key], ns?.value);
        const checked = Object.hasOwn(state.value.channels, provider)
          && state.value.channels[provider].namespace === row.settingsNs;
        const supported = !row.error && supportsResponses(provider, profile);
        if (!supported && !checked) return null;
        return h('div', { className: 'gpt-fast-provider', key: provider },
          h(Control, { t, provider, state, checked,
            change: checked ? null : { namespace: row.settingsNs, sessions: [] } }));
      }

      function FastOption({ directory, sessionId, locked, reportFailure, t }) {
        const selection = useSource(directory);
        const { provider, model } = selection.current || {};
        const { state, channel } = useChannel(provider, model);
        const key = useSessionKey(channel && provider, sessionId);
        if (!channel) return null;
        const checked = !!key && channel.sessions.includes(key);
        const sessions = checked ? channel.sessions.filter(item => item !== key) : [...channel.sessions, key];
        return h(Control, { key: JSON.stringify([provider, sessionId]), t, provider, state, checked, menu: true,
          locked: locked || !key || selection.routable !== true || !!selection.pending,
          reason: key === null ? t('insecure') : undefined, reportFailure, change: { ...channel, sessions } });
      }

      function ActiveMark({ provider, model, sessionId, t }) {
        const { channel } = useChannel(provider, model);
        const key = useSessionKey(channel && provider, sessionId);
        return key && channel?.sessions.includes(key) ? h(Bolt, { on: true, label: t('on') }) : null;
      }

      // The label slot replaces the name AND the catalog badge. Restore both
      // in their original order. The host still owns all clicks and effort UI.
      function ModelLabel({ provider, model, placement, selected, sessionId, t }) {
        const trigger = placement === 'trigger';
        const badge = model.badge;
        const tone = { info: 'brand-primary', success: 'state-success-primary', warning: 'state-warn-primary' };
        const tag = badge && h('span', { style: {
          flex: 'none', padding: '1px 8px', fontSize: 11, lineHeight: '17px', borderRadius: 999,
          color: `var(--dsw-alias-${tone[badge.tone] || 'label-secondary'})`,
          background: 'color-mix(in srgb, currentColor 10%, transparent)',
        } }, ctx.locale.resolveText(badge.text));
        return h('span', { style: { display: 'inline-flex', minWidth: 0, maxWidth: '100%', gap: 4,
          alignItems: 'center', verticalAlign: 'middle', whiteSpace: 'nowrap' } },
        trigger && tag,
        trigger && selected && h(ActiveMark, { provider: provider.id, model: model.id, sessionId, t }),
        h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, model.name),
        !trigger && tag);
      }

      function register(name, options, component) {
        ctx.slots.inject(name, () => ctx.slots.register({ name, locale: NS, ...options }, component));
      }
      register('settings.models.provider-card', { key: PI }, ProviderCard);
      register('conversation.input.model.options', {
        id: NS, order: -10, inject: sessionId => ({ directory: ctx.modelDirectories.directoryFor(sessionId).store }),
      }, FastOption);
      register('conversation.input.model.label', { priority: -10 }, ModelLabel);
    }

    return { inject: ['slots', 'locale', 'configForms', 'modelDirectories', 'sessions'], apply };
  },
});
