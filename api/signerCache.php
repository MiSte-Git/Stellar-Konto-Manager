<?php
declare(strict_types=1);

const SKM_SIGNER_CACHE_TTL_SECONDS = 30;
const SKM_SIGNER_CACHE_LIMIT = 512;

function skm_read_signer_cache(string $file): array {
    if (!is_file($file)) return [];
    $text = @file_get_contents($file);
    $data = $text === false ? null : json_decode($text, true);
    return is_array($data) ? $data : [];
}

function skm_signer_cache_entry_is_fresh(mixed $entry, int $now): bool {
    return is_array($entry) && is_array($entry['data'] ?? null) && is_int($entry['fetchedAt'] ?? null)
        && $now - $entry['fetchedAt'] < SKM_SIGNER_CACHE_TTL_SECONDS;
}

function skm_prune_signer_cache(array $entries, int $now): array {
    $entries = array_filter($entries, fn($entry) => skm_signer_cache_entry_is_fresh($entry, $now));
    if (count($entries) <= SKM_SIGNER_CACHE_LIMIT) return $entries;
    // PHP sortiert stabil. Bei gleichem Abrufzeitpunkt bleibt die Schreibreihenfolge erhalten.
    uasort($entries, fn($a, $b) => $a['fetchedAt'] <=> $b['fetchedAt']);
    return array_slice($entries, -SKM_SIGNER_CACHE_LIMIT, null, true);
}

function skm_write_signer_cache_entry(string $file, string $key, array $entry, callable $clock): void {
    // Ein separates Lockfile bleibt auch beim atomaren Austausch der Cache-Datei gültig.
    $lock = @fopen($file . '.lock', 'c');
    if ($lock === false) return;
    $tmp = null;
    try {
        if (!@flock($lock, LOCK_EX)) return;
        $entries = skm_read_signer_cache($file);
        $now = $clock();
        $current = $entries[$key] ?? null;
        if (!skm_signer_cache_entry_is_fresh($current, $now) || $current['fetchedAt'] <= $entry['fetchedAt']) {
            unset($entries[$key]);
            $entries[$key] = $entry;
        }
        $data = json_encode(skm_prune_signer_cache($entries, $now), JSON_THROW_ON_ERROR);
        $tmp = $file . '.tmp.' . bin2hex(random_bytes(8));
        if (@file_put_contents($tmp, $data) === strlen($data) && @rename($tmp, $file)) {
            $tmp = null;
        }
    } catch (Throwable) {
        // Der Cache ist optional. Ein bestätigter Horizon-Abruf bleibt verwendbar.
    } finally {
        if ($tmp !== null) @unlink($tmp);
        fclose($lock);
    }
}

function skm_cached_signers(array &$memo, string $file, string $key, callable $fetch, callable $clock): array {
    $now = $clock();
    $entry = $memo[$key] ?? null;
    if (skm_signer_cache_entry_is_fresh($entry, $now)) return $entry['data'];

    $entry = skm_read_signer_cache($file)[$key] ?? null;
    $now = $clock();
    if (!skm_signer_cache_entry_is_fresh($entry, $now)) {
        // Horizon läuft vor dem Dateilock. Die TTL beginnt erst bei der Antwort.
        $data = $fetch();
        $now = $clock();
        $entry = ['data' => $data, 'fetchedAt' => $now];
        // Ein Fehler gilt nur im laufenden Request und wird nie auf Platte geschrieben.
        if (($data['ok'] ?? true) !== false) {
            skm_write_signer_cache_entry($file, $key, $entry, $clock);
        }
    }
    unset($memo[$key]);
    $memo[$key] = $entry;
    $memo = skm_prune_signer_cache($memo, $now);
    return $entry['data'];
}
