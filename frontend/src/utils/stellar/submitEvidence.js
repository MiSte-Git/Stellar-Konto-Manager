// Horizon internal/codes: Nur bekannte Fehler des jeweiligen Feldes belegen eine Ablehnung.
import failureCodes from '../../../../api/horizonFailureCodes.json' with { type: 'json' };

const transactionFailures = new Set(failureCodes.transaction);
const operationFailures = new Set(failureCodes.operations);

export function hasUsableResultCodes(codes) {
  if (!codes || typeof codes !== 'object' || Array.isArray(codes)) return false;
  return transactionFailures.has(codes.transaction)
    || transactionFailures.has(codes.inner_transaction)
    || (Array.isArray(codes.operations) && codes.operations.some(code => operationFailures.has(code)));
}

export function matchesSubmitHash(result, expectedHash) {
  return typeof expectedHash === 'string' && expectedHash.length === 64 && !/[^0-9a-f]/.test(expectedHash)
    && typeof result?.hash === 'string' && result.hash.toLowerCase() === expectedHash
    && (result.successful === undefined || result.successful === true);
}
