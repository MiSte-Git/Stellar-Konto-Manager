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
const {
  fetchTextWithTimeout, looksLikeHtml, classifyTomlError,
  TOML_MAX_STRUCTURE_DEPTH, TOML_MAX_NODES, TOML_MAX_KEYS_PER_TABLE,
} = require('./tradeService.js');
const { passphraseFor } = require('./stellarNetworks.js');

const ASSET_CODE_RE = /^[A-Za-z0-9]{1,12}$/;
const MAX_DOMAIN_ITEMS = 50;
const MAX_DOMAIN_INPUT_LENGTH = 300;

/**
 * Domain aus der Eingabe: https:// bzw. http:// vorn, Pfad, Query, Anker und ein Punkt am Ende fallen weg,
 * Kleinschreibung. Nur a-z, 0-9, Bindestrich und Punkt, mindestens zwei Labels, je 1 bis 63 Zeichen ohne
 * Bindestrich am Rand, gesamt hoechstens 253, die letzte Stufe nicht nur aus Ziffern (keine IP). Sonst null.
 */
function normalizeDomainInput(raw) {
  if (typeof raw !== 'string' || raw.length > MAX_DOMAIN_INPUT_LENGTH) return null;
  let d = asciiTrim(raw);
  d = d.replace(/^https?:\/\//i, '');
  d = d.replace(/[/?#].*$/s, '');
  d = d.replace(/\.$/, '').toLowerCase();
  if (!d || d.length > 253 || !/^[a-z0-9.-]+$/.test(d)) return null;
  const labels = d.split('.');
  if (labels.length < 2) return null;
  for (const label of labels) {
    if (!label || label.length > 63 || label.startsWith('-') || label.endsWith('-')) return null;
  }
  if (/^[0-9]+$/.test(labels[labels.length - 1])) return null;
  return d;
}

const isTable = (v) => Object.prototype.toString.call(v) === '[object Object]';

function assertLimits(root) {
  const stack = [[root, 1]];
  let nodes = 1;
  while (stack.length) {
    const [value, level] = stack.pop();
    if (level > TOML_MAX_STRUCTURE_DEPTH) throw new Error('toml.invalidFormat');
    let children = null;
    if (Array.isArray(value)) children = value;
    else if (isTable(value)) {
      children = Object.values(value);
      if (children.length > TOML_MAX_KEYS_PER_TABLE) throw new Error('toml.invalidFormat');
    }
    if (!children) continue;
    nodes += children.length;
    if (nodes > TOML_MAX_NODES) throw new Error('toml.invalidFormat');
    for (const child of children) if (Array.isArray(child) || isTable(child)) stack.push([child, level + 1]);
  }
}

/**
 * Liest Token, Konten und Netz aus dem TOML-Text. Nur Text-Werte; ungueltige Eintraege fallen weg und werden
 * gezaehlt, Doppel ebenfalls; hoechstens MAX_DOMAIN_ITEMS je Liste (truncated). Top-Level-Keys ohne
 * Gross-/Kleinschreibung, in der Reihenfolge der Datei; bei mehreren NETWORK_PASSPHRASE zaehlt der erste.
 * expectedPassphrase: Netz der Anfrage; networkMatches null, wenn die Datei keins nennt.
 */
function parseDomainListingToml(text, expectedPassphrase) {
  const root = toml.parse(String(text || ''));
  assertLimits(root);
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
    networkPassphrase: passphrase ?? '',
    networkMatches: passphrase === null ? null : passphrase === expectedPassphrase,
    currencies,
    accounts,
    skipped,
    truncated: { currencies: truncatedCurrencies, accounts: truncatedAccounts },
  };
}

/** Antwort fuer /api/trade/domain. fetchText nur fuer Tests. Wirft nur bei ungueltiger Eingabe. */
async function fetchDomainListing({ domain: rawDomain, network, fetchText = fetchTextWithTimeout }) {
  const domain = normalizeDomainInput(rawDomain);
  if (!domain) throw new Error('domainSearch.invalidInput:domainInvalid');
  const url = `https://${domain}/.well-known/stellar.toml`;
  const empty = {
    domain, url, networkPassphrase: '', networkMatches: null, currencies: [], accounts: [], skipped: 0,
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
