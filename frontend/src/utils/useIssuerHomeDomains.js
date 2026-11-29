// Home-Domains der Issuer einer Liste fuer den Filter nach Domain (utils/stellar/issuerHomeDomains.js).
// Geladen wird erst, wenn enabled (Filtertext da), hoechstens 4 Abfragen gleichzeitig, je Netz und Issuer
// einmal (Cache). Rueckgabe: domains { issuer: domain } fuer die geladenen, pending (noch offen), failed
// (nicht ladbar, zaehlt nie als Treffer) und total. Netzwechsel: nur Stand des neuen Netzes.
import { useEffect, useMemo, useState } from 'react';
import { runLimited } from './limitConcurrency.js';
import { cachedIssuerHomeDomain, loadIssuerHomeDomain } from './stellar/issuerHomeDomains.js';

export default function useIssuerHomeDomains(issuers, network, enabled) {
  const list = useMemo(() => [...new Set((Array.isArray(issuers) ? issuers : []).filter(Boolean))], [issuers]);
  const listKey = list.join(',');
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!enabled || !network || !list.length) return undefined;
    let cancelled = false;
    const open = list.filter((issuer) => !cachedIssuerHomeDomain(network, issuer));
    if (!open.length) return undefined;
    runLimited(open, async (issuer) => {
      await loadIssuerHomeDomain(network, issuer);
      if (!cancelled) setVersion((v) => v + 1);
    }, { limit: 4, isCancelled: () => cancelled }).catch(() => {});
    return () => { cancelled = true; };
    // listKey steht fuer list
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, network, listKey]);

  return useMemo(() => {
    const domains = {};
    let pending = 0;
    let failed = 0;
    for (const issuer of list) {
      const entry = network ? cachedIssuerHomeDomain(network, issuer) : null;
      if (!entry) pending += 1;
      else if (entry.status === 'error') failed += 1;
      else domains[issuer] = entry.domain;
    }
    return { domains, pending: enabled ? pending : 0, failed: enabled ? failed : 0, total: list.length };
    // version: neu berechnen, sobald eine Abfrage fertig ist
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, network, enabled, version]);
}
