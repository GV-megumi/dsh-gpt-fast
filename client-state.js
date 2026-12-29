// Host-independent state helpers for the model menu and its trigger badge.
export function createClientState(policy) {
  // A boolean is a resolved choice. Only UNSELECTED can inherit from a root.
  const UNSELECTED = 'unselected';
  const WAITING = 'waiting';
  const SYNCING = 'syncing';

  // Both surfaces must identify the active owner before offering any write.
  // A failed mirror may still hold a ready view from a different route.
  function providerState(form, mirror, routes, provider) {
    const failed = mirror.error != null || routes.status === 'error';
    const unavailable = failed ? { failed: true } : {};
    if (form.status !== 'ready' || mirror.status !== 'ready' || routes.status !== 'ready') return unavailable;
    const row = routes.rows.get(provider);
    if (!row || row.provider !== provider || row.error) return unavailable;
    const channels = form.value?.channels;
    const stored = channels && Object.hasOwn(channels, provider) ? channels[provider] : undefined;
    const grant = stored?.namespace === row.settingsNs ? stored : undefined;
    const supported = !!policy.routeEndpoint(row, row.settingsNs, mirror.view?.namespaces);
    // Notification arrived before the new form. Never expose the old choice
    // or an actionable grant, even if this was probably our own write.
    if (form.revision < routes.revision) return !failed && supported && grant ? { syncing: true } : unavailable;
    if (failed) return supported && grant ? { failed: true, saved: grant } : unavailable;
    return { row, supported, grant };
  }

  function channelState(form, mirror, routes, provider, model) {
    if (!/^gpt-/i.test(model)) return {};
    const state = providerState(form, mirror, routes, provider);
    if (state.failed || state.syncing) return state; // saved is for a verified opt-out only
    return state.supported && state.grant ? { channel: state.grant } : {};
  }

  function sessionPhase(session, id) {
    if (session.sessionId !== id || session.openState !== 'open' || session.removed || session.subagent) return 'inactive';
    return session.blank === true && !session.running && !session.promptAttempted && !session.awaitingFirstTurn
      ? 'blank' : 'engaged';
  }

  function chatChoice(channel, key, phase, eligibility, settled = false) {
    if (!channel || key === null) return UNSELECTED; // A failed digest is not pending.
    if (key === undefined) return WAITING;
    const saved = policy.choice(channel, key);
    if (saved !== undefined) return saved;
    if (!key || phase === 'inactive' || channel.newChats !== true) return UNSELECTED;
    // Local acceptance can precede turn/start, or the projection can arrive
    // first. Neither means the host has finished saving this chat's choice.
    if (eligibility === 'early-end') return settled ? UNSELECTED : SYNCING;
    if (eligibility === 'starting' || (eligibility === true && phase === 'engaged')) return SYNCING;
    if (phase !== 'blank') return UNSELECTED;
    return typeof eligibility === 'boolean' ? eligibility : WAITING;
  }

  // Only needed if turn/end beat the first pre-step. Read the setting after
  // the write finishes, even if the notification and projection arrived out of order.
  async function confirmEarlyEnd(rpc, settings, id, signal) {
    const reply = await rpc.call('/dsh-gpt-fast', 'settled', id, signal);
    signal.throwIfAborted();
    if (!reply.ok || reply.value !== null) throw new Error('Fast sync unavailable');
    await settings.ensure({ refresh: true });
    signal.throwIfAborted();
    if (settings.getSnapshot().error != null) throw new Error('Fast settings unavailable');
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

  return { UNSELECTED, WAITING, SYNCING, providerState, channelState, sessionPhase, chatChoice,
    confirmEarlyEnd, rootStatus, watchRoutes };
}
