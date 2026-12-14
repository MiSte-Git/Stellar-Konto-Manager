// SFR-11: Gemeinsames Zeitbudget fuer alle Horizon-Abrufe einer Listenanfrage (GET /api/multisig/jobs).
// Gleich wie api/horizonBudget.php. 40 s: Der letzte Abruf endet spaetestens nach 40 s, bis zum Abbruch des
// Clients nach 60 s bleiben 20 s fuer Lock, XDR-Pruefung, Speichern der Klaerung und Uebertragung.
const LIST_BUDGET_MS = 40_000;
// Unter diesem Rest startet kein Abruf mehr: Eine kuerzere Frist ergaebe nur einen Timeout.
const LIST_BUDGET_MIN_CALL_MS = 1_000;

function createHorizonBudget(budgetMs = LIST_BUDGET_MS, now = () => performance.now()) {
  const deadline = now() + budgetMs;
  let exhausted = false;
  return {
    // Frist fuer den naechsten Abruf in ms: hoechstens maxMs und hoechstens der Rest des Budgets.
    // null: Budget erschoepft, nicht abrufen. Einmal erschoepft, bleibt es erschoepft.
    callTimeout(maxMs) {
      if (exhausted) return null;
      const remaining = deadline - now();
      if (remaining < LIST_BUDGET_MIN_CALL_MS) {
        exhausted = true;
        return null;
      }
      return Math.min(maxMs, remaining);
    },
    // SFX-12: Darf eine eingetroffene Antwort noch uebernommen werden? false nach Ablauf des Budgets: Die Antwort
    // gilt dann wie ein Abbruch (nicht im Cache, nicht im Ergebnis). Der Transport bricht schon vorher ab
    // (boundedHorizonServer), die Pruefung sichert das zusaetzlich ab.
    allowsResult() {
      return now() <= deadline;
    },
  };
}

// SFX-12: MULTISIG_LIST_BUDGET_MS (nur Tests) darf das Budget nur verkleinern, nie ueber LIST_BUDGET_MS heben.
function resolveListBudgetMs(raw) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.min(n, LIST_BUDGET_MS) : LIST_BUDGET_MS;
}

module.exports = { LIST_BUDGET_MS, LIST_BUDGET_MIN_CALL_MS, createHorizonBudget, resolveListBudgetMs };
