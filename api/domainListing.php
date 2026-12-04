<?php
// Datenschutz: Wer hier Empfaenger oder uebermittelte Daten aendert, prueft die Abschnitte Direkte Abfragen aus
// Ihrem Browser und Abfragen durch den Server dieser Anwendung in frontend/src/locales/de/legal.json (Review XD-29).
// GET /api/trade/domain: was eine Domain in ihrer stellar.toml ueber sich sagt (Token in [[CURRENCIES]], Konten in
// ACCOUNTS, NETWORK_PASSPHRASE). Gegenstueck zu services/domainListing.js, gemeinsame Faelle in
// test/assets/domain-listing.json. Die Route steht in api/trade.php (domain_listing_route).
//
// Das ist die Aussage der Domain, kein Beleg: Jede Domain kann jeden Issuer nennen, und jedes Konto traegt seine
// Home-Domain selbst ein. Das Frontend zeigt deshalb immer beide Richtungen als Fakten (Regel 4, kein Urteil).
// Eingabe nur als ASCII-Hostname (IDN nur als Punycode xn--), sonst kein Abruf. Abruf ueber fetch_text wie /facts
// (SSRF-Schutz, nur https, Groesse, Weiterleitungen), Lesen mit denselben Grenzen (skm_toml_parse).
declare(strict_types=1);

require_once __DIR__ . '/ssrfGuard.php';
require_once __DIR__ . '/stellarToml.php';
require_once __DIR__ . '/rateLimit.php';
require_once __DIR__ . '/addressKind.php';
require_once __DIR__ . '/stellarNetworks.php';

const DOMAIN_LISTING_MAX_ITEMS = 50;
const DOMAIN_LISTING_MAX_INPUT_LENGTH = 300;
// Gleiches Budget wie DOMAIN_LISTING_RATE_LIMIT_* in services/rateLimit.js.
const DOMAIN_LISTING_RATE_LIMIT_MAX = 30;
const DOMAIN_LISTING_RATE_LIMIT_WINDOW_SECONDS = 60;
const DOMAIN_LISTING_ASSET_CODE_RE = '/^[A-Za-z0-9]{1,12}$/';

function domain_listing_rate_limit_check_and_record(string $ip): int {
    return rateLimitCheckAndRecord(
        rateLimitPath('DOMAIN_LISTING_RATE_LIMIT_PATH', 'domain_listing_rate_limit.json'),
        $ip,
        DOMAIN_LISTING_RATE_LIMIT_MAX,
        DOMAIN_LISTING_RATE_LIMIT_WINDOW_SECONDS
    );
}

/** ASCII-Leerraum wie asciiTrim in services/addressKind.js. */
function domain_listing_ascii_trim(string $s): string {
    return trim($s, " \t\n\r\0\x0B");
}

/**
 * Gleich wie normalizeDomainInput in services/domainListing.js; null bei ungueltiger Eingabe. Alle Muster mit
 * \z bzw. D: $ passt in PCRE sonst auch vor einem abschliessenden Zeilenumbruch (Review HD-2). Die letzte Stufe
 * darf keine Zahl sein, auch nicht hexadezimal (Review HD-4).
 */
function skm_normalize_domain_input($raw): ?string {
    if (!is_string($raw) || strlen($raw) > DOMAIN_LISTING_MAX_INPUT_LENGTH) return null;
    $d = domain_listing_ascii_trim($raw);
    $d = (string)preg_replace('#^https?://#i', '', $d);
    $d = (string)preg_replace('#[/?\#].*\z#s', '', $d);
    $d = (string)preg_replace('/\.\z/', '', $d);
    if ($d === '' || strlen($d) > 253 || !preg_match('/^[A-Za-z0-9.-]+\z/', $d)) return null;
    $d = strtolower($d);
    $labels = explode('.', $d);
    if (count($labels) < 2) return null;
    foreach ($labels as $label) {
        if ($label === '' || strlen($label) > 63 || $label[0] === '-' || substr($label, -1) === '-') return null;
    }
    if (preg_match('/^(0x[0-9a-f]*|[0-9]+)\z/', $labels[count($labels) - 1])) return null;
    return $d;
}

/** Netz laut NETWORK_PASSPHRASE als Kennung, nie als Freitext (Review HD-1). Gleich wie fileNetworkOf in Node. */
function skm_file_network_of(?string $passphrase): ?string {
    if ($passphrase === null) return null;
    foreach (SKM_NETWORKS as $id => $cfg) {
        if ($cfg['passphrase'] === $passphrase) return $id;
    }
    return 'unknown';
}

/**
 * Mehrfaches domain= in der Query (PHP nimmt sonst den letzten Wert, Express liefert ein Array und damit 400):
 * gleich behandeln, Review HD-14.
 */
function skm_domain_param_from_query(string $queryString, $parsed) {
    $count = 0;
    foreach (explode('&', $queryString) as $pair) {
        $name = urldecode(explode('=', $pair, 2)[0]);
        if ($name === 'domain' || strpos($name, 'domain[') === 0) $count++;
    }
    return $count > 1 ? null : $parsed;
}

/** Gleich wie parseDomainListingToml in services/domainListing.js. Wirft RuntimeException bei ungueltiger Datei. */
function skm_parse_domain_listing_toml(string $text, string $expectedPassphrase): array {
    $root = skm_toml_parse($text);
    $currencies = [];
    $accounts = [];
    $seenAssets = [];
    $seenAccounts = [];
    $skipped = 0;
    $truncatedCurrencies = false;
    $truncatedAccounts = false;
    $passphrase = null;
    foreach (get_object_vars($root) as $key => $value) {
        $k = skm_toml_lower_key((string)$key);
        if ($k === 'currencies') {
            $list = is_array($value) ? $value : [$value];
            foreach ($list as $entry) {
                if (!($entry instanceof stdClass)) { $skipped++; continue; }
                $lower = [];
                foreach (get_object_vars($entry) as $ek => $ev) $lower[skm_toml_lower_key((string)$ek)] = $ev;
                $code = $lower['code'] ?? null;
                $issuer = $lower['issuer'] ?? null;
                if (!is_string($code) || !preg_match(DOMAIN_LISTING_ASSET_CODE_RE, $code) || !is_string($issuer) || !skm_is_classic_account($issuer)) {
                    $skipped++;
                    continue;
                }
                $id = $code . ':' . $issuer;
                if (isset($seenAssets[$id])) continue;
                if (count($currencies) >= DOMAIN_LISTING_MAX_ITEMS) { $truncatedCurrencies = true; continue; }
                $seenAssets[$id] = true;
                $currencies[] = ['assetCode' => $code, 'assetIssuer' => $issuer];
            }
        } elseif ($k === 'accounts') {
            if (!is_array($value)) { $skipped++; continue; }
            foreach ($value as $acc) {
                if (!is_string($acc) || !skm_is_classic_account($acc)) { $skipped++; continue; }
                if (isset($seenAccounts[$acc])) continue;
                if (count($accounts) >= DOMAIN_LISTING_MAX_ITEMS) { $truncatedAccounts = true; continue; }
                $seenAccounts[$acc] = true;
                $accounts[] = $acc;
            }
        } elseif ($k === 'network_passphrase' && $passphrase === null && is_string($value)) {
            $passphrase = $value;
        }
    }
    return [
        'fileNetwork' => skm_file_network_of($passphrase),
        'networkMatches' => $passphrase === null ? null : $passphrase === $expectedPassphrase,
        'currencies' => $currencies,
        'accounts' => $accounts,
        'skipped' => $skipped,
        'truncated' => ['currencies' => $truncatedCurrencies, 'accounts' => $truncatedAccounts],
    ];
}

/**
 * Antwort fuer /api/trade/domain. $fetchText(url): string, wirft bei Fehlern (Meldung fuer classify_toml_error).
 * Rueckgabe null bei ungueltiger Eingabe.
 */
function skm_fetch_domain_listing($rawDomain, string $network, callable $fetchText): ?array {
    $domain = skm_normalize_domain_input($rawDomain);
    if ($domain === null) return null;
    $url = 'https://' . $domain . '/.well-known/stellar.toml';
    $empty = [
        'domain' => $domain, 'url' => $url, 'fileNetwork' => null, 'networkMatches' => null,
        'currencies' => [], 'accounts' => [], 'skipped' => 0,
        'truncated' => ['currencies' => false, 'accounts' => false],
    ];
    try {
        $text = $fetchText($url);
        if (looks_like_html($text)) throw new RuntimeException('toml_invalid_format');
        $parsed = skm_parse_domain_listing_toml($text, skm_network_config($network)['passphrase']);
        return array_merge($empty, ['status' => 'loaded', 'error' => ''], $parsed);
    } catch (Throwable $e) {
        return array_merge($empty, ['status' => 'failed', 'error' => classify_toml_error($e->getMessage() ?: 'fetchFailed')]);
    }
}
