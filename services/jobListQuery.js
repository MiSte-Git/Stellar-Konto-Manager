// SFX-11: Mehrfach gesetzte oder nicht skalare Filter der Jobliste (GET /api/multisig/jobs) sind ein Fehler, kein
// geratener Wert. Express macht aus Wiederholungen ein Array, PHP behaelt in $_GET nur den letzten Wert. Beide Backends
// pruefen deshalb den rohen Query-String nach derselben Regel. Gleich wie api/jobListQuery.php, Faelle in
// test/assets/job-list-filter.json (rawQuery).
const JOB_LIST_QUERY_KEYS = ['status', 'accountId', 'signer', 'network', 'limit', 'offset'];

// Wie PHP urldecode: '+' wird Leerzeichen, %XX ein Byte, ein ungueltiges % bleibt stehen.
function phpUrlDecode(raw) {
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
  return Buffer.from(bytes).toString('latin1');
}

// Schluessel wie PHP ihn in $_GET ablegt: fuehrende Leerzeichen weg, im Namen vor dem ersten '[' werden Leerzeichen
// und Punkte zu '_'. Ergebnis: Name und ob danach ein '[' folgt (Liste oder Objekt).
function normalizeQueryKey(rawKey) {
  const key = phpUrlDecode(rawKey).replace(/^ +/, '');
  const bracket = key.indexOf('[');
  const base = (bracket === -1 ? key : key.slice(0, bracket)).replace(/[ .]/g, '_');
  return { name: base, nested: bracket !== -1 };
}

// true: jeder gepruefte Filter kommt hoechstens einmal und ohne '[' vor. Andere Schluessel zaehlen nicht.
function isJobListQueryScalar(rawQueryString) {
  const qs = typeof rawQueryString === 'string' ? rawQueryString : '';
  const seen = new Set();
  for (const part of qs.split('&')) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    const { name, nested } = normalizeQueryKey(eq === -1 ? part : part.slice(0, eq));
    if (!JOB_LIST_QUERY_KEYS.includes(name)) continue;
    if (nested || seen.has(name)) return false;
    seen.add(name);
  }
  return true;
}

module.exports = { JOB_LIST_QUERY_KEYS, isJobListQueryScalar, normalizeQueryKey, phpUrlDecode };
