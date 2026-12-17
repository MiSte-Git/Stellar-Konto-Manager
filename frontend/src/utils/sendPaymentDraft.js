// Entwurf des Formulars "Zahlung senden", nur im Arbeitsspeicher.
//
// SendPaymentPage wird beim Kontowechsel kurz ausgehaengt (Konto-Sperre, solange kein
// Konto geladen ist) und danach neu eingehaengt. Ohne diesen Speicher waeren Empfaenger,
// Betrag, Asset und Memo dann weg. Gewollt ist: Eingaben bleiben beim Kontowechsel
// erhalten, damit dieselbe Zahlung nacheinander von mehreren Konten gesendet werden kann.
//
// Bewusst kein localStorage/sessionStorage: Nach einem Neuladen der Seite ist der
// Entwurf weg, genau wie vorher. Es werden keine Secrets abgelegt.
//
// Schutz gegen ungewollte zweite Zahlung:
// - Der Entwurf gehoert zu einem Netz und wird in einem anderen Netz nicht geladen.
// - Sperren (Schloss, Inaktivitaets-Timeout) loescht ihn ueber clearAllSessionSecrets.
//   Eine bereits eingehaengte Seite schreibt danach nicht mehr in den Speicher
//   (Generation), ihr sichtbares Formular bleibt aber stehen. Die Vermerke gesendeter
//   Zahlungen bleiben deshalb ueber das Sperren hinaus erhalten (F5), nur Neuladen leert sie.
// - Felder, die wie ein Secret Key aussehen, werden nicht uebernommen (auch autoFilledMemo und
//   die Werte von initial).
// - Gesendete Zahlungen (auch als Job angelegte oder als XDR exportierte) werden je Konto
//   vermerkt, damit die Seite beim gleichen Konto mit gleichen Daten warnen kann (der Entwurf
//   selbst bleibt fuer das naechste Konto). Verglichen wird normalisiert: Betrag, Memo,
//   Eingabe oder aufgeloestes Ziel, M-Adresse gleich G plus Memo ID (utils/paymentIdentity.js).
import { StrKey } from '@stellar/stellar-sdk';
import { containsSecretKey } from './secretKeyDetection.js';
import { normalizeAmount } from './batchPayment/batchPaymentStore.js';
import { canonicalMemo, routingFingerprint } from './paymentIdentity.js';
import { parseJobId } from './multisig/jobId.js';

const SENT_MAX = 20;
const SENT_WINDOW_MS = 20 * 60 * 60 * 1000;

// Nur Text und Zahlen koennen ein Secret tragen (Objekte, Booleans nicht).
const isSecretValue = (v) => (typeof v === 'string' || typeof v === 'number') && containsSecretKey(v);

// Entwurf-Kopie von initial (Secret blanko) -> das urspruengliche Objekt. Die Seite erkennt ein schon
// angewendetes initial an der Identitaet; die bereinigte Kopie darf das nicht brechen. WeakMap: weder
// aufzaehlbar noch serialisierbar, nie in einem Speicher; der Entwurf selbst traegt das Secret nicht.
const originalOfCleanedInitial = new WeakMap();

/** Das initial, aus dem der Entwurf stammt (bei bereinigter Kopie das Original, sonst der Wert selbst). */
export function originalInitial(draftInitial) {
  return (draftInitial && typeof draftInitial === 'object' && originalOfCleanedInitial.get(draftInitial)) || draftInitial;
}

let draft = null;
let generation = 0;
let sentPayments = [];

export function draftGeneration() {
  return generation;
}

// Ohne `network` kein Netzvergleich (nur fuer Tests und Altaufrufer).
export function readSendPaymentDraft(network) {
  if (!draft) return null;
  if (network !== undefined && draft.network !== network) return null;
  return draft;
}

// `gen`: Generation beim Einhaengen der Seite. Wurde seither gesperrt, wird nichts
// mehr geschrieben. Gibt zurueck, ob geschrieben wurde.
export function writeSendPaymentDraft(next, gen) {
  if (gen !== undefined && gen !== generation) return false;
  if (!next) {
    draft = null;
    return true;
  }
  const clean = { ...next };
  for (const field of ['dest', 'amount', 'memoVal']) {
    if (containsSecretKey(clean[field])) clean[field] = '';
  }
  // autoFilledMemo (aus der Federation-Aufloesung) und initial (Spenden-/Deep-Link) stammen nicht aus
  // einer Eingabe des Nutzers, bleiben aber im Speicher: gleiche Regel wie fuer die Felder.
  if (containsSecretKey(clean.autoFilledMemo)) clean.autoFilledMemo = '';
  if (clean.initial && typeof clean.initial === 'object' && Object.values(clean.initial).some(isSecretValue)) {
    // Nur dann eine Kopie: Sonst bleibt es dasselbe Objekt (die Seite wendet jedes initial einmal an
    // und erkennt es an der Identitaet). Bei einer Kopie fuehrt originalInitial() zurueck zum Original.
    const original = originalInitial(clean.initial);
    clean.initial = Object.fromEntries(Object.entries(clean.initial).map(([k, v]) => [k, isSecretValue(v) ? '' : v]));
    originalOfCleanedInitial.set(clean.initial, original);
  }
  draft = clean;
  return true;
}

export function clearSendPaymentDraft() {
  draft = null;
  generation += 1;
}

/** Nur fuer Tests: Vermerke leeren. Im Betrieb leert nur ein Neuladen die Liste (F5). */
export function clearSentPaymentsForTests() {
  sentPayments = [];
}

// Vermerk-Arten: gesendet (success, ambiguous) und vorbereitet (job, xdr). Ein Vermerk der
// einen Art ersetzt nie einen der anderen; gesendet geht beim Anzeigen vor.
const PREPARED_STATUSES = new Set(['job', 'xdr']);
const kindOf = (status) => (PREPARED_STATUSES.has(status) ? 'prepared' : 'sent');

// Adresse fuer den Vergleich: G/M gross, Federation mit kleiner Domain, sonst Rohtext.
function normAddress(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (s.includes('*')) {
    const at = s.lastIndexOf('*');
    return `fed:${s.slice(0, at)}*${s.slice(at + 1).toLowerCase()}`;
  }
  const up = s.toUpperCase();
  if (StrKey.isValidEd25519PublicKey(up) || StrKey.isValidMed25519PublicKey(up)) return up;
  return `raw:${s}`;
}

// Vergleichsdaten einer Zahlung. dest: Eingabe; resolvedDest: gebautes Ziel (G oder M);
// federationAccount: im Formular aufgeloestes Konto einer Federation-Eingabe.
// Unlesbares faellt auf den Rohtext zurueck: nie weniger Treffer als ein Rohtext-Vergleich.
function identityOf(p) {
  const memoType = String(p?.memoType || 'none');
  const addresses = [p?.dest, p?.resolvedDest, p?.federationAccount]
    .map((a) => String(a || '').trim()).filter(Boolean);
  const routes = new Set();
  // Ohne lesbaren Betrag kein Routing-Schluessel (sonst waeren zwei unlesbare Betraege gleich).
  for (const a of normalizeAmount(p?.amount) ? addresses : []) {
    const up = a.toUpperCase();
    if (!StrKey.isValidEd25519PublicKey(up) && !StrKey.isValidMed25519PublicKey(up)) continue;
    try {
      const route = routingFingerprint({
        network: String(p?.network || ''),
        row: { source: p?.account, assetKey: p?.assetKey, amount: p?.amount, memoType, memoVal: p?.memoVal },
        destination: up,
      });
      if (route) routes.add(route);
    } catch { /* kein Routing-Schluessel */ }
  }
  return {
    network: String(p?.network || ''),
    account: String(p?.account || ''),
    assetKey: String(p?.assetKey || 'XLM'),
    amount: normalizeAmount(p?.amount) || `raw:${String(p?.amount || '').trim()}`,
    memo: JSON.stringify(canonicalMemo(memoType, p?.memoVal)),
    dests: [...new Set(addresses.map(normAddress).filter(Boolean))],
    routes: [...routes],
  };
}

function sameIdentity(a, b) {
  if (a.network !== b.network || a.account !== b.account || a.assetKey !== b.assetKey) return false;
  if (a.amount === b.amount && a.memo === b.memo && a.dests.some((d) => b.dests.includes(d))) return true;
  return a.routes.some((r) => b.routes.includes(r));
}

// Jedes Feld, das im Vermerk landet oder ihn bestimmt (F5R-4): Die Liste ueberlebt das Sperren.
const carriesSecret = (p) => ['dest', 'resolvedDest', 'federationAccount', 'amount', 'memoVal'].some((f) => isSecretValue(p?.[f]));
// Review SGF-11: dieselbe Regel wie Anlage und Navigation (utils/multisig/jobId.js).
const cleanJobId = (v) => parseJobId(v);
const lowerHash = (v) => String(v || '').toLowerCase();

// Ersetzt ein neuer Vermerk einen alten derselben Zahlung? Vorbereitet ersetzt nur vorbereitet.
// Gesendet: Erfolg ersetzt jeden gesendeten Vermerk; ein unklarer ersetzt nur unklare oder den
// mit demselben Hash, nie einen Erfolg mit anderem Hash (F5R-1, sonst ginge der Hinweis auf eine
// wirklich gesendete Zahlung nach "nicht ausgefuehrt" verloren).
function replaces(next, old) {
  if (kindOf(next.status) !== kindOf(old.status)) return false;
  if (kindOf(next.status) === 'prepared' || next.status === 'success') return true;
  return old.status === 'ambiguous' || (!!next.hash && lowerHash(old.hash) === lowerHash(next.hash));
}

// Hoechstens SENT_MAX Vermerke je Art (F5R-3): Job und XDR verdraengen keine gesendeten.
function capPerKind(list) {
  const count = { sent: 0, prepared: 0 };
  return list.filter((e) => {
    const k = kindOf(e.status);
    count[k] += 1;
    return count[k] <= SENT_MAX;
  });
}

// status: 'success' | 'ambiguous' | 'job' | 'xdr'. Ein unklarer Vermerk folgt der Sperre pro Konto
// (utils/submitGuard/accountSendGuard.js): Nach der Klaerung ueber Horizon wird er auf
// success gesetzt (angewendet) oder entfernt (nicht ausgefuehrt). job/xdr: als Multisig-Job
// angelegt bzw. als XDR exportiert (F5), nur Hinweis.
export function recordSentPayment(payment, { hash = '', status = 'success', at = Date.now(), jobId = '' } = {}) {
  if (carriesSecret(payment)) return;
  const id = identityOf(payment);
  const next = { ...id, hash: String(hash || ''), status, at, jobId: cleanJobId(jobId) };
  const rest = [];
  const dests = new Set(id.dests);
  const routes = new Set(id.routes);
  for (const e of sentPayments) {
    if (replaces(next, e) && sameIdentity(e, id)) {
      // Ziele und Routing des ersetzten Vermerks uebernehmen (F5R-2): Die Identitaet ist nicht
      // transitiv, sonst fehlte z.B. der Federation-Name, solange er nicht aufgeloest ist.
      e.dests.forEach((d) => dests.add(d));
      e.routes.forEach((r) => routes.add(r));
    } else {
      rest.push(e);
    }
  }
  sentPayments = capPerKind([{ ...next, dests: [...dests], routes: [...routes] }, ...rest]);
}

// Letzter Vermerk zu dieser Zahlung von diesem Konto in diesem Netz, sonst null. Gesendet
// (auch unklar) geht vor vorbereitet (Job, XDR).
export function findSentPayment(payment, now = Date.now()) {
  const id = identityOf(payment);
  const hits = sentPayments.filter((e) => now - e.at < SENT_WINDOW_MS && sameIdentity(e, id));
  return hits.find((e) => kindOf(e.status) === 'sent') || hits[0] || null;
}

// Unklaren Vermerk entfernen (laut Horizon nicht ausgefuehrt). Mit hash nur den Vermerk mit genau
// diesem Hash (oder ohne Hash). Erfolge, Job und XDR bleiben immer (F5R-1).
export function forgetSentPayment(payment, hash = '') {
  const id = identityOf(payment);
  const want = lowerHash(hash);
  sentPayments = sentPayments.filter((e) => e.status !== 'ambiguous' || !sameIdentity(e, id)
    || (want && e.hash && lowerHash(e.hash) !== want));
}

/**
 * Unklare Vermerke von Konto und Netz mit einem dieser Hashes nach einer Klaerung (auch in
 * einem anderen Tab) angleichen: status 'success' -> gesendet (mit successHash), sonst
 * entfernen. Liefert, ob sich etwas geaendert hat.
 */
export function settleSentPaymentsByHash({ network, account, hashes, status, successHash = '' }) {
  const want = new Set((hashes || []).filter(Boolean).map((h) => String(h).toLowerCase()));
  if (!want.size) return false;
  let changed = false;
  const next = [];
  for (const e of sentPayments) {
    const match = e.status === 'ambiguous' && e.network === String(network || '') && e.account === String(account || '')
      && want.has(String(e.hash || '').toLowerCase());
    if (!match) { next.push(e); continue; }
    changed = true;
    if (status === 'success') next.push({ ...e, status: 'success', hash: successHash || e.hash });
  }
  sentPayments = next;
  return changed;
}
