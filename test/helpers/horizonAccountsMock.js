// Nur fuer Tests: ersetzt Horizon.Server#loadAccount im gestarteten server.js, damit die
// Live-Pruefung der Signer offline laeuft. Wird per `node --require` vor server.js geladen,
// nie im Produktionscode. Pendant in PHP: vorbelegter data/signers_cache_v2.json.
//
// SKM_TEST_HORIZON_ACCOUNTS zeigt auf eine JSON-Datei { "<accountId>": { signers:
// [{ key, weight }], thresholds: { low_threshold, med_threshold, high_threshold }, sequence } }.
// Ein Eintrag "*" gilt fuer jedes sonst unbekannte Konto (Signer: das Konto selbst, Gewicht 1).
// Die Datei wird bei jedem Aufruf neu gelesen, ein Test kann Signer also waehrend des Laufs
// entfernen. Fehlt das Konto, wirft loadAccount wie Horizon bei einem Fehler (ohne HTTP-Status,
// also "Horizon nicht erreichbar"). Ein Eintrag { "notFound": true } wirft wie Horizon bei einem
// unbekannten Konto (NotFoundError, Status 404), { "hang": true } antwortet nie (Timeout-Test), "delayMs" verzoegert, "blockMs" blockiert synchron (SFY-13).
const fs = require('fs');
const StellarSdk = require('@stellar/stellar-sdk');
// Das Senden macht services/horizonSubmit.js (eigenes POST, Buendel 2); die Mocks unten ersetzen postTransaction.
const horizonSubmit = require('../../services/horizonSubmit.js');

const file = process.env.SKM_TEST_HORIZON_ACCOUNTS;
if (!file) throw new Error('horizonAccountsMock: SKM_TEST_HORIZON_ACCOUNTS fehlt');

// Review SGG-2: server.js liest Kontodaten roh ueber accounts().accountId(id).call(). Der Datensatz hat die Felder
// wie Horizon (account_id, signers, thresholds, sequence); sequence ist genau der Rohwert der Datei (auch null oder eine
// Zahl), fehlt das Feld in der Datei, fehlt es auch hier (unbekannt). Gleiche Sonderfaelle wie loadAccount unten.
StellarSdk.Horizon.Server.prototype.accounts = function accounts() {
  return {
    accountId: (accountId) => ({
      call: async () => {
        const acc = await mockAccount(accountId);
        const record = {
          id: accountId,
          account_id: accountId,
          signers: acc.signers || [],
          thresholds: acc.thresholds || { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
        };
        if (Object.prototype.hasOwnProperty.call(acc, 'sequence')) record.sequence = acc.sequence;
        return record;
      },
    }),
  };
};

async function mockAccount(accountId) {
  const accounts = JSON.parse(fs.readFileSync(file, 'utf8'));
  // Eintrag "*": jedes sonst unbekannte Konto existiert, mit sich selbst als einzigem Signer (Gewicht 1)
  // und den Schwellen/der Sequenz aus "*" (fuer Tests mit zufaelligen Konten, F-8).
  const acc = accounts[accountId]
    ?? (accounts['*'] ? { ...accounts['*'], signers: [{ key: accountId, weight: 1 }] } : undefined);
  if (!acc) throw new Error('horizon_mock_not_found');
  if (acc.hang) return new Promise(() => {});
  // Review Buendel 2, N2-4: delayMs verzoegert die Antwort (Wettlauf zwischen Lesen und Schreiben eines Jobs).
  if (acc.delayMs) await new Promise((r) => setTimeout(r, acc.delayMs));
  // SFY-13: blockMs blockiert synchron (kein Timer kann feuern) und antwortet danach. So kommt ein Ergebnis (z. B. 404)
  // nach Fristende des Listenbudgets, aber vor dem Timeout von Promise.race an: simuliert ein spaetes Horizon-Ergebnis.
  if (acc.blockMs) {
    const until = Date.now() + acc.blockMs;
    while (Date.now() < until) { /* blockieren */ }
  }
  if (acc.notFound) {
    throw Object.assign(new Error('Not Found'), { name: 'NotFoundError', response: { status: 404 } });
  }
  return acc;
}

StellarSdk.Horizon.Server.prototype.loadAccount = async function loadAccount(accountId) {
  const acc = await mockAccount(accountId);
  return {
    id: accountId,
    signers: acc.signers || [],
    thresholds: acc.thresholds || { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
    sequenceNumber: () => String(acc.sequence ?? '0'),
  };
};

// Optional (Buendel 2): SKM_TEST_NO_JOB_CREATE_LIMIT=1 schaltet das Rate-Limit fuer POST /api/multisig/jobs ab
// (services/rateLimit.js, 20 je 300 s). Fuer Testdateien, die in einem Lauf mehr Jobs anlegen; PHP-Tests nehmen dafuer
// je Lauf eine eigene Limit-Datei (MULTISIG_JOB_RATE_LIMIT_PATH). Das Limit selbst prueft test/jobCreateRateLimit.test.js.
if (process.env.SKM_TEST_NO_JOB_CREATE_LIMIT) {
  require('../../services/rateLimit.js').createJobCreateLimiter = () => (req, res, next) => next();
}

// Optional: SKM_TEST_SUBMIT_HASH ersetzt das Senden (horizonSubmit.postTransaction) durch eine erfolgreiche
// Antwort mit diesem Hash (Test "Speichern scheitert nach dem Senden", B3-1). Ohne die Variable
// bleibt das SDK unveraendert. SKM_TEST_SUBMIT_LOG (optional): je Sendeversuch eine Zeile.
// R-3: Gibt es die Datei SKM_TEST_SUBMIT_ARM_FILE, wird SKM_TEST_SUBMIT_ARM_DIR beim Senden
// schreibgeschuetzt (0500): Das Speichern vor dem Senden gelingt, das danach scheitert.
if (process.env.SKM_TEST_SUBMIT_HASH) {
  horizonSubmit.postTransaction = async function postTransaction(_horizon, tx) {
    if (process.env.SKM_TEST_SUBMIT_LOG) fs.appendFileSync(process.env.SKM_TEST_SUBMIT_LOG, 'submit\n');
    const arm = process.env.SKM_TEST_SUBMIT_ARM_FILE;
    if (arm && fs.existsSync(arm) && process.env.SKM_TEST_SUBMIT_ARM_DIR) fs.chmodSync(process.env.SKM_TEST_SUBMIT_ARM_DIR, 0o500);
    const hash = process.env.SKM_TEST_SUBMIT_HASH === 'actual' ? Buffer.from(tx.hash()).toString('hex') : process.env.SKM_TEST_SUBMIT_HASH;
    return { hash, ledger: 1, envelope_xdr: 'MOCK_ENVELOPE_XDR', result_xdr: 'MOCK_RESULT_XDR' };
  };
}

// Optional: SKM_TEST_SUBMIT_REJECT ersetzt das Senden durch eine Ablehnung wie Horizon (400
// mit extras samt envelope_xdr und result_xdr, F-3). Der Wert ist der Transaktions-Code.
if (process.env.SKM_TEST_SUBMIT_REJECT) {
  horizonSubmit.postTransaction = async function postTransaction() {
    const data = {
      type: 'https://stellar.org/horizon-errors/transaction_failed',
      title: 'Transaction Failed',
      status: 400,
      detail: 'The transaction failed when submitted to the stellar network.',
      extras: {
        envelope_xdr: 'MOCK_ENVELOPE_XDR',
        result_xdr: 'MOCK_RESULT_XDR',
        result_codes: { transaction: process.env.SKM_TEST_SUBMIT_REJECT },
      },
    };
    throw Object.assign(new Error('Request failed with status code 400'), { response: { status: 400, data } });
  };
}

// Optional (F-2): SKM_TEST_SUBMIT_FILE zeigt auf eine JSON-Datei, die bei jedem Senden neu gelesen wird:
//   { "mode": "hang" }                     keine Antwort (Timeout im Backend)
//   { "mode": "network" }                  Netzfehler ohne HTTP-Status
//   { "mode": "success", "data": {...} }   2xx mit diesem Body
//   { "status": 504, "data": {...} }       HTTP-Fehler wie das SDK (err.response.status/data)
// SKM_TEST_SUBMIT_LOG (optional): je Sendeversuch eine Zeile.
if (process.env.SKM_TEST_SUBMIT_FILE) {
  horizonSubmit.postTransaction = async function postTransaction() {
    if (process.env.SKM_TEST_SUBMIT_LOG) fs.appendFileSync(process.env.SKM_TEST_SUBMIT_LOG, 'submit\n');
    const spec = JSON.parse(fs.readFileSync(process.env.SKM_TEST_SUBMIT_FILE, 'utf8'));
    if (spec.mode === 'hang') return new Promise(() => {});
    if (spec.mode === 'network') throw new Error('socket hang up');
    if (spec.mode === 'success') return spec.data;
    throw Object.assign(new Error(`Request failed with status code ${spec.status}`), { response: { status: spec.status, data: spec.data } });
  };
}

// Optional (F-2): SKM_TEST_HORIZON_TXS ersetzt den Abruf GET /transactions/{hash}. JSON-Datei
// { "<hash>": { successful, ledger, ...weitere Felder } | { status: 500 } }, bei jedem Abruf neu gelesen. Fehlt
// der Hash, wirft der Abruf wie Horizon bei 404 (NotFoundError). Der Datensatz hat das Ledger wie das SDK unter
// ledger_attr; weitere Felder (hash, created_at, inner_transaction, fee_bump_transaction) gehen unveraendert
// durch (ADR 0014). delayMs (optional) verzoegert die Antwort, auch eines 404 unter "<hash>": { notFound: true }.
// SKM_TEST_HORIZON_TX_LOG (optional): je Abruf eine Zeile mit dem Hash.
if (process.env.SKM_TEST_HORIZON_TXS) {
  StellarSdk.Horizon.Server.prototype.transactions = function transactions() {
    return {
      transaction: (hash) => ({
        call: async () => {
          if (process.env.SKM_TEST_HORIZON_TX_LOG) fs.appendFileSync(process.env.SKM_TEST_HORIZON_TX_LOG, `${hash}\n`);
          const txs = JSON.parse(fs.readFileSync(process.env.SKM_TEST_HORIZON_TXS, 'utf8'));
          const rec = txs[hash];
          if (rec?.delayMs) await new Promise((r) => setTimeout(r, rec.delayMs));
          if (!rec || rec.notFound) throw Object.assign(new Error('Not Found'), { name: 'NotFoundError', response: { status: 404 } });
          if (rec.status) throw Object.assign(new Error(`Request failed with status code ${rec.status}`), { response: { status: rec.status } });
          const { ledger, delayMs, ...rest } = rec;
          return { id: hash, hash, ...rest, ledger_attr: ledger };
        },
      }),
    };
  };
}

// Ohne SKM_TEST_HORIZON_TXS bzw. SKM_TEST_HORIZON_ROOT fragt kein Test ins echte Netz: Abruf und Root
// werfen wie ein Netzfehler (Klaerung bleibt offen). Seit ADR 0014 fragt die Klaerung auch offene Jobs mit
// verbrauchter Sequence ab, die in vielen Tests vorkommen.
if (!process.env.SKM_TEST_HORIZON_TXS) {
  StellarSdk.Horizon.Server.prototype.transactions = function transactions() {
    return { transaction: () => ({ call: async () => { throw new Error('horizon_mock_offline'); } }) };
  };
}
if (!process.env.SKM_TEST_HORIZON_ROOT) {
  StellarSdk.Horizon.Server.prototype.root = async function root() { throw new Error('horizon_mock_offline'); };
}

// Optional (R-1): SKM_TEST_HORIZON_ROOT ersetzt GET / (Horizon.Server#root). JSON-Datei, bei jedem Abruf
// neu gelesen: der Root-Datensatz (z. B. { history_latest_ledger_closed_at }) oder { status: 503 } fuer
// einen HTTP-Fehler, delayMs (optional) verzoegert die Antwort, releaseFile (optional) haelt sie bis zur Freigabe an.
// SKM_TEST_HORIZON_ROOT_LOG (optional): je Abruf eine Zeile, beim Eintritt.
if (process.env.SKM_TEST_HORIZON_ROOT) {
  StellarSdk.Horizon.Server.prototype.root = async function root() {
    if (process.env.SKM_TEST_HORIZON_ROOT_LOG) fs.appendFileSync(process.env.SKM_TEST_HORIZON_ROOT_LOG, 'root\n');
    const spec = JSON.parse(fs.readFileSync(process.env.SKM_TEST_HORIZON_ROOT, 'utf8'));
    // Review SGF-15: delayMs verzoegert die Antwort (Wettlauf waehrend des Ledger-Abrufs).
    if (spec.delayMs) await new Promise((r) => setTimeout(r, spec.delayMs));
    // Review SGG-16: releaseFile haelt die Antwort an, bis die Datei existiert (Freigabe durch den Test nach der
    // konkurrierenden Aktion; der Eintritt steht davor im ROOT_LOG). Hoechstens 15 s, dann Fehler statt Antwort.
    if (spec.releaseFile) {
      const until = Date.now() + 15000;
      while (!fs.existsSync(spec.releaseFile)) {
        if (Date.now() > until) throw new Error('horizon_mock_release_timeout');
        await new Promise((r) => setTimeout(r, 20));
      }
    }
    if (spec.status) throw Object.assign(new Error(`Request failed with status code ${spec.status}`), { response: { status: spec.status } });
    return spec;
  };
}

// Optional (R-5): SKM_TEST_SUBMIT_REAL_URL laesst das Senden unveraendert (echtes POST aus services/horizonSubmit.js,
// ohne SEP-29-Pruefung), richtet es aber mit denselben Optionen gegen diesen lokalen
// http-Stub. So sieht der Test, was das Backend dem SDK uebergibt und welche Anfragen dabei entstehen.
if (process.env.SKM_TEST_SUBMIT_REAL_URL) {
  const original = horizonSubmit.postTransaction;
  const local = new StellarSdk.Horizon.Server(process.env.SKM_TEST_SUBMIT_REAL_URL, { allowHttp: true });
  horizonSubmit.postTransaction = function postTransaction(_horizon, tx) {
    return original(local, tx);
  };
}
