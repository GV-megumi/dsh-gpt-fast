import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';

export function sessionKey(provider, sessionId) {
  return createHash('sha256').update(JSON.stringify([provider, sessionId])).digest('hex');
}

function choice(channel, provider, sessionId) {
  const key = sessionKey(provider, sessionId);
  if (channel.excluded?.includes(key)) return false;
  if (channel.sessions.includes(key)) return true;
  return undefined;
}

// Ask DSH for the exact live tree, not a parentSession link: a normal fork
// has such a link too, and a nested child's creator may no longer be live.
function followsRoot(ctx, channels, sessionId, routeAllowed) {
  const agent = ctx.get('agents')?.get(sessionId);
  if (!agent) return false;
  const root = ctx.get('subagents')?.rootOf(agent);
  if (!root?.id || root.id === sessionId) return false;
  const { provider, model } = root.model.current() ?? {};
  if (!provider || !/^gpt-/i.test(model) || !Object.hasOwn(channels, provider)) return false;
  const channel = channels[provider];
  return choice(channel, provider, root.id) === true && routeAllowed(provider, channel.namespace);
}

function optedIn(ctx, channels, request, routeAllowed) {
  const { provider, sessionId, model, purpose } = request;
  if (!sessionId || !provider || purpose != null || !/^gpt-/i.test(model)) return false;
  if (!Object.hasOwn(channels, provider)) return false;
  // The DSH agent loop supplies a frozen envelope, tool history and signal.
  // Auxiliary calls can use the same session id, even without a purpose.
  if (!Object.isFrozen(request) || !Object.isFrozen(request.messages) || !Array.isArray(request.messages)
      || !Object.hasOwn(request, 'toolHistory') || !request.signal || request.signal.aborted) return false;
  const channel = channels[provider];
  const enabled = choice(channel, provider, sessionId) ?? followsRoot(ctx, channels, sessionId, routeAllowed);
  // Never substitute the root's identity or route into the child request.
  return enabled && routeAllowed(provider, channel.namespace);
}

function responsesEndpoint(baseURL) {
  try {
    const url = new URL(baseURL);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
    return url.origin + url.pathname.replace(/\/$/, '') + '/responses';
  } catch { /* Unfamiliar adapter: leave the request alone. */ }
}

function matchesEndpoint(url, endpoint) {
  if (url.origin + url.pathname === endpoint) return true;
  // billion-context keeps its fetch wrapper first. Our hook then sees the
  // loopback hop, not the SDK URL. Match its entire embedded destination.
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username || url.password || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)) return false;
  return url.pathname === '/bili/' + endpoint || url.pathname === '/bili/responses/' + endpoint;
}

// Edit just the outer JSON object. In particular, do not serialize tool
// histories, replay IDs, reasoning, large numbers or image inputs again.
function withPriority(input, init, call) {
  if (init?.method !== 'POST') return;
  if (typeof input !== 'string' && !(input instanceof URL)) return;
  if (!matchesEndpoint(new URL(input), call.endpoint)) return;
  call.endpoint = undefined; // never transfer a declined edit to a later POST
  if (typeof init.body !== 'string') return;
  const body = JSON.parse(init.body);
  if (body?.model !== call.model || body.stream !== true || !Array.isArray(body.input)
      || Object.hasOwn(body, 'service_tier')) return;
  const end = init.body.lastIndexOf('}');
  const output = { ...init, body: init.body.slice(0, end) + ',"service_tier":"priority"' + init.body.slice(end) };
  if (init.headers) {
    const headers = new Headers(init.headers);
    if (['content-encoding', 'content-md5', 'content-digest', 'digest', 'signature'].some(key => headers.has(key))) return;
    if (headers.has('content-length')) {
      headers.delete('content-length'); // let fetch compute the new byte length
      output.headers = headers;
    }
  }
  return output;
}

// DSH's adapter is lazy: next() makes the iterable but the SDK starts on
// iterator.next(). Bind only the producer, never the consumer of its chunks.
function inScope(scope, call, next) {
  function finish() {
    if (call) {
      call.closed = true;
      call.endpoint = undefined;
    }
  }
  function run(fn) {
    try { return scope.run(call, fn); }
    catch (error) { finish(); throw error; }
  }
  const stream = run(next);
  return {
    [Symbol.asyncIterator]() {
      const iterator = run(() => stream[Symbol.asyncIterator]());
      const bound = {};
      for (const method of ['next', 'return', 'throw']) {
        if (typeof iterator[method] === 'function') {
          bound[method] = async (...args) => {
            if (method !== 'next') finish();
            try {
              const result = await scope.run(call, () => iterator[method](...args));
              if (result.done) finish();
              return result;
            } catch (error) { finish(); throw error; }
          };
        }
      }
      return bound;
    },
  };
}

// DSH 0.4 exposes request metadata but no payload hook. No marker header,
// global "current session", duplicate OpenAI client or second HTTP request.
export function installPriority(ctx, channels, routeAllowed, runtime = globalThis) {
  const scope = new AsyncLocalStorage();
  ctx.on('llm/stream', (request, next) => {
    let enabled = false;
    try { enabled = optedIn(ctx, channels(), request, routeAllowed); }
    catch { /* Unavailable settings or live owner: preserve native handling. */ }
    if (!enabled) {
      // Also isolate nested auxiliary streams started by another listener.
      return scope.getStore() ? inScope(scope, undefined, next) : next();
    }
    const { provider, sessionId, model, signal } = request;
    return inScope(scope, { provider, sessionId, model, signal }, next);
  });

  ctx.on('llm-pi-ai/request-headers', (request, _headers, next) => {
    const headers = next();
    const call = scope.getStore();
    if (call && !call.closed && call.sessionId === request.sessionId && call.provider === request.provider
        && call.model === request.model && request.purpose == null) {
      call.endpoint = responsesEndpoint(request.baseURL);
    }
    return headers;
  });

  ctx.effect(() => {
    const previous = runtime.fetch;
    if (typeof previous !== 'function') throw new Error('GPT Fast needs fetch');
    let active = true;
    function fastFetch(...args) {
      const call = active && scope.getStore();
      if (call?.endpoint && !call.signal.aborted) {
        try {
          const changed = withPriority(args[0], args[1], call);
          if (changed) args[1] = changed;
        } catch { /* Malformed/unsupported input: preserve native handling. */ }
      }
      // Outside the catch: never replay a transport error.
      return Reflect.apply(previous, this, args);
    }
    runtime.fetch = fastFetch;
    return () => {
      active = false;
      if (runtime.fetch === fastFetch) runtime.fetch = previous;
      scope.disable();
    };
  }, 'dsh-gpt-fast: scoped Responses body edit');
}
