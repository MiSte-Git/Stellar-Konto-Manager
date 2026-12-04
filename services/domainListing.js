// Datenschutz: Wer hier Empfaenger oder uebermittelte Daten aendert, prueft die Abschnitte Direkte Abfragen aus
// Ihrem Browser und Abfragen durch den Server dieser Anwendung in frontend/src/locales/de/legal.json (Review XD-29).
// GET /api/trade/domain: was eine Domain in ihrer stellar.toml ueber sich sagt (Token in [[CURRENCIES]],
// Konten in ACCOUNTS, NETWORK_PASSPHRASE). Gegenstueck: api/domainListing.php, gemeinsame Faelle in
// test/assets/domain-listing.json.
//
// Das ist die Aussage der Domain, kein Beleg: Jede Domain kann jeden Issuer nennen, und jedes Konto traegt seine
// Home-Domain selbst ein. Das Frontend zeigt deshalb immer beide Richtungen als Fakten (Regel 4, kein Urteil).
//
// Eingabe nur als ASCII-Hostname (IDN nur als Punycode xn--), sonst kein Abruf. Abruf ueber denselben Weg wie
// /facts (fetchTextWithTimeout: SSRF-Schutz, nur https, Groesse, Weiterleitungen) und dieselben Grenzen beim Lesen.
const toml = require('toml');
const { asciiTrim, isClassicAccount } = require('./addressKind.js');
const { fetchTextWithTimeout, looksLikeHtml, classifyTomlError, assertStructureDepth } = require('./tradeService.js');
const { NETWORKS, passphraseFor } = require('./stellarNetworks.js');

const ASSET_CODE_RE = /^[A-Za-z0-9]{1,12}$/;
const MAX_DOMAIN_ITEMS = 50;
const MAX_DOMAIN_INPUT_LENGTH = 300;

/**
 * Domain aus der Eingabe: https:// bzw. http:// vorn, Pfad, Query, Anker und ein Punkt am Ende fallen weg.
 * Nur A-Z, a-z, 0-9, Bindestrich und Punkt (geprueft vor der Kleinschreibung, damit kein Unicode wie das
 * Kelvin-Zeichen zu ASCII wird, Review HD-3), dann Kleinschreibung. Mindestens zwei Labels, je 1 bis 63 Zeichen
 * ohne Bindestrich am Rand, gesamt hoechstens 253. Die letzte Stufe darf keine Zahl sein, auch nicht hexadezimal
 * (0x..), sonst lesen URL-Parser den Host als IPv4 (127.0x1, Review HD-4). Sonst null.
 */
function normalizeDomainInput(raw) {
  if (typeof raw !== 'string' || raw.length > MAX_DOMAIN_INPUT_LENGTH) return null;
  let d = asciiTrim(raw);
  d = d.replace(/^https?:\/\//i, '');
  d = d.replace(/[/?#][\s\S]*$/, '');
  d = d.replace(/\.$/, '');
  if (!d || d.length > 253 || !/^[A-Za-z0-9.-]+$/.test(d)) return null;
  d = d.toLowerCase();
  const labels = d.split('.');
  if (labels.length < 2) return null;
  for (const label of labels) {
    if (!label || label.length > 63 || label.startsWith('-') || label.endsWith('-')) return null;
  }
  if (/^(0x[0-9a-f]*|[0-9]+)$/.test(labels[labels.length - 1])) return null;
  return d;
}

/**
 * Netz laut NETWORK_PASSPHRASE der Datei als bekannte Kennung, nie als Freitext (Review HD-1: der Text gehoert der
 * Domain und kaeme sonst in einen SKM-Satz). null: Datei nennt keins.
 */
function fileNetworkOf(passphrase) {
  if (passphrase === null) return null;
  const hit = Object.values(NETWORKS).find((n) => n.passphrase === passphrase);
  return hit ? hit.id : 'unknown';
}

const isTable = (v) => Object.prototype.toString.call(v) === '[object Object]';

/**
 * Liest Token, Konten und Netz aus dem TOML-Text. Nur Text-Werte; ungueltige Eintraege fallen weg und werden
 * gezaehlt, Doppel ebenfalls; hoechstens MAX_DOMAIN_ITEMS je Liste (truncated). Top-Level-Keys ohne
 * Gross-/Kleinschreibung, in der Reihenfolge der Datei; bei mehreren NETWORK_PASSPHRASE zaehlt der erste Text-Wert.
 * expectedPassphrase: Netz der Anfrage; networkMatches null, wenn die Datei keins nennt. Das Netz der Datei kommt
 * nur als Kennung zurueck (fileNetwork: public, testnet, futurenet, unknown oder null), nie als Text.
 */
function parseDomainListingToml(text, expectedPassphrase) {
  const root = toml.parse(String(text || ''));
  assertStructureDepth(root);
  const currencies = [];
  const accounts = [];
  const seenAssets = new Set();
  const seenAccounts = new Set();
  let skipped = 0;
  let truncatedCurrencies = false;
  let truncatedAccounts = false;
  let passphrase = null;
  for (const [key, value] of Object.entries(root || {})) {
    const k = key.toLowerCase();
    if (k === 'currencies') {
      for (const entry of (Array.isArray(value) ? value : [value])) {
        if (!isTable(entry)) { skipped += 1; continue; }
        const lower = Object.fromEntries(Object.entries(entry).map(([ek, ev]) => [ek.toLowerCase(), ev]));
        const code = lower.code;
        const issuer = lower.issuer;
        if (typeof code !== 'string' || !ASSET_CODE_RE.test(code) || typeof issuer !== 'string' || !isClassicAccount(issuer)) {
          skipped += 1;
          continue;
        }
        const id = `${code}:${issuer}`;
        if (seenAssets.has(id)) continue;
        if (currencies.length >= MAX_DOMAIN_ITEMS) { truncatedCurrencies = true; continue; }
        seenAssets.add(id);
        currencies.push({ assetCode: code, assetIssuer: issuer });
      }
    } else if (k === 'accounts') {
      if (!Array.isArray(value)) { skipped += 1; continue; }
      for (const acc of value) {
        if (typeof acc !== 'string' || !isClassicAccount(acc)) { skipped += 1; continue; }
        if (seenAccounts.has(acc)) continue;
        if (accounts.length >= MAX_DOMAIN_ITEMS) { truncatedAccounts = true; continue; }
        seenAccounts.add(acc);
        accounts.push(acc);
      }
    } else if (k === 'network_passphrase' && passphrase === null && typeof value === 'string') {
      passphrase = value;
    }
  }
  return {
    fileNetwork: fileNetworkOf(passphrase),
    networkMatches: passphrase === null ? null : passphrase === expectedPassphrase,
    currencies,
    accounts,
    skipped,
    truncated: { currencies: truncatedCurrencies, accounts: truncatedAccounts },
  };
}

/** Antwort fuer /api/trade/domain. fetchText nur fuer Tests. Wirft nur bei ungueltiger Eingabe. */
async function fetchDomainListing({ domain: rawDomain, network, fetchText = fetchTextWithTimeout }) {
  // Mehrfaches ?domain= kommt in Express als Array: kein Text, 400 (PHP gleich, Review HD-14)
  const domain = normalizeDomainInput(rawDomain);
  if (!domain) throw new Error('domainSearch.invalidInput:domainInvalid');
  const url = `https://${domain}/.well-known/stellar.toml`;
  const empty = {
    domain, url, fileNetwork: null, networkMatches: null, currencies: [], accounts: [], skipped: 0,
    truncated: { currencies: false, accounts: false },
  };
  try {
    const text = await fetchText(url);
    if (looksLikeHtml(text)) throw new Error('toml.invalidFormat');
    return { ...empty, status: 'loaded', error: '', ...parseDomainListingToml(text, passphraseFor(network)) };
  } catch (error) {
    return { ...empty, status: 'failed', error: classifyTomlError(error) };
  }
}

module.exports = {
  normalizeDomainInput,
  parseDomainListingToml,
  fetchDomainListing,
  MAX_DOMAIN_ITEMS,
};
