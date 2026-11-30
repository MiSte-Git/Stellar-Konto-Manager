<?php
// DNS-Aufloesung mit harter Frist fuer den SSRF-Schutz (api/ssrfGuard.php, resolve_safe_host). Review HD-11:
// gethostbynamel und dns_get_record haben keine Frist (glibc 5 s mal 2 Versuche je Abfrage), max_execution_time
// zaehlt die Wartezeit unter Linux nicht; ein langsamer Nameserver einer frei gewaehlten Domain hielt so je Anfrage
// einen PHP-Prozess fest. Gegenstueck in Node: ssrfSafeLookup in services/ssrfGuard.js (c-ares mit Frist).
//
// Ablauf: A und AAAA per UDP an die Nameserver aus /etc/resolv.conf (hoechstens 3, der Reihe nach), bei TC per
// TCP, alles innerhalb von SKM_DNS_TIMEOUT_MS und nie ueber die Frist des Abrufs hinaus. Angenommen wird nur eine
// Antwort mit passender zufaelliger ID, QR, Opcode 0 und gleicher Frage; Adressen nur bei RCODE 0 und nur aus
// Datensaetzen fuer die Frage oder ein Ziel ihrer CNAME-Kette. /etc/hosts sowie search und ndots werden nicht
// ausgewertet (der Host wird als absoluter Name gefragt). Der Nameserver wird nicht gegen die SSRF-Sperrliste
// geprueft: er kommt aus der Serverkonfiguration, nicht aus einer Eingabe, und ist bei cyon privat (10.91.0.4).
//
// Ergebnis je Abfrage: ['status' => 'ok', 'addresses' => [...]] | nxdomain | error | timeout.
// Gemeinsame Faelle mit Node: test/assets/dns-responses.json.
declare(strict_types=1);

const SKM_DNS_TIMEOUT_MS = 2000;
const SKM_DNS_MAX_NAMESERVERS = 3;
const SKM_DNS_MAX_CNAME_CHAIN = 8;
const SKM_DNS_MAX_MESSAGE_BYTES = 65535;
// Rechenzeit beim Lesen begrenzen (Review DF-1): Zeigerspruenge je Name und Datensaetze je Antwort.
const SKM_DNS_MAX_POINTER_JUMPS = 32;
const SKM_DNS_MAX_ANSWER_RECORDS = 128;
const SKM_DNS_TYPE_A = 1;
const SKM_DNS_TYPE_CNAME = 5;
const SKM_DNS_TYPE_AAAA = 28;
const SKM_DNS_CLASS_IN = 1;

// Familie -> Abfragetyp, in der Reihenfolge, in der Adressen gesammelt und gepinnt werden (A vor AAAA).
const SKM_DNS_FAMILIES = ['a' => SKM_DNS_TYPE_A, 'aaaa' => SKM_DNS_TYPE_AAAA];

/**
 * Nameserver aus resolv.conf: nameserver-Zeilen, nur gueltige IPs, IPv6 mit Zonen-Suffix uebersprungen,
 * hoechstens 3 (wie glibc). null, wenn die Datei nicht lesbar ist.
 */
function skm_dns_nameservers(string $path = '/etc/resolv.conf'): ?array {
    $text = @file_get_contents($path);
    if (!is_string($text)) return null;
    $servers = [];
    foreach (preg_split('/\r\n|\r|\n/', $text) as $line) {
        $fields = preg_split('/\s+/', trim($line), -1, PREG_SPLIT_NO_EMPTY);
        if (count($fields) < 2 || $fields[0] !== 'nameserver') continue;
        $ip = $fields[1];
        if (strpos($ip, '%') !== false) continue;
        if (filter_var($ip, FILTER_VALIDATE_IP) === false) continue;
        $servers[] = $ip;
        if (count($servers) >= SKM_DNS_MAX_NAMESERVERS) break;
    }
    return $servers;
}

/**
 * Eigener Client oder Fallback? Fallback (gethostbynamel/dns_get_record, ohne Frist) nur, wenn resolv.conf nicht
 * lesbar ist, keinen gueltigen nameserver hat oder die Socket-Funktionen fehlen bzw. per disable_functions
 * gesperrt sind (function_exists ist dann false). Bei cyon greift er nicht (Probe 30.11.2026).
 */
function skm_dns_select_mode(string $resolvConf = '/etc/resolv.conf', ?bool $socketsAvailable = null): array {
    $socketsAvailable ??= function_exists('stream_socket_client') && function_exists('stream_select')
        && function_exists('stream_socket_recvfrom') && function_exists('stream_socket_sendto')
        && function_exists('stream_set_blocking') && function_exists('stream_set_timeout')
        && function_exists('stream_get_meta_data');
    if (!$socketsAvailable) return ['mode' => 'fallback'];
    $servers = skm_dns_nameservers($resolvConf);
    if (!$servers) return ['mode' => 'fallback'];
    return ['mode' => 'client', 'nameservers' => $servers];
}

/**
 * Name, der gefragt wird: Kleinbuchstaben, genau ein abschliessender Punkt entfernt (absoluter Name, Review DF-5).
 * null bei leerem Label (auch zwei Punkte am Ende), Label ueber 63 Zeichen, Name ueber 253 Zeichen oder Zeichen
 * ausser [A-Za-z0-9_-], also auch IDN in UTF-8 (gleiche Regel in Node, queryNameFor; Faelle names in
 * test/assets/dns-responses.json).
 */
function skm_dns_query_name(string $host): ?string {
    $name = strtolower(substr($host, -1) === '.' ? substr($host, 0, -1) : $host);
    if ($name === '' || strlen($name) > 253) return null;
    foreach (explode('.', $name) as $label) {
        if (!preg_match('/^[a-z0-9_-]{1,63}\z/', $label)) return null;
    }
    return $name;
}

/** Name als Frage im Wire-Format (Vergleichsform), null wie skm_dns_query_name. */
function skm_dns_encode_name(string $host): ?string {
    $name = skm_dns_query_name($host);
    if ($name === null) return null;
    $wire = '';
    foreach (explode('.', $name) as $label) {
        $wire .= chr(strlen($label)) . $label;
    }
    return $wire . "\0";
}

function skm_dns_build_query(int $id, string $qwire, int $qtype): string {
    // Flags 0x0100: Standardabfrage mit RD (Rekursion erwuenscht), eine Frage.
    return pack('nnnnnn', $id, 0x0100, 1, 0, 0, 0) . $qwire . pack('nn', $qtype, SKM_DNS_CLASS_IN);
}

/**
 * Liest einen Namen ab $offset. Rueckgabe [Name im Wire-Format in Kleinbuchstaben, Offset nach dem Namen an
 * seiner Stelle] oder null. Zeiger (Kompression) nur zurueck auf eine fruehere Stelle (Ziel kleiner als die Stelle
 * des Zeigers und nicht im Header); ein Zeiger auf die eigene oder eine spaetere Stelle ist ungueltig. Eine
 * Schleife Label -> Zeiger zurueck auf das Label endet an der Grenze von 255 Byte je Name, Zeigerketten an
 * SKM_DNS_MAX_POINTER_JUMPS (Rechenzeit, DF-1). Label hoechstens 63 (die Bits 0x40/0x80 sind nicht erlaubt), jede
 * Laenge gegen den Puffer geprueft.
 */
function skm_dns_read_name(string $p, int $offset): ?array {
    $len = strlen($p);
    $wire = '';
    $next = null;
    $pos = $offset;
    $jumps = 0;
    while (true) {
        if ($pos >= $len) return null;
        $b = ord($p[$pos]);
        if (($b & 0xC0) === 0xC0) {
            if ($pos + 1 >= $len) return null;
            $target = (($b & 0x3F) << 8) | ord($p[$pos + 1]);
            if ($target < 12 || $target >= $pos) return null;
            if (++$jumps > SKM_DNS_MAX_POINTER_JUMPS) return null;
            $next ??= $pos + 2;
            $pos = $target;
            continue;
        }
        if (($b & 0xC0) !== 0) return null;
        if ($b === 0) {
            $wire .= "\0";
            $next ??= $pos + 1;
            return [$wire, $next];
        }
        if ($pos + 1 + $b > $len) return null;
        $wire .= chr($b) . strtolower(substr($p, $pos + 1, $b));
        if (strlen($wire) + 1 > 255) return null;
        $pos += 1 + $b;
    }
}

/**
 * Prueft eine Antwort gegen die gestellte Frage. Status:
 * - discard: nicht die Antwort auf diese Frage (zu kurz, ID, QR, Opcode, Fragezahl, Frage); weiter warten.
 * - truncated: TC gesetzt, dieselbe Frage per TCP stellen.
 * - nxdomain (RCODE 3), error (anderer RCODE), invalid (Antwortteil kaputt oder unzulaessig).
 * - ok mit addresses: Datensaetze des Typs fuer die Frage oder ein Ziel der CNAME-Kette ab der Frage (hoechstens
 *   8 Glieder, Schleife ungueltig). Fremde Datensaetze werden ignoriert. A genau 4, AAAA genau 16 Byte.
 * Authority- und Additional-Teil werden nicht gelesen. Mehr als SKM_DNS_MAX_ANSWER_RECORDS Antwortdatensaetze:
 * invalid (Rechenzeit, DF-1).
 */
function skm_dns_parse_response(string $p, int $id, string $qwire, int $qtype): array {
    $len = strlen($p);
    if ($len < 12 || $len > SKM_DNS_MAX_MESSAGE_BYTES) return ['status' => 'discard'];
    $h = unpack('nid/nflags/nqd/nan', substr($p, 0, 8));
    $flags = $h['flags'];
    if ($h['id'] !== $id) return ['status' => 'discard'];
    if (($flags & 0x8000) === 0) return ['status' => 'discard'];
    if ((($flags >> 11) & 0x0F) !== 0) return ['status' => 'discard'];
    if ($h['qd'] !== 1) return ['status' => 'discard'];
    $q = skm_dns_read_name($p, 12);
    if ($q === null) return ['status' => 'discard'];
    [$qname, $o] = $q;
    if ($o + 4 > $len) return ['status' => 'discard'];
    $qf = unpack('ntype/nclass', substr($p, $o, 4));
    if ($qname !== $qwire || $qf['type'] !== $qtype || $qf['class'] !== SKM_DNS_CLASS_IN) return ['status' => 'discard'];
    if (($flags & 0x0200) !== 0) return ['status' => 'truncated'];
    $rcode = $flags & 0x0F;
    if ($rcode === 3) return ['status' => 'nxdomain'];
    if ($rcode !== 0) return ['status' => 'error'];

    if ($h['an'] > SKM_DNS_MAX_ANSWER_RECORDS) return ['status' => 'invalid'];
    $o += 4;
    $records = [];
    for ($i = 0; $i < $h['an']; $i++) {
        $n = skm_dns_read_name($p, $o);
        if ($n === null) return ['status' => 'invalid'];
        [$name, $o] = $n;
        if ($o + 10 > $len) return ['status' => 'invalid'];
        $rr = unpack('ntype/nclass/Nttl/nrdlen', substr($p, $o, 10));
        $rdOffset = $o + 10;
        if ($rdOffset + $rr['rdlen'] > $len) return ['status' => 'invalid'];
        $o = $rdOffset + $rr['rdlen'];
        if ($rr['class'] !== SKM_DNS_CLASS_IN) continue;
        $records[] = ['name' => $name, 'type' => $rr['type'], 'offset' => $rdOffset, 'length' => $rr['rdlen']];
    }

    // CNAME-Kette ab der Frage. Je Name hoechstens ein Ziel; das Ziel muss die RDATA genau ausfuellen.
    $chain = [$qwire => true];
    $current = $qwire;
    while (true) {
        $targets = [];
        foreach ($records as $r) {
            if ($r['type'] !== SKM_DNS_TYPE_CNAME || $r['name'] !== $current) continue;
            $t = skm_dns_read_name($p, $r['offset']);
            if ($t === null || $t[1] !== $r['offset'] + $r['length']) return ['status' => 'invalid'];
            $targets[$t[0]] = true;
        }
        if (!$targets) break;
        if (count($targets) > 1) return ['status' => 'invalid'];
        $target = (string)array_key_first($targets);
        if (isset($chain[$target])) return ['status' => 'invalid'];
        if (count($chain) > SKM_DNS_MAX_CNAME_CHAIN) return ['status' => 'invalid'];
        $chain[$target] = true;
        $current = $target;
    }

    $size = $qtype === SKM_DNS_TYPE_A ? 4 : 16;
    $addresses = [];
    foreach ($records as $r) {
        if ($r['type'] !== $qtype || !isset($chain[$r['name']])) continue;
        if ($r['length'] !== $size) return ['status' => 'invalid'];
        $ip = inet_ntop(substr($p, $r['offset'], $size));
        if ($ip === false) return ['status' => 'invalid'];
        $addresses[] = $ip;
    }
    return ['status' => 'ok', 'addresses' => $addresses];
}

// Transport getrennt vom Ablauf, damit die Tests ohne Netz laufen. Die Frist setzt der Ablauf durch: er fragt
// udpRecv nie laenger als die Restzeit, tcpQuery bekommt die Frist und haelt sie selbst ein.
interface SkmDnsTransport {
    /** UDP-Kanal zum Nameserver oder null (Fehler). */
    public function udpOpen(string $nameserver);
    public function udpSend($channel, string $packet): bool;
    /** Ein Datagramm, null wenn innerhalb von $timeoutSeconds nichts kam, false bei Fehler. */
    public function udpRecv($channel, float $timeoutSeconds);
    public function udpClose($channel): void;
    /** Eine Frage per TCP: ['status' => 'ok', 'data' => Antwort] | ['status' => 'timeout'] | ['status' => 'error']. */
    public function tcpQuery(string $nameserver, string $packet, float $deadline): array;
}

final class SkmDnsSocketTransport implements SkmDnsTransport {
    public function __construct(private int $port = 53) {}

    private function address(string $scheme, string $nameserver): string {
        $host = strpos($nameserver, ':') !== false ? "[{$nameserver}]" : $nameserver;
        return "{$scheme}://{$host}:{$this->port}";
    }

    public function udpOpen(string $nameserver) {
        // UDP verbindet ohne Handshake; der verbundene Socket nimmt nur Datagramme vom Nameserver an.
        $fp = @stream_socket_client($this->address('udp', $nameserver), $errno, $errstr, 1.0);
        if ($fp === false) return null;
        stream_set_blocking($fp, false);
        return $fp;
    }

    public function udpSend($channel, string $packet): bool {
        return @stream_socket_sendto($channel, $packet) === strlen($packet);
    }

    public function udpRecv($channel, float $timeoutSeconds) {
        $read = [$channel];
        $write = $except = null;
        $us = max(0, (int)round($timeoutSeconds * 1_000_000));
        $ready = @stream_select($read, $write, $except, intdiv($us, 1_000_000), $us % 1_000_000);
        if ($ready === false) {
            // Unterbrochen (z. B. EINTR, DF-8): wie nichts empfangen, der Ablauf prueft die Frist.
            usleep(1000);
            return null;
        }
        if ($ready === 0) return null;
        $data = @stream_socket_recvfrom($channel, SKM_DNS_MAX_MESSAGE_BYTES);
        return is_string($data) ? $data : false; // ICMP unreachable u. ae.: Fehler, naechster Nameserver
    }

    public function udpClose($channel): void {
        fclose($channel);
    }

    public function tcpQuery(string $nameserver, string $packet, float $deadline): array {
        $remaining = $deadline - microtime(true);
        if ($remaining <= 0) return ['status' => 'timeout'];
        $fp = @stream_socket_client($this->address('tcp', $nameserver), $errno, $errstr, $remaining);
        if ($fp === false) return ['status' => microtime(true) >= $deadline ? 'timeout' : 'error'];
        try {
            $frame = pack('n', strlen($packet)) . $packet;
            $written = 0;
            while ($written < strlen($frame)) {
                $remaining = $deadline - microtime(true);
                if ($remaining <= 0) return ['status' => 'timeout'];
                $us = (int)ceil($remaining * 1_000_000);
                stream_set_timeout($fp, intdiv($us, 1_000_000), $us % 1_000_000);
                $n = @fwrite($fp, substr($frame, $written));
                if (stream_get_meta_data($fp)['timed_out'] ?? false) return ['status' => 'timeout'];
                if ($n === false || $n === 0) return ['status' => 'error'];
                $written += $n;
            }
            $prefix = skm_dns_read_exact($fp, 2, $deadline);
            if ($prefix['status'] !== 'ok') return $prefix;
            $length = unpack('n', $prefix['data'])[1];
            if ($length < 12) return ['status' => 'error'];
            return skm_dns_read_exact($fp, $length, $deadline);
        } finally {
            fclose($fp);
        }
    }
}

/**
 * Liest genau $n Byte, jeder Lesevorgang wartet hoechstens die Restzeit bis $deadline (wie
 * skm_stream_read_limited). Rueckgabe: ['status' => 'ok', 'data' => ...] | timeout | error (Verbindung zu).
 */
function skm_dns_read_exact($fp, int $n, float $deadline): array {
    $buf = '';
    while (strlen($buf) < $n) {
        $remaining = $deadline - microtime(true);
        if ($remaining <= 0) return ['status' => 'timeout'];
        $us = (int)ceil($remaining * 1_000_000);
        stream_set_timeout($fp, intdiv($us, 1_000_000), $us % 1_000_000);
        $chunk = @fread($fp, $n - strlen($buf));
        if (stream_get_meta_data($fp)['timed_out'] ?? false) return ['status' => 'timeout'];
        if ($chunk === false || ($chunk === '' && feof($fp))) return ['status' => 'error'];
        $buf .= $chunk;
    }
    return ['status' => 'ok', 'data' => $buf];
}

// 16 Bit, zufaellig je Frage (random_int, kryptografisch), A und AAAA verschieden.
function skm_dns_random_ids(int $count): array {
    $ids = [];
    while (count($ids) < $count) $ids[random_int(0, 0xFFFF)] = true;
    $list = array_keys($ids);
    shuffle($list);
    return $list;
}

/**
 * Fragt einen Nameserver nach den Familien in $families (z. B. ['a', 'aaaa']), beide ueber denselben UDP-Socket,
 * Zuordnung je ID. Ergebnis je Familie: ok, nxdomain, error oder timeout.
 */
function skm_dns_query_nameserver(SkmDnsTransport $transport, string $nameserver, string $qwire, array $families, float $deadline): array {
    $results = [];
    $queries = [];
    $ids = skm_dns_random_ids(count($families));
    foreach (array_values($families) as $i => $family) {
        $type = SKM_DNS_FAMILIES[$family];
        $queries[$family] = ['id' => $ids[$i], 'type' => $type, 'packet' => skm_dns_build_query($ids[$i], $qwire, $type)];
    }
    $error = static function (array $pending, string $status) use (&$results): void {
        foreach ($pending as $family => $_) $results[$family] = ['status' => $status];
    };

    $channel = $transport->udpOpen($nameserver);
    if ($channel === null) {
        $error($queries, 'error');
        return $results;
    }
    try {
        foreach ($queries as $q) {
            if (!$transport->udpSend($channel, $q['packet'])) {
                $error($queries, 'error');
                return $results;
            }
        }
        $pending = $queries;
        // Ordnet ein Datagramm per ID einer offenen Frage zu; unpassende Pakete werden verworfen.
        $take = function (string $packet) use (&$pending, &$results, $transport, $nameserver, $qwire, $deadline): void {
            if (strlen($packet) < 2) return;
            $packetId = unpack('n', $packet)[1];
            foreach ($pending as $family => $q) {
                if ($q['id'] !== $packetId) continue;
                $r = skm_dns_parse_response($packet, $q['id'], $qwire, $q['type']);
                if ($r['status'] === 'discard') return;
                if ($r['status'] === 'truncated') {
                    // Gleiche Frage per TCP, sofort; Antworten der anderen Familie bleiben im UDP-Socket liegen.
                    $tcp = $transport->tcpQuery($nameserver, $q['packet'], $deadline);
                    if ($tcp['status'] === 'ok') {
                        $r = skm_dns_parse_response((string)$tcp['data'], $q['id'], $qwire, $q['type']);
                        if (in_array($r['status'], ['discard', 'truncated'], true)) $r = ['status' => 'error'];
                    } else {
                        $r = ['status' => $tcp['status'] === 'timeout' ? 'timeout' : 'error'];
                    }
                }
                $results[$family] = $r['status'] === 'invalid' ? ['status' => 'error'] : $r;
                unset($pending[$family]);
                return;
            }
        };
        while ($pending) {
            $remaining = $deadline - microtime(true);
            if ($remaining <= 0) {
                // DF-3: was schon im Socket liegt (z. B. waehrend einer TCP-Abfrage angekommen), noch ohne Warten
                // lesen; hoechstens so viele Pakete, wie in einen Puffer passen, dann timeout.
                for ($drain = 0; $pending && $drain < 64; $drain++) {
                    $packet = $transport->udpRecv($channel, 0.0);
                    if (!is_string($packet)) break;
                    $take($packet);
                }
                $error($pending, 'timeout');
                break;
            }
            $packet = $transport->udpRecv($channel, $remaining);
            if ($packet === false) {
                $error($pending, 'error');
                break;
            }
            if (is_string($packet)) $take($packet);
        }
    } finally {
        $transport->udpClose($channel);
    }
    return $results;
}

/**
 * Ergebnis je Familie fuer $host, nie ueber $deadline und hoechstens SKM_DNS_TIMEOUT_MS ab jetzt. Nameserver der
 * Reihe nach; der naechste nur fuer Familien mit error und nur mit Restzeit. $transport und $mode nur fuer Tests.
 */
function skm_dns_resolve_host(string $host, float $deadline, ?SkmDnsTransport $transport = null, ?array $mode = null): array {
    $dnsDeadline = min(microtime(true) + SKM_DNS_TIMEOUT_MS / 1000, $deadline);
    $name = skm_dns_query_name($host);
    if ($name === null) return ['a' => ['status' => 'error'], 'aaaa' => ['status' => 'error']];
    // DF-4: abgelaufene Frist vor der Moduswahl, damit auch der Fallback (ohne eigene Frist) dann nicht fragt.
    if (microtime(true) >= $dnsDeadline) return ['a' => ['status' => 'timeout'], 'aaaa' => ['status' => 'timeout']];
    $qwire = (string)skm_dns_encode_name($host);
    $mode ??= skm_dns_select_mode();
    if ($mode['mode'] !== 'client') return skm_dns_fallback_lookup($name);
    $transport ??= new SkmDnsSocketTransport();

    $results = ['a' => null, 'aaaa' => null];
    foreach ($mode['nameservers'] as $nameserver) {
        $todo = [];
        foreach ($results as $family => $r) {
            if ($r === null || $r['status'] === 'error') $todo[] = $family;
        }
        if (!$todo || microtime(true) >= $dnsDeadline) break;
        $results = array_merge($results, skm_dns_query_nameserver($transport, (string)$nameserver, $qwire, $todo, $dnsDeadline));
    }
    foreach ($results as $family => $r) {
        $results[$family] = $r ?? ['status' => 'timeout'];
    }
    return $results;
}

/**
 * Fallback ohne eigenen Client (resolv.conf nicht lesbar, kein gueltiger nameserver, Sockets gesperrt): der
 * fruehere Weg ueber gethostbynamel und dns_get_record. HIER GILT KEINE FRIST (glibc-Standard 5 s mal 2 Versuche
 * je Abfrage), und /etc/hosts wird gelesen. Bei cyon greift er nicht (Probe 30.11.2026). Die Pruefung der
 * Adressen danach ist dieselbe.
 */
function skm_dns_fallback_lookup(string $host): array {
    $ipv4 = @gethostbynamel($host);
    $a = is_array($ipv4) ? ['status' => 'ok', 'addresses' => array_values(array_map('strval', $ipv4))] : ['status' => 'error'];
    $aaaa = ['status' => 'error'];
    if (function_exists('dns_get_record')) {
        $records = @dns_get_record($host, DNS_AAAA);
        if (is_array($records)) {
            $list = [];
            foreach ($records as $record) {
                if (!empty($record['ipv6'])) $list[] = (string)$record['ipv6'];
            }
            $aaaa = ['status' => 'ok', 'addresses' => $list];
        }
    }
    return ['a' => $a, 'aaaa' => $aaaa];
}
