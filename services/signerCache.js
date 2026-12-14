const SIGNER_CACHE_TTL_MS = 30_000;
const SIGNER_CACHE_LIMIT = 512;

function createSignerCache(fetchMeta, now = () => performance.now()) {
  const entries = new Map();

  function pruneExpired(at) {
    for (const [key, entry] of entries) {
      if (at - entry.fetchedAt >= SIGNER_CACHE_TTL_MS) entries.delete(key);
    }
  }

  // options gehen nur an fetchMeta (SFR-11: Zeitbudget der Liste); ein Treffer im Cache kostet nichts.
  return async function fetchCached(network, accountId, options) {
    const key = `${network}:${accountId}`;
    pruneExpired(now());
    const cached = entries.get(key);
    if (cached) return cached.data;

    const data = await fetchMeta(network, accountId, options);
    if (data.ok === false) return data;

    const fetchedAt = now();
    pruneExpired(fetchedAt);
    // Map-Reihenfolge folgt dem Abschluss erfolgreicher Abrufe, auch bei gleichem Zeitstempel.
    entries.delete(key);
    entries.set(key, { fetchedAt, data });
    if (entries.size > SIGNER_CACHE_LIMIT) entries.delete(entries.keys().next().value);
    return data;
  };
}

module.exports = { createSignerCache };
