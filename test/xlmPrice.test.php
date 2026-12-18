<?php
// XLM-Kurs ueber den SKM-Server (api/xlmPrice.php, api/price.php): gemeinsame Faelle test/assets/xlm-price.json (Pendant
// test/xlmPrice.test.js) inklusive Konstanten, Verhalten des Dienstes mit nachgebildetem Abruf (lazy Abruf,
// Cache-Zeiten, Backoff je Quelle, XRP-Fehler sperrt XLM nicht, Monatsbudget je Art inkl. neuer Monat und
// Monatssimulation (Review XP-1), Frist 12 s je Anfrage (Review XP-4), Hoechstalter, Key nur an CoinGecko, gesperrter Lock liefert den letzten Stand ohne Abruf, 400 ohne Abruf, Log),
// die Faelle der Fix-Runde XC (Stand je Coin XC-9, Backoff ueber zwei Kontexte XC-10, Speicherfehler XC-11, Frist am
// Dateilock XC-12, unklarer Budgetzustand XC-13, Verlaufscache XC-14, UTF-8 XC-15, Parameter XC-16), die Faelle der
// Fix-Runde XC2 (Sperre waehrend der Budgetbuchung XC2-5, Frist XC2-6, Budget festhalten XC2-7, Zaehlerschranke XC2-8,
// Verlaufsdatei als Liste XC2-9, rohe Query XC2-11), die Faelle der Fix-Runde XC3 (Backoff vor der Uhr lesen XC3-6,
// Frist und Ruecknahme der Buchung XC3-7, Budget vor Cache und Backoff festhalten XC3-8, ganzzahliger float als
// Zeitpunkt XC3-9, Werte aus der rohen Query XC3-10, lokaler Fristablauf bei der Veraenderung XC3-14) und ein Routentest
// ueber den eingebauten PHP-Server (400, 503, Cache-Control, ETag/304, 150 Anfragen ohne 429). Der Routentest ruft nie
// nach aussen: alle Staende liegen vorab in den Dateien, beide Quellen stehen im Backoff.
//
// Run with: php test/xlmPrice.test.php

declare(strict_types=1);

require_once __DIR__ . '/../api/xlmPrice.php';

ini_set('serialize_precision', '-1');

$passed = 0;
$failed = 0;

// Namen der gescheiterten Pruefungen, am Ende noch einmal gesammelt ausgegeben
$failedNames = [];

function check(string $description, bool $condition): void {
    global $passed, $failed, $failedNames;
    if ($condition) {
        $passed++;
        echo "\xE2\x9C\x94 {$description}\n";
    } else {
        $failed++;
        $failedNames[] = $description;
        echo "\xE2\x9C\x98 {$description}\n";
    }
}

/** Vergleichsform: Objekte und assoziative Arrays nach Schluessel sortiert, Zahlen als float (1 gleich 1.0). */
function norm(mixed $v): mixed {
    if ($v instanceof stdClass) $v = get_object_vars($v);
    if (is_array($v)) {
        $out = array_map('norm', $v);
        if (!array_is_list($v)) ksort($out, SORT_STRING);
        return $out;
    }
    if (is_int($v) || is_float($v)) return ['#n', (float)$v];
    return $v;
}

function same(mixed $a, mixed $b): bool {
    return norm($a) === norm($b);
}

$fixtureRaw = (string)file_get_contents(__DIR__ . '/assets/xlm-price.json');
$fx = json_decode($fixtureRaw, false);       // Objekte wie JSON.parse (fuer die Parser)
$fxa = json_decode($fixtureRaw, true);       // assoziativ (Budget, Abfragen, Konstanten)

// --- Gemeinsame Faelle ---

check('Konstanten wie in der Fixture', same(skm_price_fixture_constants(), $fxa['constants']));

foreach ($fx->coinbaseRates as $c) {
    check("Coinbase: {$c->name}", same(skm_price_parse_coinbase_rates($c->input, $c->coin), $c->expect));
}
foreach ($fx->coingeckoChange as $c) {
    check("CoinGecko Veraenderung: {$c->name}", same(skm_price_parse_coingecko_change($c->input), $c->expect));
}
foreach ($fx->marketChart as $c) {
    if (isset($c->error)) {
        $msg = null;
        try { skm_price_parse_market_chart($c->input, $c->now, $c->spanMs); } catch (RuntimeException $e) { $msg = $e->getMessage(); }
        check("Verlauf: {$c->name} (Fehler {$c->error})", $msg === $c->error);
    } else {
        check("Verlauf: {$c->name}", same(skm_price_parse_market_chart($c->input, $c->now, $c->spanMs), $c->expect));
    }
}
foreach ($fxa['budget'] as $c) {
    check("Budget: {$c['name']}", skm_price_budget_allows($c['state'], $c['kind'], $c['now']) === $c['expect']);
}
foreach ($fxa['budgetSpend'] as $c) {
    check("Budget zaehlen: {$c['name']}", skm_price_budget_spend($c['state'], $c['kind'], $c['now']) === $c['expect']);
}
foreach ($fxa['backoff'] as $c) {
    check("Backoff nach {$c['failCount']} Fehlern", skm_price_backoff_ms($c['failCount']) === $c['expectMs']);
}
foreach ($fxa['requests'] as $c) {
    check("Abfrage: {$c['name']}", same(skm_price_parse_history_query($c['query']), $c['expect']));
}
foreach ($fxa['priceRequests'] as $c) {
    check("Abfrage: {$c['name']}", skm_price_query_valid($c['query']) === $c['expect']);
}
// Review XC2-7: unklarer Zustand wird als erschoepfter laufender Monat festgehalten (Node: budgetNormalize)
foreach ($fxa['budgetNormalize'] as $c) {
    check("Budget festhalten: {$c['name']}", skm_price_budget_normalize($c['state'], $c['now']) === $c['expect']);
}
// Review XC2-11: rohe Query (Node: rawQueryValid)
foreach ($fxa['rawQueries'] as $c) {
    check("Rohe Abfrage: {$c['name']}", skm_price_raw_query_valid($c['raw'], $c['kind']) === $c['expect']);
}
check('Rohe Abfrage (XC2-11): + im Namen wird Leerzeichen, kaputte %-Folge ist kein erlaubter Name',
    !skm_price_raw_query_valid('currency+=eur&source=7d', 'history') && !skm_price_raw_query_valid('%zz=1', 'history')
    && !skm_price_raw_query_valid('source', 'price') && skm_price_raw_query_valid('source&currency=eur', 'history'));
check('Fixture: null und "corrupt" kommen als null und String an (Budget XC-13)',
    in_array(null, array_column($fxa['budget'], 'state'), true) && in_array('corrupt', array_column($fxa['budget'], 'state'), true));

// --- PHP-eigene Randfaelle beim Lesen ---

check('Coinbase: Zeilenumbruch nach der Zahl gilt nicht (D-Modifier)',
    skm_price_parse_coinbase_rates(json_decode('{"data":{"currency":"XLM","rates":{"USD":"0.5\n","EUR":"0.4"}}}'), 'xlm') === ['eur' => 0.4]);
check('Coinbase: ganzzahliger String bleibt int (170 statt 170.0 in der Antwort)',
    skm_price_parse_coinbase_rates(json_decode('{"data":{"currency":"XRP","rates":{"RUB":"170"}}}'), 'xrp') === ['rub' => 170]);
check('Coinbase: JSON-Zahl statt String gilt nicht (is_int/is_float sind keine Strings)',
    skm_price_parse_coinbase_rates(json_decode('{"data":{"currency":"XLM","rates":{"USD":0.5}}}'), 'xlm') === null);
check('Veraenderung: Zahl als String gilt nicht, JSON-Zahl ja',
    skm_price_parse_coingecko_change(json_decode('{"stellar":{"usd_24h_change":"2","eur_24h_change":2}}')) === ['xlm' => ['eur' => 2]]);
$chart = skm_price_parse_market_chart(json_decode('{"prices":[[1797600000000,0.1],["1797600000001",0.2],[1797600000002.0,3.0]]}'), 1797600000000, 86400000);
check('Verlauf: Zeitstempel als JSON-Ganzzahl bleibt int, als String faellt er weg, 3.0 wird 3',
    $chart === [[1797600000000, 0.1], [1797600000002, 3]]);
$big = skm_price_parse_market_chart(json_decode('{"prices":[[1797600000000,123456789012345678901234567890]]}'), 1797600000000, 86400000);
check('Verlauf: zu grosse Ganzzahl wird float wie Number in Node (kein JSON_BIGINT_AS_STRING)', is_float($big[0][1]) && $big[0][1] > 1e29);
check('Abfrage roh: currency=eur&source=24h gueltig',
    skm_price_parse_history_query(skm_price_query_from_string('currency=eur&source=24h')) === ['currency' => 'eur', 'source' => '24h']);
check('Abfrage roh: currency doppelt ist eine Liste und ungueltig (nicht der letzte Wert wie in $_GET)',
    skm_price_query_from_string('currency=eur&currency=usd&source=7d')['currency'] === ['eur', 'usd']
    && skm_price_parse_history_query(skm_price_query_from_string('currency=eur&currency=usd&source=7d')) === null);
check('Abfrage roh: currency[]=eur ist ungueltig',
    skm_price_parse_history_query(skm_price_query_from_string('currency%5B%5D=eur&source=24h')) === null);
check('URLs fest', skm_price_coinbase_url('xrp') === 'https://api.coinbase.com/v2/exchange-rates?currency=XRP'
    && skm_price_coingecko_change_url() === 'https://api.coingecko.com/api/v3/simple/price?ids=stellar,ripple&vs_currencies=usd,eur,chf,gbp,rub&include_24hr_change=true'
    && skm_price_coingecko_history_url('eur', '7d') === 'https://api.coingecko.com/api/v3/coins/stellar/market_chart?vs_currency=eur&days=7');
check('Header: Key nur an api.coingecko.com, nie an Coinbase oder einen aehnlichen Host',
    skm_price_request_headers('https://api.coingecko.com/api/v3/x', 'K') === ['Accept: application/json', 'x-cg-demo-api-key: K']
    && skm_price_request_headers('https://api.coinbase.com/v2/x', 'K') === ['Accept: application/json']
    && skm_price_request_headers('https://api.coingecko.com.evil.test/x', 'K') === ['Accept: application/json']
    && skm_price_request_headers('https://api.coingecko.com/x', '') === ['Accept: application/json']);
$blocked = null;
try { skm_price_curl_fetch('http://api.coinbase.com/v2/exchange-rates?currency=XLM', []); } catch (RuntimeException $e) { $blocked = $e->getMessage(); }
$blocked2 = null;
try { skm_price_curl_fetch('https://example.com/', []); } catch (RuntimeException $e) { $blocked2 = $e->getMessage(); }
check('curl-Abruf: nur https und nur die festen Hosts (ohne Netz abgewiesen)', $blocked === 'blocked_url' && $blocked2 === 'blocked_url');
$wBody = '';
$wLarge = false;
$writer = skm_price_curl_writer($wBody, $wLarge);
$okSize = $writer(null, str_repeat('a', SKM_PRICE_MAX_RESPONSE_BYTES - 1)) === SKM_PRICE_MAX_RESPONSE_BYTES - 1 && $writer(null, 'b') === 1;
check('curl-Abruf: genau 512 KB werden angenommen', $okSize && !$wLarge && strlen($wBody) === SKM_PRICE_MAX_RESPONSE_BYTES);
check('curl-Abruf: ein Byte mehr bricht ab (Rueckgabe 0, too_large)', $writer(null, 'c') === 0 && $wLarge && strlen($wBody) === SKM_PRICE_MAX_RESPONSE_BYTES);
$opts = skm_price_curl_options('https://api.coinbase.com/x', ['Accept: application/json'], $writer);
$optsShort = skm_price_curl_options('https://api.coinbase.com/x', [], $writer, 2500);
$optsLong = skm_price_curl_options('https://api.coinbase.com/x', [], $writer, 60000);
check('curl-Abruf: Zeitlimit aus der Frist (Review XP-4), auch fuer den Verbindungsaufbau, nie ueber 10 s',
    $optsShort[CURLOPT_TIMEOUT_MS] === 2500 && $optsShort[CURLOPT_CONNECTTIMEOUT_MS] === 2500
    && $optsLong[CURLOPT_TIMEOUT_MS] === 10000 && $optsLong[CURLOPT_CONNECTTIMEOUT_MS] === 10000);
check('curl-Abruf: keine Weiterleitung, nur https, Zeitlimit 10 s, Schreib-Begrenzer gesetzt',
    $opts[CURLOPT_FOLLOWLOCATION] === false && $opts[CURLOPT_PROTOCOLS] === CURLPROTO_HTTPS
    && $opts[CURLOPT_REDIR_PROTOCOLS] === CURLPROTO_HTTPS && $opts[CURLOPT_TIMEOUT_MS] === 10000
    && $opts[CURLOPT_CONNECTTIMEOUT_MS] === 10000 && $opts[CURLOPT_WRITEFUNCTION] === $writer
    && in_array('Accept: application/json', $opts[CURLOPT_HTTPHEADER], true));

// ETag und Frische (304)
$tag = skm_price_etag('{"ok":true}');
check('ETag schwach, gleicher Body gleiches ETag, anderer Body anderes',
    str_starts_with($tag, 'W/"') && $tag === skm_price_etag('{"ok":true}') && $tag !== skm_price_etag('{"ok":false}'));
check('304: passendes If-None-Match, auch stark, in einer Liste oder mit -gzip von mod_deflate',
    skm_price_request_fresh($tag, $tag, null)
    && skm_price_request_fresh($tag, substr($tag, 2), null)
    && skm_price_request_fresh($tag, '"x", ' . $tag, null)
    && skm_price_request_fresh($tag, substr($tag, 0, -1) . '-gzip"', null)
    && skm_price_request_fresh($tag, '*', null));
check('kein 304: anderes ETag, leer, oder Cache-Control: no-cache in der Anfrage',
    !skm_price_request_fresh($tag, '"anders"', null) && !skm_price_request_fresh($tag, null, null)
    && !skm_price_request_fresh($tag, '', null) && !skm_price_request_fresh($tag, $tag, 'no-cache')
    && !skm_price_request_fresh($tag, $tag, 'max-age=0, no-cache'));

// --- Dienst mit nachgebildetem Abruf ---

const COINBASE = [
    'XLM' => ['data' => ['currency' => 'XLM', 'rates' => ['USD' => '0.114245', 'EUR' => '0.106891', 'CHF' => '0.0993', 'GBP' => '0.0893', 'RUB' => '9.5']]],
    'XRP' => ['data' => ['currency' => 'XRP', 'rates' => ['USD' => '2.1', 'EUR' => '1.95', 'CHF' => '1.8', 'GBP' => '1.6', 'RUB' => '170']]],
];
const GECKO_CHANGE = ['stellar' => ['eur_24h_change' => -3.5, 'usd_24h_change' => -3.1, 'secret' => 'x'], 'ripple' => ['eur_24h_change' => 1]];
const START_MS = 1797602400000; // 18.12.2026 14:00 UTC

function okJson(mixed $json): array {
    return ['status' => 200, 'body' => json_encode($json)];
}

function coinOf(string $url): string {
    parse_str((string)parse_url($url, PHP_URL_QUERY), $q);
    return (string)($q['currency'] ?? '');
}

final class Env {
    public int $now = START_MS;
    public array $calls = [];
    public array $logs = [];
    public string $dir;
    public array $paths;
    public array $ctx;
    /** @var ?Closure */
    public $handler;
    /** Wird bei jedem Lesen der Kontextuhr aufgerufen (Fix-Runde XC2: Eingriff mitten in einer Buchung). */
    public ?Closure $onNow = null;

    public function __construct(string $apiKey = 'CG-test', ?Closure $handler = null) {
        $this->dir = sys_get_temp_dir() . '/skm-xlm-price-' . bin2hex(random_bytes(5));
        mkdir($this->dir, 0775, true);
        $this->handler = $handler;
        $this->apiKey = $apiKey;
        $this->paths = [
            'rates' => $this->dir . '/rates.json', 'change' => $this->dir . '/change.json', 'history' => $this->dir . '/history.json',
            'budget' => $this->dir . '/budget.json', 'backoff' => $this->dir . '/backoff.json',
        ];
        $this->buildCtx();
    }

    public string $apiKey;

    /** Zweiter Kontext (wie ein zweiter PHP-Prozess) mit den Zustandsdateien von $other (Review XC-10). */
    public function shareFilesWith(Env $other): void {
        $this->usePaths($other->paths);
    }

    /** Andere Zustandsdateien, z. B. eine ueber den Stream-Wrapper skmhook:// (Fix-Runde XC3). */
    public function usePaths(array $paths): void {
        $this->paths = $paths;
        $this->buildCtx();
    }

    private function buildCtx(): void {
        $apiKey = $this->apiKey;
        $this->ctx = skm_price_context([
            'paths' => $this->paths,
            'apiKey' => $apiKey,
            'now' => function (): int {
                if ($this->onNow) ($this->onNow)($this);
                return $this->now;
            },
            'log' => function (string ...$parts): void { $this->logs[] = $parts; },
            'fetch' => function (string $url, array $headers, int $timeoutMs): array {
                $this->calls[] = ['url' => $url, 'headers' => $headers, 'timeoutMs' => $timeoutMs];
                if ($this->handler) return ($this->handler)($url, $headers, $this, $timeoutMs);
                return defaultResponse($url, $this->now);
            },
        ]);
    }

    public function advance(int $ms): void { $this->now += $ms; }
    public function count(string $needle): int { return count(array_filter($this->calls, fn($c) => str_contains($c['url'], $needle))); }
    public function readJson(string $kind): ?array { return skm_price_read_file($this->paths[$kind]); }
    public function writeJson(string $kind, array $data): void { file_put_contents($this->paths[$kind], json_encode($data)); }
    public function cleanup(): void {
        foreach (glob($this->dir . '/{,.}*', GLOB_BRACE) ?: [] as $f) {
            if (is_file($f)) unlink($f);
            elseif (is_dir($f) && !in_array(basename($f), ['.', '..'], true)) @rmdir($f); // Lock als Ordner (XC-11)
        }
        @rmdir($this->dir);
    }
}

function defaultResponse(string $url, int $now): array {
    if (str_starts_with($url, 'https://api.coinbase.com/')) return okJson(COINBASE[coinOf($url)]);
    if (str_contains($url, '/simple/price')) return okJson(GECKO_CHANGE);
    if (str_contains($url, '/market_chart')) return okJson(['prices' => [[$now - 3600000, 0.1], [$now - 60000, 0.11]]]);
    throw new RuntimeException("unerwartet {$url}");
}

/**
 * Haelt einen exklusiven flock auf $path in einem eigenen Prozess (wie ein anderer PHP-Prozess) fuer hoechstens
 * $seconds s; kehrt zurueck, sobald der Lock gehalten wird. Freigabe mit releaseLock (beendet den Prozess).
 */
function holdLock(string $path, float $seconds): array {
    $code = '$h = fopen($argv[1], "c"); flock($h, LOCK_EX); echo "locked\n"; usleep((int)((float)$argv[2] * 1e6));';
    $proc = proc_open([PHP_BINARY, '-r', $code, '--', $path, (string)$seconds], [1 => ['pipe', 'w']], $pipes);
    $line = fgets($pipes[1]);
    if (trim((string)$line) !== 'locked') throw new RuntimeException('Lockhalter startet nicht');
    return [$proc, $pipes];
}

function releaseLock(array $holder): void {
    [$proc, $pipes] = $holder;
    proc_terminate($proc);
    fclose($pipes[1]);
    proc_close($proc);
}

/**
 * Stream-Wrapper skmhook://<echter Pfad> (Fix-Runde XC3-6): reicht alles an die echte Datei durch und ruft vorher
 * HookFile::$onRead auf, wenn eine Datei zum Lesen geoeffnet wird. So laesst sich ein Fehler eines anderen Prozesses
 * genau vor dem Lesen der Backoff-Datei einschieben, ohne Testabfragen im Produktivcode.
 */
final class HookFile {
    public static ?Closure $onRead = null;
    /** @var resource|null */
    public $context;
    /** @var resource */
    private $h;

    private static function real(string $path): string { return substr($path, strlen('skmhook://')); }

    public function stream_open(string $path, string $mode, int $options, ?string &$opened): bool {
        $real = self::real($path);
        if (self::$onRead && $mode[0] === 'r') (self::$onRead)($real);
        $h = @fopen($real, $mode);
        if ($h === false) return false;
        $this->h = $h;
        return true;
    }
    public function stream_read(int $n): string|false { return fread($this->h, $n); }
    public function stream_write(string $data): int { return (int)fwrite($this->h, $data); }
    public function stream_eof(): bool { return feof($this->h); }
    public function stream_flush(): bool { return fflush($this->h); }
    public function stream_close(): void { fclose($this->h); }
    public function stream_stat(): array|false { return fstat($this->h); }
    public function stream_lock(int $op): bool { return flock($this->h, $op); }
    public function stream_set_option(int $option, int $arg1, ?int $arg2): bool { return false; }
    public function url_stat(string $path, int $flags): array|false {
        $real = self::real($path);
        clearstatcache(true, $real);
        return file_exists($real) ? stat($real) : false;
    }
    public function rename(string $from, string $to): bool { return rename(self::real($from), self::real($to)); }
    public function unlink(string $path): bool { return unlink(self::real($path)); }
    public function mkdir(string $path, int $mode, int $options): bool {
        return mkdir(self::real($path), $mode, (bool)($options & STREAM_MKDIR_RECURSIVE));
    }
}
stream_wrapper_register('skmhook', HookFile::class);

/** Laeuft der Aufruf gerade innerhalb der Funktion $fn (fuer den Uhr-Hook der Fix-Runde XC2)? */
function inCall(string $fn): bool {
    return in_array($fn, array_column(debug_backtrace(DEBUG_BACKTRACE_IGNORE_ARGS), 'function'), true);
}

/** Echte Dauer eines Aufrufs in ms (fuer die Frist am Dateilock, Review XC-12). */
function timed(callable $fn, ?float &$ms): mixed {
    $t0 = hrtime(true);
    $out = $fn();
    $ms = (hrtime(true) - $t0) / 1e6;
    return $out;
}

$envs = [];
function env(string $apiKey = 'CG-test', ?Closure $handler = null): Env {
    global $envs;
    return $envs[] = new Env($apiKey, $handler);
}

try {
    // Erster Aufruf
    $t = env();
    $r = skm_price_get($t->ctx);
    check('Kurs: erster Aufruf 200', $r['status'] === 200);
    check('Kurs: XLM mit Stand und nur gelesenen Werten',
        same($r['body']['rates']['xlm'], ['at' => START_MS, 'values' => ['usd' => 0.114245, 'eur' => 0.106891, 'chf' => 0.0993, 'gbp' => 0.0893, 'rub' => 9.5]]));
    check('Kurs: XRP rub 170', ($r['body']['rates']['xrp']['values']['rub'] ?? null) === 170);
    check('Kurs: Veraenderung ohne fremde Felder', same($r['body']['change']['values'], ['xlm' => ['eur' => -3.5, 'usd' => -3.1], 'xrp' => ['eur' => 1]]));
    check('Kurs: genau 3 Abrufe (Coinbase XLM, XRP, CoinGecko)', count($t->calls) === 3);
    check('Kurs: Antwort genau ok, rates, change', array_keys($r['body']) === ['ok', 'rates', 'change'] && $r['body']['ok'] === true);
    check('Kurs: Budget zaehlt den Abruf der Veraenderung', $t->readJson('budget') === ['month' => '2026-12', 'change' => 1, 'history' => 0]);
    check('Kurs: jeder Abruf mit Zeitlimit 10 s, wenn nichts haengt', array_column($t->calls, 'timeoutMs') === [10000, 10000, 10000]);
    check('Kurs: erfolgreiche Abrufe stehen nicht im Log', $t->logs === []);

    // Key nur an CoinGecko
    $keyOk = true;
    foreach ($t->calls as $c) {
        $isGecko = str_starts_with($c['url'], 'https://api.coingecko.com/');
        $has = in_array('x-cg-demo-api-key: CG-test', $c['headers'], true);
        if ($has !== $isGecko) $keyOk = false;
        foreach ($c['headers'] as $h) if (!$isGecko && stripos($h, 'x-cg-demo-api-key') === 0) $keyOk = false;
    }
    check('Kurs: Demo-Key geht nur an CoinGecko, nie an Coinbase', $keyOk);
    $b = env('');
    skm_price_get($b->ctx);
    $noKey = count($b->calls) === 3;
    foreach ($b->calls as $c) foreach ($c['headers'] as $h) if (stripos($h, 'x-cg-demo-api-key') === 0) $noKey = false;
    check('Kurs: ohne Key kein Header (Gegenprobe)', $noKey);

    // Cache-Zeiten
    $t = env();
    skm_price_get($t->ctx);
    $t->advance(59 * 1000);
    skm_price_get($t->ctx);
    check('Kurs: innerhalb von 60 s aus dem Cache', count($t->calls) === 3);
    $t->advance(1000);
    skm_price_get($t->ctx);
    check('Kurs: nach 60 s neu bei Coinbase', $t->count('coinbase') === 4);
    check('Kurs: Veraenderung noch aus dem Cache', $t->count('simple/price') === 1);
    $t->advance(10 * 60 * 1000);
    skm_price_get($t->ctx);
    check('Kurs: Veraenderung nach 10 min neu', $t->count('simple/price') === 2);

    // Fehler bei Coinbase: letzter Stand, Backoff 2 min
    $fail = false;
    $t = env('CG-test', function (string $url, array $h, Env $e) use (&$fail): array {
        if (str_contains($url, 'coinbase')) return $fail ? ['status' => 429, 'body' => ''] : okJson(COINBASE[coinOf($url)]);
        return okJson(GECKO_CHANGE);
    });
    $first = skm_price_get($t->ctx);
    $at = $first['body']['rates']['xlm']['at'];
    $fail = true;
    $t->advance(61 * 1000);
    $second = skm_price_get($t->ctx);
    check('Coinbase-Fehler: 200 mit dem letzten Stand und seiner Zeit', $second['status'] === 200 && $second['body']['rates']['xlm']['at'] === $at);
    $before = $t->count('coinbase');
    $t->advance(60 * 1000);
    skm_price_get($t->ctx);
    check('Coinbase-Fehler: im Backoff (2 min) kein Abruf', $t->count('coinbase') === $before);
    check('Coinbase-Fehler: Backoff in der Datei (failCount 1, 2 min, seq 1)',
        ($t->readJson('backoff')['coinbase'] ?? null) === ['failCount' => 1, 'retryAt' => START_MS + 61000 + 120000, 'seq' => 1]);
    $fail = false;
    $t->advance(61 * 1000);
    $third = skm_price_get($t->ctx);
    check('Coinbase-Fehler: nach dem Backoff neuer Stand', $third['body']['rates']['xlm']['at'] > $at);
    check('Coinbase-Fehler: Erfolg setzt den Backoff zurueck (seq bleibt)', ($t->readJson('backoff')['coinbase'] ?? null) === ['failCount' => 0, 'retryAt' => 0, 'seq' => 1]);

    // Ohne jeden Stand: 503 mit Retry-After, unlesbare Antwort zaehlt als Fehler
    $t = env('CG-test', fn(string $url) => str_contains($url, 'coinbase') ? okJson(['data' => ['currency' => 'XLM', 'rates' => ['USD' => '1e5']]]) : okJson(GECKO_CHANGE));
    $r = skm_price_get($t->ctx);
    check('Ohne Stand: 503 price_unavailable', $r['status'] === 503 && $r['body'] === ['ok' => false, 'error' => 'price_unavailable']);
    check('Ohne Stand: Retry-After 120 (Backoff nach unlesbarer Antwort)', ($r['retryAfter'] ?? null) === 120);
    check('Ohne Stand: keine Kursdatei geschrieben', !is_file($t->paths['rates']));

    // Hoechstalter 24 h
    $fail = false;
    $t = env('CG-test', function (string $url) use (&$fail): array {
        if ($fail) throw new RuntimeException('net');
        return defaultResponse($url, START_MS);
    });
    skm_price_get($t->ctx);
    $fail = true;
    $t->advance(24 * 60 * 60 * 1000 - 1000);
    check('Hoechstalter: knapp 24 h alt wird noch ausgeliefert', skm_price_get($t->ctx)['status'] === 200);
    $t->advance(2000);
    check('Hoechstalter: aelter als 24 h 503', skm_price_get($t->ctx)['status'] === 503);

    // Log
    $t = env('CG-test', fn(string $url) => str_contains($url, 'currency=XRP') ? ['status' => 429, 'body' => ''] : defaultResponse($url, START_MS));
    skm_price_get($t->ctx);
    check('Log: gescheiterter Abruf mit Quelle, Coin und Grund, erfolgreiche nicht', $t->logs === [['xlmPrice.fetch.failed', 'coinbase', 'xrp', 'http 429']]);

    // XRP-Fehler sperrt XLM nicht
    $t = env('CG-test', function (string $url): array {
        if (str_contains($url, 'currency=XRP')) throw new RuntimeException('net');
        return defaultResponse($url, START_MS);
    });
    $r = skm_price_get($t->ctx);
    check('XRP-Fehler: 200 ohne xrp', $r['status'] === 200 && !isset($r['body']['rates']['xrp']));
    check('XRP-Fehler: kein Backoff fuer Coinbase', skm_price_read_backoff($t->ctx, 'coinbase')['retryAt'] === 0);
    $t->advance(61 * 1000);
    skm_price_get($t->ctx);
    check('XRP-Fehler: XLM nach 60 s wieder abgerufen', $t->count('currency=XLM') === 2);

    // Gesperrter Lock: letzter Stand ohne Abruf
    $t = env();
    $first = skm_price_get($t->ctx);
    $t->advance(61 * 1000);
    $lock = fopen($t->paths['rates'] . '.fetch.lock', 'c');
    flock($lock, LOCK_EX);
    $before = $t->count('coinbase');
    $r = skm_price_get($t->ctx);
    check('Lock gesperrt: kein Abruf bei Coinbase', $t->count('coinbase') === $before);
    check('Lock gesperrt: sofort der letzte Stand', $r['status'] === 200 && $r['body']['rates']['xlm']['at'] === $first['body']['rates']['xlm']['at']);
    flock($lock, LOCK_UN);
    fclose($lock);
    skm_price_get($t->ctx);
    check('Lock frei: Abruf wieder moeglich', $t->count('coinbase') === $before + 2);
    $t = env();
    $lock = fopen($t->paths['rates'] . '.fetch.lock', 'c');
    flock($lock, LOCK_EX);
    $r = skm_price_get($t->ctx);
    check('Lock gesperrt ohne Stand: 503 sofort, kein Abruf bei Coinbase', $r['status'] === 503 && $t->count('coinbase') === 0);
    flock($lock, LOCK_UN);
    fclose($lock);
    $t = env();
    skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    $t->advance(31 * 60 * 1000);
    $lock = fopen($t->paths['history'] . '.eur.24h.fetch.lock', 'c');
    flock($lock, LOCK_EX);
    $r = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    check('Lock gesperrt (Verlauf): letzter Stand ohne Abruf', $r['status'] === 200 && $r['body']['at'] === START_MS && $t->count('market_chart') === 1);
    flock($lock, LOCK_UN);
    fclose($lock);

    // Budget je Art (Review XP-1)
    $t = env();
    $t->writeJson('budget', ['month' => '2026-12', 'change' => 0, 'history' => 4400]);
    $h = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    check('Budget: Verlauf bei 4400 gesperrt (503, kein Abruf)', $h['status'] === 503 && $h['body']['error'] === 'history_unavailable' && $t->count('market_chart') === 0);
    skm_price_get($t->ctx);
    check('Budget: erschoepfter Verlauf sperrt die Veraenderung nicht', $t->count('simple/price') === 1);
    check('Budget: gezaehlt nur die Veraenderung', $t->readJson('budget') === ['month' => '2026-12', 'change' => 1, 'history' => 4400]);
    $t->writeJson('budget', ['month' => '2026-12', 'change' => 4600, 'history' => 0]);
    $t->advance(11 * 60 * 1000);
    $r = skm_price_get($t->ctx);
    check('Budget: bei 4600 keine Veraenderung mehr', $t->count('simple/price') === 1);
    check('Budget: letzter Stand der Veraenderung mit seiner Zeit', ($r['body']['change']['at'] ?? null) === START_MS);
    $h = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    check('Budget: erschoepfte Veraenderung sperrt den Verlauf nicht (Gegenprobe)', $h['status'] === 200 && $t->count('market_chart') === 1);
    check('Budget: gezaehlt nur der Verlauf', $t->readJson('budget') === ['month' => '2026-12', 'change' => 4600, 'history' => 1]);
    $t->advance(14 * 24 * 60 * 60 * 1000); // 1.1.2027
    skm_price_get($t->ctx);
    check('Budget: neuer Monat ruft wieder ab', $t->count('simple/price') === 2);
    check('Budget: neuer Monat zaehlt ab 1', $t->readJson('budget') === ['month' => '2027-01', 'change' => 1, 'history' => 0]);
    // Review XC-13: ein vorhandener, aber unklarer Zustand pausiert CoinGecko, statt neu zu zaehlen
    $t = env();
    $t->writeJson('budget', ['month' => '2026-12', 'count' => 9000]);
    skm_price_get($t->ctx);
    check('Budget: frueheres Format mit einem Zaehler pausiert CoinGecko, festgehalten als erschoepfter Monat (XC-13, XC2-7)',
        $t->count('simple/price') === 0 && $t->readJson('budget') === ['month' => '2026-12', 'change' => 4600, 'history' => 4400]);
    check('Budget: Pause wegen unklarem Zustand steht im Log (XC-13)',
        in_array(['xlmPrice.budget.unclear', 'coingecko', 'change', 'paused'], $t->logs, true));
    foreach (['leer' => '', 'kein JSON' => '{kaputt', 'JSON, aber kein Array' => '"x"'] as $label => $raw) {
        $t = env();
        file_put_contents($t->paths['budget'], $raw);
        $h = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
        check("Budget: vorhandene Datei {$label} pausiert den Verlauf (503, kein Abruf, XC-13), festgehalten (XC2-7)",
            $h['status'] === 503 && $t->count('market_chart') === 0
            && $t->readJson('budget') === ['month' => '2026-12', 'change' => 4600, 'history' => 4400]);
    }
    $t = env();
    $h = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    check('Budget (Gegenprobe XC-13): Datei fehlt (Erststart), Verlauf wird geholt und ab 1 gezaehlt',
        $h['status'] === 200 && $t->count('market_chart') === 1 && $t->readJson('budget') === ['month' => '2026-12', 'change' => 0, 'history' => 1]);
    $seen = null;
    $t = env('CG-test', function (string $url, array $h, Env $e) use (&$seen): array {
        if (str_contains($url, 'simple/price')) $seen = $e->readJson('budget');
        return defaultResponse($url, $e->now);
    });
    skm_price_get($t->ctx);
    check('Budget: Zaehler steht vor dem Abruf schon in der Datei', $seen === ['month' => '2026-12', 'change' => 1, 'history' => 0]);
    $t = env('CG-test', fn(string $url) => str_contains($url, 'simple/price') ? ['status' => 500, 'body' => ''] : defaultResponse($url, START_MS));
    skm_price_get($t->ctx);
    check('Budget: gescheiterter Abruf zaehlt auch', ($t->readJson('budget')['change'] ?? null) === 1);

    // Monatssimulation aus Review XP-1: Januar 2027, Kurs jede Minute, alle 15 Verlaufsquellen alle 30 min
    $t = env();
    $t->now = gmmktime(0, 0, 0, 1, 1, 2027) * 1000;
    $end = gmmktime(0, 0, 0, 2, 1, 2027) * 1000;
    $combos = [];
    foreach (SKM_PRICE_CURRENCIES as $cur) foreach (array_keys(SKM_PRICE_HISTORY_SOURCES) as $src) $combos[] = ['currency' => $cur, 'source' => (string)$src];
    $lastChange = 0;
    $historyBlocked = 0;
    for ($minute = 0; $t->now < $end - 60 * 1000; $minute++) {
        $r = skm_price_get($t->ctx);
        if (isset($r['body']['change']['at'])) $lastChange = max($lastChange, $r['body']['change']['at']);
        if ($minute % 30 === 0) foreach ($combos as $q) if (skm_price_get_history($t->ctx, $q)['status'] !== 200) $historyBlocked++;
        $t->advance(60 * 1000);
        $t->calls = [];
    }
    $bud = $t->readJson('budget') ?? [];
    check('Monatssimulation (XP-1): Veraenderung bis Monatsende frisch (zuletzt ' . gmdate('d.m. H:i', intdiv($lastChange, 1000)) . ')',
        $end - $lastChange <= 11 * 60 * 1000);
    check("Monatssimulation (XP-1): Zaehler in den Grenzen (change {$bud['change']}, history {$bud['history']})",
        $bud['month'] === '2027-01' && $bud['change'] <= 4600 && $bud['history'] === 4400);
    check("Monatssimulation (XP-1): Verlauf erschoepft vor Monatsende ({$historyBlocked} Anfragen ohne Stand)", $historyBlocked > 0);

    // Frist je Anfrage (Review XP-4): ein haengender Abruf verbraucht sein ganzes Zeitlimit auf der ersetzten Uhr
    $hang = function (string $needle) {
        return function (string $url, array $h, Env $e, int $timeoutMs) use ($needle): array {
            if (str_contains($url, $needle)) {
                $e->advance($timeoutMs);
                throw new RuntimeException('timeout');
            }
            return defaultResponse($url, $e->now);
        };
    };
    $t = env('CG-test', $hang('coinbase'));
    $t->writeJson('rates', ['xlm' => ['at' => START_MS - 61000, 'values' => ['usd' => 0.1]]]);
    $r = skm_price_get($t->ctx);
    check('Frist: Coinbase haengt, Gesamtzeit nicht ueber 12 s (' . ($t->now - START_MS) . ' ms)', $t->now - START_MS <= 12000);
    check('Frist: XLM 10 s, XRP nur der Rest (2 s)', array_column($t->calls, 'timeoutMs') === [10000, 2000]);
    check('Frist: Veraenderung faellt bei langsamem Kurs aus (kein Abruf, kein Budget)',
        $t->count('simple/price') === 0 && !is_file($t->paths['budget']));
    check('Frist: letzter Kurs wird trotzdem ausgeliefert', $r['status'] === 200 && $r['body']['rates']['xlm']['at'] === START_MS - 61000);
    $t = env('CG-test', $hang('currency=XRP'));
    skm_price_get($t->ctx);
    check('Frist: nur XRP haengt (10 s nach schnellem XLM), Gesamtzeit nicht ueber 12 s, keine Veraenderung',
        $t->now - START_MS <= 12000 && $t->count('simple/price') === 0);
    $t = env('CG-test', $hang('simple/price'));
    skm_price_get($t->ctx);
    check('Frist: schneller Kurs, Veraenderung haengt: Gesamtzeit nicht ueber 12 s (' . ($t->now - START_MS) . ' ms)', $t->now - START_MS <= 12000);
    $slow = function (int $ms) {
        return function (string $url, array $h, Env $e) use ($ms): array {
            if (str_contains($url, 'coinbase')) $e->advance($ms);
            return defaultResponse($url, $e->now);
        };
    };
    $t = env('CG-test', $slow(1000));
    skm_price_get($t->ctx);
    check('Frist (Gegenprobe): Kurs in 2 s, Veraenderung wird geholt', $t->count('simple/price') === 1);
    $t = env('CG-test', $slow(1001));
    skm_price_get($t->ctx);
    check('Frist: Kurs in 2,002 s, Veraenderung entfaellt', $t->count('simple/price') === 0);
    $t->advance(SKM_PRICE_CHANGE_TTL_MS);
    $t->handler = null;
    skm_price_get($t->ctx);
    check('Frist: naechste Anfrage holt die Veraenderung', $t->count('simple/price') === 1);

    // Verlauf
    $t = env();
    $r = skm_price_get_history($t->ctx, ['currency' => 'chf', 'source' => 'daily']);
    check('Verlauf: 200 mit 2 Punkten', $r['status'] === 200 && count($r['body']['prices']) === 2 && array_keys($r['body']) === ['ok', 'at', 'prices']);
    check('Verlauf: feste URL fuer daily', $t->calls[0]['url'] === 'https://api.coingecko.com/api/v3/coins/stellar/market_chart?vs_currency=chf&days=365&interval=daily');
    check('Verlauf: Key an CoinGecko', in_array('x-cg-demo-api-key: CG-test', $t->calls[0]['headers'], true));
    $t->advance(5 * 60 * 60 * 1000);
    skm_price_get_history($t->ctx, ['currency' => 'chf', 'source' => 'daily']);
    check('Verlauf: daily 5 h aus dem Cache', count($t->calls) === 1);
    skm_price_get_history($t->ctx, ['currency' => 'chf', 'source' => '24h']);
    check('Verlauf: andere Quelle eigener Abruf', ($t->calls[1]['url'] ?? '') === 'https://api.coingecko.com/api/v3/coins/stellar/market_chart?vs_currency=chf&days=1');
    $bad = skm_price_get_history($t->ctx, ['currency' => 'jpy', 'source' => '24h']);
    check('Verlauf: fremde Abfrage 400 invalid_request ohne Retry-After', $bad === ['status' => 400, 'body' => ['ok' => false, 'error' => 'invalid_request']]);
    $bad2 = skm_price_get_history($t->ctx, ['currency' => ['eur', 'usd'], 'source' => '24h']);
    check('Verlauf: 400 ohne Abruf', $bad2['status'] === 400 && count($t->calls) === 2);
    check('Verlauf: beide Quellen in einer Datei', array_keys($t->readJson('history') ?? []) === ['chf|daily', 'chf|24h']);

    // Fehler beim Verlauf sperrt CoinGecko gemeinsam
    $t = env('CG-test', fn(string $url) => str_contains($url, 'market_chart') ? ['status' => 429, 'body' => ''] : defaultResponse($url, START_MS));
    $h = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '7d']);
    check('Verlauf-Fehler: 503 mit Retry-After 120', $h['status'] === 503 && ($h['retryAfter'] ?? null) === 120);
    skm_price_get($t->ctx);
    check('Verlauf-Fehler: Veraenderung danach im Backoff, kein Abruf', $t->count('simple/price') === 0);
    check('Verlauf-Fehler: Coinbase nicht betroffen', $t->count('coinbase') === 2);
    check('Verlauf-Fehler: Log mit Waehrung und Quelle', $t->logs === [['xlmPrice.fetch.failed', 'coingecko', 'history eur 7d', 'http 429']]);

    // Zu grosse Antwort
    $t = env('CG-test', fn(string $url) => str_contains($url, 'coinbase') ? ['status' => 200, 'body' => str_repeat(' ', SKM_PRICE_MAX_RESPONSE_BYTES + 1)] : defaultResponse($url, START_MS));
    $r = skm_price_get($t->ctx);
    check('Zu grosse Antwort: kein Stand, Grund too_large im Log',
        $r['status'] === 503 && in_array(['xlmPrice.fetch.failed', 'coinbase', 'xlm', 'too_large'], $t->logs, true));

    // Kaputte Zustandsdateien gelten wie kein Stand (fail closed), Sperre zu weit in der Zukunft gilt nicht
    $t = env();
    $t->writeJson('backoff', ['coinbase' => ['failCount' => 1, 'retryAt' => START_MS + 60 * 60 * 1000]]);
    skm_price_get($t->ctx);
    check('Backoff weiter als 15 min in der Zukunft gilt nicht', $t->count('coinbase') === 2);
    $t = env();
    $t->writeJson('backoff', ['coinbase' => ['failCount' => 1, 'retryAt' => START_MS + 60000], 'coingecko' => ['failCount' => 1, 'retryAt' => START_MS + 60000]]);
    $t->writeJson('rates', ['xlm' => ['at' => START_MS, 'values' => ['usd' => '0.1', 'eur' => -1]]]);
    $r = skm_price_get($t->ctx);
    check('Kaputte Kursdatei (String, negativ): 503 statt Teilwert', $r['status'] === 503 && count($t->calls) === 0);
    file_put_contents($t->paths['rates'], '{kaputt');
    check('Unlesbare Kursdatei: 503', skm_price_get($t->ctx)['status'] === 503);
    $t->writeJson('rates', ['xlm' => ['at' => START_MS + 1000, 'values' => ['usd' => 0.1]]]);
    check('Stand in der Zukunft wird nicht ausgeliefert', skm_price_get($t->ctx)['status'] === 503);

    // --- Fix-Runde XC ---

    // XC-9: Stand je Coin beim Lesen, nicht am Ende des langsameren Abrufs
    $t = env('CG-test', function (string $url, array $h, Env $e): array {
        if (str_contains($url, 'currency=XRP')) {
            $e->advance(10000);
            return ['status' => 500, 'body' => ''];
        }
        return defaultResponse($url, $e->now);
    });
    $r = skm_price_get($t->ctx);
    check('XC-9: XLM sofort, XRP scheitert 10 s spaeter: XLM-Stand ist die Startzeit (Antwort und Datei)',
        ($r['body']['rates']['xlm']['at'] ?? null) === START_MS && ($t->readJson('rates')['xlm']['at'] ?? null) === START_MS);
    $t = env('CG-test', function (string $url, array $h, Env $e): array {
        if (str_contains($url, 'currency=XRP')) $e->advance(10000);
        return defaultResponse($url, $e->now);
    });
    $r = skm_price_get($t->ctx);
    check('XC-9: XRP 10 s spaeter erfolgreich: jeder Coin traegt seinen eigenen Stand',
        ($r['body']['rates']['xlm']['at'] ?? null) === START_MS && ($r['body']['rates']['xrp']['at'] ?? null) === START_MS + 10000);

    // XC-10: zwei Kontexte mit gemeinsamen Dateien (wie zwei PHP-Prozesse). Verlauf USD/7d laeuft, waehrenddessen meldet
    // Verlauf EUR/24h 429, danach endet USD/7d mit 200: der Backoff des 429 bleibt.
    $inner = null;
    $b = null;
    $a = env('CG-test', function (string $url, array $h, Env $e) use (&$b, &$inner): array {
        if (str_contains($url, 'vs_currency=usd&days=7')) {
            $b->now = $e->now;
            $inner = skm_price_get_history($b->ctx, ['currency' => 'eur', 'source' => '24h']);
        }
        return defaultResponse($url, $e->now);
    });
    $b = env('CG-test', fn(string $url): array => ['status' => 429, 'body' => '']);
    $b->shareFilesWith($a);
    $outer = skm_price_get_history($a->ctx, ['currency' => 'usd', 'source' => '7d']);
    $bo = skm_price_read_backoff($a->ctx, 'coingecko');
    check('XC-10: innerer Verlauf 429 (503), aeusserer 200', ($inner['status'] ?? null) === 503 && $outer['status'] === 200);
    check('XC-10: aelterer Erfolg hebt den neueren Backoff nicht auf (failCount 1, retryAt unveraendert)',
        $bo['failCount'] === 1 && $bo['retryAt'] === START_MS + 120000);
    $a->advance(121000);
    $later = skm_price_get_history($a->ctx, ['currency' => 'chf', 'source' => '24h']);
    $bo = skm_price_read_backoff($a->ctx, 'coingecko');
    check('XC-10 (Gegenprobe): ein spaeter begonnener Erfolg hebt den Backoff auf',
        $later['status'] === 200 && $bo['failCount'] === 0 && $bo['retryAt'] === 0);

    // XC-11: Speichern scheitert (Lock-Datei ist ein Ordner und laesst sich nicht oeffnen). Vorheriger Stand bleibt,
    // eigene Logzeile, Backoff der Quelle, zwei Anfragen hintereinander hoechstens ein Abruf je Quelle.
    $t = env();
    $t->writeJson('rates', ['xlm' => ['at' => START_MS - 61000, 'values' => ['usd' => 0.1]]]);
    mkdir($t->paths['rates'] . '.lock');
    $r1 = skm_price_get($t->ctx);
    $r2 = skm_price_get($t->ctx);
    check('XC-11 Kurs: Speichern scheitert, beide Anfragen liefern den vorherigen Stand',
        $r1['status'] === 200 && $r2['status'] === 200 && $r2['body']['rates']['xlm'] === ['at' => START_MS - 61000, 'values' => ['usd' => 0.1]]);
    check('XC-11 Kurs: zwei Anfragen, ein Abruf je Coin bei Coinbase (2 statt 4)', $t->count('coinbase') === 2);
    check('XC-11 Kurs: Backoff gesetzt und Logzeile store_failed',
        skm_price_read_backoff($t->ctx, 'coinbase')['failCount'] === 1
        && in_array(['xlmPrice.store.failed', 'coinbase', 'rates', 'store_failed'], $t->logs, true));
    $t = env();
    $t->writeJson('change', ['at' => START_MS - 11 * 60 * 1000, 'values' => ['xlm' => ['eur' => 1.5]]]);
    mkdir($t->paths['change'] . '.lock');
    skm_price_get($t->ctx);
    $r2 = skm_price_get($t->ctx);
    check('XC-11 Veraenderung: zwei Anfragen, ein Abruf bei CoinGecko, vorheriger Stand bleibt',
        $t->count('simple/price') === 1 && ($r2['body']['change']['at'] ?? null) === START_MS - 11 * 60 * 1000);
    check('XC-11 Veraenderung: Backoff gesetzt und Logzeile store_failed',
        skm_price_read_backoff($t->ctx, 'coingecko')['failCount'] === 1
        && in_array(['xlmPrice.store.failed', 'coingecko', 'change', 'store_failed'], $t->logs, true));
    $t = env();
    $t->writeJson('history', ['eur|24h' => ['at' => START_MS - 31 * 60 * 1000, 'prices' => [[START_MS - 3600000, 0.1]]]]);
    mkdir($t->paths['history'] . '.lock');
    skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    $h2 = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    check('XC-11 Verlauf: zwei Anfragen, ein Abruf bei CoinGecko, vorheriger Stand bleibt',
        $t->count('market_chart') === 1 && $h2['status'] === 200 && $h2['body']['at'] === START_MS - 31 * 60 * 1000);
    check('XC-11 Verlauf: Backoff gesetzt und Logzeile store_failed',
        skm_price_read_backoff($t->ctx, 'coingecko')['failCount'] === 1
        && in_array(['xlmPrice.store.failed', 'coingecko', 'history', 'store_failed'], $t->logs, true));

    // XC-12: ein anderer Prozess haelt den Schreiblock laenger als die Frist. Die Frist steht vorab im Kontext (300 ms),
    // damit der Test nicht 12 s wartet; die Anfrage nimmt die fruehere Frist.
    $t = env();
    $t->writeJson('rates', ['xlm' => ['at' => START_MS - 61000, 'values' => ['usd' => 0.1]]]);
    $holder = holdLock($t->paths['rates'] . '.lock', 3);
    $ctx = $t->ctx;
    $ctx['deadline'] = START_MS + 300;
    $r = timed(fn() => skm_price_get($ctx), $ms);
    releaseLock($holder);
    check('XC-12 Kurs: Schreiblock 3 s gehalten, Antwort innerhalb Frist plus Reserve (' . round($ms) . ' ms <= 700 ms)', $ms <= 700);
    check('XC-12 Kurs: letzter brauchbarer Stand', $r['status'] === 200 && $r['body']['rates']['xlm']['at'] === START_MS - 61000);
    $t = env();
    $holder = holdLock($t->paths['budget'] . '.lock', 3);
    $ctx = $t->ctx;
    $ctx['deadline'] = START_MS + 300;
    $h = timed(fn() => skm_price_get_history($ctx, ['currency' => 'eur', 'source' => '24h']), $ms);
    releaseLock($holder);
    check('XC-12 Budget: Budgetlock 3 s gehalten, Antwort innerhalb Frist plus Reserve (' . round($ms) . ' ms <= 700 ms)', $ms <= 700);
    check('XC-12 Budget: ohne Budgetbuchung kein Abruf bei CoinGecko (503)', $h['status'] === 503 && $t->count('market_chart') === 0);
    $t = env();
    $holder = holdLock($t->paths['budget'] . '.lock', 0.2);
    $ctx = $t->ctx;
    $ctx['deadline'] = START_MS + 3000;
    $h = skm_price_get_history($ctx, ['currency' => 'eur', 'source' => '24h']);
    releaseLock($holder);
    check('XC-12 (Gegenprobe): Lock frei vor der Frist, Abruf und Buchung laufen', $h['status'] === 200 && $t->count('market_chart') === 1
        && ($t->readJson('budget')['history'] ?? null) === 1);

    // XC-14: Verlaufscache streng lesen
    $t = env();
    $t->writeJson('history', ['eur|24h' => ['at' => START_MS, 'prices' => [
        [START_MS - 3600000, 0.1], [START_MS - 1800000, -0.5], [0, 0.2], [START_MS + 2 * SKM_PRICE_DAY_MS, 0.3], [START_MS - 60000, 0.11],
    ]]]);
    $h = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    check('XC-14: frischer Eintrag mit negativem Preis, Zeitpunkt 0 und Punkt in 2 Tagen liefert nur die gueltigen Punkte',
        $h['status'] === 200 && $h['body']['prices'] === [[START_MS - 3600000, 0.1], [START_MS - 60000, 0.11]] && $t->count('market_chart') === 0);
    $t = env();
    $t->writeJson('backoff', ['coingecko' => ['failCount' => 1, 'retryAt' => START_MS + 60000]]);
    $t->writeJson('history', ['eur|24h' => ['at' => START_MS, 'prices' => [[0, 0.1], [START_MS - 1000, -1]]]]);
    $h = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    check('XC-14: nur ungueltige Punkte gelten als fehlend (503 im Backoff)', $h['status'] === 503 && $t->count('market_chart') === 0);
    $t = env();
    $t->writeJson('history', ['eur|24h' => ['at' => START_MS, 'prices' => [[0, 0.1], [START_MS - 1000, -1]]]]);
    $h = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    check('XC-14: nur ungueltige Punkte, ohne Backoff neuer Abruf', $h['status'] === 200 && $t->count('market_chart') === 1 && count($h['body']['prices']) === 2);

    // XC-15: ungueltiges UTF-8 in einem ungenutzten Textfeld ist invalid_json, der Stand bleibt (PHP schon richtig)
    $utf = function (string $note): Closure {
        return function (string $url, array $h, Env $e) use ($note): array {
            if (str_contains($url, 'currency=XLM')) return ['status' => 200, 'body' => '{"note":"' . $note . '","data":' . json_encode(COINBASE['XLM']['data']) . '}'];
            return defaultResponse($url, $e->now);
        };
    };
    $t = env('CG-test', $utf("\xFF"));
    $t->writeJson('rates', ['xlm' => ['at' => START_MS - 61000, 'values' => ['eur' => 0.1]]]);
    $r = skm_price_get($t->ctx);
    check('XC-15: Byte 0xFF in einem ungenutzten Feld: kein neuer Stand, invalid_json im Log',
        $r['body']['rates']['xlm'] === ['at' => START_MS - 61000, 'values' => ['eur' => 0.1]]
        && in_array(['xlmPrice.fetch.failed', 'coinbase', 'xlm', 'invalid_json'], $t->logs, true));
    $t = env('CG-test', $utf('x'));
    $t->writeJson('rates', ['xlm' => ['at' => START_MS - 61000, 'values' => ['eur' => 0.1]]]);
    $r = skm_price_get($t->ctx);
    check('XC-15 (Gegenprobe): dieselbe Antwort mit gueltigem Text ergibt den neuen Stand',
        $r['body']['rates']['xlm']['at'] === START_MS && $r['body']['rates']['xlm']['values']['eur'] === 0.106891);

    // --- Fix-Runde XC2 ---

    // XC2-5: zwei Kontexte mit gemeinsamen Dateien. USD/24h hat gebucht und laeuft, der Budgetlock ist gehalten, EUR/7d
    // wartet am Budgetlock. Waehrenddessen meldet USD 429 (Backoff), dann wird der Lock frei: EUR fragt nicht.
    $xc25 = function (bool $with429): array {
        $a = env();
        $b = env();
        $b->shareFilesWith($a);
        skm_price_budget_try_spend($a->ctx, 'history'); // USD/24h hat gebucht und ruft ab
        $lock = fopen($a->paths['budget'] . '.lock', 'c');
        flock($lock, LOCK_EX);
        $b->onNow = function (Env $e) use ($a, $lock, $with429): void {
            if (!inCall('skm_price_lock_until')) return; // EUR/7d wartet am Budgetlock
            $e->onNow = null;
            if ($with429) skm_price_note_failure($a->ctx, 'coingecko'); // USD meldet 429
            flock($lock, LOCK_UN);
            fclose($lock);
        };
        $h = skm_price_get_history($b->ctx, ['currency' => 'eur', 'source' => '7d']);
        return [$h, $b, skm_price_read_backoff($a->ctx, 'coingecko'), $a->readJson('budget')];
    };
    [$h, $b, $bo, $bud] = $xc25(true);
    check('XC2-5: Sperre waehrend des Wartens am Budgetlock: EUR/7d fragt nicht, bucht nicht (503)',
        $h['status'] === 503 && $b->count('market_chart') === 0 && ($bud['history'] ?? null) === 1);
    check('XC2-5: der Backoff bleibt (failCount 1, retryAt gesetzt, seq 1)',
        $bo === ['failCount' => 1, 'retryAt' => START_MS + 120000, 'seq' => 1]);
    [$h, $b, $bo, $bud] = $xc25(false);
    check('XC2-5 (Gegenprobe): ohne Fehler waehrend des Wartens fragt EUR/7d und bucht',
        $h['status'] === 200 && $b->count('market_chart') === 1 && ($bud['history'] ?? null) === 2 && $bo['failCount'] === 0);

    // XC2-6: die Frist laeuft waehrend der Buchung ab (Kontextuhr unter dem Budgetlock 12'001 ms weiter): kein Budget,
    // kein Backoff, kein Abruf, 503 bzw. letzter Stand.
    $t = env();
    $t->onNow = function (Env $e): void {
        if (!inCall('skm_price_budget_try_spend')) return;
        $e->onNow = null;
        $e->advance(SKM_PRICE_REQUEST_DEADLINE_MS + 1);
    };
    $h = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    $bo = skm_price_read_backoff($t->ctx, 'coingecko');
    check('XC2-6: Frist waehrend der Buchung abgelaufen: 503, kein Abruf, history-Zaehler 0, failCount 0',
        $h['status'] === 503 && $t->count('market_chart') === 0 && (($t->readJson('budget') ?? [])['history'] ?? 0) === 0
        && $bo['failCount'] === 0 && $bo['retryAt'] === 0);
    $t = env();
    $t->onNow = function (Env $e): void {
        if (!inCall('skm_price_budget_try_spend')) return;
        $e->onNow = null;
        $e->advance(SKM_PRICE_REQUEST_DEADLINE_MS - 1);
    };
    $h = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    check('XC2-6 (Gegenprobe): 1 ms vor der Frist wird gebucht und abgerufen',
        $h['status'] === 200 && $t->count('market_chart') === 1 && ($t->readJson('budget')['history'] ?? null) === 1);
    // Frist laeuft nach der Buchung, aber vor dem ersten Netzversuch ab: kein Anbieterfehler, und die eigene Buchung
    // wird zurueckgenommen (Review XC3-7: null Verbrauch vor dem ersten Netzversuch)
    $t = env();
    $t->onNow = function (Env $e): void {
        if (!inCall('skm_price_fetch_json')) return;
        $e->onNow = null;
        $e->advance(SKM_PRICE_REQUEST_DEADLINE_MS + 1);
    };
    $h = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    $bo = skm_price_read_backoff($t->ctx, 'coingecko');
    check('XC2-6/XC3-7: Frist vor dem ersten Netzversuch des Verlaufs: kein Abruf, kein Backoff, kein Verbrauch (503)',
        $h['status'] === 503 && $t->count('market_chart') === 0 && $bo['failCount'] === 0 && $bo['retryAt'] === 0
        && ($t->readJson('budget')['history'] ?? null) === 0);
    $t = env();
    $t->writeJson('rates', ['xlm' => ['at' => START_MS - 61000, 'values' => ['usd' => 0.1]]]);
    $ctx = $t->ctx;
    $ctx['deadline'] = START_MS;
    $r = skm_price_get($ctx);
    $bo = skm_price_read_backoff($t->ctx, 'coinbase');
    check('XC2-6: Frist schon vor dem Kursabruf um: kein Abruf, kein Backoff bei Coinbase, letzter Stand',
        $r['status'] === 200 && $t->count('coinbase') === 0 && $bo['failCount'] === 0 && $bo['retryAt'] === 0);
    $t = env('CG-test', fn(string $url) => str_contains($url, 'currency=XLM') ? ['status' => 500, 'body' => ''] : defaultResponse($url, START_MS));
    skm_price_get($t->ctx);
    check('XC2-6 (Gegenprobe): echter Fehler bei XLM setzt den Backoff', skm_price_read_backoff($t->ctx, 'coinbase')['failCount'] === 1);

    // XC2-7: unlesbare Budgetdatei am 18.12.: 503 ohne Abruf, Zustand festgehalten, Log nur einmal; am 01.01. UTC Abruf
    $t = env();
    file_put_contents($t->paths['budget'], '{');
    $h1 = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    $h2 = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    $unclearLogs = count(array_filter($t->logs, fn($l) => $l[0] === 'xlmPrice.budget.unclear'));
    check('XC2-7: Datei { am 18.12.: 503 ohne Abruf, festgehalten als erschoepfter Dezember',
        $h1['status'] === 503 && $h2['status'] === 503 && $t->count('market_chart') === 0
        && $t->readJson('budget') === ['month' => '2026-12', 'change' => 4600, 'history' => 4400]);
    check("XC2-7: Logzeile nur beim Festhalten, nicht bei jeder Anfrage ({$unclearLogs})", $unclearLogs === 1);
    $t->now = gmmktime(0, 0, 0, 1, 1, 2027) * 1000;
    $h = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    check('XC2-7: am 01.01. UTC wieder Abruf, Zaehler ab 1',
        $h['status'] === 200 && $t->count('market_chart') === 1 && $t->readJson('budget') === ['month' => '2027-01', 'change' => 0, 'history' => 1]);
    // Laesst sich nicht schreiben (Lock-Datei ist ein Ordner): Pause bleibt, Log wie bisher bei jeder Anfrage
    $t = env();
    file_put_contents($t->paths['budget'], '{');
    mkdir($t->paths['budget'] . '.lock');
    skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    $unclearLogs = count(array_filter($t->logs, fn($l) => $l === ['xlmPrice.budget.unclear', 'coingecko', 'history', 'paused']));
    check("XC2-7: nicht schreibbar: Pause bleibt, Datei unveraendert, Log je Anfrage ({$unclearLogs})",
        $t->count('market_chart') === 0 && file_get_contents($t->paths['budget']) === '{' && $unclearLogs === 2);

    // XC2-9: Verlaufsdatei mit Objekten statt Listen gilt als fehlend (Backoff aktiv, damit 503 ohne Abruf)
    $t9 = ['{"prices":{"point":{"0":%d,"1":0.5}}}' => 'prices als Objekt', '{"prices":[{"0":%d,"1":0.5}]}' => 'Zeile als Objekt',
        '{"prices":{"0":[%d,0.5]}}' => 'prices als Objekt mit Schluessel 0'];
    foreach ($t9 as $tpl => $label) {
        $t = env();
        $t->writeJson('backoff', ['coingecko' => ['failCount' => 1, 'retryAt' => START_MS + 60000]]);
        $entry = sprintf($tpl, START_MS - 60000);
        file_put_contents($t->paths['history'], '{"eur|24h":' . substr_replace($entry, '"at":' . START_MS . ',', 1, 0) . '}');
        $h = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
        check("XC2-9: Verlaufsdatei mit {$label} gilt als fehlend (503)", $h['status'] === 503 && $t->count('market_chart') === 0);
    }
    $t = env();
    $t->writeJson('backoff', ['coingecko' => ['failCount' => 1, 'retryAt' => START_MS + 60000]]);
    file_put_contents($t->paths['history'], '{"eur|24h":{"at":' . START_MS . ',"prices":[[' . (START_MS - 60000) . ',0.5]]}}');
    $h = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    check('XC2-9 (Gegenprobe): dieselbe Zeile als Liste wird ausgeliefert',
        $h['status'] === 200 && $h['body']['prices'] === [[START_MS - 60000, 0.5]]);
    // Ein Abruf einer anderen Quelle schreibt die Datei neu: ein Objekt in einem fremden Eintrag wird dabei keine Liste
    $t = env();
    file_put_contents($t->paths['history'], '{"usd|24h":{"at":' . START_MS . ',"prices":{"0":[' . (START_MS - 60000) . ',0.5]}}}');
    skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    $t->writeJson('backoff', ['coingecko' => ['failCount' => 1, 'retryAt' => START_MS + 60000]]);
    $h = skm_price_get_history($t->ctx, ['currency' => 'usd', 'source' => '24h']);
    check('XC2-9: Neuschreiben der Datei macht aus einem Objekt keine Liste (usd|24h bleibt fehlend)',
        $t->count('market_chart') === 1 && $h['status'] === 503);

    // --- Fix-Runde XC3 ---

    // XC3-6: zwei Kontexte mit gemeinsamen Dateien, drei Fehler, alte Sperre abgelaufen. B bucht EUR/7d; genau bevor B
    // unter dem Budgetlock die Backoff-Datei liest, vermerkt A den vierten Fehler (15 min) eine Millisekunde nach der
    // bis dahin gemessenen Zeit von B. Die Zeit laeuft dabei weiter (B misst danach mindestens diese Millisekunde).
    $xc36 = function (bool $withFailure): array {
        $a = env();
        $b = env();
        $b->usePaths(['backoff' => 'skmhook://' . $a->paths['backoff']] + $a->paths);
        $a->writeJson('backoff', ['coingecko' => ['failCount' => 3, 'retryAt' => START_MS, 'seq' => 3]]);
        HookFile::$onRead = function () use ($a, $b, $withFailure): void {
            if (!inCall('skm_price_budget_try_spend')) return;
            HookFile::$onRead = null;
            if (!$withFailure) return;
            $a->now = $b->now + 1;
            skm_price_note_failure($a->ctx, 'coingecko');
            $b->now = $a->now;
        };
        try {
            $h = skm_price_get_history($b->ctx, ['currency' => 'eur', 'source' => '7d']);
        } finally {
            HookFile::$onRead = null;
        }
        return [$h, $b, skm_price_read_backoff($a->ctx, 'coingecko'), $a->readJson('budget')];
    };
    [$h, $b, $bo, $bud] = $xc36(true);
    check('XC3-6: vierter Fehler 1 ms nach der Zeitmessung von B: B bucht nicht und fragt nicht (503)',
        $h['status'] === 503 && $b->count('market_chart') === 0 && (($bud ?? [])['history'] ?? 0) === 0);
    check('XC3-6: der 15-Minuten-Backoff bleibt (failCount 4, retryAt +900.001 ms, seq 4)',
        $bo === ['failCount' => 4, 'retryAt' => START_MS + 1 + SKM_PRICE_MAX_BACKOFF_MS, 'seq' => 4]);
    [$h, $b, $bo, $bud] = $xc36(false);
    check('XC3-6 (Gegenprobe): ohne neuen Fehler bucht B, fragt und hebt den alten Backoff auf',
        $h['status'] === 200 && $b->count('market_chart') === 1 && ($bud['history'] ?? null) === 1
        && $bo === ['failCount' => 0, 'retryAt' => 0, 'seq' => 3]);

    // XC3-7: In der Buchung liefert der erste Uhraufruf 11.999 ms, der naechste 12.000 ms nach dem Start: die Frist ist
    // vor dem Netzversuch um. Keine Buchung (Zaehler wie vorher), kein Abruf, kein Backoff.
    $xc37 = function (int $first, int $second): array {
        $t = env();
        $t->writeJson('budget', ['month' => '2026-12', 'change' => 3, 'history' => 7]);
        $t->onNow = function (Env $e) use ($first, $second): void {
            if (!inCall('skm_price_budget_try_spend')) return;
            $e->now = START_MS + $first;
            $e->onNow = function (Env $e) use ($second): void {
                $e->onNow = null;
                $e->now = START_MS + $second;
            };
        };
        $h = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
        return [$h, $t, $t->readJson('budget'), skm_price_read_backoff($t->ctx, 'coingecko')];
    };
    [$h, $t, $bud, $bo] = $xc37(11999, 12000);
    check('XC3-7: Uhr 11.999 ms, dann 12.000 ms: keine Buchung, kein Abruf, kein Backoff (503)',
        $h['status'] === 503 && $t->count('market_chart') === 0
        && $bud === ['month' => '2026-12', 'change' => 3, 'history' => 7] && $bo['failCount'] === 0 && $bo['retryAt'] === 0);
    [$h, $t, $bud, $bo] = $xc37(11998, 11999);
    check('XC3-7 (Gegenprobe): Uhr 11.998 ms, dann 11.999 ms: Buchung und Abruf (200, history 8)',
        $h['status'] === 200 && $t->count('market_chart') === 1 && $bud === ['month' => '2026-12', 'change' => 3, 'history' => 8]);
    // Ruecknahme nur der eigenen Buchung: dieselbe Art, derselbe Monat, Zaehler um 1, nie unter 0
    $t = env();
    $t->writeJson('budget', ['month' => '2026-12', 'change' => 3, 'history' => 9]);
    skm_price_budget_refund($t->ctx, 'history', '2026-12');
    $afterOwn = $t->readJson('budget');
    skm_price_budget_refund($t->ctx, 'history', '2026-11');
    $afterOtherMonth = $t->readJson('budget');
    $t->writeJson('budget', ['month' => '2026-12', 'change' => 0, 'history' => 9]);
    skm_price_budget_refund($t->ctx, 'change', '2026-12');
    check('XC3-7: Ruecknahme senkt nur die eigene Art um 1 (parallele Buchungen bleiben), anderer Monat und 0 bleiben',
        $afterOwn === ['month' => '2026-12', 'change' => 3, 'history' => 8]
        && $afterOtherMonth === ['month' => '2026-12', 'change' => 3, 'history' => 8]
        && $t->readJson('budget') === ['month' => '2026-12', 'change' => 0, 'history' => 9]);
    $t = env();
    file_put_contents($t->paths['budget'], '{');
    skm_price_budget_refund($t->ctx, 'history', '2026-12');
    check('XC3-7: Ruecknahme laesst einen unklaren Zustand unberuehrt', file_get_contents($t->paths['budget']) === '{');

    // XC3-8: unklares Budget am 31.12. 23:59 UTC, Antwort aus dem Cache bzw. im Backoff: festgehalten wird der Dezember,
    // am 01.01. 01:00 UTC wird neu abgerufen und ab 1 gezaehlt (wie Node mit normalizeBudget vor den Kurzschluessen).
    $dec31 = gmmktime(23, 59, 0, 12, 31, 2026) * 1000;
    $jan1 = gmmktime(1, 0, 0, 1, 1, 2027) * 1000;
    $xc38 = function (bool $backoff) use ($dec31, $jan1): array {
        $t = env();
        $t->now = $dec31;
        file_put_contents($t->paths['budget'], '{');
        if ($backoff) {
            $t->writeJson('backoff', ['coingecko' => ['failCount' => 1, 'retryAt' => $dec31 + 120000, 'seq' => 1]]);
        } else {
            $t->writeJson('history', ['eur|24h' => ['at' => $dec31 - 60000, 'prices' => [[$dec31 - 3600000, 0.1], [$dec31 - 120000, 0.11]]]]);
        }
        $h1 = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
        $held = $t->readJson('budget');
        $t->now = $jan1;
        $h2 = skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
        return [$h1, $held, $h2, $t, $t->readJson('budget')];
    };
    [$h1, $held, $h2, $t, $bud] = $xc38(false);
    check('XC3-8 Cache: 31.12. 23:59 Antwort 200 aus dem Cache, Datei haelt den Dezember fest',
        $h1['status'] === 200 && $h1['body']['at'] === $dec31 - 60000
        && $held === ['month' => '2026-12', 'change' => 4600, 'history' => 4400]);
    check('XC3-8 Cache: 01.01. 01:00 neuer Abruf, Zaehler ab 1',
        $h2['status'] === 200 && $t->count('market_chart') === 1 && $bud === ['month' => '2027-01', 'change' => 0, 'history' => 1]);
    [$h1, $held, $h2, $t, $bud] = $xc38(true);
    check('XC3-8 Backoff: 31.12. 23:59 im Backoff 503, Datei haelt den Dezember fest',
        $h1['status'] === 503 && $held === ['month' => '2026-12', 'change' => 4600, 'history' => 4400]);
    check('XC3-8 Backoff: 01.01. 01:00 neuer Abruf, Zaehler ab 1',
        $h2['status'] === 200 && $t->count('market_chart') === 1 && $bud === ['month' => '2027-01', 'change' => 0, 'history' => 1]);
    // Dasselbe beim Kurs: Kurs und Veraenderung frisch im Cache
    $t = env();
    $t->now = $dec31;
    file_put_contents($t->paths['budget'], '{');
    $t->writeJson('rates', ['xlm' => ['at' => $dec31 - 1000, 'values' => ['usd' => 0.1]]]);
    $t->writeJson('change', ['at' => $dec31 - 1000, 'values' => ['xlm' => ['usd' => 1.5]]]);
    $r1 = skm_price_get($t->ctx);
    $held = $t->readJson('budget');
    $t->now = $jan1;
    $r2 = skm_price_get($t->ctx);
    check('XC3-8 Kurs: 31.12. 23:59 aus dem Cache, Dezember festgehalten; 01.01. 01:00 Veraenderung neu, Zaehler ab 1',
        $r1['status'] === 200 && $held === ['month' => '2026-12', 'change' => 4600, 'history' => 4400]
        && $r2['status'] === 200 && $t->count('simple/price') === 1 && $t->readJson('budget') === ['month' => '2027-01', 'change' => 1, 'history' => 0]);

    // XC3-9: ganzzahliger float als Zeitpunkt gilt beim Lesen wie die ganze Zahl, auch vor dem Umschreiben der Datei
    check('XC3-9: Zeitpunkt als int oder ganzzahliger float bis 2^53-1, sonst nicht',
        skm_price_stored_at(1797602400000.0) === 1797602400000 && skm_price_stored_at(1797602400000) === 1797602400000
        && skm_price_stored_at(9007199254740991.0) === 9007199254740991
        && skm_price_stored_at(9007199254740992.0) === null && skm_price_stored_at(1797602400000.5) === null
        && skm_price_stored_at(0.0) === null && skm_price_stored_at(-1) === null && skm_price_stored_at(INF) === null
        && skm_price_stored_at('1797602400000') === null && skm_price_stored_at(true) === null);
    $t = env();
    file_put_contents($t->paths['history'], '{"usd|24h":{"at":' . START_MS . '.0,"prices":[[' . (START_MS - 60000) . ',0.5]]}}');
    $u1 = skm_price_get_history($t->ctx, ['currency' => 'usd', 'source' => '24h']);
    $callsBefore = $t->count('market_chart');
    skm_price_get_history($t->ctx, ['currency' => 'eur', 'source' => '24h']);
    $u2 = skm_price_get_history($t->ctx, ['currency' => 'usd', 'source' => '24h']);
    check('XC3-9 Verlauf: USD mit at als 1797602400000.0 gilt vor dem Speichern (200 aus der Datei, kein Abruf)',
        $u1['status'] === 200 && $u1['body']['at'] === START_MS && $callsBefore === 0);
    check('XC3-9 Verlauf: nach dem Speichern von EUR gilt USD unveraendert gleich',
        $u2 === $u1 && $t->count('market_chart') === 1);
    $t = env();
    $t->writeJson('backoff', ['coinbase' => ['failCount' => 1, 'retryAt' => START_MS + 60000, 'seq' => 1]]);
    file_put_contents($t->paths['rates'], '{"xlm":{"at":' . START_MS . ',"values":{"usd":0.1}},"xrp":{"at":' . START_MS . '.0,"values":{"usd":2.1}}}');
    $r1 = skm_price_get($t->ctx);
    $t->advance(61000);
    $t->handler = fn(string $url) => str_contains($url, 'currency=XRP') ? ['status' => 500, 'body' => ''] : defaultResponse($url, START_MS);
    $r2 = skm_price_get($t->ctx);
    check('XC3-9 Kurs: XRP mit at als float gilt vor und nach dem Umschreiben der Kursdatei gleich',
        ($r1['body']['rates']['xrp'] ?? null) === ['at' => START_MS, 'values' => ['usd' => 2.1]]
        && ($r2['body']['rates']['xrp'] ?? null) === ['at' => START_MS, 'values' => ['usd' => 2.1]]
        && $r2['body']['rates']['xlm']['at'] === START_MS + 61000);

    // XC3-14: frisches XLM, die Frist laeuft beim ersten Abruf der Veraenderung (simple/price) lokal ab: Kurs 200, kein
    // Abruf bei CoinGecko, beide Zaehler unveraendert, kein Backoff. Gegenprobe: echter Anbieterfehler setzt den Backoff.
    $xc314 = function (bool $providerError): array {
        $t = env('CG-test', $providerError
            ? fn(string $url) => str_contains($url, 'simple/price') ? ['status' => 500, 'body' => ''] : defaultResponse($url, START_MS)
            : null);
        $t->writeJson('rates', ['xlm' => ['at' => START_MS, 'values' => ['usd' => 0.1]]]);
        $t->writeJson('budget', ['month' => '2026-12', 'change' => 5, 'history' => 7]);
        if (!$providerError) {
            $t->onNow = function (Env $e): void {
                if (!inCall('skm_price_fetch_json')) return;
                $e->onNow = null;
                $e->advance(SKM_PRICE_REQUEST_DEADLINE_MS + 1);
            };
        }
        $r = skm_price_get($t->ctx);
        return [$r, $t, $t->readJson('budget'), skm_price_read_backoff($t->ctx, 'coingecko')];
    };
    [$r, $t, $bud, $bo] = $xc314(false);
    check('XC3-14: lokaler Fristablauf bei der Veraenderung: Kurs 200, kein Abruf bei CoinGecko, Zaehler unveraendert, kein Backoff',
        $r['status'] === 200 && $r['body']['rates']['xlm']['at'] === START_MS && $t->count('coingecko') === 0
        && $bud === ['month' => '2026-12', 'change' => 5, 'history' => 7] && $bo['failCount'] === 0 && $bo['retryAt'] === 0);
    [$r, $t, $bud, $bo] = $xc314(true);
    check('XC3-14 (Gegenprobe): Anbieterfehler bei der Veraenderung setzt den Backoff (gebucht, failCount 1)',
        $r['status'] === 200 && $t->count('simple/price') === 1 && $bud['change'] === 6 && $bo['failCount'] === 1);
} finally {
    foreach ($envs as $e) $e->cleanup();
}

// --- Route ueber den eingebauten PHP-Server ---

const TEST_PORT = 3914;
const BASE = 'http://127.0.0.1:' . TEST_PORT . '/api/price';

function send(string $method, string $url, array $headers = []): array {
    $ch = curl_init($url);
    $resHeaders = [];
    curl_setopt_array($ch, [
        CURLOPT_CUSTOMREQUEST => $method,
        CURLOPT_NOBODY => $method === 'HEAD',
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 30,
        CURLOPT_HEADERFUNCTION => function ($ch, string $line) use (&$resHeaders): int {
            $p = strpos($line, ':');
            if ($p !== false) $resHeaders[strtolower(trim(substr($line, 0, $p)))] = trim(substr($line, $p + 1));
            return strlen($line);
        },
    ]);
    $raw = (string)curl_exec($ch);
    return ['status' => (int)curl_getinfo($ch, CURLINFO_HTTP_CODE), 'raw' => $raw, 'body' => json_decode($raw, true), 'headers' => $resHeaders];
}

$apiDir = sys_get_temp_dir() . '/skm-price-route-' . bin2hex(random_bytes(4));
mkdir($apiDir . '/data', 0775, true);
foreach (glob(__DIR__ . '/../api/*.php') as $file) {
    if (basename($file) !== '_config.php') copy($file, $apiDir . '/' . basename($file));
}
file_put_contents($apiDir . '/_config.php', "<?php\nreturn ['COINGECKO_DEMO_API_KEY' => 'CG-route'];\n");
file_put_contents($apiDir . '/router.php', <<<'PHP'
<?php
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?? '/';
if (preg_match('#^/api/price($|/)#', $path)) { require __DIR__ . '/price.php'; return true; }
http_response_code(404);
echo '{}';
return true;
PHP);
$nowMs = (int)floor(microtime(true) * 1000);
$data = $apiDir . '/data';
// Beide Quellen im Backoff (14 min): der Server ruft in diesem Test nie nach aussen.
file_put_contents($data . '/xlm_price_backoff.json', json_encode([
    'coinbase' => ['failCount' => 3, 'retryAt' => $nowMs + 14 * 60 * 1000],
    'coingecko' => ['failCount' => 3, 'retryAt' => $nowMs + 14 * 60 * 1000],
]));
file_put_contents($data . '/xlm_price_rates.json', json_encode([
    'xlm' => ['at' => $nowMs, 'values' => ['usd' => 0.114245, 'eur' => 0.106891]],
    'xrp' => ['at' => $nowMs, 'values' => ['usd' => 2.1, 'rub' => 170]],
]));
file_put_contents($data . '/xlm_price_history.json', json_encode([
    'eur|7d' => ['at' => $nowMs, 'prices' => [[$nowMs - 3600000, 0.1], [$nowMs - 60000, 0.11]]],
    'eur|24h' => ['at' => $nowMs, 'prices' => [[$nowMs - 3600000, 0.1], [$nowMs - 60000, 0.11]]],
]));

$server = proc_open(
    [PHP_BINARY, '-S', '127.0.0.1:' . TEST_PORT, $apiDir . '/router.php'],
    [1 => ['file', '/dev/null', 'w'], 2 => ['file', $apiDir . '/server.log', 'w']],
    $pipes,
    $apiDir,
    array_merge(getenv(), [
        'XLM_PRICE_RATES_PATH' => $data . '/xlm_price_rates.json',
        'XLM_PRICE_CHANGE_PATH' => $data . '/xlm_price_change.json',
        'XLM_PRICE_HISTORY_PATH' => $data . '/xlm_price_history.json',
        'XLM_PRICE_BUDGET_PATH' => $data . '/xlm_price_budget.json',
        'XLM_PRICE_BACKOFF_PATH' => $data . '/xlm_price_backoff.json',
    ])
);

try {
    $ready = false;
    for ($i = 0; $i < 100 && !$ready; $i++) {
        $socket = @fsockopen('127.0.0.1', TEST_PORT);
        if ($socket) { fclose($socket); $ready = true; } else { usleep(100000); }
    }
    check('sanity: PHP-Server laeuft', $ready);

    $r = send('GET', BASE . '/xlm');
    check('Route: GET /api/price/xlm 200', $r['status'] === 200);
    check('Route: Body mit Kurs, XRP und change null', ($r['body']['rates']['xlm']['values']['usd'] ?? null) === 0.114245
        && ($r['body']['rates']['xrp']['values']['rub'] ?? null) === 170 && array_key_exists('change', $r['body']) && $r['body']['change'] === null);
    check('Route: Cache-Control public, max-age=30', ($r['headers']['cache-control'] ?? '') === 'public, max-age=30');
    check('Route: Security-Header (CSP) und JSON', str_contains($r['headers']['content-security-policy'] ?? '', "default-src 'none'")
        && str_starts_with($r['headers']['content-type'] ?? '', 'application/json'));
    $etag = $r['headers']['etag'] ?? '';
    check('Route: ETag gesetzt', $etag !== '' && $etag === skm_price_etag($r['raw']));
    $again = send('GET', BASE . '/xlm', ['If-None-Match: ' . $etag]);
    check('Route: If-None-Match mit passendem ETag 304 ohne Body', $again['status'] === 304 && $again['raw'] === '');
    check('Route: If-None-Match mit fremdem ETag 200', send('GET', BASE . '/xlm', ['If-None-Match: W/"x"'])['status'] === 200);
    check('Route: If-None-Match mit Cache-Control: no-cache 200', send('GET', BASE . '/xlm', ['If-None-Match: ' . $etag, 'Cache-Control: no-cache'])['status'] === 200);
    $head = send('HEAD', BASE . '/xlm');
    check('Route: HEAD 200 ohne Body', $head['status'] === 200 && $head['raw'] === '');
    $post = send('POST', BASE . '/xlm');
    check('Route: POST 404 no-store', $post['status'] === 404 && ($post['headers']['cache-control'] ?? '') === 'no-store');
    check('Route: unbekannter Pfad 404', send('GET', BASE . '/btc')['status'] === 404);
    check('Route: fremde Origin 403', send('GET', BASE . '/xlm', ['Origin: https://evil.example'])['status'] === 403);

    $bad = send('GET', BASE . '/xlm/history?currency=eur&source=30d');
    check('Route: Verlauf mit fremder Quelle 400 invalid_request', $bad['status'] === 400 && $bad['body'] === ['ok' => false, 'error' => 'invalid_request']);
    check('Route: 400 no-store ohne Retry-After und ohne ETag', ($bad['headers']['cache-control'] ?? '') === 'no-store' && !isset($bad['headers']['retry-after']) && !isset($bad['headers']['etag']));
    check('Route: Verlauf mit doppelter Waehrung 400', send('GET', BASE . '/xlm/history?currency=eur&currency=eur&source=7d')['status'] === 400);
    $extra = send('GET', BASE . '/xlm?currency=eur');
    check('Route: Kurs mit Parameter 400 invalid_request, no-store (XC-16)', $extra['status'] === 400
        && $extra['body'] === ['ok' => false, 'error' => 'invalid_request'] && ($extra['headers']['cache-control'] ?? '') === 'no-store');
    check('Route: Verlauf mit zusaetzlichem Parameter 400 (XC-16)', send('GET', BASE . '/xlm/history?currency=eur&source=7d&other=1')['status'] === 400);
    foreach (['/xlm?=1', '/xlm?[]=1', '/xlm?%5B%5D=1', '/xlm/history?currency=eur&source=7d&=1'] as $q) {
        $r = send('GET', BASE . $q);
        check("Route: {$q} 400 invalid_request, no-store (XC2-11)", $r['status'] === 400
            && $r['body'] === ['ok' => false, 'error' => 'invalid_request'] && ($r['headers']['cache-control'] ?? '') === 'no-store');
    }
    check('Route (Gegenprobe XC2-11): /xlm? und /xlm?& 200, Verlauf mit & am Ende 200',
        send('GET', BASE . '/xlm?')['status'] === 200 && send('GET', BASE . '/xlm?&')['status'] === 200
        && send('GET', BASE . '/xlm/history?currency=eur&source=7d&')['status'] === 200);
    check('Route: Deploy-Probe currency=eur&source=x weiterhin 400 invalid_request',
        send('GET', BASE . '/xlm/history?currency=eur&source=x')['body'] === ['ok' => false, 'error' => 'invalid_request']);
    // XC3-10: Werte aus den geprueften Paaren der rohen Query, auch hinter 999 leeren Segmenten (wie Node mit fromRaw)
    $empty = str_repeat('&', 999);
    $many = send('GET', BASE . '/xlm/history?' . $empty . 'currency=eur&source=24h');
    check('Route (XC3-10): 999 leere Segmente vor currency=eur&source=24h ergeben 200 mit dem Verlauf',
        $many['status'] === 200 && count($many['body']['prices'] ?? []) === 2);
    $manyBad = send('GET', BASE . '/xlm/history?' . $empty . 'currency=eur&source=bad');
    check('Route (XC3-10): dieselbe Anfrage mit source=bad 400 invalid_request',
        $manyBad['status'] === 400 && $manyBad['body'] === ['ok' => false, 'error' => 'invalid_request']);
    check('Route (XC3-10): Kurs mit 999 leeren Segmenten 200, mit einem Parameter dahinter 400',
        send('GET', BASE . '/xlm?' . $empty)['status'] === 200 && send('GET', BASE . '/xlm?' . $empty . 'currency=eur')['status'] === 400);
    $hist = send('GET', BASE . '/xlm/history?currency=eur&source=7d');
    check('Route: Verlauf 200 mit Cache-Control public, max-age=300', $hist['status'] === 200 && ($hist['headers']['cache-control'] ?? '') === 'public, max-age=300'
        && count($hist['body']['prices'] ?? []) === 2 && isset($hist['headers']['etag']));
    $miss = send('GET', BASE . '/xlm/history?currency=usd&source=24h');
    $retry = (int)($miss['headers']['retry-after'] ?? 0);
    check('Route: Verlauf ohne Stand 503 history_unavailable', $miss['status'] === 503 && $miss['body'] === ['ok' => false, 'error' => 'history_unavailable']);
    check('Route: 503 no-store mit Retry-After aus dem Backoff', ($miss['headers']['cache-control'] ?? '') === 'no-store' && $retry > 800 && $retry <= 840);

    $all200 = true;
    for ($i = 0; $i < 150; $i++) {
        if (send('GET', BASE . '/xlm')['status'] !== 200) $all200 = false;
    }
    check('Route: 150 Anfragen hintereinander alle 200, kein 429 (kein Limit je IP)', $all200);

    unlink($data . '/xlm_price_rates.json');
    $none = send('GET', BASE . '/xlm');
    check('Route: ohne Kurs 503 price_unavailable mit Retry-After, no-store',
        $none['status'] === 503 && ($none['body']['error'] ?? '') === 'price_unavailable'
        && (int)($none['headers']['retry-after'] ?? 0) > 0 && ($none['headers']['cache-control'] ?? '') === 'no-store');
    check('Route: kein Abruf nach aussen (Budget unberuehrt, keine Veraenderung geschrieben)',
        !is_file($data . '/xlm_price_budget.json') && !is_file($data . '/xlm_price_change.json'));
    $log = (string)@file_get_contents($apiDir . '/server.log');
    check('Route: keine PHP-Warnungen im Server-Log', !preg_match('/(Warning|Notice|Deprecated|Fatal)/', $log));
} finally {
    proc_terminate($server);
    proc_close($server);
    foreach (glob($apiDir . '/{,.}*/{,.}*', GLOB_BRACE) ?: [] as $f) if (is_file($f)) @unlink($f);
    foreach (glob($apiDir . '/{,.}*', GLOB_BRACE) ?: [] as $f) if (is_file($f)) @unlink($f);
    @rmdir($apiDir . '/data');
    @rmdir($apiDir);
}

if ($failedNames) {
    echo "\nGescheitert:\n";
    foreach ($failedNames as $name) echo "  \xE2\x9C\x98 {$name}\n";
}
echo "\n{$passed} passed, {$failed} failed\n";
exit($failed === 0 ? 0 : 1);
