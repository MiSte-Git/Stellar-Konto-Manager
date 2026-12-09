import { memoInputValue } from './paymentMemo.js';
// Gemeinsame Normalisierung einer Zahlung fuer Vergleiche (Sammelzahlung und "Zahlung senden").
// Nur Vergleichsschluessel fuer Hinweise und Sperren, nichts wird daraus gebaut oder gesendet.
import { MuxedAccount, StrKey } from '@stellar/stellar-sdk';
import { normalizeAmount } from './batchPayment/batchPaymentStore.js';

// Memo in kanonischer Form, so wie es in der Transaktion steht.
export function canonicalMemo(memoType, memoVal) {
  const value = memoInputValue(memoType, memoVal);
  if (!value || memoType === 'none') return ['none', ''];
  if (memoType === 'id') {
    try { return ['id', BigInt(value).toString()]; } catch { return ['id', value]; }
  }
  if (memoType === 'hash' || memoType === 'return') return [memoType, value.replace(/^0x/i, '').toLowerCase()];
  return ['text', value];
}

/**
 * Grober Schluessel fuer Zahlungen an Boersen-Konten: Basis-G-Konto plus Routing-ID
 * (Muxed-ID der M-Adresse oder Memo ID). "M..." und "G... mit Memo ID N" ergeben denselben
 * Schluessel. null, wenn keine Routing-ID vorhanden ist. Nur fuer eine Warnung.
 */
export function routingFingerprint({ network, row, destination }) {
  const dest = String(destination || '').trim();
  let base;
  let id;
  let memo;
  if (StrKey.isValidMed25519PublicKey(dest)) {
    const muxed = MuxedAccount.fromAddress(dest, '0');
    base = muxed.baseAccount().accountId();
    id = muxed.id();
    // Ein zusaetzliches Memo an die M-Adresse macht es zu einer anderen Zahlung
    // (z.B. zwei Monatsraten mit gleichem Betrag, aber anderem Memo-Text).
    memo = canonicalMemo(row.memoType, row.memoVal);
  } else if (row.memoType === 'id' && memoInputValue(row.memoType, row.memoVal)) {
    base = dest;
    try { id = BigInt(memoInputValue(row.memoType, row.memoVal)).toString(); } catch { return null; }
    memo = ['none', ''];
  } else {
    return null;
  }
  return JSON.stringify(['route', network, String(row.source || '').trim(), base,
    String(row.assetKey || 'XLM').trim(), normalizeAmount(row.amount) || '', id, ...memo]);
}
