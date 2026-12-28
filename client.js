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
        usage: '从下次请求起申请优先处理。子智能体默认跟随，可能额外收费。',
        following: 'Fast · 跟随主会话',
        childUsage: '单独切换只影响这个子智能体在当前渠道的请求，可能额外收费。',
        restore: '恢复跟随主会话',
        loading: 'Fast · 正在读取主会话…',
        retry: 'Fast · 读取失败，重试',
        unknown: 'Fast · 主会话状态未知',
        optOut: '仅为此子智能体关闭 Fast',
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
        usage: 'Request priority starting with the next request. Subagents follow by default. Extra charges may apply.',
        following: 'Fast · Follows main chat',
        childUsage: 'Override Fast only for this subagent on this provider. Extra charges may apply.',
        restore: 'Follow main chat again',
        loading: 'Fast · Reading main chat…',
        retry: 'Fast · Read failed. Retry',
        unknown: 'Fast · Main chat unavailable',
        optOut: 'Turn off Fast for this subagent',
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

    // Display only. An ordinary fork has a parent too, but starts its own
    // tree. The host independently authorizes inheritance with rootOf().
    function mainChat(byId, sessionId, parent) {
      if (!parent && byId[sessionId]?.origin !== 'subagent') return null;
      const seen = new Set([sessionId]);
      let id = parent ?? byId[sessionId].parentId;
      while (id && !seen.has(id)) {
        const row = byId[id];
        if (!row) break;
        if (row.origin !== 'subagent') return id;
        seen.add(id);
        id = row.parentId;
      }
      return undefined; // Incomplete or inconsistent child address.
    }

    function channelFor(state, view, provider, model) {
      const channels = state.value?.channels;
      if (state.status !== 'ready' || !channels || !Object.hasOwn(channels, provider) || !/^gpt-/i.test(model)) return;
      const channel = channels[provider];
      if (supportsResponses(provider, profileOf(view, channel.namespace, provider))) return channel;
    }

    function choice(channel, key) {
      if (!key || !channel) return;
      if (channel.excluded?.includes(key)) return false;
      if (channel.sessions.includes(key)) return true;
    }

    function withChoice(channel, key, value) {
      const sessions = channel.sessions.filter(item => item !== key);
      const excluded = (channel.excluded ?? []).filter(item => item !== key);
      if (value === true) sessions.push(key);
      if (value === false) excluded.push(key);
      return { ...channel, sessions, excluded };
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, messages), 'dsh-gpt-fast: translations');
      const form = ctx.configForms.get(NS);
      const settings = ctx.configForms.describe();

      function useFast({ sessionId, useSession, useSessions }, provider, model) {
        const state = useSource(form);
        const { view } = useSource(settings);
        const channel = channelFor(state, view, provider, model);
        const key = useSessionKey(channel && provider, sessionId);
        const own = choice(channel, key);
        const parent = useSession(s => s.subagent?.address.parentSessionId);
        const root = useSessions(s => mainChat(s.byId, sessionId, parent));
        const child = root !== null;
        const follows = child && own === undefined;
        const read = channel && root;
        const selection = useSessions(s => read ? s.projectionsBySession[read]?.values.modelSelection?.next : null);
        const status = useSessions(s => read ? s.projectionsBySession[read]?.state : null);
        const [failedRead, setFailedRead] = React.useState(null);
        const refresh = React.useCallback(() => {
          setFailedRead(null);
          ctx.sessions.refreshProjections(read).catch(() => setFailedRead(read));
        }, [read]);
        React.useEffect(() => {
          // Only start an unrequested read. The shared cache records errors
          // as a status too; never automatically retry a failed request.
          if (follows && read && selection === undefined && (status == null || status === 'idle')) refresh();
        }, [follows, read, selection, status, refresh]);
        const source = selection && channelFor(state, view, selection.provider, selection.model);
        const sourceKey = useSessionKey(source && selection.provider, read);
        let unknown;
        if (follows && channel && key !== null && (!key || !selection || (source && !sourceKey))) {
          const failed = read && (status === 'error' || failedRead === read);
          const waiting = read && selection === undefined && (status == null || ['idle', 'loading'].includes(status));
          const loading = !key || (waiting && !failed) || (source && sourceKey === undefined);
          unknown = { loading, retry: failed ? refresh : undefined };
        }
        const checked = own ?? (choice(source, sourceKey) === true);
        return { state, channel, key, checked, child, follows, unknown };
      }

      // All changes go through the host's revision-checked Settings queue.
      // Apply a single path op, not a replacement of another channel's state.
      function Control({ t, provider, state, checked, change, menu, locked, reason, reportFailure, child, follows, reset, unknown }) {
        const [pending, setPending] = React.useState(false);
        const [failed, setFailed] = React.useState(false);
        const busy = React.useRef(false);
        const toggle = React.useRef(null);
        const unavailable = !state.writable ? t('readOnly') : reason;
        const label = t(follows ? 'following' : menu ? 'fast' : 'allow');
        const hint = unavailable || (child ? t('childUsage') : menu ? t('usage') : checked ? t('revoke') : undefined);
        async function save(value) {
          if (busy.current || locked || unavailable) return;
          busy.current = true;
          if (reset && value === reset) toggle.current?.focus();
          setPending(true);
          setFailed(false);
          try {
            const path = ['channels', provider];
            const op = value ? { op: 'set', path, value } : { op: 'unset', path };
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
          unknown ? h('button', { type: 'button', role: 'menuitem', disabled: !!(unknown.loading || !unknown.retry || pending),
            className: 'gpt-fast-control gpt-fast-menu', onClick: unknown.retry,
          }, t(unknown.loading ? 'loading' : unknown.retry ? 'retry' : 'unknown')) : h('button', {
            ref: toggle, type: 'button', role: 'switch', className: `gpt-fast-control gpt-fast-${menu ? 'menu' : 'card'}`,
            'aria-checked': checked, 'aria-label': label, 'aria-description': hint, 'aria-busy': pending,
            disabled: !!(locked || unavailable), 'aria-disabled': !!(locked || unavailable || pending),
            title: menu ? hint : unavailable, onClick: () => save(change),
          }, menu && h(Bolt, { on: checked }),
          h('span', { className: 'gpt-fast-copy' }, label),
          pending && h('span', { role: 'status', className: 'gpt-fast-hint' }, t('saving')),
          h('span', { className: 'gpt-fast-track', 'aria-hidden': true }, h('span', { className: 'gpt-fast-thumb' }))),
          unknown && !unknown.loading && h('button', { type: 'button', role: 'menuitem', className: 'gpt-fast-control gpt-fast-menu',
            disabled: !!(locked || unavailable || pending), title: unavailable, onClick: () => save(change) }, t('optOut')),
          reset && h('button', { type: 'button', role: 'menuitem', className: 'gpt-fast-control gpt-fast-menu',
            disabled: !!(locked || unavailable || pending), onClick: () => save(reset) }, t('restore')),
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

      function FastOption(props) {
        const { directory, sessionId, locked, reportFailure, t } = props;
        const selection = useSource(directory);
        const { provider, model } = selection.current || {};
        const { state, channel, key, checked, child, follows, unknown } = useFast(props, provider, model);
        if (!channel) return null;
        const nextChoice = unknown ? false : !checked ? true : child ? false : undefined;
        return h(Control, { key: JSON.stringify([provider, sessionId]), t, provider, state, checked, menu: true, child, follows, unknown,
          locked: locked || !key || selection.routable !== true || !!selection.pending,
          reason: key === null ? t('insecure') : undefined, reportFailure,
          change: key && withChoice(channel, key, nextChoice),
          reset: child && !follows ? withChoice(channel, key, undefined) : undefined });
      }

      function ActiveMark(props) {
        const { checked } = useFast(props, props.provider.id, props.model.id);
        return checked ? h(Bolt, { on: true, label: props.t('on') }) : null;
      }

      // The label slot replaces the name AND the catalog badge. Restore both
      // in their original order. The host still owns all clicks and effort UI.
      function ModelLabel(props) {
        const { model, placement, selected } = props;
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
        trigger && selected && h(ActiveMark, props),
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
