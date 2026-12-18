<?php
// XLM-Kurs ueber den SKM-Server, PHP-Pendant zu services/xlmPrice.js (Plan lokal/plan-xlm-kurs-server.md, Entscheidung
// Michael 18.12.2026, Review XD-29). Einstieg api/price.php, gemeinsame Faelle test/assets/xlm-price.json.
// Der Server holt
// - den aktuellen Kurs von XLM und XRP bei Coinbase (/v2/exchange-rates, ohne Schluessel, Cache 60 s),
// - die 24h-Veraenderung bei CoinGecko (simple/price, Demo-Key, Cache 10 min),
// - den Verlauf von XLM bei CoinGecko (market_chart je Waehrung und Quelle, nur auf Anfrage, lange Cache-Zeiten).
// Lazy: Ist ein Stand abgelaufen, versucht die Anfrage einen nicht blockierenden flock je Quelle; wer ihn bekommt, holt
// und antwortet mit dem neuen Stand, alle anderen sofort mit dem letzten Stand (ohne Stand 503). Feste URLs ohne
// Nutzereingabe, Zeitlimit 10 s je Abruf und 12 s je Anfrage (Review XP-4), Antwort hoechstens 512 KB, keine
// Weiterleitungen, nur https. Antworten werden streng gelesen und nie roh durchgereicht. CoinGecko hat ein hartes
// Monatsbudget je Art (Veraenderung 4'600, Verlauf 4'400, zusammen 9'000; Review XP-1), beide Quellen einen eigenen
// Backoff. Zustand in Dateien unter api/data/ (Pfade per Env ueberschreibbar), Schreiben atomar
// (temp + rename) unter flock, Lesen ohne Lock. Keine Angaben zu Anfragen von Nutzern im Zustand oder im Log.
declare(strict_types=1);

const SKM_PRICE_CURRENCIES = ['usd', 'eur', 'chf', 'gbp', 'rub'];
const SKM_PRICE_RATES_TTL_MS = 60 * 1000;
const SKM_PRICE_CHANGE_TTL_MS = 10 * 60 * 1000;
const SKM_PRICE_HISTORY_TTL_MS = ['24h' => 30 * 60 * 1000, '7d' => 60 * 60 * 1000, 'daily' => 6 * 60 * 60 * 1000];
const SKM_PRICE_MAX_SERVED_AGE_MS = 24 * 60 * 60 * 1000;
// Getrennte Zaehler je Art (Review XP-1): Last auf den Verlauf kann die 24h-Veraenderung nicht aufbrauchen.
const SKM_PRICE_BUDGET_CHANGE_LIMIT = 4600;
const SKM_PRICE_BUDGET_HISTORY_LIMIT = 4400;
const SKM_PRICE_BUDGET_KINDS = ['change', 'history'];
const SKM_PRICE_MAX_BACKOFF_MS = 15 * 60 * 1000;
const SKM_PRICE_FETCH_TIMEOUT_MS = 10 * 1000;
// Frist fuer eine ganze Anfrage (Review XP-4): Das Frontend bricht nach 15 s ab (PRICE_FETCH_TIMEOUT_MS in
// useXlmPrice.js), PHP soll vorher antworten. Jeder Abruf bekommt min(10 s, Rest der Frist). Hat der Kurs schon mehr
// als 2 s gebraucht, entfaellt die Veraenderung in dieser Anfrage (die naechste holt sie), so bleiben 12 s.
// Warum nacheinander mit Frist statt curl_multi: Die Abrufe laufen ueber den injizierbaren $ctx['fetch'] (Tests mit
// ersetzter Uhr und nachgebildetem Abruf), curl_multi wuerde dafuer einen zweiten Abrufweg brauchen. Mit Frist ist der
// schlechteste Fall gleich (12 s), XRP bekommt nach einem haengenden XLM nur den Rest (mindestens 2 s).
const SKM_PRICE_REQUEST_DEADLINE_MS = 12 * 1000;
const SKM_PRICE_CHANGE_SKIP_AFTER_MS = 2 * 1000;
const SKM_PRICE_MAX_RESPONSE_BYTES = 512 * 1024;
const SKM_PRICE_MAX_POINTS = 1000;

const SKM_PRICE_COINS = [
    'xlm' => ['coinbase' => 'XLM', 'gecko' => 'stellar'],
    'xrp' => ['coinbase' => 'XRP', 'gecko' => 'ripple'],
];
const SKM_PRICE_DAY_MS = 24 * 60 * 60 * 1000;
const SKM_PRICE_HISTORY_SOURCES = [
    '24h' => ['days' => '1', 'interval' => null, 'spanMs' => SKM_PRICE_DAY_MS],
    '7d' => ['days' => '7', 'interval' => null, 'spanMs' => 7 * SKM_PRICE_DAY_MS],
    'daily' => ['days' => '365', 'interval' => 'daily', 'spanMs' => 365 * SKM_PRICE_DAY_MS],
];
const SKM_PRICE_BACKOFF_BASE_MS = 60 * 1000;
// Dezimalzahl wie Coinbase sie liefert: keine fuehrenden Nullen, kein Exponent, kein Vorzeichen, hoechstens 12 Stellen
// vor dem Komma. D: $ passt nicht vor einem Zeilenumbruch am Ende (wie in JavaScript).
const SKM_PRICE_DECIMAL_RE = '/^(0|[1-9][0-9]{0,11})(\.[0-9]{1,40})?$/D';
const SKM_PRICE_CHANGE_MIN_EXCLUSIVE = -100;
const SKM_PRICE_CHANGE_MAX = 100000;
// Nur an diese Hosts geht ein Abruf (feste URLs, kein Nutzereingabe-Anteil).
const SKM_PRICE_ALLOWED_HOSTS = ['api.coinbase.com', 'api.coingecko.com'];
const SKM_PRICE_GECKO_HOST = 'api.coingecko.com';

/** Konstanten in der Form der Fixture (constants in test/assets/xlm-price.json). */
function skm_price_fixture_constants(): array {
    return [
        'currencies' => SKM_PRICE_CURRENCIES,
        'ratesTtlMs' => SKM_PRICE_RATES_TTL_MS,
        'changeTtlMs' => SKM_PRICE_CHANGE_TTL_MS,
        'historyTtlMs' => SKM_PRICE_HISTORY_TTL_MS,
        'maxServedAgeMs' => SKM_PRICE_MAX_SERVED_AGE_MS,
        'budgetChangeLimit' => SKM_PRICE_BUDGET_CHANGE_LIMIT,
        'budgetHistoryLimit' => SKM_PRICE_BUDGET_HISTORY_LIMIT,
        'maxBackoffMs' => SKM_PRICE_MAX_BACKOFF_MS,
        'fetchTimeoutMs' => SKM_PRICE_FETCH_TIMEOUT_MS,
        'maxResponseBytes' => SKM_PRICE_MAX_RESPONSE_BYTES,
        'maxPoints' => SKM_PRICE_MAX_POINTS,
    ];
}

/** JSON-Zahl (int oder endliches float), wie typeof v === 'number' && Number.isFinite(v) in Node. */
function skm_price_is_number(mixed $v): bool {
    return is_int($v) || (is_float($v) && is_finite($v));
}

/** Ganzzahlige floats im sicheren Bereich als int, damit die Antwort 3 statt 3.0 traegt (wie JSON.stringify). */
function skm_price_num(int|float $v): int|float {
    if (is_float($v) && floor($v) === $v && abs($v) <= 9007199254740991) return (int)$v;
    return $v;
}

/** Eigenschaft eines JSON-Objekts (json_decode ohne assoc) oder null, wenn sie fehlt; wie Object.hasOwn. */
function skm_price_prop(mixed $obj, string $key): mixed {
    if (!($obj instanceof stdClass)) return null;
    return property_exists($obj, $key) ? $obj->{$key} : null;
}

/**
 * Kurse aus /v2/exchange-rates?currency=XLM (JSON als Objekte decodiert): ['usd' => .., ...] nur mit gueltigen Werten
 * > 0, sonst null. Werte nur als String nach SKM_PRICE_DECIMAL_RE; eine JSON-Zahl gilt nicht.
 */
function skm_price_parse_coinbase_rates(mixed $json, string $coin): ?array {
    $expected = SKM_PRICE_COINS[$coin]['coinbase'] ?? null;
    if ($expected === null || !($json instanceof stdClass)) return null;
    $data = skm_price_prop($json, 'data');
    if (!($data instanceof stdClass)) return null;
    $rates = skm_price_prop($data, 'rates');
    if (skm_price_prop($data, 'currency') !== $expected || !($rates instanceof stdClass)) return null;
    $out = [];
    foreach (SKM_PRICE_CURRENCIES as $cur) {
        $raw = skm_price_prop($rates, strtoupper($cur));
        if (!is_string($raw) || !preg_match(SKM_PRICE_DECIMAL_RE, $raw)) continue;
        // 0 + numerischer String: "170" bleibt int, "0.1" wird float (wie Number() in Node, korrekt gerundet)
        $value = 0 + $raw;
        if (skm_price_is_number($value) && $value > 0) $out[$cur] = $value;
    }
    return $out ? $out : null;
}

/** 24h-Veraenderung aus simple/price: ['xlm' => [...], 'xrp' => [...]]; ohne einen Wert fuer XLM null. */
function skm_price_parse_coingecko_change(mixed $json): ?array {
    if (!($json instanceof stdClass)) return null;
    $out = [];
    foreach (SKM_PRICE_COINS as $coin => $ids) {
        $raw = skm_price_prop($json, $ids['gecko']);
        if (!($raw instanceof stdClass)) continue;
        $values = [];
        foreach (SKM_PRICE_CURRENCIES as $cur) {
            $v = skm_price_prop($raw, $cur . '_24h_change');
            // Nur JSON-Zahlen; ein String wie "1.5" gilt nicht
            if (skm_price_is_number($v) && $v > SKM_PRICE_CHANGE_MIN_EXCLUSIVE && $v <= SKM_PRICE_CHANGE_MAX) {
                $values[$cur] = skm_price_num($v);
            }
        }
        if ($values) $out[$coin] = $values;
    }
    return isset($out['xlm']) ? $out : null;
}

/**
 * Verlauf aus market_chart: [[ms, preis], ...] aufsteigend, je Zeit ein Wert (der letzte), nur JSON-Zahlen, Preis > 0,
 * hoechstens einen Tag in der Zukunft, Fenster ab dem neuesten Punkt minus Zeitraum minus ein Tag, hoechstens 1000.
 * Wirft RuntimeException('invalid') ohne prices-Liste und RuntimeException('empty') ohne brauchbare Zeile.
 */
function skm_price_parse_market_chart(mixed $json, int $now, int $spanMs): array {
    $prices = skm_price_prop($json, 'prices');
    if (!is_array($prices)) throw new RuntimeException('invalid');
    $byTime = [];
    foreach (array_slice($prices, -SKM_PRICE_MAX_POINTS * 2) as $row) {
        if (!is_array($row)) continue;
        $t = $row[0] ?? null;
        $p = $row[1] ?? null;
        if (!skm_price_is_number($t) || !skm_price_is_number($p)) continue;
        if ($t <= 0 || $p <= 0) continue;
        if ($t > $now + SKM_PRICE_DAY_MS) continue;
        $t = skm_price_num($t);
        // Schluessel wie ein Map-Schluessel in Node: gleiche Zahl, gleicher Eintrag (der spaetere Wert gewinnt)
        $key = is_int($t) ? (string)$t : sprintf('%.17g', $t);
        $byTime[$key] = [$t, skm_price_num($p)];
    }
    if (!$byTime) throw new RuntimeException('empty');
    $rows = array_values($byTime);
    $maxT = max(array_map(fn($r) => $r[0], $rows));
    $rows = array_values(array_filter($rows, fn($r) => $r[0] >= $maxT - $spanMs - SKM_PRICE_DAY_MS));
    usort($rows, fn($a, $b) => $a[0] <=> $b[0]);
    return array_slice($rows, -SKM_PRICE_MAX_POINTS);
}

function skm_price_month_key(int $now): string {
    return gmdate('Y-m', intdiv($now, 1000));
}

/**
 * Zaehler einer Art im laufenden Monat (UTC); ein anderer Monat, kaputter Zustand oder das fruehere Format mit nur
 * einem Zaehler (count) gilt als 0.
 */
function skm_price_budget_count(mixed $state, string $kind, int $now): int {
    if (!is_array($state) || ($state['month'] ?? null) !== skm_price_month_key($now)) return 0;
    $n = $state[$kind] ?? null;
    return is_int($n) && $n >= 0 ? $n : 0;
}

/** Darf CoinGecko fuer diese Art noch gefragt werden? change bis 4'600, history bis 4'400 im Monat (Review XP-1). */
function skm_price_budget_allows(mixed $state, string $kind, int $now): bool {
    $limit = $kind === 'change' ? SKM_PRICE_BUDGET_CHANGE_LIMIT : SKM_PRICE_BUDGET_HISTORY_LIMIT;
    return skm_price_budget_count($state, $kind, $now) < $limit;
}

/** Neuer Zustand nach einem Abruf dieser Art: ['month', 'change', 'history'], gezaehlt wird nur die eigene Art. */
function skm_price_budget_spend(mixed $state, string $kind, int $now): array {
    $next = ['month' => skm_price_month_key($now)];
    foreach (SKM_PRICE_BUDGET_KINDS as $k) $next[$k] = skm_price_budget_count($state, $k, $now) + ($k === $kind ? 1 : 0);
    return $next;
}

/** Wartezeit nach n Fehlern in Folge: 2, 4, 8 ... Minuten, hoechstens 15. */
function skm_price_backoff_ms(mixed $failCount): int {
    $n = max(1, is_int($failCount) ? $failCount : 1);
    return (int)min(SKM_PRICE_BACKOFF_BASE_MS * (2 ** min($n, 20)), SKM_PRICE_MAX_BACKOFF_MS);
}

/** Gueltige Sperre bis retryAt oder 0; eine Sperre weiter als der laengste Backoff in der Zukunft gilt nicht. */
function skm_price_active_retry_at(mixed $state, int $now): int {
    $r = is_array($state) && is_int($state['retryAt'] ?? null) ? $state['retryAt'] : 0;
    if ($r <= 0 || $now >= $r || $r - $now > SKM_PRICE_MAX_BACKOFF_MS) return 0;
    return $r;
}

/** Abfrage des Verlaufs: ['currency' => .., 'source' => ..] nur aus den festen Listen, sonst null. */
function skm_price_parse_history_query(mixed $query): ?array {
    $q = is_array($query) ? $query : [];
    $currency = array_key_exists('currency', $q) ? $q['currency'] : null;
    $source = array_key_exists('source', $q) ? $q['source'] : null;
    if (!is_string($currency) || !is_string($source)) return null;
    if (!in_array($currency, SKM_PRICE_CURRENCIES, true)) return null;
    if (!in_array($source, array_map('strval', array_keys(SKM_PRICE_HISTORY_SOURCES)), true)) return null;
    return ['currency' => $currency, 'source' => $source];
}

/**
 * Rohe Abfrage wie der Query-Parser von Express: ein mehrfach angegebener Schluessel wird eine Liste (und damit
 * ungueltig), statt dass wie in $_GET der letzte Wert gewinnt.
 */
function skm_price_query_from_string(string $queryString): array {
    $out = [];
    foreach (explode('&', $queryString) as $pair) {
        if ($pair === '') continue;
        $parts = explode('=', $pair, 2);
        $key = urldecode($parts[0]);
        if ($key === '') continue;
        $value = urldecode($parts[1] ?? '');
        if (!array_key_exists($key, $out)) {
            $out[$key] = $value;
        } elseif (is_array($out[$key])) {
            $out[$key][] = $value;
        } else {
            $out[$key] = [$out[$key], $value];
        }
    }
    return $out;
}

function skm_price_coinbase_url(string $coin): string {
    return 'https://api.coinbase.com/v2/exchange-rates?currency=' . SKM_PRICE_COINS[$coin]['coinbase'];
}

function skm_price_coingecko_change_url(): string {
    $ids = implode(',', array_map(fn($c) => $c['gecko'], SKM_PRICE_COINS));
    return 'https://api.coingecko.com/api/v3/simple/price?ids=' . $ids . '&vs_currencies='
        . implode(',', SKM_PRICE_CURRENCIES) . '&include_24hr_change=true';
}

function skm_price_coingecko_history_url(string $currency, string $source): string {
    $src = SKM_PRICE_HISTORY_SOURCES[$source];
    $params = ['vs_currency' => $currency, 'days' => $src['days']];
    if ($src['interval'] !== null) $params['interval'] = $src['interval'];
    return 'https://api.coingecko.com/api/v3/coins/stellar/market_chart?' . http_build_query($params);
}

/** Header eines Abrufs: der Demo-Key nur, wenn das Ziel api.coingecko.com ist. */
function skm_price_request_headers(string $url, string $apiKey): array {
    $headers = ['Accept: application/json'];
    $host = strtolower((string)parse_url($url, PHP_URL_HOST));
    if ($apiKey !== '' && $host === SKM_PRICE_GECKO_HOST) $headers[] = 'x-cg-demo-api-key: ' . $apiKey;
    return $headers;
}

/**
 * WRITEFUNCTION fuer curl: sammelt den Body und bricht ab (Rueckgabe 0), sobald er SKM_PRICE_MAX_RESPONSE_BYTES
 * ueberschreiten wuerde; dann ist $tooLarge true.
 */
function skm_price_curl_writer(string &$body, bool &$tooLarge): Closure {
    return function ($ch, string $chunk) use (&$body, &$tooLarge): int {
        if (strlen($body) + strlen($chunk) > SKM_PRICE_MAX_RESPONSE_BYTES) {
            $tooLarge = true;
            return 0; // bricht den Abruf ab
        }
        $body .= $chunk;
        return strlen($chunk);
    };
}

/**
 * curl-Optionen eines Abrufs: keine Weiterleitung, nur https, Zeitlimit $timeoutMs (hoechstens 10 s, auch fuer den
 * Verbindungsaufbau), Groessengrenze ueber $writer.
 */
function skm_price_curl_options(string $url, array $headers, Closure $writer, int $timeoutMs = SKM_PRICE_FETCH_TIMEOUT_MS): array {
    $timeoutMs = max(1, min(SKM_PRICE_FETCH_TIMEOUT_MS, $timeoutMs));
    return [
        CURLOPT_URL => $url,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
        CURLOPT_REDIR_PROTOCOLS => CURLPROTO_HTTPS,
        CURLOPT_CONNECTTIMEOUT_MS => $timeoutMs,
        CURLOPT_TIMEOUT_MS => $timeoutMs,
        CURLOPT_NOSIGNAL => true,
        CURLOPT_HTTPHEADER => array_merge($headers, ['User-Agent: Stellar-Konto-Manager/1.0']),
        CURLOPT_WRITEFUNCTION => $writer,
    ];
}

/**
 * Abruf ueber curl: nur https an die festen Hosts, keine Weiterleitung, Zeitlimit $timeoutMs (hoechstens 10 s), Antwort
 * hoechstens 512 KB (Abbruch im WRITEFUNCTION). Rueckgabe ['status' => int, 'body' => string]; wirft bei Netzfehlern.
 */
function skm_price_curl_fetch(string $url, array $headers, int $timeoutMs = SKM_PRICE_FETCH_TIMEOUT_MS): array {
    $parts = parse_url($url);
    if (!is_array($parts) || strtolower((string)($parts['scheme'] ?? '')) !== 'https'
        || !in_array(strtolower((string)($parts['host'] ?? '')), SKM_PRICE_ALLOWED_HOSTS, true)) {
        throw new RuntimeException('blocked_url');
    }
    if (!function_exists('curl_init')) throw new RuntimeException('curl_missing');
    $ch = curl_init();
    if ($ch === false) throw new RuntimeException('curl_init_failed');
    $body = '';
    $tooLarge = false;
    curl_setopt_array($ch, skm_price_curl_options($url, $headers, skm_price_curl_writer($body, $tooLarge), $timeoutMs));
    $ok = curl_exec($ch);
    $status = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    $errno = curl_errno($ch);
    curl_close($ch);
    if ($tooLarge) throw new RuntimeException('too_large');
    if ($ok === false) throw new RuntimeException($errno === CURLE_OPERATION_TIMEDOUT ? 'timeout' : 'connection_error');
    return ['status' => $status, 'body' => $body];
}

/**
 * Zeitlimit des naechsten Abrufs: min(10 s, Rest der Frist in $ctx['deadline']); ohne Frist 10 s. 0 heisst: die Frist
 * ist um, nicht mehr abrufen.
 */
function skm_price_fetch_timeout_ms(array $ctx): int {
    $deadline = $ctx['deadline'] ?? null;
    if (!is_int($deadline)) return SKM_PRICE_FETCH_TIMEOUT_MS;
    return max(0, min(SKM_PRICE_FETCH_TIMEOUT_MS, $deadline - skm_price_now($ctx)));
}

/**
 * Holt JSON ueber $ctx['fetch'] mit dem Zeitlimit aus skm_price_fetch_timeout_ms, prueft Status und Groesse, decodiert
 * mit Objekten; wirft bei jedem Fehler, auch wenn die Frist der Anfrage schon um ist ('deadline', ohne Abruf).
 */
function skm_price_fetch_json(array $ctx, string $url): mixed {
    $timeoutMs = skm_price_fetch_timeout_ms($ctx);
    if ($timeoutMs <= 0) throw new RuntimeException('deadline');
    $res = ($ctx['fetch'])($url, skm_price_request_headers($url, $ctx['apiKey']), $timeoutMs);
    $status = is_array($res) && is_int($res['status'] ?? null) ? $res['status'] : 0;
    if ($status < 200 || $status > 299) throw new RuntimeException('http ' . $status);
    $body = is_string($res['body'] ?? null) ? $res['body'] : '';
    if (strlen($body) > SKM_PRICE_MAX_RESPONSE_BYTES) throw new RuntimeException('too_large');
    // Ohne JSON_BIGINT_AS_STRING: eine zu grosse Ganzzahl wird float wie Number in Node (Zeitstempel in ms passen in int)
    try {
        return json_decode($body, false, 512, JSON_THROW_ON_ERROR);
    } catch (JsonException) {
        throw new RuntimeException('invalid_json');
    }
}

// --- Zustand in Dateien ---

/** Pfade der Zustandsdateien, je per Env ueberschreibbar (Tests). */
function skm_price_default_paths(): array {
    $path = function (string $env, string $file): string {
        $override = getenv($env);
        return $override !== false && $override !== '' ? $override : __DIR__ . '/data/' . $file;
    };
    return [
        'rates' => $path('XLM_PRICE_RATES_PATH', 'xlm_price_rates.json'),
        'change' => $path('XLM_PRICE_CHANGE_PATH', 'xlm_price_change.json'),
        'history' => $path('XLM_PRICE_HISTORY_PATH', 'xlm_price_history.json'),
        'budget' => $path('XLM_PRICE_BUDGET_PATH', 'xlm_price_budget.json'),
        'backoff' => $path('XLM_PRICE_BACKOFF_PATH', 'xlm_price_backoff.json'),
    ];
}

/** COINGECKO_DEMO_API_KEY aus api/_config.php; fehlende oder ungueltige Datei: kein Key. */
function skm_price_config_api_key(string $configPath): string {
    if (!is_file($configPath)) return '';
    /** @noinspection PhpIncludeInspection */
    $cfg = require $configPath;
    $key = is_array($cfg) ? ($cfg['COINGECKO_DEMO_API_KEY'] ?? '') : '';
    return is_string($key) ? trim($key) : '';
}

/**
 * Kontext des Dienstes. $opts: paths, now (callable: int ms), fetch (callable: (url, headers, timeoutMs) =>
 * [status, body]), apiKey, log (callable mit den Teilen einer Logzeile). Ohne Angabe: Dateien unter api/data, Uhr, curl, error_log.
 */
function skm_price_context(array $opts = []): array {
    return [
        'paths' => ($opts['paths'] ?? []) + skm_price_default_paths(),
        'now' => $opts['now'] ?? fn(): int => (int)floor(microtime(true) * 1000),
        'fetch' => $opts['fetch'] ?? 'skm_price_curl_fetch',
        'apiKey' => is_string($opts['apiKey'] ?? null) ? trim($opts['apiKey']) : '',
        'log' => $opts['log'] ?? function (string ...$parts): void { error_log(implode(' ', $parts)); },
    ];
}

function skm_price_now(array $ctx): int {
    return (int)($ctx['now'])();
}

/** Liest eine Zustandsdatei ohne Lock (Schreiben ist atomar); fehlt sie oder ist sie unlesbar: null. */
function skm_price_read_file(string $path): ?array {
    $raw = @file_get_contents($path);
    if (!is_string($raw) || $raw === '') return null;
    $data = json_decode($raw, true);
    return is_array($data) ? $data : null;
}

/**
 * Liest, aendert und schreibt eine Zustandsdatei unter flock (blockierend, kurz), atomar ueber temp + rename.
 * $fn bekommt den alten Stand (oder null) und gibt den neuen zurueck, null heisst nichts schreiben.
 * Rueckgabe: der geschriebene Stand, oder null, wenn nichts geschrieben wurde oder werden konnte.
 */
function skm_price_update_file(string $path, callable $fn): ?array {
    $dir = dirname($path);
    if (!is_dir($dir)) @mkdir($dir, 0775, true);
    $lock = @fopen($path . '.lock', 'c');
    if ($lock === false) return null;
    try {
        if (!flock($lock, LOCK_EX)) return null;
        $next = $fn(skm_price_read_file($path));
        if (!is_array($next)) return null;
        $json = json_encode($next);
        if ($json === false) return null;
        $tmp = $path . '.tmp.' . bin2hex(random_bytes(6));
        if (@file_put_contents($tmp, $json) !== strlen($json) || !@rename($tmp, $path)) {
            @unlink($tmp);
            return null;
        }
        return $next;
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

/** Ein Stand { at, values|prices } mit ganzzahligem at, sonst null. */
function skm_price_entry(mixed $entry, string $field): ?array {
    if (!is_array($entry) || !is_int($entry['at'] ?? null) || !is_array($entry[$field] ?? null)) return null;
    return $entry;
}

/** Gelesene Kurse eines Coins nur mit Zahlen > 0 je bekannter Waehrung; sonst null (wie kein Stand). */
function skm_price_stored_rates(mixed $entry): ?array {
    $entry = skm_price_entry($entry, 'values');
    if (!$entry) return null;
    $values = [];
    foreach (SKM_PRICE_CURRENCIES as $cur) {
        $v = $entry['values'][$cur] ?? null;
        if (skm_price_is_number($v) && $v > 0) $values[$cur] = $v;
    }
    return $values ? ['at' => $entry['at'], 'values' => $values] : null;
}

function skm_price_stored_change(mixed $entry): ?array {
    $entry = skm_price_entry($entry, 'values');
    if (!$entry) return null;
    $out = [];
    foreach (array_keys(SKM_PRICE_COINS) as $coin) {
        $raw = $entry['values'][$coin] ?? null;
        if (!is_array($raw)) continue;
        $values = [];
        foreach (SKM_PRICE_CURRENCIES as $cur) {
            $v = $raw[$cur] ?? null;
            if (skm_price_is_number($v) && $v > SKM_PRICE_CHANGE_MIN_EXCLUSIVE && $v <= SKM_PRICE_CHANGE_MAX) $values[$cur] = $v;
        }
        if ($values) $out[$coin] = $values;
    }
    return isset($out['xlm']) ? ['at' => $entry['at'], 'values' => $out] : null;
}

function skm_price_stored_history(mixed $entry): ?array {
    $entry = skm_price_entry($entry, 'prices');
    if (!$entry || !$entry['prices'] || count($entry['prices']) > SKM_PRICE_MAX_POINTS) return null;
    foreach ($entry['prices'] as $row) {
        if (!is_array($row) || count($row) !== 2 || !skm_price_is_number($row[0] ?? null) || !skm_price_is_number($row[1] ?? null)) return null;
    }
    return ['at' => $entry['at'], 'prices' => array_values($entry['prices'])];
}

function skm_price_read_rates(array $ctx): array {
    $data = skm_price_read_file($ctx['paths']['rates']) ?? [];
    return ['xlm' => skm_price_stored_rates($data['xlm'] ?? null), 'xrp' => skm_price_stored_rates($data['xrp'] ?? null)];
}

function skm_price_read_change(array $ctx): ?array {
    return skm_price_stored_change(skm_price_read_file($ctx['paths']['change']));
}

function skm_price_history_key(string $currency, string $source): string {
    return $currency . '|' . $source;
}

function skm_price_read_history(array $ctx, string $currency, string $source): ?array {
    $data = skm_price_read_file($ctx['paths']['history']) ?? [];
    return skm_price_stored_history($data[skm_price_history_key($currency, $source)] ?? null);
}

function skm_price_read_backoff(array $ctx, string $source): array {
    $data = skm_price_read_file($ctx['paths']['backoff']) ?? [];
    $b = is_array($data[$source] ?? null) ? $data[$source] : [];
    return [
        'failCount' => is_int($b['failCount'] ?? null) && $b['failCount'] >= 0 ? $b['failCount'] : 0,
        'retryAt' => is_int($b['retryAt'] ?? null) ? $b['retryAt'] : 0,
    ];
}

function skm_price_in_backoff(array $ctx, string $source): bool {
    return skm_price_active_retry_at(skm_price_read_backoff($ctx, $source), skm_price_now($ctx)) > 0;
}

function skm_price_note_failure(array $ctx, string $source): void {
    skm_price_update_file($ctx['paths']['backoff'], function (?array $data) use ($ctx, $source): array {
        $data = $data ?? [];
        $b = is_array($data[$source] ?? null) ? $data[$source] : [];
        $fail = (is_int($b['failCount'] ?? null) && $b['failCount'] >= 0 ? $b['failCount'] : 0) + 1;
        $data[$source] = ['failCount' => $fail, 'retryAt' => skm_price_now($ctx) + skm_price_backoff_ms($fail)];
        return $data;
    });
}

function skm_price_note_success(array $ctx, string $source): void {
    $current = skm_price_read_backoff($ctx, $source);
    if ($current['failCount'] === 0 && $current['retryAt'] === 0) return; // nichts zu schreiben
    skm_price_update_file($ctx['paths']['backoff'], function (?array $data) use ($source): array {
        $data = $data ?? [];
        $data[$source] = ['failCount' => 0, 'retryAt' => 0];
        return $data;
    });
}

/**
 * Zaehlt einen CoinGecko-Abruf unter Lock, bevor abgerufen wird. false, wenn das Budget fuer diese Art erschoepft ist
 * oder der Zaehler nicht geschrieben werden kann (dann wird nicht abgerufen).
 */
function skm_price_budget_try_spend(array $ctx, string $kind): bool {
    $allowed = false;
    $written = skm_price_update_file($ctx['paths']['budget'], function (?array $state) use ($ctx, $kind, &$allowed): ?array {
        $now = skm_price_now($ctx);
        if (!skm_price_budget_allows($state, $kind, $now)) return null;
        $allowed = true;
        return skm_price_budget_spend($state, $kind, $now);
    });
    return $allowed && $written !== null;
}

function skm_price_budget_state(array $ctx): ?array {
    return skm_price_read_file($ctx['paths']['budget']);
}

function skm_price_reason(Throwable $e): string {
    return substr($e->getMessage() !== '' ? $e->getMessage() : 'unknown', 0, 80);
}

/**
 * Ein Abruf je Quelle ueber alle Prozesse: nicht blockierender flock auf $lockPath. Wer ihn nicht bekommt, ruft nicht ab
 * und wartet nicht (Rueckgabe false). $still prueft unter dem Lock, ob der Abruf noch noetig ist.
 */
function skm_price_with_fetch_lock(string $lockPath, callable $still, callable $run): bool {
    $dir = dirname($lockPath);
    if (!is_dir($dir)) @mkdir($dir, 0775, true);
    $lock = @fopen($lockPath, 'c');
    if ($lock === false) return false;
    try {
        if (!flock($lock, LOCK_EX | LOCK_NB)) return false;
        try {
            if (!$still()) return false;
            $run();
            return true;
        } finally {
            flock($lock, LOCK_UN);
        }
    } finally {
        fclose($lock);
    }
}

function skm_price_stale(?array $entry, int $ttl, int $now): bool {
    return $entry === null || $now - $entry['at'] >= $ttl || $entry['at'] > $now;
}

function skm_price_usable(?array $entry, int $now): ?array {
    if ($entry === null) return null;
    if ($entry['at'] > $now || $now - $entry['at'] > SKM_PRICE_MAX_SERVED_AGE_MS) return null;
    return $entry;
}

function skm_price_refresh_rates(array $ctx): void {
    $ok = [];
    $xlmOk = false;
    foreach (array_keys(SKM_PRICE_COINS) as $coin) {
        try {
            $values = skm_price_parse_coinbase_rates(skm_price_fetch_json($ctx, skm_price_coinbase_url($coin)), $coin);
            if ($values === null) throw new RuntimeException('invalid');
            $ok[$coin] = $values;
            if ($coin === 'xlm') $xlmOk = true;
        } catch (Throwable $e) {
            ($ctx['log'])('xlmPrice.fetch.failed', 'coinbase', $coin, skm_price_reason($e));
        }
    }
    if ($ok) {
        $at = skm_price_now($ctx);
        skm_price_update_file($ctx['paths']['rates'], function (?array $data) use ($ok, $at): array {
            $data = $data ?? [];
            foreach ($ok as $coin => $values) $data[$coin] = ['at' => $at, 'values' => $values];
            return $data;
        });
    }
    // XLM entscheidet ueber den Backoff; ein Fehler nur bei XRP sperrt XLM nicht
    if ($xlmOk) skm_price_note_success($ctx, 'coinbase');
    else skm_price_note_failure($ctx, 'coinbase');
}

function skm_price_refresh_change(array $ctx): void {
    if (!skm_price_budget_try_spend($ctx, 'change')) return;
    try {
        $values = skm_price_parse_coingecko_change(skm_price_fetch_json($ctx, skm_price_coingecko_change_url()));
        if ($values === null) throw new RuntimeException('invalid');
        $at = skm_price_now($ctx);
        skm_price_update_file($ctx['paths']['change'], fn(?array $old): array => ['at' => $at, 'values' => $values]);
        skm_price_note_success($ctx, 'coingecko');
    } catch (Throwable $e) {
        ($ctx['log'])('xlmPrice.fetch.failed', 'coingecko', 'change', skm_price_reason($e));
        skm_price_note_failure($ctx, 'coingecko');
    }
}

function skm_price_refresh_history(array $ctx, string $currency, string $source): void {
    if (!skm_price_budget_try_spend($ctx, 'history')) return;
    try {
        $json = skm_price_fetch_json($ctx, skm_price_coingecko_history_url($currency, $source));
        $prices = skm_price_parse_market_chart($json, skm_price_now($ctx), SKM_PRICE_HISTORY_SOURCES[$source]['spanMs']);
        $at = skm_price_now($ctx);
        $key = skm_price_history_key($currency, $source);
        skm_price_update_file($ctx['paths']['history'], function (?array $data) use ($key, $at, $prices): array {
            $data = $data ?? [];
            $data[$key] = ['at' => $at, 'prices' => $prices];
            return $data;
        });
        skm_price_note_success($ctx, 'coingecko');
    } catch (Throwable $e) {
        // Eine unlesbare oder leere Antwort zaehlt auch in den Backoff, damit eine kaputte Quelle nicht jede Minute das
        // Budget verbraucht.
        ($ctx['log'])('xlmPrice.fetch.failed', 'coingecko', "history {$currency} {$source}", skm_price_reason($e));
        skm_price_note_failure($ctx, 'coingecko');
    }
}

function skm_price_retry_after_seconds(array $ctx, string $source): int {
    $now = skm_price_now($ctx);
    $r = skm_price_active_retry_at(skm_price_read_backoff($ctx, $source), $now);
    return $r ? max(1, (int)ceil(($r - $now) / 1000)) : 5;
}

/**
 * Antwort fuer GET /api/price/xlm: ['status', 'body', 'retryAfter'?]. Wirft nicht. Frist fuer die ganze Anfrage 12 s
 * (Review XP-4): die Veraenderung nur, wenn der Kurs hoechstens 2 s gebraucht hat.
 */
function skm_price_get(array $ctx): array {
    $start = skm_price_now($ctx);
    $ctx['deadline'] = $start + SKM_PRICE_REQUEST_DEADLINE_MS;
    $paths = $ctx['paths'];
    $ratesDue = function () use ($ctx): bool {
        return skm_price_stale(skm_price_read_rates($ctx)['xlm'], SKM_PRICE_RATES_TTL_MS, skm_price_now($ctx))
            && !skm_price_in_backoff($ctx, 'coinbase');
    };
    if ($ratesDue()) {
        skm_price_with_fetch_lock($paths['rates'] . '.fetch.lock', $ratesDue, fn() => skm_price_refresh_rates($ctx));
    }
    $changeDue = function () use ($ctx): bool {
        $now = skm_price_now($ctx);
        return skm_price_stale(skm_price_read_change($ctx), SKM_PRICE_CHANGE_TTL_MS, $now)
            && !skm_price_in_backoff($ctx, 'coingecko')
            && skm_price_budget_allows(skm_price_budget_state($ctx), 'change', $now);
    };
    if (skm_price_now($ctx) - $start <= SKM_PRICE_CHANGE_SKIP_AFTER_MS && $changeDue()) {
        skm_price_with_fetch_lock($paths['change'] . '.fetch.lock', $changeDue, fn() => skm_price_refresh_change($ctx));
    }
    $now = skm_price_now($ctx);
    $rates = skm_price_read_rates($ctx);
    $xlm = skm_price_usable($rates['xlm'], $now);
    if ($xlm === null) {
        return ['status' => 503, 'body' => ['ok' => false, 'error' => 'price_unavailable'], 'retryAfter' => skm_price_retry_after_seconds($ctx, 'coinbase')];
    }
    $xrp = skm_price_usable($rates['xrp'], $now);
    $change = skm_price_usable(skm_price_read_change($ctx), $now);
    $outRates = ['xlm' => ['at' => $xlm['at'], 'values' => $xlm['values']]];
    if ($xrp !== null) $outRates['xrp'] = ['at' => $xrp['at'], 'values' => $xrp['values']];
    return [
        'status' => 200,
        'body' => [
            'ok' => true,
            'rates' => $outRates,
            'change' => $change !== null ? ['at' => $change['at'], 'values' => $change['values']] : null,
        ],
    ];
}

/**
 * Antwort fuer GET /api/price/xlm/history. $query wie skm_price_query_from_string sie liefert. Wirft nicht. Frist wie
 * beim Kurs 12 s (ein Abruf, also hoechstens 10 s).
 */
function skm_price_get_history(array $ctx, mixed $query): array {
    $ctx['deadline'] = skm_price_now($ctx) + SKM_PRICE_REQUEST_DEADLINE_MS;
    $req = skm_price_parse_history_query($query);
    if ($req === null) return ['status' => 400, 'body' => ['ok' => false, 'error' => 'invalid_request']];
    [$currency, $source] = [$req['currency'], $req['source']];
    $due = function () use ($ctx, $currency, $source): bool {
        $now = skm_price_now($ctx);
        return skm_price_stale(skm_price_read_history($ctx, $currency, $source), SKM_PRICE_HISTORY_TTL_MS[$source], $now)
            && !skm_price_in_backoff($ctx, 'coingecko')
            && skm_price_budget_allows(skm_price_budget_state($ctx), 'history', $now);
    };
    if ($due()) {
        $lockPath = $ctx['paths']['history'] . ".{$currency}.{$source}.fetch.lock";
        skm_price_with_fetch_lock($lockPath, $due, fn() => skm_price_refresh_history($ctx, $currency, $source));
    }
    $hit = skm_price_usable(skm_price_read_history($ctx, $currency, $source), skm_price_now($ctx));
    if ($hit === null) {
        return ['status' => 503, 'body' => ['ok' => false, 'error' => 'history_unavailable'], 'retryAfter' => skm_price_retry_after_seconds($ctx, 'coingecko')];
    }
    return ['status' => 200, 'body' => ['ok' => true, 'at' => $hit['at'], 'prices' => $hit['prices']]];
}

/** Schwaches ETag ueber den Body (wie Express). */
function skm_price_etag(string $body): string {
    return 'W/"' . strlen($body) . '-' . rtrim(base64_encode(sha1($body, true)), '=') . '"';
}

/**
 * Ist die Antwort beim Client noch frisch? If-None-Match mit passendem ETag (schwacher Vergleich, "*" passt immer),
 * aber nicht bei Cache-Control: no-cache in der Anfrage (wie req.fresh in Express). Ein von mod_deflate angehaengtes
 * "-gzip" zaehlt nicht.
 */
function skm_price_request_fresh(string $etag, ?string $ifNoneMatch, ?string $cacheControl): bool {
    if ($ifNoneMatch === null || trim($ifNoneMatch) === '') return false;
    if ($cacheControl !== null && preg_match('/(?:^|,)\s*no-cache\s*(?:,|$)/i', $cacheControl)) return false;
    if (trim($ifNoneMatch) === '*') return true;
    $norm = fn(string $tag): string => preg_replace('/-gzip"$/', '"', preg_replace('#^W/#', '', trim($tag)));
    foreach (explode(',', $ifNoneMatch) as $tag) {
        if ($norm($tag) === $norm($etag)) return true;
    }
    return false;
}
