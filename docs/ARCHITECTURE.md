# Architektur

Stand: 05.11.2026. Überblick, wo was liegt und wie die Teile zusammenspielen. Befehle, Env-Variablen und
Endpunkte im Detail stehen in der [README.md](../README.md), Entscheidungen in [docs/adr/](adr/README.md).

## Gesamtbild

```
 Browser (SPA)                                   Stellar-Netz
 ┌──────────────────────────────┐               ┌───────────────┐
 │ React-App                    │──── Horizon ──▶│ Mainnet       │
 │ - Konten, Zahlungen, Trading │   (direkt)     │ Testnet       │
 │ - Signieren (lokal)          │               └───────────────┘
 │ - IndexedDB-Cache            │                       ▲
 └──────────┬───────────────────┘                       │ Signer/Thresholds live,
            │ HTTPS, nur eigene API                     │ Einreichen von Jobs
            ▼                                           │
 ┌──────────────────────────────┐                       │
 │ Backend (PHP in Produktion,  │───────────────────────┘
 │ Node lokal)                  │──── stellar.toml, Federation, StellarExpert
 │ - Multisig-Jobs              │
 │ - Bugtracker                 │
 │ - Token-Suche, Federation    │
 └──────────────────────────────┘
```

- Das Frontend spricht **direkt mit Horizon** für alles, was nur ein Konto betrifft (Guthaben, Verlauf, Senden).
- Das Backend ist nur für Dinge da, die **mehrere Personen** teilen (Multisig-Jobs, Bugreports) oder die aus dem
  Browser nicht gehen (Abrufe fremder Domains, die CORS oder die CSP verhindern würden).
- Das Backend hat **nie** einen Secret Key und kann nicht signieren (siehe [SECURITY.md](SECURITY.md)).

## Frontend (`frontend/`)

React mit Vite, Tailwind CSS v4, framer-motion, i18next.

| Ort | Inhalt |
|---|---|
| `src/App.jsx`, `src/components/layout/` | App-Shell mit Kopfleiste und Seitenleiste |
| `src/config/mainNavigation.js` | Menüstruktur |
| `src/config/networks.js` | Netz-Registry (Passphrase, Horizon, RPC, Friendbot), Zwilling in beiden Backends |
| `src/pages/` | Seiten: Wallet, Senden, Empfangen, Verlauf, Trading, Liquidity Pools, Multisig, Muxed, Groupfund, Lernen, Einstellungen |
| `src/components/` | Bausteine je Bereich (`wallet/`, `multisig/`, `trading/`, `liquidity/`, `groupfund/`, `learn/`, `quiz/`, `story/`, `scam-simulator/`, ...) |
| `src/utils/stellar/` | Stellar-Logik ohne UI: Transaktionen bauen, Gebühren, Adresstypen, Claimable Balances, Liquidity Pools, Groupfund-Auswertung |
| `src/utils/multisig/` | Job-Prüfung (`verifyJobTransaction.js`), Anzeige (`describeTransaction.js`, `describeOperations.js`), Widerruf, Signierstatus |
| `src/utils/multisigApi.js` | Client für die Multisig-Endpunkte, inkl. Challenge-Signatur mit Zweck |
| `src/utils/sessionSecrets.js` | Gemerkte Secret Keys, verschlüsselt, je Netz getrennt, mit Inaktivitäts-Timeout |
| `src/utils/batchPayment/` | Sammelzahlung |
| `src/utils/submitGuard/` | Unklarer Sendestatus, gemeinsam für Sammelzahlung, „Zahlung senden“, Trading, Liquidity, Claimable Balances und Sammel-Tausch (Hinweiskasten: `components/wallet/AccountSendGuardNotice.jsx`): Auflösung über Horizon, Sperre pro Konto, Send-Lock pro Netz, geschützter Submit (`guardedSubmit`), Bauen von Job und XDR unter derselben Sperre (`guardedUnsignedBuild`), Zeitlimit für Laden und Bauen im Lock (`loadTimeout.js`), React-Hook |
| `src/utils/db/indexedDbClient.js` | Lokaler Cache für Zahlungen je Konto (IndexedDB) |
| `src/utils/navigationGuard.js`, `src/utils/useOperationGuard.js`, `src/utils/appNavigation.js`, `src/components/NavigationGuardDialog.jsx` | Navigation zwischen Shell und Main, Navigationswächter mit Rückfrage im Dialog der App (Menü, eigene Routen, Browser-Zurück/Vor, Links, Konto- und Netzwechsel im Kopf), Hook für laufende Sendevorgänge, Vormerkungen nur mit dem Wechsel |
| `src/locales/<sprache>/<namespace>.json` | Texte, DE ist Quelle (siehe [i18n-pipeline.md](i18n-pipeline.md)) |

Lokal gespeichert wird im Browser: Kontenliste und Einstellungen (`localStorage`), Zahlungs-Cache (IndexedDB),
gemerkte Secrets verschlüsselt (`sessionStorage`). Nichts davon geht an den Server.

## Backend

Zwei Varianten mit gleichem Verhalten ([ADR 0003](adr/0003-dual-backend-paritaet.md)).

| Thema | Node (`server.js`, `services/`) | PHP (`api/`) |
|---|---|---|
| Multisig-Jobs | `server.js`, `multisigJobStore.js` (Speichern als Mutator), `jsonFileStore.js` (Schreibwarteschlange), `horizonSubmit.js` (Senden ohne `result_xdr`), `multisigLifecycle.js`, `multisigJobsGuard.js`, `multisigJobLock.js`, `multisigDecline.js`, `multisigCreatedBy.js`, `multisigRetention.js`, `submitResult.js`, `submitUnclear.js`, `horizonBudget.js` (Zeitbudget der Liste), `horizonTransport.js` (Lese-Abfragen mit Transportgrenze, ohne Weiterleitung), `jobListQuery.js` (Filter der Liste), `accountMetaFetch.js` (Kontoabfrage des Signer-Caches mit Budgetabgleich) | `multisig.php`, `multisigLifecycle.php`, `multisigJobsGuard.php`, `multisigDecline.php`, `multisigCreatedBy.php`, `multisigRetention.php`, `submitResult.php`, `submitUnclear.php`, `horizonBudget.php`, `jobListQuery.php` |
| Challenges | `challengeStore.js`, `challengeRateLimit.js` | `challengeStore.php` |
| Rate-Limits je IP | `rateLimit.js` (Job anlegen, Jobliste, Challenge, Logo, Domain-Liste), Federation und global in `server.js` | `rateLimit.php` (alle Bereiche, Admin-Login mit Fehlversuchen) |
| Signaturen | `txSignatures.js` | `txSignatures.php` |
| Federation | `federationService.js` | `federation.php`, `federationService.php` |
| Token-Suche/Trading | `tradeService.js` | `trade.php`, `assetIdentity.php`, `stellarToml.php`, `trade/` |
| Logo-Proxy | `assetLogo.js`, `svgLogo.js` | `assetLogo.php`, `svgLogo.php` (Route in `trade.php`) |
| Domain-Liste (stellar.toml einer Domain) | `domainListing.js` | `domainListing.php` (Route in `trade.php`) |
| Bugtracker, Admin | `server.js`, `requestGuard.js` | `bugreport.php`, `admin.php`, `admin_session.php`, `requestGuard.php` |
| SSRF-Schutz | `ssrfGuard.js` | `ssrfGuard.php`, `dnsResolve.php` (DNS mit Frist) |
| CORS, Header | `corsConfig.js`, `securityHeaders.js` | `cors.php`, `securityHeaders.php` |
| Netze | `stellarNetworks.js` | `stellarNetworks.php` |

- **Lokale Entwicklung mit Node.** Bugreports samt Kontakt-E-Mail liegen standardmässig in
  `data/bugreports.json`. Die Datei enthält die Berichte und den zuletzt vergebenen ID-Zähler `lastId`.
  Multisig-Jobs liegen separat in `data/multisig_jobs.json`. Für eine vollständige Sicherung des lokalen
  Bestands beide JSON-Dateien am tatsächlich konfigurierten Speicherort sichern. Zur Wiederherstellung die
  Dateien bei gestopptem Node-Backend zurückkopieren und das Backend starten. Die Berichte sind anschliessend
  über den angemeldeten Bugtracker-Admin abrufbar.
- **Produktion mit PHP.** `api/bugreport.php` schreibt und liest Bugreports samt Kontakt-E-Mail per PDO in MySQL.
  `api/_config.php` bestimmt den Datenbankzugang und über `DB_TABLE_BUGREPORTS` die Tabelle, standardmässig
  `bugreports`. Die vollständige produktive Sicherung umfasst die Dateien unter `api/data/` (darunter
  `multisig_jobs.json`, `challenges.json` und `signers_cache_v2.json`) und einen MySQL-Dump der
  konfigurierten Bugreport-Tabelle mit Definition und Daten.
  Zugangskonfiguration separat geschützt aufbewahren. Für die Wiederherstellung die JSON-Dateien an ihren
  Speicherort zurückspielen und den Dump in die konfigurierte Datenbank importieren. Der angemeldete
  Bugtracker-Admin liest die wiederhergestellten Meldungen aus dieser Tabelle.

`data/` und `api/data/` sind per `.htaccess` gegen direkten HTTP-Zugriff gesperrt. Die Laufzeitdaten liegen
ausserhalb der Versionsverwaltung.

## Ablauf Multisig-Job

```
Ersteller           Backend                         Signer B
   │ Tx bauen (lokal)  │                                 │
   │── POST /jobs ────▶│ prüft XDR, Netz, Quelle,        │
   │◀── Job-ID, Token ─│ Zeitfenster                     │
   │                   │                                 │
   │                   │◀── POST /jobs/:id/challenge ────│
   │                   │──── Nonce ─────────────────────▶│ signiert skm:token:+Nonce
   │                   │◀── POST /jobs/:id/token ────────│ mit Signatur und Nonce
   │                   │ verbraucht genau diese Nonce,   │
   │                   │ prüft Signatur + Signer live    │
   │                   │──── Token ─────────────────────▶│
   │                   │──── Job (XDR) ─────────────────▶│ prüft Hash/Quelle, zeigt alles an,
   │                   │◀── merge-signed-xdr ────────────│ signiert lokal
   │                   │ übernimmt nur Signaturen        │
   │                   │ aktueller Signer, max. 20       │
   │                   │── Schwelle erreicht: einreichen ─▶ Horizon
```

Zustände: offen, bereit, eingereicht (Erfolg/Fehler), abgelehnt, abgelaufen, veraltet (Sequence verbraucht).
Endzustände nehmen keine Signaturen mehr an.

## Build und Deploy

- `npm run dev`: Node-Backend und Vite-Frontend lokal.
- `npm run start-build`: Produktions-Build, erzeugt auch `dist/.htaccess` mit den Security-Headern.
- `npm run deploy`: Build plus rsync in die Produktion, mit Dry-Run und Rückfragen. `api/vendor/` lädt der Deploy
  in einem eigenen Schritt hoch (lokal `composer install --no-dev` nach `composer.lock`, Vergleich über
  `vendor/composer/installed.json`, Upload nach `vendor_next/`, Tausch, Prüfung, bei Fehler Rücktausch). Manuell
  bleibt nur `api/_config.php`. `api/composer.json` setzt `config.platform.php` auf die PHP-Version von cyon.

## Tests

- Backend: `npm test` (Node), `for f in test/*.test.php; do php "$f" || break; done` (PHP). Meist als Paare.
- Frontend: `cd frontend && npm test` (Vitest).
- i18n: `node scripts/i18n_ci_check.js`, Pipeline-Tests unter `frontend/src/locales/`.
- CI: `.github/workflows/i18n-and-lint.yml`.
