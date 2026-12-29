// Classic DSH client entry. build-client.mjs supplies both pure factories.
window.__ModuleLoader__.load({
  id: 'dsh-gpt-fast',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const policy = createPolicy();
    const { choice, manualChoice } = policy;
    const { UNSELECTED, WAITING, SYNCING, providerState, channelState, sessionPhase, chatChoice, rootStatus,
      confirmEarlyEnd, watchRoutes } = createClientState(policy);
    const NS = 'dsh-gpt-fast';
    const PI = 'llm-pi-ai';
    const messages = {
      zh: {
        allow: 'Fast 模式',
        revoke: '关闭会清除此渠道的会话选择和空白会话默认值。',
        fast: 'Fast',
        scope: '同步空白会话默认值',
        usage: '切换也会更新各工作区在本渠道的空白会话默认值。已发送或单独设置过的其他会话不变。子智能体默认跟随，可能额外收费。',
        blankLoading: 'Fast · 正在读取会话状态…',
        syncing: 'Fast · 正在同步…',
        blankUnknown: 'Fast · 请重新打开会话以同步状态',
        following: 'Fast · 跟随主会话',
        childUsage: '单独切换只影响这个子智能体在当前渠道的请求，可能额外收费。',
        restore: '恢复跟随主会话',
        loading: 'Fast · 正在读取主会话…',
        retry: 'Fast · 读取失败，重试',
        unknown: 'Fast · 主会话状态未知',
        optOut: '仅为此子智能体关闭 Fast',
        turnOff: '关闭本会话 Fast，并将各工作区的空白会话默认设为关闭',
        on: '已开启 Fast 模式',
        saving: '正在保存…',
        failed: 'Fast 设置未能保存，请核对开关状态后重试。',
        readOnly: '当前设置为只读。',
        insecure: '请在桌面端、本机或 HTTPS 页面上使用 Fast。',
      },
      en: {
        allow: 'Fast mode',
        revoke: 'Turning this off clears chat choices and the blank-chat default for this provider.',
        fast: 'Fast',
        scope: 'Blank chat default',
        usage: 'Across workspaces, untouched blank chats follow the last choice on this provider until the first send. Subagents follow by default. Extra charges may apply.',
        blankLoading: 'Fast · Reading chat status…',
        syncing: 'Fast · Syncing…',
        blankUnknown: 'Fast · Reopen the chat to sync its status',
        following: 'Fast · Follows main chat',
        childUsage: 'Override Fast only for this subagent on this provider. Extra charges may apply.',
        restore: 'Follow main chat again',
        loading: 'Fast · Reading main chat…',
        retry: 'Fast · Read failed. Retry',
        unknown: 'Fast · Main chat unavailable',
        optOut: 'Turn off Fast for this subagent',
        turnOff: 'Turn off Fast for this chat and the blank chat default across workspaces',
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

    function Bolt({ on, label, syncing }) {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 16 16',
        ...(syncing ? { fill: 'none', stroke: 'currentColor', strokeWidth: 1.25, strokeLinejoin: 'round' } : { fill: 'currentColor' }),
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

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, messages), 'dsh-gpt-fast: translations');
      const form = ctx.configForms.get(NS);
      const settings = ctx.configForms.describe();
      const directory = watchRoutes(ctx, settings);

      function useSettings() {
        const state = useSource(form);
        const mirror = useSource(settings);
        const routes = useSource(directory);
        // Do not act on a button rendered just before an invalidation. The
        // Settings revision alone cannot detect a changed provider directory.
        const current = () => form.getSnapshot() === state && settings.getSnapshot() === mirror
          && directory.getSnapshot() === routes;
        return { state, mirror, routes, current };
      }

      function useEarlyEnd(id) {
        const [result, setResult] = React.useState(null);
        const [attempt, retry] = React.useReducer(n => n + 1, 0);
        React.useEffect(() => {
          if (!id) return;
          const controller = new AbortController();
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
          const finish = ok => { if (!controller.signal.aborted) setResult({ id, attempt, ok }); };
          confirmEarlyEnd(ctx.connection.rpc, settings, id, signal).then(() => finish(true), () => finish(false));
          return () => controller.abort();
        }, [id, attempt]);
        if (!id || result?.id !== id || result.attempt !== attempt) return {};
        return result.ok ? { settled: true } : { retry };
      }

      function useFast({ sessionId, useSession, useSessions, useProjection }, provider, model) {
        const { state, mirror, routes, current } = useSettings();
        const resolved = channelState(state, mirror, routes, provider, model);
        // Failed reads never turn on the bolt. Only a verified grant can be disabled.
        const channel = resolved.channel ?? resolved.saved;
        const key = useSessionKey(provider, sessionId);
        const parent = useSession(s => s.subagent?.address.parentSessionId);
        const root = useSessions(s => mainChat(s.byId, sessionId, parent));
        const child = root !== null;
        const phase = useSession(s => sessionPhase(s, sessionId));
        const eligibility = useProjection('dshGptFastBlank');
        const early = useEarlyEnd(!child && phase !== 'inactive' && eligibility === 'early-end'
          && key && resolved.channel?.newChats && choice(resolved.channel, key) === undefined ? sessionId : null);
        const own = chatChoice(resolved.channel, key, child ? 'inactive' : phase, eligibility, early.settled);
        const follows = child && own === UNSELECTED;
        const syncing = resolved.syncing === true || (own === SYNCING && !early.retry);
        // The normal session stream supplies the flag. An already open chat
        // can lack the new projection immediately after a hot installation.
        const read = resolved.channel && key && (own === WAITING ? sessionId : follows && root);
        const selection = useSessions(s => follows && read ? s.projectionsBySession[read]?.values.modelSelection?.next : null);
        const status = useSessions(s => read ? s.projectionsBySession[read]?.state : null);
        const [failedRead, setFailedRead] = React.useState(null);
        const refresh = React.useCallback(() => {
          setFailedRead(null);
          ctx.sessions.refreshProjections(read).catch(() => setFailedRead(read));
        }, [read]);
        React.useEffect(() => {
          // Only start an unrequested read. The shared cache records errors
          // as a status too; never automatically retry a failed request.
          if (read && (own === WAITING || selection === undefined) && (status == null || status === 'idle')) refresh();
        }, [own, read, selection, status, refresh]);
        const source = selection && channelState(state, mirror, routes, selection.provider, selection.model).channel;
        const sourceKey = useSessionKey(source && selection.provider, read);
        let unknown;
        const readState = read && rootStatus(status, failedRead === read, !!selection);
        if (resolved.failed) {
          unknown = { retry: directory.retry };
        } else if (early.retry) {
          unknown = { retry: early.retry };
        } else if (own === WAITING || (follows && channel && key !== null && (!key || readState !== 'ready' || (source && !sourceKey)))) {
          const loading = !key || readState === 'loading' || (source && sourceKey === undefined);
          unknown = { loading, retry: readState === 'error' ? refresh : undefined };
        }
        const checked = !unknown && (own === true || (follows && choice(source, sourceKey) === true));
        return { state, current, channel, key, checked, child, follows, unknown, syncing };
      }

      // All changes go through the host's revision-checked Settings queue.
      // Apply a single path op, not a replacement of another channel's state.
      function Control({ t, provider, state, current, checked, change, menu, locked, reason, reportFailure, child, follows, reset, unknown }) {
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
            if (!current() || !await form.mutate([op], state.revision)) throw new Error('Settings refused');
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
          }, t(unknown.loading ? (child ? 'loading' : 'blankLoading') : unknown.retry ? 'retry' : child ? 'unknown' : 'blankUnknown')) : h('button', {
            ref: toggle, type: 'button', role: 'switch', className: `gpt-fast-control gpt-fast-${menu ? 'menu' : 'card'}`,
            'aria-checked': checked, 'aria-label': label, 'aria-description': hint, 'aria-busy': pending,
            disabled: !!(locked || unavailable), 'aria-disabled': !!(locked || unavailable || pending),
            title: menu ? hint : unavailable, onClick: () => save(change),
          }, menu && h(Bolt, { on: checked }),
          h('span', { className: 'gpt-fast-copy' }, label),
          menu && !child && !pending && h('span', { className: 'gpt-fast-hint', 'aria-hidden': true }, t('scope')),
          pending && h('span', { role: 'status', className: 'gpt-fast-hint' }, t('saving')),
          h('span', { className: 'gpt-fast-track', 'aria-hidden': true }, h('span', { className: 'gpt-fast-thumb' }))),
          unknown && !unknown.loading && change && h('button', { type: 'button', role: 'menuitem', className: 'gpt-fast-control gpt-fast-menu',
            disabled: !!(locked || unavailable || pending), title: unavailable, onClick: () => save(change) }, t(child ? 'optOut' : 'turnOff')),
          reset && h('button', { type: 'button', role: 'menuitem', className: 'gpt-fast-control gpt-fast-menu',
            disabled: !!(locked || unavailable || pending), onClick: () => save(reset) }, t('restore')),
          failed && !menu && h('span', { role: 'alert', style: { color: 'var(--dsw-alias-state-error-primary)' } }, t('failed')));
      }

      function ProviderCard({ provider: row, configured, t }) {
        const { state, mirror, routes, current } = useSettings();
        if (!configured) return null;
        const provider = row.provider;
        const { row: live, failed, supported, grant } = providerState(state, mirror, routes, provider);
        if (failed) {
          return h('div', { className: 'gpt-fast-provider' }, h('style', null, style), h('button', {
            type: 'button', className: 'gpt-fast-control gpt-fast-card', onClick: directory.retry,
          }, t('retry')));
        }
        if (!live || live.settingsNs !== row.settingsNs || JSON.stringify(row.settingsPath) !== JSON.stringify(live.settingsPath)) return null;
        const checked = !!grant;
        if (!supported && !checked) return null;
        return h('div', { className: 'gpt-fast-provider', key: provider },
          h(Control, { t, provider, state, current, checked,
            change: checked ? null : { namespace: row.settingsNs, sessions: [] } }));
      }

      function FastOption(props) {
        const { directory, sessionId, locked, reportFailure, t } = props;
        const selection = useSource(directory);
        const { provider, model } = selection.current || {};
        const { state, current, channel, key, checked, child, follows, unknown, syncing } = useFast(props, provider, model);
        if (syncing) return h(React.Fragment, null, h('style', null, style),
          h('button', { type: 'button', role: 'menuitem', className: 'gpt-fast-control gpt-fast-menu',
            disabled: true, 'aria-busy': true }, h(Bolt, { syncing: true }), t('syncing')));
        if (!channel && !unknown) return null;
        const target = child ? 'child' : 'chat';
        const action = unknown || checked ? 'disable' : 'enable';
        // Changing this chat's selected model need not change the global directory.
        const selectionCurrent = () => current() && directory.getSnapshot() === selection;
        return h(Control, { key: JSON.stringify([provider, sessionId]), t, provider, state, current: selectionCurrent,
          checked, menu: true, child, follows, unknown,
          locked: locked || !key || selection.routable !== true || !!selection.pending,
          reason: key === null ? t('insecure') : undefined, reportFailure,
          change: channel && key && manualChoice(channel, { key, target, action }),
          reset: child && !follows && !unknown ? manualChoice(channel, { key, target, action: 'follow' }) : undefined });
      }

      function ActiveMark(props) {
        const { checked, syncing } = useFast(props, props.provider.id, props.model.id);
        if (syncing) return h(Bolt, { syncing: true, label: props.t('syncing') });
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

    return { inject: ['slots', 'locale', 'configForms', 'modelDirectories', 'sessions', 'connection', 'remote', 'remote:llm'], apply };
  },
});
