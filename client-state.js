// Host-independent state helpers for the model menu and its trigger badge.
export function createClientState(policy) {
  // Both surfaces must identify the active owner before offering any write.
  // A failed mirror may still hold a ready view from a different route.
  function providerState(form, mirror, routes, provider) {
    const failed = mirror.error != null || routes.status === 'error';
    const unavailable = failed ? { failed: true } : {};
    if (form.status !== 'ready' || mirror.status !== 'ready' || routes.status !== 'ready'
        || form.revision < routes.revision) return unavailable;
    const row = routes.rows.get(provider);
    if (!row || row.provider !== provider || row.error) return unavailable;
    const channels = form.value?.channels;
    const stored = channels && Object.hasOwn(channels, provider) ? channels[provider] : undefined;
    const grant = stored?.namespace === row.settingsNs ? stored : undefined;
    const supported = !!policy.routeEndpoint(row, row.settingsNs, mirror.view?.namespaces);
    if (failed) return supported && grant ? { failed: true, saved: grant } : unavailable;
    return { row, supported, grant };
  }

  function channelState(form, mirror, routes, provider, model) {
    if (!/^gpt-/i.test(model)) return {};
    const state = providerState(form, mirror, routes, provider);
    if (state.failed) return state; // saved is for a verified opt-out only
    return state.supported && state.grant ? { channel: state.grant } : {};
  }

  function openBlank(session, id) {
    return session.sessionId === id && session.openState === 'open' && session.blank === true
      && !session.running && !session.removed && !session.subagent && !session.promptAttempted && !session.awaitingFirstTurn;
  }

  // undefined leaves inheritance intact. null means that the current key or
  // blank flag isn't ready yet. A failed digest (key === null) is not pending.
  function chatChoice(channel, key, open, eligible) {
    if (channel && key === undefined) return null;
    const saved = policy.choice(channel, key);
    if (saved !== undefined || !key || !open || channel?.newChats !== true) return saved;
    return typeof eligible === 'boolean' ? eligible : null;
  }

  function rootStatus(status, lastFailure, hasSelection) {
    if (status === 'loading') return 'loading';
    if (status === 'error' || (lastFailure && status !== 'ready')) return 'error';
    if (!hasSelection && (status == null || status === 'idle')) return 'loading';
    return hasSelection ? 'ready' : 'unknown';
  }

  // The active provider list alone has no row identity. The configurable
  // directory alone includes dormant routes. Join both, as DSH Settings does.
  function watchRoutes(ctx, settings) {
    const listeners = new Set();
    let snapshot = { status: 'loading' };
    let generation = 0;
    let revision = 0;
    let stopped = false;
    function publish(next) {
      snapshot = next;
      for (const listener of listeners) listener();
    }
    async function refresh(force = false) {
      if (stopped) return;
      const turn = ++generation;
      if (snapshot.status !== 'loading') publish({ status: 'loading' });
      try {
        const [live, declared] = await Promise.all([
          ctx.remote.llm.listProviders(), ctx.remote.llm.listConfigurableProviders(),
          settings.ensure({ refresh: force }),
        ]);
        if (turn !== generation) return;
        if (!live.ok || !declared.ok) return publish({ status: 'error' });
        const active = new Set(live.value.map(item => item.id));
        const rows = new Map(declared.value.filter(row => active.has(row.provider)).map(row => [row.provider, row]));
        publish({ status: 'ready', rows, revision });
      } catch {
        if (turn === generation) publish({ status: 'error' });
      }
    }
    ctx.effect(() => {
      const invalidate = () => { void refresh(); };
      const dispose = [
        ctx.remote.$on('llm/adapters-updated', invalidate),
        ctx.remote.$on('llm/models-updated', invalidate),
        ctx.remote.$on('settings/document-updated', (ns, nextRevision) => {
          if (ns !== 'dsh-gpt-fast') return invalidate();
          // DSH refreshes its mirror in parallel. Do not present a known-old
          // opt-in while another window's newer revision is in flight.
          if (nextRevision > revision) {
            revision = nextRevision;
            publish({ ...snapshot, revision });
          }
        }),
        ctx.on('connection/reset', () => { revision = 0; invalidate(); }),
      ];
      invalidate();
      return () => {
        stopped = true;
        generation++;
        for (const stop of dispose) stop();
        listeners.clear();
      };
    }, 'dsh-gpt-fast: active provider directory');
    return {
      getSnapshot: () => snapshot,
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      retry: () => refresh(true),
    };
  }

  return { providerState, channelState, openBlank, chatChoice, rootStatus, watchRoutes };
}
