<?php
// DF-6: IDN-Hosts im SSRF-Schutz (api/ssrfGuard.php). Belegt, dass curl und der Stream-Weg nur die ASCII-URL aus
// resolve_safe_fetch_target sehen und der Pin (CURLOPT_RESOLVE) genau diesen Host hat. Echtes curl gegen einen
// lokalen php -S auf 127.0.0.1 mit Namen unter .invalid: die lassen sich nicht aufloesen, eine erfolgreiche
// Verbindung beweist also, dass curl den Pin benutzt und nicht selbst aufgeloest hat. Kein Netz ausserhalb.
// Namensfaelle (Umwandlung, Paritaet mit Node): Teil names in test/assets/dns-responses.json, test/dnsResolve.test.php.
//
// Run with: php test/idnPinning.test.php
declare(strict_types=1);

require __DIR__ . '/../api/ssrfGuard.php';

$passed = 0;
$failed = 0;

function check(string $description, bool $condition): void {
    global $passed, $failed, $failedNames;
    if ($condition) {
        $passed++;
        echo "\xE2\x9C\x94 {$description}\n";
    } else {
        $failed++; $failedNames[] = $description;
        echo "\xE2\x9C\x98 {$description}\n";
    }
}

function thrown(callable $fn): ?string {
    try {
        $fn();
        return null;
    } catch (\Throwable $e) {
        return $e->getMessage();
    }
}

$isAscii = fn(string $s): bool => (bool)preg_match('/^[\x21-\x7e]+\z/', $s);

// Resolver nur fuer den Test: zeichnet den Host auf, pinnt auf 127.0.0.1 (resolve_safe_host wuerde das sperren).
// Er ersetzt resolve_safe_host ganz, also auch die localhost-Sperre; die wird ueber den echten Weg geprueft.
$asked = [];
$toLocal = function (string $host) use (&$asked): array {
    $asked[] = $host;
    return ['address' => '127.0.0.1', 'family' => 4];
};

// --- Lokaler Server: gibt Host-Header und Anfragepfad zurueck -------------------------------
$dir = sys_get_temp_dir() . '/skm-idn-' . bin2hex(random_bytes(4));
mkdir($dir, 0775, true);
// /redir?to=... antwortet mit 302 und dieser Location (Weiterleitungen ueber CURLINFO_REDIRECT_URL, IDN-6).
file_put_contents($dir . '/router.php', '<?php if (str_starts_with($_SERVER["REQUEST_URI"], "/redir")) { header("Location: " . $_GET["to"], true, 302); exit; }'
    . ' header("Content-Type: text/plain"); echo $_SERVER["HTTP_HOST"] ?? "", " ", $_SERVER["REQUEST_URI"];');

// Freier Port mit Wiederholung (zwischen Pruefen und Binden kann ein anderer Prozess ihn nehmen, IDN-7);
// stderr von php -S in eine Datei, die bei einem Fehlstart ausgegeben wird.
$server = null;
$port = 0;
$ready = false;
for ($try = 0; $try < 5 && !$ready; $try++) {
    $probe = stream_socket_server('tcp://127.0.0.1:0');
    $port = (int)substr((string)strrchr(stream_socket_get_name($probe, false), ':'), 1);
    fclose($probe);
    $server = proc_open([PHP_BINARY, '-S', '127.0.0.1:' . $port, $dir . '/router.php'],
        [1 => ['file', '/dev/null', 'w'], 2 => ['file', $dir . '/server.err', 'w']], $pipes, $dir);
    for ($i = 0; $i < 60 && !$ready && proc_get_status($server)['running']; $i++) {
        $sock = @fsockopen('127.0.0.1', $port);
        if ($sock) { fclose($sock); $ready = true; } else { usleep(50000); }
    }
    if (!$ready) {
        proc_terminate($server);
        proc_close($server);
    }
}

try {
    check('lokaler Testserver laeuft', $ready);
    if (!$ready) echo (string)@file_get_contents($dir . '/server.err');

    $runCurl = function (array $target) use ($port): array {
        $opts = skm_curl_fetch_options($target, 'text/plain', ['X-Test: 1'], false, 5000);
        $ch = curl_init();
        curl_setopt_array($ch, $opts + [CURLOPT_RETURNTRANSFER => true]);
        // Schlaegt der Pin fehl, soll curl nicht ueber den System-Resolver nach aussen fragen (IDN-7); nur wo
        // libcurl das kann (c-ares), sonst bleibt es beim roten Test.
        if (defined('CURLOPT_DNS_SERVERS')) @curl_setopt($ch, CURLOPT_DNS_SERVERS, '127.0.0.1:9');
        $body = curl_exec($ch);
        $info = ['body' => $body, 'errno' => curl_errno($ch), 'ip' => curl_getinfo($ch, CURLINFO_PRIMARY_IP), 'opts' => $opts];
        curl_close($ch);
        return $info;
    };

    $cases = [
        ['müller.invalid', 'xn--mller-kva.invalid'],
        ['MÜLLER.invalid', 'xn--mller-kva.invalid'],
        ['müller.invalid.', 'xn--mller-kva.invalid.'],
        ['bücher' . "\u{3002}" . 'invalid', 'xn--bcher-kva.invalid'],
        ['Pin-Test.invalid', 'Pin-Test.invalid'],
        ['pin-test.invalid.', 'pin-test.invalid.'],
    ];
    foreach ($cases as [$input, $ascii]) {
        $asked = [];
        $target = resolve_safe_fetch_target("http://{$input}:{$port}/p/x?q=1#frag", null, $toLocal);
        $expectedUrl = "http://{$ascii}:{$port}/p/x?q=1";
        check("{$input}: DNS fragt nur den ASCII-Host {$ascii}", $asked === [$ascii]);
        check("{$input}: neue URL mit ASCII-Host, ohne Anker", $target['url'] === $expectedUrl && $target['host'] === $ascii);
        $r = $runCurl($target);
        $urlHost = (string)parse_url((string)$r['opts'][CURLOPT_URL], PHP_URL_HOST);
        check("{$input}: CURLOPT_URL ist die neue URL, Host ASCII",
            $r['opts'][CURLOPT_URL] === $target['url'] && $urlHost === $ascii && $isAscii($urlHost));
        check("{$input}: CURLOPT_RESOLVE hat genau diesen Host", $r['opts'][CURLOPT_RESOLVE] === ["{$ascii}:{$port}:127.0.0.1"]);
        check("{$input}: curl verbindet ueber den Pin (kein zweiter Lookup), Host-Header ASCII (" . json_encode($r['body']) . ')',
            $r['errno'] === 0 && $r['ip'] === '127.0.0.1' && is_string($r['body']) && str_starts_with($r['body'], "{$ascii}:{$port} /p/"));

        [$pinnedUrl, $ctx] = skm_stream_fetch_request($target, 'text/plain', ['X-Test: 1'], 5000);
        check("{$input}: Stream-Weg: URL auf die Adresse, Host-Header und peer_name ASCII",
            $pinnedUrl === "http://127.0.0.1:{$port}/p/x?q=1"
            && strpos($ctx['http']['header'], "\r\nHost: {$ascii}:{$port}\r\n") !== false
            && $ctx['ssl']['peer_name'] === $ascii);
        $fp = @fopen($pinnedUrl, 'rb', false, stream_context_create($ctx));
        $body = $fp ? stream_get_contents($fp) : false;
        if ($fp) fclose($fp);
        check("{$input}: Stream-Weg sendet den ASCII-Host", is_string($body) && str_starts_with($body, "{$ascii}:{$port} "));
    }

    // Standardport: Host-Header ohne Port, URL ohne Port.
    $t = resolve_safe_fetch_target('https://müller.example/x', null, $toLocal);
    check('Standardport: URL und Host-Header ohne Port', $t['url'] === 'https://xn--mller-kva.example/x' && $t['hostHeader'] === 'xn--mller-kva.example');
    $t = resolve_safe_fetch_target('https://müller.example:443/x', null, $toLocal);
    check('Port angegeben: bleibt in der URL', $t['url'] === 'https://xn--mller-kva.example:443/x' && $t['port'] === 443);
    $t = resolve_safe_fetch_target('https://müller.example', null, $toLocal);
    check('ohne Pfad: /', $t['url'] === 'https://xn--mller-kva.example/');
    $t = resolve_safe_fetch_target('https://[2001:db8::1]:8443/x', null, fn() => ['address' => '2001:db8::1', 'family' => 6]);
    check('IPv6-Literal mit Klammern unveraendert', $t['url'] === 'https://[2001:db8::1]:8443/x' && $t['host'] === '[2001:db8::1]');

    // IDN-6: Weiterleitung wie im echten Ablauf: curl liefert CURLINFO_REDIRECT_URL, dann skm_next_redirect_url und
    // wieder resolve_safe_fetch_target. Je nach libcurl dekodiert curl % im Host; das Ergebnis laeuft durch dieselbe
    // Pruefung. Erlaubt ist je Fall nur, was unten steht (ein ASCII-Host oder eine Sperre).
    $redirect = function (string $location) use ($port, $toLocal, &$asked, $runCurl): array {
        $base = resolve_safe_fetch_target("http://müller.invalid:{$port}/redir?to=" . rawurlencode($location), null, $toLocal);
        $ch = curl_init();
        curl_setopt_array($ch, skm_curl_fetch_options($base, 'text/plain', [], false, 5000) + [CURLOPT_RETURNTRANSFER => true]);
        curl_exec($ch);
        $status = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $raw = (string)curl_getinfo($ch, CURLINFO_REDIRECT_URL);
        curl_close($ch);
        $asked = [];
        try {
            $nextUrl = skm_next_redirect_url($base['url'], $raw);
            // Echter Weg mit abgelaufener Frist: alle Sperren (auch localhost), aber keine Abfrage; timeout = bestanden.
            $real = thrown(fn() => resolve_safe_fetch_target($nextUrl, microtime(true) - 1));
            if ($real !== 'timeout') return ['status' => $status, 'raw' => $raw, 'error' => $real, 'asked' => []];
            $next = resolve_safe_fetch_target($nextUrl, null, $toLocal);
            return ['status' => $status, 'raw' => $raw, 'host' => $next['host'], 'url' => $next['url'], 'asked' => $asked];
        } catch (Throwable $e) {
            return ['status' => $status, 'raw' => $raw, 'error' => $e->getMessage(), 'asked' => $asked];
        }
    };
    $r = $redirect('https://bücher.invalid/c');
    check('Weiterleitung (curl) auf UTF-8-Host: ASCII-Host, so gefragt (' . $r['raw'] . ')',
        $r['status'] === 302 && ($r['host'] ?? '') === 'xn--bcher-kva.invalid' && $r['asked'] === ['xn--bcher-kva.invalid']);
    $r = $redirect('https://b%C3%BCcher.invalid/c');
    check('Weiterleitung (curl) mit %-kodiertem IDN-Host: ASCII-Host oder abgelehnt (' . $r['raw'] . ')',
        ($r['host'] ?? null) === 'xn--bcher-kva.invalid' || (($r['error'] ?? '') === 'ssrf_blocked_unresolved' && $r['asked'] === []));
    $r = $redirect('https://%EF%BD%8C%EF%BD%8F%EF%BD%83%EF%BD%81%EF%BD%8C%EF%BD%88%EF%BD%8F%EF%BD%93%EF%BD%94/x');
    check('Weiterleitung (curl) auf %-kodiertes Unicode-localhost: gesperrt (' . ($r['error'] ?? 'kein Fehler') . ')',
        in_array($r['error'] ?? '', ['ssrf_blocked_localhost', 'ssrf_blocked_unresolved'], true) && $r['asked'] === []);
    $r = $redirect('https://a%40b.invalid/x');
    check('Weiterleitung (curl) mit %40 im Host: abgelehnt', isset($r['error']) && $r['asked'] === []);
    $r = $redirect('c?x=1');
    check('Weiterleitung (curl) relativ: Basis ist die ASCII-URL',
        ($r['error'] ?? '') === 'ssrf_blocked_scheme' && str_starts_with($r['raw'], "http://xn--mller-kva.invalid:{$port}/c?x=1"));
    $r = $redirect('https://ｌｏｃａｌｈｏｓｔ/x');
    check('Weiterleitung (curl) auf Unicode-localhost: gesperrt', ($r['error'] ?? '') === 'ssrf_blocked_localhost' && $r['asked'] === []);
} finally {
    proc_terminate($server);
    proc_close($server);
    array_map('unlink', glob($dir . '/*') ?: []);
    @rmdir($dir);
}

// --- TLS: curl und Stream-Weg pruefen das Zertifikat gegen den ASCII-Host (SNI, peer_name), IDN-7 ---------
$tlsDir = sys_get_temp_dir() . '/skm-idn-tls-' . bin2hex(random_bytes(4));
mkdir($tlsDir, 0775, true);
$makeCert = function (string $name) use ($tlsDir): array {
    file_put_contents("{$tlsDir}/ssl.cnf", "[req]\ndistinguished_name=dn\n[dn]\n[ext]\nsubjectAltName=DNS:{$name}\n"
        . "basicConstraints=critical,CA:TRUE\nkeyUsage=digitalSignature,keyCertSign\nextendedKeyUsage=serverAuth\n");
    $cfg = ['config' => "{$tlsDir}/ssl.cnf", 'x509_extensions' => 'ext', 'digest_alg' => 'sha256',
        'private_key_type' => OPENSSL_KEYTYPE_EC, 'curve_name' => 'prime256v1'];
    $key = openssl_pkey_new($cfg);
    $crt = openssl_csr_sign(openssl_csr_new(['commonName' => $name], $key, $cfg), null, $key, 2, $cfg, random_int(1, PHP_INT_MAX));
    openssl_x509_export($crt, $pem);
    openssl_pkey_export($key, $keyPem, null, $cfg);
    $file = "{$tlsDir}/" . md5($name);
    file_put_contents("{$file}.pem", $pem . $keyPem);
    file_put_contents("{$file}.ca", $pem);
    return ["{$file}.pem", "{$file}.ca"];
};
$tlsFetch = function (string $certName, string $input) use ($makeCert, $toLocal): array {
    [$pem, $ca] = $makeCert($certName);
    $proc = proc_open([PHP_BINARY, __DIR__ . '/helpers/tlsEchoServer.php', $pem], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    $tlsPort = (int)trim((string)fgets($pipes[1]));
    try {
        $target = resolve_safe_fetch_target("https://{$input}:{$tlsPort}/x", null, $toLocal);
        $ch = curl_init();
        curl_setopt_array($ch, skm_curl_fetch_options($target, 'text/plain', [], true, 5000) + [CURLOPT_RETURNTRANSFER => true, CURLOPT_CAINFO => $ca]);
        $curlBody = curl_exec($ch);
        $curlErr = curl_errno($ch);
        curl_close($ch);
        [$pinnedUrl, $ctx] = skm_stream_fetch_request($target, 'text/plain', [], 5000);
        $ctx['ssl']['cafile'] = $ca;
        $fp = @fopen($pinnedUrl, 'rb', false, stream_context_create($ctx));
        $streamBody = $fp ? stream_get_contents($fp) : false;
        if ($fp) fclose($fp);
        return ['port' => $tlsPort, 'curl' => $curlBody, 'curlErr' => $curlErr, 'stream' => $streamBody];
    } finally {
        proc_terminate($proc);
        proc_close($proc);
    }
};
try {
    $r = $tlsFetch('xn--mller-kva.invalid', 'müller.invalid');
    check('TLS curl: Zertifikat fuer den ASCII-Host passt, Host-Header ASCII (Fehler ' . $r['curlErr'] . ')',
        $r['curlErr'] === 0 && $r['curl'] === "xn--mller-kva.invalid:{$r['port']}");
    check('TLS Stream-Weg: peer_name ASCII, Zertifikat passt', $r['stream'] === "xn--mller-kva.invalid:{$r['port']}");
    $r = $tlsFetch('other.invalid', 'müller.invalid');
    check('TLS Gegenprobe: Zertifikat fuer anderen Namen wird abgelehnt (curl und Stream)',
        in_array($r['curlErr'], [51, 60], true) && $r['stream'] === false); // CURLE_PEER_FAILED_VERIFICATION (60, frueher 51)
} finally {
    array_map('unlink', glob($tlsDir . '/*') ?: []);
    @rmdir($tlsDir);
}

// --- Weiterleitungen: Basis ist die ASCII-URL, das Ziel laeuft wieder durch die Umwandlung ---
$asked = [];
$first = resolve_safe_fetch_target('https://müller.example/a/b', null, $toLocal);
$next = skm_next_redirect_url($first['url'], 'https://bücher.example/c');
$second = resolve_safe_fetch_target($next, null, $toLocal);
check('Weiterleitung auf IDN-Host: umgewandelt und so gefragt',
    $second['url'] === 'https://xn--bcher-kva.example/c' && $asked === ['xn--mller-kva.example', 'xn--bcher-kva.example']);
$rel = skm_next_redirect_url($first['url'], 'c?x=1');
check('relative Weiterleitung auf Basis der ASCII-URL', $rel === 'https://xn--mller-kva.example/a/c?x=1');
check('Weiterleitung auf Unicode-localhost: gesperrt',
    thrown(fn() => resolve_safe_fetch_target(skm_next_redirect_url($first['url'], 'https://ｌｏｃａｌｈｏｓｔ/x'))) === 'ssrf_blocked_localhost');

// --- fetch_url: localhost nach Umwandlung gesperrt, % abgelehnt (vor jeder Abfrage) ---------
check('fetch_url: Unicode-Form von localhost gesperrt', thrown(fn() => fetch_url('https://ⓛⓞⓒⓐⓛⓗⓞⓢⓣ/x', 'text/plain', 2)) === 'ssrf_blocked_localhost');
check('fetch_url: Unicode-Form von sub.localhost gesperrt', thrown(fn() => fetch_url('https://sub.ｌｏｃａｌｈｏｓｔ/x', 'text/plain', 2)) === 'ssrf_blocked_localhost');
check('fetch_url: % im Host abgelehnt', thrown(fn() => fetch_url('https://ü%41.example/x', 'text/plain', 2)) === 'ssrf_blocked_unresolved');
// IDN-5: Zugangsdaten und Steuerzeichen werden abgelehnt statt still entfernt bzw. ersetzt.
$asked = [];
check('Zugangsdaten in der URL abgelehnt', thrown(fn() => resolve_safe_fetch_target('https://user:pw@müller.example/x', null, $toLocal)) === 'ssrf_blocked_invalid_url'
    && thrown(fn() => resolve_safe_fetch_target('https://user@example.com/x', null, $toLocal)) === 'ssrf_blocked_invalid_url' && $asked === []);
$ctrlOk = true;
foreach (["https://example.com/x\ty", "https://example.com/x\r\nHost: evil", "https://example.com/x\x01y", "https://exa\x00mple.com/x", "https://example.com/x\x7f"] as $bad) {
    if (thrown(fn() => resolve_safe_fetch_target($bad, null, $toLocal)) !== 'ssrf_blocked_invalid_url') $ctrlOk = false;
}
check('Steuerzeichen in der URL abgelehnt', $ctrlOk && $asked === []);
check('Vollbreiten-@ und -IPv6 nach Umwandlung abgelehnt (IDN-1)',
    thrown(fn() => resolve_safe_fetch_target('https://a．com＠b.com/x', null, $toLocal)) === 'ssrf_blocked_unresolved'
    && thrown(fn() => resolve_safe_fetch_target('https://２００１：ｄｂ８：：１/x', null, $toLocal)) === 'ssrf_blocked_unresolved' && $asked === []);
check('endet mit Zahl: keine Abfrage (IDN-2)',
    thrown(fn() => fetch_url('https://127.1/x', 'text/plain', 2)) === 'ssrf_blocked_unresolved'
    && thrown(fn() => fetch_url('https://１２７.１/x', 'text/plain', 2)) === 'ssrf_blocked_unresolved'
    && thrown(fn() => fetch_url('https://0x7f.1/x', 'text/plain', 2)) === 'ssrf_blocked_unresolved');
$asked = [];
check('% im Host: keine Abfrage', thrown(fn() => resolve_safe_fetch_target('https://a%2e.example/x', null, $toLocal)) === 'ssrf_blocked_unresolved' && $asked === []);
check('ungueltiger IDN-Host (Bidi): keine Abfrage', thrown(fn() => resolve_safe_fetch_target("https://1\u{05d0}.example/x", null, $toLocal)) === 'ssrf_blocked_unresolved' && $asked === []);

// --- fetch_url nutzt nur die neue URL ------------------------------------------------------
$src = (string)file_get_contents(__DIR__ . '/../api/ssrfGuard.php');
check('fetch_url: curl-Optionen und Stream-Anfrage nur aus $target',
    strpos($src, 'skm_curl_fetch_options($target, $acceptHeader, $extraHeaders, $httpsOnly, $remainingMs)') !== false
    && strpos($src, 'skm_stream_fetch_request($target, $acceptHeader, $extraHeaders, $remainingMs)') !== false
    && strpos($src, 'CURLOPT_URL => $target[\'url\']') !== false
    && strpos($src, 'CURLOPT_URL => $currentUrl') === false
    && substr_count($src, 'skm_next_redirect_url($target[\'url\'], $location)') === 2);
check('fetch_url reicht keinen Test-Resolver durch', strpos($src, 'resolve_safe_fetch_target($currentUrl, $deadline);') !== false);

// --- Flags wie WHATWG URL (UTS 46 nicht-transitional, CheckBidi, CheckJoiners, ohne STD3) ---
check('idn_to_ascii mit den Flags aus dem Plan', strpos($src,
    'idn_to_ascii($host, IDNA_NONTRANSITIONAL_TO_ASCII | IDNA_CHECK_BIDI | IDNA_CHECK_CONTEXTJ, INTL_IDNA_VARIANT_UTS46, $info)') !== false
    && strpos($src, 'IDNA_USE_STD3_RULES') === false);
check('scharfes s nicht-transitional (nicht ss)', skm_ascii_host('straße.example') === 'xn--strae-oqa.example');
check('ohne STD3: Unterstrich in IDN erlaubt wie in Node', skm_ascii_host('_ü.example') === 'xn--_-eha.example');

// --- Fail-closed ohne intl (idn_to_ascii gesperrt, Kindprozess) ----------------------------
$code = 'require ' . var_export(__DIR__ . '/../api/ssrfGuard.php', true) . ';'
    . 'echo function_exists("idn_to_ascii") ? "da" : "fehlt", " ";'
    . 'try { skm_ascii_host("müller.example"); echo "ok"; } catch (Throwable $e) { echo $e->getMessage(); }'
    . 'try { skm_ascii_host("xn--mller-kva.example"); echo " ok"; } catch (Throwable $e) { echo " ", $e->getMessage(); }'
    . 'echo " ", skm_ascii_host("Example.com");';
$out = shell_exec(escapeshellarg(PHP_BINARY) . ' -d disable_functions=idn_to_ascii -r ' . escapeshellarg($code) . ' 2>&1');
check('ohne idn_to_ascii: IDN und xn--Label unresolved (nicht pruefbar), ASCII ohne xn-- weiter (' . trim((string)$out) . ')',
    trim((string)$out) === 'fehlt ssrf_blocked_unresolved ssrf_blocked_unresolved Example.com');

// Gescheiterte Pruefungen am Ende gesammelt
if (!empty($failedNames)) {
    echo "\nGescheitert:\n";
    foreach ($failedNames as $name) echo "  \xE2\x9C\x98 {$name}\n";
}
echo "\n{$passed} passed, {$failed} failed\n";
exit($failed > 0 ? 1 : 0);
