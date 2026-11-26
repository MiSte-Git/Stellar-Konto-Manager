// Kurs in beide Richtungen (Michael 26.11.): ueberall zwei Zeilen, 1 A = x B und darunter 1 B = y A.
// rate ist B je 1 A. inverse (A je 1 B) optional, wenn genauer bekannt (z. B. aus price_r oder den Betraegen);
// sonst 1 / rate. Ungueltige oder nicht positive Werte zeigen einen Strich statt einer Zahl.

export function invertRate(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? 1 / n : null;
}

// Unter 1 mit 7 signifikanten Stellen, damit kleine Kurse wie 0,0000012 nicht zu 0 werden; von 1 bis
// unter 1000 bis 7 Nachkommastellen; ab 1000 zwei, weil der Kehrwert eines kleinen Kurses sonst genauer
// wirkt als die Daten. Der Ganzzahlteil wird nie gerundet.
export function formatRateValue(value, locale) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  let opts = { maximumSignificantDigits: 7 };
  if (n >= 1000) opts = { maximumFractionDigits: 2 };
  else if (n >= 1) opts = { maximumFractionDigits: 7 };
  try {
    return new Intl.NumberFormat(locale || undefined, opts).format(n);
  } catch {
    return new Intl.NumberFormat(undefined, opts).format(n);
  }
}

// Kurs aus einem Horizon-Angebot ({ price, price_r: { n, d } }): price_r ist exakt, sonst der Dezimalwert.
export function ratesFromOffer(offer) {
  const n = Number(offer?.price_r?.n);
  const d = Number(offer?.price_r?.d);
  if (Number.isFinite(n) && Number.isFinite(d) && n > 0 && d > 0) return { rate: n / d, inverse: d / n };
  return { rate: Number(offer?.price), inverse: undefined };
}

// format: eigene Zahlformatierung (Wert > 0), z. B. die der Asset-Detailseite.
export function rateLines({ base, quote, rate, inverse, locale, format }) {
  const f = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return null;
    return format ? format(n) : formatRateValue(n, locale);
  };
  const forward = f(rate);
  const back = f(inverse ?? invertRate(rate));
  return [
    `1 ${base} = ${forward ?? '—'}${forward ? ` ${quote}` : ''}`,
    `1 ${quote} = ${back ?? '—'}${back ? ` ${base}` : ''}`,
  ];
}
