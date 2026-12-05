// Zahlen- und Datumsformate der Marktanzeige (Asset-Detailseite und Kursverlauf im Trading), aus AssetMarketCard
// ausgelagert, damit beide denselben Kursverlauf zeigen (03.12.).
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { numberLocale } from '../../utils/amountFormat.js';

export function useMarketFormat() {
  const { i18n } = useTranslation(['wallet']);
  const numLocale = numberLocale(i18n);
  return useMemo(() => {
    // Preise unter 1 mit signifikanten Stellen: sehr kleine Kurse (Billionen-Supply-Token) nie als 0 (AM-4).
    const price = new Intl.NumberFormat(numLocale, { maximumFractionDigits: 7 });
    const smallPrice = new Intl.NumberFormat(numLocale, { maximumSignificantDigits: 6 });
    const amount = new Intl.NumberFormat(numLocale, { maximumFractionDigits: 2 });
    // Volumen in einem beliebigen Gegenwert (Pool-Paar, Review LG-4, LG-7): unter 1000 mit 4 signifikanten Stellen,
    // damit 0,004 BTC nicht als < 0,01 und 1,004 BTC nicht als 1 erscheint; darueber 2 Nachkommastellen
    const smallVolume = new Intl.NumberFormat(numLocale, { maximumSignificantDigits: 4 });
    const tiny = new Intl.NumberFormat(numLocale, { maximumFractionDigits: 2 }).format(0.01);
    const pct = new Intl.NumberFormat(numLocale, { maximumFractionDigits: 2, signDisplay: 'exceptZero' });
    const pctPlain = new Intl.NumberFormat(numLocale, { maximumFractionDigits: 2 });
    const bigPrice = new Intl.NumberFormat(numLocale, { maximumFractionDigits: 2 });
    // Datum mit derselben Region wie die Zahlen und die Kopfzeile (Review XD-36)
    const date = new Intl.DateTimeFormat(numLocale, { dateStyle: 'short', timeStyle: 'short' });
    // Tageswerte von Horizon beginnen um 00:00 UTC: nur das Datum in UTC, sonst zeigt UTC-5 den Vortag (Review KV-8).
    const day = new Intl.DateTimeFormat(numLocale, { dateStyle: 'short', timeZone: 'UTC' });
    return {
      locale: numLocale,
      price: (v) => {
        if (!Number.isFinite(v)) return '–';
        if (v >= 1000) return bigPrice.format(v); // Kehrwert sehr kleiner Kurse nicht genauer zeigen als die Daten
        return v > 0 && v < 1 ? smallPrice.format(v) : price.format(v);
      },
      amount: (v) => {
        if (!Number.isFinite(v)) return '–';
        return v > 0 && v < 0.01 ? `< ${tiny}` : amount.format(v);
      },
      volume: (v) => {
        if (!Number.isFinite(v)) return '–';
        return Math.abs(v) < 1000 ? smallVolume.format(v) : amount.format(v);
      },
      pct: (v) => (Number.isFinite(v) ? `${pct.format(v)} %` : '–'),
      pctPlain: (v) => (Number.isFinite(v) ? `${pctPlain.format(v)} %` : '–'),
      date: (v) => {
        const d = new Date(v);
        return Number.isNaN(d.getTime()) ? '–' : date.format(d);
      },
      day: (v) => {
        const d = new Date(v);
        return Number.isNaN(d.getTime()) ? '–' : day.format(d);
      },
    };
  }, [numLocale]);
}
