// Datenschutz: Wer hier Empfaenger oder uebermittelte Daten aendert, prueft die Abschnitte Direkte Abfragen aus
// Ihrem Browser und Abfragen durch den Server dieser Anwendung in frontend/src/locales/de/legal.json (Review XD-29).
// SEP-2 federation lookups done server-side (Backlog P1.2).
//
// Why on the backend: forward resolution (name*domain -> account) and the
// reverse lookup (account -> name via its home_domain) both need
// stellar.toml and a FEDERATION_SERVER of *arbitrary* domains. Doing that in
// the browser would force connect-src to allow every https: host, which
// would void the CSP's protection against data exfiltration. Here the
// requests go through the same SSRF-safe connect path as the trading TOML
// checks (services/tradeService.js), with https only, no redirects, a
// timeout and a size cap per request.
//
// PHP twin: api/federationService.php + api/federation.php. Both are covered
// by the same cases in test/federationService.test.js and
// test/federationService.test.php - keep them in step.
//
// Reverse lookup rules (a federation server can claim any name it likes, so
// the result is only ever shown as "name according to <domain>"):
// 1. home_domain comes from Horizon, never from the client.
// 2. stellar.toml only via https from exactly that domain, FEDERATION_SERVER
//    only https.
// 3. The returned stellar_address must be name*domain with domain equal to
//    the home_domain (case-insensitive).
// 4. Cross-check: the name is resolved forward again (type=name on that
//    same domain's FEDERATION_SERVER) and must yield exactly the same
//    account_id.
// Any failed step means "no result" - never an error the UI has to show.
// F-7: dieselbe Stelle wie tradeService.js (Adresspruefung binaer, DNS-Pinning, Groessenlimit).
const { assertSafeScheme, readBytesWithLimit, readTextWithLimit, ssrfSafeAgent } = require('./ssrfGuard.js');
const { asciiTrim, isClassicAccount, isContractAddress } = require('./addressKind.js');
const { trimSpaceTab } = require('./edgeTrim.js');

const FEDERATION_FETCH_TIMEOUT_MS = 5000;
const MAX_TOML_BYTES = 256 * 1024;
const MAX_FEDERATION_RESPONSE_BYTES = 64 * 1024;
// SFZ-11: PHP json_decode mit Standardtiefe 512 nimmt hoechstens 511 ineinander verschachtelte Objekte bzw. Arrays an
// (die Antwort selbst zaehlt mit, per Probe mit PHP 8.4 bestimmt). Node lehnt ab derselben Ebene ab.
const MAX_FEDERATION_JSON_NESTING = 511;
// SFZ-11: Die Federation-Antwort wird strikt als UTF-8 dekodiert, wie PHP json_decode (JSON_ERROR_UTF8). Ungueltige
// Bytes (z. B. ED A0 80) ergeben einen Fehler statt U+FFFD; ein tatsaechlich uebertragenes U+FFFD bleibt gueltig.
// ignoreBOM: Ein BOM bleibt im Text und laesst JSON.parse scheitern wie json_decode (sonst entfernte TextDecoder es still).
const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const MAX_ADDRESS_LENGTH = 256;
const MAX_NAME_LENGTH = 128;
const MAX_HOME_DOMAIN_LENGTH = 32; // Stellar protocol limit for home_domain
const MAX_FEDERATION_SERVER_URL_LENGTH = 512;
// Lowercase DNS hostname with at least one dot and an alphabetic TLD - no IP
// literals, no ports, no trailing dot. Identical pattern in PHP.
const HOSTNAME_RE = /^(?=.{1,253}$)(?:(?!-)[a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$/;
// Name part of name*domain: printable ASCII only, without '*' and '>'.
// ASCII-only on purpose: Unicode lookalikes (fullwidth asterisk, bidi
// overrides, zero-width characters, homoglyphs) could otherwise make a
// reverse-lookup name *look* like it belongs to another domain. It also
// keeps Node and PHP byte-for-byte identical (length, case folding).
const NAME_RE = /^[\x21-\x29\x2b-\x3d\x3f-\x7e]+$/;
const PRINTABLE_ASCII_RE = /^[\x21-\x7e]+$/;

// asciiTrim: gleiche Zeichen wie trim() in PHP, Regel in services/addressKind.js.
const MEMO_TYPES = new Set(['text', 'id', 'hash']);
// Sent on every outbound federation request. An incoming /api/federation
// request carrying it came from a backend (ours or a twin) and is refused,
// so a stellar.toml pointing FEDERATION_SERVER at /api/federation can't make
// the backend call itself in a loop (each level holding a worker).
const HOP_HEADER = 'x-skm-federation-hop';
const UINT64_MAX = 18446744073709551615n;

class FederationError extends Error {
  constructor(code) {
    super(`federation.${code}`);
    this.name = 'FederationError';
    this.code = code; // invalidInput | notFound | unavailable
  }
}

function normalizeDomain(raw, maxLength = 253) {
  if (typeof raw !== 'string') return null;
  const trimmed = asciiTrim(raw);
  // ASCII check before lowercasing (JS would fold e.g. the Kelvin sign to 'k').
  if (!PRINTABLE_ASCII_RE.test(trimmed)) return null;
  const domain = trimmed.toLowerCase();
  if (domain.length > maxLength || !HOSTNAME_RE.test(domain)) return null;
  return domain;
}

/** Splits name*domain; null if it isn't a well-formed stellar address. */
function parseStellarAddress(raw) {
  if (typeof raw !== 'string') return null;
  const value = asciiTrim(raw);
  if (!value || value.length > MAX_ADDRESS_LENGTH || !PRINTABLE_ASCII_RE.test(value)) return null;
  const star = value.indexOf('*');
  if (star <= 0 || star !== value.lastIndexOf('*')) return null;
  const name = value.slice(0, star);
  const domain = normalizeDomain(value.slice(star + 1));
  if (!domain || name.length > MAX_NAME_LENGTH || !NAME_RE.test(name)) return null;
  return { name, domain, address: `${name}*${domain}` };
}

function tomlUrlFor(domain) {
  return `https://${domain}/.well-known/stellar.toml`;
}

/**
 * Top-level FEDERATION_SERVER = "..." (or '...') before the first [table].
 * Deliberately a small line parser rather than a full TOML parser, so the
 * PHP twin can apply exactly the same rules.
 */
// SGC-17: gleiche Regel wie federation_looks_like_html in PHP. Genau ein BOM am Anfang faellt weg, danach zaehlen nur
// Leerzeichen, Tab, CR und LF, dann <!doctype oder <html (nur ASCII ohne Gross-/Kleinschreibung). Vorher war \s hier
// Unicode-Leerraum (NBSP, U+2003, FF, ein zweites BOM), in PHP nur ASCII, und Node und PHP lasen dieselbe Datei
// verschieden. Immer mit dem Rohtext aufrufen, nie mit einem schon vom BOM befreiten Text (sonst faellt ein zweites weg).
function looksLikeHtml(tomlText) {
  return /^[ \t\r\n]*<(?:!doctype|html)/i.test(String(tomlText ?? '').replace(/^\uFEFF/, ''));
}

function extractFederationServer(tomlText) {
  if (looksLikeHtml(tomlText)) return null;
  const text = String(tomlText ?? '').replace(/^\uFEFF/, '');
  let seenKey = false;
  for (const rawLine of text.split(/\r?\n/)) {
    // SGB-1: am Rand nur Leerzeichen und Tab (TOML-Leerraum), gleich in PHP. Kein trim(): das entfernt Unicode-
    // Leerraum (NBSP, FF, U+2003), PHP trim() dagegen NUL, und beide Backends waehlten verschiedene Zeilen. Jedes
    // andere Zeichen vor dem Schluessel macht die Zeile unlesbar (uebersprungen).
    // SGC-18: linear (trimSpaceTab) statt /^[ \t]+|[ \t]+$/g, das bei langer innerer Leerstelle quadratisch lief.
    const line = trimSpaceTab(rawLine);
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('[')) break;
    // [ \t] statt \s (in JS Unicode), Kommentar bis zum Zeilenende mit [\s\S] statt . (passt in JS nicht auf CR
    // und U+2028, in PHP schon).
    const m = line.match(/^FEDERATION_SERVER[ \t]*=[ \t]*(?:"([^"\\]*)"|'([^']*)')[ \t]*(?:#[\s\S]*)?$/);
    if (m) return m[1] ?? m[2];
    // Schluessel vorhanden, Rest unlesbar (auch FEDERATION_SERVER<NBSP>=): Eintrag ungueltig, nicht "keiner".
    if (/^FEDERATION_SERVER(?![A-Za-z0-9_-])/.test(line)) seenKey = true;
  }
  // '' = Eintrag vorhanden, aber nicht lesbar (wird als ungueltig abgewiesen); null = kein Eintrag.
  return seenKey ? '' : null;
}

/**
 * https on port 443 only, printable ASCII (no IDN), no credentials, no query
 * string, no fragment, hostname (not IP) host. Rejecting an existing query
 * keeps Node and PHP from building different request URLs, and port 443
 * keeps the backend from being steered at arbitrary public ports.
 */
function validateFederationServerUrl(raw) {
  if (typeof raw !== 'string') return null;
  const value = asciiTrim(raw);
  if (!value || value.length > MAX_FEDERATION_SERVER_URL_LENGTH || !PRINTABLE_ASCII_RE.test(value)) return null;
  if (/[?#\\]/.test(value)) return null;
  // Any explicit port (even :443, which URL would normalize away) or
  // credentials ('@') in the authority is refused - same as PHP's parse_url check.
  if (/^https:\/\/[^/]*[:@]/i.test(value)) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port !== '') return null;
  if (!normalizeDomain(url.hostname)) return null;
  // The validated raw value, not url.toString(): WHATWG normalisation (dot
  // segments, percent-encoding) would make Node request a different URL than PHP.
  return value;
}

/**
 * SSRF-safe GET: https only, no redirects (a 3xx is a failure, same as the
 * Stellar SDK's own stellar.toml resolver), timeout, size cap.
 */
async function safeFetchText(url, { accept, maxBytes, bytes = false }) {
  const parsed = assertSafeScheme(url);
  if (parsed.protocol !== 'https:') throw new Error('ssrf.blocked:scheme');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FEDERATION_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(parsed.toString(), {
      headers: { accept, [HOP_HEADER]: '1' },
      signal: controller.signal,
      redirect: 'manual',
      dispatcher: ssrfSafeAgent,
    });
    if (response.status >= 300 && response.status < 400) throw new Error('federation.redirectNotAllowed');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    // bytes: die groessenbegrenzten Rohbytes (Federation-Antwort, strikt dekodiert in queryFederationServer).
    // Sonst Text wie bisher (stellar.toml): FEDERATION_SERVER muss druckbares ASCII sein, ersetzte Bytes aendern dort
    // das Ergebnis gegenueber PHP nicht.
    return bytes ? await readBytesWithLimit(response, maxBytes) : await readTextWithLimit(response, maxBytes);
  } finally {
    clearTimeout(timer);
  }
}

async function loadFederationServer(domain, fetchText) {
  let tomlText;
  try {
    tomlText = await fetchText(tomlUrlFor(domain), { accept: 'text/plain, application/toml, */*', maxBytes: MAX_TOML_BYTES });
  } catch (error) {
    throw new FederationError(/^HTTP 404$/.test(String(error?.message)) ? 'notFound' : 'unavailable');
  }
  const raw = extractFederationServer(tomlText);
  // Lesbare stellar.toml ohne FEDERATION_SERVER: eigener Code, damit die UI sagen kann, dass die
  // Domain keine Foederationsadressen anbietet (28.11.). HTML statt toml und ungueltige Werte
  // bleiben notFound.
  if (raw == null) throw new FederationError(looksLikeHtml(tomlText) ? 'notFound' : 'noFederationServer');
  const server = validateFederationServerUrl(raw);
  if (!server) throw new FederationError('notFound');
  return server;
}

async function queryFederationServer(serverUrl, q, type, fetchText) {
  const url = new URL(serverUrl);
  url.searchParams.set('q', q);
  url.searchParams.set('type', type);
  let raw;
  try {
    raw = await fetchText(url.toString(), { accept: 'application/json', maxBytes: MAX_FEDERATION_RESPONSE_BYTES, bytes: true });
  } catch (error) {
    throw new FederationError(/^HTTP 404$/.test(String(error?.message)) ? 'notFound' : 'unavailable');
  }
  // SFZ-11: Bytes strikt als UTF-8 (siehe strictUtf8). Ein eingeschleuster fetchText darf weiter Text liefern.
  let text;
  if (typeof raw === 'string') {
    text = raw;
  } else {
    try {
      text = strictUtf8.decode(raw ?? new Uint8Array(0));
    } catch {
      throw new FederationError('unavailable');
    }
  }
  // Einzelnes Surrogat (z. B. \ud800) irgendwo im Text der Antwort: PHP json_decode lehnt das ganze Dokument ab
  // (JSON_ERROR_UTF16), Node gleich (Review SFX-9). Geprueft wird der Rohtext vor JSON.parse, in jeder Tiefe und
  // auch in doppelten Feldnamen, deren erster Wert beim Parsen verloren ginge (Review SFY-10). Im selben Durchlauf die
  // Verschachtelung: tiefer als json_decode erlaubt ergibt dasselbe wie in PHP (SFZ-11).
  // Ebenso ein Objektschluessel mit fuehrendem U+0000 (SGA-14).
  const inspected = inspectJsonText(text);
  if (inspected.loneSurrogate || inspected.nulKey || inspected.maxNesting > MAX_FEDERATION_JSON_NESTING) {
    throw new FederationError('unavailable');
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new FederationError('unavailable');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new FederationError('unavailable');
  return data;
}

// Ein Durchlauf ueber den JSON-Text: in Zeichenketten jedes \uXXXX und jedes rohe UTF-16-Zeichen. Ein hohes Surrogat
// muss direkt von einem tiefen gefolgt sein (als Escape oder roh), ein tiefes nie allein stehen. Ausserhalb von
// Zeichenketten zaehlt der Durchlauf die Verschachtelung ({ und [ auf, } und ] ab). Ungueltiges JSON scheitert danach
// ohnehin an JSON.parse; fuer gueltiges JSON ist maxNesting genau die Ebene, die json_decode zaehlt.
// SGA-14: Der Durchlauf kennt ausserdem die offenen Container und weiss so, welche Zeichenkette ein Objektschluessel
// ist (nach { und nach , in einem Objekt). Beginnt ein Schluessel mit U+0000 (roh oder als \u0000), ist nulKey true:
// PHP json_decode als Objekt lehnt das ganze Dokument ab (The decoded property name is invalid), auf jeder Ebene und
// auch fuer doppelte Schluessel, deren erster Wert beim Parsen verloren ginge. NUL im Wert oder spaeter im Schluessel
// bleibt erlaubt, wie in PHP.
function inspectJsonText(text) {
  const isHigh = (c) => c >= 0xd800 && c <= 0xdbff;
  const isLow = (c) => c >= 0xdc00 && c <= 0xdfff;
  const escapeAt = (i) => (text[i] === '\\' && text[i + 1] === 'u' && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))
    ? parseInt(text.slice(i + 2, i + 6), 16) : null);
  let inString = false;
  let depth = 0;
  let maxNesting = 0;
  const containers = [];
  let expectKey = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (!inString) {
      if (ch === '"') {
        inString = true;
        if (expectKey && (text.charCodeAt(i + 1) === 0 || escapeAt(i + 1) === 0)) {
          return { loneSurrogate: false, nulKey: true, maxNesting };
        }
        expectKey = false;
      } else if (ch === '{' || ch === '[') {
        depth += 1;
        if (depth > maxNesting) maxNesting = depth;
        containers.push(ch);
        expectKey = ch === '{';
      } else if (ch === '}' || ch === ']') {
        depth -= 1;
        containers.pop();
        expectKey = false;
      } else if (ch === ',') {
        expectKey = containers[containers.length - 1] === '{';
      } else if (ch === ':') {
        expectKey = false;
      }
      continue;
    }
    if (ch === '"') { inString = false; continue; }
    let code;
    let width;
    if (ch === '\\') {
      code = escapeAt(i);
      if (code === null) { i += 1; continue; }
      width = 6;
    } else {
      code = text.charCodeAt(i);
      width = 1;
    }
    if (isLow(code)) return { loneSurrogate: true, nulKey: false, maxNesting };
    if (isHigh(code)) {
      const j = i + width;
      const next = text[j] === '\\' ? escapeAt(j) : text.charCodeAt(j);
      if (next === null || !isLow(next)) return { loneSurrogate: true, nulKey: false, maxNesting };
      i = j + (text[j] === '\\' ? 6 : 1) - 1;
      continue;
    }
    i += width - 1;
  }
  return { loneSurrogate: false, nulKey: false, maxNesting };
}

// C... und W... (SEP-23 muxed contract, Protocol 30 / CAP-84) per SDK, inkl. Checksumme.
// Regel in services/addressKind.js; gleiche Regel in api/federationService.php.
function isContractAddressId(id) {
  return isContractAddress(id);
}

function isValidMemo(type, memo) {
  if (typeof memo !== 'string' || !memo) return false;
  if (type === 'text') return Buffer.byteLength(memo, 'utf8') <= 28;
  if (type === 'id') return /^\d{1,20}$/.test(memo) && BigInt(memo) <= UINT64_MAX;
  if (type === 'hash') return /^[A-Za-z0-9+/]{43}=$/.test(memo) && Buffer.from(memo, 'base64').length === 32;
  return false;
}

/**
 * Validates a type=name answer. A malformed memo rejects the whole record:
 * silently dropping it could send funds to an exchange without its memo.
 */
function validateNameRecord(data) {
  const accountId = data?.account_id;
  if (typeof accountId !== 'string' || !isClassicAccount(accountId)) return null;
  const record = { account_id: accountId };
  const hasType = data.memo_type !== undefined && data.memo_type !== null && data.memo_type !== '';
  const hasMemo = data.memo !== undefined && data.memo !== null && data.memo !== '';
  if (!hasType && !hasMemo) return record;
  if (!hasType || !hasMemo || !MEMO_TYPES.has(data.memo_type)) return null;
  const memo = data.memo_type === 'id' && Number.isSafeInteger(data.memo) && data.memo >= 0 ? String(data.memo) : data.memo;
  if (!isValidMemo(data.memo_type, memo)) return null;
  record.memo_type = data.memo_type;
  record.memo = memo;
  return record;
}

/** Forward resolution name*domain -> account. Throws FederationError. */
async function resolveFederationName(rawAddress, { fetchText = safeFetchText } = {}) {
  const parsed = parseStellarAddress(rawAddress);
  if (!parsed) throw new FederationError('invalidInput');
  const server = await loadFederationServer(parsed.domain, fetchText);
  const data = await queryFederationServer(server, parsed.address, 'name', fetchText);
  // C-/W-Adressen (Contract, muxed Contract seit Protocol 30 / CAP-84) sind fuer klassische
  // Zahlungen kein gueltiges Ziel; eigener Code, damit die UI das klar sagen kann.
  if (isContractAddressId(data?.account_id)) throw new FederationError('contractAddress');
  const record = validateNameRecord(data);
  if (!record) throw new FederationError('unavailable');
  return { stellar_address: parsed.address, ...record };
}

/**
 * Reverse lookup account -> name, see the rules at the top of this file.
 * Returns { found: true, stellar_address, domain } or { found: false };
 * throws only for invalid input.
 */
async function reverseFederationLookup(accountId, { loadHomeDomain, fetchText = safeFetchText }) {
  const id = typeof accountId === 'string' ? asciiTrim(accountId) : '';
  if (!isClassicAccount(id)) throw new FederationError('invalidInput');
  const none = { found: false };
  try {
    const homeDomain = normalizeDomain(await loadHomeDomain(id), MAX_HOME_DOMAIN_LENGTH);
    if (!homeDomain) return none;
    const server = await loadFederationServer(homeDomain, fetchText);

    const reverse = await queryFederationServer(server, id, 'id', fetchText);
    if (reverse.account_id !== undefined && reverse.account_id !== id) return none;
    const parsed = parseStellarAddress(reverse.stellar_address);
    if (!parsed || parsed.domain !== homeDomain) return none;

    // Cross-check: forward resolution of the claimed name must point back
    // to exactly this account. Same domain, so the same FEDERATION_SERVER.
    const forward = validateNameRecord(await queryFederationServer(server, parsed.address, 'name', fetchText));
    if (!forward || forward.account_id !== id) return none;

    return { found: true, stellar_address: parsed.address, domain: homeDomain };
  } catch {
    return none;
  }
}

const STATUS_BY_CODE = { invalidInput: 400, notFound: 404, noFederationServer: 404, contractAddress: 422, loopDetected: 508, unavailable: 502 };

/**
 * Framework-free request handler, shared by server.js and the tests.
 * query: { type: 'name'|'id', q, network }.
 */
async function handleFederationRequest(query, { loadHomeDomain, fetchText = safeFetchText, incomingHop = false } = {}) {
  if (incomingHop) {
    return { status: STATUS_BY_CODE.loopDetected, body: { ok: false, error: 'federation.loopDetected' } };
  }
  // Strings only (an Express query can also be an array/object) - same as PHP.
  const type = typeof query?.type === 'string' ? query.type : '';
  const q = typeof query?.q === 'string' ? query.q : '';
  try {
    if (type === 'name') {
      return { status: 200, body: { ok: true, ...(await resolveFederationName(q, { fetchText })) } };
    }
    if (type === 'id') {
      return { status: 200, body: { ok: true, ...(await reverseFederationLookup(q, { loadHomeDomain, fetchText })) } };
    }
    throw new FederationError('invalidInput');
  } catch (error) {
    const code = error instanceof FederationError ? error.code : 'unavailable';
    return { status: STATUS_BY_CODE[code] || 502, body: { ok: false, error: `federation.${code}` } };
  }
}

module.exports = {
  FederationError,
  HOSTNAME_RE,
  HOP_HEADER,
  FEDERATION_FETCH_TIMEOUT_MS,
  MAX_TOML_BYTES,
  MAX_FEDERATION_RESPONSE_BYTES,
  normalizeDomain,
  isContractAddressId,
  parseStellarAddress,
  extractFederationServer,
  looksLikeHtml,
  loadFederationServer,
  validateFederationServerUrl,
  validateNameRecord,
  safeFetchText,
  resolveFederationName,
  reverseFederationLookup,
  handleFederationRequest,
};
