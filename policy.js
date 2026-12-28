// Also embedded in the classic client bundle. Keep the decisions identical
// on both sides, with no access to the host, the DOM or the network here.
export function createPolicy() {
  function choice(channel, key) {
    if (!channel || !key) return;
    if (channel.excluded?.includes(key)) return false;
    if (channel.sessions?.includes(key)) return true;
  }

  // Only a manual main-chat change sets the next-chat default. In particular
  // this flag is never a fallback for an unknown session fingerprint.
  function manualChoice(channel, { key, target, action }) {
    const follow = target === 'child' && action === 'follow';
    if (!key || !['chat', 'child'].includes(target) || (!follow && !['enable', 'disable'].includes(action))) {
      throw new TypeError('Invalid Fast choice');
    }
    const sessions = (channel.sessions ?? []).filter(item => item !== key);
    const excluded = (channel.excluded ?? []).filter(item => item !== key);
    if (action === 'enable') sessions.push(key);
    if (target === 'child' && action === 'disable') excluded.push(key);
    return { ...channel, sessions, excluded, ...(target === 'chat' ? { newChats: action === 'enable' } : {}) };
  }

  function responsesEndpoint(baseURL) {
    if (typeof baseURL !== 'string') return;
    try {
      const url = new URL(baseURL);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return;
      return url.origin + url.pathname.replace(/\/$/, '') + '/responses';
    } catch { /* An unknown destination is not authorized. */ }
  }

  // A route can be replaced by a standalone row with the same provider ID.
  // Resolve only the live directory entry, not another saved copy of it.
  function routeEndpoint(row, namespace, namespaces) {
    if (!row || row.error || row.settingsNs !== namespace || !Array.isArray(row.settingsPath)) return;
    const path = row.settingsPath;
    if (path.length && !(path.length === 2 && path[0] === 'providers' && path[1] === row.provider)) return;
    let profile = namespaces?.find(item => item.ns === namespace)?.value;
    for (const key of path) {
      if (!profile || !Object.hasOwn(profile, key)) return;
      profile = profile[key];
    }
    if (!profile || !(profile.api === 'openai-responses' || (row.provider === 'openai' && profile.api == null))) return;
    return responsesEndpoint(profile.baseURL ?? row.defaultBaseURL);
  }

  return { choice, manualChoice, responsesEndpoint, routeEndpoint };
}
