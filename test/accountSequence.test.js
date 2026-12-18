// Review SGH-5: Regel der Konto-Sequence direkt, gemeinsame Faelle mit api/accountSequence.php
// (test/assets/account-sequence-routes.json, Teil parse). Der Rohwert kommt als JSON-Text und wird zuerst dekodiert wie
// die Horizon-Antwort; jede unquotierte JSON-Zahl ist unbekannt. Pendant: test/accountSequence.test.php.
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseAccountSequence } = require('../services/accountSequence.js');
const fixture = require('./assets/account-sequence-routes.json');

for (const c of fixture.parse) {
  test(`SGH-5: ${c.json} -> ${JSON.stringify(c.expected)}`, () => {
    const got = parseAccountSequence(JSON.parse(c.json));
    assert.equal(got === null ? null : got.toString(), c.expected);
  });
}

test('SGH-5: Fixture deckt Zahl, Bruch und Exponent als JSON-Zahl ab', () => {
  for (const token of ['100', '100.0', '1e2']) assert.ok(fixture.parse.some((c) => c.json === token && c.expected === null), token);
});

test('SGH-5: interner bigint bleibt gueltig (wie BigInteger in PHP)', () => {
  assert.equal(parseAccountSequence(100n), 100n);
  assert.equal(parseAccountSequence(0n), null);
});
