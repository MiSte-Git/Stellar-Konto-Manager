// SGC-18: lineare Randbereinigung (services/edgeTrim.js) statt /^[set]+|[set]+$/g.
// 1. Gleiches Ergebnis wie der alte Ausdruck fuer jede benutzte Zeichenmenge.
// 2. Zeitgrenze mit langer innerer Leerstelle: Der alte Ausdruck braucht fuer 200 000 Zeichen rechnerisch rund 25 s
//    (gemessen 650 ms bei 32 000, quadratisch), der lineare unter 5 ms. Grenze 500 ms je Aufruf: zwei
//    Groessenordnungen Abstand in beide Richtungen, stabil auf langsamer CI und rot bei jeder Rueckkehr zur Regex.
// PHP braucht keinen Zeittest: dort trim() mit Zeichenliste (nativ, linear); die Verhaltensgleichheit pruefen die
// gemeinsamen Fixtures (federationCases.json, job-token-cases.json, address-kinds.json, network-names.json).
const test = require('node:test');
const assert = require('node:assert/strict');

const { trimEdgeChars, trimSpaceTab } = require('../services/edgeTrim.js');
const { asciiTrim } = require('../services/addressKind.js');
const { normalizeNetwork } = require('../services/stellarNetworks.js');
const { isLocalRequest } = require('../services/network.js');
const { extractFederationServer, validateFederationServerUrl } = require('../services/federationService.js');

const SETS = {
  spaceTab: ' \t',
  asciiTrim: ' \t\n\r\0\x0B',
  network: ' \t\n\r\v\f',
};
const oldTrim = (value, chars) => {
  const cls = `[${chars.replace(/[\\\]^-]/g, '\\$&')}]`;
  return String(value).replace(new RegExp(`^${cls}+|${cls}+$`, 'g'), '');
};

const SAMPLES = [
  '', ' ', '\t', '  \t ', 'a', ' a', 'a ', ' a ', '\ta\t', ' a b ', 'a  \t  b', '\t \ta b\t \t',
  ' a ', '\fa\f', '\0a\0', '\x0Ba\x0B', '\na\r\n', '﻿a', 'a ', ' a ',
  ' 😀 ', '😀', ' \0 \x0B\f\n\r\t x \t\r\n\f\x0B\0 ',
];

for (const [name, chars] of Object.entries(SETS)) {
  test(`trimEdgeChars (${name}) gleich dem alten Ausdruck`, () => {
    for (const sample of SAMPLES) {
      assert.equal(trimEdgeChars(sample, chars), oldTrim(sample, chars), JSON.stringify(sample));
    }
  });
}

test('trimSpaceTab ist trimEdgeChars mit Leerzeichen und Tab, asciiTrim mit der PHP-trim-Menge', () => {
  for (const sample of SAMPLES) {
    assert.equal(trimSpaceTab(sample), oldTrim(sample, SETS.spaceTab), JSON.stringify(sample));
    assert.equal(asciiTrim(sample), oldTrim(sample, SETS.asciiTrim), JSON.stringify(sample));
  }
  assert.equal(asciiTrim(123), '123');
});

const LONG = 200_000;
const LIMIT_MS = 500;
const timed = (fn) => {
  const start = process.hrtime.bigint();
  const result = fn();
  return { result, ms: Number(process.hrtime.bigint() - start) / 1e6 };
};

for (const fill of [' ', '\t']) {
  const label = fill === ' ' ? 'Leerzeichen' : 'Tab';
  const inner = `a${fill.repeat(LONG)}b`;

  test(`Zeitgrenze: trimSpaceTab und asciiTrim mit ${LONG} ${label} in der Mitte`, () => {
    for (const fn of [trimSpaceTab, asciiTrim]) {
      const { result, ms } = timed(() => fn(` ${inner} `));
      assert.equal(result, inner);
      assert.ok(ms < LIMIT_MS, `${fn.name}: ${ms.toFixed(1)} ms`);
    }
  });

  test(`Zeitgrenze: Netzname mit ${LONG} ${label} in der Mitte`, () => {
    const { result, ms } = timed(() => normalizeNetwork(inner));
    assert.equal(result, null);
    assert.ok(ms < LIMIT_MS, `${ms.toFixed(1)} ms`);
  });

  test(`Zeitgrenze: FEDERATION_SERVER-Zeile mit ${LONG} ${label} im Wert und am Rand`, () => {
    const toml = `FEDERATION_SERVER = "https://fed.example.com/${inner}"${fill.repeat(LONG)}x\nFEDERATION_SERVER = "${inner}"\n`;
    const { result, ms } = timed(() => extractFederationServer(toml));
    assert.equal(result, inner);
    assert.ok(ms < LIMIT_MS, `extract: ${ms.toFixed(1)} ms`);
    // Der gelesene Wert geht danach durch asciiTrim in der URL-Pruefung, vor der Laengengrenze.
    const check = timed(() => validateFederationServerUrl(result));
    assert.equal(check.result, null);
    assert.ok(check.ms < LIMIT_MS, `validate: ${check.ms.toFixed(1)} ms`);
  });

  test(`Zeitgrenze: Forwarded-Paar mit ${LONG} ${label} im Wert`, () => {
    const req = { socket: { remoteAddress: '127.0.0.1' }, headers: { forwarded: `for=127.0.0.1${fill.repeat(LONG)}x` } };
    const { result, ms } = timed(() => isLocalRequest(req));
    assert.equal(result, false);
    assert.ok(ms < LIMIT_MS, `${ms.toFixed(1)} ms`);
  });
}

test('Forwarded-Paar: Rand und Leerraum um = wie vorher', () => {
  const local = (forwarded) => isLocalRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { forwarded } });
  assert.equal(local(' for = 127.0.0.1 '), true);
  assert.equal(local('For="[::1]:8080"'), true);
  assert.equal(local('for=127.0.0.1;proto=http, for=::1'), true);
  assert.equal(local('for=127.0.0.1 x'), false);
  assert.equal(local('proto=http'), false);
  assert.equal(local('for='), false);
});
