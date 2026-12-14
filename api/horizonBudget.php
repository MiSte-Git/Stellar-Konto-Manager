<?php
declare(strict_types=1);

// SFR-11: Gemeinsames Zeitbudget fuer alle Horizon-Abrufe einer Listenanfrage (GET /api/multisig/jobs).
// Gleich wie services/horizonBudget.js. 40 s: Der letzte Abruf endet spaetestens nach 40 s, bis zum Abbruch des
// Clients nach 60 s bleiben 20 s fuer Lock, XDR-Pruefung, Speichern der Klaerung und Uebertragung. Webserver- und
// FastCGI-Grenzen zaehlen Wanduhrzeit; ist max_execution_time gesetzt, bleibt das Budget 10 s darunter (nur PHP).
const SKM_LIST_BUDGET_SECONDS = 40.0;
// Unter diesem Rest startet kein Abruf mehr: Eine kuerzere Frist ergaebe nur einen Timeout.
const SKM_LIST_BUDGET_MIN_CALL_SECONDS = 1.0;
const SKM_LIST_BUDGET_EXECUTION_MARGIN_SECONDS = 10.0;

function skm_list_budget_seconds(mixed $maxExecutionTime = null): float {
    $limit = (int)($maxExecutionTime ?? ini_get('max_execution_time'));
    if ($limit <= 0) return SKM_LIST_BUDGET_SECONDS;
    return max(0.0, min(SKM_LIST_BUDGET_SECONDS, $limit - SKM_LIST_BUDGET_EXECUTION_MARGIN_SECONDS));
}

final class SkmHorizonBudget {
    private float $deadline;
    private bool $exhausted = false;
    /** @var callable(): float */
    private $clock;

    public function __construct(float $seconds, ?callable $clock = null) {
        $this->clock = $clock ?? fn(): float => hrtime(true) / 1e9;
        $this->deadline = ($this->clock)() + $seconds;
    }

    /**
     * Frist fuer den naechsten Abruf in Sekunden: hoechstens $maxSeconds und hoechstens der Rest des Budgets.
     * null: Budget erschoepft, nicht abrufen. Einmal erschoepft, bleibt es erschoepft.
     */
    public function callTimeout(float $maxSeconds): ?float {
        if ($this->exhausted) return null;
        $remaining = $this->deadline - ($this->clock)();
        if ($remaining < SKM_LIST_BUDGET_MIN_CALL_SECONDS) {
            $this->exhausted = true;
            return null;
        }
        return min($maxSeconds, $remaining);
    }

    /**
     * SFX-12: Darf eine eingetroffene Antwort noch uebernommen werden? false nach Ablauf des Budgets: Die Antwort gilt
     * dann wie ein Abbruch (nicht im Cache, nicht im Ergebnis). Guzzle und cURL brechen schon vorher ab, die Pruefung
     * sichert das zusaetzlich ab.
     */
    public function allowsResult(): bool {
        return ($this->clock)() <= $this->deadline;
    }
}
