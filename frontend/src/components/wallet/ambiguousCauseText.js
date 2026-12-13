// Ursache eines unklaren Sendestatus fuer die Anzeige (SendAmbiguousPanel). Eigene Datei fuer Fast Refresh und Tests.
const K = 'common:payment.send.ambiguousResult';

export function causeText(entry, t) {
  const cause = entry?.cause;
  if (cause?.kind === 'network') return t(`${K}.cause.network`);
  if (cause?.kind === 'timeout') return t(`${K}.cause.timeout`);
  if (cause?.kind === 'server') return t(`${K}.cause.server`, { status: cause.status || '?' });
  if (cause?.kind === 'unverified') return t(`${K}.cause.unverified`, { hash: cause.received || '–' });
  return t(`${K}.cause.unknown`);
}
