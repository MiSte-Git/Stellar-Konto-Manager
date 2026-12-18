# Tests

Drei Ebenen. Jede hat einen festen Zweck und eine feste Auslösung.

| Ebene | Befehl | Dauer | Wann |
|---|---|---|---|
| Backend (Node) | `npm test` | Sekunden | bei jedem Deploy (`test:report`) |
| Backend (PHP) | `for f in test/*.test.php; do php "$f" \|\| break; done` | Sekunden | bei jeder Backend-Änderung |
| Frontend (Vitest) | `cd frontend && npm test` | Sekunden bis Minuten | bei jedem Deploy |
| E2E gegen Testnet (Playwright) | `npm run test:e2e` | ca. 1–3 Minuten | automatisch bei jedem Frontend-Deploy |

## E2E-Tests (Testnet)

Ordner `e2e/`. Die Tests steuern die echte App (Vite lokal) gegen das Stellar Testnet und prüfen den Zustand
danach direkt bei Horizon. Sie sind die Wiederholung der manuellen Online-Tests.

- **Fixtures:** `e2e/setup/fixtures.mjs` legt bei jedem Lauf frische Konten per Friendbot an (`main`, `lp`, `cb`,
  `issuer`), gibt die Test-Assets SKMA/SKMB aus, stellt einen Markt und einen Pool XLM/SKMA. Die Keys stehen nur
  in `e2e/.fixtures/run.json` (nicht versioniert, nur Testnet).
- **Helfer:** `e2e/helpers.mjs` (App öffnen, Konto laden, Menü, Signieren mit Testkey). Selektoren nutzen die
  sichtbaren deutschen UI-Texte. Ändert sich ein Text, schlägt der Test fehl: Spec anpassen, nicht den Test
  abschwächen.
- **Start:** `npm run test:e2e` (alle Specs, schreibt `e2e/.last-run.json`) oder `npm run test:e2e -- sendLock`
  (nur passende Specs, zählt nicht als Stand für den Deploy). Einmalig `npx playwright install chromium`.
- **Offline:** `E2E_OFFLINE=1 npm run test:e2e` führt Kontoschutz und Einstellungen ohne Testnet-Fixtures aus.
  Modus, ausgewertete Specs und Ergebnis stehen für Offline-Gesamtläufe in `e2e/.results/last-offline-run.json`.
  Testnet-Gesamtläufe halten diese Angaben separat in `e2e/.last-run.json` fest.
- **Backend:** Die App im Test spricht nur das lokale Backend an (Dev-Proxy bzw. eigene Instanz der Multisig-Specs,
  `e2e/setup/multisigBackend.mjs`). `scripts/run-e2e.js` entfernt deshalb `VITE_BACKEND_URL`, das der Deploy für den
  Build auf das Produktions-Backend setzt. Sonst gingen API-Anfragen der Tests an Produktion, und das Umleiten der
  Multisig-Routen scheitert an `route.continue: New URL must have same protocol` (Fund 06.12.).
- **Log und Bericht:** Nach jedem Lauf gibt es eine Zusammenfassung in der Konsole (ok/rot, Gesamtdauer, die drei
  langsamsten Tests, Fehler mit erster Meldungszeile, flaky Tests). Dauerhaft liegt alles unter `e2e/.results/`
  (nicht versioniert): `history.log` (eine Zeile je Test und Lauf: Zeit, Commit, Ergebnis, Dauer, Versuche, Datei,
  Name, bei Fehlern die erste Meldung), `report/` (HTML, `npx playwright show-report e2e/.results/report`) und
  `artifacts/` (Screenshots und Traces fehlgeschlagener Tests, `npx playwright show-trace <trace.zip>`). Ein Test,
  der erst im zweiten Versuch besteht, ist „flaky“: meist Netz oder Friendbot, bei Wiederholung im Verlauf prüfen.
- **Netz:** Horizon und Friendbot müssen erreichbar sein. Bei Friendbot-Problemen den Lauf später wiederholen,
  kein Fehler der App.
- **Deploy:** Bei Frontend-Änderungen startet der Deploy die Testnet-Suite automatisch. Voraussetzung für die
  Freigabe ist der Bericht aus diesem Lauf mit mindestens einem Test pro Spec und einem bestandenen letzten
  Versuch für jeden Test. Ein Offline-Modus, fehlende Fixtures, ein fehlender Bericht oder übersprungene Tests
  stoppen den Deploy. Für Notfälle wie einen Ausfall von Friendbot erlaubt `SKIP_E2E=1 npm run deploy` den Deploy
  ohne Testnet-Freigabe. Die Konsole zeigt den letzten dokumentierten Testnet-Lauf als historischen Stand und
  `deploy.log` hält die Ausnahme als `e2e=bypassed` fest.

### Abdeckung

Jede Zeile nennt Funktion und Spec. Neue oder geänderte Abläufe, die Geld bewegen oder Schlüssel betreffen,
brauchen hier einen Eintrag (Regel 9 in [AGENTS.md](../AGENTS.md)). Der Test `test/e2eCoverage.test.js` prüft,
dass jede Spec in dieser Tabelle steht und jede genannte Datei existiert.

| Funktion | Spec |
|---|---|
| Meine Trustlines / Trustlines vergleichen mit Pool-Shares-Konto (Regression 12.11.2026); Vergleich main mit lp: SKMA und SKMB nicht löschbar (Bestand), nichts vorgewählt, keine Secret-Abfrage; Vergleich lp mit main: SKMB (lp ohne Bestand) wird in Meine Trustlines vorgewählt, Übersicht zeigt nur SKMB, Abbrechen (TO-8) | `e2e/specs/trustlines.spec.mjs` |
| Claimable Balance einlösen, Batch-Convert (Assets ohne Trustline nach XLM) | `e2e/specs/claimable.spec.mjs` |
| Liquidity Pool: laden, einzahlen, Pool-Ansicht `/trading/pools/<id>` (Position, Gebühren-Tabelle, Hinweis), dort 100 % abheben ohne Trustline-Entfernung; Meine Trustlines: an den Pool gebundene Trustline nicht wählbar, Pool-Trustline mit 0 Shares entfernen, danach nicht mehr gebunden; zweite Runde: einzahlen und 100 % abheben mit Pool-Trustline entfernen in derselben Transaktion | `e2e/specs/liquidity.spec.mjs` |
| Konto erstellen: Guards für ungesicherte Schlüssel (Rückfrage im Dialog der App beim Menüwechsel, Browser-Zurück und Impressum-Link: Bleiben, Escape, Trotzdem verlassen, kein Browser-Dialog), Netzwechsel | `e2e/specs/accountGuards.spec.mjs` |
| Einstellungen: Verläufe löschen, Scam-Statistik zurücksetzen | `e2e/specs/settings.spec.mjs` |
| Sendesperre über Tabs, Warten abbrechen | `e2e/specs/sendLock.spec.mjs` |
| Betragsfeld mit Tausendertrennern (Zahlung senden, gilt für alle Betragsfelder über `AmountInput`): Tippen mit echten Tasten, Rücktaste am Trenner, falsche Dezimaltaste, mehrdeutiges Einfügen aus der Zwischenablage, Rückgängig, voller Betrag im Prüfdialog, Abbrechen ohne Senden. Zeitzone Berlin (de-DE). Regeln und Randfälle in `utils/__tests__/amountInput.test.js`, Komponente in `components/__tests__/AmountInput.test.jsx` | `e2e/specs/amountInput.spec.mjs` |
| XLM-Lookalike: Token mit dem Code XLM neben nativem XLM (Fixture-Konto `look`, Pool natives XLM / Token XLM). Zahlung senden: Auswahl mit „XLM (nativ)“ und dem Token mit Herausgeber und Abzeichen-Text, Hinweis unter der Auswahl, Prüfdialog mit Herausgeber und Abzeichen, Abbrechen ohne Senden. Pool-Ansicht: Titel und Hinweis, Gegenprobe normaler Pool. Sammelzahlung: Token XLM an den Herausgeber, Auswahl und Prüfung markiert, keine Sperre (Review NL-14), nichts gesendet. Logik in `utils/stellar/__tests__/nativeLookalike.test.js`, Komponente in `components/ui/__tests__/AssetName.test.jsx` | `e2e/specs/nativeLookalike.spec.mjs` |
| Sammelzahlung (eigener Menüpunkt ohne geladenes Konto): Liste prüfen und zwei Zahlungen senden (Ergebnis, Guthaben der Empfänger); Anhalten nach der laufenden Zahlung, die zweite wird nicht gesendet (erstes Senden per `page.route` verzögert, Liste im localStorage vorbelegt); CSV-Import mit Vorschau, Fehlerzeile, Anhängen und Prüfen ohne Senden | `e2e/specs/batchPayment.spec.mjs` |
| Sammelzahlung CSV-Export: Roundtrip Liste zu Import, Formelschutz, Secret ergibt keine Datei, Bericht nicht importierbar (Unit); Knöpfe, Download-Inhalt und Secret-Gegenprobe im Dialog (Komponente). Kein E2E: kein Netz und kein Senden, Download in jsdom abgefangen | `utils/batchPayment/__tests__/batchCsvExport.test.js`, `components/wallet/__tests__/BatchPaymentPanel.test.jsx` |
| Trading mit gemerktem Session-Key: Limit-Order und Swap ohne Key-Dialog, ohne Haken Merken fragt der Dialog wieder (die Asset-Suche des Backends ist im Spec nachgebildet, Senden läuft echt gegen Testnet) | `e2e/specs/trading.spec.mjs` |
| Wallet-Assets: Pool-Anteile mit Paar und Gegenwert, Filter nach Code. Asset-Detailseite: Wallet → Details zeigt Saldo und Fakten, Handeln öffnet Token suchen und handeln mit vorbelegtem Asset, kaputter Link zeigt Hinweis. Token suchen und handeln: Kontoliste (Modus Im Konto) mit Filter und den Modi Alle zeigen, Ausblenden, Nur diese zeigen, Pool-Karte ohne Aufklappen, Handeln öffnet die Detailansicht (Asset-Suche, Fakten und StellarExpert des Backends nachgebildet). Schmaler Bildschirm (360 px): Zeitraum-Knöpfe auf XLM- und Token-Seite ohne waagerechtes Scrollen (hart geprüft), „1 Jahr“ sichtbar und klickbar, Tooltip am letzten Punkt bleibt in der Grafik, Signierstatus öffnet sein Hinweisfeld per Tippen im Fenster, Escape und Tab aus dem Status schließen es (Kurs-API `/api/price` nachgebildet) | `e2e/specs/assetDetail.spec.mjs` |
| Multisig-Job ablehnen mit Pflichtgrund (J2): Tresor mit drei Signern frisch im Testnet, Job über ein eigenes Node-Backend (leerer Datenordner, freier Port, `/api/multisig/*` per `page.route` umgeleitet, Signer live gegen Horizon Testnet, Ausgabe in einer Temp-Datei und bei Fehlschlag am Test; gemeinsamer Helfer `e2e/setup/multisigBackend.mjs`), Job mit dem Key öffnen, Dialog mit Fokus auf Abbrechen, Hilfetext „jeder, der die Kontoadresse kennt“, Knopf gesperrt bei zu kurzem Grund, Secret-Key-Muster (mit Leerzeichen und mit Bindestrichen) und Bidi-Steuerzeichen, gültiger Grund mit Zähler, Ablehnung mit Signer, Zeit und Grund im Kasten, im Backend getrimmt gespeichert und in der Liste ohne Token lesbar, Job bleibt offen. Zweiter Test: Signer B lädt sein Konto und sieht Ablehnung und Grund des Tresors als Text des Signers. Nichts gesendet. Regeln in `utils/multisig/__tests__/declineReason.test.js`, Anzeige und Dialog in `pages/__tests__/MultisigJobDetail.test.jsx` | `e2e/specs/multisigDecline.spec.mjs` |
| Multisig-Job löschen mit Export (J1, Review J-6): Tresor wie oben, Job per API von Master und B abgelehnt (`rejected`, sofort löschbar). In der Liste Auswahl, Key, Löschen: Download per `waitForEvent('download')` vor jeder Löschanfrage, Dateiname mit Netz, Konto und `loeschung`, Inhalt genau der Job, ohne `accessToken`, `txXdrCurrent`, `txXdrOriginal` und Secret, mit den Gründen; danach eigene Rückfrage mit Fokus auf Abbrechen; Abbrechen löscht nichts und leert das Key-Feld, im zweiten Durchgang löscht Jetzt löschen genau den exportierten Job (Backend-Liste ohne ihn). Nichts gesendet | `e2e/specs/multisigDeleteExport.spec.mjs` |
| Smoke-Crawl: jeder Menüpunkt öffnet ohne Absturz (Konto mit Trustlines/Pool-Shares und Konto mit Offers) | `e2e/specs/smoke.spec.mjs` |

### Noch nicht abgedeckt (bewusst, bei Bedarf ergänzen)

- Zahlung senden mit Ergebnis, unklarer Status (Netz sperren), Trading mit Multisig, Multisig-Job mit
  zweitem Signer, Xdr-Export, Bugreport (sendet echte Mail), Mainnet (nie automatisch).
- LP Stufe 4 (Erklärung, Glossar Pool Shares, Info-Icons): `components/liquidity/__tests__/poolGlossary.test.jsx` (Aufklappen, Gebühren-Fallback für ungültige Werte, Beispiel Impermanent Loss nachgerechnet, kein Renditeversprechen, Glossar-Links mit Anzeigetitel, Fallback in Englisch, Icon-Modi link/inApp/newTab, Name und Trefferfläche, MainMenu-Gegenprobe, Glossar-Modus aus dem Dialograhmen, alle gruppierten Glossar-Einträge mit deutschem Titel); dazu Smoke-Tests der Erklärung in `LiquidityPoolsPage.test.jsx` und `LiquidityPoolDetailPage.test.jsx` sowie das Icon mit neuem Tab in den Dialogtests Einzahlen, Abheben und Pool-Trustline entfernen. Das Öffnen von details/summary per Tastatur ist Browserverhalten und in jsdom nicht testbar.
- Memo-Pflicht und Fee-Bump-Ablehnung sind als Unit-Tests abgedeckt (`memoRequired.test.js`, Multisig-Tests).
- Reserve-Prüfung in Multisig verwalten (Bündel 5 Teil D): `utils/multisig/__tests__/signerReserve.test.js` (Rechnung, unlesbare Felder, Fee, Base Reserve, Zählung der Operationen) und `pages/__tests__/MultisigEditPage.reserve.test.jsx` (Hinweis, Sperre, frische Prüfung beim Bauen, Base Reserve vom Ledger). Kein E2E: Ein Reserve-Fehlschlag lässt sich gegen das Testnet kaum gezielt auslösen.
- SSRF-Schutz (Review Fable F-7): gemeinsame Fälle in `test/assets/ssrf-addresses.json`, geprüft von
  `test/ssrfGuard.test.js` und `test/ssrfGuard.test.php` ohne Netz (DNS und `fetch` ersetzt).
- DNS mit Frist im SSRF-Schutz (Review HD-11): `test/assets/dns-responses.json` mit Antwortpaketen (`packets`, nur
  PHP-Parser) und Ergebnissen je Abfrage (`flows`, Node und PHP). `test/dnsResolve.test.php` prüft Parser, Ablauf
  mit Transport im Speicher und die harte Frist mit echtem Socket gegen `test/helpers/fakeDnsServer.php` auf
  127.0.0.1; `test/ssrfGuard.test.js` ersetzt `resolve4`/`resolve6` über `test/helpers/dnsResolverMock.js`.
- IDN-Hosts im SSRF-Schutz (Review DF-6): Teil `names` der Fixture mit IDN-Fällen (Node über
  `new URL(...).hostname`, PHP über `skm_ascii_host` und `resolve_safe_fetch_target`). `test/idnPinning.test.php`
  belegt mit echtem curl und Stream gegen `php -S` auf 127.0.0.1 und Namen unter `.invalid`, dass curl nur die
  ASCII-URL sieht und über den Pin verbindet (kein zweiter Lookup), Weiterleitungen über `CURLINFO_REDIRECT_URL`,
  TLS mit eigenem Zertifikat für den ASCII-Host (curl und Stream, Gegenprobe mit falschem Namen,
  `test/helpers/tlsEchoServer.php`) und fail-closed ohne intl (`-d disable_functions=idn_to_ascii`).
  Node prüft den Inhalt von `xn--`-Labels gegen die Abbildung der Laufzeit; `test/ssrfGuard.test.js` deckt alle
  Cherokee-Labels der Laufzeit in beiden Schreibweisen ab (Review SGG-11).
- Challenges eines Signers ersetzen oder verbrauchen (Sabotage durch Dritte): gemeinsame Fälle in
  `test/assets/challenge-cases.json`, geprüft auf Store-Ebene in `test/challengeStore.test.js` und `.php` und über
  HTTP in `test/challengeCases.test.js` und `.php` (Token, Ablehnen, Löschen; mehrere offene Challenges je Signer,
  nur die mitgeschickte Nonce wird verbraucht, Bindung an Job und Signer, Obergrenze je Signer, kaputte Nonce im Body).
  `signer` und `signature` nur als String (Fixture-Abschnitt `bodyTypes`): `test/challengeBodyTypes.test.js` und
  `.php`, eigene Dateien wegen des Rate-Limits von `POST /challenge` (20 je Minute und IP).
- Rate-Limits je IP (R-8): gemeinsame Budgets in `test/assets/rate-limits.json`. `test/rateLimitAreas.test.php`
  prüft je PHP-Bereich Budget, IPv6 je /64 und IPv4-mapped sowie die Fehlversuche des Admin-Logins (Fenster ab dem
  ersten Fehlversuch, Verdrängung nach frühestem Ablauf, Sperre auch ohne öffenbare Lock-Datei; Zeitstempel über
  vorbefüllte Dateien, kein `sleep`),
  `test/rateLimitRoutes.test.php` Status, Fehlercode und `Retry-After` an Federation, Job anlegen, Jobliste und
  Admin-Login (Sperre und Freigabe) per HTTP, `test/jobListRateLimit.test.js` dasselbe Budget für die Liste in Node
  (IPv6 in-process, Einbindung über `server.js`). Bugreport anlegen nur über die Funktion und den Quelltext, weil
  vor dem Limit die DB-Verbindung steht. Logo: Budget in `rateLimitAreas.test.php` und `rateLimitRoutes.test.php`,
  in Node `test/assetLogoRoute.test.js` (IPv6 in-process, Einbindung über `server.js`, 400 und 429 `no-store`).
- Logo-Proxy: gemeinsame Fälle in `test/assets/asset-logo.json` (Bildköpfe als hex, image-URLs, ganzer Ablauf mit
  Stubs, Header, Grenzwerte, `transientErrors` für die Fehlergruppen no-store gegen eine Stunde mit Gegenprobe je
  Gruppe), geprüft von `test/assetLogo.test.js` und `test/assetLogo.test.php` ohne Netz. Abbruch
  beim Lesen: Node mit gestreamtem Mock (`readBytesWithLimit`), PHP mit echtem curl gegen einen lokalen `php -S` in
  `test/ssrfGuard.test.php` (`skm_curl_size_limit_callbacks`); dort auch die Gesamtfrist des Stream-Fallbacks gegen
  einen tropfenden Server (`skm_stream_read_limited`). Ablehnung nach Hop-Header und `Sec-Fetch-Dest` sowie Code und
  Issuer aus der Anfrage: Fixture-Abschnitte `refusals` und `identityInputs`, über HTTP in
  `test/assetLogoRoute.test.js` und `test/rateLimitRoutes.test.php` (vor dem Limiter, kein Budget verbraucht).
- SVG im Logo-Proxy: `svgCases` (gültige Logos wie Circle USDC mit `mask` und `url(#m)`, Gradienten, `style` mit
  Klassen; Umgehungsversuche mit Groß-/Kleinschreibung, Präfixen, Entities, CSS-Escapes und -Kommentaren, CDATA, PI,
  DOCTYPE, ungültigem UTF-8, 256 KB plus 1) und `svgPerfCases` (256 KB böswillige Eingaben, unter 500 ms) in
  `test/assetLogo.test.js` und `test/assetLogo.test.php`. Gegenprobe: jede Regel aus `svgRules` wird im Produktivcode
  einzeln abgeschaltet (`sniffLogoImage(bytes, { svgDisabledRules })` bzw. `asset_logo_sniff($bytes, $rules)`),
  mindestens ein Fall muss dann kippen. Die Fälle `F-1` bis `F-3` stammen aus `review_svg_logo_opus.md`
  (CSS-Kommentare als Versteck, Verweisketten, Attributnamen mit leerem Präfix). Ob akzeptierte SVGs den Browser
  belasten, prüfen die Tests nicht; gemessen wurde von Hand mit Playwright und Chromium (Werte in `docs/SECURITY.md`).
- stellar.toml in Node und PHP gleich gelesen (Review LP-4): Fixture-Abschnitt `tomlCases` (Probefälle aus dem Review
  mit `probe: true`, Grenzfälle zu Datum, Zahlen, Escapes, Tabellen, ungültigem UTF-8 als `tomlHex`). Je Fall das
  gelesene Ergebnis als JSON und das Ergebnis von `/logo`, in `test/assetLogo.test.js` und `test/assetLogo.test.php`.
  Neue Fälle: Ergebnis zuerst mit der Node-Bibliothek erzeugen, dann prüfen, dass PHP dasselbe liefert.
  Verschachtelung: `tomlDepthCases` (genau an der Grenze, eins darüber, gemischt, 1 MB nur `[`, tiefe Tabellenköpfe
  und Punkt-Keys) als Bauvorschrift; `withoutLimit` ist die Gegenprobe mit aufgehobenen Grenzen
  (`parseCurrencySectionsFromToml(text, { maxDepth, maxStructureDepth })` bzw. die Parameter von
  `parse_currency_sections_from_toml`), auch für Knoten- und Key-Grenze. `utf8Cases`: ungültiges UTF-8 wie
  `Buffer.toString('utf8')`; der PHP-Test prüft den Ersatzweg ohne mbstring in einem Unterprozess mit `php -n`.
  Der PHP-Vergleich der TOML-Ergebnisse unterscheidet `{}` von `[]` (Erwartung als Objekte gelesen).
- Sperren in `api/.htaccess` (F-14): `test/apiHtaccess.test.js` startet einen lokalen Apache (`/usr/sbin/apache2` mit
  `mod_rewrite`, `mod_headers`, `mod_authz_core`, ohne PHP) gegen eine Kopie von `api/`; ohne Apache wird der Test
  übersprungen. `test/deployApiHtaccess.test.js` prüft die Abbruchregel im Deploy.
- Unklares Sendeergebnis eines Multisig-Jobs (`submit_unclear`, Review Fable F-2). Lokale Horizon-Mocks in
  `test/multisigSubmitUnclear.test.js` und `.php` liefern die POST-Antworten und die Ledger-Zeit für die spätere
  Klärung (`GET /`, R-1). Die Einordnung beim Senden prüfen alle drei Laufzeiten mit
  `test/assets/submit-classification.json`
  (`test/submitClassification.test.js` und `.php` sowie `submitTransactionSafely.test.js` im Frontend).
  SKM-03 und SKM-20 prüfen den Hash der direkten POST-Antwort und die Fehlercodes in allen drei Horizon-Feldern.
  `BatchPaymentPanel.test.jsx` prüft den Abbruch nach einer unklaren Zeile, die Sperre nach erneutem Öffnen
  und die spätere Klärung über den inneren Hash eines Fee-Bumps. `AssetSearch.ambiguous.test.jsx` prüft die
  gespeicherte Kontosperre und den Sequence-Pin. Ein lokaler Stub prüft den Versand ohne SEP-29-Prüfung
  (`test/multisigSubmitNoMemoCheck.test.js` und `.php`,
  `SKM_TEST_SUBMIT_REAL_URL`, R-5). Die Anzeige prüfen `MultisigJobDetail.test.jsx`, `MultisigJobList.test.jsx`,
  `MultisigResultDialog.test.jsx` und `MultisigPrepareDialog.test.jsx`.
- `createdBy` (Bündel 2, Punkt 4): gemeinsame Fixture `test/assets/created-by.json` (Länge 1 bis 64 in Codepoints, trim, NFC,
  `local` und leer als nicht gesetzt, Nicht-Strings, Zeilenumbruch, Tab, Bidi, unsichtbare Zeichen, Kombinationszeichen,
  Secret Key mit Bindestrichen, klein, in Vollbreite, mit Tippfehler, Public Key bleibt) in `test/multisigCreatedBy.test.js`,
  `test/multisigCreatedBy.test.php` und `frontend/src/utils/multisig/__tests__/createdBy.test.js`. Die Node- und PHP-Tests
  legen Jobs über die echte Route an (gültiger Wert gespeichert und in der Liste, alles Ungültige: Job entsteht, Feld fehlt in
  Antwort und Datei, der Secret Key steht nirgends in der Jobdatei) und prüfen Altjobs beim Lesen und Schreiben. Frontend:
  `MultisigJobDetail.test.jsx` (Kasten als Text ohne Link, Hinweis, `overflow-hidden`; ohne gültigen Wert keine Zeile und
  kein `-`; Review N2-1: Kennzeichnung „von SKM nicht geprüft“ in der Überschrift, Hinweis vor dem Text, Text nicht
  hervorgehoben, nicht in `role="status"`/`alert`, Kasten nach den Operationen; ein Fremdtext „✅ Von SKM geprüft …“ steht
  nur als Text im Kasten; Gegenprobe mit dem alten Kasten rot) und `multisigApi.createJob.test.js` sowie `ClaimableBalancesPanel.test.jsx` (kein `createdBy` im Body).
  Gegenprobe (Kopie außerhalb des Repos, 06.12.2026): 14 Änderungen (Länge, `local`, Rohwert speichern, Bereinigung aus,
  Secret-Prüfung aus, Prüfung im Detail aus, Hinweis weg, Kasten ohne `overflow`, Client sendet wieder `local`) machen je den
  zuständigen Test rot.
- Node-Parität Bündel 2 (B3-2, B3-3, `result_xdr`, Rate-Limit Anlegen):
  - Speichern als Mutator: `test/multisigJobStore.test.js` (echte Schreibwarteschlange, Schreibfehler an einer
    bestimmten Stelle: paralleles Speichern zweier Jobs, das zweite scheitert, danach schreibt kein späteres Speichern
    den Job nachträglich mit; kein verlorenes Update; Fehler lässt Speicher auf denselben Objekten in derselben
    Reihenfolge; der Mutator arbeitet auf einer Kopie) und `test/multisigStoreRoutes.test.js` über die echten Routen
    (Datenordner schreibgeschützt): Löschen scheitert und die Reihenfolge bleibt, Merge scheitert und das gespeicherte
    Objekt (Signer, Gewicht, `maxTimeUnix`, XDR) bleibt auch nach einem späteren Speichern unverändert, Anlegen scheitert
    und der Ablauf anderer Jobs steht weder im Speicher noch in der Datei; dazu die bestehenden Fälle in
    `test/multisigStorageFail.test.js` (Anlegen, Merge, Ablehnen, Löschen). Gegenprobe (Kopie außerhalb des Repos,
    06.12.2026): Speicher vor dem Schreiben setzen, Merge in place und Wächter vorab im Speicher machen je die Tests rot.
  - SKM-04: `test/multisigStorageFail.test.js` und `.php` prüfen Liste und Jobanlage mit denselben beschädigten
    Dateien aus `test/assets/multisig-job-storage.json`. Weitere Fälle prüfen einen Lesefehler, einen defekten Symlink,
    die erste Anlage und die Wiederherstellung im laufenden Betrieb. Nach abgelehnter Anlage müssen die Bytes identisch sein.
  - Fix-Runde Review Bündel 2 (N2-2 bis N2-4, N2-8):
    - Lock-Fehler (N2-2): `test/jsonFileStore.test.js` ersetzt `proper-lockfile` je Test: `release()` wirft nach dem
      `rename` (Schreiben gilt, Fehler geloggt, Store meldet `ok` und Speicher gleich Platte), Datei fehlt und der Lock
      scheitert (der Job-Store meldet `ok: false`, die Jobdatei fehlt weiterhin).
    - Erster Zugriff nach dem Start (N2-3): `test/multisigLoadWait.test.js` verzögert das Lesen der Jobdatei um 1,5 s
      (`test/helpers/slowMultisigLoad.js`, `SKM_TEST_MULTISIG_LOAD_DELAY_MS`) und schickt sofort nach dem Start ein
      Anlegen bzw. eine Liste: Die Datei behält alle Jobs, die Liste liefert die gespeicherten.
    - Veralteter Stand (N2-4): `test/multisigStaleWrite.test.js`: Horizon antwortet für das Job-Konto erst nach 5 s
      (`delayMs` je Konto in `test/helpers/horizonAccountsMock.js`), in der Zeit setzt der Wächter eines anderen Anlegens
      die wartenden Jobs auf `expired`; Merge, Merge mit Senden und Ablehnen antworten 409 `expired`, schreiben nichts
      und senden nicht. Dazu der Altjob ohne Zeitgrenze, älter als 7 Tage: Merge 409 `expired`, nicht gesendet. PHP:
      `test/multisigStaleWrite.test.php` (Altjob, Gegenprobe frischer Job wird gesendet; den Wettlauf gibt es in PHP
      nicht, Merge und Ablehnen entscheiden unter dem Dateilock).
    - B3-2 über die Routen (N2-8): `test/multisigStoreRoutes.test.js` lädt `test/helpers/failMarkedWrite.js`
      (`SKM_TEST_FAIL_WRITE_MARKER`: Schreiben mit dieser Markierung scheitert gezielt): Ablehnen scheitert parallel zu
      einem gelingenden Löschen, die Ablehnung steht weder auf der Platte noch in der Liste, auch nicht nach einem
      weiteren Schreiben.
    - Gegenprobe (06.12.2026): mit dem jeweils alten `jsonFileStore.js`, `server.js` bzw. `api/multisig.php` sind die
      neuen Tests rot (N2-2: 4 von 4, N2-3: 2 von 2, N2-4: Node 2 von 2, PHP 4 von 6; N2-8 gegen den Stand vor
      Bündel 2 rot).
  - `result_xdr`: `test/horizonSubmit.test.js` (Stub: gleiche Methode, gleicher Pfad, Content-Type und Body wie das SDK,
    verglichen gegen `Horizon.Server#submitTransaction`; das SDK wirft bei kaputtem `result_xdr`, das eigene POST nicht;
    Fehlerform `response.status`/`.data`; kein Konto-Abruf vor dem POST) und `test/multisigSubmitResultXdr.test.js` (Route
    gegen den Stub: 200 mit Hash und kaputtem `result_xdr` ergibt `submitted_success`, ohne Hash `submit_unclear`, 400 mit
    Codes `submitted_failed`, 504 `submit_unclear`). Gegenprobe: Senden über das SDK macht beide rot. Der Mock ersetzt
    das Senden über `horizonSubmit.postTransaction`; PHP deckt dieselben Fälle über die Fixture ab.
  - Rate-Limit: `test/jobCreateRateLimit.test.js` (Budget wie in der Fixture `rate-limits.json` und wie die Konstanten
    in `api/multisigJobsGuard.php`, 429 mit `retryAfter` und Header, andere IP und anderes /64 eigenes Budget, gezählt
    vor der Prüfung auch bei kaputtem JSON, Routen unter `:id` nicht begrenzt, Limiter steht vor `express.json()`);
    PHP: `test/rateLimitAreas.test.php` und `test/rateLimitRoutes.test.php`. Testdateien, die mehr als 20 Jobs in einem
    Lauf anlegen (`multisigAccountMismatch.test.js`), setzen `SKM_TEST_NO_JOB_CREATE_LIMIT=1`. E2E: keine neue Spec, die
    beiden Multisig-Specs laufen gegen Node und legen nur wenige Jobs an.
- Außerhalb von SKM gesendete Jobs (ADR 0014): gegen das echte Testnet nicht wiederholbar automatisiert (Fee-Bump-Probe
  einmalig von Hand, 16.11.2026). Gemeinsame Fixture `test/assets/external-submit.json`: reine Funktionen (Kandidat,
  Datensatz, Ergebnis, Reihenfolge samt signiert vor unsigniert, Endzustand mit freier Sequence) in
  `test/externalSubmit.test.js` und `.php`, Routen (gefunden Erfolg und Fehlschlag,
  Fee-Bump-Hülle, sicher nicht gefunden, Widerruf vor und nach der Marge, auch nach `expired` des Wächters,
  Horizon-Fehler, `successful` fehlt, Sequence nicht verbraucht, schon geprüft, Konto unbekannt, Endzustand mit freier Sequence nach
  der Marge und Gegenprobe, Altjob vor K1 mit Sequence der Tx-Quelle und Gegenprobe, `ledgerCheckPending` je Fall,
  untergeschobene unsignierte Jobs gegen einen signierten Kandidaten und Gegenprobe, Budget mit mehr als 5 Kandidaten, gelöschter Job und Merge während der Abfrage, Anlegen einer toten Transaktion abgelehnt, Löschen vor der
  Klärung abgelehnt, nie gesendet) in `test/multisigExternalSubmit.test.js` und `.php` gegen den Horizon-Mock bzw.
  -Stub. Wirkung des ersten Lesens je Route (Review SGF-15): `test/multisigFirstRead.test.js` und `.php` mit den
  Abschnitten `firstReadCases` und `firstReadRaceCases` derselben Fixture; jeder Fall aus frischem, zeitlich stimmigem
  Stand (Node je Fall eigener Serverstart, PHP Datei je Fall neu), einmal Detail zuerst, einmal Liste zuerst, Antwort
  und Datei direkt nach dem ersten GET (Marker, Status, `ledgerCheckPending`, `liveCheckIncomplete` der Liste,
  Abfragen, nie gesendet). Fälle: offen unter der Schwelle und fertig mit fremder Quelle, Ledger-Zeit 60 und 61 s nach
  `maxTime`, Ledger-Zeit unlesbar oder 503, Konto-Sequence fehlt, Gegenproben mit verbrauchter Sequence; Wettläufe
  während des Ledger-Abrufs (Merge speichert `expired`, Löschen über die Route) ohne Überschreiben durch die alte
  Klärung. Der Horizon-Stub kennt dafür `delayMs` auch für GET /; im Wettlauf halten Node-Mock und PHP-Stub den
  Ledger-Abruf per `releaseFile` an (höchstens 15 s), bis der Test nach Merge bzw. Löschen freigibt (Eintritt im
  Root-Log, Detail noch offen, Review SGG-16; PHP-Stub mit vier Workern), und prüfen Detail 200 mit Job-ID und
  `responseStatus`, Datei und folgenden GET. Gegenprobe über gezielte Fehler im Code (Grenze
  `>=`, ohne Statusvergleich, fehlende Ledger-Zeit als vorbei, leere 503-Antwort im Detail).
  Konto-Sequence in Schreib- und Lesewegen (Review SGG-1, SGG-2): `test/multisigAccountSequence.test.js` und `.php` mit
  `test/assets/account-sequence-routes.json`; zehn Rohwerte (Feld fehlt, null, 101.9, 0101, 0x64, 1e2, bad, Zahl 101,
  101, 100) je mit Anlegen, Merge mit und ohne neue Signatur, Lesen und Löschen über die echten Routen (Status, Datei,
  Sendeversuche, Marker, `ledgerCheckPending`, Hashabrufe), danach bei unbekannten Werten mit verbrauchter Sequence
  genau ein Hashabruf; unbekannt mit abgelaufener Zeit bleibt 409. Der Node-Mock liefert dafür auch
  `accounts().accountId().call()` mit dem Rohwert. Gegenprobe: alter Code bzw. SDK-Normalisierung rot.
  Anzeige in `MultisigJobDetail.test.jsx` (auch keine Signier-Aufforderung zu fremder Quelle im Endzustand),
  `MultisigJobList.test.jsx` und `multisigErrors.test.js`. PHP-Tests ohne Netz: `https_proxy=http://127.0.0.1:9`
  vor dem Aufruf sperrt ausgehendes HTTPS (alle grün, Stand 16.11.2026).
- Testdaten nach Serverform (Review SGF-14): Der Merge-Mock in `MultisigJobDetail.test.jsx` (`serverMerge`) meldet Erfolg
  mit F-3-Ergebnis (`submittedResult` mit Hash und Ledger) und lässt bei fremder `op.source` den Job `ready_to_submit`
  ohne Senden (ADR 0013), mit eigenen Kontrolltests. Fremd ist wie in beiden Servern das Basiskonto von Tx-Quelle und
  `op.source` (M-Adresse zählt als ihr G-Konto), geprüft mit `test/assets/foreign-op-sources.json` (SGG-13). Der
  SGE-20-Test ist ein reiner UI-Test; dass ein Job mit fremder Quelle nie gesendet wird, belegen Mock-Kontrolltest und
  `test/multisigForeignOpSource.test.js` und `.php` (SGG-14). Jobs mit fremder Quelle sind feste Transaktionen (Hash und Signatur
  einmal je Datei, SGE-20 läuft über eine Sekundengrenze). Positive Klärungen tragen `resolvedAt` und `ledgerCheckedAt`,
  Zugriffstokens sind kanonische Kodierungen von 32 Testbytes (Node base64url 43 Zeichen, PHP 64 Hex). In
  `SendPaymentPage.test.jsx` merkt sich eine durchlässige Hülle um `MultisigResultDialog` die Props, damit das
  behaltene XDR einer verworfenen Anlage direkt verglichen werden kann.
- Wirkungen je Rolle im Job-Detail (Review SGE-16, SGF-13): `frontend/src/pages/__tests__/MultisigJobDetail.effects.test.jsx`
  mit echtem Challenge-Helfer und kanonischer 32-Byte-Nonce, simuliert ist nur der Transport. Gezählt wird jede Signatur
  an `Keypair.prototype.sign` nach Inhalt (`skm:token:`, `skm:decline:`, Transaktionshash), dazu Einlösungen,
  Ablehnungs-POSTs, Merges und Schreibvorgänge in `stm.session.secrets.*`; Rollen Signieren, Öffnen, Ablehnen mit und
  ohne Merken, Sperre während der Challenge je Rolle, Tokens in Node- und PHP-Form. Unter jsdom reicht der Spy die
  Bytes als `Uint8Array` weiter (anderer Realm). Gegenprobe: `hoisted.doubleSign` lässt den Helfer doppelt signieren.
- Grund beim Ablehnen (J2): gemeinsame Fixture `test/assets/decline-reason.json` (Trim, NBSP, NFC, 200/201
  Codepoints, Emoji, alle Bidi- und unsichtbaren Zeichen, Steuerzeichen, Zeilen- und Absatztrenner, Secret Key auch im
  Satz, mit Leerzeichen und NBSP, S plus 54 Zeichen, Public Key, Link, HTML, Nicht-Strings; seit Review J-1 bis J-4
  auch der Testkey mit Bindestrich, Punkt, Schrägstrich, Unterstrich, Komma, in Vollbreite und klein geschrieben
  (alle abgelehnt), Gegenproben ohne gültige Prüfsumme und mit Public Key in Gruppen (angenommen), Hangul Filler,
  U+2800, CGJ, Variation Selector, private und nicht vergebene Codepoints, mehr als 3 Kombinationszeichen, U+0085,
  U+2028 und U+2029 an den Enden) in
  `test/multisigDecline.test.js` und `.php` (dazu: Pflicht, `invalid_reason` vor dem Verbrauch der Challenge und
  dieselbe Nonce danach gültig, Ersetzen beim erneuten Ablehnen, `dropDeclinesOfCollected` behält den Grund,
  Altwerte beim Lesen verworfen, Jobdatei beim Schreiben bereinigt, Secret Key mit Bindestrichen und unsichtbarer
  Grund über die Route 400, Liste ohne Token liefert `reason` bewusst mit (Review J-2); einzelne Surrogate nur Node)
  und im Frontend
  `utils/multisig/__tests__/declineReason.test.js`. Dialog (Fokus auf Abbrechen, Zähler, Knopf erst mit gültigem
  Grund, Bidi-, Tab- und Secret-Key-Gegenproben, `invalid_reason` lesbar) und Anzeige (Kasten, nur Text, Altdaten,
  ungültiger Grund aus dem Backend nicht angezeigt, Kasten mit `overflow-hidden`, Hilfetext nennt die Lesbarkeit) in
  `MultisigJobDetail.test.jsx`. Gegenprobe Frontend: ohne die Cf- und Secret-Prüfung scheitern 29 Fälle. Gegenprobe
  Review J1/J2 (06.12.2026): ohne `containsSecretKey`, ohne Default_Ignorable/Co/Cn/U+2800, ohne die Grenze für
  Kombinationszeichen oder mit `\v` statt `\x0B` im PHP-Trim wird jeweils Node, PHP bzw. Frontend rot. E2E:
  `e2e/specs/multisigDecline.spec.mjs` (auch Sicht eines zweiten Signers und Gegenprobe mit Bindestrichen).
- Aufbewahrung gesendeter Jobs (J1, 90 Tage): im Testnet nicht abwartbar. Gemeinsame Fixture
  `test/assets/delete-retention.json` (genau 90 Tage, eine Sekunde davor, Zeitzone, Bruchteile, fehlender oder
  kaputter `submittedAt`, kein lesbarer Zeitpunkt, Jahr über 9000 nicht lesbar (Review J-10), extern gesendet,
  `expired`, `rejected`, `obsolete_seq`) und Routen
  (409 `retention_period` mit `deletableAt`, fremder Aufrufer 403 vor der Frist, `deletableAt` in Liste und Detail und
  nicht gespeichert) in `test/multisigDeleteStates.test.js` (Ablauf über die vorgestellte Serveruhr) und `.php`
  (dazu `pruneOldJobs`: alle Endzustände mindestens 90 Tage, Review J-9; rot mit 30 Tagen). Gegenprobe: ohne die
  Prüfung scheitern Node 4 und PHP 6 Fälle, ohne die Kopplung an `pruneOldJobs` einer, ohne die Jahresgrenze Node und
  PHP. Frontend (Auswahl, Hinweis mit Datum ohne Ledger, Grund bei 409, Export vor dem Löschen, danach eigene
  Bestätigung mit Fokus auf Abbrechen, Abbrechen löscht nichts, Konto-Wechsel schließt den Dialog, Blob-URL verzögert
  freigegeben, nichts gelöscht bei gescheitertem Export) in `MultisigJobList.test.jsx`; rot ohne Bestätigungsschritt
  und mit sofortigem `revokeObjectURL`. E2E: `e2e/specs/multisigDeleteExport.spec.mjs` (Datei ohne `accessToken` und
  `txXdr`, Bestätigung, Abbrechen und Löschen).
- Job mit fremder `op.source` (ADR 0013): kein automatisches Senden beim Anlegen und beim Merge, `foreignOpSources` in
  Antwort, Detail und Liste, auch mit `accountId` mit Leerzeichen und fremder M-Adresse, gegen einen lokalen
  Horizon-Stub (`test/multisigForeignOpSource.test.js` und `.php`). Zustände des wartenden Jobs: Altjob ohne
  gespeichertes Feld, Ablauf, verbrauchte Sequence, Löschen erst im Endzustand, Ablehnen ohne Statuswechsel, Merge
  ohne neue Signatur nach gefallenem Gewicht, Fee-Bump-Altjob und Altjob von vor K1 (Tx-Quelle zählt als fremd, Merge
  abgelehnt) (`test/multisigForeignOpSourceStates.test.js` und `.php`). Die Erkennung prüfen `test/foreignOpSources.test.js`, `test/txSignatures.test.php` und
  `describeOperations.test.js` gegen die gemeinsame Fixture `test/assets/foreign-op-sources.json` (auch Fee-Bump),
  die Anzeige `MultisigJobDetail.test.jsx` und `MultisigJobList.test.jsx`. Gegen das Testnet nicht als E2E-Spec:
  SKM baut solche Jobs nie selbst.

### Regeln für die Pflege

1. Ein Fehler, der von Hand gefunden wird, bekommt zuerst einen Regressionstest (Unit, wenn möglich, sonst E2E).
2. Änderungen an UI-Texten oder Abläufen, die ein Spec benutzt, ändern das Spec im selben Commit.
3. Neue Funktion mit Geld- oder Schlüsselbezug: Eintrag in der Tabelle und mindestens ein Spec.
4. Vor Releases auf Mainnet: `npm run test:e2e` ohne Filter und den Mainnet-Test von Hand (Checkliste im Backlog).
- Review vor dem Deploy (SGH, 18.12.2026): `test/accountSequence.test.js` und `.php` mit dem Teil `parse` von
  `test/assets/account-sequence-routes.json` (JSON-Text des Rohwerts, jede unquotierte Zahl unbekannt, SGH-5);
  `test/horizonTransport.test.js` mit 404 (leerer und Horizon-Körper) und 503 über denselben Kontoabruf wie
  `server.js`, der Horizon-Mock wirft die `NotFoundError` des SDK (SGH-4); PHP-Pendant `test/horizonNotFound.test.php`
  (echter Kontoabruf gegen einen Stub: Anlegen bei 404 mit beiden Körpern 400 `account_not_found`, bei 503 mit und ohne
  Statusfeld 503 `horizon_unavailable`, je ohne Job und ohne Senden); `test/deployBuildOutput.test.js` (lokale
  Skripte im Build, SGH-14); `test/deployApiHtaccess.test.js` und `test/apiHtaccess.test.js` (Einstiege, Sperre interner
  Helfer, zwei Upload-Phasen, Funktionsproben; SGH-12, SGH-13).
