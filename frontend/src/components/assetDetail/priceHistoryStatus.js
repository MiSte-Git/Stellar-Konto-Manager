// Text fuer die Statusregion des Kursverlaufs (Review KT-14, KT-19): Laedt, nicht verfuegbar (mit Bezug, die Ansage
// steht ohne das Layout) oder der Rate-Limit-Hinweis fuer den gewaehlten Zeitraum, sonst leer. Genutzt von PriceHistory und der Token-Ansicht im Trading.
export function chartRateLimitedText(t) {
  return t('wallet:assetDetail.market.chart.rateLimited', 'Horizon begrenzt gerade die Anfragen von deiner Verbindung, der Verlauf für diesen Zeitraum ist deshalb nicht verfügbar. Bitte in einigen Minuten aktualisieren.');
}

export function chartStatusText(t, market) {
  if (market.seriesLoading) return t('wallet:assetDetail.market.loading', 'Lädt …');
  if (market.seriesError) {
    return market.seriesRateLimited ? chartRateLimitedText(t) : t('wallet:assetDetail.market.chart.unavailable', 'Kursverlauf für diesen Zeitraum nicht verfügbar.');
  }
  return '';
}
