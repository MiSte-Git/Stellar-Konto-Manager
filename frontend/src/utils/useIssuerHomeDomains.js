// Home-Domains der Issuer einer Liste fuer den Filter nach Domain (utils/stellar/issuerHomeDomains.js).
// Geladen wird erst, wenn enabled (Filtertext da), hoechstens 4 Abfragen gleichzeitig, je Netz und Issuer
// einmal (Cache). Hoechstens maxIssuers je Liste (Review HD-10: Konten mit sehr vielen Spam-Trustlines sollen
// nicht das Horizon-Budget aufbrauchen); der Rest zaehlt als nicht geprueft, nie als Treffer.
// Rueckgabe: domains { issuer: domain } fuer die geladenen (leer bei Konto nicht im Netz), missing (Konten nicht
// im Netz), pending (noch offen), failed (nicht ladbar, zaehlt nie als Treffer), notChecked (ueber der Grenze) und
// total. Nach einem Fehler startet nach ERROR_TTL_MS ein neuer Versuch (Review HD-6). Netzwechsel: nur Stand des
// neuen Netzes.
import { useEffect, useMemo, useState } from 'react';
import { runLimited } from './limitConcurrency.js';
import { ERROR_TTL_MS, cachedIssuerHomeDomain, isRetryDue, loadIssuerHomeDomain } from './stellar/issuerHomeDomains.js';

export const MAX_ISSUERS = 200;

export default function useIssuerHomeDomains(issuers, network, enabled, { maxIssuers = MAX_ISSUERS } = {}) {
  const all = useMemo(() => [...new Set((Array.isArray(issuers) ? issuers : []).filter(Boolean))], [issuers]);
  const list = useMemo(() => all.slice(0, maxIssuers), [all, maxIssuers]);
  const listKey = list.join(',');
  const [version, setVersion] = useState(0);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!enabled || !network || !list.length) return undefined;
    let cancelled = false;
    const now = Date.now();
    const open = list.filter((issuer) => {
      const entry = cachedIssuerHomeDomain(network, issuer);
      return !entry || isRetryDue(entry, now);
    });
    // Neuer Versuch, sobald der frueheste Fehler faellig wird
    const waits = list
      .map((issuer) => cachedIssuerHomeDomain(network, issuer))
      .filter((entry) => entry && entry.status === 'error' && !isRetryDue(entry, now))
      .map((entry) => entry.at + ERROR_TTL_MS - now + 1);
    const timer = waits.length ? setTimeout(() => { if (!cancelled) setRetry((r) => r + 1); }, Math.max(1, Math.min(...waits))) : null;
    if (open.length) {
      runLimited(open, async (issuer) => {
        await loadIssuerHomeDomain(network, issuer);
        if (!cancelled) setVersion((v) => v + 1);
      }, { limit: 4, isCancelled: () => cancelled }).then(() => {
        if (!cancelled) setRetry((r) => r + 1); // neue Fehler: Zeitpunkt fuer den naechsten Versuch setzen
      }).catch(() => {});
    }
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
    // listKey steht fuer list; retry plant den naechsten Versuch
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, network, listKey, retry]);

  return useMemo(() => {
    const domains = {};
    let pending = 0;
    let failed = 0;
    let missing = 0;
    for (const issuer of list) {
      const entry = network ? cachedIssuerHomeDomain(network, issuer) : null;
      if (!entry) pending += 1;
      else if (entry.status === 'error') failed += 1;
      else {
        if (entry.status === 'missing') missing += 1;
        domains[issuer] = entry.domain;
      }
    }
    const notChecked = all.length - list.length;
    return enabled
      ? { domains, pending, failed, missing, notChecked, total: list.length }
      : { domains, pending: 0, failed: 0, missing: 0, notChecked: 0, total: list.length };
    // version: neu berechnen, sobald eine Abfrage fertig ist
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, list, network, enabled, version]);
}
