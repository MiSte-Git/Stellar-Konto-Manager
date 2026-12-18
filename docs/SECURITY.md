# Sicherheit: Modell, Grenzen, bewusste Entscheidungen

Stand: 18.12.2026 (zuletzt SGH-1 bis SGH-15 aus dem Review vor dem Deploy: offener Anlageausgang ohne Versand- und
Anlagemeldung, Konto-Sequence nur als Text, Horizon-404 über die SDK-Klasse, Sperre bei Hashwechsel im Job-Detail,
interne PHP-Helfer nicht direkt aufrufbar, api-Upload in zwei Phasen mit Funktionsproben, Build-Prüfung lokaler
Skripte; davor SGG-11: IDN-Prüfung im Node-Guard über die Abbildung der Laufzeit; davor SGG-10: Anlage ohne gültige Job-ID in allen Anlagewegen als offener Ausgang statt Fehler;
davor SGG-4, SGG-5, SGG-6 und SGG-8: Widerspruch zum Listenstand bleibt bis zu einem passenden
Abruf, ohne Rat zur Neuanlage, Listenstand gekennzeichnet, resolvedAt aus der Liste, erster Hash bindet den Kontext,
Importmeldung je Versuch; davor SGG-3, SGG-7, SGG-9 und SGG-12: Token-Kopien der Ergebnisdialoge an Sperr-Epoche und Konto
gebunden, abgewiesenes geholtes Token auch im fremden Netz verworfen, Token-URL auf jedem Jobpfad bereinigt, App-Test;
davor SGG-1 und SGG-2 aus dem Review der SGF-Fixes: unbekannte Konto-Sequence blockiert Anlegen
und Merge, Node liest den Rohwert; davor SGF-12: Signaturstand der Ergebnisdialoge nur über
publicKey; davor SGF-10 und SGF-11: Anlage ohne eindeutige Job-ID ohne
widersprüchliche Anzeigen, gemeinsame Regel für Job-IDs; davor SGF-6 und SGF-9: Sendefehler nur einmal, kein Exporthinweis
bei ausstehender Prüfung; davor SGF-5 und SGF-8: Signerstand vor Signatur und Merge erneut
geprüft, abgewiesenes geholtes Token auch beim Signieren; davor SGF-3 und SGF-4: erster Detailabruf gegen den Listenstand,
Beweiskraft einer 200-Antwort im fremden Netz; davor SGF-7: Import meldet nur die vom Server unter dem Lock neu
übernommenen Signer (newSigners); davor SGF-1 und SGF-2: Konto-Sequence nur als gültige Ganzzahl,
Navigationstoken nach Sperre und Kontowechsel entzogen; davor SGE-6 aus dem Review der SGD-Fixes, Backends: abgelaufene, gespeichert offene Jobs mit freier
Sequence werden nach der Ledger-Zeit als expired mit ledgerCheckedAt geklärt; davor SGE-15 und
SGE-18, Zahlung senden: Anlage ohne eindeutige
Job-ID als offener Ausgang, Fixtures nach der Serverform; davor SGE-10 bis SGE-13, SGE-16 und SGE-19, Job-Detail: Import meldet
nur neu übernommene Signaturen, Import ohne Zugriff führt zur Anmeldung, Ablehnen nach Sperre mit Key-Feld, ungeklärte
Sequence nicht als gültig, Signer nur über publicKey, Wirkungszähler je Rolle; davor SGE-4, SGE-5, SGE-7 bis SGE-9 und
SGE-20, Job-Detail: Hash nach
jedem Merge gebunden, Sendefehler an den Versuch gebunden, Antwort im fremden Netz als offener Ausgang mit Nachladen,
Endstatus stoppt laufende Abläufe, kein Exporthinweis bei offenem Ausgang; davor SGE-1, SGE-2, SGE-3 und SGE-14,
Job-Detail: Listenstand an die
Job-ID gebunden, Klärungsbeleg auch ohne geladenen Job und für `ledgerCheckedAt` streng, `createdAt: null` belegt nichts;
davor SGD-14, SGD-15, SGD-18 bis SGD-20 aus dem Codex-Review der SGC-Fixes: Löschfeld nach Schließen,
Sperre und Netzrückkehr, Wirkungszähler und Fixtures, Beschreibung der HTML-Vorprüfung; davor SGD-8, SGD-12, SGD-13,
SGD-16 und SGD-17: Einträge der
Signerlisten, Ablehnung nur mit eigenem Eintrag, erneute Anmeldung bei geladenem Job, Widerspruch in einer Listenzeile,
Klärungsbeleg nur .sssZ und +00:00; davor SGD-9, SGD-10 und SGD-11, Zahlung senden: Versandvermerk
nur aus geprüfter Anlage, Meldungen an den Vorgang gebunden, Sendeversuch abgelehnt nur mit belegtem Code; davor
SGD-2, SGD-3, SGD-4 und SGD-6, Job-Detail: Ergebnis nach
Sperre sichtbar, Antworten an die Ansicht gebunden, kein offener Stand klärt submit_unclear, Hash am offenen Ausgang;
davor SGD-1, SGD-5 und SGD-7, Job-Detail: keine Neuanlage vor belegter Ledger-Klärung, Prüfflags sperren Signieren und Import; davor SGC-12 bis SGC-16 und SGC-22, Jobliste und API-Hülle:
Löschablauf nach Sperre und Wechsel, Netzabgleich, Hashformat, Erfolg im Widerspruch, ok:true bei Ablehnen und Löschen,
Klärungsbeleg nur in UTC; davor SGC-5, SGC-6, SGC-7 und SGC-11, Job-Detail: offener
Ausgang bis zur Klärung, geprüfte Antworten, Annahme der eigenen Signatur, Antworten an Job und Konto gebunden; davor
SGC-2, SGC-7 bis SGC-10 und SGC-21, Zahlung senden:
Endzustand nach Sendeversuch, Annahme der eigenen Signatur, Token und Status der Anlage, Rückweg; davor SGC-17 bis SGC-19, Backend-Anteil: HTML-Vorprüfung der
stellar.toml, lineare Randbereinigung in Node, signer und signature ohne Randbereinigung; davor SGB-1 bis SGB-18 aus dem Codex-Review der SGA-Fixes: Umbau auf Ablauf-Objekt,
strengen Antwortparser und Zustandsmaschine für den Merge-Ausgang, Schwere-Maßstab in docs/review-briefing.md; davor SGA-1 bis SGA-16 aus dem Codex-Review der SFZ-Fixes: Job-Detail mit Token vor der Signatur
und gesperrten Bestätigungen, offener Ausgang bei laufendem Merge, Merken mit Wächter bis zum Schreiben, Klärungsbelege
und Löschabgleich in der Jobliste, Federation- und Netzparität der Backends; davor SFZ-1 bis SFZ-14 aus dem Codex-Review der SFY-Fixes: Ablaufwächter bis vor Signatur,
Senden und Merge, Key-Abfrage bei Netzwechsel, Zeitlimit im Builder, Beweiskraft über Seiten, Federation-Antwort
strikt als UTF-8 mit Tiefengrenze wie `json_decode`, strenger Netzfilter der Jobliste; davor SFY-1 bis SFY-16 aus dem Codex-Review der SFX-Fixes: Ablaufwächter im Job-Detail,
Netzwechsel aus anderem Tab in Zahlung senden, Memo-Prüfung immer ohne SDK, kanonisches Base64, Beweiskraft in der
Jobliste, eine Auswertung für Prüfung und Werte der Listenfilter, spätes Konto-404 als nicht live geprüft; davor SFX-11 bis SFX-13 aus dem Codex-Review der
SFR-Fixes: mehrfache Filter der Jobliste 400, Budget als harte Transportgrenze ohne Weiterleitungen, Ablauf während
des Abrufs; davor SFR-10 und SFR-11 aus dem
Codex-Review der SF-Fixes: Zeitbudget der Jobliste mit Kennzeichnung unvollständiger Prüfung, Zähler und Statusfilter
der Liste gleich in Node und PHP; davor 13.12.2026 Fixes aus dem Opus-Review der SKM-Fixes, SF-1 bis SF-9: Memo nur aus Leerraum, Netzwechsel im Job-Detail, Ursache bei Hash-Abweichung, Nachladen der Jobliste; dazu nachgetragen SKM-01, SKM-07, SKM-08 und SKM-09; davor 09.12.2026 Sperr-Epoche beim Merken, SKM-02; davor 06.12.2026 Fix des Opus-Reviews zu Bündel 2, N2-1 bis N2-8; davor Bündel 2: Node-Parität und createdBy; davor Fix des Opus-Reviews zu J1 und J2, J-1 bis J-10; davor J2: Ablehnen eines Multisig-Jobs nur mit Grund; davor J1: Aufbewahrung gesendeter Multisig-Jobs 90 Tage, Admin ohne Frist; davor 29.11.2026 Bündel 5: Navigationswächter auf allen Sendewegen, Abbruch-Merker nach dem Verlassen, Fix von dessen Review; davor 24.11.2026 LP Stufe 3: Pool-gebundene Trustlines und Pool-Trustline entfernen; davor 08.11.2026 nach Bündel 4b', Fee-Bump-Sperre und Fix von dessen Review). Pflichtlektüre vor jedem Security-Review, ob durch Mensch oder KI.

Ein Review, das nur den Code liest, sieht nicht, was gewollt ist. Dieses Dokument beschreibt Schutzziele,
Vertrauensgrenzen und die Entscheidungen, die **bewusst** so getroffen wurden. Ein Befund, der einer dieser
Entscheidungen widerspricht, ist nur dann ein Befund, wenn er einen Weg zeigt, den die Begründung nicht abdeckt.

Begründungen der wichtigsten Entscheidungen: [docs/adr/](adr/README.md). Vorlage für Reviews:
[docs/review-briefing.md](review-briefing.md).

## Sicherheitslücke melden

Bitte nicht als öffentliches Issue. Meldungen über GitHub, Reiter „Security“ → „Report a vulnerability“
(private Meldung).

## Was SKM ist

SKM ist eine **non-custodial** Wallet für Stellar als Single-Page-App im Browser. Dazu kommt ein kleines Backend für
Funktionen, die mehrere Personen betreffen (Multisig-Jobs, Bugtracker, Federation- und Token-Abfragen).

- Frontend: React/Vite, `frontend/`
- Backend Entwicklung: Node/Express, `server.js` und `services/`
- Backend Produktion: PHP auf Shared Hosting, `api/`
- Beide Backends müssen sich **gleich verhalten** (Dual-Backend-Parität). Jede Sicherheitsänderung gilt für beide.

## Schutzziele

1. **Secret Keys verlassen nie den Browser.** Kein Endpunkt nimmt einen Secret Key an. Signiert wird ausschließlich
   lokal.
2. **Ein Signer sieht, was er signiert.** Vor jeder Signatur zeigt SKM die Transaktion vollständig und lesbar an.
   SKM signiert nichts, was der Nutzer nicht bestätigt hat.
3. **Das Backend kann kein Geld bewegen.** Es speichert Transaktionen und Signaturen, kann aber keine gültige
   Signatur erzeugen. Ein kompromittiertes Backend kann stören (Jobs löschen, verfälschen, nicht weiterleiten), aber
   keine Transaktion ohne die Schlüssel der Signer gültig machen.
4. **SKM bewertet keine Tokens.** SKM zeigt Fakten (Master-Key-Status, TOML-Daten, StellarExpert-Tags, Flags), sagt
   aber nie, ob ein Token echt, sicher oder unsicher ist. Kein Text darf das in irgendeine Richtung andeuten.

## Was ausdrücklich nicht geschützt ist

- **Schadcode auf der Seite selbst (XSS, bösartige Browser-Erweiterung).** Wer JavaScript im Kontext der Seite
  ausführt, kann alles, was die App kann, auch gemerkte Secrets entschlüsseln. Dagegen schützen nur CSP, saubere
  Ausgabe und der Verzicht auf Fremdskripte, nicht die Verschlüsselung im Speicher. Das steht so auch in der UI.
- **Kompromittiertes Gerät des Nutzers.**
- **Doppeltes Senden über ein anderes Gerät, einen anderen Browser oder eine andere Wallet.** Die Sperre bei unklarem
  Sendestatus liegt im `localStorage` dieses Browsers und gilt nur dort. SKM kann dasselbe Konto auf einem anderen
  Gerät, in einem anderen Browser oder in einer anderen Wallet nicht sperren. Wer nach einem unklaren Ergebnis dort
  erneut sendet, bevor Horizon den Ausgang gezeigt hat, kann dieselbe Aktion doppelt ausführen (Einzahlen,
  Einlösen, Sammel-Tausch, Zahlung). Der Hinweiskasten sagt das in der Oberfläche (`browserOnlyHint` in
  `SendAmbiguousPanel.jsx`, auf jeder Seite mit Sendeweg), ebenso die Sperrtexte der Wege. Eine technische
  Lösung gibt es ohne Server-Zustand pro Konto nicht, und der Server soll keine Konto-Aktivität speichern.
- **Kompromittierter Webhoster.** Frontend und PHP-Backend liegen auf demselben Host. Wer den Host kontrolliert, kann
  das ausgelieferte JavaScript tauschen. Maßnahmen gegen ein bösartiges Backend sind trotzdem gewollt (siehe
  Zweckbindung), gelten aber als Verteidigung in der Tiefe, nicht als vollständiger Schutz.
- **Verfügbarkeit.** Shared Hosting ohne Schutz vor gezielter Überlastung. Rate-Limits begrenzen Missbrauch, sie
  garantieren keinen Betrieb.
- **Fremde Dienste.** Horizon, StellarExpert und Home-Domains liefern Daten, die SKM anzeigt, aber nicht verbürgt.

## Vertrauensgrenzen

| Bereich | Vertraut | Nicht vertraut |
|---|---|---|
| Browser | eigener Code der App | Eingaben, Memos, Daten von Horizon/TOML/StellarExpert, Inhalte aus Links und Dateien |
| Backend | eigene Konfiguration | jeder Request; Job-Daten von anderen Nutzern; jede Angabe des Clients über Signer oder Gewichte |
| Stellar-Netz | Horizon als Quelle für aktuelle Signer und Thresholds | Daten in Transaktionen, die ein anderer angelegt hat |

Folgen daraus:
- Das Backend prüft Signer **live gegen Horizon**, nicht gegen gespeicherte Daten oder Client-Angaben.
- Das Frontend prüft eine Job-Transaktion selbst (Hash, Quelle, Netz) und verlässt sich nicht auf das Backend.

## Wichtige Abläufe

### Secret Key im Browser

- Abgefragt wird ein Secret Key **erst, wenn signiert werden muss**, nicht beim Öffnen eines Kontos.
- „Für diese Sitzung merken“: AES-GCM-verschlüsselt in `sessionStorage`. Der Schlüssel liegt nur im Arbeitsspeicher
  und wird bei jedem Neuladen neu erzeugt, ein Reload macht also alle gemerkten Secrets unbrauchbar. Löschung nach
  15 Minuten Inaktivität und beim Schließen des Tabs. Gemerkte Keys sind ans Netz gebunden (Speicherschlüssel mit
  Netz): Ein auf Testnet gemerkter Key signiert nie auf Mainnet. Code: `frontend/src/utils/sessionSecrets.js`.
  Ein Eintrag ohne `enc1:`-Präfix (Klartext aus der Zeit vor der Verschlüsselung) gilt als nicht gemerkt: Er wird nie
  im Klartext zurückgegeben und beim Lesen entfernt; der Aufrufer fragt den Key dann wie sonst ab (Review Fable, F-12).
- Der Haken „Für diese Sitzung merken“ ist in allen Key-Dialogen standardmäßig an, auch in der Sammelzahlung
  (bewusste Entscheidung 14.11.2026, Opus-Review #11: einheitlich wie in den anderen Abläufen). Die Sammelzahlung merkt
  den Key schon beim Bestätigen im Dialog, weil sie danach mehrere Zahlungen mit ihm sendet; die anderen Abläufe erst
  nach erfolgreichem Senden.
  Seit 17.11.2026 gilt das tatsächlich überall: Vorher zeigten Trustlines, Multisig verwalten, Konto erstellen
  (Funder) und Liquidity den Haken, merkten aber nichts, und im Job-Detail war er beim Öffnen aus, fehlte beim
  Signieren und Ablehnen und war im Widerruf abgeschaltet. Der Key-Dialog belegt gemerkte Keys selbst vor, aber nur
  für aktive Signer des Kontos (Gewicht > 0) und nur im Netz des Ablaufs; ein Key, der unter einem anderen Konto
  gemerkt wurde, wird für dieses Konto mit genutzt, wenn er dort Signer ist; unter dem Feld steht sein Public Key.
  „Zahlung senden“ merkt jetzt erst nach dem Senden (vorher schon beim Bestätigen des Keys). Ohne Key-Dialog signieren
  mit einem gemerkten Key: Trading (Key erreicht die Schwelle allein), Sammelzahlung (Master-Key gemerkt), Job-Detail
  „Jetzt signieren“ und Ablehnen, das Holen des Job-Tokens per Challenge sowie „Zahlung senden“ und „Multisig
  verwalten“ mit gemerktem Master-Key; jeder dieser Wege hat eine eigene Bestätigung oder ist nur ein Besitznachweis.
- Sperren (Schloss, Inaktivität) zählt eine Sperr-Epoche hoch und erzeugt einen neuen AES-Schlüssel (Review M-1,
  M-2, 17.11.2026). Ein Ablauf, der vor der Sperre bestätigt wurde und danach Erfolg hat, merkt nichts; eine laufende
  Vorbelegung wird verworfen; ein offener Key-Dialog und die Key-Felder im Job-Detail werden geleert. Vorher schrieb ein
  erfolgreicher Ablauf die Keys nach dem Sperren neu, voll nutzbar.
  Beim Merken gelten die Sperr-Epoche der Bestätigung und das Netz durchgehend. SKM prüft beides vor und nach dem
  Entschlüsseln vorhandener Einträge sowie unmittelbar vor dem Schreiben der neu verschlüsselten Einträge (SKM-02).
  Eine offene Zahlungsprüfung in „Zahlung senden“ wird beim Sperren verworfen, ausstehendes Merken ebenso (SKM-08).
  Als zweite Linie hinter dem Sperr-Listener prüfen „Jetzt senden“ und der Bau der Transaktion unmittelbar vor dem
  Signieren die Sperr-Epoche der Bestätigung; ein schon gestarteter Submit wird weiter ausgewertet (Tests SF-3).
- Job-Detail (SKM-01): Signiert wird nur im Netz des Jobs. Ist ein anderes Netz aktiv, verlangt SKM den Netzwechsel und
  danach einen neuen Klick; gemerkte Keys werden mit dem Job-Netz gelesen, geprüft vor und nach dem Entschlüsseln.
  Ein echter Netzwechsel verwirft den freigeschalteten Key, alle drei Key-Felder (Öffnen, Signieren, Ablehnen), das
  eingefügte XDR, ausstehendes Merken und die Bestätigungen; `storage`-Ereignisse anderer Schlüssel (Kurs-Cache,
  Sende-Lock, andere Tabs) lassen sie stehen (Review SF-2, SFR-3). Als Wechsel zählt auch Hin und zurück: ein Zähler
  steigt bei jedem Wechsel (auch `storage`-Ereignis mit verschiedenem `oldValue`/`newValue` oder geleertem Speicher),
  Signieren, Öffnen, Ablehnen und XDR-Import halten ihn beim Start fest und brechen nach dem Lesen des Keys bzw. dem
  Token-Abruf ab, wenn er gestiegen ist (Review SFR-2). Der XDR-Import ist wie das Signieren nur im Netz des Jobs
  möglich (Review SFR-15). `setGlobalNetwork` meldet einen Wechsel erst, wenn `SKM_NETWORK` den neuen Wert enthält;
  eine Meldung für ein anderes als das gespeicherte Netz verwirft im Job-Detail trotzdem Eingaben und Bestätigungen
  (Review SFR-7). Der Zähler gilt in jeder Wartephase (Review SFX-6): Nach einem Wechsel wird die Challenge nicht mehr
  lokal signiert, kein Token gecacht, der Ablehnen-Dialog nicht geöffnet, nicht abgelehnt und kein Key gemerkt; das
  Merken prüft das bis in den Schreibvorgang (`rememberAfterSuccess` mit `isStale`). Ergebnisse schon gesendeter
  Änderungen (Ablehnung, Merge) bleiben sichtbar. Der XDR-Import liest vor dem Token und vor dem Merge das gespeicherte
  Netz, nicht nur den letzten Render, und sperrt bei unbekanntem Jobnetz (Review SFX-5). Kopf, Seiten und
  `useGlobalNetwork` nehmen das Netz nach einem `stm-network-changed` immer aus `SKM_NETWORK`, nie aus dem Detail des
  Ereignisses: Jeder echte Wechsel schreibt zuerst den Speicher, ein abweichendes Detail ist eine Falschmeldung und
  trennt angezeigtes und signierendes Netz nicht mehr (Review SFX-10).
  Ein Ablaufwächter (`startFlowGuard`) hält zusätzlich das gespeicherte Netz, die Sperr-Epoche und Job mit Konto
  fest: Ein Wechsel in einem anderen Tab, dessen Ereignis noch nicht angekommen ist, und eine Sperre während Token,
  Ablehnen, Widerruf oder Merken brechen ebenso ab; Sperren verwirft ausstehendes Merken und das geholte Token
  (Review SFY-2, SFY-3, SFY-6). Seit SFZ zählt auch das Verlassen der Ansicht; der geteilte Token-Abruf ist statt an
  den Scope an Job und Konto (`tokenKey`) gebunden, damit der zweite Mount unter StrictMode ihn nicht abbricht, ein
  Konto- oder Jobwechsel aber schon (Review SFZ-2, SFZ-3). Widerruf und Signieren prüfen den Wächter vom Klick an
  bis unmittelbar vor Signatur und Senden bzw. Merge; Signieren gilt schon beim Lesen des Keys als laufend, der
  Dialog lässt sich dann nicht schließen (Review SFZ-1, SFZ-6). Nach einer Sperre holt ein beim Signieren
  eingegebener Key des geladenen Kontos selbst ein neues Token; der Key eines anderen Signers führt zur
  Freischaltung für das Konto, ohne Merge (Review SFZ-7). Das Token wird vor der Transaktionssignatur geklärt: Ohne
  Token signiert kein Key, und beim Wechsel zur Freischaltung gehen eingegebener Key, Key-Abfrage und Merken-Auswahl
  verloren, damit danach nur der Key aus der Freischaltung signiert (Review SGA-1). Bestätigungen (fremde Quellen,
  unbekannte Operationen, Vorbedingungen, Account Merge) sind während des Signierens gesperrt; zusätzlich bricht eine
  seit dem Klick zurückgenommene Bestätigung vor Signatur und Merge ab (Review SGA-6). Es läuft höchstens ein
  Signierablauf zur Zeit, beide Signierknöpfe sind währenddessen gesperrt (Review SGA-10). Der geteilte Token-Abruf
  zählt zusätzlich eine Generation von Job und Konto, die nur bei echtem Wechsel steigt; so bricht auch A → B → A den
  alten Abruf vor der Challenge-Signatur ab (Review SGA-9). Ein Netzwechsel verwirft auch einen vorbereiteten Widerruf
  samt Key-Abfrage, und der Start des Widerrufs zeigt nach einem Wechsel während des Kontoladens keine Bestätigung;
  ein Start bei schon abweichendem globalen Netz bleibt möglich, signiert wird im Netz des Jobs (Review SGA-8).
  Seit SGB laufen Signieren und Import auf dem gemeinsamen Ablauf-Objekt (`useActionFlow`): ein Ablauf zur Zeit, Key-Feld,
  Merken, Bestätigungen und Import-Feld sind bis zum Ende gesperrt, Merken folgt der Wahl beim Klick (Review SGB-3,
  SGB-6). Ein Token zählt aus jeder Quelle (Prop, Navigation, Cache, Antwort) nur gültig geformt; 409
  `token_unavailable` zeigt einen eigenen Hinweis, der vor einer neuen Zahlung auf den Explorer verweist (Review
  SGB-2). Job- oder Kontowechsel verwirft Key-Abfrage, Key, Merken-Auswahl, Import, Vormerkungen, Bestätigungen und
  einen vorbereiteten Widerruf (Review SGB-4). Der Widerruf hält seinen Wächter ab der Vorbereitung und prüft ihn vor
  dem Öffnen der Key-Abfrage und bis zum Senden (Review SGB-5). Endet ein Merge ohne verlässlichen Ausgang (unlesbare
  2xx-Antwort, 409, Serverfehler, keine Antwort), lädt das Job-Detail den Stand des Jobs neu (Review SGB-8).
  Auch Öffnen und Ablehnen sperren Key-Feld, Merken und Grund ab dem Klick; die Ablehnung ist ein Ablauf, den
  Schließen schon während des Key-Lesens beendet. Das gemeinsame Key-Modal (`SecretKeyModal`) sperrt Keys und Merken,
  solange `isProcessing` gilt. Abbrechen der Key-Abfrage des Widerrufs, auch nach der Zeitfreigabe, entwertet den
  laufenden Widerruf vor Signatur und Senden (Review SGC-1, SGC-3, SGC-4).
  Ein Merge ohne verlässlichen Ausgang (Einordnung wie in Zahlung senden: alles außer 400, 401, 403, 404, 422 vor der
  Annahme, also auch 408 und 429) öffnet einen eigenen offenen Ausgang mit Warnung. Er übersteht das Nachladen und
  Lesefehler und sperrt Signieren und Import, bis ein geprüfter Stand ihn klärt (`clarifiesOpenOutcome`, nach
  `submit_unclear` nur belastbar); Fehler vor dem POST, etwa beim Token, öffnen ihn nicht (Review SGC-5). GET, Merge und
  Import übernehmen nur Antworten, die `parseJob` besteht (angefragte ID, bekannter Status, Signerlisten als Listen,
  beim Merge und Import zusätzlich der lokale Hash); sonst bleibt der letzte geprüfte Stand, ohne Erfolgsmeldung und
  ohne Merken (Review SGC-6). Signiert wird nur mit dem Key eines angezeigten aktiven Signers; als gespeichert gilt die
  Signatur erst, wenn der Key danach in `collectedSigners` steht, nur dann wird gemerkt (Review SGC-7). Antworten
  gehören zum Kontext des Klicks (Job, Konto, Netz); nur der zuletzt gestartete Abruf zählt, und ein Stand mit höherer
  Beweiskraft desselben Jobs (`jobEvidenceRank`, gemeinsam mit der Jobliste) wird nie durch einen schwächeren ersetzt.
  Beim Wechsel von Job oder Konto gehen Merken beim Öffnen und Ablehnen sowie „Details trotzdem ansehen“ auf ihre
  Anfangswerte zurück (Review SGC-11).
  Abgelaufen oder Sequence verbraucht ist im Detail erst mit belegter Klärung (`ledgerCheckedAt`, beide Server setzen
  es mit jeder gespeicherten Klärung) ein Grund zur Neuanlage. Vorher, etwa direkt nach einem Merge oder Import mit
  `tx_bad_seq` (beide Server: 200, `obsolete_seq`, `submittedResult`), und solange ein Ausgang offen ist, zeigt das
  Detail den Hinweis nach ADR 0014, lädt den Job nach (das Backend klärt beim Lesen) und behält „Neu laden“ (Review
  SGD-1, SGD-5). `ledgerCheckPending` und `liveCheckIncomplete` sperren wie im Zahlungsdialog Signieren und Import, mit
  eigenem Hinweis, auch für laufende Abläufe (Review SGD-7).
  Als Beleg zählt `ledgerCheckedAt` nach denselben Regeln wie `resolvedAt` (`hasLedgerClarification` in
  `utils/multisig/jobResponse.js`): nur die beiden UTC-Formen der Server, nicht vor `createdAt`, ohne
  `ledgerCheckPending` und ohne `liveCheckIncomplete`; sonst Hinweis, Nachladen und „Neu laden“ (Review SGE-2). Das gilt
  auch ohne geladenen Job: Ein weiterer Signer ohne gemerkten Key sieht beim Öffnen aus der Liste deren Stand
  (Status, beide Flags, `ledgerCheckedAt`, `createdAt`, Hash) und den Rat zur Neuanlage erst mit Beleg (Review SGE-1).
  `main.jsx` hält diesen Listenstand als ein Objekt mit Job-ID; Browser-Zurück oder -Vorwärts auf eine andere ID verwirft
  ihn, und Dialog und Detail nehmen ihn nur für dieselbe ID an. Ohne passenden Stand zeigt das Detail keinen
  Endzustandstext, bis es den Job selbst geladen hat (Review SGE-3).
  Das Zugriffstoken aus „Zum Job“ erreicht das Detail als Prop aus `main.jsx`. Sperre und Kontowechsel leeren es dort
  wie in der Map der Navigation, und das Detail nimmt eine Prop nur in der Sperr-Epoche und für das Konto an, in denen
  sie ankam. Danach führt jeder Abruf, Import oder Merge über eine neue Anmeldung; bereits gestartete POSTs werden
  weiter ausgewertet (Review SGF-2). Die Ergebnisdialoge nach einer Anlage (Zahlung senden, Liquidity, Trading) binden
  ihre Token-Kopie an Sperr-Epoche und Konto beim Start der Anlage: nach Sperre oder Kontowechsel, auch wenn die Antwort
  erst danach kommt, gibt „Zum Job“ kein Token weiter, „Jetzt signieren“ entfällt und ein offener Ausgang wird nicht mit
  dem alten Token nachgeladen (Review SGG-3). Ein App-Test mit echtem Detail prüft Sperre, Nachladen, Import und
  A -> B -> A (Review SGG-12).
  Ab dem ersten Merge (Signieren oder Import) gilt im selben Kontext (Job und Konto) nur ein Stand mit demselben Hash:
  Ein Abruf mit anderem Hash ersetzt nichts und klärt nichts, auch ohne offenen Ausgang, beim automatischen und beim
  manuellen Nachladen (Review SGE-4). Der Sendefehler des eigenen Versuchs ist an Hash und Status gebunden und weicht
  einem stärkeren Stand derselben Transaktion (Ledger-Ergebnis, belegte Klärung); das Nachladen startet erst nach der
  Meldung (Review SGE-5). Fehler und Meldungen eines Imports oder Signierens erscheinen nicht nach einem Wechsel von
  Job oder Konto, und der Wechsel leert bestehende Meldungen (Review SGE-7). Kommt die Antwort eines Merge an, während
  ein anderes Netz aktiv ist, wird sie nicht angezeigt und nichts gemerkt; ein möglicher Eingang beim Server bleibt als
  offener Ausgang (Signieren und Import gesperrt), und bei Rückkehr ins Netz des Jobs lädt das Detail den Stand nach.
  Eine eindeutige Ablehnung vor der Annahme hinterlässt keinen offenen Ausgang (Review SGE-8). Eine 200-Antwort im
  fremden Netz wird sofort gegen ID und Hash geprüft und, wenn gültig, als Beleg im offenen Ausgang gehalten (weder
  angezeigt noch gemerkt); bei Rückkehr gilt der stärkere Stand aus ihr und dem Abruf, nach ausdrücklich
  `submit_unclear` bleibt es unklar. Ein veralteter offener Stand verdrängt so keinen gemeldeten Erfolg und macht den
  Job nicht wieder signierbar (Review SGF-4). Der erste angenommene Detailabruf muss zum Listenstand desselben Jobs
  passen (gleicher Hash, nicht schwächer nach `jobEvidenceRank`); sonst zeigt das Detail eine Warnung, der Listenstand
  bleibt nur Anzeige und nie signierbar, Neu laden bleibt (Review SGF-3). Der Widerspruch bleibt bis zu einem passenden
  Abruf stehen; der Listenstand ist dann ausdrücklich als „Stand aus der Jobliste“ gekennzeichnet (Badge für jeden
  bekannten Status), und das Detail rät nicht zur Neuanlage, auch wenn die Liste einen Beleg hat (Review SGG-4). Die
  Liste reicht dafür `resolvedAt` unverändert weiter (Rang der belegten Klärung, getrennt von `ledgerCheckedAt`,
  Review SGG-5). Der erste angenommene Hash bindet alle weiteren Abrufe von Job und Konto, auch ohne Merge: ein Abruf
  mit anderem Hash ersetzt nichts und rät nicht zur Neuanlage (Review SGG-6); bis ein Abruf wieder den gebundenen
  Hash liefert, sind Signieren und Import gesperrt, weil der angezeigte Stand nicht mehr belegt ist (Review SGH-8). Ein Import leert die Meldung des
  vorigen Imports, Fehler und früherer Erfolg stehen nie gleichzeitig (Review SGG-8). Grenze: Rechnet die Liste live mit Horizon
  einen Endzustand und gilt beim Detailabruf wegen eines Horizon-Ausfalls der gespeicherte offene Stand, erscheint
  ebenfalls die Warnung (fail-closed, nach dem Neuladen meist aufgelöst). Laufende Abläufe
  prüfen vor Key-Lesen, Token und Merge auch einen inzwischen geladenen Endzustand (einschließlich `submit_unclear`)
  und den Hash; der Import ist bei Endzuständen ganz gesperrt (Review SGE-9). Solange ein Ausgang offen ist, zeigt das
  Detail keine Aufforderung zum externen Senden bei fremden Quellkonten (Review SGE-20), ebenso bei
  `ledgerCheckPending` oder `liveCheckIncomplete`, weil dann offen ist, ob die Transaktion schon ausgeführt wurde; Fakten
  zu den fremden Quellen und das XDR bleiben sichtbar (Review SGF-9). Der Sendefehler eines eigenen Versuchs erscheint
  nur einmal: Zeigt der Kasten des Jobs denselben Fehler samt F-3-Details (gleicher Hash und Status), entfällt die
  eigene Zeile; nach belegter Klärung eines Endzustands ohne Ledger-Ergebnis heißt der Kasten „Früherer Sendeversuch“
  statt Fehler (Review SGF-6).
  Ein Import meldet Erfolg nur mit den Signern, die der Server in diesem Merge neu übernommen hat: Beide Server
  vergleichen unter dem Job-Lock mit denselben live geholten Signern, wer vor und nach dem Merge gültig signiert hat,
  und geben die Differenz als `newSigners` nur in der 200-Antwort zurück (nie gespeichert, nicht in GET, Liste und 409;
  PHP lässt das Feld bei unlesbarem gespeichertem XDR weg; gemeinsame Fälle `test/assets/merge-new-signers.json`). Der
  Vergleich zweier Ansichten im Browser reicht dafür nicht: Hat ein anderer Signer inzwischen selbst signiert, sind die
  Signaturen gleich (Ed25519 deterministisch). Das Detail nennt die Kurzform der Keys; bei leerer Liste sagt es, dass
  keine neue Signatur übernommen wurde (beide Server filtern fremde, ungültige und doppelte Signaturen still heraus);
  fehlt das Feld oder ist es nicht stimmig (kein Array, Doppelte, kein gültiger Key, nicht in `collectedSigners`),
  meldet es neutral den Stand ohne Aussage zur Herkunft (Review SGE-10, SGF-7). Fehlt beim Import der Zugriff (kein Token, kein gemerkter Key, etwa nach einer Sperre)
  oder lehnt der Server ein geholtes Token ab, zeigt das Detail dieselbe Anmeldung wie beim Laden; importiert wird erst
  nach einem neuen Klick, eine Empfehlung zum Merken gibt es dort nicht (Review SGE-11). Weist der Merge beim lokalen
  Signieren ein selbst geholtes Token mit 403 ab, gilt dasselbe (gemeinsamer Helfer für Laden, Import und Signieren),
  zusätzlich wird der Key dieses Versuchs verworfen; kein automatischer Neuversuch. Eine 403 beim Einlösen der
  Challenge vor dem Merge bleibt „kein aktiver Signer“ (Review SGF-8). Kommt diese 403 erst in einem anderen Netz an,
  wird genau das verwendete geholte Token trotzdem sofort verworfen (ein inzwischen neu geholtes bleibt), im Signierweg
  auch der Key des Versuchs; die Anmeldung erscheint bei Rückkehr ins Netz des Jobs, kein Neuversuch (Review SGG-7). Der Signierweg prüft den verwendeten Key am
  zuletzt angezeigten Stand: nach dem Lesen des Keys, vor der Transaktionssignatur und direkt vor dem Merge muss er
  dort aktiver Signer mit Gewicht sein und die Schwelle noch offen; ein inzwischen neu geladener Stand mit entferntem
  Signer, Gewicht 0 oder erreichter Schwelle stoppt ohne Signatur, Merge und Merken (Review SGF-5). Nach einer Sperre verlangt der
  Ablehnungsdialog den Key wieder im Feld; ohne Key gibt es weder Challenge noch POST (Review SGE-12). Bei
  `ledgerCheckPending` oder `liveCheckIncomplete` heißt der Sequenz-Status „noch nicht geklärt“, der Hinweis nennt die
  Sequence verbraucht oder nicht abrufbar (beide Server setzen das Flag auch bei unbekannter Sequence, Review SGE-13).
  Signereinträge belegen eine Übernahme nur über `publicKey` (Vertrag beider Server); Aliase wie `key` oder
  `public_key` bleiben lesbar, zählen aber weder für Annahme, Klärung, Anzeige noch Merken (Review SGE-19). Dasselbe
  gilt für den Signaturstand der Ergebnisdialoge (Zahlung, Liquidity, Trading): `computeJobSigningState` liest
  gesammelte Signer mit demselben strengen Leser (`collectedSignerKey` in `utils/multisig/mergeOutcome.js`); ein Alias
  oder ein bloßer String führt niemanden unter „Bereits signiert“ und sperrt „Jetzt signieren“ nicht. Die Kontodaten
  von Horizon behalten `key` (Review SGF-12). Die
  Detail-Tests zählen Challenge-Signaturen nach Zweck, Transaktionssignaturen, POSTs und echte Schreibvorgänge in
  `stm.session.secrets.*` je Rolle (Signieren, Öffnen, Ablehnen, mit und ohne Merken, Abbruch; Review SGE-16), seit
  Review SGF-13 mit echtem Challenge-Helfer und kanonischer 32-Byte-Nonce in `MultisigJobDetail.effects.test.jsx`:
  gezählt wird jede Signatur an `Keypair.prototype.sign` nach Inhalt (`skm:token:`, `skm:decline:`, Transaktionshash),
  dazu Sperre während der Challenge je Rolle; ein zusätzlicher Signieraufruf im Helfer lässt die Tests scheitern.
  Nach dem POST von Signieren und Import zählt für die Anzeige nur, ob die Ansicht noch denselben Job im selben Netz für
  dasselbe Konto zeigt: Eine Sperre beendet die Key-Nutzung (kein Merken), das Ergebnis oder der offene Ausgang bleibt
  sichtbar (Review SGD-2). Fehler, Ende einer Ablehnung und Nachladen gehören zum Konto des Klicks (`fetchJob(scope)`)
  (Review SGD-3). Nach einem ausdrücklichen `submit_unclear` klärt nur ein Ledger-Ergebnis, ein weiter unklarer Stand
  oder eine belastbare Klärung; ein offener Stand widerlegt den Versand nicht, auch mit eigener Signatur und beim Import
  (Review SGD-4, gilt auch für „Zahlung senden“). Der offene Ausgang hält den lokalen Hash: Ein Stand mit anderem Hash
  ersetzt den bisherigen nicht und klärt nichts; bei gleichem Hash bleibt „gesendet“ gegen „fehlgeschlagen“ stehen
  (Review SGD-6).
  Kontostand, Muxed-Konten, Empfangen und Wallet-Start lesen das Netz beim Start über `readStoredNetworkId`
  (Review SFY-11).
- Zahlungsfreigabe (SKM-07): Die Bestätigung in „Zahlung senden“ ist an Quelle, Netz, aufgelöstes Ziel mit M-ID,
  Memo-XDR und die vollständige Operationsfolge gebunden. Vor dem Signieren vergleicht SKM die tatsächlich gebaute
  Transaktion damit; jede Abweichung (z. B. andere Federation-Auflösung, Ziel inzwischen aktiviert oder nicht mehr)
  verlangt eine neue Prüfung, signiert und gesendet wird nichts. Seit Review SFR-1 gilt die Bindung auch ohne
  lokale Signatur: Job ohne Key und XDR-Export entstehen nur für das geprüfte Ziel. Die Multisig-Auswahl zeigt
  dieses Ziel vor dem Klick und bricht ab, wenn es nicht das im Formular angezeigte ist (Review SFX-1). Abbrechen,
  X, Escape, Netzwechsel (auch hin und zurück) und Sperre beenden Job und Export vor Signatur, POST und Ausgabe;
  ein schon gestarteter POST wird weiter ausgewertet (Review SFX-2).
  Ein Netzwechsel in einem anderen Tab (`storage`-Ereignis für `SKM_NETWORK`) zählt genauso, auch wenn noch kein
  `stm-network-changed` kam; der Prüfdialog schließt, außer während des Direktsendens (Review SFY-1). Der Bau prüft
  den Abbruch nach jedem Laden und vor der Freigabe, auch in der Memo-Prüfung, ohne Wiederholung (Review SFY-7).
  Derselbe Wechsel schließt die Key-Abfrage, bei „Jetzt signieren“ für einen angelegten Job auch während des
  Bestätigens; der Merge prüft die Epoche vor dem Senden (Review SFZ-4). Die Vorprüfung der Memo-Pflicht lädt nach
  einem Abbruch nicht mehr und wiederholt nicht (Review SFZ-9). Läuft das Zeitlimit des Baus ab, zählt das im
  Builder als Abbruch: keine Signatur aus einer verspäteten Antwort (`isExpired` aus `runWithLoadTimeout`, Review
  SFZ-8). Tests beobachten dafür den Signierer direkt (Review SFZ-13). Ist der Merge von „Jetzt signieren“ schon
  gestartet, bricht ein Wechsel ihn nicht ab und holt nicht den alten Ergebnisdialog „noch nicht gesendet“ zurück:
  Der Dialog zeigt den Job mit offenem Ausgang, ohne „Jetzt signieren“. Endet der Merge nach einem Wechsel, mit 409
  (etwa `submit_unclear` oder inzwischen gesendet) oder ohne HTTP-Antwort, lädt SKM den Stand des Jobs nach und
  übernimmt ihn nur bei passender Job-ID und passendem Hash; sonst bleibt der Ausgang offen (Review SGA-2). Merken
  nach dem Merge und nach Job-Anlage oder Direktversand prüft Abbruch, Netzepoche bzw. Sendenetz, Sperr-Epoche und
  Konto bis in den Schreibvorgang (Review SGA-7). Der Direktversand bricht nach dem Verlassen der Seite vor der
  Signatur ab (Review SGA-12), und nach dem Zeitlimit der Memo-Vorprüfung startet keine Wiederholung mehr einen
  Abruf (Review SGA-11).
  Seit SGB führt `utils/multisig/mergeOutcome.js` den Ausgang von „Jetzt signieren“ als Vorgang mit Job-ID und
  lokalem Hash: Während der Merge unterwegs ist, führen Zurück (auch nach der Zeitfreigabe), X, Escape, Sperre und
  jeder Netzwechsel zum offenen Ausgang, nie zum alten Stand (Review SGB-9, SGB-10). Eine Erfolgsantwort gilt nur
  geprüft (passende ID, lokaler Hash, bekannter Status); nur dann wird gemerkt. Unlesbare oder unpassende Antworten,
  409, 5xx (auch `save_failed_after_submit`) und fehlende Antworten lassen den Ausgang offen; eindeutige 4xx vor der
  Annahme bleiben Fehler (Review SGB-8). Ein nachgeladener Stand klärt den offenen Ausgang nur bei passender ID und
  lokalem Hash ohne ausstehende Prüfung, ein offener Stand nur mit der eigenen Signatur (Review SGB-7). Nach dem Ende
  des POST ändert ein Wechsel den bekannten Stand nicht mehr, der Netzreset entfernt keinen offenen Ausgang, und ein
  vom Nutzer geschlossener Dialog kommt durch eine späte Antwort nicht wieder (Review SGB-10). „Jetzt signieren“ gibt
  es nur für offene Jobs ohne ausstehende Prüfung. Merken nach dem Direktversand prüft zusätzlich die Netzepoche seit
  der Bestätigung (Review SGB-11).
  Endzustände ohne Ledger-Ergebnis (`expired`, `obsolete_seq`, `rejected`) zeigt der Ergebnisdialog nie als „noch nicht
  gesendet“: nach einem Sendeversuch (`submittedResult` vorhanden) als „Sendeversuch abgelehnt“ mit Grund, bei
  `obsolete_seq` immer mit dem Hinweis nach ADR 0014, dass vor einer Neuanlage geklärt wird, ob die Transaktion schon im
  Ledger steht. Nach einem ausdrücklichen 409 `submit_unclear` klärt ein solcher Endzustand den offenen Ausgang nur als
  belastbare Klärung wie in der Jobliste (`isResolvedClarification`: lesbares `resolvedAt`, `expired` oder
  `obsolete_seq`, vollständige Prüfung) (Review SGC-2). Ein 200 belegt nur die Jobidentität; als übernommen gilt die
  Signatur erst, wenn jeder eigene Key danach in `collectedSigners` steht, sonst Hinweis und kein Merken (Review SGC-7).
  Die Anlageantwort wird gegen den lokalen Hash und einen bekannten Status geprüft, `ok:false` und widersprüchliche IDs
  gelten nie als Job; sonst bleibt der Ausgang offen, nichts wird gemerkt. Prüfflags gelten bis in den Dialog: ausstehende
  oder unvollständige Prüfung heißt kein „noch nicht gesendet“, kein „Jetzt signieren“, kein Merken (Review SGC-9).
  „Jetzt signieren“, Signatur und Merge verlangen ein gültiges Zugriffstoken (`parseAccessToken`); die Navigation
  übernimmt nur gültige Tokens, ohne Token meldet sich das Job-Detail per Challenge an (Review SGC-8). Alle Ausgänge
  des Ergebnisdialogs, auch „Zurück“, beenden den Vorgang (Review SGC-10). Merken nach dem Job-Merge läuft über
  `startFlow` mit der gemeinsamen Netzepoche vom Bestätigen bis zum Schreibvorgang (Review SGC-21).
  Der Versandvermerk der Anlage („bereits gesendet“), Hash und XDR des Dialogs kommen nur aus einer geprüften Antwort,
  sonst aus der lokalen Transaktion; der offene Ausgang einer Anlage hat einen eigenen Text (Review SGD-9). Seitenmeldung
  und Alert eines Merge erscheinen nur, solange der Vorgang aktuell und nicht verlassen ist (Review SGD-10). „Sendeversuch
  abgelehnt“ steht nur bei belegtem Code der Transaktion (`tx_too_late` bzw. `tx_bad_seq` in den F-3-`result_codes`,
  `isRejectedSendAttempt`); ein früherer unklarer Versuch mit späterer Klärung wird getrennt genannt (Review SGD-11).
  Eine 2xx-Antwort der Anlage ohne eindeutige Job-ID (204, leeres oder unlesbares JSON, ID kein Text oder leer, `id` und
  `jobId` verschieden) gilt nicht als Fehler, denn der Job kann angelegt sein: Der Dialog zeigt den offenen
  Anlageausgang mit lokalem Hash und Verweis auf die Jobliste, ohne „Zum Job“ und ohne „Jetzt signieren“; vermerkt wird
  die Zahlung als Job ohne ID, gemerkt wird nichts. Signaturstand und Gewicht im Dialog kommen nur aus der geprüften
  Antwort (Review SGE-15). Dabei zeigt der Dialog weder den Zugangshinweis („über Zum Job signieren“) noch die
  gewöhnlichen nächsten Schritte; Fortschritt und Signerlisten sind als lokal berechnet und vom Server nicht bestätigt
  gekennzeichnet. Der Vermerk im Formular sagt bei einem Job ohne gültige ID „möglicherweise angelegt“ (Review SGF-10).
  Eine Job-ID gilt nur, wenn sie unverändert verwendbar ist (`parseJobId`, `utils/multisig/jobId.js`: 1 bis 64 Zeichen
  `A-Za-z0-9_-`, kein Secret Key; Node-UUID und PHP-Hex passen); dieselbe Regel gilt für Anlage, Navigation
  (`openMultisigJob`), Pfad (`readMenuStateFromUrl`: ungültige ID zeigt die Jobliste, kein Detailabruf) und Vermerk.
  Eine Antwort mit nicht verwendbarer ID gilt wie eine ohne ID (Review SGF-11). Dieselbe Regel (`readCreatedJobId`)
  gilt in allen anderen Anlagewegen (Liquidity, Trading, Claimable Balances, Sammel-Tausch, Trustlines,
  Multisig-Einstellungen): statt „Anlegen fehlgeschlagen“, das zum erneuten Anlegen verleiten würde, ein offener
  Ausgang mit lokalem Hash und XDR und Verweis auf die Jobliste, kein „Zum Job“, kein Status aus der Antwort, kein
  zweiter Job im selben Dialog (Review SGG-10). „Jetzt signieren“ prüft das XDR gegen den lokalen Hash; ein fremdes XDR in einer sonst
  gültigen Antwort wird weder signiert noch gemergt, und die Tests bilden Anlage, Merge und F-3 nach der Ausgabe beider
  Server nach (Review SGE-18).
- Eingegebene Secrets werden in Entwürfen, Listen und der Eingabe-Historie nicht gespeichert (`containsSecretKey` in
  `frontend/src/utils/secretKeyDetection.js`, mit Prüfsumme, auch über Trennzeichen). Die Eingabe-Historie
  (`utils/inputHistory.js`, alle `TEXT_INPUT_HISTORY_KEYS`: Empfänger, Beträge, Memos, `recentWallets`) lässt beim
  Schreiben jeden Eintrag mit Secret Key weg und bereinigt beim Lesen den Altbestand (einmal zurückgeschrieben, ohne
  Event); „Zahlung senden“ nimmt ihn auch nicht in die Vorschlagsliste auf. Vorher landete ein ins Empfänger- oder
  Memo-Feld eingefügter Secret Key beim Verlassen des Feldes im `localStorage` und als Vorschlag (Review Fable, F-4).
- Ausnahme Lernbereich: Der Story-Modus erzeugt ein zufälliges Keypair nur für das Testnet. Dessen Secret liegt
  unverschlüsselt im `sessionStorage` (`stellar_story_keypair`) und endet mit dem Tab, der Fortschritt im
  `localStorage` enthält keinen Secret. Ältere Einträge mit Secret im `localStorage` werden beim Laden in den
  `sessionStorage` übernommen und dort entfernt. Code: `frontend/src/components/story/StoryContext.jsx`.

### Multisig-Jobs

Ein Job ist eine unsignierte oder teilsignierte Transaktion, die mehrere Signer nacheinander signieren.

- **Anlegen** ist ohne Anmeldung möglich (Rate-Limit: 20 je 300 s und IP bzw. /64, in beiden Backends gleich, gezählt vor allen Prüfungen auch bei kaputtem Body; Node `services/rateLimit.js` vor `express.json()`, PHP `multisigJobsGuard.php`; Antwort 429 `too_many_requests` mit `retryAfter` und Header `Retry-After`). Der Server prüft: XDR dekodierbar, Netz bekannt,
  Transaktionsquelle = Job-Konto (auch bei M-Adresse über das Basiskonto), Gültigkeitsfenster begrenzt. Ohne
  Signer-Daten aus Horizon entsteht kein Job: Horizon nicht erreichbar ergibt 503 `horizon_unavailable`, Konto
  unbekannt (Horizon 404) 400 `account_not_found` (beide Backends). Früher entstand dann ein Job mit leeren
  Signern und nötigem Gewicht 1, der falsch angezeigt wurde (Review Fable, Befund F-8).
- **Lesen** (Liste, Detail, Ablehnen, Löschen): Offene Jobs werden live neu berechnet, wenn Horizon antwortet
  (Signer, Schwellen, nötiges Gewicht, gesammeltes Gewicht über `verifyCollected`, Status), nichts davon wird
  gespeichert. Ein inzwischen entfernter Signer zählt also nicht mehr. Antwortet Horizon nicht, gilt der
  gespeicherte Stand. Endzustände werden ohne Horizon-Abfrage aus dem gespeicherten Stand gezeigt. Auf gespeicherte
  `collectedSigners` wird nur bei nicht lesbarem XDR zurückgegriffen (`summarizeJob` in `api/multisig.php`,
  `recomputeJobState` in `server.js`; Befund F-11). Die Sequenz für den Lebenszyklus kommt von `accountId`; das
  reicht, weil Anlegen und Merge Quelle = `accountId` erzwingen (K1). Den Status `submit_unclear` lässt die
  Neuberechnung stehen (siehe Unklares Sendeergebnis).
- **Signatur hinzufügen (Merge):** Der Server übernimmt nur Signaturen von aktuellen Signern des Kontos, je Signer
  höchstens eine (die zuerst vorhandene, also die schon gespeicherte) und insgesamt höchstens 20 Signaturen
  (Stellar-Grenze, `services/txSignatures.js`, `api/txSignatures.php`). Grund für „je Signer eine“: Ed25519 erlaubt
  mehrere verschiedene gültige Signaturen desselben Keys; zwei davon im Envelope lehnt das Netz mit
  `tx_bad_auth_extra` ab, ein Mitsigner könnte den Job so sabotieren (Review Fable, Befund F-5). Merge prüft zuerst
  den Hash, dann die Quelle. Antwortet Horizon beim Merge nicht, antworten beide Backends 502 `signers_unavailable`
  und ändern nichts (Node rechnete früher mit dem gespeicherten Stand weiter und sendete gegebenenfalls, Befund F-9).
- **Job-Token:** Wer Job-Details lesen will, braucht ein Token (Header `x-job-token`, nie in der URL). Es gibt das
  Token beim Anlegen oder über eine **Challenge**: Der Server erzeugt eine Nonce für Job und Signer (60 s gültig,
  einmalig), der Client signiert sie lokal und schickt sie mit der Signatur zurück (Feld `challenge`), der Server
  prüft die Signatur und ob der Key aktuell Signer des Kontos ist. Je Job und Signer können mehrere Challenges offen
  sein (höchstens 5, dazu weiter 20 je Job und 2000 gesamt; bei Überlauf fällt jeweils die älteste weg). Schlüssel
  ist die Nonce. Token, Ablehnen und Löschen verbrauchen nur genau die mitgeschickte Nonce, und nur wenn sie für
  diesen Job und diesen Signer ausgestellt wurde; das geschieht vor der Signaturprüfung und unabhängig von deren
  Ergebnis (kein Replay). Andere offene Challenges desselben Signers bleiben. Fehlt die Nonce im Body, ist sie keine
  strikte base64 mit genau 32 Byte, unbekannt, abgelaufen oder für einen anderen Job oder Signer ausgestellt,
  antworten beide Backends 400 `challenge_missing_or_expired`; eine fremde Nonce wird dabei nicht verbraucht.
  Vorher gab es je Job und Signer genau eine Challenge: Wer Job-ID und Signer-Adresse kannte (beides öffentlich),
  konnte sie per `POST /challenge` ersetzen oder mit einer falschen Signatur verbrauchen und so Anmeldung, Ablehnen
  und Löschen eines ehrlichen Signers scheitern lassen (Sabotage, kein Geldrisiko). Code und gemeinsame Fälle:
  `services/challengeStore.js`, `api/challengeStore.php`, `test/assets/challenge-cases.json`. In PHP liegen die Challenges in `api/data/challenges.json`; scheitert dort das Schreiben (Kodieren,
  Temp-Datei oder Umbenennen), antworten Challenge, Token, Ablehnen und Löschen mit 500 und geben keine Nonce
  heraus. Vorher wurde der Fehler verschluckt, und eine Nonce ließ sich bis zum Ablauf mehrfach einlösen (F-13).
  Ein 503 `horizon_unavailable` bei Token, Ablehnen oder Löschen verbraucht die mitgeschickte Challenge ebenfalls; der nächste
  Versuch holt eine neue (bewusst so, B3-7: Verbrauch unabhängig vom Ausgang, kein getrenntes Lesen und Verbrauchen
  an der Stelle, die die Zweckbindung trägt). Mit gemerktem Key oder einem schon eingegebenen Key im Job-Detail
  (Entsperren, Ablehnen) geht der nächste Versuch ohne neue Eingabe. Beim Löschen in der Liste mit eingegebenem Key
  muss der Key danach neu eingegeben werden, weil das Feld nach jedem Lauf geleert wird, auch bei Fehlschlag (kein
  Secret im Feld stehen lassen).
- **Kein Token ohne gespeichertes Token (SGB-2):** Hat ein Job kein brauchbares Token gespeichert (fehlend, leer, kein
  String, andere Zeichen), antworten beide Backends auf den Token-Abruf mit 409 `token_unavailable`, erst nach
  Challenge, Signatur und Signer (die Challenge ist dann verbraucht wie bei 403 und 503). Vorher kam 200, in Node ohne
  Feld, in PHP mit leerem String, und der Client konnte das als Freischaltung werten. Detail und Merge vergleichen nur
  mit einem gespeicherten Token, das `isUsableJobToken` erfüllt (`server.js`, `api/multisig.php`): vorher machte
  `String()` bzw. `(string)` aus einer Liste `['tok-a']` den Wert `tok-a`, aus `123` den Wert `123` und in PHP aus
  einem Array `Array`, und ein solcher Header galt (nur bei beschädigter Jobdatei, die Server erzeugen immer einen
  String). Der Header verliert am Rand in beiden nur Leerzeichen und Tab; Node entfernte vorher auch NBSP und Form
  Feed, PHP dagegen NUL. Der Server prüft nur Typ und Zeichen (1 bis 128 aus `[A-Za-z0-9_-]`), das Frontend verlangt
  zusätzlich mindestens 32 Zeichen (Parser `jobResponse.js`, Review SGB-2); echte Tokens (43 Zeichen base64url in
  Node, 64 hex in PHP) erfüllen beides. Gemeinsame Fälle: `test/assets/job-token-cases.json`. Nach dem Entfernen der
  Ränder muss auch der gelieferte Header dieselbe Formregel erfüllen, bevor verglichen wird (beide Backends, Review
  SGC-18; am Ergebnis ändert das nichts, der Vergleich lehnt andere Längen ohnehin ab). Den Rand entfernt Node mit
  einer Schleife statt mit `/^[ \t]+|[ \t]+$/g` (siehe Lineare Randbereinigung).
- **Zweckbindung:** Signiert wird nie die rohe Nonce, sondern `skm:<zweck>:` plus Nonce (`token`, `decline`,
  `delete`). Grund: Eine Stellar-Transaktionssignatur ist eine Ed25519-Signatur über 32 Bytes (Hash). Würde der Client rohe 32 Bytes
  signieren, könnte ein bösartiges Backend einen Transaktions-Hash als „Challenge“ schicken und bekäme eine gültige
  Transaktionssignatur. Mit Präfix ist keine signierte Nachricht 32 Bytes lang, und eine Signatur für einen Zweck
  gilt nicht für einen anderen. Code: `services/challengeStore.js`, `api/challengeStore.php`,
  `frontend/src/utils/multisigApi.js`. Das hängt nicht am Server: Der Client signiert nur eine Nonce, die strikte
  base64 mit genau 32 Byte ist (gleiche Strenge wie K5 im Backend, `decodeChallengeNonce`), sonst nichts und mit
  Hinweis. Mit einer 22-Byte-Nonce wäre `skm:token:` plus Nonce sonst genau 32 Byte lang (Review Fable, F-6).
- **signer, signature und challenge unverändert (SGC-19):** Die JSON-Felder der Challenge-Routen (Challenge holen,
  Token, Ablehnen, Löschen) werden in beiden Backends ohne Randbereinigung streng gelesen. Vorher entfernte Node an
  `signer` und `signature` Unicode-Leerraum (NBSP, U+2003), PHP dagegen NUL und LF; derselbe Wert galt nur in einem
  Backend. JSON kennt anders als ein HTTP-Header keinen Rand-Leerraum, und das Frontend sendet den Key aus dem Keypair
  und die Signatur aus `sign()`. `signer` muss ein G-Strkey mit Prüfsumme sein (`isClassicAccount`,
  `skm_is_classic_account`), sonst 400 `invalid_signer` vor der Challenge. `signature`: kein String oder leer 400
  `missing_signature` ohne Verbrauch, jeder andere String verbraucht die Nonce und ist bei Randzeichen 403
  `invalid_signature`; das gilt jetzt auch für eine Signatur nur aus Leerzeichen (vorher 400). Gemeinsame Fälle:
  `test/assets/challenge-cases.json` (`bodyEdges`).
- **Ablehnen:** nur aktuelle Signer, nicht nach eigener Signatur, nicht im Endzustand und nicht bei
  `submit_unclear` (409). Gewicht und Threshold kommen live.
- **Grund der Ablehnung** (J2, 06.12.2026): Pflicht, sonst 400 `invalid_reason`. Geprüft in beiden Backends gleich
  (`normalizeDeclineReason`, `skm_normalize_decline_reason`, Frontend `utils/multisig/declineReason.js`, gemeinsame
  Fälle `test/assets/decline-reason.json`): String, höchstens 1000 Codepoints roh, NFC, Trim, 3 bis 200 Codepoints,
  keine Zeichen aus Cc, Cf, Zl, Zp, Cs, Co, Cn (Zeilenumbrüche, Bidi-Steuerzeichen U+202A bis U+202E und U+2066 bis
  U+2069, unsichtbare Zeichen U+200B bis U+200F und U+FEFF, Private Use, nicht vergebene Codepoints; auch ZWJ-Emoji
  fallen darunter), keine mit der Eigenschaft Default_Ignorable_Code_Point (unsichtbar dargestellt: U+034F, U+115F,
  U+1160, U+3164, U+FFA0, Variation Selectors U+FE00 bis U+FE0F und U+E0100 bis U+E01EF, also auch Emoji mit U+FE0F)
  und kein U+2800 (Braille leer), höchstens drei Kombinationszeichen (`\p{M}`) hintereinander, damit kein Stapel über
  die Zeile und die Kennzeichnung ragt (Review J-3; der Kasten im Detail hat dazu `overflow-hidden`). Kein Secret
  Key: weder `S[A-Z2-7]{55}` nach Entfernen von Leerzeichen (ohne Prüfsumme, auch ein Key mit Tippfehler) noch ein
  Secret Key mit gültiger Prüfsumme nach der Regel von `containsSecretKey` (`utils/secretKeyDetection.js`: NFKC,
  Großschreibung, G- und M-Adressen heraus, alles außer Base32 entfernt; das Frontend nutzt die Funktion direkt, Node
  `StrKey.isValidEd25519SecretSeed`, PHP `StrKey::isValidSeed`, ohne SDK gilt jeder Kandidat als Treffer). So wird auch
  ein Key mit Bindestrich, Punkt, Schrägstrich, klein oder in Vollbreite erkannt; vorher kam er durch (Review J-1).
  Trim wie Node: Tab, LF, VT, FF, CR und Zs; PHP schreibt VT als `\x0B`, weil `\v` in PCRE auch U+0085, U+2028 und
  U+2029 meint (Review J-4). PHP ohne `intl` nimmt nur reines ASCII an (fail-closed). Geprüft
  wird vor dem Verbrauch der Challenge, wie die übrigen Eingaben (`invalid_signer`, `missing_signature`): Ein Tippfehler
  kostet so keine Challenge aus dem Budget (20 je Minute und IP), und ein Dritter gewinnt nichts, weil er eine fremde
  Nonce ohnehin nicht verbrauchen kann (siehe Zweckbindung). Ungültige Altwerte verwerfen beide Backends beim Lesen und
  beim Schreiben der Jobdatei (nur `reason`, die Ablehnung bleibt). Das Frontend zeigt den Grund nur als Text
  (React-Escaping, `<bdi>`, keine Links, kein Markdown) unter „Begründung des Signers, von SKM nicht geprüft“ und
  prüft ihn vor der Anzeige erneut; besteht er nicht, steht dort „nicht angezeigt“. **Lesbar für jeden mit der
  Kontoadresse:** Die Liste (`GET /api/multisig/jobs`, ohne Token) liefert `declinedSigners[].reason` mit, ebenso der
  Export vor dem Löschen. Entscheidung Michael 06.12.2026 (Review J-2): bleibt so; der Hilfetext im Dialog sagt es
  offen und bittet, nichts Vertrauliches einzutragen, der Datenschutztext nennt es, ein Routentest in beiden Backends
  hält es fest. Der Grund ist **nicht signiert** (siehe Akzeptierte Restrisiken).
- **Löschen** (`POST /api/multisig/jobs/:id/delete`): nur aktuelle Signer des Job-Kontos (live geprüft, Gewicht > 0),
  Besitznachweis per Challenge mit Zweck `delete`, nur im Endzustand (sonst 409 `not_final`). Das Job-Token reicht
  nicht: Es hat auch, wer den Job angelegt hat, und es bleibt gültig, wenn ein Signer später entfernt wird
  (Review Runde 2, Befund C1). Das Löschen aller Jobs eines Netzes bleibt dem Admin-Endpunkt mit
  `MULTISIG_ADMIN_TOKEN` vorbehalten.
- **Aufbewahrung gesendeter Jobs** (J1, 06.12.2026): Ein gesendeter Job (`submitted_success`, `submitted_failed`, auch
  `submittedExternally`; `submitted_failed` kann auch eine Ablehnung vor dem Ledger sein, etwa `tx_bad_auth`, die
  Frist gilt trotzdem, Texte sagen deshalb „an das Netz gesendet“, nicht „im Ledger“, Review J-5) ist erst 90 Tage
  nach dem Senden löschbar
  (`MULTISIG_SENT_RETENTION_DAYS`, `services/multisigRetention.js`, `api/multisigRetention.php`, gemeinsame Fälle
  `test/assets/delete-retention.json`). So kann ein einzelner Signer den Nachweis, wer was signiert hat, nicht gleich
  nach dem Senden für alle entfernen. Maßgeblich ist die Serveruhr; Zeitpunkt `submittedAt`, sonst `createdAt`, nur
  striktes ISO 8601 mit Zeitzone, Jahr 1970 bis 9000 (Review J-10). Ist keiner lesbar, ist der Job über SKM nicht löschbar (fail-closed). Vorher
  antworten beide Backends 409 `retention_period` mit `deletableAt`; geprüft wird nach Signer und Endzustand, damit ein
  fremder Aufrufer nichts über den Job erfährt, und vor `ledger_check_pending`. Die Challenge ist dann verbraucht wie
  bei anderen Fehlern. Liste und Detail liefern `deletableAt` nur in der Antwort, gespeichert wird es nicht.
  `expired`, `obsolete_seq` und `rejected` bleiben für Signer sofort löschbar (nicht gesendet). Das automatische
  Aufräumen in PHP (`pruneOldJobs`) hält gesendete Jobs ebenso bis zum Ende der Frist, ohne lesbaren Zeitpunkt
  dauerhaft, und alle anderen Endzustände 90 Tage ab `createdAt` (`JOB_RETENTION_DAYS`, vorher 30). Grund: Ein
  außerhalb von SKM gesendeter Job, den noch niemand geklärt hat (ADR 0014), steht als `expired`, `obsolete_seq` oder
  `rejected` und verlor nach 30 Tagen den Nachweis, bevor die Frist greifen konnte (Review J-9, Entscheidung Michael
  06.12.2026). Node räumt nicht auf. Der Admin-Endpunkt löscht bewusst ohne Frist (Testnet-Reset). Vor dem Löschen in
  der Liste speichert das Frontend die ausgewählten Jobs als JSON-Datei, scheitert das, wird nichts gelöscht. Ob der
  Browser die Datei gespeichert hat, kann es nicht prüfen; deshalb fragt danach ein eigener Dialog „Datei gespeichert?
  Jobs jetzt löschen“ (Fokus auf Abbrechen), gelöscht werden erst danach und genau die exportierten Jobs, und die
  Blob-URL wird erst nach 60 s freigegeben (Review J-6). Die Datei enthält nur, was die Liste ohnehin liefert (kein
  Secret, kein Token, kein XDR, aber die Gründe der Ablehnungen).
- **Signer-Prüfung bei Horizon-Ausfall:** Token, Ablehnen und Löschen prüfen die Signer live. Ist Horizon nicht
  erreichbar (Netz, Timeout 10 s, 5xx), antworten beide Backends 503 `horizon_unavailable`, nicht 403: Der Ausfall sagt
  nichts über die Signer, und die UI soll nicht „kein Signer“ melden. Ein Horizon-404 (Konto unbekannt) bleibt 403
  `forbidden`. Der Timeout verhindert, dass ein hängendes Horizon den Job-Lock (Node) belegt.
- **Speicherfehler und kaputtes JSON:** Schlägt das Schreiben der Jobdatei fehl, melden Anlegen, Merge, Ablehnen und
  Löschen in beiden Backends HTTP 500. Node liest die Datei beim ersten Zugriff nach dem Start und bei späteren
  Zugriffen frisch. Eine fehlende Datei erlaubt die Anlage des ersten Jobs. Bei fehlenden Leserechten, defektem
  Symlink, ungültigem JSON oder einer äußeren Struktur ohne JSON-Liste in `items` bricht die Operation ab.
  Die Datei bleibt bytegenau erhalten. Nach Wiederherstellung genügt die nächste Anfrage (SKM-04).
  Node führt Lesen, Mutator und Schreiben in seiner Schreibwarteschlange unter demselben Dateilock aus
  (`services/multisigJobStore.js`, `services/jsonFileStore.js`), PHP unter `flock` in `withJobsLock`.
  Der erste Schreibversuch kann den Lock schon bei fehlender Jobdatei nehmen. Erst das atomare `rename`
  der fertigen Temp-Datei veröffentlicht den neuen Bestand. Ein Fehler bei der anschließenden Lock-Freigabe
  wird in Node geloggt (Reviews B3-2/B3-3 und N2-2/N2-3).
  Merge und Ablehnen schreiben nur, wenn der gespeicherte Status noch dem gelesenen gleicht, sonst 409 mit dem aktuellen
  Status (`replaceJobIfUnchanged`, Review N2-4): Der Job-Lock schützt nicht vor dem Ablaufwächter, den jedes Anlegen und
  jeder Merge über alle Jobs laufen lässt, und der Merge überschrieb ein so gesetztes `expired` mit dem alten Stand. PHP
  entscheidet unter dem Dateilock auf frisch gelesenem Stand. Vor dem Senden läuft der Wächter in beiden Backends auf den
  frisch gelesenen Job: Ein Altjob ohne Zeitgrenze, älter als 7 Tage, endet beim Merge als `expired` (409) und wird nicht
  gesendet; vorher war der Write-ahead `submit_unclear` vom Wächter ausgenommen, und der Job wurde gesendet. Kaputtes JSON im
  Body ergibt 400 `invalid_json` ohne Stacktrace und ohne Body-Inhalt. Sendet das Backend (Anlegen oder Merge erreicht
  die Schwelle), speichert es den Job **vorher** als `submit_unclear` (Write-ahead, mit der neuen Signatur), sendet erst
  danach und schreibt dann das Ergebnis, und zwar nur, wenn der Job noch `submit_unclear` ist (`applySubmitOutcome` in
  `server.js` und `api/multisig.php`; Node hält dabei den Job-Lock, PHP gibt den Dateilock während des POST frei).
  Scheitert das Speichern vor dem POST, wird nicht gesendet (500 `multisig.jobs.save_failed` bzw. `merge_failed`).
  Scheitert es danach, lautet der Code `multisig.jobs.save_failed_after_submit` (500, beide Backends); der Job steht dann
  als `submit_unclear` in der Datei und wird über die Klärung entschieden, nie erneut gesendet. Dasselbe gilt, wenn der
  Prozess zwischen POST und Speichern stirbt. Vorher blieb in beiden Fällen der alte Stand (pending/ready) stehen, ein
  weiterer Merge sendete erneut, und eine schon ausgeführte Transaktion konnte als `obsolete_seq` enden (Review
  Fixrunde Opus, R-3). Damit sendet das Backend jede Transaktion eines Jobs höchstens einmal: Ein Job, der einmal
  gesendet wurde, ist `submit_unclear` oder final, und beide nehmen keinen Merge mehr an. Die Abbildung
  `tx_bad_seq`/`tx_too_late` auf `obsolete_seq`/`expired` beim Merge betrifft also nur das erste und einzige Senden; ein
  Weg, der einen schon gesendeten Job ohne Hash-Abfrage `obsolete_seq` setzt, bleibt nicht. Ein Einreichen außerhalb
  des Backends (ein Signer reicht das angezeigte XDR selbst ein) klärt das Lesen über den `txHash` (siehe unten,
  ADR 0014).
- **Außerhalb von SKM gesendete Jobs** ([ADR 0014](adr/0014-extern-gesendete-jobs-ueber-txhash-klaeren.md)): Die
  Klärung von `submit_unclear` prüft beim Lesen auch Jobs, die gespeichert offen oder `expired`, `obsolete_seq` bzw.
  `rejected` ohne `ledgerCheckedAt` sind, sobald die Sequence laut Live-Daten verbraucht ist. Diese Endzustände setzt
  SKM ohne Blick ins Ledger (Wächter, Merge, Ablehnen); ohne Klärung legten die Signer den Auftrag neu an und die
  Zahlung ginge doppelt raus. Gefunden: `submitted_success` bzw. `submitted_failed` mit `submittedExternally: true`,
  Ledger in `submittedResult` (F-3-Format unverändert), Zeit aus Horizon in `submittedAt`. Der Datensatz zählt nur,
  wenn sein `hash` oder `inner_transaction.hash` dem Job-Hash gleicht (gilt auch für `submit_unclear`); ein Fee-Bump als
  Hülle wird über den inneren Hash gefunden (Testnet-Probe 16.11.2026). Sicher nicht gefunden (R-1): `obsolete_seq`,
  gespeichert `obsolete_seq` und `rejected` bleiben (ein `expired` des Wächters nach einem Widerruf wird `obsolete_seq`).
  Kennt Horizon das Konto nicht mehr (404), gilt die Sequence als verbraucht. Geprüft wird die Sequence der Tx-Quelle
  (bei Altjobs von vor K1 nicht `accountId`). Ein Endzustand mit nicht verbrauchter Sequence gilt als geklärt, sobald
  Horizon einen Ledger mehr als 60 s nach `maxTime` meldet (Status bleibt); ein gespeichert offener Job mit freier
  Sequence wird dann als `expired` gespeichert, beides unter dem Job-Lock mit Statusvergleich und nur mit Ledger-Zeit
  (Review SGE-6). Als Konto-Sequence zählt nur eine positive Ganzzahl in Dezimalform ohne Vorzeichen und führende Null
  im Bereich von int64, als Text, geprüft am Rohwert der Horizon-Antwort; eine unquotierte JSON-Zahl (auch 100.0 oder
  1e2) gilt in Node und PHP als unbekannt, weil JSON.parse und json_decode sie verschieden lesen (Review SGH-5); alles andere gilt wie ein Horizon-Fehler als unbekannt
  (kein Marker, `ledgerCheckPending`, Löschen 409), damit eine defekte Antwort nie eine freie Sequence vortäuscht und
  eine Klärung abschließt (Review SGF-1). Node liest den Rohwert wie PHP über `GET /accounts/{id}`
  (`accounts().accountId().call()`); `AccountResponse.sequenceNumber()` des SDK machte aus 0x64, 1e2 und 0100 die Zahl
  100 und warf bei einer Zahl oder Text (Review SGG-2). In Schreibwegen gilt unbekannt nicht als frei: Anlegen und Merge
  brechen nach der Prüfung auf sicher abgelaufene Zeit (409) ab, vor Jobanlage, Signaturänderung, Write-ahead und
  Senden (Anlegen 503 `horizon_unavailable`, Merge 502 `signers_unavailable`, Job unverändert; Review SGG-1). Jede gespeicherte Klärung setzt
  `ledgerCheckedAt`, danach keine Abfrage mehr. Das Anlegen lehnt eine schon tote Transaktion ab (409 `tx_not_viable`),
  das Löschen einen ungeprüften Kandidaten mit verbrauchter Sequence (409 `ledger_check_pending`).
  Horizon-Fehler, 404 vor der Marge oder fehlendes `successful` speichern nichts. Gespeichert wird unter dem Job-Lock
  nur, wenn der Job noch existiert und denselben Status wie beim Lesen hat. Gemeinsames Budget von 5 Abfragen je
  Anfrage, `submit_unclear` zuerst, dann Kandidaten mit mindestens einer gültigen gesammelten Signatur vor unsignierten
  (eine Signatur kann nur ein Signer erzeugen, Jobs anlegen jeder), in jeder Gruppe nach `maxTime` entscheidbare, dann
  älteste `maxTime`. Gesendet wird nie. Der Hinweis „Im Ledger gefunden, nicht über diesen Job gesendet“ sagt nicht,
  wer gesendet hat, und nicht „außerhalb von SKM“ (es kann ein anderer Job mit derselben Transaktion sein). Ist ein
  Kandidat mit verbrauchter oder unbekannter Sequence noch nicht geklärt, tragen Liste und Detail `ledgerCheckPending`
  (nur in der Antwort), und das Frontend sagt statt „Lege den Auftrag bei Bedarf neu an“, dass noch geprüft wird und
  der Auftrag bis dahin nicht neu angelegt werden soll; auch das Detail ohne gemerkten Key, das ohne Token nicht lädt,
  übernimmt den Stand aus der Liste.
- **Zeitbudget der Jobliste (SFR-11):** `GET /api/multisig/jobs` hat in beiden Backends ein gemeinsames Budget von 40 s
  für alle Horizon-Abrufe einer Anfrage (Signer offener Jobs, Kontodaten, Transaktion und Ledger-Zeit der Klärung;
  `services/horizonBudget.js`, `api/horizonBudget.php`). Ein Abruf startet nur, wenn noch mindestens 1 s übrig ist, und
  endet spätestens mit dem Budget; ein Treffer im Signer-Cache kostet nichts. Die 40 s beginnen erst nach Laden und
  Filtern der Jobdatei (Lesen und Lock der Datei zählen nicht mit). Begründung: Der Client bricht nach 60 s ab,
  20 s bleiben für Lock, XDR- und Signaturprüfung, Speichern der Klärung und Übertragung. PHP nimmt zusätzlich
  `max_execution_time` minus 10 s, wenn der Wert gesetzt ist (Webserver- und FastCGI-Grenzen zählen Wanduhrzeit).
  Ist das Budget erschöpft, gilt derselbe Weg wie bei nicht erreichbarem Horizon: gespeicherter Stand (Signer,
  Schwellen, `requiredWeight`), Status daraus berechnet, unbekannte Sequence als `ledgerCheckPending` (ES-8), kein 404
  ohne Ledger-Zeit wird endgültig, nichts wird gespeichert oder gecacht, nie gesendet. Ein Job, dem so eine nötige
  Abfrage fehlte (Budget oder Horizon-Fehler, nicht die Grenze von 5 Klärungen), trägt in der Liste `liveCheckIncomplete:
  true` (nur in der Antwort, nie gespeichert, nicht im Detail); die Antwort dann den Header `X-Skm-List-Partial: 1`
  (per `Access-Control-Expose-Headers` lesbar). Die Liste zeigt einen Hinweis mit Neu laden (der Signer-Cache macht den
  zweiten Versuch schneller) und sagt, keinen Auftrag neu anzulegen; betroffene Jobs nennen den Grund in der Zeile und
  sind nicht zum Löschen auswählbar. Die Liste signiert nie; Detail, Merge, Signieren, Senden, Ablehnen und Löschen
  prüfen weiter live und haben kein Budget. Gemeinsame Fälle `test/assets/job-list-budget.json`.
- **Wartefrist und Transportabbruch (SFX-12):** Die Frist eines Abrufs begrenzt nicht nur das Warten, sondern auch die
  Verbindung. Node: `Promise.race` beendet das Warten; zusätzlich setzt `services/horizonTransport.js` je Anfrage
  `timeout` und `maxRedirects: 0`, damit nimmt der HTTP-Client des SDK den begrenzten Weg, der Verbindung und Body
  per `AbortSignal.timeout` tatsächlich abbricht (`test/horizonTransport.test.js` wird rot, wenn ein SDK-Update das
  still ändert). PHP: Guzzle mit `timeout` und `connect_timeout`, cURL (Transaktion, Ledger-Zeit) mit Millisekunden.
  **Weiterleitungen folgt in beiden Backends keine Kontoabfrage mehr**, für Liste, Detail, Token, Merge, Ablehnen,
  Löschen und Anlegen gleich (Node über `horizonReadServerForNet`, PHP `horizonClient` mit `allow_redirects` false;
  cURL folgte nie). Vorher folgte Guzzle einer Weiterleitung mit neuer Frist, die Liste konnte das Budget
  überschreiten. Eine Weiterleitung ist ein Abfragefehler (wie Horizon nicht erreichbar: 503 bzw. gespeicherter Stand),
  nie „Konto unbekannt“. Kommt eine Antwort trotzdem nach Budgetende an, wird sie vor der Übernahme verworfen
  (`allowsResult`): nicht im Signer-Cache, nicht im Ergebnis, der Job gilt als nicht live geprüft. Das gilt für Erfolg
  wie Fehler, auch für ein 404: Node gleicht seit SFY-13 auch im Fehlerzweig vor der Auswertung ab
  (`services/accountMetaFetch.js`), vorher ergab ein spätes 404 „Konto unbekannt“ ohne Warnflag; PHP prüft nach jedem
  Ergebnis. Gemeinsame Fälle 404 vor und nach Fristende in `test/assets/job-list-budget.json`.
  `MULTISIG_LIST_BUDGET_MS` (nur Tests, Node) kann das Budget nur verkleinern. Senden ist davon nicht betroffen.
- **Ablauf während des Abrufs (SFX-13):** Nach allen Horizon-Abrufen der Liste (Signer und Klärung) nehmen beide
  Backends einen gemeinsamen Zeitpunkt und ziehen offene Jobs (`pending_signatures`, `ready_to_submit`) auf `expired`,
  wenn ihre maxTime inzwischen vorbei ist, vor Statusfilter und Ausgabe. Vorher nahm Node die Zeit vor dem parallelen
  Laden, PHP je Zeile, ein während des Abrufs abgelaufener Job erschien noch als wartend. Das gilt auch bei
  ungeprüfter Sequence (gleiche Regel wie `computeMultisigLifecycleStatus` mit gespeichertem Stand). Endzustände,
  auch Ergebnisse der Klärung, `submit_unclear` und `obsolete_seq` bleiben; `ledgerCheckPending` und
  `liveCheckIncomplete` bleiben stehen; gespeichert wird nichts.
- **Zusammenführen in der Liste (SFY-5):** Liefern Konto- und Signerabfrage oder zwei Seiten verschiedene Stände
  desselben Jobs, gilt der mit mehr Beweiskraft: Ledger-Ergebnis (`submitted_success`, `submitted_failed`) vor
  `submit_unclear` vor abgeleitetem Endzustand vor offen. Zwei gleich starke, verschiedene Stände im selben Abruf
  kennzeichnen den Job mit `liveCheckIncomplete`, die Liste zeigt einen eigenen Hinweis. Nur Anzeige, Aktionen prüft
  der Server. Zwei verschiedene Ledger-Ergebnisse gelten auch beim Nachladen über die Seitengrenze als Widerspruch;
  die Zeile behält „gesendet“, der Hinweis wird aus allen zusammengeführten Zeilen abgeleitet (Review SFZ-5). Eine
  belegte Klärung (`resolvedAt`, beide Server setzen es nur, wenn der Ledger-Abgleich den Status ändert, und keine
  ausstehende Prüfung) steht über `submit_unclear`; ein nur aus Zeit oder Sequence abgeleiteter Endzustand verdeckt
  einen unklaren Submit weiter nicht (Review SFZ-10). Als Beleg zählt nur ein lesbarer Zeitpunkt in `resolvedAt`
  bei boolescher, nicht ausstehender Prüfung; Prüfflags, die nicht boolesch sind, gelten als gesetzt. Dieselbe Job-ID
  mit anderem `txHash` ist ein Widerspruch: ein unklarer Submit bleibt sichtbar, die Zeile ist nicht auswählbar
  (Review SGA-3). Die Liste fragt im Netz des Kopfs (`useGlobalNetwork`, Registry), nicht im wörtlichen Speicherwert
  (Review SGA-5). Löschen gleicht die vorgemerkten Jobs nach dem Key-Lesen, vor der letzten Bestätigung und vor jeder
  Löschanfrage mit dem aktuellen Stand ab (Status, Hash, kein neuer Widerspruch, kein laufender Abruf); sonst wird
  nichts mehr gelöscht und neu exportiert (Review SGA-4). Seit SGB gilt eine Klärung nur mit `resolvedAt` in einem
  der beiden Serverformate mit gültigem Kalendertag (`parseServerTimestamp`), nur für `expired` und `obsolete_seq` und
  nur ohne ausstehende oder unvollständige Prüfung; ein mitgeliefertes `null` als Prüfflag gilt als gesetzt, ein
  fehlender Hash auf einer Seite als Widerspruch (Review SGB-12). Ein erkannter Widerspruch bleibt bis zu einem
  vollständigen Neuabruf, auch wenn eine spätere Antwort mehr Beweiskraft hat (Review SGB-13). Löschen ist ein
  Ablauf ab dem Klick auf „Löschen“: Er hält Konto, Netz, Sperre und die Auswahl (ID, Hash, Status) fest, sperrt die
  Auswahl bis zum Ende und prüft vor dem Export, vor der letzten Bestätigung, vor jeder Challenge und vor ihrer
  Signatur. Abbrechen, Sperre und Wechsel entwerten ihn; Sperren leert Key-Feld, vorgemerktes Keypair und Bestätigung
  (Review SGB-14 bis SGB-17). Sperre, Konto- und Netzwechsel geben dabei auch einen auf die Bestätigung wartenden
  Ablauf frei und beenden eine Wartezeit nach 429 sofort; danach lässt sich neu auswählen (Review SGC-12). Vor dem
  Lesen des Keys (Öffnen und Löschen) müssen Anzeige und gespeichertes Netz übereinstimmen, das Netz geht ausdrücklich
  an `getSessionSecret`, der Ablauf liest Konto und Netz der aktuellen Anzeige, das Öffnen hat eine eigene Generation
  (ein spätes Lesen öffnet kein Feld), und das Key-Feld ist ab dem Klick gesperrt (Review SGC-13). Löschbar ist nur
  eine Zeile mit Hash im Serverformat (64 Hexzeichen, `isTxHash`), schon als einzelner Treffer (Review SGC-14). Im
  Widerspruch bleibt ein belegter Ledger-Erfolg unabhängig von der Reihenfolge sichtbar (Review SGC-15). Bei offenem
  Löschfeld lässt sich die Auswahl nicht erneut öffnen, Schließen entwertet ein laufendes Öffnen, und Fehler vor dem
  ersten Öffnen stehen außerhalb des Felds (Review SGD-14). Nach einer Sperre verlangt ein offenes Feld den Key erneut;
  ein Netzwechsel hin und zurück vor dem nächsten Rendern setzt eine wartende Bestätigung und die Wartezeit über die
  gemeinsame Netzepoche sofort zurück (Review SGD-15). Als
  Klärungsbeleg zählt `resolvedAt` nur in den beiden UTC-Formen der Server (Node `…000Z`, PHP `+00:00`) und nicht vor
  `createdAt` (Review SGC-22); ein nacktes `Z` ohne Millisekunden schreibt keiner der Server und zählt nicht, ein
  mitgeliefertes, aber unlesbares `createdAt` reicht für die Heraufstufung nicht (Review SGD-17), auch nicht `null` oder
  leer; nur ein fehlendes Feld (Altjob) lässt die Form allein gelten (Review SGE-14). Eine Zeile mit
  `ok` ungleich `true` oder verschiedenen `id` und `jobId` ist nicht auswählbar und gilt als Widerspruch (Review SGD-16). Ablehnen und Löschen zählen eine 2xx-Antwort nur mit lesbarem JSON und `ok: true`,
  Ablehnen zusätzlich mit `status` und `declinedSigners`; sonst `invalid_response`: kein Erfolg, kein Merken, Stand
  neu laden. Der Job-GET behält bei Fehlern den HTTP-Status, damit ein abgelehntes geholtes Token zur erneuten
  Anmeldung führt (Review SGC-16). Eine Ablehnung zählt nur mit Folgestatus offen oder `rejected` und dem eigenen Key in
  `declinedSigners` (Review SGD-12). Die erneute Anmeldung ist auch bei geladenem Job sichtbar, mit Hinweis auf den
  möglicherweise veralteten Stand; GET-Fehler heißen `get_failed` (Review SGD-13). `parseJob` prüft auch die Einträge
  von `signers`, `collectedSigners`, `missingSigners` und `declinedSigners` (Objekt, `publicKey` falls vorhanden ein
  Text); ein defekter Eintrag ändert den letzten geprüften Stand nicht (Review SGD-8).
- **Ablauf-Objekt und Netzepoche (Review SGB, Baustein 1):** `utils/globalNetwork.js` führt eine gemeinsame
  Netzepoche (`getNetworkEpoch`), die bei jedem echten Wechsel steigt, auch bei Hin und Zurück in einem anderen Tab, bei
  geändertem Speicher ohne Ereignis und bei einem Ereignis, dessen Detail vom gespeicherten Netz abweicht.
  `utils/flow/actionFlow.js` (`startFlow`, `useActionFlow`) hält beim Start eines Ablaufs Netzepoche, gespeichertes
  Netz, Sperr-Epoche und eigene Quellen fest; `valid()` ist nach der ersten Abweichung endgültig falsch. Je Bereich
  läuft höchstens ein Ablauf, seine Eingaben sind währenddessen gesperrt.
- **Strenger Antwortparser (Review SGB, Baustein 2):** `utils/multisig/jobResponse.js` prüft Zugriffstoken, Jobs
  (ID und Hash, wenn erwartet, bekannter Status, Prüfflags), Zeitstempel und JSON. `utils/multisigApi.js` liefert ein
  Token nur, wenn es gültig geformt ist, behandelt unlesbares JSON bei Status 2xx als eigenen Fehler
  (`invalid_response`, beim Merge mit `mayBeSent`) und gibt den Fehlercode des Backends als `code` neben dem
  übersetzten Text weiter (Review SGB-2, SGB-8).
- **Filter und Zähler der Jobliste (SFR-10):** `accountId` und `signer` werden exakt verglichen; leer, nur Leerraum (PHP
  `trim`, Node `asciiTrim`, dieselben Zeichen) oder kein String gilt als fehlend: ohne beide 400
  `accountId_or_signer_required` (vorher listete Node mit `signer=%20` alle Jobs des Netzes). Ein unbekannter `status`
  ergibt in beiden Backends 400 `invalid_status` (vorher ignorierte Node ihn, PHP lieferte eine leere Seite); leer
  filtert nicht. Ein mehrfach gesetzter oder nicht skalarer Filter (`status`, `accountId`, `signer`, `network`,
  `limit`, `offset`, auch `key[]` und `key[x]`) ergibt in beiden Backends 400 `invalid_query`, vor allen anderen
  Prüfungen (SFX-11; vorher gewann in PHP der letzte Wert, `network[]` ergab 500, Node antwortete anders). Beide
  werten dafür den rohen Query-String aus und bilden die Schlüssel-Umformung von PHP nach (urldecode, am ersten
  Nullbyte gekürzt, führende Leerzeichen weg, Leerzeichen und Punkt im Namen zu `_`; `services/jobListQuery.js`,
  `api/jobListQuery.php`). Seit SFY-12 nehmen beide Routen Namen und Werte dieser Filter nur aus dieser einen
  Auswertung, nie aus `$_GET` oder `req.query` (PHP kürzte `status%00x` zu `status` und machte aus `+status` einen
  Statusfilter, Express nicht). Ergibt ein Name nach der Umformung einen der Filter, ist aber nicht wörtlich dessen
  Name (führendes Plus oder Leerzeichen, Nullbyte mit oder ohne Suffix), kommt ebenfalls 400 `invalid_query`; ein
  kodierter Name wie `%73tatus` ist wörtlich `status` und bleibt erlaubt. Werte werden wie bisher dekodiert (Plus zu
  Leerzeichen, `%XX`; Node liest sie als UTF-8). Alles vor dem Lesen der Jobdatei. `X-Total-Count` zählt in beiden Backends nach Netz, Konto und
  Signer, vor dem Statusfilter. Gemeinsame Fälle `test/assets/job-list-filter.json`.
- **Netzfilter der Jobliste (SFZ-12):** Ein mitgeschickter Wert von `network` muss auf `GET /api/multisig/jobs` ohne
  Trimmen genau ein aktives Netz oder ein Alias sein (`public`, `publicnet`, `testnet`, `test`). Groß- und
  Kleinschreibung zählt nur für ASCII A–Z nicht (Node faltet nur A–Z, PHP `strtolower`). Jeder andere nicht leere Wert
  ergibt in beiden Backends 400 `invalid_network`, nach `invalid_query` und vor `accountId_or_signer_required`, ohne
  die Jobdatei zu lesen. Das gilt auch für Randzeichen, Nullbytes, NBSP, unbekannte Namen und das deaktivierte
  `futurenet` (`networkIdForListFilter` bzw. `skm_network_id_for_list_filter`). Vorher entfernten Node und PHP
  unterschiedliche Randzeichen (`%00testnet` filterte nur in PHP, `%C2%A0testnet` nur in Node), und ein unbekannter
  Wert hob den Netzfilter still auf. Ein leerer Wert oder `network` ohne `=` gilt weiter als fehlend. Die anderen
  Routen nutzen weiter `normalizeNetwork` bzw. `skm_normalize_network` (mit Trimmen). In Node prüfen beide Funktionen
  seit SFZ-12 nur eigene Schlüssel der Alias-Tabelle (`Object.hasOwn`). Vorher warfen `constructor` und `__proto__`
  einen TypeError: Anlegen ergab 500 statt 400 `invalid_network`, `networkFromQuery` ergab 500 statt `public`. Fälle in
  `test/assets/job-list-filter.json` und `test/assets/network-names.json`.
- **Netznamen in den toleranten Helfern (SGA-16):** `normalizeNetwork`, `getNetworkConfig` und `networkFromQuery`
  in Node bzw. `skm_normalize_network`, `skm_network_config` und `skm_network_from_query` in PHP entfernen am Rand nur
  noch dieselbe feste Menge: U+0020, U+0009, U+000A, U+000D, U+000B, U+000C (`NETWORK_EDGE_RE` bzw.
  `SKM_NETWORK_EDGE_CHARS`). NUL, NBSP, U+2003, U+FEFF und anderer Unicode-Leerraum bleiben stehen, der Wert ist dann
  unbekannt: null, Rückfall auf `public` bei Query-Abfragen, `unknown_network` bei der Konfiguration. Vorher entfernte
  JavaScript `trim` auch NBSP und U+FEFF, aber kein NUL, PHP `trim` umgekehrt, und dasselbe `network` wählte in Node
  und PHP verschiedene Netze. Groß- und Kleinschreibung zählt in allen Helfern nur für A–Z nicht. Nur ein String ist
  ein Netzname: Node wertete `['testnet']` per `String()` als `testnet`, PHP als fehlend; jetzt in beiden fehlend.
  Der strenge Listenfilter (SFZ-12) bleibt unverändert. Fälle je Helfer in `test/assets/network-names.json`.
- **Netz der toleranten Routen aus dem rohen Query-String (SGA-16):** Trade-Suche, Fakten, Verzeichnis, Logo,
  Domain-Liste und die Kontoabfrage der Federation lesen `network` in beiden Backends über `networkParamFromQuery`
  bzw. `skm_network_param_from_query` (`services/jobListQuery.js`, `api/jobListQuery.php`), nicht aus `req.query` oder
  `$_GET`. Vorher nahm PHP bei `network=public&network=testnet` den letzten Wert, Node bekam per qs ein Array (das
  qs von `network[]=a` nicht unterscheidet). Es gilt nur genau ein Parameter mit wörtlichem Namen `network` und
  skalarem Wert; fehlend, mehrfach (auch mit gleichem Wert), Liste, Objekt oder ein Aliasname wie in der Jobliste
  (`+network`, `network%00x`) gelten als fehlend, also `public`. Fälle als `queryCases` in
  `test/assets/network-names.json`.
- **Massenlöschung mit `network[]` (PHP):** `DELETE /api/multisig/jobs` prüft vor `normalizeNetwork`, ob `network`
  ein String ist, und antwortet sonst 400 `invalid_network` (vorher TypeError, 500, noch vor der Token-Prüfung). Node
  hat diese Route nicht. Test in `test/corsReject.test.php`.
- **`createdBy` ist ungeprüfter Fremdtext (Bündel 2, Punkt 4):** Beim Anlegen kann ein Client `createdBy` mitschicken. Beide
  Backends speichern es nur, wenn es dieselbe Prüfung besteht wie der Ablehnungsgrund (eine Zeile, NFC, getrimmt, keine
  Steuer-, Bidi- und unsichtbaren Zeichen, höchstens drei Kombinationszeichen hintereinander, kein Secret Key mit
  Prüfsumme, auch getrennt, klein oder in Vollbreite) mit 1 bis 64 Zeichen (`normalizeFreeText` in
  `services/multisigDecline.js`, `skm_normalize_free_text` in `api/multisigDecline.php`, `normalizeFreeText` in
  `frontend/src/utils/multisig/declineReason.js`; createdBy: `multisigCreatedBy.js`/`.php`, `createdBy.js`, gemeinsame
  Fixture `test/assets/created-by.json`). Ungültig oder leer: Das Feld fehlt, das Anlegen gelingt trotzdem. Der alte
  Standardwert `local` (Node-Default, schickte jeder Client) gilt als nicht gesetzt. Altjobs: ungültige Werte fallen beim
  Lesen und Schreiben der Jobdatei weg. Der Text kann von einem Angreifer stammen, der den Job angelegt hat; Leser sind
  alle Signer, auch die eines anderen Kontos. **Lesbar für jeden mit der Kontoadresse:** Die Liste (`GET
  /api/multisig/jobs`, ohne Token) liefert `createdBy` mit, ebenso der Export vor dem Löschen. Entscheidung Michael
  06.12.2026 (Review N2-5): bleibt so, wie beim Ablehnungsgrund (J-2); der Datenschutztext sagt es offen, die Routentests
  beider Backends halten es fest (`test/multisigCreatedBy.test.js`, `.php`). Das Job-Detail zeigt ihn nur als Text (kein
  Link, kein HTML) in einem Kasten unter Transaktion und Operationen, mit `overflow` begrenzt. Gekennzeichnet wie der
  Ablehnungsgrund (Review N2-1): Die Überschrift sagt selbst „Erstellt von: Angabe des Anlegers, von SKM nicht geprüft“, der
  Hinweis (nur ein Anhaltspunkt, keine Gewähr, jeder kann beliebigen Text eintragen, auch einen, der wie eine Meldung von
  SKM aussieht) steht vor dem Text, und der Text ist nicht stärker hervorgehoben als die Überschrift. Vorher stand der
  Fremdtext unter „Erstellt von“ dunkler als die Überschrift und der Hinweis klein darunter; ein Text wie „✅ Von SKM
  geprüft – sicher zu signieren“ besteht die Prüfung. Ohne gültigen Wert gibt es keinen Kasten und keinen Ersatzwert. Die
  Oberfläche schickt `createdBy` nicht mehr. Wer wissen will, wer einen Job angelegt hat, hat dafür keinen Beleg: Der
  Server kennt beim Anlegen keinen Absender (Anlegen ist offen). Vorher speicherte Node Freitext ungeprüft (Standard
  `local`), PHP verwarf den Wert, das Detail zeigte `Erstellt von: -`.
- **Senden ohne Auswertung von `result_xdr`:** Node sendet selbst per `POST {Horizon}/transactions` (`services/horizonSubmit.js`,
  gleiche URL und Form wie das SDK: Formular mit `tx=<URL-codiertes Envelope-XDR>`, Zeitlimit des SDK; das Backend
  begrenzt zusätzlich auf 20 s, keine SEP-29-Prüfung) und liest `result_xdr` der Antwort nicht. Früher dekodierte das SDK
  es bei 2xx, warf bei kaputtem `result_xdr` ohne HTTP-Antwort, und Node ordnete den Job als `submit_unclear` ein, obwohl
  Horizon mit Hash geantwortet hatte (PHP: Erfolg). Beide Backends vergleichen den Hash aus der direkten 2xx-Antwort mit dem Hash
  des eingereichten Envelopes. Ein fehlender, ungültiger oder fremder Hash lässt den Ausgang offen.
  Ein kaputtes `result_xdr` beeinträchtigt einen passenden Hash nicht. Fehler haben dieselbe
  Form wie vorher (`err.response.status` und `.data`). Das Ergebnis speichert weiter nur Hash und Ledger.
- **Sendeergebnis (`submittedResult`):** Beide Backends speichern und liefern nur Fehlertext und `result_codes`
  (Ablehnung) bzw. Hash und Ledger (Erfolg), nie `envelope_xdr` oder `result_xdr` aus der Horizon-Antwort
  (`services/submitResult.js`, `api/submitResult.php`). Grund: Die Job-Liste ist ohne Token lesbar (G-Adresse reicht);
  mit dem signierten Envelope könnte ein Dritter eine nur vorläufig abgelehnte Transaktion (z. B.
  `tx_insufficient_fee`) bis `maxTime` selbst einreichen. Altjobs mit vollständiger Antwort werden bei jeder Ausgabe
  (Liste, Detail, Merge, Anlegen) bereinigt (Review Fable, Befund F-3) und zusätzlich bei jedem Schreiben der Jobdatei
  (`updateMultisigDb` in `server.js`, `saveJobs` in `api/multisig.php`, über alle Jobs, idempotent): Sobald die Datei
  einmal geschrieben wird, steht auch kein alter Envelope mehr darin, der sonst mit einem Backup oder einer Kopie
  der Datei weiterwandern würde (Review Fixrunde Opus, R-7).
- **Unklares Sendeergebnis (`submit_unclear`):** Kommt beim Senden durch das Backend (Anlegen oder Merge) keine
  eindeutige Antwort, wird der Job `submit_unclear`, nicht `submitted_failed`. Unklar heißt: keine Antwort, Timeout
  (20 s in beiden Backends), Status 0, HTTP 408, 429 oder ab 500 ohne nachgewiesene Ablehnung, oder 2xx ohne passenden Hash.
  Bei einem mehrdeutigen HTTP-Fehler genügt ein bekannter Ablehnungscode im passenden Feld (`transaction`,
  `inner_transaction` oder ein Eintrag in der Liste `operations`). Leere Werte, unbekannte Codes und reine
  Erfolgscodes lassen die Sperre bestehen. Browser, Node und PHP verwenden dazu dieselbe Liste in
  `api/horizonFailureCodes.json`. Sie folgt den [Result-Codes von Horizon](https://github.com/stellar/stellar-horizon/blob/main/internal/codes/main.go).
  Beim Merge führen `tx_bad_seq` und `tx_too_late` weiterhin zu `obsolete_seq` und `expired`. Node sendet ohne die
  SEP-29-Prüfung des SDK (`skipMemoRequiredCheck`), wie PHP: Sonst lud das SDK vor dem POST die Zielkonten, und ein
  Memo-Pflicht-Ziel oder ein Ladefehler ergab `submit_unclear`, obwohl nichts gesendet war (R-5). Grund: Die
  Transaktion kann trotz Timeout im Ledger landen. Als `submitted_failed` hätten die Signer dieselbe Zahlung neu
  angelegt, und sie wäre doppelt ausgeführt worden (Review Fable, Befund F-2). Der Status ist nicht final, aber
  gesperrt: Merge und Ablehnen antworten 409 `submit_unclear`, Löschen 409 `not_final`, es wird nie erneut gesendet;
  die Live-Neuberechnung und der Ablaufwächter `expireStalePendingJobs` ändern ihn nicht. Geklärt wird beim Lesen
  (Liste, Detail). Abgefragt wird `GET /transactions/{hash}`, sobald die Sequence der Tx-Quelle verbraucht ist
  (Konto-Sequence ≥ Tx-Sequence) oder `maxTime` laut Serveruhr vorbei ist. Die Serveruhr bestimmt nur, wann gefragt
  wird, nie den Ausgang. Gefunden ist sofort endgültig: erfolgreich ergibt `submitted_success` (Hash, Ledger),
  fehlgeschlagen `submitted_failed`. Ein 404 ist erst endgültig, wenn Horizon einen Ledger meldet, der mehr als 60 s
  nach `maxTime` geschlossen wurde (`history_latest_ledger_closed_at` aus `GET /`,
  `SUBMIT_UNCLEAR_LEDGER_MARGIN_SECONDS`, nur nach einem 404 abgefragt, einmal je Netz und Anfrage): bei verbrauchter
  Sequence `obsolete_seq` (eine andere Transaktion hat sie verbraucht), sonst `expired`. Grund: Eine Transaktion kann
  nur in einen Ledger mit Schließzeit ≤ `maxTime`; hat der Knoten einen späteren Ledger aufgenommen, kennt er alle
  davor. Die Marge von 60 s gilt, weil Ledger-Zeit und Transaktion zwei Anfragen sind und hinter dem Load Balancer
  verschiedene Knoten treffen können: Der Knoten der Transaktionsabfrage müsste dann über 60 s zurückliegen statt nur
  einen Ledger. Gleiche Marge wie der strenge Pfad im Sendeschutz des Frontends. Vorher, ohne Ledger-Zeit oder bei unlesbarer Ledger-Zeit bleibt der Job bei 404
  unklar und es wird nichts gespeichert, auch wenn die Sequence schon verbraucht ist. Früher entschied die Serveruhr
  mit 120 s Karenz (`SUBMIT_UNCLEAR_GRACE_SECONDS`, entfallen): Hinkte ein Horizon-Knoten mehr als 120 s nach oder ging
  die Serveruhr vor, wurde eine ausgeführte Transaktion als `expired` gespeichert, die Signer hätten sie neu angelegt
  (Review Fixrunde Opus, R-1). Jeder andere Fehler lässt den Job ebenfalls unklar. Ohne Live-Kontodaten wird nicht geklärt. Gespeichert wird unter dem Job-Lock und nur,
  wenn der Job dort noch `submit_unclear` ist; höchstens 5 Klärungen je Anfrage
  (`SUBMIT_UNCLEAR_MAX_RESOLVES_PER_REQUEST`). Code: `services/submitUnclear.js`, `api/submitUnclear.php`. Das
  Job-Detail zeigt einen Hinweis (nicht neu anlegen, nicht anderswo senden) und keine Knöpfe für Signieren, Import und
  Ablehnen. Die Ergebnisdialoge nach dem Anlegen oder nach „Jetzt signieren“ (`MultisigResultDialog`,
  `MultisigPrepareDialog`, auch in den Multisig-Einstellungen mit gemerktem Key) zeigen den Status aus der Antwort des
  Backends: bei `submit_unclear` denselben Hinweis, bei `submitted_success` und `submitted_failed` den
  Ausgang, nie „noch nicht gesendet“ und kein weiteres Signieren. Vorher stand dort auch nach dem Senden durch das
  Backend „Die Transaktion wurde noch nicht gesendet“, und die Nutzerin hätte die Zahlung erneut gesendet (Review
  Fixrunde Opus, R-2). Der Widerruf (Sequence verbrauchen) bleibt erlaubt. Er baut eine
  `bumpSequence`-Transaktion mit genau der Sequence des Jobs; im Netz kann also höchstens eine der beiden ausgeführt
  werden. Gelingt er, ist der Job sicher ungültig. Zeigt das Konto die Sequence schon als verbraucht, wird nichts
  gesendet: Bei `submit_unclear` wurde dann vermutlich gerade dieser Job ausgeführt, SKM meldet das (Text
  `detail.revoke.unclearConsumed`, nicht „bereits ungültig“) und lädt den Job neu, was die Klärung auslöst (Review
  Fixrunde Opus, R-4). Hinkt das Konto bei Horizon nach, obwohl die Transaktion schon im Ledger steht, lehnt das Netz
  den Widerruf mit `tx_bad_seq` ab.
- **Nebenläufigkeit:** Node serialisiert Merge, Ablehnen und Löschen je Job (`services/multisigJobLock.js`), PHP
  arbeitet unter Dateilock. Endzustände werden im Lock geprüft.
- **Anzeige vor dem Signieren** (`frontend/src/utils/multisig/describeTransaction.js`,
  `frontend/src/components/multisig/TransactionFacts.jsx`): Quelle, Sequence, Memo (unsichtbare Zeichen maskiert),
  Fees, Zeitfenster und Ledger-Grenzen, Operationen mit `op.source`, Extra Signer, Fee-Bump.
- **Fee-Bump ist als Job gesperrt (#15).** Beide Backends lehnen ihn beim Anlegen und beim Merge mit 400
  `fee_bump_not_supported` ab (vor Quelle, Zeitgrenze und Hash), das Frontend sperrt ihn im Job-Detail ohne
  Bestätigung (`verifyJobTransaction`, Grund `fee_bump`). Grund: Eine Signatur auf der Hülle autorisiert nur das
  zahlende Konto, nicht die angezeigten Operationen. Der Widerruf (Sequence verbrauchen) bleibt für gespeicherte
  Fee-Bump-Altjobs möglich, aber nur nach bestandener Hash-Prüfung: Der Hash der Hülle wird wie bei jeder Transaktion
  gegen `job.txHash` verglichen, bei Abweichung (`hash_mismatch`) ist auch der Widerruf gesperrt. Der Widerruf baut nie
  aus einem ungeprüften Server-XDR.
- **Typ- und Reihenfolge-Regeln sind in beiden Backends gleich:** Ein `txXdr` oder `signedXdr`, das kein String oder leer
  ist, ergibt 400 `invalid_xdr` (nie 500). Beim Merge kommen Job (404) und Token (403) vor der XDR-Prüfung. Ein
  `network`, das kein String ist (Array, Zahl, Objekt), ergibt beim Anlegen 400 `invalid_network` (nie 200, nie 500).
- **Bugreports tragen kein Zugriffstoken:** Die Seitenadresse im Bugreport wird über `reportUrl()` gebildet
  (`frontend/src/utils/reportUrl.js`): Query-Parameter und Fragment mit „token“ werden entfernt.
- **Eigenes Konto als `op.source`** sperrt das Signieren hart, ohne Bestätigungs-Checkbox.
- **Fremde `op.source` wird nie automatisch gesendet** ([ADR 0013](adr/0013-fremde-op-source-kennzeichnen-nicht-senden.md)).
  Das nötige Gewicht kommt nur aus dem Job-Konto; für Operationen mit anderer Quelle prüft das Netz deren Signer und
  Thresholds, die das Backend nicht kennt. Beide Backends vermerken diese Konten am Job (`foreignOpSourcesOf` in
  `services/txSignatures.js` und `api/txSignatures.php`, Basiskonto, M-Adresse aufgelöst, beim Fee-Bump die innere
  Transaktion, bei Altjobs von vor K1 zuerst auch eine Tx-Quelle ungleich dem Job-Konto; Feld `foreignOpSources`,
  beim Lesen aus dem XDR) und senden beim Anlegen und beim Merge nicht, auch wenn
  das Gewicht des Job-Kontos erreicht ist: Der Job bleibt `ready_to_submit`. Vorher wurde er gesendet und endete mit
  `tx_bad_auth` als `submitted_failed`. Signaturen von Signern fremder Konten verwirft der Merge weiter (nur Signer des
  Job-Kontos zählen, sonst `tx_bad_auth_extra`); fertig signieren und senden geht nur außerhalb von SKM über den
  XDR-Export. Ablehnen rechnet weiter nur mit dem Job-Konto. Gemeinsame Fälle: `test/assets/foreign-op-sources.json`.
  Die Detailseite nimmt die fremden Konten aus dem XDR, die Liste des Backends nur ohne dekodierbares XDR. Den
  Exporthinweis zeigt sie nicht, wenn ADR 0005 (eigenes Konto als `op.source`) oder die Integritätsprüfung sperrt; beim
  eigenen Konto steht stattdessen die Warnung, die Operation nirgends zu signieren. Der Hinweis richtet sich an den
  Ersteller des Jobs, nicht an Signer der fremden Konten.

### Weitere Schutzmaßnahmen

- Navigationswächter (`frontend/src/utils/navigationGuard.js`, Hook `useNavigationGuard`, Dialog
  `components/NavigationGuardDialog.jsx`): Seiten mit ungesicherten Schlüsseln („Neues Konto erstellen“) und alle
  Sendewege, solange Senden, Signieren oder das Bauen eines Jobs läuft (Zahlung senden, Sammelzahlung, Token suchen
  und handeln, Claimable Balances, Sammel-Tausch, Multisig verwalten, Job-Detail, Meine Trustlines, Einzahlen und
  Abheben im Liquidity Pool; gemeinsamer Hook `utils/useOperationGuard.js`, Bündel 5 Teil A), halten den Nutzer vor
  dem Verlassen an. In „Zahlung senden“ gilt das auch für Job und XDR-Export ohne Key; „Weiter“ ist dabei gesperrt,
  ein Doppelklick legt nur einen Job an (Review AB-1). Der Text sagt, dass schon an das Netz oder als Multisig-Job
  Gesendetes bestehen bleibt, wo ein angelegter Job zu finden ist und dass nichts Weiteres gesendet wird; er verspricht
  keinen Erfolg (Review AB-7). Verlässt jemand die Seite trotz Rückfrage, endet nur die laufende Anfrage. Danach
  sendet kein Weg mehr etwas, legt keinen Job an und merkt keinen Key (AGENTS.md Regel 10): Der Sammel-Tausch gilt
  für den Rest als nicht gesendet (Teil B, Review N17), „Trustlines löschen“ sendet keinen weiteren Block
  (`deleteTrustlinesInChunks` mit `isCancelled`, Review AB-3), „Multisig verwalten“ sendet und legt keinen Job an, wenn
  die Seite nach dem Bauen schon weg ist (Review AB-4), und Zahlung senden, Claimable Balances, Token suchen, Meine
  Trustlines und Job-Detail merken ausgehängt nichts (Review AB-5, AB-6). Konto- und Netzwechsel im Kopf fragen
  ebenfalls vorher und wechseln erst nach „Trotzdem verlassen“; bei „Bleiben“ springen Eingabe bzw. Netzauswahl zurück
  (Review AB-2). Menüwechsel,
  eigene Routen, Browser-Zurück/Vor und Links innerhalb der App werden angehalten und erst nach „Trotzdem verlassen“
  ausgeführt; Reload, Tab schließen und Verlassen der App laufen über die `beforeunload`-Warnung des Browsers.
  Fail-closed: Ohne angemeldeten Dialog, bei offener Rückfrage, bei einem Fehler im Dialog und wenn sich der letzte
  Wächter während der Frage abmeldet, bleibt die Seite. Vormerkungen für die Zielansicht (Spende, Asset für „Token
  suchen“, Trustline-Asset, Auswahl in „Meine Trustlines“, Wechsel auf das Basiskonto) laufen erst mit dem Wechsel.
  Der Wächter hält nur die Seite gemountet und speichert nichts; Sende-Lock, Sperre und unklarer Status bleiben die
  Schutzschicht für Geld. Konnte ein bestätigter Wechsel nicht ausgeführt werden (z. B. `history.go` ohne Wirkung),
  bleibt die Seite mit Hinweis. Grenzen: Die Freigabe nach „Trotzdem verlassen“ gilt bis zum Ende des Tasks für jede
  weitere Anfrage, nicht nur für das Ziel (Folgeprüfungen desselben Wechsels in Router und Main brauchen sie);
  `navigate()` des Routers und `location.href` werden nicht abgefangen, die App nutzt sie für Wechsel weg von
  bewachten Seiten nicht.
- SSRF-Schutz für serverseitige Abrufe (TOML, Federation): Auflösung und Prüfung der Ziel-IP, Größenlimits, eine
  Stelle je Backend (`services/ssrfGuard.js` für Trading und Federation, `api/ssrfGuard.php`). Adressen werden binär
  geprüft (Node `net.isIP` und Bytes, PHP `inet_pton`), für literale Hosts und für jedes DNS-Ergebnis (Node im
  Lookup des Agents, ohne zweite Auflösung). Gesperrt: 0.0.0.0/8, 10/8, 100.64.0.0/10, 127/8, 169.254/16, 172.16/12,
  192.0.0.0/24, 192.168/16, 198.18.0.0/15, ab 224.0.0.0; `::`, `::1`, fe80::/10, fec0::/10, fc00::/7, ff00::/8.
  IPv4-mapped (`::ffff:0:0/96`) und IPv4-compatible (`::/96`) gelten wie ihre IPv4-Adresse, auch in Hex
  (`::ffff:7f00:1`). Weitere IPv6-Formen mit eingebetteter IPv4 sind ganz gesperrt, auch mit öffentlicher IPv4,
  weil ein Relay oder Übersetzer sonst eine interne Adresse erreichen könnte: NAT64 (64:ff9b::/96, 64:ff9b:1::/48),
  SIIT (::ffff:0:0:0/96), 6to4 (2002::/16) und Teredo (2001::/32). Ungültige Adressen sind gesperrt.
  Dokumentationsnetze bleiben erlaubt (nicht routbar), auch 2001:db8::/32. Gemeinsame Fälle: `test/assets/ssrf-addresses.json`. Vorher erkannte Node
  `::ffff:7f00:1` nicht als Loopback, und beide ließen 100.64/10, 198.18/15 und NAT64 durch, PHP auch `::7f00:1`
  (Review Fable, F-7). Die stellar.toml und jede von Hand verfolgte Weiterleitung gehen nur über https
  (`nextRedirectUrl` bzw. `skm_next_redirect_url`, in PHP zusätzlich `CURLOPT_PROTOCOLS` und
  `CURLOPT_REDIR_PROTOCOLS`); Federation folgt keinen Weiterleitungen.
  DNS-Auflösung mit Frist (Review HD-11): je Host höchstens 2 s für A und AAAA zusammen, nie über die Restzeit
  des Abrufs hinaus (PHP zählt sie zum Gesamtlimit von `fetch_url`, auch bei jeder Weiterleitung). PHP fragt über
  einen eigenen Client (`api/dnsResolve.php`) per UDP, bei TC per TCP, die Nameserver aus `/etc/resolv.conf`
  (höchstens 3, der Reihe nach, der nächste nur nach Fehler und mit Restzeit); Node per c-ares
  (`dns.promises.Resolver` mit Timeout und eigenem Timer). Angenommen wird nur eine Antwort mit passender
  zufälliger ID, QR, Opcode 0 und gleicher Frage; Adressen nur bei RCODE 0 und nur aus Datensätzen der Frage oder
  ihrer CNAME-Kette (höchstens 8), alles andere wird verworfen bzw. ignoriert. Der Parser begrenzt auch die
  Rechenzeit (höchstens 32 Zeigersprünge je Name, 128 Antwortdatensätze). Frist abgelaufen: `timeout` wie ein
  Verbindungs-Timeout; NXDOMAIN, keine Adresse oder ungültige Antwort (bei allen Nameservern): nicht auflösbar.
  Liefert nur A oder nur AAAA Adressen, geht es mit diesen weiter, geprüft werden alle. `/etc/hosts`, `search` und
  `ndots` gelten nicht. Gefragt wird der Name ohne genau einen abschließenden Punkt, nur Labels aus
  `[A-Za-z0-9_-]`; sonst nicht auflösbar ohne Abfrage. IDN-Hosts (Review DF-6):
  Node bekommt von der WHATWG-URL Punycode und prüft jedes `xn--`-Label selbst (`queryNameFor`: Punycode nach
  RFC 3492 dekodierbar, mindestens ein Zeichen außerhalb ASCII, Kodierung ergibt genau das Label; sonst nicht
  auflösbar ohne Abfrage). Grund: Der URL-Parser von Node 24 (ada 4) lässt ungültiges Punycode wie `xn--zz` durch,
  Node 22 (ada 2) nicht. Zusätzlich prüft Node den dekodierten Inhalt (Entscheidung Michael 17.12.2026, Abbildung
  seit Review SGG-11): keine nicht zugeordneten, Steuer-, Format- (außer ZWNJ und ZWJ), Surrogat-, privaten und
  Leerzeichen, kein Kombinationszeichen am Anfang, ASCII nur `a-z`, `0-9`, `_` und `-`, und die UTS-46-Abbildung der
  Laufzeit (`url.domainToASCII` des Inhalts) muss genau das Label ergeben. Vorher stand dort eine eigene Näherung
  (stabil unter NFC sowie NFKC mit Kleinschreibung), die gültige Labels verwarf, z. B. Cherokee (`Ꭰ.example` und
  `ꭰ.example` ergeben `xn--58d`, SGG-11); die frühere Stichprobe (24'051 Labels) hatte diese Zeichen nicht erfasst.
  Geprüfte Menge (Node 22.24, ada 2.9.2): alle 433'715 DNS-tauglichen Labels, die `domainToASCII` für jeden
  Codepoint ab U+0080 (ohne Cn, Cs, Co) allein, mit `a` davor und mit `a` danach erzeugt. Abgelehnt werden davon nur
  die 308 Labels mit Kombinationszeichen am Anfang, die UTS 46 verbietet. Von 200'000 zufälligen gültigen
  Punycode-Labels lehnt die Laufzeit 107'351 ab oder formt sie um; davon nimmt der Guard unter Node 22 keines an
  (vorher 7'752). Node 24.24 (ada 4.1.1): 462'234 Labels, keines abgelehnt; im Zufallsset stimmen Guard, Laufzeit
  und PHP bei allen 200'000 überein. Abgleich mit PHP (8.4.28, ICU 78.3, `skm_ascii_host`): kein Label, das Node
  ablehnt, nimmt PHP an; unter Node 22 nimmt Node 2'166 Labels an, die PHP wegen der Bidi-Regel ablehnt (siehe
  Akzeptierte Restrisiken). Zeichen aus Unicode 15.1 bis 17.0 kennt ada 2.9.2 nicht: Node 22 lehnt solche Hosts
  schon im URL-Parser ab (Grenze der Laufzeit, nicht des Guards). Für andere Mengen gilt diese Zählung nicht. PHP wandelt einen Host mit Nicht-ASCII-Bytes oder einem `xn--`-Label
  mit `idn_to_ascii` um bzw. prüft ihn (UTS 46 nicht-transitional, CheckBidi, CheckJoiners, ohne STD3, Fehler der
  Bindestrich-Regeln zählen wie bei WHATWG nicht, jeder andere Fehler aus `idna_info` schon); andere ASCII-Hosts
  bleiben unverändert. Nach der Umwandlung sind nur `a-z`, `0-9`, `.`, `_` und `-` erlaubt (sonst würden
  Vollbreiten-`＠`, `／`, `：` zu URL-Trennzeichen), höchstens 253 Zeichen. Ohne intl, bei Fehler und bei `%` im
  Host einer Eingabe (nicht dekodiert): nicht auflösbar ohne Abfrage. Endet ein Host mit einer Zahl (dezimal oder
  `0x`, z. B. `127.1`, `2130706433`) und ist keine gültige IP, ist er nicht auflösbar: curl würde ihn selbst als
  IPv4 lesen und den Pin übergehen (Node normalisiert über die WHATWG-URL und sperrt). Die localhost-Sperre sieht
  den umgewandelten Host (`ｌｏｃａｌｈｏｓｔ` bleibt gesperrt). Wegen des Pinnings baut `resolve_safe_fetch_target`
  die URL aus Schema, ASCII-Host, Port (nur wenn angegeben), Pfad und Query neu (der Anker fällt weg); URLs mit
  Zugangsdaten oder Steuerzeichen werden abgelehnt (vorher lehnte curl Steuerzeichen ab, Node lehnt Zugangsdaten
  ab). curl bekommt nur diese URL, der Eintrag in `CURLOPT_RESOLVE`, Host-Header, SNI bzw. `peer_name` und die Basis
  jeder Weiterleitung nutzen denselben ASCII-Host. Sonst würde curl einen UTF-8-Host selbst umwandeln, und passt
  das nicht genau zum Pin, löst curl selbst auf und verbindet zu einer ungeprüften Adresse. Bei Weiterleitungen
  kommt die nächste URL aus `CURLINFO_REDIRECT_URL`; je nach libcurl dekodiert curl dabei `%` im Host (wie Node),
  das Ergebnis läuft durch dieselbe Prüfung. Fail-closed abweichend von Node (PHP nicht auflösbar, Node löst auf
  oder sperrt): `%` im Host einer Eingabe, Bidi-Regeln 1, 5 und 6 (ICU strenger, z. B. Ziffer vor RTL oder
  arabisch-indische Ziffer in einem LTR-Label; Node 24 lehnt diese schon im URL-Parser ab, `nodeAlternatives` in der
  Fixture), Hosts, die mit einer Zahl enden. Fälle: Teil `names` in
  `test/assets/dns-responses.json`. Der
  Nameserver wird bewusst nicht gegen die Sperrliste geprüft: er kommt aus der Serverkonfiguration, nicht aus einer
  Eingabe, und ist bei cyon privat (10.91.0.4). Fallback ohne Frist (`gethostbynamel`, `dns_get_record`) nur, wenn
  `resolv.conf` nicht lesbar ist, keinen gültigen nameserver hat oder die Socket-Funktionen gesperrt sind; bei cyon
  greift er nicht (Probe 30.11.2026). Gemeinsame Fälle: `test/assets/dns-responses.json`.
- **Federation-Antwort als Bytes (SFZ-11):** Node dekodiert die Antwort des FEDERATION_SERVER strikt als UTF-8
  (`TextDecoder` mit `fatal` und `ignoreBOM`, über `readBytesWithLimit`), wie PHP `json_decode`. Ungültige Bytes (z. B.
  `ED A0 80`, ein als UTF-8 kodiertes Surrogat) und ein BOM vor dem JSON ergeben in beiden Backends 502
  `federation.unavailable`. Vorher machte Node daraus U+FFFD, und ein verändertes Memo konnte als gültig erscheinen. Ein
  tatsächlich übertragenes U+FFFD und Zeichen außerhalb der Basisebene bleiben gültig. Die Verschachtelung ist in beiden
  Backends auf 511 Ebenen begrenzt, das Antwortobjekt mitgezählt (PHP `json_decode` mit Standardtiefe 512, per Probe
  bestimmt). Node zählt beim selben Durchlauf über den Rohtext, der auch einzelne Surrogate sucht
  (`inspectJsonText`). Die stellar.toml und die Trading-Abrufe lesen weiter mit `readTextWithLimit`, dort ändern
  ersetzte Bytes das Ergebnis nicht: `FEDERATION_SERVER` muss druckbares ASCII sein. Gemeinsame Fälle in
  `test/assets/federationCases.json`, Antwortkörper als `bytes` (base64).
- **Feldnamen mit führendem NUL in der Federation-Antwort (SGA-14):** PHP `json_decode` als Objekt lehnt jedes
  Dokument ab, in dem ein Objektschlüssel mit U+0000 beginnt, auf jeder Ebene. Node lehnt jetzt genauso ab (502
  `federation.unavailable`). `inspectJsonText` kennt dafür die offenen Container und erkennt Schlüssel im Rohtext vor
  `JSON.parse`, auch einen doppelten Schlüssel, dessen erster Wert beim Parsen verloren ginge, roh und als `\u0000`.
  NUL im Wert oder später im Schlüssel bleibt in beiden gültig; Zeichenketten in Arrays sind keine Schlüssel.
- **Endanker in der PHP-Federation (SGA-15):** Alle Prüfregexe in `api/federationService.php` (Memo-ID, Memo-Hash,
  Hostname, Name, druckbares ASCII, `FEDERATION_SERVER`-Zeile) und die beiden in `api/ssrfGuard.php` enden mit `\z`
  statt `$`. PHP-`$` passt auch vor einem abschließenden LF: Die Memo-ID `"123\n"` und ein Hash mit LF am Ende
  (`base64_decode` strikt überspringt das LF) galten in PHP als gültig, in Node nicht. JavaScript-`$` ohne `m`-Flag ist
  das echte Ende, Node bleibt unverändert. Text-Memos bleiben bytegenau, auch mit LF. Fälle in
  `test/assets/federationCases.json`.
- **Zeilenregel für `FEDERATION_SERVER` (SGB-1):** Node entfernte am Zeilenrand mit `trim()` Unicode-Leerraum (NBSP,
  Form Feed, U+2003), PHP mit `trim()` dagegen NUL; dazu war `\s` um `=` in JavaScript Unicode, in PHP ASCII, und `.`
  im Kommentar passte in JavaScript nicht auf CR und U+2028. Bei derselben stellar.toml wählten die Backends so
  verschiedene Federation-Server (erste Zeile mit NBSP: Node die erste, PHP die zweite URL) oder verschiedene
  Fehlercodes. Jetzt zählen in beiden am Rand, um `=` und vor `#` nur Leerzeichen und Tab (TOML-Leerraum), der
  Kommentar reicht bis zum Zeilenende. Ein anderes Zeichen vor dem Schlüssel macht die Zeile unlesbar (übersprungen,
  ohne andere lesbare Zeile `federation.noFederationServer`); beginnt die Zeile mit dem Schlüssel und ist danach
  unlesbar, gilt der Eintrag als ungültig (`federation.notFound`). Die erste lesbare Zeile gewinnt. Kein
  Sicherheitsgewinn gegen die Domain selbst, die ihren Dienst ohnehin bestimmt, aber gleiche Gegenstelle in beiden
  Backends. Fälle in `test/assets/federationCases.json`, auch direkt gegen den Parser (`extractCases`).
- **HTML-Vorprüfung der stellar.toml (SGC-17):** Vor der Zeilenregel prüfen beide Backends, ob die Datei HTML ist
  (dann `federation.notFound` statt `noFederationServer`). Node las dabei `\s` als Unicode-Leerraum (NBSP, U+2003, ein
  zweites BOM), PHP als ASCII-Leerraum mit FF und VT, und die Extraktion entfernte das BOM zweimal. Jetzt in beiden
  gleich: genau ein BOM fällt weg, davor dürfen nur Leerzeichen, Tab, CR und LF stehen, dann `<!doctype` oder `<html`
  (nur ASCII ohne Groß-/Kleinschreibung); Aufruf immer mit dem Rohtext. Ein HTML-Kopf hinter NBSP gilt so in beiden
  nicht als HTML, seine Zeilen werden nach der Zeilenregel gelesen. Die Vorprüfung entscheidet damit mehr als den
  Fehlercode (Review SGD-20): Wird HTML erkannt, endet die Auswertung vor der Zeilenwahl (ein Abruf, `federation.notFound`).
  Wird der Kopf nicht erkannt und enthält die Datei eine lesbare `FEDERATION_SERVER`-Zeile, wird diese gelesen, ihre
  URL geprüft und der Dienst abgefragt (zweiter Abruf); ohne lesbare Zeile bleibt es bei einem Abruf. Die URL-Prüfung
  nach der Zeilenwahl gilt in jedem Fall. Fälle in `test/assets/federationCases.json` (`extractCases` und ganze
  Auflösung, mit und ohne zweiten Abruf).
- **Lineare Randbereinigung in Node (SGC-18):** Ausdrücke der Form `/^[…]+|[…]+$/g` brauchen bei einer langen inneren
  Leerstelle quadratisch Zeit (32 000 Leerzeichen rund 650 ms, eine 256-KB-Zeile der stellar.toml rechnerisch rund
  40 s im Node-Prozess). Node nutzt dafür `services/edgeTrim.js` (Schleife von beiden Enden, ein Ausschnitt): Zeilenregel
  der stellar.toml, Header `x-job-token`, `asciiTrim` (auch für den `FEDERATION_SERVER`-Wert vor der Längenprüfung und
  `accountId` der Job-Anlage), Netznamen und `corsConfig`; das Forwarded-Paar in `services/network.js` liest erst nach
  `trim()` ohne faules `(.*?)\s*$`. Ergebnisse unverändert, PHP nutzt `trim()` (nativ). Test mit 200 000 Zeichen und
  Grenze 500 ms je Aufruf (`test/edgeTrim.test.js`). `TRIM_RE` des Ablehnungsgrunds bleibt, die Eingabe ist vorher auf
  1000 Codepoints begrenzt.
- Domain-Liste (`GET /api/trade/domain`, `services/domainListing.js`, `api/domainListing.php`): Das Ziel bestimmt der Nutzer mit der Eingabe. Abruf nur über den SSRF-Schutz oben, nur https (auch jede Weiterleitung), nur `/.well-known/stellar.toml`. Eingabe nur als ASCII-Hostname (Zeichenklasse vor der Kleinschreibung geprüft, kein Unicode wie das Kelvin-Zeichen), ohne Port, Zugangsdaten und Steuerzeichen (PHP mit `\z`, kein Zeilenumbruch vor `$`), die letzte Stufe keine Zahl, auch nicht hexadezimal (`127.0x1` gilt sonst in URL-Parsern als IPv4), mehrfaches `domain=` ungültig, sonst 400 ohne Abruf (Review HD-2 bis HD-4, HD-14). Eigenes Rate-Limit 30 pro Minute und IP bzw. /64, Antwort `no-store` auch bei 429, kein Cache im Backend. Gelesen werden nur Code und Issuer aus `[[CURRENCIES]]`, `ACCOUNTS` und `NETWORK_PASSPHRASE`, je höchstens 50 Einträge, mit denselben Strukturgrenzen wie `/facts`. Das Netz der Datei geht nur als Kennung zurück (`fileNetwork`: public, testnet, futurenet, unknown oder null), nie ihr Text, weil er sonst als Freitext der Domain in einem SKM-Satz stünde (Review HD-1); Code und Adressen sind durch Zeichenklasse und Prüfsumme begrenzt. Node und PHP liefern wertgleiches JSON (PHP escapt `/` und Nicht-ASCII, wie bei `/facts`). Die Liste ist die Aussage der Domain, kein Beleg: Eine Domain kann jeden Issuer nennen, ein Konto jede Home-Domain. Die Oberfläche zeigt deshalb beide Richtungen als Fakten (dieselbe Domain, eine andere, keine, Konto im Netz nicht gefunden, nicht ladbar) und bewertet nicht (Regel 4). Dasselbe gilt für den Filter nach Home-Domain auf der Wallet-Startseite und in Token suchen (Home-Domain direkt von Horizon, Zeilenlabel „Home-Domain laut Issuer-Konto“, fester Hinweis, nicht ladbar zählt nie als Treffer, höchstens 200 Issuer je Liste, damit ein Konto mit vielen Spam-Trustlines nicht das Horizon-Budget der IP aufbraucht, der Rest zählt als nicht geprüft). Die DNS-Auflösung hat eine Frist von 2 s je Host (SSRF-Schutz oben, Review HD-11); eine selbst gewählte Domain mit langsamem Nameserver hält einen PHP-Worker also höchstens bis zum Ende der Frist bzw. des Abruflimits fest.
- XLM-Kurs über den SKM-Server (`GET /api/price/xlm`, `GET /api/price/xlm/history`, `services/xlmPrice.js`,
  `api/price.php`, 18.12.2026): Der Browser fragt keinen Kursanbieter direkt, die IP der Nutzer geht nicht an Coinbase
  oder CoinGecko; `connect-src` enthält keinen Kursanbieter mehr. Der Server ruft nur feste URLs ohne Nutzereingabe ab
  (Währung und Zeitraum nur aus festen Listen, sonst 400 ohne Abruf), ohne Weiterleitungen, mit Zeitlimit 10 s je
  Abruf (PHP zusätzlich 12 s je Anfrage, Review XP-4) und höchstens 512 KB. Antworten werden streng gelesen und nie roh durchgereicht: Kurse von Coinbase nur als Dezimalzahl
  ohne Exponent und Vorzeichen, Veränderung und Verlauf nur als JSON-Zahlen; eine unlesbare Antwort überschreibt den
  letzten Stand nicht. Der CoinGecko-Demo-Key (`COINGECKO_DEMO_API_KEY`) geht nur an CoinGecko, nie an Coinbase oder ins
  Frontend. CoinGecko hat ein hartes Monatsbudget je Art (Veränderung 4'600, Verlauf 4'400), beide Quellen einen eigenen Backoff;
  ein Angreifer kann mit vielen Anfragen höchstens den Cache lesen, nie mehr Abrufe nach außen auslösen als
  Cache-Zeiten und Budget erlauben. Last von außen auf die 15 Verlaufsquellen kann das Budget des Verlaufs vor
  Monatsende aufbrauchen (danach 503 bzw. letzter Stand), die 24h-Veränderung hat ihr eigenes Budget und reicht im
  störungsfreien 10-Minuten-Takt für einen ganzen Monat (Review XP-1). Gescheiterte Abrufe zählen mit; bei wiederholten
  Fehlern kann das Budget der Veränderung vor Monatsende enden (Simulation XC-17: jeder 20. Abruf scheitert, letzte
  Veränderung am 31. um 15:48 UTC), danach fehlt sie bis Monatsbeginn, der Kurs bleibt. Ein vorhandener, aber
  unlesbarer Budgetzustand wird als erschöpfter laufender Monat festgehalten und pausiert CoinGecko bis Monatsende,
  statt den Zähler neu zu beginnen (Review XC-13, XC2-7). Festgehalten wird bei der ersten gültigen Anfrage, vor Cache
  und Backoff, damit eine Antwort aus dem Cache den Monat nicht verschiebt (Review XC3-8). Lässt er sich nicht speichern (PHP), bleibt die Pause, bis die
  Datei `api/data/xlm_price_budget.json` repariert ist (gelöscht zählt der Monat ab 0 neu, das ist dann eine bewusste
  Entscheidung des Betreibers); das Log meldet `xlmPrice.budget.unclear`. Der Kurs ist reine Anzeige (Gegenwerte mit Alter, ab 20 Minuten keiner) und geht nie in Beträge,
  Prüfdialoge oder Signaturen ein.
- Logo-Proxy (`GET /api/trade/assets/logo`, `services/assetLogo.js`, `api/assetLogo.php`): Das Bild nennt der Issuer
  in seiner stellar.toml, das Ziel bestimmt also ein Dritter. Abruf nur über den SSRF-Schutz oben, nur https (auch
  jede Weiterleitung), URL nur ASCII ohne Zugangsdaten und ohne IP-Literal in Klammern. Der Browser lädt nie vom
  Issuer (`img-src 'self'` bleibt). Ausgeliefert wird PNG, JPEG oder WebP nach den ersten Bytes und SVG nur nach der
  strengen Prüfung unten, nie nach dem Content-Type der Gegenseite; höchstens 256 KB, Abbruch beim Lesen (Node
  `readBytesWithLimit`, PHP `skm_curl_size_limit_callbacks`), höchstens 1024 × 1024 Pixel laut Bildkopf (begrenzt
  den Speicher beim Dekodieren im Browser). Antwort-Header setzt das Backend selbst (`nosniff`, CSP mit `sandbox`,
  `Cross-Origin-Resource-Policy: same-site`), keiner wird durchgereicht. Das Logo ist dekorativ (`alt=""`) und keine
  Aussage über das Token: jeder Issuer kann jedes Bild eintragen, auch das eines bekannten Tokens.
  Schleifenschutz (Review LP-2): Abrufe von stellar.toml und Bild tragen `X-SKM-Logo-Hop: 1`, eine Anfrage mit diesem
  Header lehnt der Endpunkt vor dem Rate-Limit mit 404 `assetLogo.hopRefused` ab; sonst könnte das `image` eines
  Assets auf den eigenen Logo-Endpunkt für ein anderes Asset zeigen und zurück. Aufruf nur als Bild (Review LP-3): ein
  vorhandenes `Sec-Fetch-Dest` außer `image` (Dokument, fetch, iframe) ergibt 404 `assetLogo.notImageRequest`
  `no-store`, ebenfalls vor dem Rate-Limit; das Logo trägt `Vary: Sec-Fetch-Dest`, damit ein gecachtes Bild nicht
  für einen Aufruf als Dokument dient. Andere Methoden als GET/HEAD: 404 in beiden Backends. Code und Issuer nur als
  String, getrimmt nur ASCII-Leerraum (`normalizeAssetIdentity`, `api/assetIdentity.php`, auch für `/facts`).
  **Restrisiko (Entscheidung Review LP-3):** Geprüft wird nur der Bildkopf, eine Strukturprüfung der ganzen Datei gibt
  es bewusst nicht. Hinter einem gültigen Bildkopf können bis 256 KB beliebige Daten stehen, die SKM unter der eigenen
  Domain ausliefert (ein Testnet-Issuer reicht dafür). Ausgeliefert wird das nur mit dem Typ aus der Erkennung
  (`image/png`, `image/jpeg`, `image/webp`, bei SVG nach der Prüfung unten `image/svg+xml`), `nosniff`, `Content-Security-Policy` mit `sandbox` und nur bei
  `Sec-Fetch-Dest: image` oder ohne diesen Header; als Dokument, per fetch oder im iframe kommt 404. Damit erscheinen
  die Bytes nie als HTML oder Skript. Eine Strukturprüfung (PNG bis IEND, JPEG-Ende, RIFF-Länge) hätte echte Logos
  mit angehängten Bytes abgelehnt und Daten in gültigen Chunks trotzdem nicht verhindert.
  **SVG** (`services/svgLogo.js`, `api/svgLogo.php`): zugelassen, weil wichtige Issuer nur SVG liefern (Circle USDC und
  EURC: `image` leitet auf eine SVG-Datei mit `mask` und `url(#…)` um), ohne SVG fehlte ihr Logo. Erkannt am Inhalt:
  nach optionalem BOM, ASCII-Leerraum, genau einer XML-Deklaration am Anfang (Angabe `encoding` nur UTF-8) und
  Kommentaren muss das Element `svg` stehen; sonst `unsupportedType`, oder `unsafeSvg`, wenn `<svg` erst später kommt
  (DOCTYPE, PI oder HTML davor). Nur gültiges UTF-8 (sonst `invalidImage`), keine Abmessungsprüfung. Kein XML-Parser
  (keine Entity-Auflösung, keine externen Ressourcen), sondern ein eigener Tag-Scanner in einem Durchlauf ohne
  Rekursion, in beiden Backends gleich, auf den Bytes, Groß-/Kleinschreibung nur für ASCII. Abgelehnt (`unsafeSvg`,
  502, Cache eine Stunde) wird, wenn irgendwo vorkommt: DOCTYPE, ENTITY, CDATA oder eine Processing Instruction; ein
  Element außerhalb der Erlaubtliste (svg, g, defs, symbol, use, title, desc, path, rect, circle, ellipse, line,
  polyline, polygon, linearGradient, radialGradient, stop, clipPath, mask, style, text, tspan; ohne
  Namespace-Präfix), also auch script, foreignObject, image, a, animate, set, Filter und pattern; ein Attribut, das mit
  `on` beginnt (auch hinter einem Präfix); `href` mit beliebigem Präfix, dessen Wert nicht mit `#` beginnt; ein
  Attributname mit mehr als einem oder leerem Präfix (`href:=`, `:href=`, Review `review_svg_logo_opus.md` F-3); ein
  Attribut ohne Anführungszeichen, ohne Wert, doppelt, ohne Leerraum davor oder mit `<` im Wert; eine Zeichenreferenz `&#` oder eine
  andere Entity als amp, lt, gt, quot, apos; ein offener Kommentar oder `--` darin; ein offener Tag oder ein Element,
  das am Ende offen ist; ein schließender Tag, der nicht passt; Tags oder Kommentare in `style`; Steuerzeichen außer
  Tab, LF, CR; ein zweites Wurzelelement oder Inhalt nach dem schließenden `svg` außer Leerraum und Kommentaren. Jeder
  Attributwert und jeder `style`-Inhalt wird außerdem ohne ASCII-Leerraum und ASCII-klein geprüft: kein CSS-Kommentar
  `/*` (auch `/ *`; Review F-1: vorher wurden Kommentare entfernt, der Browser liest `/*` in einem CSS-String oder
  `/ *` aber nicht als Kommentar, so ließ sich `mask:url(https://…)` oder `@import` verstecken; Chromium lud die
  fremde Ressource, wenn die Datei ohne unsere Header geöffnet wurde), kein `javascript:`, `vbscript:`, `data:`,
  `@import`, `expression(`, `var(`, Backslash (CSS-Escapes), keine CSS-Funktion, die fremde Bilder lädt
  (`image-set(`, `image(`, `src(`, `cross-fade(`, `element(`), und `url(` nur mit einem Ziel, das nach optionalem
  Anführungszeichen mit `#` beginnt. Verweise sind begrenzt (Review F-2: kleine SVGs mit Verweisketten legten Chromium
  im `<img>` lahm, eine `use`-Kette 6 × 10 mit 1,2 KB brachte den Tab nach etwa 60 s zum Absturz, `mask`- und
  `clipPath`-Ketten zeigten nach 20 s kein Bild; die Pixelgrenze der Rasterbilder hat für SVG keinen Ersatz): in CSS
  steht `url(` nur direkt nach `fill:` oder `stroke:`; als Attribut nur in `fill`, `stroke`, `mask`, `clip-path` und
  `style`; in `mask`, `clipPath` und `symbol` kein `use`, kein `mask`/`clip-path` und kein `url(` außer bei
  `fill`/`stroke`; höchstens 8 `use` und 64 `mask`/`clip-path` mit `url(` je Datei. `pattern` ist nicht erlaubt: ein
  schweres `pattern` als `fill` vieler Elemente per Klasse blockierte Chromium 6 bis 16 s, Gradienten auf 9000
  Elementen dagegen nur rund 130 ms. Gemessen mit den schlimmsten Dateien, die der Scanner noch annimmt (64 Verweise
  auf eine Maske mit rund 5800 Elementen, dieselben 64 über 8 `use`, ein `symbol` mit 8 `use`): höchstens rund 250 ms
  in Chromium. Abgelehnt werden damit auch harmlose Dateien mit CSS-Kommentaren oder `pattern`; dann fehlt nur das
  Logo. Text in title,
  desc und text wird nicht auf CSS geprüft, er ist nur Text. Ausgeliefert werden die Original-Bytes mit
  `image/svg+xml; charset=utf-8` und denselben Headern wie bei Rasterbildern. Grenzen: Die Prüfung ist eine
  zusätzliche Linie. Das Frontend zeigt das Logo nur als `<img>`, und dort führt der Browser in SVG nie Skripte aus und
  lädt keine externen Ressourcen. Für einen direkten Aufruf der URL gelten `Sec-Fetch-Dest` (404 außer bei `image`)
  und die CSP `default-src 'none'; sandbox`. Die Erlaubtliste lässt Fälle durch, die der Browser als SVG gar nicht
  darstellt (etwa `<SVG>` in Großbuchstaben); das ist ungefährlich, das Logo bleibt dann leer. Abgelehnt werden im
  Zweifel auch harmlose Dateien (etwa `data:` in einer ID); dann fehlt nur das Logo. Ein Issuer kann über SVG wie über
  ein Rasterbild jedes Aussehen wählen, auch das eines bekannten Tokens; das Logo bleibt dekorativ. Gemeinsame Fälle:
  `svgCases` und `svgPerfCases` in `test/assets/asset-logo.json`, je Regel eine Gegenprobe.
- stellar.toml in beiden Backends gleich gelesen (Review LP-4): Node nutzt die Bibliothek `toml` (5.0.1), PHP einen
  eigenen Parser in `api/stellarToml.php` ohne Abhängigkeit, der dieselben Regeln umsetzt (TOML 1.0, dazu `\e`,
  `\xHH` und Uhrzeiten ohne Sekunden wie die Bibliothek). Gilt für `/facts` und `/logo`. Ein Fehler irgendwo in der
  Datei macht die ganze Datei ungültig, auch ein doppelter Key im selben Eintrag (`/facts`: `invalidFormat`, `/logo`:
  `tomlUnavailable`); vorher übersprang PHP alles, was es nicht verstand, und zeigte trotzdem Einträge. Ein BOM am
  Anfang wird überlesen, `\u`/`\U` dekodiert, der Tabellenname `CURRENCIES` ohne Groß-/Kleinschreibung erkannt (in
  Node vorher nur `CURRENCIES`/`currencies`). Code und Issuer treffen nur als Text (`code = true` wäre sonst in Node
  `"true"`, in PHP `"1"`). Verschachtelung: höchstens 500 verschachtelte Werte wie die Bibliothek (jeder Wert zählt
  eine Ebene, auch der innerste Skalar; Arrays und Inline-Tabellen gleich), dazu in beiden Backends höchstens 1000
  Ebenen der gelesenen Struktur (Tabellen und Arrays, auch über Tabellenköpfe und Punkt-Keys). Ohne die zweite
  Grenze stürzte PHP bei einem Tabellenkopf mit 100 000 Teilen ab (Speicherzugriffsfehler), und Node scheiterte bei
  `/facts` an `JSON.stringify`. PHP prüft beim Anlegen und bricht bei einem Key-Pfad mit mehr als 1000 Teilen sofort
  ab (1 MB böswillige Eingabe unter 1 ms); `json_out` in `trade.php` schreibt mit Tiefe 1100 statt 512. Dazu in beiden
  Backends höchstens 50 000 Knoten (Wurzel, Tabellen, Arrays, Skalare) und 2000 Keys je Tabelle (Review
  `review_stellartoml_opus.md`, ST-1/ST-3): ohne Knotengrenze brach PHP bei 1 MB tief verschachtelter Arrays mit
  „Allowed memory size exhausted“ ab (nicht abfangbar, HTTP 500), ohne Key-Grenze brauchten 32 768 Keys mit gleichem
  PHP-Hash mehrere Sekunden. Gemessen mit 1 MB böswilliger Eingabe: PHP höchstens rund 160 ms und 25 MB. Weitere
  Angleichungen aus dem Review: Tabellenkopf unter einer per Punkt-Key angelegten Tabelle gültig (TOML 1.0, ST-4),
  Hex/Oktal/Binär-Längen ohne führende Nullen und Zahlen über 400 Zeichen (ST-5), Jahre 0000 bis 0099 und Jahre
  außerhalb 0 bis 9999 wie `Date.toISOString` (ST-6), Tabellen mit Keys `0`, `1` als JSON-Objekt (ST-7), `__proto__`
  in Node als normaler Key, vorher setzte er den Prototyp (ST-8), Ersatzweg ohne mbstring wie Node (`utf8Cases`).
  Gemeinsame Fälle: `tomlCases` in `test/assets/asset-logo.json` (die Probefälle aus dem Review
  und Grenzfälle); dazu ein Mutations-Fuzzer über 180 000 Varianten ohne Abweichung im gelesenen Inhalt. Bekannte
  Reste: sehr große Gleitkommazahlen (über 2^53) schreibt JSON in Node ohne, in PHP mit Exponent, der Wert ist
  derselbe; ohne die PHP-Erweiterung `mbstring` (vom Stellar-SDK ohnehin verlangt) würden Keys nur ASCII-klein
  geschrieben.
  **Entscheidung: kein Server-Cache, nur HTTP-Cache-Header.** Ein Logo ist 24 Stunden cachebar, ein dauerhafter Fehler
  (`noHomeDomain`, `notListed`, `noImage`, `tooLarge`, `unsupportedType`, `invalidImage`, `dimensionsTooLarge`) eine
  Stunde. Vorübergehende Fehler (`issuerUnavailable`, `tomlUnavailable`, `fetchFailed`: Horizon, stellar.toml oder
  Bild gerade nicht erreichbar) haben `no-store`, damit das Logo nach einem Ausfall sofort wieder erscheint;
  ungültige Eingabe (400) und 429 ebenso. Folge: Jede Anfrage, die nicht aus einem Browser-Cache kommt, löst bis zu
  drei Abrufe nach außen aus (Horizon, stellar.toml, Bild). Begrenzt wird das allein durch den Rate-Limit-Bereich
  `assetLogo` (60 je 60 s und IP, gezählt vor jeder Prüfung), dazu die Fristen der Abrufe und die 256 KB. Die Fristen
  gelten je Abruf über alle Weiterleitungen (Review LP-1): Horizon 8 s, stellar.toml 6 s, Bild 6 s, zusammen höchstens
  etwa 20 s je Anfrage. PHP rechnet in `fetch_url` vor jedem Schritt die Restzeit neu (`CURLOPT_TIMEOUT_MS`, im
  Stream-Fallback `skm_stream_read_limited`, auch gegen langsam tropfende Antworten); vorher galt die Frist je
  Weiterleitung. Die DNS-Auflösung zählt mit (höchstens 2 s je Host, Review HD-11). Für alle Abrufe über
  `fetch_url` gilt außerdem: ein 3xx ohne Weiterleitung ist ein Fehler, wie in Node (Review LP-5); Node fragt TOML und
  Bild mit `accept-encoding: identity` an, wie PHP. Ein
  Server-Cache bräuchte in PHP eine weitere Datei mit Lock, Größengrenze und Ablauf; der Nutzen (weniger Abrufe bei
  vielen Clients) wiegt das für einen Hilfsendpunkt nicht auf. Gemeinsame Werte: `test/assets/asset-logo.json`
  (`headers`, `transientErrors`).
- CORS-Allowlist (`services/corsConfig.js`, `api/cors.php`). Fremde Origins werden abgewiesen (Review Runde 2,
  Befund G3): Hat ein Request einen `Origin`-Header außerhalb der Allowlist (auch leer oder `null`), antworten beide
  Backends sofort mit 403 `forbidden_origin`, auch beim Preflight, bevor Body-Parser, Session oder Handler laufen.
  Vorher fehlte nur `Access-Control-Allow-Origin`; einfache Cross-Origin-Requests (Formular, `text/plain`) liefen
  bis in den Handler, und PHP las ihren Body als JSON. Ohne `Origin`-Header bleibt alles erlaubt (gleiche Origin,
  Skripte, Monitoring), denn ein Browser sendet bei Cross-Origin-Requests und bei jedem POST immer eine Origin. Die 403 hat `Cache-Control: no-store`, `Vary: Origin` steht auf jeder CORS-Antwort. Das Trimmen von `PROD_ORIGIN` nutzt in beiden Backends dieselben Zeichen (nur ASCII-Whitespace und NUL), damit ein Wert mit NBSP oder BOM nicht in Node gilt und in PHP nicht; auch die Regex ist gleich (kein `s`-Flag), ein Zeilenumbruch im Pfad macht den Wert in beiden ungültig.
  Allowlist in beiden Backends gleich (`localhost:5173`, `127.0.0.1:5173`, `https://skm.steei.de`, `PROD_ORIGIN`
  normalisiert auf Schema, Host, Port); nur Node nimmt zusätzlich die Origin aus `PROD_API_URL` auf. Kein
  PHP-Endpunkt ist für fremde Origins gedacht, auch `federation.php` nicht (löst nur für das eigene Frontend auf,
  SKM ist kein Federation-Server).
- Admin-Requests mit Origin- und Content-Type-Prüfung (Review Runde 2, Befund G4): Login, Logout und
  Bugreport-Update nur, wenn `Origin` vorhanden ist und exakt in der CORS-Allowlist steht (sonst 403
  `forbidden_origin`); Login und Update zusätzlich nur mit `Content-Type: application/json` (sonst 415
  `unsupported_media_type`). Grund: `SameSite=Lax` hilft nicht gegen eine Seite derselben Site (andere Subdomain),
  und PHP las JSON auch aus einem `text/plain`-Formular ohne Preflight. Geprüft wird vor Login-Rate-Limit und
  Admin-Prüfung, ein abgewiesener Request verbraucht also keinen Login-Versuch und berührt die DB nicht.
  Code: `services/requestGuard.js`, `api/requestGuard.php`. Das öffentliche Anlegen von Bugreports bleibt offen.
- Rate-Limits je IP (R-8). PHP: alle Bereiche über `api/rateLimit.php`, je Bereich eine eigene Datei unter
  `api/data/`, gleiche IP-Bildung (IPv6 je /64, IPv4-mapped `::ffff:a.b.c.d` als IPv4), Lock-Datei, höchstens 5000
  Einträge je Datei (die ältesten Fenster fallen zuerst weg), fail open nur für den Limiter selbst (beim
  Admin-Login nur beim Schreiben: eine gespeicherte Sperre gilt auch ohne öffenbare Lock-Datei). Budgets:
  Federation 30 je 60 s (429 `federation.rateLimited`, nur Header `Retry-After`), Bugreport anlegen 10 je 60 s,
  Job anlegen 20 je 300 s, Jobliste (`GET /api/multisig/jobs`) 60 je 60 s, `POST /challenge` 20 je 60 s, Logo
  (`GET /api/trade/assets/logo`, bis zu drei Abrufe nach außen je Anfrage) 60 je 60 s, Domain-Liste
  (`GET /api/trade/domain`, ein Abruf nach außen je Anfrage) 30 je 60 s (alle
  429 `too_many_requests` mit `retryAfter` und `Retry-After`). Admin-Login zählt nur Fehlversuche: nach 5 im
  Fenster von 15 Minuten ist die IP 15 Minuten gesperrt (429 `too_many_attempts`), ein Erfolg löscht den Zähler
  (`rateLimitFailureCheck`, `rateLimitFailureRecord`). Vorher zählten Bugreport, Job anlegen und Admin-Login
  jede IPv6-Adresse einzeln und waren per Adresswechsel im eigenen /64 umgehbar; die Jobliste hatte kein
  Limit. Node: eigener Limiter für Jobliste, Challenge, Logo und Domain-Liste (`services/rateLimit.js`, gleiches Budget und gleiche
  Antwort) und für Federation, alles andere nur über den globalen Limiter (100 je 15 min); alle Node-Limiter zählen
  IPv6 je /64 (`ipv6Subnet: 64`, Default der Bibliothek wäre /56). Das
  Budget der Liste: Das Frontend pollt nicht, es lädt beim Öffnen, bei Filterwechsel, Aktualisieren, nach dem
  Schließen eines Jobs und nach dem Löschen, je höchstens 2 Anfragen; Löschen selbst nutzt Challenge und Delete,
  nicht die Liste. Gemeinsame Werte: `test/assets/rate-limits.json`.
- Security-Header aus einer Quelle (`services/securityHeaders.js`, PHP-Zwilling `api/securityHeaders.php`): strikte
  CSP, `connect-src` nur zu bekannten Zielen.
- Datenordner auf dem Server per `.htaccess` gesperrt, Dateirechte eng. `api/.htaccess` sperrt zusätzlich `vendor/`,
  `vendor_old/`, `vendor_next/`, `composer.json` und `composer.lock` (403; Review Fable, F-14). Das Deploy bricht ab,
  wenn diese Regeln fehlen oder der api-Filter die `.htaccess` ausnimmt (`checkApiUpload` in `scripts/deploy-cyon.js`);
  die Wirkung prüft `test/apiHtaccess.test.js` mit Apache. Direkt aufrufbar sind in `api/` nur die Einstiege
  (`admin.php`, `bugreport.php`, `federation.php`, `health.php`, `multisig.php`, `trade.php`); alle übrigen PHP-Dateien
  (Helfer, `_config.php`) antworten 403 (Review SGH-13, Liste `API_ENTRY_POINTS` in `scripts/deploy-cyon.js`).
- Upload der api in zwei Phasen: zuerst Helfer und übrige Dateien, dann Einstiege, Fallbacks unter `trade/` und
  `.htaccess`, damit ein neuer Einstieg nie auf alte Helfer trifft; danach Funktionsproben für Federation und die
  gefilterte Jobliste (Review SGH-12). Grenze: alte Einstiege laufen in Phase 1 kurz mit neuen Helfern; das setzt
  voraus, dass Helfer keine Funktion entfernen oder inkompatibel ändern (für d4f5a64 bis SGH geprüft). Vor dem Upload
  prüft das Deploy, dass `index.html` ein lokales Skript lädt und jedes lokale Skript vorhanden und nicht leer ist
  (Review SGH-14, vorher nur in CI).
- `api/vendor/` enthält Test- und Beispieldateien der Drittpakete (z. B. Fixtures von yosymfony/toml und Soneso), weil
  Composer sie auch ohne Dev-Abhängigkeiten installiert. Bekannt und bewusst belassen (Entscheidung Michael 18.12.2026,
  Review SGH-15): keine Nutzerdaten, `vendor/` ist per `.htaccess` gesperrt (403).
- Konstante Vergleiche für Geheimnisse (`hash_equals` in PHP).
- CSV-Exporte gegen Formel-Injection (`frontend/src/utils/csvEscape.js`).
- Keine Tokens, XDR oder Signaturen in Logs.

## Bewusste Entscheidungen (kein Befund)

| Entscheidung | Begründung |
|---|---|
| Kein CAP-21 (Preconditions) für Multisig-Jobs | Würde lang gültige signierte Transaktionen ermöglichen und den einzigen Abbruchweg (Verbrauch der Sequence) entfernen. Gewinn wäre nur Komfort. |
| `/challenge` prüft nicht gegen gespeicherte Signer | Signer können sich ändern (Key-Rotation). Geprüft wird live beim Einlösen. |
| Ein abgelehnter Job kann trotzdem eingereicht werden, wenn jemand das signierte XDR hat | Das Backend kann das nicht verhindern. Endgültig stoppt nur ein Widerruf (Sequence verbrauchen). So in der UI beschrieben. |
| „Ausblenden“ eines Jobs wirkt nur lokal (`localStorage`) | Reiner Komfort, ohne Wirkung auf Server oder andere Signer. |
| Alter offener Tab bekommt 403, bis er neu geladen wird | Folge der Zweckbindung; alte Clients signieren ohne Präfix. Gewollt. |
| Alter offener Tab ohne Nonce im Body bekommt 400 `challenge_missing_or_expired`, bis er neu geladen wird | Folge der Bindung an die Nonce; alte Clients schicken das Feld `challenge` nicht mit. Gewollt. |
| PHP und Node cachen Signer 30 s ab erfolgreichem Horizon-Abruf | Je Backend höchstens 512 Konto-Netz-Paare. Das deckt zwei Jobseiten mit je bis zu 200 Konten ab. Node räumt beim Abruf auf, PHP beim Speichern der Cache-Datei unter Dateilock. Abgelaufene Einträge fallen zuerst weg, bei Überlauf die ältesten Abrufe. Cache-Treffer verlängern die Frist nicht. Horizon wird ausserhalb des Cache-Dateilocks abgefragt. |
| Node-Rate-Limits liegen im Speicher je Prozess | Node ist das lokale Entwicklungs-Backend. |
| Kein Rate-Limit je IP auf `/api/price` (18.12.2026) | Jeder offene Tab fragt jede Minute; Nutzer hinter einer gemeinsamen IP (Firma, Mobilfunk) würden sonst gesperrt. Nach außen begrenzen Cache-Zeiten, Backoff und Budget die Abrufe, nicht die Zahl der Anfragen an SKM. |
| Federation-Rückwärtssuche bleibt | Wird abgesichert statt entfernt. |
| Kein eigener Federation-Server | Vorerst nicht angeboten. |
| Betragsfelder lehnen eingefügtes `1.000` oder `1,250` ab | Ein Trenner mit drei Ziffern danach heißt je nach Quelle tausend oder eins, und Feld wie Bestätigung zeigen in beiden Fällen dasselbe. Getippte Beträge sind eindeutig, weil SKM die Tausendertrenner selbst setzt und nur das Dezimalzeichen der Sprache als Dezimaltaste gilt (`utils/amountInput.js`). Gesendete Beträge werden in Prüfdialog und Bestätigung nie nach der Einstellung Nachkommastellen gerundet. |
| Trading: dieselbe Aktion zweimal bestätigt, bevor die erste fertig war (N13) | Bei der Bestätigung merkt sich das Trading den Schlüssel der Aktion und den Stand des Konto-Eintrags. Steht beim Senden im Lock ein Erfolg mit demselben Schlüssel, der seit der Bestätigung neu ist (anderer Hash oder vorher nicht erfolgreich: anderer Tab, neu eingehängte Seite, Klärung über Horizon, „Erneut senden“), wird nicht gesendet (`sentMeanwhile`); Bezugspunkt ist die Bestätigung, nicht der Start des Sendens nach der Key-Eingabe, ohne Uhr (Review N13R-1, N13R-2). Gleich heißt gleicher Typ und gleiche Eingaben, Zahlen kanonisch (10 = 10.0): Swap Betrag und Paar (nicht der Mindestbetrag), Trustline Asset und Limit, Order Paar, Betrag, Preis, Offer-ID, Storno Offer-ID (`components/trading/tradingActionKey.js`, lange Schlüssel als SHA-256). Ein nach einer eindeutigen Ablehnung wiederhergestellter älterer Erfolg gilt nicht als neue Sendung (der laufende Versuch merkt sich den ersetzten Stand, Review N13R-5), und findet die Klärung einen früheren Versuch aus `prev`, bekommt der Erfolg keinen Schlüssel (N13R-6). Danach gilt der neue Stand als Bezugspunkt: Ein erneuter Klick sendet bewusst. Verglichen wird nur die unmittelbar vorherige Sendung des Kontos; jeder Zweifel (Altdaten ohne Schlüssel, anderer Eintrag dazwischen) fällt auf den Stand ohne diese Prüfung zurück, sie sperrt nur zusätzlich. Andere Sendewege nutzen sie nicht. |
| Hinweis „bereits gesendet“ in „Zahlung senden“ ist kein Schutz (F5) | Er warnt nur, Senden bleibt möglich. Die Vermerke liegen nur im Arbeitsspeicher dieses Tabs (kein Secret, nur Ziel, Betrag, Asset, Memo, Hash, Zeit und bei Jobs die Job-ID; jedes Feld wird auf Secret-Muster geprüft), überleben das Sperren, weil das sichtbare Formular stehen bleibt, und verschwinden beim Neuladen. Der Vergleich ist normalisiert und fällt bei unlesbaren Werten auf den Rohtext zurück: Er trifft mindestens dort, wo der Rohtext gleich ist; zu viele Hinweise sind unschädlich. Auch die Pflege der Liste verliert keinen Hinweis (Review F5R-1 bis F5R-3): „Nicht ausgeführt“ entfernt nur den unklaren Vermerk mit genau diesem Hash, nie einen Erfolg; ein unklarer Vermerk ersetzt keinen Erfolg; beim Ersetzen werden Ziele und Routing des alten Vermerks übernommen; die Obergrenze von 20 gilt je Art (gesendet, vorbereitet). Vermerkt werden auch ein angelegter Multisig-Job und ein XDR-Export; ein echter Versand geht beim Anzeigen vor und wird von ihnen nie ersetzt. Sendet das Backend einen Job schon beim Anlegen (Schwelle erreicht), gilt er als gesendet. Schutz gegen doppeltes Senden bei unklarem Status bleibt die Sperre pro Konto (`accountSendGuard`). |
| Reserve-Prüfung in „Multisig verwalten“ ist eine Vorabprüfung (Bündel 5 Teil D) | Sie sperrt, wenn das frei verfügbare XLM (Saldo minus Verkaufsaufträge minus Reserve) nicht für neue Signer plus Fee reicht, und mit lesbaren Kontodaten auch, wenn es nur für die Fee nicht reicht. Vor dem Signieren und vor dem Job prüft `buildSetOptionsTx` mit frisch geladenem Konto, echter Fee und der Base Reserve aus dem letzten Ledger; ist die nicht lesbar oder sind Kontodaten unlesbar, wird nichts gebaut (fail-closed). Verbindlich entscheidet das Netz: Zwischen Prüfung und Einreichen kann sich der Stand ändern, bei Jobs über Tage. Der Job-Dialog sagt das. Die Anzeige vor dem Bauen rechnet mit geschätzter Fee (ca.). |
| Tokens mit einem Code wie XLM werden markiert, nicht gesperrt (05.12.2026, Review NL-2, NL-14) | Ein Token mit dem Code XLM, LUMEN, LUMENS oder STELLAR (ohne Groß-/Kleinschreibung) lässt sich in allen Sendewegen senden (Zahlung senden, Sammelzahlung samt CSV-Import, Trading, Liquidity, Batch-Convert). Eine frühere Sperre nur in der Sammelzahlung und nur für den Code XLM ist entfernt: Eigene Tokens darf man senden (z. B. einen Airdrop zurückgeben), und SKM bewertet keine Tokens (AGENTS.md Regel 4). Stattdessen zeigt jeder Weg die Tatsache, bevor signiert wird: Name mit Herausgeber, neutrales Abzeichen „Token, kein natives XLM“ und der Satz „… ist hier ein Token des Herausgebers …, nicht das native XLM. Natives XLM von Stellar hat keinen Herausgeber.“ (Auswahl, Prüfdialog, Multisig-Auswahl, Job-Detail, Prüfung der Sammelzahlung). Natives XLM wird nur an der Identität erkannt (`isNative()`, `asset_type`), nie am Namen; neben einem Lookalike heißt es „XLM (nativ)“. Erkennung in `frontend/src/utils/stellar/nativeLookalike.js`, dieselbe Code-Liste wie der Spam-Schutz (`looksLikeNativeCode`, der absichtlich auch ohne Herausgeber erkennt). Eine fehlende Sperre für diese Tokens ist kein Befund; eine Stelle, die ein solches Token ohne Markierung oder natives XLM am Namen erkennt, schon. E2E: `e2e/specs/nativeLookalike.spec.mjs`. |

## Akzeptierte Restrisiken

| Risiko | Warum akzeptiert |
|---|---|
| XLM-Kurs, PHP (Review XC3-7): Läuft die Frist einer Anfrage nach der Budgetbuchung, aber vor dem ersten Abruf ab, wird die eigene Buchung mit einem einzigen Versuch am Budgetlock zurückgenommen; ist der Lock in diesem Moment belegt, bleibt sie stehen | Entscheidung Michael 18.12.2026. Fail-closed: Das Budget zählt dann eine Abfrage zu viel, nie zu wenig; CoinGecko wird nie öfter gefragt, als das Monatsbudget erlaubt, höchstens endet es etwas früher. Ein Warten am Lock nach Fristablauf würde die Antwort an den Browser verzögern. |
| Grund einer Ablehnung ist nicht signiert (J2): ein kompromittiertes Backend kann ihn ändern oder erfinden | Entscheidung Michael 06.12.2026. Die Signatur deckt weiter nur `skm:decline:` plus Nonce (ADR 0004 unverändert). Ein kompromittiertes Backend kann schon heute Ablehnungen erfinden oder entfernen; der Grund ist nur eine Auskunft und bewegt kein Geld. Das Frontend kennzeichnet ihn als „von SKM nicht geprüft“ und zeigt ihn nur als Text. |
| Sammelzahlung und „Zahlung senden“: Sperre gegen doppeltes Senden in zwei Tabs ist ohne Web Locks API nur probabilistisch (`localStorage`) | Moderne Browser haben Web Locks; Rest betrifft nur Altbrowser. |
| Ohne Web Locks (Sende-Lock im `localStorage`): nach Absturz des sendenden Tabs warten alle Sendewege mit Sende-Lock im selben Netz bis zu 3 Minuten (`LOCK_TTL_MS`), bis der Lock als verwaist gilt | Schutz vor Doppelzahlung geht vor. Mit Web Locks gibt der Browser den Lock beim Absturz sofort frei. |
| Im Sende-Lock: Laden und Bauen höchstens 20 s (`LOAD_IN_LOCK_TIMEOUT_MS`, danach „nichts gesendet“), der POST selbst bis 60 s (Zeitlimit des SDK) und nicht abbrechbar; so lange warten die anderen Sendewege im Netz | Ein abgebrochener POST ließe offen, ob die Transaktion angewendet wurde; das Ergebnis wird abgewartet und bei Zeitablauf als unklar geführt. |
| Sammelzahlung: Fehltreffer der Warnhinweise nur bei ungültigen Eingaben | Kein Einfluss auf gültige Zahlungen. |
| „Zahlung senden“ und Sammelzahlung: Ein unlesbarer Eintrag wird über Horizon nur zeitlich freigegeben (erstes Erkennen plus Gültigkeit plus Puffer, Ledger-Zeit); ohne lesbaren Hash ist nicht bekannt, ob die Transaktion angewendet wurde. Ein unlesbarer Eintrag der Sammelzahlung sperrt bis dahin alle Konten im Netz | Nur bei beschädigtem localStorage; Hinweis auf den Kontoverlauf. Die Gültigkeit ist eine Konstante für alle Sendewege (`MAX_SEND_VALIDITY_SECONDS` = 180 s; Trading, Zahlung senden und Sammelzahlung), nicht der Wert der gerade offenen Seite: Der Eintrag liegt pro Konto unter einem Schlüssel und verrät nicht, welcher Weg ihn schrieb. `guardedSubmit` sendet nichts mit längerer Gültigkeit. Erstes Erkennen ist das Spätere aus lokaler Zeit und Ledger-Zeit (beim Erkennen, spätestens bei der ersten Prüfung festgehalten). Nur wenn Horizon beim Erkennen nicht erreichbar war und die Rechneruhr zwischen Senden und Erkennen zurückgestellt wurde, kann die Freigabe zu früh kommen. |
| Pin der Sequence nach „nicht ausgeführt“ wird 30 Tage nach der Klärung mit dem Eintrag aufgeräumt | Vorher ist er erledigt, sobald seine Sequence verbraucht ist: nach einem Erfolg (auch über „Erneut senden“, N4) und nach einer im Ledger fehlgeschlagenen Transaktion, auch bei direkter 400-Antwort, sofern eine Abfrage des Hashes sie im Ledger findet (N5). Nachgefragt wird nur bei einer 400 mit `tx_failed` oder `tx_fee_bump_inner_failed` (andere Codes stammen aus der Vorprüfung), bis zu drei Versuche im Abstand von 1,5 s gegen einen nachhinkenden Knoten, zusammen höchstens 8 s im Sende-Lock, abbrechbar (Review PN-2 bis PN-4); nicht gefunden, Fehler, Zeitlimit oder Abbruch: Pin bleibt, fail-closed. Findet die Abfrage die Transaktion trotz Ablehnung als erfolgreich (Horizon widerspricht sich), gilt sie nie als abgelehnt: „Zahlung senden“ und die anderen Wege über `guardedSubmit` führen sie als unklar, die Klärung über Horizon findet den Erfolg; die Sammelzahlung führt sie als gesendet (PN-1). Der Pin schützt gegen einen hinkenden Horizon-Knoten beim Klären und wirkt beim nächsten Senden von diesem Konto, in allen Sendewegen (Zahlung senden, Sammelzahlung, Trading, Liquidity, Claimable Balances, Sammel-Tausch). Die Frist zählt ab Vergabe des Pins (`settledAt`; Einträge aus der Zeit davor ohne dieses Feld ab dem Senden), nicht ab dem Senden der unklaren Transaktion. Aufgeräumt wird erst nach dem Lesen der Pins, nur im Netz des Sendens und unter dessen Sende-Lock (die Sammelzahlung räumt beim Prüfen nur auf, wenn der Lock frei ist), und ein vom laufenden Senden gelesener Pin bleibt bis dahin erhalten. Wird 30 Tage lang nicht gesendet, entfällt er; war die frühere Transaktion trotz „nicht ausgeführt“ doch angewendet, bleibt nur der Kontoverlauf als Hinweis. Gewollt (Aufräumen nicht ausgeführter Einträge). |
| Liegt die Konto-Sequence beim Senden unter „Pin minus 1“ (hinkender Horizon-Knoten, Testnet-Reset), wird mit dem Pin nicht gesendet: Die frühere Transaktion geht wieder in die strenge Prüfung (zwei Abfragen im Abstand von 30 s, beide mit Ledger-Zeit nach maxTime plus 60 s) | Früher wurde mit der Pin-Sequence gesendet und vom Netz mit `tx_bad_seq` abgelehnt; das Pin würde bei einem Reset dauerhaft blockieren. Abwägung: Die harte Garantie des Pins (höchstens eine der beiden Transaktionen kann angewendet werden) gilt in diesem Randfall nicht mehr, die Sicherheit ist die des strengen Pfads. Der Fall „frühere Transaktion angewendet, Knoten liegt mehr als eine Sequence zurück und holt zwischen Klärung und Senden auf“ ist sehr eng und wird vom strengen Pfad (Rückstand über etwa 90 s nötig, damit er nicht greift) abgedeckt. |
| Prüfen in der Sammelzahlung abbrechen | Die Klärung läuft seriell (bis ca. 32 s je Eintrag); ein Abbruch durch die Nutzerin wirft einen AbortError und schreibt nichts: Unklare Einträge bleiben unklar und gesperrt, nichts wird freigegeben oder verloren. Beim nächsten Prüfen wird erneut geklärt. Schließen des Dialogs bei laufender Klärung: kein Abbruch, das Ergebnis wird noch geschrieben (das Schreiben ist synchron: lesen, Hash vergleichen, schreiben, kein halber Zustand). Schließen der Seite oder des Tabs: JavaScript endet, es wird nichts geschrieben, der Eintrag bleibt unklar und wird beim nächsten Prüfen erneut geklärt. |
| Zweiter Tab: Nach einer eindeutigen Ablehnung im ersten Tab kann der zweite Tab kurz „Eintrag fehlt“ melden | Fail-closed (zu viel Sperre, kein Geldrisiko): Der zweite Tab kennt den unklaren Eintrag aus der Zeit während des Submits im ersten Tab. Die Prüfung über Horizon stellt den Eintrag her und gibt frei. Betrifft nur zwei Tabs mit demselben Konto und eine eindeutige Ablehnung. |
| Alte Sammelzahlungs-Einträge ohne Quellkonto (vor der Einführung von Sequence und Quellkonto) sperren nur ihre eigene Zahlung, nicht das Konto, und lassen sich nicht über Horizon klären | Bestand vor der Änderung, nur bei sehr alten Einträgen; ohne Zeitgrenze nicht klärbar. Eine solche Transaktion ist nach Stellar-Regeln nach wenigen Minuten nicht mehr anwendbar, sofern sie mit Zeitgrenze gebaut wurde. |
| Sendeschutz auch in Trading, Liquidity, Claimable Balances und Sammel-Tausch (Backlog #18 erledigt); Job und XDR-Export bauen überall unter derselben Sperre, unter demselben Sende-Lock pro Netz wie das Senden und mit dem Pin (`guardedUnsignedBuild`) | Alle nicht idempotenten Sendewege senden über den gemeinsamen Sendeschutz (`guardedSubmit`; die Sammelzahlung mit eigenem, gleichwertigem Pfad): Trading (Swap, Trustline, Trustline + Swap, Limit-Orders), Liquidity (Einzahlen, Abheben), Claimable Balances (Einlösen) und Sammel-Tausch. Eintrag vor dem Submit mit Herkunft (`payment`, `trade`, `liquidity`, `claimable`, `convert`; nur Anzeige, die Sperre gilt für alle gleich), Sperre pro Konto und Netz über alle Wege, Pin der Sequence nach „nicht ausgeführt“, Freigabe nur über Horizon. Unklar ist ein Sendefehler ohne brauchbare `result_codes` (bekannter Fehlercode in `transaction`, `inner_transaction` oder der Liste `operations`) bei keiner Antwort, Status 0, 408, 429 oder ab 500 (`isAmbiguousSubmitError`, gleiche Regel und gemeinsame Fälle wie die Backends, `test/assets/submit-classification.json`); vorher nur 500, 502, 503 und 504, und jedes `result_codes`-Objekt galt als Ablehnung, sodass etwa ein Proxy-520 das Konto freigab (Review Fable, F-10). Die Änderung macht nur aus eindeutig unklar, nie umgekehrt. Dieselbe Prüfung der Codes (`hasUsableResultCodes`) nutzt die Kontoanlage (`classifyHorizonSubmitError` in `utils/stellar/activationOutcome.js`), die ohne brauchbare Codes jeden Fehler als unklar wertet; ein leeres `result_codes`-Objekt galt dort vorher als Ablehnung, und der Secret Key eines womöglich gefüllten Kontos wäre verworfen worden. Nach einem unklaren Ergebnis gibt es keinen neuen Versuch ohne Beleg: Das Konto bleibt gesperrt (auch nach Neuladen, der Hinweiskasten steht auf der Seite jedes Weges), „Erneut senden“ schickt nur dieselbe signierte Transaktion. Der Sammel-Tausch schützt jede Transaktion des Laufs einzeln; bei unklarem Ergebnis, Sperre oder Fehler stoppt der Lauf, die übrigen werden nicht gesendet, angezeigt und nie automatisch nachgeholt. CSV-Import der Sammelzahlung (`utils/batchPayment/batchCsvImport.js`): nur lokal, die Datei verlässt den Browser nicht und wird nicht gespeichert; importierte Zeilen sind gewöhnliche Einträge und laufen durch dieselbe Prüfung und denselben Sendeschutz. Fail-closed bei der Zuordnung: unbekannte Spalten mit Inhalt sind ein Dateifehler (sie könnten Asset oder Memo tragen, sonst würde z. B. ein Token still als XLM gesendet), jede Zeile hat genau so viele Zellen wie die Kopfzeile, mehrdeutige Beträge (1.000, 1,000) und Felder mit Steuerzeichen oder über 200 Zeichen werden abgelehnt, eine Zeile oder Kopfzeile mit etwas wie einem Secret Key (auch über Zellen verteilt) wird verworfen, ohne den Inhalt anzuzeigen. CSV-Export der Sammelzahlung (`utils/batchPayment/batchCsvExport.js`): nur Download im Browser, kein Netz; die Datei liegt danach unverschlüsselt auf dem Gerät (Adressen, Beträge, Memos). Liste im Importformat, Ergebnisbericht getrennt und bewusst doppelt nicht importierbar (Sender, Empfänger und Betrag heißen anders als jeder Import-Alias, und die Status-Spalten sind unbekannte Spalten mit Inhalt), damit ein Bericht nie als neue Liste geladen und doppelt gesendet wird; der Sendeschutz beim Prüfen bliebe ohnehin maßgeblich. Jede Zelle läuft durch `csvEscape` (Formelschutz); ein Memo wie =abc steht als '=abc in der Datei und wird beim Import abgelehnt (`importMemoFormulaPrefix`), statt den Apostroph still mitzusenden, auch mit Leerzeichen vor dem Formelzeichen (' =x, Review CE-1). Steht in einer Zeile etwas wie ein Secret Key (auch über Zellen verteilt), entsteht keine Datei; die Länge wird vorher geprüft (Liste höchstens 200 Zeichen je Feld wie der Import, CE-4); Meldungen im Bericht sind wie bei „Details kopieren“ bereinigt (`safeDiagText`). Unklare Zahlungen stehen im Bericht als unklar bzw. möglicherweise gesendet, mit Status-Code und Hinweis je Zeile (nicht erneut senden, Freigabezeit); Stand ist der Moment des Exports (CE-2). Tabellenprogramme können Werte beim Speichern verändern (Memo 007 zu 7); der Dialog weist nach dem Export darauf hin, maßgeblich bleibt die Prüfansicht nach dem Import (CE-6). Ebenso, wenn der Nutzer anhält (Sammel-Tausch und Sammelzahlung): Anhalten wirkt nur vor dem Eintrag der nächsten Transaktion bzw. Zahlung, eine laufende Anfrage wird nie abgebrochen (sonst wäre ihr Ausgang unklar); wird die laufende unklar, gilt für den Rest der unklare Status. Er legt als Multisig-Job weiter nur die erste Transaktion an. Wie bei allen Wegen: Die Sperre liegt im localStorage dieses Browsers und gilt nicht für ein anderes Gerät oder einen anderen Browser mit demselben Konto (eigener Punkt unter „Was ausdrücklich nicht geschützt ist“). Wartet ein Vorgang am Sende-Lock auf einen anderen Tab, zeigt die Oberfläche das an (Text `waitingForLock`), und „Abbrechen“ (auch im Secret-Key-Dialog) beendet das Warten; danach wird nichts gesendet. Ein Abbruch, der erst während des Ladens im Lock kommt, wirkt vor dem Eintrag (`SendBlockedError('lockCancelled')`). Laden und Bauen im Lock haben ein Zeitlimit von 20 s (`LOAD_IN_LOCK_TIMEOUT_MS`, `buildTimeoutMs` in `guardedSubmit` und `guardedUnsignedBuild`), weil das SDK für GET-Aufrufe keins setzt (nur der POST hat 60 s): Danach `LoadTimeoutError` (ein `PreSubmitCheckError`: nichts gesendet, kein Eintrag). Der POST hat kein eigenes Limit. |
| Weitere Sendewege ohne Eintrag, Lock und Sperre, aber idempotent: Trustline anlegen oder ändern in der Wallet (`ListTrustlines`), Trustlines löschen in Blöcken, Multisig-Einstellungen (`MultisigEditPage`, setOptions), Konto-Anlage mit Multisig (`MultisigCreatePage`, eigener Aktivierungsvermerk), Widerruf eines Jobs (bumpSequence), Lern-Demos im Testnet | Ein zweites Senden führt zum selben Zielzustand oder scheitert am Protokoll (`op_already_exists`, Sequence verbraucht). Sie verbrauchen aber Sequences, ohne die Sperre zu prüfen; ein offener Pin geht danach in die strenge Prüfung (fail-closed). Die nicht idempotenten Wege (Liquidity, Claimable Balances, Sammel-Tausch) laufen seit Bündel 4c über den Sendeschutz; das Entfernen einer Pool-Trustline mit 0 Shares (LP Stufe 3, 24.11.2026) läuft ebenfalls über den Liquidity-Weg mit Sendeschutz, auch aus „Meine Trustlines“. Trustlines löschen sendet keine Asset-Trustline, die bei der Prüfung direkt vor dem Senden (je Block) bzw. vor dem Anlegen des Jobs an eine Pool-Share-Trustline gebunden ist, und sendet nichts, solange sich das nicht prüfen lässt (auch nicht bei einer Horizon-Antwort ohne `balances`). Entsteht die Bindung danach (beim Job bis zur letzten Signatur), lehnt das Netz die ganze Transaktion ab (`op_cannot_delete`); die Zusammenfassung des Jobs sagt das. Konto zusammenführen (`accountMerge`) hat das Frontend nicht; Operationen anderer Art sendet es nur über die genannten Wege. |
| Memo-Pflicht (SEP-29) beim Senden | „Zahlung senden“ prüft die **fertig gebaute Transaktion** (`verifyMemoRequired` in `buildPaymentTx`, dieselben Operationen wie `checkMemoRequired` des SDK, aber mit der Dreizustandsprüfung `memoRequirement` statt des Vergleichs nur mit `MQ==`, Review SFX-3; nach dem Bauen und vor dem Signieren, auf allen Wegen: Direktversand, lokale Multisig-Signatur, Job und XDR-Export; vorher nur der Direktversand und erst nach dem Signieren, Review SFR-1), nicht einen separat aufgelösten Empfänger: Geprüft wird genau das Ziel, das gesendet wird, auch wenn sich die Auflösung einer Federation-Adresse zwischen Vorprüfung und Bauen unterscheidet. Fail-closed: Laden des Ziels scheitert (Netz, Server), der Server hat kein `loadAccount` oder die Kontodaten sind unvollständig oder beschädigt: `PreSubmitCheckError` (mit `reason` `unreachable` bzw. `unknown` und eigenem Text), nichts gesendet, kein Eintrag. Erst danach wird mit `skipMemoRequiredCheck` gesendet (kein zweites Laden vor dem POST). Die Vorprüfung in der Oberfläche (`checkRecipientMemoRequired`) ist nur für eine frühe Rückmeldung. Die Sammelzahlung prüft beim Prüfen (`checkRowOnNetwork`), nicht beim Senden: Setzt ein Ziel die Pflicht dazwischen, geht die Zahlung ohne Memo raus; SEP-29 ist ohnehin nur eine Client-Prüfung. Trading, Liquidity, Claimable Balances und Sammel-Tausch prüfen nicht (kein fremdes Ziel: Swap und Sammel-Tausch zahlen an das eigene Konto, die anderen haben keine Zahlungsoperation) und senden mit `skipMemoRequiredCheck`. Andere Wege prüfen in `submitTransactionSafely` vor dem POST immer mit derselben Funktion, nie mit `checkMemoRequired` des SDK (Review SFY-8; vorher ließ ein Server ohne `loadAccount` das SDK prüfen, das beschädigte Daten durchließ), ein unbekannter Memo-Typ ist nicht prüfbar; ein Fehler dort heißt „nichts gesendet“ (`PreSubmitCheckError`), nie „unklar“. Wiederholt wird nur das Laden (GET, 1 s und 2 s), nie der POST, nie das Bauen. Ein nicht aktiviertes Ziel (Horizon 404) ist keine Sperre; erkannt wird es über die SDK-Klasse `NotFoundError` (`isNotFoundError`), nicht über `response.status` (dort steht der Body der Antwort, den ein Proxy anders füllen kann). Text-Memos gehen bytegenau in die Transaktion, auch mit Leerzeichen am Rand (SKM-09, nötig für Federation-Vorgaben). Ein Text-Memo ohne sichtbares Zeichen ist ungültig, nicht „kein Memo“ und nicht gültig, in Einzelzahlung, Sammelzahlung und CSV-Import; sonst gälte die Memo-Pflicht als erfüllt (Review SF-1, SFR-4). Als unsichtbar gelten Leerraum jeder Art (Unicode White_Space, auch U+0085), Steuer- und Formatzeichen (Cc, Cf, z. B. U+200B, U+FEFF), alle Default_Ignorable-Zeichen (z. B. U+034F, Variation Selectors U+FE0F und U+E0100, Review SFX-4) sowie U+2800, U+115F, U+1160, U+3164, U+FFA0 und U+180E (`isBlankTextMemo` in `utils/paymentMemo.js`); gemischte Werte bleiben bytegenau gültig, kombinierende Akzente zählen als sichtbar. Ein Text mit einzelnem Surrogat ist ungültig (als UTF-8 würde er zu U+FFFD und ergäbe dasselbe Memo wie U+FFFD), kommt nicht in den Verlauf; die Node-Federation lehnt eine Antwort mit einzelnem Surrogat ab wie PHP `json_decode` (Review SFX-9, gemeinsame Fälle `test/assets/federationCases.json`). Node prüft dafür den Rohtext vor `JSON.parse`, auch Feldnamen, doppelte Felder und jede Tiefe (Review SFY-10). Alte Verlaufseinträge mit einzelnem Surrogat entfernt der Verlauf beim Lesen (Review SFY-9). Prüfdialog, Abweichungsdialog (beide Seiten), Multisig-Auswahl, Sammelzahlung und Memo-Verlauf zeigen Leerraum am Rand, mehrere Leerzeichen hintereinander (Review SFX-8), jedes unsichtbare Zeichen und das Markierungszeichen U+27E8 selbst als Code, z. B. `⟨U+0020⟩A⟨U+200B⟩` (`formatMemoValue`, nur Anzeige); am Feld steht dazu ein Hinweis. Der Memo-Verlauf speichert und löscht Text-Memos genau, ohne Kürzen (SFR-5). Die Memo-Pflicht eines Kontos kennt drei Ergebnisse (`memoRequirement`): Fehlt `data_attr` oder ist es bzw. der Eintrag nicht lesbar oder kein kanonisches Base64 von 1 bis 64 Bytes (Review SFY-4), gilt sie als nicht prüfbar und Einzel- wie Sammelzahlung senden nicht (SFR-8, SFX-3); vorher galt das als keine Pflicht. Ein gültiger anderer Wert (z. B. `MA==`) ist keine Pflicht, wie im SDK und nach SEP-29. |
| Klärung eines unklaren Multisig-Jobs: Ledger-Zeit (`GET /`) und Abfrage der Transaktion (`GET /transactions/{hash}`) sind zwei Anfragen und können hinter dem Load Balancer von Horizon verschiedene Knoten treffen | Falsch endgültig (`expired` bzw. `obsolete_seq` für eine ausgeführte Transaktion) wird ein Job nur, wenn der Knoten der Transaktionsabfrage mehr als 60 s (`SUBMIT_UNCLEAR_LEDGER_MARGIN_SECONDS`) plus den Abstand zwischen Ausführung und `maxTime` hinter dem Knoten der Ledger-Zeit liegt. Ein einzelner nachhinkender Knoten reicht nicht, wenn er beide Anfragen bedient, und die Serveruhr spielt keine Rolle mehr (R-1). Eine zweite Beobachtung im Abstand von mindestens 30 s wie im Sendeschutz des Frontends ist bewusst nicht umgesetzt: Der Rest betrifft nur einen Knoten mit über 60 s Rückstand bei gleichzeitig ungleich verteilten Anfragen, die zweite Beobachtung bräuchte gespeicherten Zustand je Job. |
| Challenge eines Signers verdrängen: Wer Job-ID und Signer-Adresse kennt, kann weiter neue Challenges anfordern. Ab der sechsten offenen Challenge desselben Signers, der 21. des Jobs oder der 2001. gesamt fällt die älteste weg, auch die eines ehrlichen Signers | Überschreiben und Verbrauchen mit falscher Signatur gehen nicht mehr. Verdrängen braucht laufend neue Anfragen innerhalb der 60 s zwischen Challenge und Einlösen, begrenzt durch das Rate-Limit von `POST /challenge` (20 je Minute und IP). Folge ist nur ein fehlgeschlagener Versuch (400), kein Geldrisiko; der nächste Versuch holt eine neue Challenge. |
| Rate-Limits zählen je IP bzw. /64: Hinter einem NAT teilen sich viele Nutzer ein Budget, wer viele Adressen (viele /64 oder IPv4) hat, umgeht sie. Detailseite (`GET /api/multisig/jobs/:id`) ohne eigenes Limit in PHP | Verfügbarkeit ist kein Schutzziel; die Budgets begrenzen Missbrauch einzelner Clients. Das Detail braucht ein gültiges Job-Token (403 vor jeder Klärung), die teure Klärung trifft also nur Inhaber des Tokens. Ist eine Limit-Datei voll (5000 Einträge), fallen die ältesten Fenster weg; beim Admin-Login die Einträge, die am frühesten ablaufen, auch Sperren. Das ist für IPv6 keine hohe Hürde: Ein einzelnes /48 (übliche Zuteilung an einen Standort) enthält 65 536 /64, ein Angreifer mit eigenem Prefix füllt die Datei also leicht. Beim Admin-Login kann er so seine eigene Sperre verdrängen und hat ohnehin je /64 eigene 5 Versuche; Schutz bleibt das Secret (`hash_equals`). |
| Rate-Limits setzen voraus, dass `REMOTE_ADDR` die Client-IP ist. Hinter einem Reverse Proxy oder CDN ohne `mod_remoteip` (o. ä.) ist sie für alle Clients gleich: Alle teilen sich ein Budget, und 5 falsche Admin-Versuche beliebiger Besucher sperren den Login für alle für 15 Minuten | Der Code wertet bewusst keine Forwarded-Header aus (fälschbar). Belegt ist im Repo nur, dass direkt zu cyon deployt wird (`scripts/deploy-cyon.js`, rsync nach `public_html/SKM/`) und kein CDN oder Proxy konfiguriert ist; ob vor dem Webserver von cyon ein Proxy sitzt, ist hier nicht belegt. Prüfen: nach einer eigenen Anfrage muss in `api/data/federation_rate_limit.json` die eigene IP (bzw. das eigene /64) stehen, nicht eine Adresse von cyon. Vor einem Wechsel auf Proxy/CDN `mod_remoteip` mit fester Liste vertrauenswürdiger Proxys einrichten. |
| IP-Bildung Node/PHP in Randfällen verschieden (`::ffff:` in Hex-Form, NAT64 `64:ff9b::/96`, Zonen-ID `%eth0`) | `REMOTE_ADDR` und `req.ip` liefern diese Formen praktisch nicht; Node ist nur Dev-Backend. |
| Admin-Login: Prüfen und Zählen sind zwei Schritte; parallele Anfragen vor der ersten Zählung bekommen mehr als 5 Versuche | Gewinn ist nur ein Burst je Sperrfenster; Schutz bleibt das Secret (`hash_equals`). |
| Node schickt zusätzlich `RateLimit`-Header (auch bei 200), PHP nur `Retry-After` bei 429 | Status, Code, Body und `Retry-After` sind gleich; das Frontend nutzt die Zusatz-Header nicht. |
| Außerhalb von SKM gesendeter Job (ADR 0014, auch fremde `op.source`, ADR 0013): Bis die Klärung ihn findet, zeigt das Lesen `obsolete_seq` (Sequence verbraucht). Ein 404 ist erst nach `maxTime` plus 60 s laut Ledger endgültig; ein widerrufener Job kostet bis dahin je Lesen eine Abfrage im Budget von 5. Jobs ohne Zeitgrenze (nur Altjobs) werden nie sicher nicht gefunden, Fee-Bump-Altjobs nicht geprüft. Kandidaten laden bei jedem Lesen Live-Kontodaten (gecacht 30 s), Endzustände mit freier Sequence nur bis `maxTime` plus 60 s, ohne Zeitgrenze (Altjobs) dauerhaft. Ein Dritter kann für ein fremdes Konto unsignierte Jobs mit der nächsten Sequence anlegen; verbraucht das Konto sie, belegen diese bis `maxTime` plus 60 s das Budget der Liste, aber nur vor Kandidaten ohne gültige Signatur. Ein Kandidat ohne Zeitgrenze (Altjob) lässt sich bei verbrauchter Sequence nicht löschen; liest das Löschen einen nachhinkenden Horizon-Knoten, ist es vor der Klärung möglich. | Gefunden wird ein Job beim nächsten Lesen mit freiem Budget (`submit_unclear` zuerst, dann signierte); das Detail mit Token klärt ihn mit eigenem Budget sofort. Bis dahin zeigen Liste und Detail `ledgerCheckPending` mit dem Hinweis, nicht neu anzulegen. Tote Transaktionen nimmt das Anlegen nicht an. Gesendet wird nie. |
| Node-Backend unter Node 22 (ada 2): Ein `xn--`-Label mit gültigem Punycode, das die Prüfung des Inhalts besteht (Zeichenklassen und Abbildung der Laufzeit), aber gegen die Bidi-Regel verstößt, wird per DNS abgefragt; PHP lehnt es über ICU ab (DF-6). Im Abgleich aller Codepoints 2'166 von 422'060 angenommenen Labels, im Zufallsset keines. Unter Node 24 (ada 4) prüft die Abbildung der Laufzeit Bidi selbst; dort stimmen Node und PHP in allen geprüften Mengen überein (SGG-11) | Entscheidung Michael 17.12.2026. Volles UTS 46 ist in Node ohne ICU-Zugriff nicht machbar; der Guard prüft dafür Punycode, Zeichenklassen und die UTS-46-Abbildung der Laufzeit (`isValidPunycodeLabel` in `services/ssrfGuard.js`, SGG-11). Die Prüfung der aufgelösten Adressen (privat, Loopback, Pin) gilt unverändert, ein Abruf an eine interne Adresse ist nicht möglich. Node ist nur Dev-Backend, Produktion ist PHP. |
| Alte Job-Links mit `?token=` bleiben im globalen Browserverlauf (V3) | SKM entfernt das Token sofort aus Adresszeile und Tab-Verlauf (`replaceState`, geprüft im Browser 30.11.2026), übernimmt es nicht und erzeugt seit #10 keine Links mit Token mehr; die Referrer-Policy `strict-origin-when-cross-origin` gibt keinen Pfad an andere Seiten weiter. Den globalen Verlauf schreibt der Browser beim Aufruf, bevor SKM laden kann; das lässt sich nicht verhindern. Betrifft nur alte Links. Offene Jobs enden mit ihrer Zeitgrenze (höchstens 7 Tage), abgeschlossene löscht PHP 90 Tage nach dem Anlegen, gesendete 90 Tage nach dem Senden (ohne lesbaren Zeitpunkt gar nicht); deren Transaktion ist dann ohnehin im Netz öffentlich (Review J-7). |

## Hinweise für Reviewer (häufige Fehlannahmen)

Diese Punkte wurden in früheren Reviews falsch gemeldet. Bitte vor einer Meldung prüfen.

- **„Token- und Ablehnungs-Signatur sind austauschbar.“** Nein, siehe Zweckbindung. Bitte per Probe prüfen, nicht aus
  Funktionsnamen schließen.
- **„Command Injection in composeMail.“** `spawn` ohne Shell mit festen Argumenten. composeMail ist nur im lokalen
  Node-Backend vorhanden. Der Endpunkt gilt nur für Aufrufe von derselben Maschine: Peer-Adresse und alle Adressen in
  `X-Forwarded-For`, `Forwarded` und `X-Real-IP` müssen Loopback sein (`services/network.js`), im Zweifel 403. Bei
  `Forwarded` zählt jedes `for=` in jedem Element und jeder Header-Zeile, auch mehrere in einem Element; ein Element ohne
  `for=` lehnt ab (B3-5, vorher zählte je Element nur das erste `for=`). Hinter dem
  Vite-Proxy ist die Peer-Adresse immer Loopback; deshalb hängt der Proxy die Client-Adresse an (`xfwd: true`). Restgrenzen:
  jeder Prozess auf derselben Maschine gilt als lokal (ohne zusätzliches Secret nicht lösbar); ein Reverse Proxy, der keine
  Forwarded-Header setzt oder `X-Forwarded-For` überschreibt, hebt den Schutz auf; und der Schutz hängt an `xfwd: true` in
  `frontend/vite.config.js` (ein Test wertet die Konfiguration aus, `test/viteProxyXfwd.test.js`). composeMail nie hinter
  einen solchen Proxy stellen oder mit `ENABLE_COMPOSE_MAIL=0` abschalten.
- **„Job-Detail zeigt nicht alles, was signiert wird.“** Siehe `describeTransaction.js` und `TransactionFacts.jsx`.
- **„PHP fehlt Prüfung X.“** Viele Prüfungen liegen in eigenen Dateien (`multisigDecline.php`,
  `multisigLifecycle.php`, `multisigJobsGuard.php`, `rateLimit.php`, `txSignatures.php`). Erst dort suchen.
- **Node ist nicht Produktion.** Befunde, die nur das lokale Node-Backend betreffen, sind meist niedriger einzustufen.
  Parität zu PHP ist trotzdem gefordert. Stand der bekannten Abweichungen Node und PHP (Bündel 2, 06.12.2026):
  behoben sind Speichern als Mutator ohne Teil-Rollback (B3-2, B3-3), Senden ohne Auswertung von `result_xdr` und das
  Rate-Limit für das Anlegen von Jobs (#16, Rest) und `createdBy` (gespeichert und geprüft in beiden Backends, Bündel 2,
  Punkt 4). Bewusst verschieden, kein Befund (Review N2-7):
  - Node-Rate-Limits liegen im Speicher je Prozess (Tabelle „Bewusste Entscheidungen“).
  - Admin-Löschen aller Jobs eines Netzes (`DELETE /api/multisig/jobs` mit `MULTISIG_ADMIN_TOKEN`) gibt es nur in PHP
    (`api/multisig.php`, Testnet-Reset in Produktion; siehe Löschen und README). Node hat keinen solchen Endpunkt.
  - Automatisches Aufräumen alter Endzustände (`pruneOldJobs`, `JOB_RETENTION_DAYS`) nur in PHP, „Node räumt nicht auf“
    (siehe Aufbewahrung gesendeter Jobs).
  - Seitenweise Liste (`limit`, `offset`) nur in PHP: begrenzt dort die Horizon-Abfragen je Aufruf (C4, Kommentar in
    `api/multisig.php` an der Liste). Das ist die einzige Besonderheit der Liste: Node ignoriert `limit` und `offset` und
    liefert die ganze nach Status gefilterte Liste; `X-Total-Count` zählt in beiden gleich (vor dem Statusfilter,
    SFR-10). Mit `status` kann eine PHP-Seite leer sein; ein Client setzt dann bei `offset + limit` fort, nicht bei
    `offset + Treffer`.
  - Zeitbudget der Liste (SFR-11): gleicher Wert und gleiche Regeln, aber Node ruft die Signer aller Konten parallel ab,
    PHP nacheinander; unter echter Last prüft Node deshalb oft mehr Jobs im selben Budget. PHP kappt das Budget
    zusätzlich mit `max_execution_time` minus 10 s. Transportabbruch, keine Weiterleitungen bei Kontoabfragen,
    Verwerfen verspäteter Antworten und das Nachziehen von `expired` sind gleich (SFX-12, SFX-13).
  - Node-Limiter senden zusätzlich die Header `RateLimit-Policy`, `RateLimit-Limit`, `RateLimit-Remaining` und
    `RateLimit-Reset` (`standardHeaders: true` in
    `services/rateLimit.js`), PHP nicht. Body (`too_many_requests`, `retryAfter`) und `Retry-After` sind gleich; das
    Frontend liest nur diese.

Anforderungen an einen Befund:
- Ort mit Datei und Zeile, am **aktuellen** Stand (`git log -1` angeben).
- Konkreter Weg: wer greift an, mit welchen Rechten, was ist das Ergebnis.
- „Bestätigt“ nur, wenn am Code nachvollzogen oder per Probe ausgeführt. Sonst „vermutet“.
- Abgleich mit diesem Dokument: Widerspricht der Befund einer bewussten Entscheidung, Begründung, warum sie nicht
  greift.
