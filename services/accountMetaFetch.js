// Ladefunktion des Signer-Caches in server.js (fetchAccountMetaCached = createSignerCache(createAccountMetaFetch(...))).
// Eigenes Modul seit SFY-13, damit sie sich einzeln testen laesst; Verhalten und Rueckgabeform wie vorher in server.js.
// Gleich wie fetchAccountSignersCached in api/multisig.php.
//
// SFR-11: Mit options.budget (nur die Liste) startet ein Abruf nur bei freiem Zeitbudget und endet spaetestens mit ihm.
// Ist es erschoepft, kommt dasselbe Ergebnis wie bei nicht erreichbarem Horizon (ok false, nie gecacht) mit
// budgetExhausted: Es gilt der gespeicherte Stand.
// SFX-12/SFY-13: Ein Ergebnis nach Ablauf des Budgets gilt wie ein Abbruch, Erfolg wie Fehler: Der Abgleich
// (budget.allowsResult) kommt vor jeder Auswertung, auch vor der eines 404 als "Konto unbekannt". Sonst ergaebe ein
// spaetes 404 notFound true und damit liveCheckIncomplete false, obwohl die Frist vorbei war. PHP prueft nach
// fetchAccountSigners unabhaengig vom Ergebnis.

function budgetExhaustedMeta() {
  return { ok: false, signers: [], thresholds: { low: 0, med: 0, high: 0 }, sequence: null, notFound: false, budgetExhausted: true };
}

function createAccountMetaFetch({ loadAccount, extractSignerMeta, isAccountNotFound, defaultTimeoutMs }) {
  return async function fetchAccountMeta(net, accountId, { budget } = {}) {
    const timeoutMs = budget ? budget.callTimeout(defaultTimeoutMs) : defaultTimeoutMs;
    if (timeoutMs === null) return budgetExhaustedMeta();
    try {
      const account = await loadAccount(net, accountId, timeoutMs);
      // SFX-12: Eine Antwort nach Ablauf des Budgets gilt wie ein Abbruch: nicht im Cache, nicht im Ergebnis.
      if (budget && !budget.allowsResult()) return budgetExhaustedMeta();
      return { ok: true, ...extractSignerMeta(account) };
    } catch (e) {
      // SFY-13: derselbe Abgleich vor der Auswertung des Fehlers (auch 404).
      if (budget && !budget.allowsResult()) return budgetExhaustedMeta();
      // Never cache a failed lookup (same rationale as the PHP version): a
      // transient Horizon hiccup would otherwise be served as "this account
      // has no signers" for the full TTL. notFound wie in api/multisig.php (Horizon 404 = Konto unbekannt).
      return { ok: false, signers: [], thresholds: { low: 0, med: 0, high: 0 }, sequence: null, notFound: isAccountNotFound(e) };
    }
  };
}

module.exports = { createAccountMetaFetch };
