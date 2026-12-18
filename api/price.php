<?php
// api/price.php
// XLM-Kurs ueber den SKM-Server (Pendant zu services/xlmPrice.js mit createPriceRouter, Logik in api/xlmPrice.php).
// - GET /api/price/xlm: Kurs von XLM und XRP (Coinbase) und 24h-Veraenderung (CoinGecko), ohne Parameter (sonst 400)
// - GET /api/price/xlm/history?currency=<usd|eur|chf|gbp|rub>&source=<24h|7d|daily>: Verlauf (CoinGecko), genau diese
//   zwei Parameter je einmal (sonst 400). Geprueft wird die rohe Query, auch Paare ohne Namen (Review XC2-11); die Werte
//   kommen aus denselben Paaren von QUERY_STRING, nie aus $_GET (Review XC3-10, wie fromRaw im Node-Router).
// Nur GET und HEAD, sonst 404. Erfolg mit Cache-Control public (30 s, Verlauf 300 s) und ETag, If-None-Match ergibt
// 304; Fehler mit no-store, 503 mit Retry-After. Bewusst kein Rate-Limit je IP (docs/SECURITY.md, Bewusste
// Entscheidungen): Cache-Zeiten, Backoff und Budget begrenzen die Abrufe nach aussen.

declare(strict_types=1);

require __DIR__ . '/cors.php';
require_once __DIR__ . '/xlmPrice.php';

// Zahlen in der Antwort kurz und exakt wie JSON.stringify (z. B. 0.1 statt 0.10000000000000001)
ini_set('serialize_precision', '-1');

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

apply_cors_headers(['GET', 'OPTIONS'], ['Content-Type']);

$method = strtoupper((string)($_SERVER['REQUEST_METHOD'] ?? 'GET'));
if ($method === 'OPTIONS') {
    http_response_code(204);
    exit;
}

function price_not_found(): void {
    http_response_code(404);
    echo json_encode(['ok' => false, 'error' => 'not_found']);
    exit;
}

// Nur lesende Routen wie in Node (router.get); andere Methoden 404 wie in trade.php.
if (!in_array($method, ['GET', 'HEAD'], true)) price_not_found();

function price_send(array $result, int $maxAge, bool $head): void {
    $body = json_encode($result['body']);
    if ($body === false) {
        $result = ['status' => 503, 'body' => ['ok' => false, 'error' => 'price_unavailable'], 'retryAfter' => 5];
        $body = json_encode($result['body']);
    }
    if ($result['status'] === 200) {
        header('Cache-Control: public, max-age=' . $maxAge);
        $etag = skm_price_etag($body);
        header('ETag: ' . $etag);
        $fresh = skm_price_request_fresh(
            $etag,
            isset($_SERVER['HTTP_IF_NONE_MATCH']) ? (string)$_SERVER['HTTP_IF_NONE_MATCH'] : null,
            isset($_SERVER['HTTP_CACHE_CONTROL']) ? (string)$_SERVER['HTTP_CACHE_CONTROL'] : null,
        );
        if ($fresh) {
            http_response_code(304);
            header_remove('Content-Type');
            exit;
        }
    } else {
        header('Cache-Control: no-store');
        if (!empty($result['retryAfter'])) header('Retry-After: ' . (int)$result['retryAfter']);
    }
    http_response_code($result['status']);
    if (!$head) echo $body;
    exit;
}

$path = parse_url((string)($_SERVER['REQUEST_URI'] ?? ''), PHP_URL_PATH);
$path = is_string($path) ? $path : '';
$head = $method === 'HEAD';
$ctx = skm_price_context(['apiKey' => skm_price_config_api_key(__DIR__ . '/_config.php')]);

$rawQuery = (string)($_SERVER['QUERY_STRING'] ?? '');
$invalid = ['status' => 400, 'body' => ['ok' => false, 'error' => 'invalid_request']];

// Gross-/Kleinschreibung und Schraegstrich am Ende wie im Express-Router
if (preg_match('#^/api/price/xlm/?$#i', $path)) {
    // Der Kurs hat keine Parameter; ein Parameter ergibt 400 wie beim Verlauf (Review XC-16). Geprueft wird nur die rohe
    // Query, weil $_GET Paare ohne Namen wie =1 oder []=1 still verwirft (Review XC2-11); die Paare fuer die Pruefung
    // ohne Parameter kommen aus derselben Query (Review XC3-10).
    if (!skm_price_raw_query_valid($rawQuery, 'price') || !skm_price_query_valid(skm_price_query_from_string($rawQuery))) {
        price_send($invalid, 30, $head);
    }
    price_send(skm_price_get($ctx), 30, $head);
}
if (preg_match('#^/api/price/xlm/history/?$#i', $path)) {
    // Rohe Query zuerst: Paar ohne Namen, fremder oder doppelter Name ergibt 400 (Review XC2-11)
    if (!skm_price_raw_query_valid($rawQuery, 'history')) price_send($invalid, 300, $head);
    // Werte aus denselben gepruefte Paaren der rohen Query, nicht aus $_GET (Review XC3-10; in $_GET gewaenne bei
    // doppelten Namen der letzte, und es haengt von max_input_vars ab)
    $query = skm_price_query_from_string($rawQuery);
    price_send(skm_price_get_history($ctx, $query), 300, $head);
}
price_not_found();
