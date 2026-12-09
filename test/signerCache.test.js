const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSignerCache } = require('../services/signerCache.js');
const { ttlSeconds, maxEntries } = require('./assets/signer-cache.json');

const ttlMs = ttlSeconds * 1000;

test('SKM-16: 30 Sekunden ab erfolgreicher Antwort, Treffer verlängern die Frist nicht', async () => {
  let now = 0;
  let calls = 0;
  const get = createSignerCache(async () => {
    now += 5000; // simulierter Horizon-Abruf
    return { ok: true, sequence: ++calls };
  }, () => now);

  assert.equal((await get('testnet', 'A')).sequence, 1);
  now = 5000 + ttlMs - 1;
  assert.equal((await get('testnet', 'A')).sequence, 1);
  now += 1;
  assert.equal((await get('testnet', 'A')).sequence, 2);
  assert.equal((await get('public', 'A')).sequence, 3);
});

test('SKM-16: Ein Abruf räumt auch abgelaufene Einträge anderer Konten auf', async () => {
  let now = 0;
  let calls = 0;
  const get = createSignerCache(async () => ({ ok: true, sequence: ++calls }), () => now);
  assert.equal((await get('testnet', 'Alt')).sequence, 1);
  now = ttlMs - 1;
  assert.equal((await get('testnet', 'Neu')).sequence, 2);
  now = ttlMs;
  assert.equal((await get('testnet', 'Neu')).sequence, 2);

  // Zurückgestellte Testuhr: Ein nur ignorierter Eintrag würde wieder sichtbar.
  now -= 1;
  assert.equal((await get('testnet', 'Alt')).sequence, 3);
});

test('SKM-16: Über der Obergrenze fällt der älteste Abruf weg, auch nach einem Treffer', async () => {
  let calls = 0;
  const get = createSignerCache(async () => ({ ok: true, sequence: ++calls }), () => 0);
  for (let i = 0; i < maxEntries; i += 1) await get('testnet', String(i));
  assert.equal((await get('testnet', '0')).sequence, 1);
  assert.equal((await get('public', '0')).sequence, maxEntries + 1);
  for (let i = 1; i < maxEntries; i += 1) {
    assert.equal((await get('testnet', String(i))).sequence, i + 1);
  }
  assert.equal((await get('testnet', '0')).sequence, maxEntries + 2);
});

test('SKM-16: Horizon-Fehler ersetzen abgelaufene Daten und werden nicht gecacht', async () => {
  let now = 0;
  const unavailable = { ok: false, notFound: false };
  const missing = { ok: false, notFound: true };
  const answers = [{ ok: true, sequence: 1 }, unavailable, missing, { ok: true, sequence: 2 }];
  const get = createSignerCache(async () => answers.shift(), () => now);
  assert.equal((await get('testnet', 'A')).sequence, 1);
  now = ttlMs;
  assert.strictEqual(await get('testnet', 'A'), unavailable);
  assert.strictEqual(await get('testnet', 'A'), missing);
  assert.equal((await get('testnet', 'A')).sequence, 2);
});
