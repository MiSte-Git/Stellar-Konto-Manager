<?php
// HD-11: DNS-Aufloesung mit Frist im SSRF-Schutz (api/dnsResolve.php, resolve_safe_host in api/ssrfGuard.php).
// Ohne echtes Netz: Pakete und Ablaeufe aus test/assets/dns-responses.json (Teil flows auch in
// test/ssrfGuard.test.js), ein Transport im Speicher fuer den Ablauf, und fuer die harte Frist der echte
// Socket-Transport gegen einen lokalen Nameserver (test/helpers/fakeDnsServer.php auf 127.0.0.1).
//
// Run with: php test/dnsResolve.test.php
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

$fixture = json_decode((string)file_get_contents(__DIR__ . '/assets/dns-responses.json'), true, 512, JSON_THROW_ON_ERROR);
$types = ['A' => SKM_DNS_TYPE_A, 'AAAA' => SKM_DNS_TYPE_AAAA];

// --- Frist gleich in Node und PHP -----------------------------------------------------------
check('Frist SKM_DNS_TIMEOUT_MS gleich der Fixture (2000 ms)', SKM_DNS_TIMEOUT_MS === $fixture['timeoutMs'] && $fixture['timeoutMs'] === 2000);
check('Node nutzt dieselbe Frist (DNS_TIMEOUT_MS = 2000)',
    strpos((string)file_get_contents(__DIR__ . '/../services/ssrfGuard.js'), 'const DNS_TIMEOUT_MS = 2000;') !== false);

// --- Teil packets: Parser -------------------------------------------------------------------
$statuses = [];
foreach ($fixture['packets'] as $c) {
    $qwire = skm_dns_encode_name($c['qname']);
    $r = skm_dns_parse_response((string)hex2bin($c['hex']), $c['id'], (string)$qwire, $types[$c['qtype']]);
    $ok = $r['status'] === $c['expected']['status']
        && (($c['expected']['addresses'] ?? null) === null || ($r['addresses'] ?? null) === $c['expected']['addresses']);
    $statuses[$c['expected']['status']] = true;
    check("Paket: {$c['name']} -> " . json_encode($c['expected']) . ($ok ? '' : ' (bekommen ' . json_encode($r) . ')'), $ok);
}
check('Fixture deckt alle Status ab', count(array_intersect_key($statuses, array_flip(['ok', 'discard', 'truncated', 'nxdomain', 'error', 'invalid']))) === 6);

// Jedes Paket ist an jeder Stelle abgeschnitten nie ok mit anderen Adressen (Off-by-one in Laengen).
$cutOk = true;
foreach ($fixture['packets'] as $c) {
    if ($c['expected']['status'] !== 'ok') continue;
    $bin = (string)hex2bin($c['hex']);
    $qwire = (string)skm_dns_encode_name($c['qname']);
    for ($n = 0; $n < strlen($bin); $n++) {
        $r = skm_dns_parse_response(substr($bin, 0, $n), $c['id'], $qwire, $types[$c['qtype']]);
        if ($r['status'] === 'ok' && count($r['addresses']) >= count($c['expected']['addresses'])) $cutOk = false;
        if ($r['status'] === 'ok' && array_diff($r['addresses'], $c['expected']['addresses'])) $cutOk = false;
    }
}
check('abgeschnittene gueltige Pakete liefern nie die volle oder eine fremde Adressliste', $cutOk);

// Zufaellige Bytes nach einem gueltigen Header: nie eine Ausnahme, Status immer bekannt.
$fuzzOk = true;
for ($i = 0; $i < 3000; $i++) {
    $head = pack('nnnnnn', 0x1234, 0x8180, 1, random_int(0, 6), 0, 0) . "\x07example\x03com\x00\x00\x01\x00\x01";
    $p = $head . random_bytes(random_int(1, 120));
    if (random_int(0, 1)) $p .= "\xc0" . chr(random_int(0, 255));
    try {
        $r = skm_dns_parse_response($p, 0x1234, (string)skm_dns_encode_name('example.com'), SKM_DNS_TYPE_A);
        if (!in_array($r['status'], ['ok', 'discard', 'truncated', 'nxdomain', 'error', 'invalid'], true)) $fuzzOk = false;
        foreach ($r['addresses'] ?? [] as $ip) if (@inet_pton($ip) === false || strlen((string)inet_pton($ip)) !== 4) $fuzzOk = false;
    } catch (\Throwable $e) {
        $fuzzOk = false;
    }
}
check('Fuzz: 3000 Zufallspakete ohne Ausnahme, nur gueltige IPv4', $fuzzOk);

// --- Teil flows: Gesamtergebnis -------------------------------------------------------------
$errorFor = ['unresolved' => 'ssrf_blocked_unresolved', 'timeout' => 'timeout', 'blocked_ip' => 'ssrf_blocked_ip'];
foreach ($fixture['flows'] as $f) {
    $got = null;
    $err = thrown(function () use ($f, &$got) { $got = skm_dns_outcome(['a' => $f['a'], 'aaaa' => $f['aaaa']]); });
    $ok = is_array($f['expected'])
        ? ($err === null && $got === $f['expected'])
        : $err === $errorFor[$f['expected']];
    check("Ablauf: {$f['name']} -> " . json_encode($f['expected']) . ($ok ? '' : ' (bekommen ' . json_encode($got ?? $err) . ')'), $ok);
}

// --- Teil names: Namensregel, gleich in Node -----------------------------------------------
// Mit abgelaufener Frist fragt resolve_safe_host nie (DF-4): ein gueltiger Name endet als timeout.
// IDN-Faelle (idn) laufen wie im Abruf ueber resolve_safe_fetch_target, der gefragte Name ueber skm_ascii_host.
foreach ($fixture['names'] as $c) {
    $err = !empty($c['idn'])
        ? thrown(function () use ($c, &$got) { $got = resolve_safe_fetch_target('https://' . $c['host'] . '/x', microtime(true) - 1); })
        : thrown(function () use ($c, &$got) { $got = resolve_safe_host($c['host'], microtime(true) - 1); });
    $exp = $c['expected'];
    if (is_array($exp) && isset($exp['query'])) {
        $asciiName = thrown(fn() => skm_ascii_host($c['host'])) === null ? skm_dns_query_name(skm_ascii_host($c['host'])) : null;
        $ok = $err === 'timeout' && $asciiName === $exp['query'];
    } elseif (is_array($exp)) {
        $ok = $err === null && $got === $exp;
    } else {
        $ok = $err === ['unresolved' => 'ssrf_blocked_unresolved', 'localhost' => 'ssrf_blocked_localhost', 'blocked_ip' => 'ssrf_blocked_ip'][$exp];
    }
    check("Name: {$c['host']} -> " . json_encode($exp) . ($ok ? '' : " (bekommen {$err})"), $ok);
}

// --- Name als Frage -------------------------------------------------------------------------
check('Name: abschliessender Punkt entfernt, Kleinbuchstaben', skm_dns_encode_name('Example.COM.') === "\x07example\x03com\x00");
check('Name: leeres Label ungueltig', skm_dns_encode_name('a..b') === null && skm_dns_encode_name('') === null && skm_dns_encode_name('.') === null);
check('Name: Label mit 63 ok, 64 ungueltig', skm_dns_encode_name(str_repeat('a', 63) . '.de') !== null && skm_dns_encode_name(str_repeat('a', 64) . '.de') === null);
check('Name: ueber 253 Zeichen ungueltig', skm_dns_encode_name(implode('.', array_fill(0, 4, str_repeat('a', 63))) . '.de') === null);
check('Name: Unicode, Leerzeichen, Prozent ungueltig', skm_dns_encode_name('bücher.de') === null && skm_dns_encode_name('a b.de') === null && skm_dns_encode_name('a%2e.de') === null);
check('Name: Unterstrich und Bindestrich erlaubt', skm_dns_encode_name('_srv.my-host.example') !== null);

// --- resolv.conf und Fallback-Wahl ----------------------------------------------------------
$tmp = sys_get_temp_dir() . '/skm-dns-' . bin2hex(random_bytes(4));
mkdir($tmp);
$conf = function (string $text) use ($tmp): string {
    $path = $tmp . '/resolv-' . bin2hex(random_bytes(3)) . '.conf';
    file_put_contents($path, $text);
    return $path;
};
check('resolv.conf fehlt -> Fallback', skm_dns_select_mode($tmp . '/fehlt.conf', true) === ['mode' => 'fallback']);
check('resolv.conf ohne nameserver -> Fallback', skm_dns_select_mode($conf("search example.org\noptions ndots:5\n"), true) === ['mode' => 'fallback']);
check('nur ungueltige nameserver (Zone, Text) -> Fallback',
    skm_dns_select_mode($conf("nameserver fe80::1%eth0\nnameserver dns.example\nnameserver\n"), true) === ['mode' => 'fallback']);
check('Sockets gesperrt -> Fallback trotz nameserver', skm_dns_select_mode($conf("nameserver 10.91.0.4\n"), false) === ['mode' => 'fallback']);
check('privater nameserver (cyon) wird genommen, nicht gesperrt',
    skm_dns_select_mode($conf("# cyon\nnameserver 10.91.0.4\n"), true) === ['mode' => 'client', 'nameservers' => ['10.91.0.4']]);
check('hoechstens 3 nameserver, Kommentare und Zone uebersprungen, IPv6 ok',
    skm_dns_nameservers($conf("; x\n#nameserver 1.1.1.1\nnameserver fe80::1%eth0\nnameserver 9.9.9.9\n  nameserver\t2001:db8::53  \nnameserver 8.8.8.8\nnameserver 8.8.4.4\n"))
        === ['9.9.9.9', '2001:db8::53', '8.8.8.8']);
check('ohne Socket-Funktionen in dieser Umgebung waere der Fallback gewaehlt (Erkennung per function_exists)',
    strpos((string)file_get_contents(__DIR__ . '/../api/dnsResolve.php'), "function_exists('stream_socket_client')") !== false);
array_map('unlink', glob($tmp . '/*') ?: []);
@rmdir($tmp);

// --- Ablauf mit Transport im Speicher -------------------------------------------------------

// Antwort auf eine gesendete Frage (gleiche ID und Frage), mit Adressen fuer den Typ der Frage.
function answer_for(string $query, array $addresses, int $flags = 0x8180): string {
    $question = substr($query, 12);
    $qtype = unpack('n', substr($question, -4, 2))[1];
    $rrs = '';
    foreach ($addresses as $ip) {
        $rd = (string)inet_pton($ip);
        $rrs .= pack('nnnNn', 0xC00C, $qtype, 1, 60, strlen($rd)) . $rd;
    }
    return pack('nnnnnn', unpack('n', $query)[1], $flags, 1, count($addresses), 0, 0) . $question . $rrs;
}

final class ScriptedTransport implements SkmDnsTransport {
    public array $sent = [];
    public array $tcpSent = [];
    public array $waits = [];
    public array $opened = [];
    private array $queue = [];

    /** @param callable $respond fn(string $nameserver, string $query): list<string|false> Pakete je Frage */
    public function __construct(private $respond, private $tcp = null, private bool $sleep = true) {}

    public function udpOpen(string $nameserver) {
        $this->opened[] = $nameserver;
        return ['ns' => $nameserver];
    }
    public function udpSend($channel, string $packet): bool {
        $this->sent[] = [$channel['ns'], $packet];
        foreach (($this->respond)($channel['ns'], $packet) as $p) $this->queue[] = $p;
        return true;
    }
    public function udpRecv($channel, float $timeoutSeconds) {
        $this->waits[] = [$timeoutSeconds, microtime(true)];
        if ($this->queue) return array_shift($this->queue);
        // Nie eine Antwort: wartet die angebotene Zeit, wie ein echter Socket.
        if ($this->sleep) usleep((int)($timeoutSeconds * 1_000_000));
        return null;
    }
    public function udpClose($channel): void {
        $this->queue = [];
    }
    public function tcpQuery(string $nameserver, string $packet, float $deadline): array {
        $this->tcpSent[] = [$nameserver, $packet, $deadline];
        return $this->tcp ? ($this->tcp)($packet, $deadline) : ['status' => 'error'];
    }
}

$client = ['mode' => 'client', 'nameservers' => ['192.0.2.53']];
$qtypeOf = fn(string $q): int => unpack('n', substr($q, -4, 2))[1];
$v4v6 = fn(string $q): array => $qtypeOf($q) === SKM_DNS_TYPE_A ? ['203.0.113.80'] : ['2001:db8::80'];

// Transport, der nie antwortet: Abbruch nach 2 s (nicht nach 5 s wie glibc), jede Wartezeit innerhalb der Frist.
$t = new ScriptedTransport(fn() => []);
$start = microtime(true);
$r = skm_dns_resolve_host('example.com', $start + 30, $t, $client);
$elapsed = microtime(true) - $start;
check(sprintf('nie antwortend: beide timeout nach der Frist von 2 s (%.2f s)', $elapsed),
    $r === ['a' => ['status' => 'timeout'], 'aaaa' => ['status' => 'timeout']] && $elapsed >= 1.95 && $elapsed < 3.0);
$withinDeadline = true;
foreach ($t->waits as [$wait, $at]) if ($at + $wait > $start + 2.0 + 0.01) $withinDeadline = false;
check('nie antwortend: keine Wartezeit reicht ueber die Frist hinaus', $withinDeadline && count($t->waits) >= 1);
check('A und AAAA ueber einen Kanal, verschiedene IDs',
    count($t->sent) === 2 && count($t->opened) === 1 && unpack('n', $t->sent[0][1])[1] !== unpack('n', $t->sent[1][1])[1]);
check('Frage mit RD, eine Frage, IN',
    substr($t->sent[0][1], 2, 4) === "\x01\x00\x00\x01" && substr($t->sent[0][1], -2) === "\x00\x01");

// Restzeit des Abrufs kleiner als 2 s wird eingehalten.
$t = new ScriptedTransport(fn() => []);
$start = microtime(true);
$r = skm_dns_resolve_host('example.com', $start + 0.3, $t, $client);
$elapsed = microtime(true) - $start;
check(sprintf('Restzeit 0,3 s: timeout nach 0,3 s (%.2f s)', $elapsed), $r['a']['status'] === 'timeout' && $elapsed >= 0.28 && $elapsed < 1.0);
$t = new ScriptedTransport(fn() => []);
$r = skm_dns_resolve_host('example.com', microtime(true) - 0.01, $t, $client);
check('abgelaufene Frist: keine Abfrage, timeout', $r['a']['status'] === 'timeout' && $r['aaaa']['status'] === 'timeout' && $t->sent === []);
check('Fallback fragt bei abgelaufener Frist nicht (DF-4)',
    skm_dns_resolve_host('example.com', microtime(true) - 0.01, null, ['mode' => 'fallback']) === ['a' => ['status' => 'timeout'], 'aaaa' => ['status' => 'timeout']]);
check('resolve_safe_fetch_target: DNS zaehlt zur Frist des Abrufs (abgelaufen -> timeout, ohne Abfrage)',
    thrown(fn() => resolve_safe_fetch_target('https://nicht-gefragt.example/.well-known/stellar.toml', microtime(true) - 0.01)) === 'timeout');
check('resolve_safe_host meldet abgelaufene Frist als timeout',
    thrown(fn() => resolve_safe_host('nicht-gefragt.example', microtime(true) - 0.01)) === 'timeout');

// Gueltige Antworten.
$t = new ScriptedTransport(fn($ns, $q) => [answer_for($q, $v4v6($q))]);
$r = skm_dns_resolve_host('Example.com.', microtime(true) + 5, $t, $client);
check('Antwort: A und AAAA', $r === ['a' => ['status' => 'ok', 'addresses' => ['203.0.113.80']], 'aaaa' => ['status' => 'ok', 'addresses' => ['2001:db8::80']]]);
check('Antwort: gepinnt wird die A-Adresse', skm_dns_outcome($r) === ['address' => '203.0.113.80', 'family' => 4]);

// Gefaelschte und unpassende Pakete werden verworfen, die echte Antwort danach angenommen.
$t = new ScriptedTransport(function ($ns, $q) use ($v4v6) {
    $wrongId = answer_for($q, ['10.0.0.1']);
    $wrongId = pack('n', unpack('n', $wrongId)[1] ^ 0x5a5a) . substr($wrongId, 2);
    $wrongQuestion = answer_for(substr($q, 0, 12) . "\x04evil\x07example\x00" . substr($q, -4), ['10.0.0.1']);
    $noQr = answer_for($q, ['10.0.0.1'], 0x0180);
    return [$wrongId, $wrongQuestion, $noQr, '', 'x', answer_for($q, $v4v6($q))];
});
$r = skm_dns_resolve_host('example.com', microtime(true) + 5, $t, $client);
check('falsche ID, falsche Frage, QR fehlt, Muell: verworfen, echte Antwort angenommen',
    ($r['a']['addresses'] ?? null) === ['203.0.113.80'] && ($r['aaaa']['addresses'] ?? null) === ['2001:db8::80']);

// Gefaelschtes Paket ohne echte Antwort: bis zur Frist warten, nie die gefaelschte Adresse.
$t = new ScriptedTransport(function ($ns, $q) {
    $p = answer_for($q, ['10.0.0.1']);
    return [pack('n', unpack('n', $p)[1] ^ 1) . substr($p, 2)];
});
$start = microtime(true);
$r = skm_dns_resolve_host('example.com', $start + 0.3, $t, $client);
check('nur gefaelschte Pakete: timeout, keine Adresse', $r['a'] === ['status' => 'timeout'] && $r['aaaa'] === ['status' => 'timeout']);

// NXDOMAIN endet sofort (kein Warten bis zur Frist).
$t = new ScriptedTransport(fn($ns, $q) => [answer_for($q, [], 0x8183)]);
$start = microtime(true);
$r = skm_dns_resolve_host('example.com', $start + 5, $t, ['mode' => 'client', 'nameservers' => ['192.0.2.1', '192.0.2.2']]);
check('NXDOMAIN: sofort unresolved, kein zweiter Nameserver',
    thrown(fn() => skm_dns_outcome($r)) === 'ssrf_blocked_unresolved' && microtime(true) - $start < 1.0 && $t->opened === ['192.0.2.1']);

// Fehler beim ersten Nameserver: der naechste nur fuer die betroffene Familie.
$t = new ScriptedTransport(fn($ns, $q) => $ns === '192.0.2.1'
    ? [answer_for($q, $qtypeOf($q) === SKM_DNS_TYPE_A ? [] : ['2001:db8::81'], $qtypeOf($q) === SKM_DNS_TYPE_A ? 0x8182 : 0x8180)]
    : [answer_for($q, $v4v6($q))]);
$r = skm_dns_resolve_host('example.com', microtime(true) + 5, $t, ['mode' => 'client', 'nameservers' => ['192.0.2.1', '192.0.2.2']]);
check('SERVFAIL fuer A: zweiter Nameserver nur fuer A',
    $r['a'] === ['status' => 'ok', 'addresses' => ['203.0.113.80']] && $r['aaaa'] === ['status' => 'ok', 'addresses' => ['2001:db8::81']]
    && count($t->sent) === 3 && $t->sent[2][0] === '192.0.2.2' && $qtypeOf($t->sent[2][1]) === SKM_DNS_TYPE_A);

// Ungueltige Antwort (A mit 5 Byte) zaehlt als Fehler, naechster Nameserver.
$t = new ScriptedTransport(function ($ns, $q) use ($v4v6, $qtypeOf) {
    if ($ns === '192.0.2.2') return [answer_for($q, $v4v6($q))];
    $p = answer_for($q, $v4v6($q));
    return [$qtypeOf($q) === SKM_DNS_TYPE_A ? substr($p, 0, -6) . "\x00\x05\xcb\x00\x71\x50\x01" : $p];
});
$r = skm_dns_resolve_host('example.com', microtime(true) + 5, $t, ['mode' => 'client', 'nameservers' => ['192.0.2.1', '192.0.2.2']]);
check('ungueltige Antwort: Fehler, zweiter Nameserver liefert', $r['a'] === ['status' => 'ok', 'addresses' => ['203.0.113.80']]);

// Alle Nameserver mit Fehler: unresolved; Transport-Fehler (z. B. ICMP) ebenso.
$t = new ScriptedTransport(fn() => [false]);
$r = skm_dns_resolve_host('example.com', microtime(true) + 5, $t, ['mode' => 'client', 'nameservers' => ['192.0.2.1', '192.0.2.2', '192.0.2.3']]);
check('Transportfehler bei allen drei: error, unresolved, jeder Nameserver einmal',
    $r === ['a' => ['status' => 'error'], 'aaaa' => ['status' => 'error']] && $t->opened === ['192.0.2.1', '192.0.2.2', '192.0.2.3']
    && thrown(fn() => skm_dns_outcome($r)) === 'ssrf_blocked_unresolved');

// Mehrere Nameserver, der erste antwortet nie: Frist gesamt, nicht je Nameserver.
$t = new ScriptedTransport(fn() => []);
$start = microtime(true);
$r = skm_dns_resolve_host('example.com', $start + 1.0, $t, ['mode' => 'client', 'nameservers' => ['192.0.2.1', '192.0.2.2', '192.0.2.3']]);
check(sprintf('drei Nameserver, keiner antwortet: Frist gesamt (%.2f s)', microtime(true) - $start),
    microtime(true) - $start < 2.0 && $t->opened === ['192.0.2.1'] && $r['a']['status'] === 'timeout');

// TC: dieselbe Frage per TCP, mit derselben Frist.
$t = new ScriptedTransport(fn($ns, $q) => [answer_for($q, [], 0x8380)], fn($q, $deadline) => ['status' => 'ok', 'data' => answer_for($q, $GLOBALS['v4v6']($q))]);
$start = microtime(true);
$r = skm_dns_resolve_host('example.com', $start + 1.0, $t, $client);
check('TC: per TCP gefragt, gleiche Frage, Frist durchgereicht',
    ($r['a']['addresses'] ?? null) === ['203.0.113.80'] && count($t->tcpSent) === 2
    && in_array($t->tcpSent[0][1], array_column($t->sent, 1), true) && $t->tcpSent[0][2] <= $start + 1.0 + 0.001);
$t = new ScriptedTransport(fn($ns, $q) => [answer_for($q, [], 0x8380)], fn() => ['status' => 'timeout']);
$r = skm_dns_resolve_host('example.com', microtime(true) + 1.0, $t, $client);
check('TC, TCP abgelaufen: timeout', $r['a'] === ['status' => 'timeout'] && thrown(fn() => skm_dns_outcome($r)) === 'timeout');
$t = new ScriptedTransport(fn($ns, $q) => [answer_for($q, [], 0x8380)], function ($q) {
    $p = answer_for($q, ['203.0.113.90']);
    return ['status' => 'ok', 'data' => pack('n', unpack('n', $p)[1] ^ 1) . substr($p, 2)];
});
$r = skm_dns_resolve_host('example.com', microtime(true) + 1.0, $t, $client);
check('TC, TCP-Antwort mit falscher ID: error, nicht angenommen', $r['a'] === ['status' => 'error']);
$t = new ScriptedTransport(fn($ns, $q) => [answer_for($q, [], 0x8380)], fn($q) => ['status' => 'ok', 'data' => answer_for($q, [], 0x8380)]);
$r = skm_dns_resolve_host('example.com', microtime(true) + 1.0, $t, $client);
check('TC auch per TCP: error', $r['a'] === ['status' => 'error']);

// Eine Familie liefert, die andere laeuft ab: weiter mit der einen (alle geprueft).
$t = new ScriptedTransport(fn($ns, $q) => $qtypeOf($q) === SKM_DNS_TYPE_AAAA ? [answer_for($q, ['2001:db8::82'])] : []);
$r = skm_dns_resolve_host('example.com', microtime(true) + 0.3, $t, $client);
check('A laeuft ab, AAAA liefert: AAAA gepinnt', $r['a']['status'] === 'timeout' && skm_dns_outcome($r) === ['address' => '2001:db8::82', 'family' => 6]);
$t = new ScriptedTransport(fn($ns, $q) => $qtypeOf($q) === SKM_DNS_TYPE_AAAA ? [answer_for($q, ['fc00::1'])] : []);
$r = skm_dns_resolve_host('example.com', microtime(true) + 0.3, $t, $client);
check('A laeuft ab, AAAA privat: ssrf_blocked_ip', thrown(fn() => skm_dns_outcome($r)) === 'ssrf_blocked_ip');

// DF-3: A abgeschnitten, TCP laeuft ab; die schon empfangene AAAA-Antwort wird noch gelesen.
$t = new ScriptedTransport(
    fn($ns, $q) => [$qtypeOf($q) === SKM_DNS_TYPE_A ? answer_for($q, [], 0x8380) : answer_for($q, ['2001:db8::83'])],
    function ($q, $deadline) { usleep((int)max(0, ($deadline - microtime(true)) * 1_000_000)); return ['status' => 'timeout']; },
    false);
$r = skm_dns_resolve_host('example.com', microtime(true) + 0.3, $t, $client);
check('TC fuer A, TCP laeuft ab: liegende AAAA-Antwort wird noch angenommen',
    $r['a'] === ['status' => 'timeout'] && $r['aaaa'] === ['status' => 'ok', 'addresses' => ['2001:db8::83']]
    && skm_dns_outcome($r) === ['address' => '2001:db8::83', 'family' => 6]);

// Vertauschte IDs: Antwort auf die AAAA-Frage mit der ID der A-Frage (und umgekehrt) wird verworfen.
$sentQueries = [];
$t = new ScriptedTransport(function ($ns, $q) use (&$sentQueries, $v4v6) {
    $sentQueries[] = $q;
    if (count($sentQueries) < 2) return [];
    [$q1, $q2] = $sentQueries;
    // Antwort auf die eine Frage (private Adresse), aber mit der ID der anderen.
    $swap = fn(string $answer, string $other) => substr($other, 0, 2) . substr($answer, 2);
    $private = fn(string $q) => $v4v6($q) === ['203.0.113.80'] ? ['10.0.0.1'] : ['fc00::1'];
    return [
        $swap(answer_for($q2, $private($q2)), $q1),
        $swap(answer_for($q1, $private($q1)), $q2),
        answer_for($q1, $v4v6($q1)),
        answer_for($q2, $v4v6($q2)),
    ];
});
$r = skm_dns_resolve_host('example.com', microtime(true) + 1.0, $t, $client);
check('vertauschte IDs von A- und AAAA-Frage verworfen, echte Antworten angenommen',
    $r === ['a' => ['status' => 'ok', 'addresses' => ['203.0.113.80']], 'aaaa' => ['status' => 'ok', 'addresses' => ['2001:db8::80']]]);

// Ungueltiger Name: keine Abfrage.
$t = new ScriptedTransport(fn() => []);
$r = skm_dns_resolve_host('bad host.example', microtime(true) + 5, $t, $client);
check('ungueltiger Name: keine Abfrage, unresolved', $t->sent === [] && thrown(fn() => skm_dns_outcome($r)) === 'ssrf_blocked_unresolved');

// --- Einbindung in fetch_url ----------------------------------------------------------------
$guardSource = (string)file_get_contents(__DIR__ . '/../api/ssrfGuard.php');
check('fetch_url reicht die Frist an resolve_safe_fetch_target weiter (DNS zaehlt zum Gesamtlimit)',
    strpos($guardSource, '$target = resolve_safe_fetch_target($currentUrl, $deadline);') !== false
    && strpos($guardSource, ': resolve_safe_host($host, $deadline);') !== false
    && strpos($guardSource, 'gethostbynamel') === false);
check('resolve_safe_host nutzt den Client mit Frist', strpos($guardSource, 'skm_dns_outcome(skm_dns_resolve_host($bareHost, $deadline))') !== false);
check('localhost und literale IP weiter ohne DNS',
    thrown(fn() => resolve_safe_host('sub.LOCALHOST.', microtime(true) - 1)) === 'ssrf_blocked_localhost'
    && resolve_safe_host('203.0.113.10', microtime(true) - 1) === ['address' => '203.0.113.10', 'family' => 4]
    && thrown(fn() => resolve_safe_host('[::1]', microtime(true) - 1)) === 'ssrf_blocked_ip');
check('DNS-Timeout zaehlt nach aussen wie ein Verbindungs-Timeout', classify_toml_error('timeout') === 'timeout');

// --- Echter Socket-Transport gegen lokalen Nameserver (127.0.0.1) ---------------------------
function start_fake_dns(string $mode): array {
    $proc = proc_open([PHP_BINARY, __DIR__ . '/helpers/fakeDnsServer.php', $mode], [1 => ['pipe', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes);
    $port = (int)trim((string)fgets($pipes[1]));
    return [$proc, $port];
}
function stop_fake_dns($proc): void {
    proc_terminate($proc);
    proc_close($proc);
}
$local = ['mode' => 'client', 'nameservers' => ['127.0.0.1']];
$run = function (string $mode, float $budget, array $nameservers = ['127.0.0.1']): array {
    [$proc, $port] = start_fake_dns($mode);
    try {
        $start = microtime(true);
        $r = skm_dns_resolve_host('example.com', $start + $budget, new SkmDnsSocketTransport($port), ['mode' => 'client', 'nameservers' => $nameservers]);
        return [$r, microtime(true) - $start, $port];
    } finally {
        stop_fake_dns($proc);
    }
};

[$r, $el] = $run('answer', 5);
check('Socket: Antwort per UDP', $r === ['a' => ['status' => 'ok', 'addresses' => ['203.0.113.53']], 'aaaa' => ['status' => 'ok', 'addresses' => ['2001:db8::53']]]);
[$r, $el] = $run('spoof', 5);
check('Socket: falsche ID und falsche Frage verworfen', ($r['a']['addresses'] ?? null) === ['203.0.113.53'] && ($r['aaaa']['addresses'] ?? null) === ['2001:db8::53']);
[$r, $el] = $run('tc-answer', 5);
check('Socket: TC, Antwort per TCP', ($r['a']['addresses'] ?? null) === ['203.0.113.54'] && ($r['aaaa']['addresses'] ?? null) === ['2001:db8::54']);
[$r, $el] = $run('silent', 30);
check(sprintf('Socket: Nameserver antwortet nie, Abbruch nach 2 s, nicht 5 s (%.2f s)', $el),
    $r === ['a' => ['status' => 'timeout'], 'aaaa' => ['status' => 'timeout']] && $el >= 1.95 && $el < 3.0);
[$r, $el] = $run('silent', 0.5);
check(sprintf('Socket: Restzeit 0,5 s eingehalten (%.2f s)', $el), $r['a']['status'] === 'timeout' && $el < 1.3);
[$r, $el] = $run('silent', 30, ['127.0.0.1', '127.0.0.1', '127.0.0.1']);
check(sprintf('Socket: drei stumme Nameserver, Frist gesamt (%.2f s)', $el), $r['a']['status'] === 'timeout' && $el < 3.0);
[$r, $el] = $run('tc-hang', 30);
check(sprintf('Socket: TCP haengt, Frist hart (%.2f s)', $el), $r['a']['status'] === 'timeout' && $el >= 1.95 && $el < 3.0);
[$r, $el] = $run('tcp-drip', 1.0);
check(sprintf('Socket: TCP tropft, Frist hart (%.2f s)', $el), $r['a']['status'] === 'timeout' && $el < 2.0);
// Kein Dienst auf dem Port: ICMP unreachable beendet die Abfrage sofort als Fehler.
$probe = stream_socket_server('udp://127.0.0.1:0', $e1, $e2, STREAM_SERVER_BIND);
$freePort = (int)substr((string)strrchr(stream_socket_get_name($probe, false), ':'), 1);
fclose($probe);
$start = microtime(true);
$r = skm_dns_resolve_host('example.com', $start + 5, new SkmDnsSocketTransport($freePort), $local);
$el = microtime(true) - $start;
check(sprintf('Socket: kein Dienst, Fehler statt Warten (%.2f s)', $el), $r === ['a' => ['status' => 'error'], 'aaaa' => ['status' => 'error']] && $el < 1.0);

// Gescheiterte Pruefungen am Ende gesammelt
if (!empty($failedNames)) {
    echo "\nGescheitert:\n";
    foreach ($failedNames as $name) echo "  \xE2\x9C\x98 {$name}\n";
}
echo "\n{$passed} passed, {$failed} failed\n";
exit($failed > 0 ? 1 : 0);
