// Filter fuer Asset-Listen (Wallet-Startseite, Token suchen und handeln Modus Im Konto).
// Rein, ohne Netz: Teilstring ohne Gross-/Kleinschreibung auf Code, Issuer und, wenn bekannt, die
// Home-Domain des Issuers (homeDomain, geladen in utils/useIssuerHomeDomains.js). CODE:ISSUER
// verlangt beides und trifft keine Domain. Pool-Anteile treffen ueber die Codes ihres Paars und die
// Pool-ID. Die Home-Domain traegt jedes Konto selbst ein: ein Treffer darueber sagt nichts ueber
// den Herausgeber (Hinweis in components/HomeDomainFilterNote.jsx).

/**
 * @param {{ code?: string, issuer?: string, homeDomain?: string, isPool?: boolean, isNative?: boolean, pairCodes?: string[] }} asset
 * @param {string} query
 */
export function matchesAssetQuery(asset, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  if (!asset) return false;
  const code = String(asset.code || '').toLowerCase();
  const issuer = String(asset.issuer || '').toLowerCase();
  const pairCodes = (Array.isArray(asset.pairCodes) ? asset.pairCodes : []).map((c) => String(c || '').toLowerCase());
  const colon = q.indexOf(':');
  if (colon > 0 && !asset.isPool) {
    const qc = q.slice(0, colon).trim();
    const qi = q.slice(colon + 1).trim();
    return code.includes(qc) && (!qi || issuer.includes(qi));
  }
  if (asset.isPool) {
    return issuer.includes(q) || pairCodes.some((c) => c.includes(q)) || pairCodes.join(' / ').includes(q) || pairCodes.join('/').includes(q);
  }
  return code.includes(q) || issuer.includes(q) || domainOf(asset).includes(q);
}

function domainOf(asset) {
  return typeof asset?.homeDomain === 'string' ? asset.homeDomain.toLowerCase() : '';
}

/** Trifft das Asset nur ueber die Home-Domain (nicht ueber Code oder Issuer)? Dann zeigt die Liste die Domain. */
export function matchesOnlyByHomeDomain(asset, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q || !asset || asset.isPool || asset.isNative || q.indexOf(':') > 0) return false;
  const code = String(asset.code || '').toLowerCase();
  const issuer = String(asset.issuer || '').toLowerCase();
  return !code.includes(q) && !issuer.includes(q) && domainOf(asset).includes(q);
}

/** Braucht diese Suche die Home-Domains der Issuer? Bei jedem Text ausser CODE:ISSUER (Entscheidung Michael 29.11.). */
export function queryUsesHomeDomain(query) {
  const q = String(query || '').trim();
  return !!q && !(q.indexOf(':') > 0);
}

export function filterAssets(assets, query) {
  return (Array.isArray(assets) ? assets : []).filter((a) => matchesAssetQuery(a, query));
}
