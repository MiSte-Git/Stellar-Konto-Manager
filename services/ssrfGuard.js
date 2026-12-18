// SSRF-Schutz fuer serverseitige Abrufe an Ziele, die ein Client bestimmen kann (stellar.toml einer
// home_domain, Federation). Eine Stelle fuer tradeService.js und federationService.js, Gegenstueck zu
// api/ssrfGuard.php. Gemeinsame Faelle in test/assets/ssrf-addresses.json.
//
// F-7: Adressen werden binaer geprueft (net.isIP und die 4 bzw. 16 Bytes), nicht per Text. Vorher erkannte
// die Textpruefung ::ffff:7f00:1 (so normalisiert new URL ::ffff:127.0.0.1) nicht als Loopback.
// IPv4-mapped (::ffff:0:0/96) und IPv4-compatible (::/96 ausser :: und ::1) gelten wie ihre IPv4-Adresse.
// Weitere IPv6-Formen mit eingebetteter IPv4 sind ganz gesperrt: NAT64 (64:ff9b::/96, 64:ff9b:1::/48), SIIT
// (::ffff:0:0:0/96), 6to4 (2002::/16) und Teredo (2001::/32). Ein Relay oder Uebersetzer koennte sonst eine
// interne IPv4-Adresse erreichen, und eine Einzelpruefung der eingebetteten Adresse lohnt sich fuer diese
// seltenen Formen nicht. Das Dokumentationsnetz 2001:db8::/32 bleibt wie die IPv4-Dokunetze erlaubt.
const dns = require('dns');
const net = require('net');
const { domainToASCII } = require('url');
const undici = require('undici');

const { Agent } = undici;

// Das globale fetch von Node bringt eine eigene, je nach Node-Version aeltere undici mit. Node 22 (undici 6)
// lehnt einen Agent aus undici 8 als dispatcher ab (UND_ERR_INVALID_ARG, invalid onRequestStart method), jeder
// Abruf ueber ssrfSafeAgent endet dann als connectionError. Deshalb fetch, Request, Response und Headers aus
// derselben undici wie der Agent global setzen, einmal beim Laden dieses Moduls (vor jedem Abruf ueber
// ssrfSafeAgent). Unabhaengig von der Node-Version; Tests ersetzen global.fetch danach wie bisher.
undici.install();

// IPv4: gesperrt sind Netze, die nicht oeffentlich routbar sind oder auf den Server selbst zeigen.
// Dokumentationsnetze (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24) bleiben erlaubt, sie sind nicht routbar.
function isBlockedIPv4Bytes([a, b, c]) {
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && (b & 0xc0) === 64) return true; // 100.64.0.0/10 (Carrier-Grade NAT)
  if (a === 127) return true; // 127.0.0.0/8 (Loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (Link-Local, Cloud-Metadaten)
  if (a === 172 && (b & 0xf0) === 16) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b & 0xfe) === 18) return true; // 198.18.0.0/15 (Benchmark)
  if (a >= 224) return true; // 224.0.0.0/4 Multicast, 240.0.0.0/4 reserviert, Broadcast
  return false;
}

// 16 Bytes einer IPv6-Adresse. s ist schon von net.isIP als IPv6 erkannt (ohne Zonen-Index).
function ipv6Bytes(s) {
  let text = s.toLowerCase();
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    const [a, b, c, d] = tail.split('.').map(Number);
    text = `${text.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [left, right] = text.split('::');
  const leftGroups = left ? left.split(':') : [];
  const rightGroups = right !== undefined && right !== '' ? right.split(':') : [];
  const fill = right !== undefined ? new Array(8 - leftGroups.length - rightGroups.length).fill('0') : [];
  const groups = [...leftGroups, ...fill, ...rightGroups];
  const bytes = new Uint8Array(16);
  groups.forEach((g, i) => {
    const v = parseInt(g, 16);
    bytes[i * 2] = v >> 8;
    bytes[i * 2 + 1] = v & 0xff;
  });
  return bytes;
}

/**
 * Bytes einer IP-Adresse (4 oder 16), null wenn es keine gueltige Adresse ist. Ein Zonen-Index (fe80::1%eth0)
 * wird abgeschnitten.
 */
function ipToBytes(ip) {
  let s = String(ip ?? '').trim();
  const zone = s.indexOf('%');
  if (zone !== -1) s = s.slice(0, zone);
  const family = net.isIP(s);
  if (family === 4) return Uint8Array.from(s.split('.').map(Number));
  if (family === 6) return ipv6Bytes(s);
  return null;
}

/** Ist die Adresse als Ziel gesperrt? Keine gueltige Adresse: gesperrt (fail closed). */
function isBlockedAddress(ip) {
  const b = ipToBytes(ip);
  if (!b) return true;
  if (b.length === 4) return isBlockedIPv4Bytes(b);
  const zeroUpTo = (n) => b.subarray(0, n).every((x) => x === 0);
  // ::ffff:0:0/96 (IPv4-mapped): wie die IPv4-Adresse.
  if (zeroUpTo(10) && b[10] === 0xff && b[11] === 0xff) return isBlockedIPv4Bytes(b.subarray(12));
  // ::/96: :: und ::1 gesperrt, sonst IPv4-compatible wie die IPv4-Adresse.
  if (zeroUpTo(12)) {
    if (b[12] === 0 && b[13] === 0 && b[14] === 0 && b[15] <= 1) return true;
    return isBlockedIPv4Bytes(b.subarray(12));
  }
  // ::ffff:0:0:0/96 (SIIT, RFC 6145): ganz gesperrt.
  if (zeroUpTo(8) && b[8] === 0xff && b[9] === 0xff && b[10] === 0 && b[11] === 0) return true;
  // 64:ff9b::/96 (NAT64, RFC 6052) und 64:ff9b:1::/48 (lokales NAT64, RFC 8215): ganz gesperrt.
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) {
    if (b.subarray(4, 12).every((x) => x === 0)) return true;
    if (b[4] === 0x00 && b[5] === 0x01) return true;
  }
  if (b[0] === 0x20 && b[1] === 0x02) return true; // 2002::/16 (6to4)
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return true; // 2001::/32 (Teredo)
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return true; // fe80::/10 Link-Local
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) return true; // fec0::/10 Site-Local (veraltet)
  if ((b[0] & 0xfe) === 0xfc) return true; // fc00::/7 Unique-Local
  if (b[0] === 0xff) return true; // ff00::/8 Multicast
  return false;
}

// Validates scheme, and - only for the literal-IP-host case explained below
// - the address itself. Everything else (hostname-based targets) is checked
// inside ssrfSafeLookup() below, at the exact moment a connection is made.
function assertSafeScheme(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('ssrf.blocked:invalidUrl');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('ssrf.blocked:scheme');
  }
  // If the URL's host is already a literal IP address (e.g. a home_domain of
  // "127.0.0.1" or "169.254.169.254"), Node/undici's networking stack skips
  // DNS resolution entirely for it - net.isIP() short-circuits before a
  // custom connect.lookup is ever invoked, so ssrfSafeLookup() would never
  // run for this case at all. Check it here instead. new URL hat Hex- und
  // Dezimalschreibweisen (0x7f.1, 2130706433, ::ffff:127.0.0.1) schon normalisiert.
  const bareHost = parsed.hostname.replace(/^\[/, '').replace(/\]$/, '');
  if (net.isIP(bareHost) && isBlockedAddress(bareHost)) {
    throw new Error('ssrf.blocked:privateAddress');
  }
  return parsed;
}

// HD-11: Aufloesung mit harter Frist, gleiche Regeln wie api/dnsResolve.php und resolve_safe_host. A und AAAA
// parallel ueber c-ares (dns.promises.Resolver, kein /etc/hosts, keine search-Liste), gemeinsame Frist
// DNS_TIMEOUT_MS fuer beide; ein eigener Timer bricht ab (resolver.cancel), falls c-ares mit mehreren
// Nameservern laenger braucht. Bricht das Gesamtlimit des Abrufs vorher ab, meldet fetch schon AbortError
// (timeout), der Lookup endet spaetestens mit diesem Timer. Gemeinsame Faelle: test/assets/dns-responses.json.
const DNS_TIMEOUT_MS = 2000;
const DNS_LABEL = /^[A-Za-z0-9_-]{1,63}$/;

// Punycode nach RFC 3492 (nur fuer die Pruefung von xn--Labels, keine Abhaengigkeit). Review Node 24 (17.12.2026):
// Der URL-Parser von Node 24 (ada 4) laesst ungueltiges Punycode wie xn--zz durch, Node 22 (ada 2) nicht. PHP prueft
// xn--Labels selbst ueber ICU (Review IDN-4); Node prueft sie deshalb hier selbst, unabhaengig von der Node-Version.
const PUNY = { base: 36, tMin: 1, tMax: 26, skew: 38, damp: 700, bias: 72, n: 128, maxInt: 0x7fffffff };
function punyAdapt(delta, numPoints, first) {
  let d = first ? Math.floor(delta / PUNY.damp) : Math.floor(delta / 2);
  d += Math.floor(d / numPoints);
  let k = 0;
  while (d > Math.floor(((PUNY.base - PUNY.tMin) * PUNY.tMax) / 2)) {
    d = Math.floor(d / (PUNY.base - PUNY.tMin));
    k += PUNY.base;
  }
  return k + Math.floor(((PUNY.base - PUNY.tMin + 1) * d) / (d + PUNY.skew));
}
const punyThreshold = (k, bias) => (k <= bias ? PUNY.tMin : (k >= bias + PUNY.tMax ? PUNY.tMax : k - bias));
function punyDigit(code) {
  if (code >= 48 && code <= 57) return code - 22;
  if (code >= 97 && code <= 122) return code - 97;
  return -1;
}
const punyChar = (d) => String.fromCharCode(d < 26 ? 97 + d : 22 + d);
// Codepoints des Labels ohne xn-- (Kleinbuchstaben) oder null bei ungueltigem Punycode.
function punyDecode(input) {
  const out = [];
  const basic = Math.max(input.lastIndexOf('-'), 0);
  for (let j = 0; j < basic; j += 1) {
    const cp = input.charCodeAt(j);
    if (cp >= 0x80) return null;
    out.push(cp);
  }
  let n = PUNY.n;
  let i = 0;
  let bias = PUNY.bias;
  for (let idx = basic > 0 ? basic + 1 : 0; idx < input.length;) {
    const oldI = i;
    let w = 1;
    for (let k = PUNY.base; ; k += PUNY.base) {
      if (idx >= input.length) return null;
      const digit = punyDigit(input.charCodeAt(idx));
      idx += 1;
      if (digit < 0 || digit > Math.floor((PUNY.maxInt - i) / w)) return null;
      i += digit * w;
      const t = punyThreshold(k, bias);
      if (digit < t) break;
      if (w > Math.floor(PUNY.maxInt / (PUNY.base - t))) return null;
      w *= PUNY.base - t;
    }
    const len = out.length + 1;
    bias = punyAdapt(i - oldI, len, oldI === 0);
    if (Math.floor(i / len) > PUNY.maxInt - n) return null;
    n += Math.floor(i / len);
    i %= len;
    if (n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return null;
    out.splice(i, 0, n);
    i += 1;
  }
  return out;
}
function punyEncode(cps) {
  let n = PUNY.n;
  let delta = 0;
  let bias = PUNY.bias;
  let out = cps.filter((c) => c < 0x80).map((c) => String.fromCharCode(c)).join('');
  const b = out.length;
  let h = b;
  if (b > 0) out += '-';
  while (h < cps.length) {
    let m = 0x110000;
    for (const c of cps) if (c >= n && c < m) m = c;
    delta += (m - n) * (h + 1);
    n = m;
    for (const c of cps) {
      if (c < n) delta += 1;
      if (c === n) {
        let q = delta;
        for (let k = PUNY.base; ; k += PUNY.base) {
          const t = punyThreshold(k, bias);
          if (q < t) break;
          out += punyChar(t + ((q - t) % (PUNY.base - t)));
          q = Math.floor((q - t) / (PUNY.base - t));
        }
        out += punyChar(q);
        bias = punyAdapt(delta, h + 1, h === b);
        delta = 0;
        h += 1;
      }
    }
    delta += 1;
    n += 1;
  }
  return out;
}
// Pruefung des dekodierten Inhalts (Michael 17.12.2026, Entscheidung B; Abbildung SGG-11): Node 24 prueft xn--Labels im
// URL-Parser nicht mehr, und ohne ICU-Zugriff ist volles UTS 46 nicht moeglich. Abgelehnt wird, was UTS 46 sicher
// nicht als gueltiges Label zulaesst: nicht zugeordnete, Steuer-, Format- (ausser ZWNJ, ZWJ), Surrogat-, private und
// Leerzeichen; ein Kombinationszeichen am Anfang; ASCII ausser a-z, 0-9, _ und - (ohne STD3 wie PHP); Inhalt, den die
// UTS-46-Abbildung der Laufzeit veraendert (domainToASCII des Inhalts muss genau das Label ergeben). Vorher eine eigene
// Naeherung (NFC, NFKC und Kleinschreibung), die gueltige Labels verwarf, z. B. Cherokee (U+13A0 bleibt gross,
// Review SGG-11). Bidi- und Joiner-Regeln (CheckBidi, CheckJoiners) prueft Node nicht. Rest siehe docs/SECURITY.md (DF-6).
// eslint-disable-next-line no-misleading-character-class
const UTS46_DISALLOWED = /[\p{Cn}\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Z}]/u;
function isPlausibleIdnaLabel(text, label) {
  // ZWNJ und ZWJ (U+200C, U+200D) sind Formatzeichen, nach CheckJoiners aber im Kontext erlaubt (z. B. nach Virama).
  if (!text || UTS46_DISALLOWED.test(text.replace(/[\u200c\u200d]/g, '')) || /^\p{M}/u.test(text)) return false;
  if (/[\x00-\x7f]/.test(text.replace(/[a-z0-9_-]/g, ''))) return false;
  // Ein Punkt oder Trenner im Inhalt (auch U+3002 nach Abbildung) ergibt mehrere Labels und damit keinen Treffer.
  return domainToASCII(text) === label;
}

// Gueltiges xn--Label: dekodierbar, mindestens ein Zeichen ausserhalb ASCII, die Kodierung ergibt genau das Label, und
// der Inhalt besteht die Pruefung oben. label kommt kleingeschrieben aus queryNameFor.
function isValidPunycodeLabel(label) {
  const body = label.slice(4);
  if (!body) return false;
  const cps = punyDecode(body);
  if (!cps || !cps.some((c) => c >= 0x80) || punyEncode(cps) !== body) return false;
  return isPlausibleIdnaLabel(String.fromCodePoint(...cps), label);
}

// Name, der gefragt wird, gleiche Regel wie skm_dns_query_name: Kleinbuchstaben, genau ein abschliessender Punkt
// entfernt, Labels aus [A-Za-z0-9_-] mit 1 bis 63 Zeichen, Name hoechstens 253; sonst null (nicht aufloesbar).
// Ein xn--Label muss gueltiges Punycode sein (wie skm_ascii_host in PHP ueber ICU). Faelle names in
// test/assets/dns-responses.json.
function queryNameFor(host) {
  const name = String(host).replace(/\.$/, '').toLowerCase();
  if (!name.length || name.length > 253) return null;
  const labels = name.split('.');
  // Endet mit einer Zahl (dezimal oder 0x-hex): WHATWG wertet das als IPv4, kommt also nie als Name an; gleiche
  // Regel wie resolve_safe_host (Review IDN-2), hier nur zur Absicherung.
  if (/^([0-9]+|0x[0-9a-f]*)$/.test(labels[labels.length - 1])) return null;
  if (!labels.every((label) => DNS_LABEL.test(label))) return null;
  return labels.every((label) => !label.startsWith('xn--') || isValidPunycodeLabel(label)) ? name : null;
}

function dnsResultFromError(error) {
  const code = error?.code;
  if (code === 'ETIMEOUT') return { status: 'timeout' };
  if (code === 'ENOTFOUND') return { status: 'nxdomain' };
  if (code === 'ENODATA') return { status: 'ok', addresses: [] };
  return { status: 'error' };
}

// Ergebnis je Familie ({ status: ok|nxdomain|error|timeout, addresses }), hoechstens DNS_TIMEOUT_MS.
// Resolver bewusst ueber das Modul (dns.promises.Resolver), Tests ersetzen resolve4/resolve6 am Prototyp.
function resolveFamilies(name) {
  const resolver = new dns.promises.Resolver({ timeout: DNS_TIMEOUT_MS, tries: 1 });
  return new Promise((resolve) => {
    const results = { a: null, aaaa: null };
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!results.a) results.a = { status: 'timeout' };
      if (!results.aaaa) results.aaaa = { status: 'timeout' };
      try { resolver.cancel(); } catch { /* schon beendet */ }
      resolve(results);
    };
    const timer = setTimeout(finish, DNS_TIMEOUT_MS);
    const settle = (family) => [
      (addresses) => { if (!done) results[family] = { status: 'ok', addresses: Array.isArray(addresses) ? addresses.map(String) : [] }; },
      (error) => { if (!done) results[family] = dnsResultFromError(error); },
    ];
    const check = () => { if (results.a && results.aaaa) finish(); };
    Promise.resolve().then(() => resolver.resolve4(name)).then(...settle('a')).then(check);
    Promise.resolve().then(() => resolver.resolve6(name)).then(...settle('aaaa')).then(check);
  });
}

function dnsTimeoutError() {
  return Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
}

/**
 * Gesamtergebnis aus den Ergebnissen je Familie, gleiche Regel wie skm_dns_outcome in api/ssrfGuard.php:
 * Adressen aus A und AAAA (A zuerst); liefert eine Familie Adressen, gilt der Fehler der anderen nicht. Keine
 * Adresse: timeout (Error timeout, code ETIMEDOUT), wenn eine Abfrage abgelaufen ist, sonst
 * ssrf.blocked:dnsLookupFailed. Jede Adresse wird geprueft (ssrf.blocked:privateAddress).
 */
function dnsOutcome(results) {
  const addresses = [];
  let timedOut = false;
  for (const [family, number] of [['a', 4], ['aaaa', 6]]) {
    const r = results?.[family] || { status: 'error' };
    if (r.status === 'timeout') timedOut = true;
    if (r.status !== 'ok') continue;
    for (const address of r.addresses || []) addresses.push({ address: String(address), family: number });
  }
  if (!addresses.length) throw timedOut ? dnsTimeoutError() : new Error('ssrf.blocked:dnsLookupFailed');
  for (const { address } of addresses) {
    if (isBlockedAddress(address)) throw new Error('ssrf.blocked:privateAddress');
  }
  return addresses;
}

// Custom DNS resolver plugged into the undici Agent used for TOML and federation fetches
// (N1 fix). Previously, a check-lookup validated the hostname and a
// *separate* lookup performed by fetch() itself resolved it again for the
// actual connection - a DNS-rebinding attacker controlling the target's
// nameserver could answer the first lookup with a public IP (passing
// validation) and the second, independent lookup moments later with a
// private one (e.g. cloud metadata), completing the SSRF after the check
// already passed. Wiring this function in as the Agent's connect.lookup
// means undici performs exactly one resolution, and it's this one: the
// address that gets validated here is unconditionally the same address the
// socket then connects to. Rueckgabe an undici wie bisher als Liste mit family (all: true).
function ssrfSafeLookup(hostname, options, callback) {
  const host = String(hostname || '').trim();
  if (!host) return callback(new Error('ssrf.blocked:emptyHost'));
  const normalizedHost = host.replace(/\.$/, '').toLowerCase();
  if (normalizedHost === 'localhost' || normalizedHost.endsWith('.localhost')) {
    return callback(new Error('ssrf.blocked:localhost'));
  }
  const bare = normalizedHost.replace(/^\[/, '').replace(/\]$/, '');
  const literal = net.isIP(bare);
  if (literal) {
    if (isBlockedAddress(bare)) return callback(new Error('ssrf.blocked:privateAddress'));
    return callback(null, [{ address: bare, family: literal }]);
  }
  const name = queryNameFor(host);
  if (!name) return callback(new Error('ssrf.blocked:dnsLookupFailed'));
  resolveFamilies(name).then((results) => {
    let addresses;
    try {
      addresses = dnsOutcome(results);
    } catch (error) {
      return callback(error);
    }
    return callback(null, addresses);
  });
}

// Single shared Agent (stable, stateless lookup fn - safe to reuse across
// requests, same as a normal connection-pooling HTTP agent would be).
const ssrfSafeAgent = new Agent({ connect: { lookup: ssrfSafeLookup } });

/**
 * F-7: Naechste URL einer von Hand verfolgten Weiterleitung. Relative Location wird gegen die aktuelle URL
 * aufgeloest; das Ergebnis muss https sein. Gleich wie skm_next_redirect_url in api/ssrfGuard.php.
 */
function nextRedirectUrl(currentUrl, location) {
  if (typeof location !== 'string' || location === '') throw new Error('ssrf.blocked:redirectWithoutLocation');
  let next;
  try {
    next = new URL(location, currentUrl);
  } catch {
    throw new Error('ssrf.blocked:invalidUrl');
  }
  if (next.protocol !== 'https:') throw new Error('ssrf.blocked:scheme');
  return next.toString();
}

// Reads a fetch Response body up to maxBytes, rejecting anything larger
// instead of buffering it fully in memory (N2 fix: an attacker-controlled
// home_domain could otherwise point stellar.toml at an effectively unbounded
// response). Falls back to response.text() for response shapes without a
// real streaming body (e.g. plain-object mocks in tests).
async function readTextWithLimit(response, maxBytes) {
  // Nur pruefen, ob ein Reader moeglich ist; holen tut ihn readBytesWithLimit (ein zweites getReader() auf
  // demselben Stream wirft "ReadableStream is locked").
  if (typeof response.body?.getReader !== 'function') {
    assertDeclaredLength(response, maxBytes);
    return response.text();
  }
  return (await readBytesWithLimit(response, maxBytes)).toString('utf8');
}

function assertDeclaredLength(response, maxBytes) {
  const declaredLength = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new Error('ssrf.blocked:responseTooLarge');
  }
}

// Wie readTextWithLimit, liefert aber die Bytes (Logo-Proxy). Bricht ab, sobald mehr als maxBytes gelesen
// sind, und schon vorher bei zu grossem Content-Length. Ohne lesbaren Body (Mocks): arrayBuffer, dann Pruefung.
async function readBytesWithLimit(response, maxBytes) {
  assertDeclaredLength(response, maxBytes);
  const reader = response.body?.getReader?.();
  if (!reader) {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length > maxBytes) throw new Error('ssrf.blocked:responseTooLarge');
    return buf;
  }

  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error('ssrf.blocked:responseTooLarge');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
}

module.exports = {
  DNS_TIMEOUT_MS,
  dnsOutcome,
  queryNameFor,
  isValidPunycodeLabel,
  // Nur fuer Tests (SGG-11): Punycode-Kodierung nach RFC 3492, gleiche Funktion wie im Guard.
  _punyEncodeForTest: punyEncode,
  resolveFamilies,
  ipToBytes,
  isBlockedAddress,
  assertSafeScheme,
  ssrfSafeLookup,
  ssrfSafeAgent,
  nextRedirectUrl,
  readTextWithLimit,
  readBytesWithLimit,
};
