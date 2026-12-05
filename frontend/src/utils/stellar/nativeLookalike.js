// Natives XLM und Tokens, deren Code wie XLM aussieht (XLM-Lookalikes, Bestandsaufnahme 05.12.,
// lokal/analysen/xlm-lookalike-bestandsaufnahme.md). Tatsache, keine Bewertung (Regel 4): Natives XLM hat keinen
// Herausgeber, alles mit Herausgeber ist ein Token, egal wie es heisst.
//
// Nimmt alle Formen, die in SKM vorkommen: SDK-Asset (isNative() als Funktion, getCode/getIssuer), Horizon
// (asset_type, asset_code, asset_issuer), eigene Objekte (code/assetCode, issuer/assetIssuer, isNative als Wert).
// Natives XLM wird nur an der Identitaet erkannt, nie am Namen.

/** Codes, die mit nativem XLM verwechselt werden koennen (ohne Gross-/Kleinschreibung); auch der Spam-Schutz nutzt sie. */
export const NATIVE_LOOKALIKE_CODES = Object.freeze(['XLM', 'LUMEN', 'LUMENS', 'STELLAR']);
const CODES = new Set(NATIVE_LOOKALIKE_CODES);

export function isNativeAsset(asset) {
  if (!asset || typeof asset !== 'object') return false;
  if (typeof asset.isNative === 'function') return !!asset.isNative();
  if (asset.isNative === true) return true;
  if (asset.asset_type === 'native' || asset.assetType === 'native') return true;
  // type nur ohne Herausgeber: ein Token-Objekt mit Feld type native waere sonst nativ (Review NL-15)
  return asset.type === 'native' && !assetIssuerOf(asset);
}

export function assetCodeOf(asset) {
  if (!asset || typeof asset !== 'object') return '';
  return String(asset.getCode?.() || asset.code || asset.assetCode || asset.asset_code || '');
}

export function assetIssuerOf(asset) {
  if (!asset || typeof asset !== 'object') return '';
  return String(asset.getIssuer?.() || asset.issuer || asset.assetIssuer || asset.asset_issuer || '');
}

/** Ist der Code einer, der wie natives XLM aussieht? Nur der Code, ohne Pruefung, ob das Asset nativ ist. */
export function isNativeLookalikeCode(code) {
  return CODES.has(String(code || '').toUpperCase());
}

/**
 * Token (nicht nativ) mit einem Code wie XLM. Ein Token hat immer einen Herausgeber; ein Objekt ohne Herausgeber zaehlt
 * nur, wenn es ausdruecklich als nicht nativ markiert ist (isNative === false), denn manche Stellen stellen natives
 * XLM als { code: 'XLM' } ohne Herausgeber dar.
 */
export function isNativeLookalike(asset) {
  if (!asset || isNativeAsset(asset)) return false;
  if (!isNativeLookalikeCode(assetCodeOf(asset))) return false;
  // Ausdruecklich nicht nativ: Herausgeber, isNative false oder ein Credit-Typ (Horizon asset_type credit_..., Review NL-5)
  const type = String(asset.asset_type || asset.assetType || '');
  return !!assetIssuerOf(asset) || asset.isNative === false || type.startsWith('credit_');
}

/** Kommt unter den Assets ein Lookalike vor? Dann heisst natives XLM daneben ausdruecklich nativ. */
export function hasNativeLookalike(assets) {
  return Array.isArray(assets) && assets.some(isNativeLookalike);
}

/** Text fuer natives XLM, ausdruecklich nativ (neben einem Lookalike; auch fuer Stellen ohne JSX wie Optionen). */
export function nativeXlmText(t) {
  return t('wallet:activity.nativeXlm', 'XLM (nativ)');
}

/** Text fuer ein Lookalike ohne JSX (z. B. Option einer Auswahl): Name mit Herausgeber und Abzeichen-Text. */
export function lookalikeOptionText(t, label) {
  return `${label} – ${t('wallet:activity.fakeNative', 'Token, kein natives XLM')}`;
}
