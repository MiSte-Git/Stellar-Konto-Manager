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

// SFZ-12, SGA-16: gemeinsame Faelle mit test/stellarNetworks.test.php, je Helfer eine eigene Erwartung, auch
// Prototyp-Schluessel (vorher TypeError in Node) und Randzeichen (vorher trim mit NBSP, ohne NUL).
const names = JSON.parse(fs.readFileSync(path.join(__dirname, 'assets', 'network-names.json'), 'utf8'));
const { networkParamFromQuery } = require('../services/jobListQuery.js');
for (const c of names.cases) {
  test(`SGA-16 Netzname ${JSON.stringify(c.raw)} wie PHP`, () => {
    assert.equal(net.normalizeNetwork(c.raw), c.normalize, 'normalize');
    assert.equal(net.networkFromQuery(c.raw), c.fromQuery, 'fromQuery');
    assert.equal(net.networkIdForListFilter(c.raw), c.listFilter, 'listFilter');
    if (c.config === null) assert.throws(() => net.getNetworkConfig(c.raw), /unknown_network/, 'config');
    else assert.equal(net.getNetworkConfig(c.raw).id, c.config, 'config');
  });
}
test('SFZ-12 getNetworkConfig wirft fuer Prototyp-Schluessel unknown_network wie PHP', () => {
  assert.ok(names.configThrows.includes('constructor') && names.configThrows.includes('__proto__'));
  for (const raw of names.configThrows) assert.throws(() => net.getNetworkConfig(raw), /unknown_network/, raw);
});
test('Nebenbefund SGA-16: Nicht-Strings gelten als fehlend wie in PHP', () => {
  for (const c of names.nonStringFromQuery) {
    assert.equal(net.networkFromQuery(c.raw), c.fromQuery, JSON.stringify(c.raw));
    assert.equal(net.normalizeNetwork(c.raw), null, JSON.stringify(c.raw));
  }
});
for (const c of names.queryCases) {
  test(`Zusatz SGA-16 Query ${JSON.stringify(c.query)} wie PHP`, () => {
    assert.equal(net.networkFromQuery(networkParamFromQuery(c.query)), c.fromQuery);
  });
}

// Zusatz SGA-16: Die toleranten Routen lesen network nur ueber die gemeinsame Auswertung des rohen Query-Strings.
// Ein Routentest braeuchte Horizon bzw. stellar.expert; die Auswertung pruefen die queryCases oben.
test('Zusatz SGA-16: Routen lesen network nicht aus req.query bzw. $_GET', () => {
  const root = path.join(__dirname, '..');
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.doesNotMatch(server, /req\.query\??\.network|\bnetwork\b[^}\n]*\}\s*=\s*req\.query/);
  assert.match(server, /function networkParam\(req\) \{[\s\S]*?networkParamFromQuery\(/);
  for (const route of ['/api/trade/assets/search', '/api/trade/assets/facts', '/api/trade/assets/expert', '/api/trade/assets/logo', '/api/trade/domain']) {
    const start = server.indexOf(`app.get('${route}'`);
    assert.ok(start !== -1, route);
    assert.match(server.slice(start, server.indexOf('\n});', start)), /networkParam\(req\)/, route);
  }
  const fed = server.indexOf("app.get('/api/federation'");
  assert.match(server.slice(fed, server.indexOf('\n});', fed)), /getTradeHorizon\(networkParam\(req\)\)/);
  for (const file of ['api/trade.php', 'api/federation.php']) {
    const php = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(php, /\$_GET\[['"]network['"]\]/, file);
    assert.match(php, /skm_network_param_from_query\(\(string\)\(\$_SERVER\['QUERY_STRING'\] \?\? ''\)\)/, file);
  }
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
