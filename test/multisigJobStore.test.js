// Jobliste als Mutator (Buendel 2, B3-2, B3-3): services/multisigJobStore.js mit echter Schreibwarteschlange und
// einer Schreibfunktion, die an einer bestimmten Stelle scheitert. Ohne Server, ohne Ordner-Tricks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { updateJsonFileLocked } = require('../services/jsonFileStore.js');
const { createMultisigJobStore, replaceJobById } = require('../services/multisigJobStore.js');

function setup(failOnWrite = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-store-'));
  const filePath = path.join(dir, 'jobs.json');
  fs.writeFileSync(filePath, JSON.stringify({ items: [] }));
  let memory = [];
  let writes = 0;
  const store = createMultisigJobStore({
    filePath,
    getItems: () => memory,
    setItems: (items) => { memory = items; },
    sanitize: (j) => j,
    update: (p, task) => updateJsonFileLocked(p, (write) => task(async (data) => {
      writes += 1;
      if (failOnWrite.includes(writes)) throw new Error('disk full');
      await write(data);
    })),
    log: () => {},
  });
  return {
    store,
    mem: () => memory,
    seed: (items) => { memory = items; fs.writeFileSync(filePath, JSON.stringify({ items })); },
    disk: () => JSON.parse(fs.readFileSync(filePath, 'utf8')).items,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
const ids = (items) => items.map((j) => j.id);

test('B3-2: paralleles Speichern zweier Jobs, das zweite scheitert: Speicher und Datei haben nur den ersten', async () => {
  const h = setup([2]);
  try {
    const [a, b] = await Promise.all([
      h.store.updateJobs((items) => ({ items: [{ id: 'A' }, ...items], value: 'A' })),
      h.store.updateJobs((items) => ({ items: [{ id: 'B' }, ...items], value: 'B' })),
    ]);
    assert.deepEqual(a, { ok: true, value: 'A' });
    assert.deepEqual(b, { ok: false });
    assert.deepEqual(ids(h.mem()), ['A']);
    assert.deepEqual(ids(h.disk()), ['A']);
    // Ein spaeteres Speichern schreibt B nicht nachtraeglich mit.
    const c = await h.store.updateJobs((items) => ({ items: [{ id: 'C' }, ...items] }));
    assert.equal(c.ok, true);
    assert.deepEqual(ids(h.disk()), ['C', 'A']);
    assert.deepEqual(ids(h.mem()), ['C', 'A']);
  } finally { h.cleanup(); }
});

test('Der zweite Mutator sieht die Aenderung des ersten (kein verlorenes Update)', async () => {
  const h = setup();
  try {
    await Promise.all([
      h.store.updateJobs((items) => ({ items: [...items, { id: 'A' }] })),
      h.store.updateJobs((items) => ({ items: [...items, { id: 'B' }] })),
      h.store.updateJobs((items) => ({ items: [...items, { id: 'C' }] })),
    ]);
    assert.deepEqual(ids(h.disk()), ['A', 'B', 'C']);
    assert.deepEqual(ids(h.mem()), ['A', 'B', 'C']);
  } finally { h.cleanup(); }
});

test('Schreibfehler: Speicher bleibt die alte Liste (gleiche Objekte, gleiche Reihenfolge), kein Teil-Rollback', async () => {
  const h = setup([1]);
  try {
    const x = { id: 'X', v: 1 };
    const y = { id: 'Y', v: 1 };
    const z = { id: 'Z', v: 1 };
    h.seed([x, y, z]);
    const res = await h.store.updateJobs((items) => ({ items: items.filter((j) => j.id !== 'Y') }));
    assert.deepEqual(res, { ok: false });
    assert.deepEqual(ids(h.mem()), ['X', 'Y', 'Z']);
    assert.equal(h.mem()[1], y, 'dasselbe Objekt, nicht ans Ende gestellt oder nachgebaut');
    assert.deepEqual(ids(h.disk()), ['X', 'Y', 'Z']);
  } finally { h.cleanup(); }
});

test('Der Mutator bekommt eine Kopie: Aenderungen an der Liste vor einem Fehler schlagen nicht in den Speicher durch', async () => {
  const h = setup([1]);
  try {
    h.seed([{ id: 'X', status: 'open' }]);
    const res = await h.store.updateJobs((items) => {
      items.push({ id: 'Y' });
      items.splice(0, 1, { id: 'X', status: 'expired' });
      return { items };
    });
    assert.equal(res.ok, false);
    assert.deepEqual(h.mem(), [{ id: 'X', status: 'open' }]);
  } finally { h.cleanup(); }
});

test('Ohne items wird nichts geschrieben, value kommt zurueck; ein Fehler im Mutator aendert nichts', async () => {
  const h = setup();
  try {
    h.seed([{ id: 'X' }]);
    assert.deepEqual(await h.store.updateJobs(() => ({ value: 42 })), { ok: true, value: 42 });
    assert.deepEqual(await h.store.updateJobs(() => undefined), { ok: true, value: undefined });
    assert.deepEqual(await h.store.updateJobs(() => { throw new Error('boom'); }), { ok: false });
    assert.deepEqual(ids(h.mem()), ['X']);
    assert.deepEqual(ids(h.disk()), ['X']);
  } finally { h.cleanup(); }
});

test('Ein gescheiterter Schreibvorgang blockiert die Warteschlange nicht', async () => {
  const h = setup([1]);
  try {
    const first = h.store.updateJobs(() => ({ items: [{ id: 'A' }] }));
    const second = h.store.updateJobs((items) => ({ items: [...items, { id: 'B' }] }));
    assert.equal((await first).ok, false);
    assert.equal((await second).ok, true);
    assert.deepEqual(ids(h.disk()), ['B']);
  } finally { h.cleanup(); }
});

test('Bereinigung beim Schreiben gilt fuer Datei und Speicher', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-store-san-'));
  const filePath = path.join(dir, 'jobs.json');
  let memory = [];
  try {
    const store = createMultisigJobStore({
      filePath, getItems: () => memory, setItems: (i) => { memory = i; },
      sanitize: (j) => ({ ...j, secret: undefined }), update: updateJsonFileLocked,
    });
    await store.updateJobs((items) => ({ items: [...items, { id: 'A', secret: 'x' }] }));
    assert.equal(memory[0].secret, undefined);
    assert.equal(JSON.parse(fs.readFileSync(filePath, 'utf8')).items[0].secret, undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('replaceJobById ersetzt eine Kopie, behaelt die Reihenfolge und meldet einen fehlenden Job mit null', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const next = replaceJobById(items, 'b', { id: 'b', n: 1 });
  assert.deepEqual(next, [{ id: 'a' }, { id: 'b', n: 1 }, { id: 'c' }]);
  assert.deepEqual(items[1], { id: 'b' });
  assert.equal(replaceJobById(items, 'x', { id: 'x' }), null);
});
