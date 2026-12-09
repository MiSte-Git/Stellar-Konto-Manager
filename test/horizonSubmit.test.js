// Buendel 2, Punkt 2 (Node): services/horizonSubmit.js sendet selbst POST /transactions und wertet result_xdr
// nicht aus. Gegen einen lokalen Horizon-Stub; zum Vergleich schickt dasselbe Stub-Ziel das SDK
// (Horizon.Server#submitTransaction), damit "gleiche URL und Form" geprueft ist und nicht nur behauptet.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { Account, Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder } = require('@stellar/stellar-sdk');
const { postTransaction, transactionsUrl } = require('../services/horizonSubmit.js');
const { isUnclearSubmitError, isUnclearSubmitSuccess } = require('../services/submitUnclear.js');

const owner = Keypair.random();
const tx = (() => {
  const t = new TransactionBuilder(new Account(owner.publicKey(), '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
    .setTimeout(3600)
    .build();
  t.sign(owner);
  return t;
})();

let stub;
let reply = { status: 200, data: {} };
let requests = [];
let url;

test.before(async () => {
  stub = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, type: req.headers['content-type'], body });
      if (reply.destroy) { req.socket.destroy(); return; }
      res.statusCode = reply.status;
      res.setHeader('content-type', 'application/json');
      res.end(typeof reply.data === 'string' ? reply.data : JSON.stringify(reply.data));
    });
  });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${stub.address().port}`;
});
test.after(() => stub?.close());
test.beforeEach(() => { requests = []; reply = { status: 200, data: {} }; });

const server = () => new Horizon.Server(url, { allowHttp: true });
const expectedBody = () => `tx=${encodeURIComponent(tx.toEnvelope().toXDR('base64'))}`;

test('Anfrage wie beim SDK: POST /transactions, Formular, tx=<URL-codiertes Envelope-XDR>', async () => {
  reply = { status: 200, data: { hash: 'a'.repeat(64), ledger: 7 } };
  await server().submitTransaction(tx, { skipMemoRequiredCheck: true });
  const viaSdk = requests.pop();
  requests = [];
  await postTransaction(server(), tx);
  const own = requests.pop();
  assert.equal(own.method, 'POST');
  assert.equal(own.url, '/transactions');
  assert.equal(own.body, expectedBody());
  assert.deepEqual(own, viaSdk, 'Methode, Pfad, Content-Type und Body sind die des SDK');
  assert.match(own.type, /^application\/x-www-form-urlencoded/);
});

test('Server-URL mit Pfad und Schraegstrich am Ende: wie beim SDK', async () => {
  assert.equal(transactionsUrl('https://horizon-testnet.stellar.org'), 'https://horizon-testnet.stellar.org/transactions');
  assert.equal(transactionsUrl('https://example.org/horizon/'), 'https://example.org/horizon/transactions');
  assert.equal(transactionsUrl(new URL('http://127.0.0.1:1234/')), 'http://127.0.0.1:1234/transactions');
});

test('2xx mit Hash und kaputtem result_xdr: Erfolg mit Hash (das SDK wirft hier, Gegenprobe)', async () => {
  reply = { status: 200, data: { hash: Buffer.from(tx.hash()).toString('hex'), ledger: 9, result_xdr: '!!kein-base64-xdr!!' } };
  await assert.rejects(server().submitTransaction(tx, { skipMemoRequiredCheck: true }), (e) => {
    assert.equal(typeof e?.response?.status, 'undefined', 'das SDK wirft ohne HTTP-Antwort, die Klassifikation sagt dann unklar');
    assert.equal(isUnclearSubmitError(e), true);
    return true;
  });
  const data = await postTransaction(server(), tx);
  assert.equal(data.hash, Buffer.from(tx.hash()).toString('hex'));
  assert.equal(data.ledger, 9);
  assert.equal(isUnclearSubmitSuccess(data, Buffer.from(tx.hash()).toString('hex')), false, 'Erfolg');
});

test('2xx ohne Hash bleibt unklar, auch mit lesbarem result_xdr', async () => {
  reply = { status: 200, data: { result_xdr: 'AAAAAAAAAGQAAAAAAAAAAQAAAAAAAAABAAAAAAAAAAA=' } };
  const data = await postTransaction(server(), tx);
  assert.equal(isUnclearSubmitSuccess(data, Buffer.from(tx.hash()).toString('hex')), true);
});

test('Ablehnung mit result_codes: Fehler mit response.status und response.data (Form fuer Einordnung und Ergebnis)', async () => {
  reply = { status: 400, data: { title: 'Transaction Failed', extras: { result_codes: { transaction: 'tx_bad_seq' }, result_xdr: 'kaputt' } } };
  await assert.rejects(postTransaction(server(), tx), (e) => {
    assert.equal(e.response.status, 400);
    assert.equal(e.response.data.extras.result_codes.transaction, 'tx_bad_seq');
    assert.equal(isUnclearSubmitError(e), false);
    assert.match(e.message, /400/);
    return true;
  });
});

test('Fehlerstatus ohne Codes: 504 unklar, 400 eindeutig abgelehnt', async () => {
  reply = { status: 504, data: { title: 'Timeout' } };
  await assert.rejects(postTransaction(server(), tx), (e) => { assert.equal(isUnclearSubmitError(e), true); return true; });
  reply = { status: 400, data: { title: 'Transaction Malformed' } };
  await assert.rejects(postTransaction(server(), tx), (e) => { assert.equal(isUnclearSubmitError(e), false); return true; });
});

test('Keine Antwort (Verbindung abgebrochen): Fehler ohne Status, unklar', async () => {
  reply = { destroy: true };
  await assert.rejects(postTransaction(server(), tx), (e) => {
    assert.equal(e?.response?.status, undefined);
    assert.equal(isUnclearSubmitError(e), true);
    return true;
  });
});

test('Kein Konto-Abruf vor dem POST (keine SEP-29-Pruefung)', async () => {
  reply = { status: 200, data: { hash: 'c'.repeat(64), ledger: 1 } };
  await postTransaction(server(), tx);
  assert.deepEqual(requests.map((r) => `${r.method} ${r.url}`), ['POST /transactions']);
});
