// SFX-11: Mehrfach gesetzte oder nicht skalare Filter der Jobliste (GET /api/multisig/jobs) sind ein Fehler, kein
// geratener Wert. Express macht aus Wiederholungen ein Array, PHP behaelt in $_GET nur den letzten Wert. Beide Backends
// werten deshalb den rohen Query-String nach derselben Regel aus und nehmen die Werte nur daraus (SFY-12). Gleich wie
// api/jobListQuery.php, Faelle in test/assets/job-list-filter.json (rawQuery, keyCases).
const JOB_LIST_QUERY_KEYS = ['status', 'accountId', 'signer', 'network', 'limit', 'offset'];

// Wie PHP urldecode: '+' wird Leerzeichen, %XX ein Byte, ein ungueltiges % bleibt stehen. Ergebnis als Bytes.
function phpUrlDecodeBytes(raw) {
  const bytes = [];
  const s = String(raw);
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '+') {
      bytes.push(0x20);
    } else if (ch === '%' && /^[0-9a-fA-F]{2}$/.test(s.slice(i + 1, i + 3))) {
      bytes.push(parseInt(s.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      for (const b of Buffer.from(ch, 'utf8')) bytes.push(b);
    }
  }
  return Buffer.from(bytes);
}

// Name als Bytefolge (latin1), damit Nullbyte und Umformung byteweise wie in PHP laufen.
function phpUrlDecode(raw) {
  return phpUrlDecodeBytes(raw).toString('latin1');
}

// Schluessel wie PHP ihn in $_GET ablegt: am ersten Nullbyte gekuerzt (SFY-12), fuehrende Leerzeichen weg, im Namen
// vor dem ersten '[' werden Leerzeichen und Punkte zu '_'. Ergebnis: Name und ob danach ein '[' folgt.
function normalizeQueryKey(rawKey) {
  const decoded = phpUrlDecode(rawKey);
  const nul = decoded.indexOf('\0');
  const key = (nul === -1 ? decoded : decoded.slice(0, nul)).replace(/^ +/, '');
  const bracket = key.indexOf('[');
  const base = (bracket === -1 ? key : key.slice(0, bracket)).replace(/[ .]/g, '_');
  return { name: base, nested: bracket !== -1 };
}

// SFY-12: Eine Auswertung fuer Pruefung und Werte. Ergebnis { ok: true, values } mit den gepruefen Filtern als Strings
// (fehlende fehlen) oder { ok: false } fuer 400 invalid_query. Ein Teil zaehlt als Filter, wenn sein Name wie in $_GET
// einer der Filter ist. Abgelehnt: Klammer danach, Name nicht woertlich der Filtername (Alias mit fuehrendem Plus oder
// Leerzeichen, Nullbyte mit oder ohne Suffix) oder Filter schon gesehen. Der Wert wird wie bisher in beiden Routen
// dekodiert (Plus zu Leerzeichen, %XX), in Node als UTF-8 gelesen. Andere Schluessel zaehlen nicht.
// Gleich wie skm_parse_job_list_query in api/jobListQuery.php.
function parseJobListQuery(rawQueryString) {
  const qs = typeof rawQueryString === 'string' ? rawQueryString : '';
  const values = {};
  for (const part of qs.split('&')) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    const rawName = eq === -1 ? part : part.slice(0, eq);
    const { name, nested } = normalizeQueryKey(rawName);
    if (!JOB_LIST_QUERY_KEYS.includes(name)) continue;
    if (nested || phpUrlDecode(rawName) !== name || Object.prototype.hasOwnProperty.call(values, name)) return { ok: false };
    values[name] = eq === -1 ? '' : phpUrlDecodeBytes(part.slice(eq + 1)).toString('utf8');
  }
  return { ok: true, values };
}

// Zusatz zu SGA-16: network fuer die toleranten Routen (Trade, Konto, Logo, Domain, Federation) aus dem rohen
// Query-String. qs machte aus network=a&network=b und network[]=a gleich ein Array, PHP $_GET nahm den letzten Wert.
// Gilt nur genau ein Parameter mit woertlichem Namen network und skalarem Wert; sonst (fehlt, mehrfach, auch gleich,
// Liste, Objekt, Alias wie +network oder network%00x) null, also fehlend, und networkFromQuery ergibt public.
// Gleich wie skm_network_param_from_query in api/jobListQuery.php, Faelle in test/assets/network-names.json.
function networkParamFromQuery(rawQueryString) {
  const qs = typeof rawQueryString === 'string' ? rawQueryString : '';
  let value = null;
  for (const part of qs.split('&')) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    const rawName = eq === -1 ? part : part.slice(0, eq);
    const { name, nested } = normalizeQueryKey(rawName);
    if (name !== 'network') continue;
    if (nested || phpUrlDecode(rawName) !== name || value !== null) return null;
    value = eq === -1 ? '' : phpUrlDecodeBytes(part.slice(eq + 1)).toString('utf8');
  }
  return value;
}

module.exports = { JOB_LIST_QUERY_KEYS, parseJobListQuery, networkParamFromQuery, normalizeQueryKey, phpUrlDecode };
