import { resolveFeePerOp } from './fees.js';
import { loadPoolTrustlineUsage, trustlineAssetKey } from './poolTrustlineUsage.js';
import { NETWORKS, horizonUrlFor, normalizeNetworkId, passphraseFor, readStoredNetworkId } from '../../config/networks.js';
import { apiUrl } from '../apiBase.js';
import { isFlowNetworkCurrent, NETWORK_CHANGED_CODE } from '../globalNetwork.js';
import { attachSignatures, toCollectedSigner } from '../signers/signTransaction.js';
import {
  ADDRESS_KINDS,
  CONTRACT_ADDRESS_ERROR,
  INVALID_ADDRESS_ERROR,
  isClassicAccount,
  isContractAddress,
  isPaymentDestination,
  parseStellarAddress,
} from './addressType.js';
import {
  Horizon,
  StrKey,
  Operation,
  TransactionBuilder,
  Asset
} from '@stellar/stellar-sdk';
import { joinedMemo } from './joinedTransaction.js';

// Simple retry helper for Horizon 429 rate limits
function sleep(ms) { return new Promise((res) => setTimeout(res, ms)); }
async function withHorizonRetry(fn, { retries = 3, baseDelay = 1200, maxDelay = 30000 } = {}) {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (e) {
      const status = e?.response?.status || e?.status;
      if (status === 429 && attempt < retries) {
        // Respect Retry-After / X-RateLimit-Reset style headers if present
        let headerDelayMs = 0;
        try {
          const h = e?.response?.headers;
          const getHeader = (name) => {
            if (!h) return null;
            if (typeof h.get === 'function') return h.get(name);
            const key = Object.keys(h).find(k => k.toLowerCase() === name.toLowerCase());
            return key ? h[key] : null;
          };
          const ra = parseFloat(getHeader('retry-after') || getHeader('Retry-After') || '0');
          if (!Number.isNaN(ra) && ra > 0) {
            headerDelayMs = Math.min(maxDelay, Math.round(ra * 1000));
          } else {
            // Some proxies expose x-ratelimit-reset as seconds until reset or as epoch seconds
            const resetValRaw = getHeader('x-ratelimit-reset') || getHeader('X-RateLimit-Reset');
            if (resetValRaw) {
              const resetVal = parseFloat(resetValRaw);
              if (!Number.isNaN(resetVal) && resetVal > 0) {
                // Heuristic: treat small numbers as seconds-until-reset; large as epoch seconds
                if (resetVal < 1e6) {
                  headerDelayMs = Math.min(maxDelay, Math.round(resetVal * 1000));
                } else {
                  const nowSec = Date.now() / 1000;
                  const delta = Math.max(0, resetVal - nowSec);
                  headerDelayMs = Math.min(maxDelay, Math.round(delta * 1000));
                }
              }
            }
          }
        } catch { /* noop */ }

        const backoffMs = Math.min(maxDelay, Math.round(baseDelay * Math.pow(2, attempt)));
        const jitter = Math.floor(Math.random() * 400);
        const delay = Math.max(backoffMs, headerDelayMs) + jitter;
        try { console.warn('[SKM] Horizon 429 – retrying in', delay, 'ms'); } catch { /* noop */ }
        await sleep(delay);
        attempt++;
        continue;
      }
      throw e;
    }
  }
}
// In-memory light cache + de-dup for loadAccount and feeStats
const _accountCache = new Map(); // key => { ts, data }
const _inflightAccount = new Map(); // key => Promise

async function loadAccountCached(server, publicKey, { ttlMs = 15000 } = {}) {
  const baseUrl = (server?.serverURL && String(server.serverURL)) || 'unknown';
  const key = `${baseUrl}::${publicKey}`;
  const now = Date.now();
  const cached = _accountCache.get(key);
  if (cached && now - cached.ts < ttlMs) {
    return cached.data;
  }
  if (_inflightAccount.has(key)) {
    return _inflightAccount.get(key);
  }
  const p = (async () => {
    try {
      const data = await withHorizonRetry(() => server.loadAccount(publicKey), { retries: 5, baseDelay: 1500 });
      _accountCache.set(key, { ts: Date.now(), data });
      return data;
    } finally {
      _inflightAccount.delete(key);
    }
  })();
  _inflightAccount.set(key, p);
  return p;
}

// Eigene Horizon-URL aus localStorage (SKM_HORIZON_URL) nur im Dev-Modus.
// In Produktion erlaubt die CSP (connect-src, Backlog P1.2) ohnehin nur die
// bekannten Horizon-Hosts; ein manipulierter localStorage-Wert soll den
// Verkehr dort nicht umlenken koennen.
function devHorizonOverride() {
  if (!import.meta.env?.DEV) return null;
  try {
    return window?.localStorage?.getItem('SKM_HORIZON_URL') || null;
  } catch {
    return null;
  }
}

// Ohne URL gilt das gespeicherte Netz (SKM_NETWORK). Eine uebergebene URL gilt immer wie uebergeben
// (Netz-Konsistenz Teil 3, 28.11.): Frueher galt auch die Mainnet-URL als "Default", wenn sie gleich
// VITE_HORIZON_URL war, und wurde still auf das gespeicherte Netz umgebogen.
function resolveHorizonUrl(url) {
  // Leere URL: nur im Dev-Modus mit gesetztem SKM_HORIZON_URL die eigene Horizon-URL. Sonst wie ohne URL das
  // gespeicherte Netz (vor Teil 3 war das in Produktion fest Mainnet). Heute uebergibt keine Stelle ''.
  if (url === '') {
    const custom = devHorizonOverride();
    if (custom) return finalizeHorizonUrl(custom);
  }
  const base = url == null || url === '' ? horizonUrlFor(readStoredNetworkId()) : url;
  return finalizeHorizonUrl(base);
}

// Dev-Proxy und relative Basis-URL; aendert das Netz nicht.
function finalizeHorizonUrl(base) {
  const isDev = typeof window !== 'undefined' && window.location && /^http:\/\/(localhost|127\.0\.1|127\.0\.0\.1)/.test(window.location.origin);
  // Wenn wir im Dev auf localhost laufen und Standard-Horizon verwenden, über den Vite-Proxy gehen
  if (isDev && (base === NETWORKS.PUBLIC.horizonUrl || base === `${NETWORKS.PUBLIC.horizonUrl}/`)) {
    return (window.location.origin || 'http://localhost:5173') + '/horizon';
  }
  // Falls in .env bereits '/horizon' steht, in eine absolute URL umwandeln
  if (typeof base === 'string' && base.startsWith('/')) {
    // Allow override via SKM_HORIZON_URL; if set, prefer that instead of proxy
    const lsUrl2 = devHorizonOverride();
    if (lsUrl2) return lsUrl2;
    return (window?.location?.origin || 'http://localhost:5173') + base;
  }
  return base;
}
function allowHttpFor(resolvedUrl) {
  return typeof resolvedUrl === 'string' && resolvedUrl.startsWith('http://');
}
/**
 * Gibt eine neue Horizon-Instanz zurueck. Ohne URL: gespeichertes Netz (SKM_NETWORK); eine URL gilt wie
 * uebergeben. Mit bekanntem Netz besser getHorizonServerForNetwork(netz).
 * @param {string} [url] - Optionale Horizon-URL
 * @returns {Server} - Horizon-Serverinstanz
 */
export function getHorizonServer(url) {
  const resolved = resolveHorizonUrl(url);
  return new Horizon.Server(resolved, { allowHttp: allowHttpFor(resolved) });
}

/**
 * Horizon-Instanz fuer genau dieses Netz, unabhaengig von SKM_NETWORK. Fuer alle Ablaeufe mit
 * bekanntem Netz, besonders wenn Konto, Sequence und Passphrase aus demselben Netz stammen muessen.
 * @param {string} network - Netz-ID (PUBLIC, TESTNET, ...)
 * @returns {Server}
 */
export function getHorizonServerForNetwork(network) {
  const resolved = finalizeHorizonUrl(horizonUrlFor(network));
  return new Horizon.Server(resolved, { allowHttp: allowHttpFor(resolved) });
}

async function fetchFederation(params) {
  const res = await fetch(`${apiUrl('federation')}?${new URLSearchParams(params).toString()}`, {
    credentials: 'omit',
    cache: 'no-store',
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, data };
}

/**
 * Wandelt eine Federation-Adresse (user*domain.tld) in einen Public Key um.
 * SEP-2 laeuft ueber das eigene Backend (/api/federation), nicht direkt im
 * Browser: so muss die CSP (connect-src) keine beliebigen Domains erlauben
 * (Backlog P1.2). Das Backend prueft account_id und Memo bereits; hier wird
 * die account_id trotzdem noch einmal validiert.
 * @param {string} federationAddress - z.B. user*lobstr.co
 * @returns {Promise<{accountId: string, memo?: string, memoType?: string}>}
 * @throws {Error} - error.noFederationId, wenn nichts Gueltiges gefunden wird; error.noFederationServer,
 *   wenn die Domain keinen FEDERATION_SERVER hat
 */
export async function resolveFederationAddress(federationAddress) {
  let result;
  try {
    result = await fetchFederation({ type: 'name', q: String(federationAddress || '').trim() });
  } catch {
    throw new Error('error.noFederationId');
  }
  const data = result.data;
  // Ein Federation-Server, der eine C- oder W-Adresse liefert, bekommt eine eigene Meldung
  // statt "nicht aufloesbar" (Backend: federation.contractAddress).
  if (data?.error === 'federation.contractAddress' || isContractAddress(data?.account_id)) {
    throw new Error(CONTRACT_ADDRESS_ERROR);
  }
  // Domain ohne FEDERATION_SERVER in der stellar.toml: eigener Hinweis statt nicht aufloesbar (28.11.).
  if (data?.error === 'federation.noFederationServer') {
    throw new Error('error.noFederationServer');
  }
  if (!result.ok || !data?.ok || typeof data.account_id !== 'string' || !StrKey.isValidEd25519PublicKey(data.account_id)) {
    throw new Error('error.noFederationId');
  }
  return {
    accountId: data.account_id,
    memo: typeof data.memo === 'string' ? data.memo : undefined,
    memoType: typeof data.memo_type === 'string' ? data.memo_type : undefined,
  };
}

/**
 * Rueckwaertssuche Konto -> Federation-Name ueber das Backend. Das Backend
 * nimmt die home_domain aus Horizon, verlangt name*<home_domain> und loest
 * den Namen zur Gegenprobe wieder vorwaerts auf. Das Ergebnis ist trotzdem
 * nur eine Angabe des Federation-Servers dieser Domain und wird so angezeigt.
 * Liefert nie einen Fehler: bei jedem Problem null.
 * @param {string} accountId - G... Public Key
 * @param {'PUBLIC'|'TESTNET'} network
 * @returns {Promise<{stellarAddress: string, domain: string}|null>}
 */
export async function reverseFederationLookup(accountId, network = 'PUBLIC') {
  try {
    if (!StrKey.isValidEd25519PublicKey(String(accountId || ''))) return null;
    const { ok, data } = await fetchFederation({ type: 'id', q: accountId, network: network === 'TESTNET' ? 'TESTNET' : 'PUBLIC' });
    if (!ok || !data?.ok || data.found !== true) return null;
    const address = typeof data.stellar_address === 'string' ? data.stellar_address : '';
    const domain = typeof data.domain === 'string' ? data.domain.toLowerCase() : '';
    const star = address.lastIndexOf('*');
    // Defensiv dieselben Regeln wie im Backend: nur druckbares ASCII (keine
    // Unicode-Doppelgaenger), genau ein '*', Domain des Namens = home_domain.
    if (!/^[\x21-\x7e]+$/.test(address) || !/^[\x21-\x7e]+$/.test(domain)) return null;
    if (star <= 0 || star !== address.indexOf('*') || address.slice(star + 1).toLowerCase() !== domain) return null;
    return { stellarAddress: address, domain };
  } catch {
    return null;
  }
}

/**
 * Holt alle Trustlines eines Accounts vom Horizon-Server
 * @param {string} publicKey - G... Public Key
 * @returns {Promise<Array>} - Liste der Trustlines mit Asset-Infos
 * @throws {Error} - Wenn ungültig oder nicht abrufbar
 */
export async function loadTrustlines(publicKey, serverOverride, options = {}) {
  const { includeOps = true, ttlMs = 10000 } = options;
  if (!StrKey.isValidEd25519PublicKey(publicKey)) {
    throw new Error('resolveOrValidatePublicKey.invalid');
  }

  try {
    const server = serverOverride || getHorizonServer();
    // Apply gentle retry/backoff for rate limits
    const account = await loadAccountCached(server, publicKey, { ttlMs });
    // Pool-Share-Salden (liquidity_pool_shares) sind keine Asset-Trustlines: Sie haben weder asset_code
    // noch asset_issuer und gehören auf die Liquidity-Pool-Seite. Sonst bricht das Sortieren ab.
    const balances = account.balances.filter(b => b.asset_type !== 'native' && b.asset_type !== 'liquidity_pool_shares');

    // Optional: Hole zusätzlich die Change-Trust-Operationen für createdAt (mit Retry, kleinere Page) – best effort
    let changeTrustOps = [];
    if (includeOps) {
      try {
        const operations = await withHorizonRetry(
          () => server
            .operations()
            .forAccount(publicKey)
            .order('desc')
            .limit(100)
            .call(),
          { retries: 3, baseDelay: 1200 }
        );
        changeTrustOps = operations.records.filter(
          op => op.type === 'change_trust' && op.trustor === publicKey
        );
      } catch {
        try { console.warn('[SKM] change_trust ops fetch failed; proceeding without createdAt'); } catch { /* noop */ }
        changeTrustOps = [];
      }
    }

    return balances.map(asset => {
      const changeOp = changeTrustOps.find(op =>
        op.asset_code === asset.asset_code &&
        op.asset_issuer === asset.asset_issuer
      );
      return {
        assetCode: asset.asset_code,
        assetIssuer: asset.asset_issuer,
        assetType: asset.asset_type,
        assetBalance: asset.balance,
        limit: asset.limit,
        buyingLiabilities: asset.buying_liabilities,
        sellingLiabilities: asset.selling_liabilities,
        isAuthorized: asset.is_authorized,
        isAuthorizedToMaintainLiabilities: asset.is_authorized_to_maintain_liabilities,
        createdAt: includeOps ? (changeOp?.created_at || 'unknown') : undefined,
      };
    });
  } catch (error) {
    console.error('Error loading trustlines:', error);
    const status = error?.response?.status || error?.status;
    if (status === 404) {
      throw new Error('error.loadTrustlinesNotFound');
    }
    if (status === 429) {
      throw new Error('error.rateLimited');
    }
    throw new Error('error.loadTrustlines');
  }
}

/**
 * Prüft und löst Eingabe in Federation-Adresse oder Public Key auf
 * @param {string} input - Federation-Adresse oder Public Key
 * @returns {Promise<string>} - Gültiger öffentlicher Schlüssel (G...)
 * @throws {Error} - Bei leerer oder ungültiger Eingabe
 */
export async function resolveOrValidatePublicKey(input) {
  const resolved = await resolveOrValidateAccount(input);
  return resolved.accountId;
}

// Duenne Wrapper um addressType.js (Kontotyp zentral). Rueckgabe, Fehlerschluessel und
// Wurfverhalten wie vor der Buendelung.
export function isValidAccountId(input) {
  if (!input) return false;
  return isPaymentDestination(input);
}

// Nur M-Adressen, sonst Error('resolveOrValidatePublicKey.invalid').
function parseMuxedOrThrow(muxedAddress) {
  const parsed = parseStellarAddress(muxedAddress);
  if (parsed.kind !== ADDRESS_KINDS.MUXED) throw new Error(INVALID_ADDRESS_ERROR);
  return parsed;
}

export function extractBasePublicKeyFromMuxed(muxedAddress) {
  return parseMuxedOrThrow(muxedAddress).baseAccountId;
}

export function extractMuxedIdFromAddress(muxedAddress) {
  return parseMuxedOrThrow(muxedAddress).muxedId;
}

export async function resolveOrValidateAccount(input) {
  if (!input) throw new Error('resolveOrValidatePublicKey.empty');
  let value = input;
  let federationMemo;
  let federationMemoType;
  if (value.includes('*')) {
    const fed = await resolveFederationAddress(value);
    value = fed.accountId;
    federationMemo = fed.memo;
    federationMemoType = fed.memoType;
  }
  if (StrKey.isValidEd25519PublicKey(value)) {
    return { accountId: value, muxedAddress: null, address: value, memo: federationMemo, memoType: federationMemoType };
  }
  if (StrKey.isValidMed25519PublicKey(value)) {
    const base = extractBasePublicKeyFromMuxed(value);
    return { accountId: base, muxedAddress: value, address: value, memo: federationMemo, memoType: federationMemoType };
  }
  if (isContractAddress(value)) throw new Error(CONTRACT_ADDRESS_ERROR);
  throw new Error('resolveOrValidatePublicKey.invalid');
}

/**
 * Findet doppelte Trustlines zwischen zwei Konten
 * (gleicher Asset-Code & -Issuer auf beiden Seiten)
 * @param {string} sourceKey - Public Key der Quelle
 * @param {string} destinationKey - Public Key des Ziels
 * @returns {Promise<Array>} - Gemeinsame Trustlines
 * @throws {Error} - Bei ungültigem Key
 */
export async function findDuplicateTrustlines(sourceKey, destinationKey) {
  const sourceResolved = await resolveOrValidateAccount(sourceKey);
  const destResolved = await resolveOrValidateAccount(destinationKey);
  if (!sourceResolved?.accountId || !destResolved?.accountId) {
    throw new Error('findDuplicateTrustlines.invalidKey');
  }

  const [sourceTrustlines, destTrustlines] = await Promise.all([
    loadTrustlines(sourceResolved.accountId),
    loadTrustlines(destResolved.accountId)
  ]);

  return sourceTrustlines.filter(source =>
    destTrustlines.some(dest =>
      dest.assetCode === source.assetCode && dest.assetIssuer === source.assetIssuer
    )
  );
}

/**
 * Sortiert eine Liste von Trustlines nach Spalte und Richtung
 * @param {Array} trustlines - Die zu sortierende Trustline-Liste
 * @param {string} column - 'assetCode', 'assetIssuer', 'creationDate'
 * @param {string} direction - 'asc' oder 'desc'
 * @returns {Array} - Sortierte Liste
 */
export function sortTrustlines(trustlines, column, direction = 'asc') {
  const isAsc = direction === 'asc' ? 1 : -1;
  return [...trustlines].sort((a, b) => {
    if (column === 'assetCode') {
      return a.assetCode.localeCompare(b.assetCode) * isAsc;
    } else if (column === 'assetIssuer') {
      return a.assetIssuer.localeCompare(b.assetIssuer) * isAsc;
    } else if (column === 'creationDate') {
      const dateA = a.creationDate ? new Date(a.creationDate).getTime() : (isAsc ? Infinity : -Infinity);
      const dateB = b.creationDate ? new Date(b.creationDate).getTime() : (isAsc ? Infinity : -Infinity);
      return (dateA - dateB) * isAsc;
    }
    return 0;
  });
}

/**
 * Gibt einen Ausschnitt der Trustlines für die aktuelle Seite zurück
 * @param {Array} trustlines - Gesamtliste
 * @param {number} currentPage - Aktuelle Seite (0-basiert)
 * @param {number} itemsPerPage - Anzahl pro Seite
 * @returns {Array} - Paginierte Liste
 */
export function paginateTrustlines(trustlines, currentPage, itemsPerPage) {
  const startIndex = currentPage * itemsPerPage;
  return trustlines.slice(startIndex, startIndex + itemsPerPage);
}

/**
 * Validiert, ob ein Secret Key gültig ist
 * @param {string} secret - Secret Key im S...-Format
 * @throws {Error} - Wenn ungültig oder leer
 */
export function validateSecretKey(secret) {
  if (!secret || !StrKey.isValidEd25519SecretSeed(secret)) {
    throw new Error('validateSecretKey.invalid');
  }
}

/**
 * Lädt eine kompakte Konto-Zusammenfassung für Header/Status-Anzeige.
 * Nutzt nur einen Account-Call und kein Operations-Listing.
 */
export async function getAccountSummary(publicKey, serverOverride) {
  if (!StrKey.isValidEd25519PublicKey(publicKey)) {
    throw new Error('resolveOrValidatePublicKey.invalid');
  }
  try {
    const server = serverOverride || getHorizonServer();
    const account = await loadAccountCached(server, publicKey, { ttlMs: 15000 });
    const native = (account?.balances || []).find(b => b.asset_type === 'native');
    const nonNative = (account?.balances || []).filter(b => b.asset_type !== 'native');
    return {
      xlmBalance: native ? native.balance : null,
      trustlineCount: nonNative.length,
      sequence: account.sequence,
      thresholds: account.thresholds,
      // Signer fuer das Multisig-Abzeichen im Kopf (MultisigHeaderBadge), nur key, weight, type.
      signers: Array.isArray(account.signers) ? account.signers.map((sg) => ({ key: sg.key, weight: sg.weight, type: sg.type })) : [],
      flags: account.flags,
    };
  } catch (error) {
    const status = error?.response?.status || error?.status;
    if (status === 404) {
      throw new Error('error.loadTrustlinesNotFound');
    }
    if (status === 429) {
      throw new Error('error.rateLimited');
    }
    throw new Error('error.loadTrustlines');
  }
}

// Lädt Trustlines für eine gegebene Federation-Adresse oder Public Key
// und gibt sowohl die aufgelöste Adresse als auch die Trustlines zurück.
// Fehler werden als übersetzbare Error-Objekte zurückgegeben.
export async function handleSourceSubmit(sourceInput, t, networkOverride /* 'PUBLIC' | 'TESTNET' */, options = {}) {
  const { includeTrustlines = true } = options;
  let publicKey = sourceInput;
  const resolveNetworkLabel = () => {
    const toLabel = (netCode) => (netCode === 'TESTNET'
      ? t('settings:explorer.testnetLabel', 'Testnet')
      : t('settings:explorer.mainnetLabel', 'Mainnet'));
    if (networkOverride === 'TESTNET' || networkOverride === 'PUBLIC') {
      return toLabel(networkOverride);
    }
    try {
      const stored = window?.localStorage?.getItem('SKM_NETWORK');
      if (stored === 'TESTNET' || stored === 'PUBLIC') {
        return toLabel(stored);
      }
    } catch { /* noop */ }
    return toLabel('PUBLIC');
  };

  try {
    // Auflösung oder Validierung der Adresse (z.B. Federation → G...)
    publicKey = await resolveOrValidatePublicKey(sourceInput);
  } catch (resolveError) {
    // Fehler beim Auflösen (z.B. Federation-Adresse ungültig)
    throw new Error(t(resolveError.message));
  }

  try {
    const server = normalizeNetworkId(networkOverride)
      ? getHorizonServerForNetwork(networkOverride)
      : undefined;

    if (!includeTrustlines) {
      // Nur leichte Zusammenfassung für Header laden (kein ops-Listing)
      const summary = await getAccountSummary(publicKey, server);
      return { publicKey, summary };
    }

    const trustlines = await loadTrustlines(publicKey, server);
    return { publicKey, trustlines };
  } catch (loadError) {
    // Fehler beim Laden der Trustlines (z.B. Netzwerkproblem)
    const code = String(loadError?.message || '');
    if (code === 'error.rateLimited') {
      throw new Error(t('common:error.rateLimited', 'Horizon rate limit exceeded. Please wait a few seconds and try again.'));
    }
    if (code === 'error.loadTrustlinesNotFound') {
      const networkName = resolveNetworkLabel();
      throw new Error(t('common:error.loadTrustlinesNotFound', {
        network: networkName,
        defaultValue: 'Account not found on network "{{network}}".',
      }));
    }
    throw new Error(t('common:error.loadTrustlines', 'Failed to load trustlines. Please try again.'));
  }
}
/**
 * Teilt ein Array in gleich große Blöcke (Chunks) auf
 */
export function chunkArray(array, size) {
  const result = [];
  for (let i = 0; i < array.length; i += size) {
    result.push(array.slice(i, i + size));
  }
  return result;
}
export async function deleteTrustlinesInChunks({
  signerKeypairs,
  trustlines,
  onProgress,
  validateLiveEvery = 3, // <-- NEU: nur jede n-te Runde live prüfen (1 = immer)
  accountPublicKey,
  network, // Netz des Ablaufs; ohne Angabe einmal zu Beginn das gespeicherte
  server: serverOverride, // optional: Server desselben Netzes (Aufrufer, Tests)
  onSkippedBound, // optional: (trustlines) => void, ausgelassen, weil an einen Pool gebunden (LP Stufe 3)
  isCancelled, // optional: () => boolean, z. B. Ansicht ausgehaengt; dann wird kein weiterer Block gesendet (Review AB-3)
}) {
  const signerList = Array.isArray(signerKeypairs) ? signerKeypairs : [signerKeypairs];
  const primary = signerList[0];
  if (!primary) throw new Error('submitTransaction.failed:' + 'multisig.noKeysProvided');
  const targetAccount = accountPublicKey || primary.publicKey();
  if (!targetAccount) throw new Error('submitTransaction.failed:' + 'multisig.noKeysProvided');
  // Einmal festlegen: Server, Konto und Passphrase stammen alle aus diesem Netz.
  const net = normalizeNetworkId(network) || readStoredNetworkId();
  const server = serverOverride || getHorizonServerForNetwork(net);
  const chunks = chunkArray(trustlines, 100);
  const allDeleted = [];
  const skippedBound = [];
  let processed = 0;
  // Pool-Nutzung frisch laden; ein Ladefehler bekommt einen festen Text (Review TP-3), nichts wird gesendet.
  const loadBound = async () => {
    try {
      return (await loadPoolTrustlineUsage(server, targetAccount)).bound;
    } catch (cause) {
      throw Object.assign(new Error('trustline:pool.deleteBlocked'), { code: 'pool_usage_unavailable', cause });
    }
  };

  // Bricht der Ablauf nach einem oder mehreren gesendeten Bloecken ab (Netzwechsel, Fehler),
  // gehen die schon geloeschten Trustlines nicht im Throw verloren: err.deleted / err.total.
  try {
  let liveTrustlines = await loadTrustlines(targetAccount, server); // initial einmal
  // An eine Pool-Share-Trustline gebundene Asset-Trustlines (LP Stufe 3): nie mitsenden, sonst
  // scheitert der ganze Block an op_cannot_delete. Vor jedem Block neu geladen (eine Pool-Trustline
  // kann inzwischen entstanden sein); laesst sich das nicht laden, wirft es (fail-closed, nichts gesendet).
  let bound = await loadBound();
  // Abbruch durch den Aufrufer: nichts Weiteres senden, schon Gesendetes bleibt in err.deleted.
  const throwIfCancelled = () => {
    if (typeof isCancelled === 'function' && isCancelled()) {
      throw Object.assign(new Error('trustline:deleted.stopped'), { code: 'flow_cancelled' });
    }
  };
  for (let idx = 0; idx < chunks.length; idx++) {
    const chunk = chunks[idx];
    throwIfCancelled();

    // nur jede n-te Runde live neu laden
    if (idx === 0 || (validateLiveEvery > 0 && idx % validateLiveEvery === 0)) {
      liveTrustlines = await loadTrustlines(targetAccount, server);
    }
    if (idx > 0) bound = await loadBound();

    const boundInChunk = chunk.filter((tl) => bound.has(trustlineAssetKey(tl.assetCode, tl.assetIssuer)));
    if (boundInChunk.length) {
      skippedBound.push(...boundInChunk);
      onSkippedBound?.(boundInChunk);
    }
    const stillValid = chunk.filter(tl =>
      !bound.has(trustlineAssetKey(tl.assetCode, tl.assetIssuer)) &&
      liveTrustlines.some(existing =>
        existing.assetCode === tl.assetCode &&
        existing.assetIssuer === tl.assetIssuer &&
        existing.assetType !== 'native' &&
        parseFloat(existing.assetBalance) === 0 &&
        parseFloat(existing.buyingLiabilities || 0) === 0 &&
        parseFloat(existing.sellingLiabilities || 0) === 0
      )
    );

    if (stillValid.length === 0) {
      processed += chunk.length;
      onProgress?.({ processed, total: trustlines.length, phase: 'chunkSkip' });
      continue;
    }

    // Build and submit TX for this chunk using the loaded account as source
    const account = await server.loadAccount(targetAccount);
    const fee = await resolveFeePerOp(server);
    const txb = new TransactionBuilder(account, {
      fee,
      networkPassphrase: passphraseFor(net),
    });

    stillValid.forEach((tl) => {
      txb.addOperation(Operation.changeTrust({
        asset: new Asset(tl.assetCode, tl.assetIssuer),
        limit: '0',
      }));
    });

    const tx = txb.setTimeout(60).build();
    // Vor jedem Signieren: gilt das Netz des Ablaufs noch? Nach einem gesendeten Block
    // mit dem Hinweis, dass Gesendetes bestehen bleibt.
    if (!isFlowNetworkCurrent(net)) {
      throw Object.assign(
        new Error(allDeleted.length ? 'createAccount:networkChanged.stoppedAfterPartial' : 'createAccount:networkChanged.funderAborted'),
        { code: NETWORK_CHANGED_CODE },
      );
    }
    throwIfCancelled();
    attachSignatures(tx, signerList.map((kp) => toCollectedSigner(kp)));

    const res = await server.submitTransaction(tx);
    const txId = res?.id || res?.hash || '';
    allDeleted.push(...stillValid.map((tl) => ({ ...tl, txId })));

    processed += chunk.length;
    onProgress?.({ phase:'chunkDone', processed, total: trustlines.length });
  }
  } catch (err) {
    if (allDeleted.length && err && typeof err === 'object') {
      err.deleted = [...allDeleted];
      err.total = trustlines.length;
    }
    if (skippedBound.length && err && typeof err === 'object') err.skippedBound = [...skippedBound];
    throw err;
  }

  if (allDeleted.length === 0 && skippedBound.length) {
    // Alles Gewaehlte ist inzwischen an einen Pool gebunden: dieser Grund, nicht "nicht gefunden" (Review TP-1).
    throw Object.assign(new Error('trustline:pool.boundNow'), { code: 'pool_bound', skippedBound: [...skippedBound] });
  }
  if (allDeleted.length === 0) {
    if (import.meta.env.MODE !== 'production') {
      try { console.error('[Trustline delete] no matching balance on account', targetAccount, { trustlines }); } catch { /* noop */ }
    }
    throw new Error('error.trustline.notFound');
  }
  return allDeleted;
}

/**
 * Normalisiert Datumsstrings:
 * - Leerer Wert -> null (kein Filter)
 * - "YYYY-MM-DD" -> auf 00:00:00Z (from) bzw. 23:59:59Z (to) erweitert
 * - ISO 8601 (mit Uhrzeit) wird direkt verwendet
 * Wirft i18n-Fehler bei ungültigen Eingaben.
 */
function normalizeDateISO(value, role /* 'from' | 'to' */) {
  if (!value) return null;
  // nur Datum?
  const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const normalized = isDateOnly
    ? (role === 'from' ? `${value}T00:00:00Z` : `${value}T23:59:59Z`)
    : value;

  const ts = Date.parse(normalized);
  if (Number.isNaN(ts)) {
    throw new Error('error.xlmByMemo.dateInvalid');
  }
  return new Date(ts);
}

/**
 * Summiert eingehende XLM-Zahlungen für ein Konto, gefiltert nach Memo-Substring
 * und optionalem Datumsfenster. Arbeitet seitenweise über Horizon.
 *
 * @param {object} params
 * @param {Horizon.Server} params.server - Horizon Server Instanz
 * @param {string} params.accountId - G... Public Key
 * @param {string} params.memoQuery - Substring, der im Memo stehen muss
 * @param {string|undefined} params.fromISO - ISO-String (UTC) Untergrenze inkl.
 * @param {string|undefined} params.toISO   - ISO-String (UTC) Obergrenze inkl.
 * @param {number} [params.limitPerPage=200] - max. 1..200
 * @param {(info:object)=>void} [params.onProgress] - Fortschritts-Callback
 * @param {AbortSignal} [params.signal] - zum Abbrechen
 * @returns {Promise<number>} Gesamtsumme in XLM
 * @throws Error mit i18n-Key unter error.xlmByMemo.*
 */
export async function sumIncomingXLMByMemo({
  server,
  accountId,
  memoQuery,
  fromISO,
  toISO,
  limitPerPage = 200,
  onProgress,          // optional: (info) => void
  signal               // optional: AbortSignal
}) {
  if (!server || !(server instanceof Horizon.Server)) {
    throw new Error('error.xlmByMemo.serverInvalid');
  }
  if (!accountId || !isClassicAccount(accountId)) {
    throw new Error('error.xlmByMemo.accountInvalid');
  }
  if (typeof memoQuery !== 'string' || memoQuery.length === 0) {
    throw new Error('error.xlmByMemo.memoInvalid');
  }
  const emit = (info) => { try { onProgress && onProgress(info); } catch { /* noop */ } };
  if (signal?.aborted) throw new Error('error.xlmByMemo.aborted');

  // Datumsfenster prüfen
  let fromDate = null;
  let toDate = null;
  try {
    fromDate = normalizeDateISO(fromISO, 'from');
    toDate   = normalizeDateISO(toISO,   'to');
    if (fromDate && toDate && fromDate.getTime() > toDate.getTime()) {
      throw new Error('error.xlmByMemo.dateRange');
    }
  } catch (e) {
    if (e instanceof Error && String(e.message).startsWith('error.xlmByMemo.')) throw e;
    throw new Error('error.xlmByMemo.dateInvalid');
  }

  // Erste Seite
  let page;
  try {
    page = await server
      .payments()
      .forAccount(accountId)
      .order('desc')
      .limit(Math.min(200, Math.max(1, limitPerPage)))
      .join('transactions')
      .call();
  } catch {
    throw new Error('error.xlmByMemo.paymentsFetch');
  }

  // Helpers
  const txCache = new Map(); // txHash -> txRecord|null
  const txMatchesMemo = async (op) => {
    if (signal?.aborted) throw new Error('error.xlmByMemo.aborted');
    // Eingebettete Transaktion (join) direkt nutzen, auch ohne Memo; vorher las op.transaction die
    // Lazy-Funktion des SDK und lud jede Transaktion einzeln nach (Buendel 3).
    const embedded = joinedMemo(op);
    if (embedded !== null) return !!embedded && embedded.includes(memoQuery);

    const txHash = op.transaction_hash;
    if (!txCache.has(txHash)) {
      try {
        const tx = await server.transactions().transaction(txHash).call();
        txCache.set(txHash, tx);
      } catch {
        txCache.set(txHash, null);
      }
    }
    const tx = txCache.get(txHash);
    return !!tx?.memo && tx.memo.includes(memoQuery);
  };

  const inDateRange = (op) => {
    if ((!fromDate && !toDate) || !op?.created_at) return true;
    const ts = Date.parse(op.created_at);
    if (Number.isNaN(ts)) return true;
    const d = new Date(ts);
    if (fromDate && d < fromDate) return false;
    if (toDate && d > toDate) return false;
    return true;
  };

  const asIncomingXlmAmount = (op) => {
    if (op.type === 'create_account' && op.account === accountId) {
      return parseFloat(op.starting_balance || '0');
    }
    const isNative =
      op.asset_type === 'native' ||
      op.into_asset_type === 'native' ||
      op.source_asset_type === 'native' ||
      op.dest_asset_type === 'native';
    const toField = op.to || op.to_account || op.destination || op.to_muxed;
    const goesToAccount = toField === accountId;
    if (isNative && goesToAccount) {
      const a = op.amount || op.amount_received || op.source_amount || op.dest_amount || '0';
      return parseFloat(a);
    }
    return 0;
  };

  // ETA-Heuristik + Metriken
  const t0 = Date.now();
  let pagesDone = 0;
  let opsTotal = 0;
  let matches = 0;
  let firstMatchAt = null;            // erste passende Einzahlung (neueste), innerhalb Range
  let oldestMatchInRangeAt = null;    // älteste passende Einzahlung innerhalb Range (what you asked)

  const tickEta = () => {
    const elapsed = Date.now() - t0;
    const estTotalPages = Math.max(2, pagesDone + 1 + Math.floor(pagesDone * 0.7));
    const ratio = Math.min(0.95, pagesDone / estTotalPages);
    const etaMs = ratio > 0 ? Math.max(0, (elapsed / ratio) - elapsed) : 0;
    return { etaMs: Math.round(etaMs), progress: ratio };
  };

  // Loop über Seiten
  let total = 0;
  while (true) {
    if (signal?.aborted) throw new Error('error.xlmByMemo.aborted');

    let itemsProcessed = 0;
    const pending = []; // Kandidaten ohne eingebettetes Memo
    for (const op of page.records) {
      if (!inDateRange(op)) continue;

      const amt = asIncomingXlmAmount(op);
      if (amt > 0) {
        const matchesMemo = await txMatchesMemo(op);
        if (matchesMemo) {
          total += amt;
          matches++;
          const ts = Date.parse(op.created_at || '');
          if (!Number.isNaN(ts)) {
            const dt = new Date(ts).toISOString();
            // erste passende Einzahlung (neueste innerhalb Range)
            if (!firstMatchAt) firstMatchAt = dt;
            // älteste passende Einzahlung innerhalb Range
            if (!oldestMatchInRangeAt || ts < Date.parse(oldestMatchInRangeAt)) {
              oldestMatchInRangeAt = dt;
            }
          }
        }
      }

      itemsProcessed++;
      opsTotal++;

      // häufiger Progress (alle 10 Ops)
      if (itemsProcessed % 10 === 0) {
        const oldestOnPage = page.records[page.records.length - 1]?.created_at || '';
        const { etaMs, progress } = tickEta();
        emit({
          phase: 'scan',
          page: pagesDone + 1,
          itemsProcessed,
          opsTotal,
          matches,
          oldestOnPage,
          firstMatchAt,
          oldestMatchInRangeAt,
          progress,
          etaMs
        });
      }
    }

    // 3) Ausstehende TX-Memos in einem kleinen Pool (z. B. 6) parallel holen
   if (pending.length) {
     const pool = Math.max(2, Math.min(6, navigator.hardwareConcurrency || 6));
     let idx = 0, done = 0;
     const worker = async () => {
       while (idx < pending.length) {
         if (signal?.aborted) throw new Error('error.xlmByMemo.aborted');
         const cur = pending[idx++]; // nächstes Item
         let tx = txCache.get(cur.txHash);
         if (tx === undefined) {
           try {
             tx = await server.transactions().transaction(cur.txHash).call();
           } catch {
             tx = null;
           }
           txCache.set(cur.txHash, tx);
         }
         if (tx?.memo && tx.memo.includes(memoQuery)) {
           total += cur.amt;
           matches++;
           const ts = Date.parse(cur.created_at || '');
           if (!Number.isNaN(ts)) {
             const dt = new Date(ts).toISOString();
             if (!firstMatchAt) firstMatchAt = dt;
             if (!oldestMatchInRangeAt || ts < Date.parse(oldestMatchInRangeAt)) {
               oldestMatchInRangeAt = dt;
             }
           }
         }
         done++;
         // UI: im Sekundentakt „lebt“ sie schon via Heartbeat, aber wir pushen hier zusätzlich
         if (done % 10 === 0) {
           const { etaMs, progress } = tickEta();
           emit({ phase: 'txFetch', page: pagesDone + 1, opsTotal, matches, firstMatchAt, oldestMatchInRangeAt, progress, etaMs });
         }
       }
     };
     // Pool starten
     await Promise.all(Array.from({ length: pool }, worker));
   }

    // Frühabbruch: älteste Op der Seite vor fromDate => fertig
    if (fromDate && page.records?.length) {
      const oldest = page.records[page.records.length - 1];
      const oldestTs = Date.parse(oldest?.created_at || '');
      if (!Number.isNaN(oldestTs) && new Date(oldestTs) < fromDate) {
        break;
      }
    }

    pagesDone++;
    const { etaMs, progress } = tickEta();
    emit({
      phase: 'pageDone',
      page: pagesDone,
      itemsProcessed,
      opsTotal,
      matches,
      oldestOnPage: page.records[page.records.length - 1]?.created_at || '',
      firstMatchAt,
      oldestMatchInRangeAt,
      progress,
      etaMs
    });

    if (!page.records || page.records.length === 0 || !page.next) break;
    try {
      page = await page.next();
    } catch {
      break;
    }
  }

  // Abschluss
  emit({
    phase: 'finalize',
    page: pagesDone,
    opsTotal,
    matches,
    firstMatchAt,
    oldestMatchInRangeAt,
    progress: 1,
    etaMs: 0
  });

  return total;
}
