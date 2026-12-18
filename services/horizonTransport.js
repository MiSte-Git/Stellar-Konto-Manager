// SFX-12: Lese-Abfragen bei Horizon (Konto, Transaktion, GET /) mit harter Transportgrenze. Ein Request-Interceptor
// setzt je Anfrage timeout und maxRedirects 0. Damit nimmt der HTTP-Client des SDK (17.x, fetch-client) den
// begrenzten Weg (boundedFetchAdapter): AbortSignal.timeout bricht Verbindung und Body tatsaechlich ab, eine
// Weiterleitung wird nicht verfolgt, sondern ist ein Fehler mit HTTP-Status 3xx (also nie "Konto unbekannt").
// Promise.race im Aufrufer bleibt als zweite Grenze fuer das Warten. Gleich wie horizonClient in api/multisig.php
// (Guzzle mit timeout und allow_redirects false). test/horizonTransport.test.js wird rot, wenn ein SDK-Update diesen
// Weg still aendert. Senden (submitTx) nutzt das nicht.
const StellarSdk = require('@stellar/stellar-sdk');

function boundHorizonServer(server, timeoutMs) {
  const ms = Math.max(1, Math.ceil(Number(timeoutMs)));
  server.httpClient.interceptors.request.use((config) => ({ ...config, timeout: ms, maxRedirects: 0 }));
  return server;
}

function boundedHorizonServer(horizonUrl, timeoutMs, options = {}) {
  return boundHorizonServer(new StellarSdk.Horizon.Server(horizonUrl, options), timeoutMs);
}

// Review SGH-4: Horizon antwortet 404. Erkennung ueber die Klasse des SDK (wie isNotFoundError im Frontend,
// utils/stellar/memoRequired.js): Bei NotFoundError ist response der Antwortkoerper, und der traegt status nur bei
// Horizon selbst (ein Proxy oder {} nicht); name ist dort 'Error'. response.status 404 und name NotFoundError zaehlen
// weiter (andere Fehlerformen). Gleiche Wirkung wie der HTTP-Status in api/multisig.php.
function isHorizonNotFound(err) {
  return err instanceof StellarSdk.NotFoundError || err?.response?.status === 404 || err?.name === 'NotFoundError';
}

module.exports = { boundHorizonServer, boundedHorizonServer, isHorizonNotFound };
