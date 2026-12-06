'use strict';

// Senden einer Transaktion an Horizon (POST /transactions) ohne Auswertung von result_xdr (Buendel 2, Punkt 2).
//
// Horizon.Server#submitTransaction liest bei 2xx result_xdr und dekodiert es (TransactionResult.fromXdr, danach
// Angebotsergebnisse). Ist result_xdr kaputt, wirft das SDK ohne HTTP-Antwort, und der Job wurde submit_unclear,
// obwohl Horizon mit Hash geantwortet hat. PHP wertet 2xx mit Hash als Erfolg (api/multisig.php). Hier gleich:
// gleiche URL und Form wie das SDK (POST {serverURL}/transactions, Body tx=<URL-codiertes Envelope-XDR>,
// application/x-www-form-urlencoded, Zeitlimit des SDK), die Antwort geht unveraendert zurueck. Die Einordnung
// (Erfolg nur mit Hash, sonst unklar oder abgelehnt) macht services/submitUnclear.js.
//
// Fehler haben dieselbe Form, die die Einordnung und submitErrorResult lesen: err.response = { status, data }.
// Eine Antwort mit Status wird als solcher Fehler weitergegeben, alles ohne Antwort (Netz, Timeout des Clients)
// unveraendert; ohne Status gilt es als unklar. Keine SEP-29-Pruefung (wie skipMemoRequiredCheck), das ist eine
// Pruefung fuer Wallets beim Bauen, nicht fuer das Einreichen einer schon bestaetigten Transaktion.

// Zeitlimit der Anfrage wie im SDK (SUBMIT_TRANSACTION_TIMEOUT). Das kuerzere Limit des Backends (20 s) steht in
// server.js und entscheidet; dieses beendet nur eine haengende Verbindung.
const HORIZON_POST_TIMEOUT_MS = 60 * 1000;

function transactionsUrl(serverURL) {
  const url = new URL(serverURL);
  url.pathname = url.pathname.split('/').concat(['transactions']).filter((part) => part.length > 0).join('/');
  return url.toString();
}

/**
 * @param {{ serverURL: string|URL, httpClient: { post: Function } }} horizon  Horizon.Server (SDK)
 * @param {{ toEnvelope: Function }} tx
 * @returns {Promise<object>} Antwortkoerper bei 2xx, unveraendert (auch mit kaputtem result_xdr)
 */
async function postTransaction(horizon, tx) {
  const body = `tx=${encodeURIComponent(tx.toEnvelope().toXDR('base64'))}`;
  let response;
  try {
    response = await horizon.httpClient.post(transactionsUrl(horizon.serverURL), body, {
      timeout: HORIZON_POST_TIMEOUT_MS,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
  } catch (e) {
    const status = e?.response?.status;
    if (typeof status !== 'number') throw e;
    const statusText = e.response.statusText || '';
    throw Object.assign(new Error(`Transaction submission failed. Server responded: ${status} ${statusText}`.trim()), {
      response: { status, statusText, data: e.response.data },
      cause: e,
    });
  }
  return response.data;
}

module.exports = { postTransaction, transactionsUrl, HORIZON_POST_TIMEOUT_MS };
