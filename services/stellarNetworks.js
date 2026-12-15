// Netzwerk-Registry fuer das Node-Backend. Spiegel von
// frontend/src/config/networks.js und api/stellarNetworks.php
// (Paritaet geprueft durch test/stellarNetworks.test.js).
//
// Backend-IDs sind kleingeschrieben ('public' | 'testnet' | 'futurenet'), so wie
// sie in Multisig-Jobs gespeichert werden. normalizeNetwork() liefert nur
// aktivierte Netze, alles andere ergibt null (-> invalid_network).
// Futurenet ist vorbereitet, aber deaktiviert.
const StellarSdk = require('@stellar/stellar-sdk');
const { trimEdgeChars } = require('./edgeTrim.js');

const NETWORKS = Object.freeze({
  public: Object.freeze({
    id: 'public',
    passphrase: StellarSdk.Networks.PUBLIC,
    horizonUrl: 'https://horizon.stellar.org',
    enabled: true,
  }),
  testnet: Object.freeze({
    id: 'testnet',
    passphrase: StellarSdk.Networks.TESTNET,
    horizonUrl: 'https://horizon-testnet.stellar.org',
    enabled: true,
  }),
  futurenet: Object.freeze({
    id: 'futurenet',
    passphrase: StellarSdk.Networks.FUTURENET,
    horizonUrl: 'https://horizon-futurenet.stellar.org',
    enabled: false,
  }),
});

const ALIASES = Object.freeze({
  public: 'public',
  publicnet: 'public',
  testnet: 'testnet',
  test: 'testnet',
  futurenet: 'futurenet',
});

// SFZ-12 Zusatz: Nur eigene Schluessel von ALIASES zaehlen. Ohne Object.hasOwn traf 'constructor' oder '__proto__'
// den Prototyp, und normalizeNetwork warf einen TypeError (500 statt 400 bzw. Rueckfall auf public). PHP liefert
// fuer diese Werte null, Faelle in test/assets/network-names.json.
function aliasFor(key) {
  return Object.hasOwn(ALIASES, key) ? ALIASES[key] : undefined;
}

// SGA-16: Gemeinsame Randzeichen der toleranten Helfer, gleich wie skm_trim_network_name in api/stellarNetworks.php:
// nur U+0020, U+0009, U+000A, U+000D, U+000B, U+000C. String.trim entfernte auch NBSP, U+2003 oder U+FEFF, aber kein
// NUL, PHP trim umgekehrt; dadurch waehlten Node und PHP fuer denselben Wert verschiedene Netze. Alles andere bleibt
// stehen, der Wert ist dann unbekannt.
// SGC-18: linear ueber trimEdgeChars statt Regex (quadratisch bei langer innerer Leerstelle).
const NETWORK_EDGE_CHARS = ' \t\n\r\v\f';
// Gross- und Kleinschreibung nur fuer A-Z wie strtolower in PHP (auch im Listenfilter).
const asciiLower = (value) => value.replace(/[A-Z]/g, (c) => c.toLowerCase());

// Schluessel fuer die toleranten Helfer. Nur ein String ist ein Netzname: Array, Zahl, Objekt gelten als fehlend wie
// in PHP (vorher machte String(['testnet']) daraus testnet, Nebenbefund zu SGA-16).
function tolerantAliasKey(raw) {
  return typeof raw === 'string' ? asciiLower(trimEdgeChars(raw, NETWORK_EDGE_CHARS)) : '';
}

/** Aktiviertes Backend-Netz ('public' | 'testnet') oder null. */
function normalizeNetwork(raw) {
  const id = aliasFor(tolerantAliasKey(raw));
  return id && NETWORKS[id].enabled ? id : null;
}

/**
 * SFZ-12: Netzfilter der Jobliste (GET /api/multisig/jobs). Ohne Trimmen, Gross- und Kleinschreibung nur fuer ASCII
 * A-Z egal (toLowerCase faltete auch Unicode, strtolower in PHP nicht). Aktives Netz oder null; leer behandelt die
 * Route selbst als fehlend. Gleich wie skm_network_id_for_list_filter in api/stellarNetworks.php.
 */
function networkIdForListFilter(raw) {
  if (typeof raw !== 'string') return null;
  const id = aliasFor(raw.replace(/[A-Z]/g, (c) => c.toLowerCase()));
  return id && NETWORKS[id].enabled ? id : null;
}

/**
 * Konfiguration fuer ein bereits normalisiertes/gespeichertes Netz.
 * Wirft bei unbekanntem Wert, statt still auf ein anderes Netz zu fallen.
 */
function getNetworkConfig(id) {
  const cfg = NETWORKS[aliasFor(tolerantAliasKey(id))];
  if (!cfg) throw new Error(`unknown_network:${id}`);
  return cfg;
}

const passphraseFor = (id) => getNetworkConfig(id).passphrase;
const horizonUrlFor = (id) => getNetworkConfig(id).horizonUrl;

/**
 * Netz aus Query-Parametern von Trade/Konto-Abfragen (z. B. ?network=TESTNET).
 * Fehlend, unbekannt oder deaktiviert -> 'public' (bisheriges Verhalten).
 */
function networkFromQuery(raw) {
  return normalizeNetwork(raw) || 'public';
}

module.exports = {
  NETWORKS,
  normalizeNetwork,
  networkIdForListFilter,
  getNetworkConfig,
  passphraseFor,
  horizonUrlFor,
  networkFromQuery,
};
