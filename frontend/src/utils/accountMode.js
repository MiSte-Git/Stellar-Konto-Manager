const WRITE_ACTIONS = new Set([
  'sendPayment',
  'listAll',
  'compare',
  'multisigEdit',
  'multisigJobs',
  'createAccount',
  'muxed',
  // Buendel 3: Tauschen signiert vom Basiskonto, also wie Senden erst nach Wechsel zum G-Konto
  'tradingAssets',
]);

export function requiresGAccount(actionId) {
  return WRITE_ACTIONS.has(String(actionId || ''));
}

export function isIdentityMode(muxedAddress) {
  return !!(muxedAddress && String(muxedAddress).trim());
}
