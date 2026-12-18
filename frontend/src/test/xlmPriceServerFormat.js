// Testhilfe (18.12.2026): baut aus der frueheren CoinGecko-Form { stellar: { eur, eur_24h_change }, ripple: {...} }
// die Antwort von GET /api/price/xlm ({ ok, rates: { xlm: { at, values }, xrp }, change: { at, values } }), damit die
// bestehenden Faelle der Kopfzeile und der XLM-Seite lesbar bleiben. at: Stand des Servers, Standard jetzt.
const COINS = { stellar: 'xlm', ripple: 'xrp' };

export function toServer(old, at = Date.now()) {
  const rates = {};
  const change = {};
  for (const [id, coin] of Object.entries(COINS)) {
    const raw = old?.[id];
    if (!raw || typeof raw !== 'object') continue;
    const values = {};
    const changes = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k.endsWith('_24h_change')) changes[k.slice(0, -'_24h_change'.length)] = v;
      else values[k] = v;
    }
    rates[coin] = { at, values };
    if (Object.keys(changes).length) change[coin] = changes;
  }
  return { ok: true, rates, change: Object.keys(change).length ? { at, values: change } : null };
}
