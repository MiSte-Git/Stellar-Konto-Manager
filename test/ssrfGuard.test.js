// F-7 (Node): SSRF-Schutz an einer Stelle (services/ssrfGuard.js, Gegenstueck zu api/ssrfGuard.php), gegen die
// gemeinsame Fixture test/assets/ssrf-addresses.json (gleiche Faelle in test/ssrfGuard.test.php).
// - Adressen werden binaer geprueft (net.isIP plus Bytes), nicht per Text.
// - IPv4-mapped und IPv4-compatible gelten wie ihre IPv4-Adresse, auch in Hex-Schreibweise.
// - 100.64.0.0/10, 198.18.0.0/15, 64:ff9b::/96 und 64:ff9b:1::/48 sind gesperrt.
// - Gilt fuer literale Hosts (assertSafeScheme) und fuer DNS-Ergebnisse (ssrfSafeLookup), auch im
//   Federation-Abruf (gleiches Modul).
// - stellar.toml und jede von Hand verfolgte Weiterleitung nur ueber https.
const test = require('node:test');
const assert = require('node:assert/strict');
const dns = require('dns');
const { mockResolver, behaviorForFlowResult } = require('./helpers/dnsResolverMock.js');
const fs = require('fs');
const path = require('path');
const StellarSdk = require('@stellar/stellar-sdk');
const guard = require('../services/ssrfGuard.js');
const tradeService = require('../services/tradeService.js');

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'assets', 'ssrf-addresses.json'), 'utf8'));
const urlFor = (address) => (address.includes(':') ? `https://[${address}]/x` : `https://${address}/x`);
const lookupAsync = (hostname) => new Promise((resolve, reject) => {
  guard.ssrfSafeLookup(hostname, {}, (err, addresses) => (err ? reject(err) : resolve(addresses)));
});

test('Fixture enthaelt die geforderten Faelle', () => {
  const addresses = new Set(fixture.addresses.map((c) => c.address));
  for (const a of ['::ffff:127.0.0.1', '::ffff:7f00:1', '::7f00:1', '64:ff9b::7f00:1', '100.64.0.1', '198.18.0.1', '169.254.169.254',
    '::ffff:169.254.169.254', 'fe80::1', 'fc00::1', '::1', '::', '0.0.0.0', '8.8.8.8', '2606:4700::1111', '::ffff:8.8.8.8']) {
    assert.ok(addresses.has(a), a);
  }
});

for (const c of fixture.addresses) {
  test(`F-7 Adresse ${JSON.stringify(c.address)} -> ${c.blocked ? 'gesperrt' : 'erlaubt'}`, async (t) => {
    assert.equal(guard.isBlockedAddress(c.address), c.blocked, 'isBlockedAddress');
    if (c.url !== false) {
      if (c.blocked) assert.throws(() => guard.assertSafeScheme(urlFor(c.address)), /ssrf\.blocked:privateAddress/, 'literaler Host');
      else assert.doesNotThrow(() => guard.assertSafeScheme(urlFor(c.address)), 'literaler Host');
    }
    // Dieselbe Adresse als DNS-Ergebnis (ssrfSafeLookup, gilt auch fuer Federation).
    mockResolver(t, c.address.includes(':') ? { a: 'ENODATA', aaaa: [c.address] } : { a: [c.address], aaaa: 'ENODATA' });
    if (c.blocked) await assert.rejects(() => lookupAsync('target.example'), /ssrf\.blocked:privateAddress/);
    else assert.equal((await lookupAsync('target.example'))[0].address, c.address);
  });
}

for (const r of fixture.redirects) {
  test(`F-7 Weiterleitung ${r.current} + ${JSON.stringify(r.location)} -> ${r.result || r.error}`, () => {
    if (r.result) assert.equal(guard.nextRedirectUrl(r.current, r.location), r.result);
    else assert.throws(() => guard.nextRedirectUrl(r.current, r.location), r.error === 'scheme' ? /ssrf\.blocked:scheme/ : /ssrf\.blocked:redirectWithoutLocation/);
  });
}

test('F-7: assertSafeScheme normalisiert Hex und Dezimal im Host, bevor geprueft wird', () => {
  for (const url of ['http://[::ffff:127.0.0.1]:8080/x', 'https://[::ffff:7f00:1]/x', 'https://2130706433/x', 'https://0x7f.1/x', 'https://[64:ff9b::a9fe:a9fe]/x']) {
    assert.throws(() => guard.assertSafeScheme(url), /ssrf\.blocked:privateAddress/, url);
  }
});

test('F-7: tradeService und federationService nutzen dieselbe Stelle (services/ssrfGuard.js)', () => {
  assert.equal(tradeService.assertSafeScheme, guard.assertSafeScheme);
  assert.equal(tradeService.ssrfSafeLookup, guard.ssrfSafeLookup);
  assert.equal(tradeService.ssrfSafeAgent, guard.ssrfSafeAgent);
  const federationSource = fs.readFileSync(path.join(__dirname, '..', 'services', 'federationService.js'), 'utf8');
  assert.match(federationSource, /require\('\.\/ssrfGuard\.js'\)/);
  assert.doesNotMatch(federationSource, /require\('\.\/tradeService\.js'\)/);
});

// --- stellar.toml nur ueber https, auch nach Weiterleitungen ---

const makeFactsHorizon = (issuer) => ({
  loadAccount: async () => ({ account_id: issuer, home_domain: 'issuer.example', flags: {}, signers: [{ key: issuer, weight: 1 }], thresholds: {} }),
});
const tomlBody = (issuer) => `ACCOUNTS=["${issuer}"]\n\n[[CURRENCIES]]\ncode="USDC"\nissuer="${issuer}"\n`;
const redirectResponse = (location) => ({ ok: false, status: 302, headers: { get: (h) => (h.toLowerCase() === 'location' ? location : null) } });
const okResponse = (body) => ({ ok: true, status: 200, headers: { get: () => null }, async text() { return body; } });

test('F-7: Weiterleitung der stellar.toml auf http wird gesperrt (blocked), kein zweiter Abruf', async (t) => {
  const issuer = StellarSdk.Keypair.random().publicKey();
  const previous = global.fetch;
  t.after(() => { global.fetch = previous; });
  const calls = [];
  global.fetch = async (url) => { calls.push(String(url)); return redirectResponse('http://issuer.example/.well-known/stellar.toml'); };
  const facts = await tradeService.fetchAssetFacts({ assetCode: 'USDC', issuer, horizon: makeFactsHorizon(issuer) });
  assert.equal(facts.toml.status, 'failed');
  assert.equal(facts.toml.error, 'blocked');
  assert.deepEqual(calls, ['https://issuer.example/.well-known/stellar.toml']);
});

test('F-7 Gegenprobe: Weiterleitung auf https wird verfolgt', async (t) => {
  const issuer = StellarSdk.Keypair.random().publicKey();
  const previous = global.fetch;
  t.after(() => { global.fetch = previous; });
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    return calls.length === 1 ? redirectResponse('https://cdn.example/stellar.toml') : okResponse(tomlBody(issuer));
  };
  const facts = await tradeService.fetchAssetFacts({ assetCode: 'USDC', issuer, horizon: makeFactsHorizon(issuer) });
  assert.equal(facts.toml.status, 'loaded');
  assert.deepEqual(calls, ['https://issuer.example/.well-known/stellar.toml', 'https://cdn.example/stellar.toml']);
});

test('F-7: Weiterleitung ohne Location gilt als blocked (wie PHP redirect_without_location)', async (t) => {
  const issuer = StellarSdk.Keypair.random().publicKey();
  const previous = global.fetch;
  t.after(() => { global.fetch = previous; });
  global.fetch = async () => redirectResponse(null);
  const facts = await tradeService.fetchAssetFacts({ assetCode: 'USDC', issuer, horizon: makeFactsHorizon(issuer) });
  assert.equal(facts.toml.error, 'blocked');
});

// --- HD-11: DNS mit Frist (ssrfSafeLookup), gleiche Faelle wie test/dnsResolve.test.php ---------------------

const dnsFixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'assets', 'dns-responses.json'), 'utf8'));
const assertFlowOutcome = async (expected, run) => {
  if (typeof expected === 'object') {
    const addresses = await run();
    assert.deepEqual(addresses[0], expected);
  } else if (expected === 'unresolved') {
    await assert.rejects(run, /ssrf\.blocked:dnsLookupFailed/);
  } else if (expected === 'blocked_ip') {
    await assert.rejects(run, /ssrf\.blocked:privateAddress/);
  } else {
    await assert.rejects(run, (error) => error.message === 'timeout' && error.code === 'ETIMEDOUT');
  }
};

test('HD-11: Frist 2000 ms gleich der Fixture und PHP', () => {
  assert.equal(guard.DNS_TIMEOUT_MS, dnsFixture.timeoutMs);
  const php = fs.readFileSync(path.join(__dirname, '..', 'api', 'dnsResolve.php'), 'utf8');
  assert.match(php, new RegExp(`const SKM_DNS_TIMEOUT_MS = ${dnsFixture.timeoutMs};`));
});

for (const f of dnsFixture.flows) {
  test(`HD-11 Ablauf: ${f.name} -> ${JSON.stringify(f.expected)}`, async (t) => {
    // Regel direkt und ueber ssrfSafeLookup mit ersetztem Resolver (Fehlercodes von c-ares).
    await assertFlowOutcome(f.expected, async () => guard.dnsOutcome({ a: f.a, aaaa: f.aaaa }));
    const calls = mockResolver(t, { a: behaviorForFlowResult(f.a), aaaa: behaviorForFlowResult(f.aaaa) });
    await assertFlowOutcome(f.expected, () => lookupAsync('flow.example'));
    assert.equal(calls.length, 2);
  });
}

test('HD-11: Resolver haengt, der Timer bricht nach 2 s ab (timeout, nicht unresolved)', async (t) => {
  mockResolver(t, { a: 'hang', aaaa: 'hang' });
  const cancel = t.mock.method(dns.promises.Resolver.prototype, 'cancel');
  const start = Date.now();
  await assert.rejects(() => lookupAsync('slow.example'), (error) => error.message === 'timeout' && error.code === 'ETIMEDOUT');
  const elapsed = Date.now() - start;
  assert.ok(elapsed >= 1950 && elapsed < 3000, `${elapsed} ms`);
  assert.equal(cancel.mock.callCount(), 1, 'laufende Abfragen werden abgebrochen');
});

test('HD-11: eine Familie haengt, die andere liefert: weiter mit dieser, nach der Frist', async (t) => {
  mockResolver(t, { a: 'hang', aaaa: ['2001:db8::7'] });
  const start = Date.now();
  assert.deepEqual(await lookupAsync('half.example'), [{ address: '2001:db8::7', family: 6 }]);
  assert.ok(Date.now() - start >= 1950);
});

test('HD-11: eine Familie laeuft ab (ETIMEOUT), die andere liefert: sofort weiter', async (t) => {
  mockResolver(t, { a: ['203.0.113.7'], aaaa: 'ETIMEOUT' });
  const start = Date.now();
  assert.deepEqual(await lookupAsync('half.example'), [{ address: '203.0.113.7', family: 4 }]);
  assert.ok(Date.now() - start < 1000);
});

test('HD-11: eine Familie haengt, die andere privat: gesperrt', async (t) => {
  mockResolver(t, { a: ['10.0.0.1'], aaaa: 'hang' });
  await assert.rejects(() => lookupAsync('half.example'), /ssrf\.blocked:privateAddress/);
});

test('HD-11: Resolver mit Frist gebaut (timeout 2000, tries 1), je Lookup ein eigener', async (t) => {
  mockResolver(t, { a: ['203.0.113.7'], aaaa: 'ENODATA' });
  const Original = dns.promises.Resolver;
  const options = [];
  dns.promises.Resolver = class RecordingResolver extends Original {
    constructor(opts) {
      super(opts);
      options.push(opts);
    }
  };
  t.after(() => { dns.promises.Resolver = Original; });
  await lookupAsync('one.example');
  await lookupAsync('two.example');
  assert.deepEqual(options, [{ timeout: 2000, tries: 1 }, { timeout: 2000, tries: 1 }]);
});

// IDN-Faelle (idn): Host wie im echten Ablauf ueber new URL(https:// + Eingabe).hostname; wirft der URL-Parser,
// gibt es keinen Abruf (zaehlt wie unresolved). node: abweichendes Ergebnis in Node (PHP fail-closed, DF-6).
for (const c of dnsFixture.names) {
  const expected = c.node ?? c.expected;
  test(`HD-11/DF-6 Name: ${JSON.stringify(c.host)} -> ${JSON.stringify(expected)}`, async (t) => {
    const calls = mockResolver(t, { a: ['203.0.113.7'], aaaa: 'ENODATA' });
    let host = c.host;
    if (c.idn) {
      try {
        host = new URL(`https://${c.host}/x`).hostname;
        assert.match(host, /^[\x21-\x7e]+$/, 'Node gibt dem Lookup nur ASCII');
      } catch (error) {
        if (error.code !== 'ERR_INVALID_URL') throw error;
        // Review Node 24: Der URL-Parser von Node 24 (ada 4) lehnt die Bidi-Faelle schon selbst ab (nodeAlternatives).
        assert.ok(expected === 'unresolved' || (c.nodeAlternatives || []).includes('unresolved'), 'URL ungueltig: kein Abruf');
        return;
      }
    }
    const run = () => lookupAsync(host);
    if (expected.query) {
      await run();
      assert.deepEqual(calls, [['a', expected.query], ['aaaa', expected.query]]);
      assert.equal(guard.queryNameFor(host), expected.query);
      return;
    }
    if (expected.address) assert.deepEqual(await run(), [expected]);
    else if (expected === 'unresolved') await assert.rejects(run, /ssrf\.blocked:dnsLookupFailed/);
    else if (expected === 'localhost') await assert.rejects(run, /ssrf\.blocked:localhost/);
    else await assert.rejects(run, /ssrf\.blocked:privateAddress/);
    assert.equal(calls.length, 0, 'keine DNS-Abfrage');
  });
}

test('DF-6: Abweichungen Node gegen PHP nur fail-closed in PHP und mit Kommentar', () => {
  for (const c of dnsFixture.names.filter((n) => n.node)) {
    assert.equal(c.expected, 'unresolved', c.host);
    assert.ok(c.comment, c.host);
  }
});

test('Node 24: nodeAlternatives nur fail-closed und nur zusammen mit einer bekannten Node-Abweichung', () => {
  for (const c of dnsFixture.names.filter((n) => n.nodeAlternatives)) {
    assert.deepEqual(c.nodeAlternatives, ['unresolved'], c.host);
    assert.ok(c.node && c.comment, c.host);
  }
});

// Review Node 24 (17.12.2026): queryNameFor prueft xn--Labels selbst (Punycode nach RFC 3492), unabhaengig davon,
// was der URL-Parser der jeweiligen Node-Version durchlaesst. Direkt aufgerufen wie unter Node 24, wo new URL
// xn--zz.example annimmt.
test('Node 24: ungueltiges Punycode wird nicht gefragt, auch wenn der URL-Parser es durchlaesst', async (t) => {
  for (const host of ['xn--zz.example', 'xn--.example', 'xn---.example', 'xn--99999999999.example', 'xn--bcher-kv.example', 'a.xn--zz.example', 'XN--ZZ.Example']) {
    assert.equal(guard.queryNameFor(host), null, host);
  }
  const calls = mockResolver(t, { a: ['203.0.113.7'], aaaa: 'ENODATA' });
  await assert.rejects(() => lookupAsync('xn--zz.example'), /ssrf\.blocked:dnsLookupFailed/);
  assert.equal(calls.length, 0, 'keine DNS-Abfrage');
});

// Entscheidung Michael 17.12.2026 (B): Naeherung an UTS 46 fuer den Inhalt von xn--Labels. Jedes Label ist gueltiges
// Punycode und verletzt genau eine Regel; ICU (Node 22) lehnt alle ab.
for (const [rule, label] of [
  ['Leerzeichen (NBSP)', 'xn--ab-1ca'],
  ['privater Bereich', 'xn--a-so7g'],
  ['nicht zugeordnet', 'xn--a-qib'],
  ['Formatzeichen (LRM)', 'xn--ab-p1t'],
  ['Kombinationszeichen am Anfang', 'xn--a-wbb'],
  ['nicht NFC', 'xn--ex-8tb'],
  ['NFKC-Ligatur', 'xn--x-sy8h'],
  ['Grossbuchstabe im Inhalt', 'xn--x-jfa'],
  ['Vollbreite', 'xn--tda0031k'],
]) {
  test(`Node 24 Naeherung UTS 46: ${rule} wird nicht gefragt`, () => {
    assert.equal(guard.isValidPunycodeLabel(label), false, label);
    assert.equal(guard.queryNameFor(`${label}.example`), null, label);
  });
}

test('Node 24 Naeherung UTS 46 Gegenprobe: Unterstrich ohne STD3 bleibt erlaubt (wie PHP)', () => {
  assert.equal(guard.isValidPunycodeLabel('xn--_x-wka'), true);
});

// SGG-11: Faelle mit nodeAlternatives (Bidi) entscheidet die Abbildung der Laufzeit: unter Node 22 werden sie gefragt,
// Node 24 (ada 4) lehnt den Unicode-Host der Fixture selbst ab, und der Guard folgt ihr (fail-closed wie PHP). Massstab
// ist domainToASCII des Unicode-Hosts der Fixture, nicht des xn--Labels (das prueft Node 24 nicht).
test('Node 24 Gegenprobe: gueltiges Punycode aus der Fixture wird unveraendert gefragt', () => {
  const { domainToASCII } = require('url');
  const labels = new Map();
  for (const c of dnsFixture.names) {
    const q = (c.node ?? c.expected)?.query;
    if (!q) continue;
    for (const l of q.split('.').filter((x) => x.startsWith('xn--'))) {
      if (c.nodeAlternatives) labels.set(l, c.host);
      else if (!labels.has(l)) labels.set(l, null);
    }
  }
  assert.ok([...labels.values()].filter((h) => h === null).length >= 10, 'genug Labels ohne Abhaengigkeit von der Laufzeit');
  for (const [l, host] of labels) {
    const expected = host === null || domainToASCII(host).split('.').includes(l);
    assert.equal(guard.isValidPunycodeLabel(l), expected, `${l} ${host ?? ''}`);
    assert.equal(guard.queryNameFor(`${l}.example`), expected ? `${l}.example` : null, l);
  }
});

// SGG-11: Der Inhalt wird gegen die UTS-46-Abbildung der Laufzeit geprueft (domainToASCII), nicht mehr gegen NFKC und
// Kleinschreibung. Jedes Label, das die Laufzeit selbst fuer ein Cherokee-Zeichen erzeugt (allein, mit a davor und
// danach), wird gefragt; vorher verwarf der Guard die grossen Cherokee-Zeichen. Gegenprobe: das Punycode des kleinen
// Zeichens bleibt ungueltig, weil die Abbildung den Inhalt veraendert.
test('SGG-11: alle Cherokee-Labels der Laufzeit werden gefragt, beide Schreibweisen', () => {
  const { domainToASCII } = require('url');
  let checked = 0;
  for (const [from, to] of [[0x13a0, 0x13ff], [0xab70, 0xabbf]]) {
    for (let cp = from; cp <= to; cp += 1) {
      const ch = String.fromCodePoint(cp);
      if (/\p{Cn}/u.test(ch)) continue;
      for (const text of [ch, `a${ch}`, `${ch}a`]) {
        const ascii = domainToASCII(`${text}.example`);
        if (!ascii) continue;
        checked += 1;
        assert.equal(guard.queryNameFor(ascii), ascii, `${text} U+${cp.toString(16)}`);
      }
    }
  }
  assert.ok(checked >= 400, `${checked} Labels`);
  assert.equal(guard.isValidPunycodeLabel('xn--58d'), true);
  assert.equal(guard.isValidPunycodeLabel('xn--kz9a'), false, 'kleines Cherokee als Punycode ist nicht kanonisch');
});

test('SGG-11: Abbildung der Laufzeit entscheidet, Kombinationszeichen am Anfang und Trenner bleiben gesperrt', () => {
  const punycodeOf = (text) => {
    const cps = [...text].map((c) => c.codePointAt(0));
    return `xn--${guard._punyEncodeForTest(cps)}`;
  };
  for (const text of ['\u0301', '\u0301a', 'a\u3002b', 'a.\u00fc', 'A\u00fc', '\u00c4']) {
    assert.equal(guard.isValidPunycodeLabel(punycodeOf(text)), false, JSON.stringify(text));
  }
  for (const text of ['\u00fc', 'a\u00fc', '\u13a0', '\u0915\u094d\u200d']) {
    assert.equal(guard.isValidPunycodeLabel(punycodeOf(text)), true, JSON.stringify(text));
  }
});

test('HD-11: DNS-Frist echt durch undici: /facts meldet timeout nach etwa 2 s', async (t) => {
  mockResolver(t, { a: 'hang', aaaa: 'hang' });
  const issuer = StellarSdk.Keypair.random().publicKey();
  const start = Date.now();
  const facts = await tradeService.fetchAssetFacts({ assetCode: 'USDC', issuer, horizon: makeFactsHorizon(issuer) });
  const elapsed = Date.now() - start;
  assert.equal(facts.toml.error, 'timeout');
  assert.ok(elapsed >= 1950 && elapsed < 4000, `${elapsed} ms`);
});

test('HD-11: Abruf bricht vor der DNS-Frist ab (AbortError, timeout), der Lookup endet danach im Hintergrund', async (t) => {
  mockResolver(t, { a: 'hang', aaaa: 'hang' });
  const cancel = t.mock.method(dns.promises.Resolver.prototype, 'cancel');
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 200);
  const start = Date.now();
  const error = await fetch('https://slow-abort.example/x', { dispatcher: guard.ssrfSafeAgent, signal: controller.signal }).then(() => null, (e) => e);
  assert.ok(Date.now() - start < 1500);
  assert.equal(tradeService.classifyTomlError(error), 'timeout');
  while (cancel.mock.callCount() === 0 && Date.now() - start < 4000) await new Promise((r) => setTimeout(r, 50));
  assert.equal(cancel.mock.callCount(), 1, 'Lookup per Timer beendet');
});

test('HD-11: Host als absoluter Name, ungueltige Namen ohne Abfrage, literale IP ohne DNS', async (t) => {
  const calls = mockResolver(t, { a: ['203.0.113.7'], aaaa: 'ENODATA' });
  await lookupAsync('Example.COM.');
  assert.deepEqual(calls.map(([, host]) => host), ['example.com', 'example.com']);
  for (const bad of ['a..b', 'a b.example', `${'a'.repeat(64)}.de`, `${'a'.repeat(63)}.`.repeat(4) + 'de']) {
    await assert.rejects(() => lookupAsync(bad), /ssrf\.blocked:dnsLookupFailed/, bad);
  }
  assert.deepEqual(await lookupAsync('203.0.113.10'), [{ address: '203.0.113.10', family: 4 }]);
  await assert.rejects(() => lookupAsync('127.0.0.1'), /ssrf\.blocked:privateAddress/);
  await assert.rejects(() => lookupAsync('[::1]'), /ssrf\.blocked:privateAddress/);
  assert.equal(calls.length, 2, 'nur die erste Abfrage ging an DNS');
});

test('HD-11: DNS-Timeout zaehlt nach aussen wie ein Verbindungs-Timeout (timeout)', () => {
  let error;
  try { guard.dnsOutcome({ a: { status: 'timeout' }, aaaa: { status: 'nxdomain' } }); } catch (e) { error = e; }
  assert.equal(tradeService.classifyTomlError(error), 'timeout');
  const wrapped = new TypeError('fetch failed');
  wrapped.cause = error;
  assert.equal(tradeService.classifyTomlError(wrapped), 'timeout');
  let unresolved;
  try { guard.dnsOutcome({ a: { status: 'nxdomain' }, aaaa: { status: 'error' } }); } catch (e) { unresolved = e; }
  assert.equal(tradeService.classifyTomlError(unresolved), 'connectionError');
});
