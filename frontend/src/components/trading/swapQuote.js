// Swap-Vorschau ohne Knopf (Entschlackung 28.11.), aus AssetSearch.jsx ausgelagert.

// Wartezeit nach der letzten Eingabe, bevor die Swap-Vorschau neu geholt wird (Entschlackung 28.11.).
export const SWAP_QUOTE_DEBOUNCE_MS = 400;

// Schluessel einer Vorschau: Betrag und Asset-Paar. Nur wenn er zur aktuellen Eingabe passt, gilt die Vorschau
// (Anzeige, Knopf, Bestaetigung, Signatur). Sonst wuerde z. B. der Mindestbetrag fuer 10 XLM mit 100 XLM signiert.
export const assetKeyOf = (asset) => (!asset || asset.isNative?.() ? 'native' : `${asset.getCode()}:${asset.getIssuer()}`);
export function swapQuoteKey(amount, sourceAsset, destinationAsset) {
  return `${amount || ''}|${assetKeyOf(sourceAsset)}|${assetKeyOf(destinationAsset)}`;
}
