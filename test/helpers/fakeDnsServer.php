<?php
// Lokaler Nameserver nur fuer test/dnsResolve.test.php (127.0.0.1, UDP und TCP auf demselben Port). Gibt den Port
// auf stdout aus und laeuft hoechstens 30 s. Modi:
//   silent     nimmt Fragen an, antwortet nie
//   answer     antwortet per UDP (A 203.0.113.53, AAAA 2001:db8::53)
//   spoof      sendet vor der echten Antwort ein Paket mit falscher ID und eines mit falscher Frage (10.0.0.1)
//   tc-answer  UDP mit TC, TCP antwortet (A 203.0.113.54, AAAA 2001:db8::54)
//   tc-hang    UDP mit TC, TCP nimmt an und antwortet nie
//   tcp-drip   UDP mit TC, TCP sendet die Laenge und dann alle 0,4 s ein Byte
declare(strict_types=1);

$mode = $argv[1] ?? 'silent';
$tcp = null;
$udp = null;
for ($try = 0; $try < 20 && !$udp; $try++) {
    $tcp = stream_socket_server('tcp://127.0.0.1:0', $errno, $errstr);
    if (!$tcp) exit(1);
    $port = (int)substr((string)strrchr(stream_socket_get_name($tcp, false), ':'), 1);
    $udp = @stream_socket_server("udp://127.0.0.1:{$port}", $errno, $errstr, STREAM_SERVER_BIND);
    if (!$udp) fclose($tcp);
}
if (!$udp) exit(1);
echo $port, "\n";
fflush(STDOUT);

function fake_answer(string $query, bool $tc, string $suffix, ?int $id = null, ?string $qname = null): string {
    $qid = $id ?? unpack('n', $query)[1];
    $question = substr($query, 12);
    if ($qname !== null) $question = $qname . substr($question, -4);
    $qtype = unpack('n', substr($question, -4, 2))[1];
    if ($tc) return pack('nnnnnn', $qid, 0x8380, 1, 0, 0, 0) . $question;
    $rdata = $qtype === 28 ? inet_pton('2001:db8::' . $suffix) : inet_pton('203.0.113.' . $suffix);
    if ($qname !== null) $rdata = $qtype === 28 ? inet_pton('fc00::1') : inet_pton('10.0.0.1');
    return pack('nnnnnn', $qid, 0x8180, 1, 1, 0, 0) . $question
        . pack('nnnNn', 0xC00C, $qtype, 1, 60, strlen($rdata)) . $rdata;
}

$clients = [];
$started = microtime(true);
while (microtime(true) - $started < 30) {
    $read = array_merge([$udp, $tcp], array_values($clients));
    $write = $except = null;
    if (@stream_select($read, $write, $except, 0, 200000) < 1) continue;
    foreach ($read as $sock) {
        if ($sock === $udp) {
            $query = stream_socket_recvfrom($udp, 65535, 0, $peer);
            if (!is_string($query) || strlen($query) < 17 || $mode === 'silent') continue;
            if ($mode === 'spoof') {
                stream_socket_sendto($udp, fake_answer($query, false, '1', unpack('n', $query)[1] ^ 0xFFFF), 0, $peer);
                stream_socket_sendto($udp, fake_answer($query, false, '1', null, "\x04evil\x07example\x00"), 0, $peer);
            }
            $tc = in_array($mode, ['tc-answer', 'tc-hang', 'tcp-drip'], true);
            stream_socket_sendto($udp, fake_answer($query, $tc, '53'), 0, $peer);
        } elseif ($sock === $tcp) {
            $client = @stream_socket_accept($tcp, 0);
            if ($client) $clients[(int)$client] = $client;
        } else {
            $data = fread($sock, 2);
            if ($data === '' || $data === false) {
                unset($clients[(int)$sock]);
                fclose($sock);
                continue;
            }
            $len = unpack('n', str_pad($data, 2, "\0"))[1];
            $query = '';
            while (strlen($query) < $len && !feof($sock)) $query .= fread($sock, $len - strlen($query));
            if ($mode === 'tc-hang') continue;
            $answer = fake_answer($query, false, '54');
            if ($mode === 'tcp-drip') {
                fwrite($sock, pack('n', strlen($answer)));
                foreach (str_split($answer) as $byte) {
                    usleep(400000);
                    if (@fwrite($sock, $byte) === false) break;
                }
                continue;
            }
            fwrite($sock, pack('n', strlen($answer)) . $answer);
        }
    }
}
