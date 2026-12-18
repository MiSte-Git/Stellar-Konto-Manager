// Text zum Tauschwert fuer Assets-Liste und Asset-Detailseite.
/**
 * Text zum Tauschwert (utils/stellar/tokenSwapValue.js) oder null (Bestand 0, kein Wert). short: ohne das Wort
 * Tauschwert (die Detailseite nennt es im Label). fiat: Gegenwert in der Waehrung der Kopfzeile oder null (Testnet).
 */
export function swapValueText(t, value, { fmt, fiat, short = false }) {
  if (!value || value.status === 'none') return null;
  if (value.status === 'ok') {
    const money = fiat ? fiat(Number(value.xlm)) : null;
    const xlm = fmt(value.xlm);
    const base = short ? t('wallet:home.swapValue.okShort', { xlm }) : t('wallet:home.swapValue.ok', { xlm });
    return money ? `${base} · ≈ ${money}` : base;
  }
  if (value.status === 'loading') return t('wallet:home.swapValue.loading');
  if (value.status === 'noMarket') return t('wallet:home.swapValue.noMarket');
  return t('wallet:home.swapValue.unavailable');
}
