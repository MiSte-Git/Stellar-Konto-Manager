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
// (temp + rename) unter flock, Warten am flock hoechstens bis zur Frist der Anfrage (Review XC-12), Lesen ohne Lock.
// Scheitert das Speichern, bleibt der alte Stand und die Quelle geht in den Backoff (Review XC-11). Keine Angaben zu
// Anfragen von Nutzern im Zustand oder im Log.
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

const SKM_PRICE_MONTH_RE = '/^[0-9]{4}-(0[1-9]|1[0-2])$/D';

function skm_price_budget_limit(string $kind): int {
    return $kind === 'change' ? SKM_PRICE_BUDGET_CHANGE_LIMIT : SKM_PRICE_BUDGET_HISTORY_LIMIT;
}

// Groesste sichere Ganzzahl in JavaScript (Number.MAX_SAFE_INTEGER), Schranke der Budgetzaehler (Review XC2-8)
const SKM_PRICE_MAX_SAFE_INT = 9007199254740991;

/**
 * Zaehlerwert: ganze Zahl von 0 bis 2^53-1, als int oder ganzzahliger float (5.0), sonst null. Dieselbe Schranke in
 * beiden Zahlenzweigen, wie Number.isSafeInteger in Node (Review XC2-8: 2^53 kommt in PHP als int, 1e20 als float).
 */
function skm_price_budget_counter(mixed $v): ?int {
    if (is_int($v)) return $v >= 0 && $v <= SKM_PRICE_MAX_SAFE_INT ? $v : null;
    if (is_float($v) && is_finite($v) && floor($v) === $v && $v >= 0 && $v <= SKM_PRICE_MAX_SAFE_INT) return (int)$v;
    return null;
}

/**
 * Ist ein vorhandener Budgetzustand unklar (Review XC-13)? Kein Array (auch eine vorhandene, aber unlesbare Datei, siehe
 * skm_price_read_state), Monat nicht YYYY-MM, oder im laufenden Monat fehlt ein Zaehler oder ist ungueltig (auch das
 * fruehere Format mit nur count). null (Erststart) und ein gueltiger anderer Monat sind klar.
 */
function skm_price_budget_unclear(mixed $state, int $now): bool {
    if ($state === null) return false;
    if (!is_array($state) || !is_string($state['month'] ?? null) || !preg_match(SKM_PRICE_MONTH_RE, $state['month'])) return true;
    if ($state['month'] !== skm_price_month_key($now)) return false;
    foreach (SKM_PRICE_BUDGET_KINDS as $k) {
        if (skm_price_budget_counter($state[$k] ?? null) === null) return true;
    }
    return false;
}

/**
 * Zaehler einer Art im laufenden Monat (UTC). Kein Zustand (null, Erststart): 0. Ein gueltiger Zustand eines anderen
 * Monats: 0 (neuer Monat). Ein vorhandener, aber unklarer Zustand gilt als erschoepft: CoinGecko pausiert bis
 * Monatsende, statt mit einem verlorenen Zaehler neu zu beginnen (Review XC-13, wie budgetCount in Node).
 */
function skm_price_budget_count(mixed $state, string $kind, int $now): int {
    if ($state === null) return 0;
    if (skm_price_budget_unclear($state, $now)) return skm_price_budget_limit($kind);
    if ($state['month'] !== skm_price_month_key($now)) return 0;
    return (int)skm_price_budget_counter($state[$kind]);
}

/**
 * Zustand fuer die weitere Arbeit (Review XC2-7, wie budgetNormalize in Node): Ein unklarer Zustand wird als
 * erschoepfter laufender Monat festgehalten, damit die Pause zum Monatswechsel endet. Erststart (null) und klare
 * Zustaende bleiben, wie sie sind.
 */
function skm_price_budget_normalize(mixed $state, int $now): mixed {
    if (!skm_price_budget_unclear($state, $now)) return $state;
    return [
        'month' => skm_price_month_key($now),
        'change' => SKM_PRICE_BUDGET_CHANGE_LIMIT,
        'history' => SKM_PRICE_BUDGET_HISTORY_LIMIT,
    ];
}

/** Darf CoinGecko fuer diese Art noch gefragt werden? change bis 4'600, history bis 4'400 im Monat (Review XP-1). */
function skm_price_budget_allows(mixed $state, string $kind, int $now): bool {
    return skm_price_budget_count($state, $kind, $now) < skm_price_budget_limit($kind);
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

/**
 * Abfrage des Verlaufs: ['currency' => .., 'source' => ..] nur aus den festen Listen, sonst null. Weitere Parameter sind
 * ungueltig (Review XC-16), damit ein falsch benannter Parameter auffaellt statt still ignoriert zu werden.
 */
function skm_price_parse_history_query(mixed $query): ?array {
    $q = is_array($query) ? $query : [];
    foreach (array_keys($q) as $k) {
        if ($k !== 'currency' && $k !== 'source') return null;
    }
    $currency = array_key_exists('currency', $q) ? $q['currency'] : null;
    $source = array_key_exists('source', $q) ? $q['source'] : null;
    if (!is_string($currency) || !is_string($source)) return null;
    if (!in_array($currency, SKM_PRICE_CURRENCIES, true)) return null;
    if (!in_array($source, array_map('strval', array_keys(SKM_PRICE_HISTORY_SOURCES)), true)) return null;
    return ['currency' => $currency, 'source' => $source];
}

/** Abfrage des Kurses: keine Parameter (Review XC-16, wie priceQueryValid in Node). */
function skm_price_query_valid(array $query): bool {
    return $query === [];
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

/**
 * Rohe Query der Anfrage (ohne ?, Review XC2-11, wie rawQueryValid in Node): PHP verwirft Paare ohne Namen wie =1 oder
 * []=1 still aus $_GET. Jedes nichtleere Segment braucht einen erlaubten Namen (vor dem ersten =, urldecodiert), jeder
 * Name hoechstens einmal. $kind: price (keine Namen) oder history (currency, source). Leere Segmente zaehlen nicht.
 */
function skm_price_raw_query_valid(string $raw, string $kind): bool {
    $allowed = $kind === 'history' ? ['currency', 'source'] : [];
    $seen = [];
    foreach (explode('&', $raw) as $seg) {
        if ($seg === '') continue;
        $name = urldecode(explode('=', $seg, 2)[0]);
        if ($name === '' || !in_array($name, $allowed, true) || isset($seen[$name])) return false;
        $seen[$name] = true;
    }
    return true;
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
 * ist um, nicht mehr abrufen. $now: schon gemessene Zeit (Review XC3-7), sonst liest die Funktion die Uhr selbst.
 */
function skm_price_fetch_timeout_ms(array $ctx, ?int $now = null): int {
    $deadline = $ctx['deadline'] ?? null;
    if (!is_int($deadline)) return SKM_PRICE_FETCH_TIMEOUT_MS;
    return max(0, min(SKM_PRICE_FETCH_TIMEOUT_MS, $deadline - ($now ?? skm_price_now($ctx))));
}

// Grund, wenn die Frist der Anfrage vor dem Netzversuch um ist: kein Anbieterfehler, kein Backoff (Review XC2-6)
const SKM_PRICE_DEADLINE_REASON = 'deadline';

/** Ist der Fehler der lokale Fristablauf vor dem Netzversuch (kein Anbieterfehler, Review XC2-6)? */
function skm_price_is_local_deadline(Throwable $e): bool {
    return $e instanceof RuntimeException && $e->getMessage() === SKM_PRICE_DEADLINE_REASON;
}

/**
 * Holt JSON ueber $ctx['fetch'] mit dem Zeitlimit aus skm_price_fetch_timeout_ms, prueft Status und Groesse, decodiert
 * mit Objekten; wirft bei jedem Fehler, auch wenn die Frist der Anfrage schon um ist ('deadline', ohne Abruf).
 */
function skm_price_fetch_json(array $ctx, string $url): mixed {
    $timeoutMs = skm_price_fetch_timeout_ms($ctx);
    if ($timeoutMs <= 0) throw new RuntimeException(SKM_PRICE_DEADLINE_REASON);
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

/** Stand einer vorhandenen, aber unlesbaren Zustandsdatei (leer, unlesbar, kein JSON-Array; Review XC-13). */
const SKM_PRICE_STATE_UNREADABLE = 'unreadable';
// Pause zwischen zwei Versuchen am Dateilock, solange die Frist laeuft (Review XC-12)
const SKM_PRICE_LOCK_RETRY_US = 10 * 1000;

/**
 * Liest eine Zustandsdatei ohne Lock (Schreiben ist atomar). Fehlt sie: null (Erststart). Ist sie vorhanden, aber leer,
 * unlesbar oder kein JSON-Array: SKM_PRICE_STATE_UNREADABLE, damit der Budgetzaehler einen Lesefehler nicht fuer einen
 * Erststart haelt (Review XC-13). Mit $assoc false bleiben die JSON-Typen erhalten (Objekt als stdClass, Liste als
 * Array; Review XC2-9), gueltig ist dann nur ein JSON-Objekt.
 */
function skm_price_read_state(string $path, bool $assoc = true): mixed {
    clearstatcache(true, $path);
    if (!file_exists($path)) return null;
    $raw = @file_get_contents($path);
    if (!is_string($raw) || $raw === '') return SKM_PRICE_STATE_UNREADABLE;
    $data = json_decode($raw, $assoc);
    if (!$assoc) return $data instanceof stdClass ? $data : SKM_PRICE_STATE_UNREADABLE;
    return is_array($data) ? $data : SKM_PRICE_STATE_UNREADABLE;
}

/** Liest eine Zustandsdatei ohne Lock; fehlt sie oder ist sie unlesbar: null (wie kein Stand). */
function skm_price_read_file(string $path): ?array {
    $state = skm_price_read_state($path);
    return is_array($state) ? $state : null;
}

/** Wie lange eine Zustandsaenderung am Dateilock warten darf: Rest der Frist in $ctx['deadline'], ohne Frist 12 s. */
function skm_price_lock_wait_ms(array $ctx): int {
    $deadline = $ctx['deadline'] ?? null;
    if (!is_int($deadline)) return SKM_PRICE_REQUEST_DEADLINE_MS;
    return max(0, $deadline - skm_price_now($ctx));
}

/**
 * Exklusiver flock ohne blockierendes Warten ueber die Frist hinaus (Review XC-12): LOCK_NB in einer kurzen Schleife,
 * bis der Lock frei ist oder die Frist um ist. Einen Versuch gibt es immer. Die Schleife endet nach der Uhr des
 * Kontexts und zusaetzlich nach der echten Zeit (hrtime), damit eine ersetzte Uhr in Tests sie nicht offen haelt.
 */
function skm_price_lock_until(mixed $handle, array $ctx): bool {
    if (flock($handle, LOCK_EX | LOCK_NB)) return true;
    $waitMs = skm_price_lock_wait_ms($ctx);
    $deadline = $ctx['deadline'] ?? null;
    $start = hrtime(true);
    for (;;) {
        $elapsedMs = (hrtime(true) - $start) / 1e6;
        if ($elapsedMs >= $waitMs) return false;
        if (is_int($deadline) && skm_price_now($ctx) >= $deadline) return false;
        usleep((int)max(1000, min(SKM_PRICE_LOCK_RETRY_US, ($waitMs - $elapsedMs) * 1000)));
        if (flock($handle, LOCK_EX | LOCK_NB)) return true;
    }
}

/**
 * Liest, aendert und schreibt eine Zustandsdatei unter flock, atomar ueber temp + rename. Am Lock wird hoechstens bis
 * zur Frist der Anfrage gewartet (Review XC-12). $fn bekommt den alten Stand wie skm_price_read_state ihn liefert (null,
 * Array bzw. mit $assoc false stdClass, oder SKM_PRICE_STATE_UNREADABLE) und gibt den neuen zurueck, null heisst nichts
 * schreiben. Rueckgabe: der geschriebene Stand, oder null, wenn nichts geschrieben wurde oder werden konnte.
 */
function skm_price_update_file(array $ctx, string $path, callable $fn, bool $assoc = true): array|stdClass|null {
    $dir = dirname($path);
    if (!is_dir($dir)) @mkdir($dir, 0775, true);
    $lock = @fopen($path . '.lock', 'c');
    if ($lock === false) return null;
    try {
        if (!skm_price_lock_until($lock, $ctx)) return null;
        try {
            $next = $fn(skm_price_read_state($path, $assoc));
            if (!is_array($next) && !($next instanceof stdClass)) return null;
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
        }
    } finally {
        fclose($lock);
    }
}

/**
 * Gelesener Zeitpunkt (at) einer Zustandsdatei: ganze Zahl von 1 bis 2^53-1, als int oder ganzzahliger float
 * (1797602400000.0), sonst null; wie Number.isSafeInteger in Node (Review XC3-9). json_encode schreibt einen
 * ganzzahligen float ohne .0 zurueck; gilt er schon beim Lesen, macht das Umschreiben der Datei durch einen anderen
 * Eintrag nichts nachtraeglich gueltig.
 */
function skm_price_stored_at(mixed $v): ?int {
    if (is_float($v)) {
        if (!is_finite($v) || floor($v) !== $v || $v > SKM_PRICE_MAX_SAFE_INT) return null;
        $v = (int)$v;
    }
    return is_int($v) && $v > 0 && $v <= SKM_PRICE_MAX_SAFE_INT ? $v : null;
}

/** Ein Stand { at, values } (Kurs, Veraenderung) mit ganzzahligem at > 0, sonst null; Verlauf siehe skm_price_stored_history. */
function skm_price_entry(mixed $entry, string $field): ?array {
    if (!is_array($entry) || !is_array($entry[$field] ?? null)) return null;
    $at = skm_price_stored_at($entry['at'] ?? null);
    if ($at === null) return null;
    $entry['at'] = $at;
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

/**
 * Gelesener Verlauf mit denselben Regeln wie beim Speichern (Review XC-14): die Punkte laufen erneut durch
 * skm_price_parse_market_chart (nur Zahlen, Zeitpunkt > 0, Preis > 0, hoechstens einen Tag nach jetzt, aufsteigend, je
 * Zeitpunkt ein Wert, Fenster der Quelle). Mehr als 1000 Punkte oder kein gueltiger Punkt: null (wie kein Stand).
 * $entry kommt mit erhaltenen JSON-Typen (Review XC2-9): ein Objekt, prices eine echte Liste; ein Objekt an Stelle der
 * Liste oder einer Zeile gilt wie beim Abruf nicht (keine Umwandlung ueber assoziatives Dekodieren und array_values).
 */
function skm_price_stored_history(mixed $entry, int $now, int $spanMs): ?array {
    if (!($entry instanceof stdClass)) return null;
    // at als int oder ganzzahliger float (Review XC3-9); die Zeitpunkte der Punkte nimmt skm_price_parse_market_chart
    // ohnehin in beiden Darstellungen an
    $at = skm_price_stored_at(skm_price_prop($entry, 'at'));
    $prices = skm_price_prop($entry, 'prices');
    if ($at === null || !is_array($prices) || !array_is_list($prices)) return null;
    if (count($prices) > SKM_PRICE_MAX_POINTS) return null;
    try {
        $prices = skm_price_parse_market_chart((object)['prices' => $prices], $now, $spanMs);
    } catch (RuntimeException) {
        return null;
    }
    return ['at' => $at, 'prices' => $prices];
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
    // Ohne assoziatives Dekodieren, damit Objekt und Liste unterscheidbar bleiben (Review XC2-9)
    $data = skm_price_read_state($ctx['paths']['history'], false);
    return skm_price_stored_history(
        skm_price_prop($data, skm_price_history_key($currency, $source)),
        skm_price_now($ctx),
        SKM_PRICE_HISTORY_SOURCES[$source]['spanMs'],
    );
}

/** Backoff einer Quelle aus einem gelesenen Stand: failCount, retryAt und seq (Zahl der Fehler, Review XC-10). */
function skm_price_backoff_of(mixed $data, string $source): array {
    $b = is_array($data) && is_array($data[$source] ?? null) ? $data[$source] : [];
    return [
        'failCount' => is_int($b['failCount'] ?? null) && $b['failCount'] >= 0 ? $b['failCount'] : 0,
        'retryAt' => is_int($b['retryAt'] ?? null) ? $b['retryAt'] : 0,
        'seq' => is_int($b['seq'] ?? null) && $b['seq'] >= 0 ? $b['seq'] : 0,
    ];
}

function skm_price_read_backoff(array $ctx, string $source): array {
    return skm_price_backoff_of(skm_price_read_file($ctx['paths']['backoff']), $source);
}

function skm_price_in_backoff(array $ctx, string $source): bool {
    return skm_price_active_retry_at(skm_price_read_backoff($ctx, $source), skm_price_now($ctx)) > 0;
}

/** Fehlerstand einer Quelle beim Start eines Abrufs (fuer skm_price_note_success, Review XC-10). */
function skm_price_backoff_seq(array $ctx, string $source): int {
    return skm_price_read_backoff($ctx, $source)['seq'];
}

/** Ein Fehler der Quelle: failCount und seq + 1, Sperre nach skm_price_backoff_ms. */
function skm_price_note_failure(array $ctx, string $source): void {
    skm_price_update_file($ctx, $ctx['paths']['backoff'], function (mixed $data) use ($ctx, $source): array {
        $data = is_array($data) ? $data : [];
        $b = skm_price_backoff_of($data, $source);
        $fail = $b['failCount'] + 1;
        $data[$source] = ['failCount' => $fail, 'retryAt' => skm_price_now($ctx) + skm_price_backoff_ms($fail), 'seq' => $b['seq'] + 1];
        return $data;
    });
}

/**
 * Erfolg eines Abrufs, der beim Fehlerstand $seqAtStart begann. Kam seither ein Fehler derselben Quelle (etwa ein 429
 * beim Verlauf, waehrend dieser Abruf lief), bleibt dessen Backoff (Review XC-10). Vergleich und Schreiben unter
 * demselben Dateilock.
 */
function skm_price_note_success(array $ctx, string $source, int $seqAtStart): void {
    $current = skm_price_read_backoff($ctx, $source);
    if ($current['failCount'] === 0 && $current['retryAt'] === 0) return; // nichts zu schreiben
    skm_price_update_file($ctx, $ctx['paths']['backoff'], function (mixed $data) use ($source, $seqAtStart): ?array {
        $data = is_array($data) ? $data : [];
        $b = skm_price_backoff_of($data, $source);
        if ($b['seq'] !== $seqAtStart) return null;
        $data[$source] = ['failCount' => 0, 'retryAt' => 0, 'seq' => $b['seq']];
        return $data;
    });
}

/**
 * Zaehlt einen CoinGecko-Abruf unter Lock, bevor abgerufen wird. Rueckgabe: ['seq' => Fehlerstand von CoinGecko fuer
 * skm_price_note_success, 'month' => Monat der Buchung fuer skm_price_budget_refund], oder null, dann wird nicht
 * abgerufen. Unter dem Budgetlock zuerst die Backoff-Datei lesen, dann einmal die Uhr: diese eine Zeit gilt fuer Frist,
 * Sperre und Monat (Review XC3-6, XC3-7). So ist jeder gelesene Fehler eines anderen Prozesses aelter als die Zeit der
 * Pruefung, und eine gerade vermerkte 15-Minuten-Sperre erscheint nicht als zu lang. null, wenn
 * - die Frist der Anfrage um ist (Review XC2-6: kein Buchen; ein lokaler Fristablauf ist kein Anbieterfehler, also
 *   auch kein Backoff),
 * - CoinGecko im Backoff ist (Review XC2-5: Sperre und seq aus demselben Stand der Backoff-Datei, gelesen nach dem
 *   Warten am Budgetlock; ein Fehler eines anderen Prozesses waehrend des Wartens zaehlt so mit),
 * - das Budget fuer diese Art erschoepft oder unklar ist,
 * - der Zaehler nicht geschrieben werden kann, auch nach Ablauf der Frist am Lock.
 */
function skm_price_budget_try_spend(array $ctx, string $kind): ?array {
    $out = null;
    $written = skm_price_update_file($ctx, $ctx['paths']['budget'], function (mixed $state) use ($ctx, $kind, &$out): ?array {
        $out = null;
        $backoff = skm_price_read_backoff($ctx, 'coingecko');
        $now = skm_price_now($ctx);
        if (skm_price_fetch_timeout_ms($ctx, $now) <= 0) return null;
        if (skm_price_active_retry_at($backoff, $now) > 0) return null;
        if (!skm_price_budget_allows($state, $kind, $now)) return null;
        $out = ['seq' => $backoff['seq'], 'month' => skm_price_month_key($now)];
        return skm_price_budget_spend($state, $kind, $now);
    });
    return $written !== null ? $out : null;
}

/**
 * Nimmt die eigene, noch ungenutzte Buchung unter Lock zurueck (Review XC3-7): die Frist lief nach der Buchung, aber
 * vor dem ersten Netzversuch ab. Nur dieselbe Art im selben Monat, Zaehler um 1 und nur, wenn er > 0 ist; parallele
 * Buchungen anderer Prozesse bleiben so stehen, ein anderer Monat oder ein unklarer Zustand bleibt unberuehrt. Die
 * Frist ist zu diesem Zeitpunkt schon um, also gibt es einen Versuch am Lock (skm_price_lock_until); ist er belegt oder
 * scheitert das Schreiben, bleibt die Buchung stehen (zaehlt zu viel, nie zu wenig).
 */
function skm_price_budget_refund(array $ctx, string $kind, string $month): void {
    skm_price_update_file($ctx, $ctx['paths']['budget'], function (mixed $state) use ($kind, $month): ?array {
        if (!is_array($state) || ($state['month'] ?? null) !== $month) return null;
        $count = skm_price_budget_counter($state[$kind] ?? null);
        if ($count === null || $count <= 0) return null;
        foreach (SKM_PRICE_BUDGET_KINDS as $k) {
            if (skm_price_budget_counter($state[$k] ?? null) === null) return null;
        }
        $state[$kind] = $count - 1;
        return $state;
    });
}

/** Budgetstand wie skm_price_read_state: null (Erststart), Array oder SKM_PRICE_STATE_UNREADABLE. */
function skm_price_budget_state(array $ctx): mixed {
    return skm_price_read_state($ctx['paths']['budget']);
}

/**
 * Haelt einen unklaren Budgetzustand unter Lock als erschoepften laufenden Monat fest (Review XC2-7), damit die Pause
 * zum Monatswechsel endet. Aufruf ueber skm_price_budget_settle am Anfang jeder gueltigen Anfrage (Review XC3-8). Die Logzeile (Review XC-13, ohne Angaben zur Anfrage) steht nur beim Festhalten. Laesst
 * sich der Zustand nicht schreiben, bleibt die Pause und die Logzeile steht wie bisher bei jeder Anfrage. Rueckgabe:
 * der Zustand fuer die Budgetpruefung.
 */
function skm_price_budget_hold_unclear(array $ctx, string $kind): mixed {
    $written = skm_price_update_file($ctx, $ctx['paths']['budget'], function (mixed $state) use ($ctx): ?array {
        $now = skm_price_now($ctx);
        // Ein anderer Prozess hat den Zustand inzwischen festgehalten oder gebucht: nichts zu tun
        if (!skm_price_budget_unclear($state, $now)) return null;
        return skm_price_budget_normalize($state, $now);
    });
    if ($written !== null) {
        ($ctx['log'])('xlmPrice.budget.unclear', 'coingecko', $kind, 'paused');
        return $written;
    }
    $state = skm_price_budget_state($ctx);
    if (skm_price_budget_unclear($state, skm_price_now($ctx))) {
        ($ctx['log'])('xlmPrice.budget.unclear', 'coingecko', $kind, 'paused');
    }
    return $state;
}

/**
 * Stellt bei jeder gueltigen Anfrage zuerst fest, ob der Budgetzustand unklar ist, und haelt ihn dann fest, vor den
 * Kurzschluessen fuer Cachetreffer und Backoff (Review XC3-8, wie normalizeBudget am Anfang von getPrice und getHistory
 * in Node). Sonst wuerde eine Anfrage aus dem Cache den Zustand erst nach einem Monatswechsel festhalten und damit den
 * falschen Monat sperren. Lesen ohne Lock; nur bei unklarem Zustand unter Lock erneut lesen und festhalten.
 */
function skm_price_budget_settle(array $ctx, string $kind): void {
    if (skm_price_budget_unclear(skm_price_budget_state($ctx), skm_price_now($ctx))) skm_price_budget_hold_unclear($ctx, $kind);
}

/**
 * Darf CoinGecko fuer diese Art noch gefragt werden? Ein unklarer Zustand ist schon am Anfang der Anfrage festgehalten
 * (skm_price_budget_settle); laesst er sich nicht schreiben, gilt er hier als erschoepft.
 */
function skm_price_budget_ok(array $ctx, string $kind): bool {
    return skm_price_budget_allows(skm_price_budget_state($ctx), $kind, skm_price_now($ctx));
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

/**
 * Speichern gescheitert (Review XC-11): der vorherige Stand bleibt, eigene Logzeile (Quelle, Datei, store_failed), und
 * die Quelle geht in den Backoff, damit nicht jede Anfrage neu beim Anbieter abruft.
 */
function skm_price_note_store_failed(array $ctx, string $source, string $what): void {
    ($ctx['log'])('xlmPrice.store.failed', $source, $what, 'store_failed');
    skm_price_note_failure($ctx, $source);
}

function skm_price_refresh_rates(array $ctx): void {
    $seq = skm_price_backoff_seq($ctx, 'coinbase');
    $ok = [];
    $xlmDeadline = false;
    foreach (array_keys(SKM_PRICE_COINS) as $coin) {
        try {
            $values = skm_price_parse_coinbase_rates(skm_price_fetch_json($ctx, skm_price_coinbase_url($coin)), $coin);
            if ($values === null) throw new RuntimeException('invalid');
            // Stand je Coin beim Lesen, nicht am Ende des langsameren Abrufs (Review XC-9)
            $ok[$coin] = ['at' => skm_price_now($ctx), 'values' => $values];
        } catch (Throwable $e) {
            if ($coin === 'xlm' && skm_price_is_local_deadline($e)) $xlmDeadline = true;
            ($ctx['log'])('xlmPrice.fetch.failed', 'coinbase', $coin, skm_price_reason($e));
        }
    }
    if ($ok) {
        $stored = skm_price_update_file($ctx, $ctx['paths']['rates'], function (mixed $data) use ($ok): array {
            $data = is_array($data) ? $data : [];
            foreach ($ok as $coin => $entry) $data[$coin] = $entry;
            return $data;
        });
        if ($stored === null) {
            skm_price_note_store_failed($ctx, 'coinbase', 'rates');
            return;
        }
    }
    // XLM entscheidet ueber den Backoff; ein Fehler nur bei XRP sperrt XLM nicht. War die Frist vor dem Netzversuch fuer
    // XLM schon um, ist das kein Anbieterfehler (Review XC2-6).
    if (isset($ok['xlm'])) skm_price_note_success($ctx, 'coinbase', $seq);
    elseif (!$xlmDeadline) skm_price_note_failure($ctx, 'coinbase');
}

/**
 * Nach einem gescheiterten CoinGecko-Abruf: War die Frist vor dem Netzversuch um, ist das kein Anbieterfehler, also
 * kein Backoff (Review XC2-6), und die ungenutzte Buchung wird zurueckgenommen (Review XC3-7). Sonst Backoff.
 */
function skm_price_gecko_failed(array $ctx, Throwable $e, string $kind, array $booking): void {
    if (skm_price_is_local_deadline($e)) skm_price_budget_refund($ctx, $kind, $booking['month']);
    else skm_price_note_failure($ctx, 'coingecko');
}

function skm_price_refresh_change(array $ctx): void {
    $booking = skm_price_budget_try_spend($ctx, 'change');
    if ($booking === null) return;
    try {
        $values = skm_price_parse_coingecko_change(skm_price_fetch_json($ctx, skm_price_coingecko_change_url()));
        if ($values === null) throw new RuntimeException('invalid');
    } catch (Throwable $e) {
        ($ctx['log'])('xlmPrice.fetch.failed', 'coingecko', 'change', skm_price_reason($e));
        skm_price_gecko_failed($ctx, $e, 'change', $booking);
        return;
    }
    $at = skm_price_now($ctx);
    $stored = skm_price_update_file($ctx, $ctx['paths']['change'], fn(mixed $old): array => ['at' => $at, 'values' => $values]);
    if ($stored === null) skm_price_note_store_failed($ctx, 'coingecko', 'change');
    else skm_price_note_success($ctx, 'coingecko', $booking['seq']);
}

function skm_price_refresh_history(array $ctx, string $currency, string $source): void {
    $booking = skm_price_budget_try_spend($ctx, 'history');
    if ($booking === null) return;
    try {
        $json = skm_price_fetch_json($ctx, skm_price_coingecko_history_url($currency, $source));
        $prices = skm_price_parse_market_chart($json, skm_price_now($ctx), SKM_PRICE_HISTORY_SOURCES[$source]['spanMs']);
    } catch (Throwable $e) {
        // Eine unlesbare oder leere Antwort zaehlt auch in den Backoff, damit eine kaputte Quelle nicht jede Minute das
        // Budget verbraucht.
        ($ctx['log'])('xlmPrice.fetch.failed', 'coingecko', "history {$currency} {$source}", skm_price_reason($e));
        skm_price_gecko_failed($ctx, $e, 'history', $booking);
        return;
    }
    $at = skm_price_now($ctx);
    $key = skm_price_history_key($currency, $source);
    // Mit erhaltenen JSON-Typen neu schreiben, damit ein Objekt in einem anderen Eintrag keine Liste wird (Review XC2-9)
    $stored = skm_price_update_file($ctx, $ctx['paths']['history'], function (mixed $data) use ($key, $at, $prices): stdClass {
        $data = $data instanceof stdClass ? $data : new stdClass();
        $data->{$key} = (object)['at' => $at, 'prices' => $prices];
        return $data;
    }, false);
    if ($stored === null) skm_price_note_store_failed($ctx, 'coingecko', 'history');
    else skm_price_note_success($ctx, 'coingecko', $booking['seq']);
}

function skm_price_retry_after_seconds(array $ctx, string $source): int {
    $now = skm_price_now($ctx);
    $r = skm_price_active_retry_at(skm_price_read_backoff($ctx, $source), $now);
    return $r ? max(1, (int)ceil(($r - $now) / 1000)) : 5;
}

/**
 * Frist der Anfrage: 12 s ab jetzt (Review XP-4); steht in $ctx schon eine fruehere Frist, gilt diese. Sie begrenzt die
 * Netzabrufe und das Warten am Dateilock (Review XC-12).
 */
function skm_price_with_deadline(array $ctx, int $start): array {
    $own = $start + SKM_PRICE_REQUEST_DEADLINE_MS;
    $given = $ctx['deadline'] ?? null;
    $ctx['deadline'] = is_int($given) ? min($given, $own) : $own;
    return $ctx;
}

/**
 * Antwort fuer GET /api/price/xlm: ['status', 'body', 'retryAfter'?]. Wirft nicht. Frist fuer die ganze Anfrage 12 s
 * (Review XP-4): die Veraenderung nur, wenn der Kurs hoechstens 2 s gebraucht hat. Parameter prueft api/price.php mit
 * skm_price_query_valid (Review XC-16).
 */
function skm_price_get(array $ctx): array {
    $start = skm_price_now($ctx);
    $ctx = skm_price_with_deadline($ctx, $start);
    skm_price_budget_settle($ctx, 'change');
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
            && skm_price_budget_ok($ctx, 'change');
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
    $ctx = skm_price_with_deadline($ctx, skm_price_now($ctx));
    $req = skm_price_parse_history_query($query);
    if ($req === null) return ['status' => 400, 'body' => ['ok' => false, 'error' => 'invalid_request']];
    skm_price_budget_settle($ctx, 'history');
    [$currency, $source] = [$req['currency'], $req['source']];
    $due = function () use ($ctx, $currency, $source): bool {
        $now = skm_price_now($ctx);
        return skm_price_stale(skm_price_read_history($ctx, $currency, $source), SKM_PRICE_HISTORY_TTL_MS[$source], $now)
            && !skm_price_in_backoff($ctx, 'coingecko')
            && skm_price_budget_ok($ctx, 'history');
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
