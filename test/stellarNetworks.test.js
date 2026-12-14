const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const net = require('../services/stellarNetworks.js');

test('normalizeNetwork liefert nur aktivierte Netze', () => {
  assert.equal(net.normalizeNetwork('PUBLIC'), 'public');
  assert.equal(net.normalizeNetwork('publicnet'), 'public');
  assert.equal(net.normalizeNetwork('Test'), 'testnet');
  assert.equal(net.normalizeNetwork('futurenet'), null); // vorbereitet, aber deaktiviert
  assert.equal(net.normalizeNetwork(''), null);
  assert.equal(net.normalizeNetwork(undefined), null);
});

test('getNetworkConfig wirft bei unbekanntem Netz statt still umzuleiten', () => {
  assert.throws(() => net.getNetworkConfig('mainnet2'), /unknown_network/);
  assert.equal(net.horizonUrlFor('testnet'), 'https://horizon-testnet.stellar.org');
  assert.equal(net.passphraseFor('public'), 'Public Global Stellar Network ; September 2015');
  assert.equal(net.passphraseFor('futurenet'), 'Test SDF Future Network ; October 2022');
});

test('networkFromQuery faellt auf public zurueck', () => {
  assert.equal(net.networkFromQuery('TESTNET'), 'testnet');
  assert.equal(net.networkFromQuery(undefined), 'public');
  assert.equal(net.networkFromQuery('FUTURENET'), 'public');
});

// SFZ-12: gemeinsame Faelle mit test/stellarNetworks.test.php, auch Prototyp-Schluessel (vorher TypeError in Node).
const names = JSON.parse(fs.readFileSync(path.join(__dirname, 'assets', 'network-names.json'), 'utf8'));
for (const c of names.cases) {
  test(`SFZ-12 Netzname ${JSON.stringify(c.raw)} wie PHP`, () => {
    assert.equal(net.normalizeNetwork(c.raw), c.normalize);
    assert.equal(net.networkFromQuery(c.raw), c.fromQuery);
    assert.equal(net.networkIdForListFilter(c.raw), c.listFilter);
  });
}
test('SFZ-12 getNetworkConfig wirft fuer Prototyp-Schluessel unknown_network wie PHP', () => {
  for (const raw of names.configThrows) assert.throws(() => net.getNetworkConfig(raw), /unknown_network/, raw);
});

// SFZ-12: Nur A-Z falten wie strtolower in PHP. Fuer die heutigen Aliase ist toLowerCase nicht unterscheidbar (nur das
// Kelvin-Zeichen faltet zu einem ASCII-Buchstaben, und kein Alias enthaelt k); die Regel bleibt fuer kuenftige Aliase.
test('SFZ-12 Netzfilter faltet nur ASCII A-Z (Quelltext)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'services', 'stellarNetworks.js'), 'utf8');
  const fn = src.slice(src.indexOf('function networkIdForListFilter'), src.indexOf('\n}\n', src.indexOf('function networkIdForListFilter')));
  assert.match(fn, /raw\.replace\(\/\[A-Z\]\/g, \(c\) => c\.toLowerCase\(\)\)/);
  assert.doesNotMatch(fn, /raw\.toLowerCase\(\)|\.trim\(\)/);
});

// Paritaet: Frontend, Node und PHP muessen dieselben Werte fuehren.
test('Registry ist in Frontend, Node und PHP identisch', () => {
  const root = path.join(__dirname, '..');
  const php = fs.readFileSync(path.join(root, 'api/stellarNetworks.php'), 'utf8');
  const fe = fs.readFileSync(path.join(root, 'frontend/src/config/networks.js'), 'utf8');

  for (const [id, cfg] of Object.entries(net.NETWORKS)) {
    const phpBlock = php.match(new RegExp(`'${id}' => \\[([\\s\\S]*?)\\]`));
    assert.ok(phpBlock, `PHP: ${id} fehlt`);
    assert.ok(phpBlock[1].includes(`'passphrase' => '${cfg.passphrase}'`), `PHP passphrase ${id}`);
    assert.ok(phpBlock[1].includes(`'horizonUrl' => '${cfg.horizonUrl}'`), `PHP horizonUrl ${id}`);
    assert.ok(phpBlock[1].includes(`'enabled' => ${cfg.enabled}`), `PHP enabled ${id}`);

    const feBlock = fe.match(new RegExp(`backendId: '${id}',([\\s\\S]*?)\\}\\)`));
    assert.ok(feBlock, `Frontend: ${id} fehlt`);
    assert.ok(feBlock[1].includes(`horizonUrl: '${cfg.horizonUrl}'`), `Frontend horizonUrl ${id}`);
    assert.ok(feBlock[1].includes(`enabled: ${cfg.enabled},`), `Frontend enabled ${id}`);
  }
});
