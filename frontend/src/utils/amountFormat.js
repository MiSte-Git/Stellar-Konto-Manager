// Zentrale Anzeige von Betraegen (Michael 26.11.): Tausendertrenner und Dezimalzeichen nach App-Sprache,
// exakt auf Textbasis ohne Gleitkomma, damit auch 12345678901.1234567 nicht gerundet wird.
// Nur Anzeige. Gespeichert und gesendet wird weiter der kanonische Betrag mit Punkt.

// Browser-Umgebung fuer numberLocale; in Tests ersetzbar.
function browserEnv() {
  // Tests setzen eine feste Umgebung (src/test/setupTests.js), sonst haengt das Ergebnis von Zeitzone
  // und Browser-Sprache des Rechners ab, auf dem die Tests laufen.
  if (globalThis.__SKM_NUMBER_LOCALE_ENV__) return globalThis.__SKM_NUMBER_LOCALE_ENV__;
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  let timeZone = '';
  try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* noop */ }
  return { languages: nav ? [...(nav.languages || []), nav.language].filter(Boolean) : [], timeZone };
}

/**
 * Sprache fuer Zahlen (Michael 26.11.): die App-Sprache mit Region. In der Zeitzone Europe/Zurich die
 * Schweiz (de-CH, 1’000.5), auch wenn der Browser de-DE meldet (wie bisher beim XLM-Kurs). Sonst die
 * Region des Browsers, wenn dieser dieselbe Sprache nennt (App de, Browser de-AT ergibt de-AT).
 * Eine andere Browser-Sprache aendert nichts (App de, Browser en-US bleibt de).
 */
export function numberLocale(i18n, env = browserEnv()) {
  const app = String(i18n?.resolvedLanguage || i18n?.language || '').split('-')[0].toLowerCase();
  if (!app) return undefined;
  // Zeitzone zuerst: Viele Browser in der Schweiz melden de-DE (Sichtpruefung Michael 26.11.).
  if (env.timeZone === 'Europe/Zurich') return `${app}-CH`;
  const regional = (env.languages || []).find((l) => String(l).toLowerCase().startsWith(`${app}-`));
  if (regional) {
    try { return Intl.getCanonicalLocales(regional)[0]; } catch { /* ungueltig: weiter */ }
  }
  return app;
}

const DECIMAL_RE = /^(-)?(\d+)(?:\.(\d+))?$/;

function separators(locale) {
  try {
    const parts = new Intl.NumberFormat(locale || undefined).formatToParts(12345.5);
    return {
      group: parts.find((p) => p.type === 'group')?.value ?? ',',
      decimal: parts.find((p) => p.type === 'decimal')?.value ?? '.',
    };
  } catch {
    return { group: ',', decimal: '.' };
  }
}

/** Tausender- und Dezimaltrenner der Sprache, z. B. de: { group: '.', decimal: ',' }. */
export function numberSeparators(locale) {
  return separators(locale);
}

// Zahl oder Text in kanonischen Dezimaltext (Punkt, ohne Exponent) oder null.
function toDecimalText(value) {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    // 20 Nachkommastellen reichen fuer jede Stellar-Groesse; Exponentenschreibweise vermeiden
    return value.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 20 });
  }
  const s = String(value ?? '').trim();
  return DECIMAL_RE.test(s) ? s : null;
}

function groupDigits(intPart, group) {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, group);
}

// Rundet einen Dezimaltext halb auf (vom Betrag her) auf max Nachkommastellen.
function roundText(intPart, frac, max) {
  if (frac.length <= max) return [intPart, frac];
  const keep = frac.slice(0, max);
  const roundUp = Number(frac[max]) >= 5;
  if (!roundUp) return [intPart, keep];
  const digits = (intPart + keep).split('').map(Number);
  let i = digits.length - 1;
  while (i >= 0) {
    if (digits[i] < 9) { digits[i] += 1; break; }
    digits[i] = 0;
    i -= 1;
  }
  let all = digits.join('');
  if (i < 0) all = `1${all}`;
  const cut = all.length - keep.length;
  return [all.slice(0, cut), all.slice(cut)];
}

/**
 * Betrag fuer die Anzeige, z. B. de: '12345678901.23' -> '12.345.678.901,23'.
 * value: Text wie von Horizon ('100.0000000'), Zahl oder BigInt (ganze Einheiten).
 * Optionen: maxFractionDigits (Standard 7, Stellar), minFractionDigits (Standard 0).
 * Nullen am Ende fallen weg, soweit minFractionDigits es erlaubt. Ungueltig: fallback (Standard '—').
 */
export function formatAmount(value, locale, { maxFractionDigits = 7, minFractionDigits = 0, fallback = '—' } = {}) {
  const text = toDecimalText(value);
  const m = text && text.match(DECIMAL_RE);
  if (!m) return fallback;
  const [, minus, rawInt, rawFrac = ''] = m;
  let [intPart, frac] = roundText(rawInt, rawFrac, maxFractionDigits);
  intPart = intPart.replace(/^0+(?=\d)/, '');
  frac = frac.replace(/0+$/, '');
  while (frac.length < minFractionDigits) frac += '0';
  const { group, decimal } = separators(locale);
  const isZero = !/[1-9]/.test(intPart + frac);
  const sign = minus && !isZero ? '-' : '';
  return `${sign}${groupDigits(intPart, group)}${frac ? `${decimal}${frac}` : ''}`;
}

/** Betrag mit Einheit, z. B. '1.234,5 XLM'; ungueltig: fallback ohne Einheit. */
export function formatAmountUnit(value, unit, locale, options = {}) {
  const fallback = options.fallback ?? '—';
  const out = formatAmount(value, locale, { ...options, fallback });
  return out === fallback || !unit ? out : `${out} ${unit}`;
}

/**
 * Ersatz fuer new Intl.NumberFormat(locale, { minimumFractionDigits, maximumFractionDigits }) bei Betraegen:
 * gleiche Optionen, aber exakt (Text statt Gleitkomma). Ungueltig: der Wert als Text.
 */
export function amountFormatter(locale, { minimumFractionDigits = 0, maximumFractionDigits = 7 } = {}) {
  return {
    format: (value) => formatAmount(value, locale, {
      minFractionDigits: minimumFractionDigits,
      maxFractionDigits: maximumFractionDigits,
      fallback: String(value ?? ''),
    }),
  };
}
