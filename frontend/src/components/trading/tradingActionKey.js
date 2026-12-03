// Schluessel einer Trading-Aktion fuer den Sendeschutz (N13, Review N13R-3): gleiche Aktion heisst
// gleicher Typ und gleiche Eingaben, unabhaengig von Sprache, Schreibweise der Zahl (10 = 10.0 = 010)
// und neu erzeugten Asset-Objekten. Swap: Betrag und Paar, nicht der Mindestbetrag aus der Vorschau,
// der je Tab abweicht. Laenger als MAX_KEY_LENGTH: als SHA-256 (der Eintrag kuerzt Text auf 200 Zeichen,
// ein abgeschnittener Schluessel waere nie gleich).
import { hash as sha256 } from '@stellar/stellar-sdk';
import { normalizeAmount } from '../../utils/batchPayment/batchPaymentStore.js';
import { assetKeyOf } from './swapQuote.js';

const MAX_KEY_LENGTH = 180;

const assetPart = (a) => (a && typeof a === 'object' ? assetKeyOf(a) : String(a || ''));
// Kanonische Zahl; unlesbar bleibt Rohtext mit Praefix (trifft nur denselben Rohtext).
const numberPart = (v) => normalizeAmount(v) || `raw:${String(v ?? '').trim()}`;

function finish(parts) {
  const json = JSON.stringify(parts);
  if (json.length <= MAX_KEY_LENGTH) return json;
  const digest = sha256(new TextEncoder().encode(json));
  return `sha256:${Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * type: trustline | swap | trustlineSwap | offer | cancelOffer.
 * Trustline: asset, limit. Swap: amount, source, destination. Order: payload (selling, buying,
 * amount, price, offerId). Storno: payload.offerId.
 */
export function tradingActionKey({ type, payload, asset, limit, amount, source, destination }) {
  if (type === 'trustline') return finish([type, assetPart(asset), numberPart(limit)]);
  if (type === 'swap' || type === 'trustlineSwap') return finish([type, numberPart(amount), assetPart(source), assetPart(destination)]);
  if (type === 'cancelOffer') return finish([type, String(payload?.offerId || '')]);
  return finish([
    type, assetPart(payload?.selling), assetPart(payload?.buying), numberPart(payload?.amount), numberPart(payload?.price),
    String(payload?.offerId || '0'),
  ]);
}
