// Tauschwert eines Token-Bestands fuer die Wallet-Startseite (Entscheidung Michael 18.12.2026): was ein Tausch des
// ganzen Bestands gegen XLM ueber die Stellar-DEX jetzt ergaebe, ermittelt mit der Pfadsuche von Horizon
// (strictSendPaths, wie Sammel-Tausch). Kein Mittelkurs: ein duennes Orderbuch eines Spam-Tokens ergibt so keinen
// erfundenen hohen Wert, sondern den tatsaechlich erzielbaren Betrag oder keinen Markt. Reine Anzeige, sendet nichts,
// keine Bewertung des Tokens (AGENTS.md Regel 4). Datenschutz: Asset und Bestand (oeffentlich) gehen an Horizon,
// abgedeckt im Abschnitt Direkte Abfragen aus Ihrem Browser in locales/de/legal.json.
import { Asset } from '@stellar/stellar-sdk';

export const SWAP_VALUE_TTL_MS = 60 * 1000;
export const SWAP_VALUE_CONCURRENCY = 3;
// Hoechstens so viele Token je Anzeige werden abgefragt (Last bei Horizon); weitere zeigen keinen Wert.
export const SWAP_VALUE_MAX_ROWS = 40;

const AMOUNT = /^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,7})?$/;
const cache = new Map();

/** Schluessel des Caches: Netz, Asset und Bestand (ein neuer Bestand fragt neu). */
export function swapValueKey(network, asset) {
  return `${network}|${asset.code}:${asset.issuer}|${asset.balanceText}`;
}

export function clearSwapValueCache() {
  cache.clear();
}

/**
 * Ergebnis: { status: 'ok', xlm: '27.9000000' } | { status: 'noMarket' } | { status: 'none' } (Bestand 0)
 * | { status: 'unavailable' } (Fehler, auch ungueltiger Betrag). Wert ist der beste destination_amount in XLM.
 */
export async function quoteSwapValue(server, asset) {
  const amount = String(asset?.balanceText ?? '');
  if (!AMOUNT.test(amount)) return { status: 'unavailable' };
  if (Number(amount) === 0) return { status: 'none' };
  try {
    const res = await server.strictSendPaths(new Asset(asset.code, asset.issuer), amount, [Asset.native()]).call();
    const records = Array.isArray(res?.records) ? res.records : [];
    let best = null;
    for (const r of records) {
      const v = String(r?.destination_amount ?? '');
      if (AMOUNT.test(v) && Number(v) > 0 && (best === null || Number(v) > Number(best))) best = v;
    }
    return best === null ? { status: 'noMarket' } : { status: 'ok', xlm: best };
  } catch {
    return { status: 'unavailable' };
  }
}

/** Mit Cache (TTL) je Netz, Asset und Bestand; Fehler werden nicht gecacht. */
export async function cachedSwapValue(server, network, asset, now = Date.now()) {
  const key = swapValueKey(network, asset);
  const hit = cache.get(key);
  if (hit && now - hit.at < SWAP_VALUE_TTL_MS) return hit.value;
  const value = await quoteSwapValue(server, asset);
  if (value.status !== 'unavailable') cache.set(key, { at: now, value });
  return value;
}
