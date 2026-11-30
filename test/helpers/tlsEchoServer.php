<?php
// TLS-Server nur fuer test/idnPinning.test.php (127.0.0.1): Zertifikat und Schluessel aus $argv[1] (PEM), antwortet
// auf jede Anfrage mit 200 und dem Host-Header. Gibt den Port auf stdout aus und laeuft hoechstens 30 s.
declare(strict_types=1);

$ctx = stream_context_create(['ssl' => ['local_cert' => $argv[1], 'allow_self_signed' => true, 'verify_peer' => false]]);
$server = stream_socket_server('tls://127.0.0.1:0', $errno, $errstr, STREAM_SERVER_BIND | STREAM_SERVER_LISTEN, $ctx);
if (!$server) {
    fwrite(STDERR, "bind: {$errstr}\n");
    exit(1);
}
echo (int)substr((string)strrchr(stream_socket_get_name($server, false), ':'), 1), "\n";
fflush(STDOUT);

$started = microtime(true);
while (microtime(true) - $started < 30) {
    $conn = @stream_socket_accept($server, 1);
    if (!$conn) continue; // auch fehlgeschlagene Handshakes (falscher Name beim Client) landen hier
    stream_set_timeout($conn, 2);
    $request = '';
    while (!feof($conn) && strpos($request, "\r\n\r\n") === false && strlen($request) < 8192) {
        $chunk = fread($conn, 1024);
        if ($chunk === false || $chunk === '') break;
        $request .= $chunk;
    }
    $host = preg_match('/\r\nHost: ([^\r\n]*)/i', $request, $m) ? $m[1] : '';
    @fwrite($conn, "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: " . strlen($host) . "\r\nConnection: close\r\n\r\n" . $host);
    fclose($conn);
}
