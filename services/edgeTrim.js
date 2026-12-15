'use strict';

// SGC-18: Lineare Randbereinigung fuer eine feste Zeichenmenge. Ersetzt Ausdruecke der Form
// /^[set]+|[set]+$/g: Die zweite Alternative versuchte bei einer langen inneren Leerstelle ab jeder ihrer Positionen
// das Zeilenende zu erreichen (quadratische Laufzeit, 32 000 Leerzeichen rund 650 ms). Hier laeuft je eine Schleife
// von vorn und von hinten, danach wird einmal ausgeschnitten. Ergebnis gleich dem alten Ausdruck.

function trimEdgeChars(value, chars) {
  const text = String(value);
  let start = 0;
  let end = text.length;
  while (start < end && chars.includes(text[start])) start++;
  while (end > start && chars.includes(text[end - 1])) end--;
  return start === 0 && end === text.length ? text : text.slice(start, end);
}

// Nur Leerzeichen und Tab (TOML-Leerraum, HTTP-OWS), gleich PHP trim($v, " \t").
function trimSpaceTab(value) {
  return trimEdgeChars(value, ' \t');
}

module.exports = { trimEdgeChars, trimSpaceTab };
