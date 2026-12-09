<?php
declare(strict_types=1);

require __DIR__ . '/../api/signerCache.php';

function check(string $description, bool $ok): void {
    if (!$ok) throw new RuntimeException($description);
    echo "✔ {$description}\n";
}

function waitForFile(string $path): void {
    $deadline = microtime(true) + 5;
    do {
        clearstatcache(true, $path);
        if (is_file($path)) return;
        usleep(1000);
    } while (microtime(true) < $deadline);
    throw new RuntimeException('Test-Barriere nicht erreicht: ' . basename($path));
}

if (($argv[1] ?? '') === 'worker') {
    [, , $dir, $account] = $argv;
    $memo = [];
    $result = skm_cached_signers($memo, "$dir/concurrent.json", "testnet:$account", function () use ($dir, $account) {
        touch("$dir/start-$account");
        waitForFile("$dir/release");
        return ['ok' => true, 'sequence' => $account];
    }, fn() => 1000);
    exit($result === ['ok' => true, 'sequence' => $account] ? 0 : 1);
}

$fixture = json_decode(file_get_contents(__DIR__ . '/assets/signer-cache.json'), true, 512, JSON_THROW_ON_ERROR);
$ttl = $fixture['ttlSeconds'];
$limit = $fixture['maxEntries'];
$dir = sys_get_temp_dir() . '/skm-signer-cache-' . bin2hex(random_bytes(8));
if (!mkdir($dir, 0700)) throw new RuntimeException('Testverzeichnis konnte nicht erstellt werden');

try {
    $file = "$dir/signers.json";
    $now = 1000;
    $calls = 0;
    $clock = function () use (&$now) { return $now; };
    $fetch = function () use (&$now, &$calls) {
        $now += 5;
        return ['ok' => true, 'sequence' => ++$calls];
    };
    $memo = [];
    $first = skm_cached_signers($memo, $file, 'testnet:A', $fetch, $clock);
    check('Erster Horizon-Abruf speichert den Zeitpunkt der Antwort', $first['sequence'] === 1
        && skm_read_signer_cache($file)['testnet:A']['fetchedAt'] === 1005);
    $now = 1005 + $ttl - 1;
    check('Treffer aus dem Request-Memo kurz vor Ablauf',
        skm_cached_signers($memo, $file, 'testnet:A', $fetch, $clock) === $first);
    $memo = [];
    check('Treffer aus der Datei in einem neuen Request',
        skm_cached_signers($memo, $file, 'testnet:A', $fetch, $clock) === $first);
    $now++;
    check('Genau bei Ablauf ist im selben Request ein neuer Abruf nötig',
        skm_cached_signers($memo, $file, 'testnet:A', $fetch, $clock)['sequence'] === 2);
    $now += $ttl;
    $memo = [];
    $other = skm_cached_signers($memo, $file, 'public:A', $fetch, $clock);
    check('Neuer Abruf im anderen Netz entfernt den verfallenen Eintrag',
        $other['sequence'] === 3 && array_keys(skm_read_signer_cache($file)) === ['public:A']);

    $entries = ['testnet:alt' => ['data' => $first, 'fetchedAt' => $now - 1]];
    for ($i = 0; $i < $limit - 1; $i++) {
        $entries["testnet:$i"] = ['data' => $first, 'fetchedAt' => $now];
    }
    file_put_contents($file, json_encode($entries));
    $memo = [];
    $fetchSameTime = fn() => ['ok' => true, 'sequence' => 10];
    skm_cached_signers($memo, $file, 'testnet:alt', $fetchSameTime, $clock);
    skm_cached_signers($memo, $file, 'testnet:neu', $fetchSameTime, $clock);
    $stored = skm_read_signer_cache($file);
    check('Bei Überlauf fällt der älteste Abruf trotz Cache-Treffer weg',
        count($stored) === $limit && !isset($stored['testnet:alt'])
        && isset($stored['testnet:0'], $stored['testnet:neu']));
    skm_cached_signers($memo, $file, 'testnet:noch-neuer', $fetchSameTime, $clock);
    $stored = skm_read_signer_cache($file);
    check('Bei gleichem Zeitpunkt fällt der zuerst geschriebene Eintrag weg',
        count($stored) === $limit && !isset($stored['testnet:0'])
        && isset($stored['testnet:1'], $stored['testnet:neu'], $stored['testnet:noch-neuer']));

    $before = file_get_contents($file);
    $now += $ttl;
    $failure = ['ok' => false, 'notFound' => false];
    $firstFailure = skm_cached_signers($memo, $file, 'testnet:neu', fn() => $failure, $clock);
    check('Ein Horizon-Fehler liefert keine abgelaufenen Signer und ändert die Datei nicht',
        $firstFailure === $failure && file_get_contents($file) === $before);
    $sameRequest = skm_cached_signers($memo, $file, 'testnet:neu', $fetchSameTime, $clock);
    $memo = [];
    $nextRequest = skm_cached_signers($memo, $file, 'testnet:neu', $fetchSameTime, $clock);
    check('Fehler werden nur im laufenden PHP-Request gemerkt',
        $sameRequest === $failure && $nextRequest === ['ok' => true, 'sequence' => 10]);

    mkdir("$dir/unwritable.json");
    $memo = [];
    $data = skm_cached_signers($memo, "$dir/unwritable.json", 'testnet:A', $fetchSameTime, $clock);
    check('Cache-Dateitausch darf fehlschlagen, Horizon-Antwort bleibt nutzbar',
        $data === $fetchSameTime() && is_dir("$dir/unwritable.json")
        && glob("$dir/unwritable.json.tmp.*") === []);
    rmdir("$dir/unwritable.json");

    $workers = [];
    try {
        foreach (['A', 'B'] as $account) {
            $log = "$dir/$account.log";
            $process = proc_open([PHP_BINARY, __FILE__, 'worker', $dir, $account],
                [1 => ['file', $log, 'w'], 2 => ['file', $log, 'a']], $pipes);
            if ($process === false) throw new RuntimeException('PHP-Testprozess konnte nicht gestartet werden');
            $workers[$account] = $process;
        }
        waitForFile("$dir/start-A");
        waitForFile("$dir/start-B");
        $lock = fopen("$dir/concurrent.json.lock", 'c');
        if ($lock === false) throw new RuntimeException('Cache-Lockfile konnte nicht geöffnet werden');
        try {
            check('Der Cache-Dateilock ist frei, während beide Horizon-Abrufe laufen',
                flock($lock, LOCK_EX | LOCK_NB));
        } finally {
            fclose($lock);
        }
        touch("$dir/release");
        foreach ($workers as $account => $process) {
            $exitCode = proc_close($process);
            unset($workers[$account]);
            check("Worker $account liefert die Horizon-Daten", $exitCode === 0);
        }
        $stored = skm_read_signer_cache("$dir/concurrent.json");
        check('Beide parallelen Updates aus ursprünglich leerem Cache bleiben erhalten',
            count($stored) === 2
            && $stored['testnet:A']['data']['sequence'] === 'A'
            && $stored['testnet:B']['data']['sequence'] === 'B');
    } finally {
        foreach ($workers as $process) {
            proc_terminate($process);
            proc_close($process);
        }
    }
} finally {
    foreach (glob("$dir/*") as $entry) {
        if (is_dir($entry)) rmdir($entry); else unlink($entry);
    }
    rmdir($dir);
}
