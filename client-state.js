// Host-independent state helpers for the model menu and its trigger badge.
export function createClientState(policy) {
  // Settings can retain a ready but stale view after a failed refresh. Do
  // not turn that view into an apparently confirmed checkmark or bolt.
  function channelState(form, mirror, routes, provider, model) {
    if (!/^gpt-/i.test(model)) return {};
    const channels = form.status === 'ready' && form.value?.channels;
    const saved = channels && Object.hasOwn(channels, provider) ? channels[provider] : undefined;
    if (mirror.error != null || (saved && routes.status === 'error')) return { failed: true, saved };
    if (!saved || mirror.status !== 'ready' || routes.status !== 'ready' || form.revision < routes.revision) return {};
    const row = routes.rows.get(provider);
    if (!policy.routeEndpoint(row, saved.namespace, mirror.view?.namespaces)) return {};
    return { channel: saved };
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

  return { channelState, rootStatus, watchRoutes };
}
