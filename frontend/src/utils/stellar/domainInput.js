// Domain-Eingabe fuer Token suchen, Auf der Blockchain (Domain eingeben, GET /api/trade/domain). Gleiche Regeln wie
// normalizeDomainInput in services/domainListing.js und skm_normalize_domain_input in api/domainListing.php
// (gemeinsame Faelle test/assets/domain-listing.json): https:// bzw. http:// vorn, Pfad, Query, Anker und ein Punkt
// am Ende fallen weg; nur A-Z, a-z, 0-9, Bindestrich und Punkt, geprueft vor der Kleinschreibung (IDN nur als Punycode
// xn--, Unicode wird abgelehnt, auch das Kelvin-Zeichen, Review HD-3), mindestens zwei Labels zu je 1 bis 63 Zeichen
// ohne Bindestrich am Rand, gesamt hoechstens 253, die letzte Stufe keine Zahl, auch nicht hexadezimal (keine IP wie
// 127.0x1, Review HD-4). Sonst null.
const MAX_INPUT_LENGTH = 300;
// ASCII-Leerraum wie asciiTrim in services/addressKind.js (Leerzeichen, Tab, LF, CR, NUL, VT)
const TRIM_CHARS = new Set([' ', '\t', '\n', '\r', String.fromCharCode(0), String.fromCharCode(11)]);

function asciiTrim(value) {
  let start = 0;
  let end = value.length;
  while (start < end && TRIM_CHARS.has(value[start])) start += 1;
  while (end > start && TRIM_CHARS.has(value[end - 1])) end -= 1;
  return value.slice(start, end);
}

export function normalizeDomainInput(raw) {
  if (typeof raw !== 'string' || raw.length > MAX_INPUT_LENGTH) return null;
  let d = asciiTrim(raw);
  d = d.replace(/^https?:\/\//i, '');
  d = d.replace(/[/?#][\s\S]*$/, '');
  d = d.replace(/\.$/, '');
  if (!d || d.length > 253 || !/^[A-Za-z0-9.-]+$/.test(d)) return null;
  d = d.toLowerCase();
  const labels = d.split('.');
  if (labels.length < 2) return null;
  for (const label of labels) {
    if (!label || label.length > 63 || label.startsWith('-') || label.endsWith('-')) return null;
  }
  if (/^(0x[0-9a-f]*|[0-9]+)$/.test(labels[labels.length - 1])) return null;
  return d;
}

/** Sieht die Eingabe wie eine Domain aus (Punkt ohne Doppelpunkt, oder mit https://)? Codes und Adressen haben keinen Punkt. */
export function looksLikeDomainInput(raw) {
  const v = String(raw || '').trim();
  if (/^https?:\/\//i.test(v)) return true;
  return v.includes('.') && !v.includes(':');
}
