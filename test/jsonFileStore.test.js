const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs/promises');
const fsSync = require('fs');
const os = require('os');
const path = require('path');
const { writeJsonFileLocked } = require('../services/jsonFileStore.js');

async function withTmpDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'skm-jsonstore-test-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('writeJsonFileLocked creates the file with the given data', async () => {
  await withTmpDir(async (dir) => {
    const file = path.join(dir, 'store.json');
    await writeJsonFileLocked(file, { items: [1] });
    const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.deepEqual(parsed, { items: [1] });
  });
});

test('writeJsonFileLocked never leaves a stray .tmp file behind on success', async () => {
  await withTmpDir(async (dir) => {
    const file = path.join(dir, 'store.json');
    await writeJsonFileLocked(file, { items: [] });
    const entries = fsSync.readdirSync(dir);
    assert.deepEqual(entries.filter((e) => e.includes('.tmp.')), []);
  });
});

test('concurrent writes are serialized - the file always ends up valid JSON matching the last write to finish', async () => {
  await withTmpDir(async (dir) => {
    const file = path.join(dir, 'store.json');
    await writeJsonFileLocked(file, { items: [] });

    // Fire many overlapping writes concurrently; without locking, interleaved
    // writeFile() calls to the same path could resolve out of order and leave
    // an older snapshot on disk, or even a torn/partial write.
    const writers = Array.from({ length: 20 }, (_, i) => writeJsonFileLocked(file, { items: [i] }));
    await Promise.all(writers);

    const raw = await fs.readFile(file, 'utf8');
    const parsed = JSON.parse(raw); // throws if the file were ever torn/corrupted
    assert.equal(Array.isArray(parsed.items), true);
    assert.equal(parsed.items.length, 1);
    assert.ok(parsed.items[0] >= 0 && parsed.items[0] < 20);
  });
});

// Review Buendel 2, N2-2: Speicher und Platte laufen bei Lock-Fehlern nicht auseinander. proper-lockfile wird je Test
// ersetzt (jsonFileStore ruft lockfile.lock zur Laufzeit ueber das Modulobjekt auf).
const lockfile = require('proper-lockfile');
const { updateJsonFileLocked } = require('../services/jsonFileStore.js');
const { createMultisigJobStore } = require('../services/multisigJobStore.js');

async function withLock(replacement, fn) {
  const original = lockfile.lock;
  lockfile.lock = replacement(original);
  const originalError = console.error;
  const logged = [];
  console.error = (...args) => { logged.push(args); };
  try {
    return await fn(logged);
  } finally {
    lockfile.lock = original;
    console.error = originalError;
  }
}
const releaseThrows = (original) => async (...args) => {
  const release = await original(...args);
  return async () => {
    await release();
    throw Object.assign(new Error('Lock is already released'), { code: 'ERELEASED' });
  };
};
const lockThrows = () => async () => { throw Object.assign(new Error('Lock file is already being held'), { code: 'ELOCKED' }); };

test('N2-2: release() wirft nach erfolgreichem rename: Schreiben gilt, Fehler wird geloggt, nicht geworfen', async () => {
  await withTmpDir(async (dir) => {
    const file = path.join(dir, 'store.json');
    await writeJsonFileLocked(file, { items: ['alt'] });
    await withLock(releaseThrows, async (logged) => {
      await writeJsonFileLocked(file, { items: ['neu'] });
      assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { items: ['neu'] });
      assert.equal(logged.length, 1);
      assert.equal(logged[0][0], 'jsonstore.release.failed');
    });
  });
});

test('N2-2: Store mit release-Fehler: ok, Speicher gleich Platte', async () => {
  await withTmpDir(async (dir) => {
    const file = path.join(dir, 'jobs.json');
    let memory = [{ id: 'X', status: 'submit_unclear' }];
    await writeJsonFileLocked(file, { items: memory });
    const store = createMultisigJobStore({
      filePath: file, getItems: () => memory, setItems: (i) => { memory = i; }, sanitize: (j) => j, update: updateJsonFileLocked,
    });
    await withLock(releaseThrows, async () => {
      const res = await store.updateJobs((items) => ({ items: items.map((j) => ({ ...j, status: 'submitted_success' })), value: 1 }));
      assert.deepEqual(res, { ok: true, value: 1 });
    });
    assert.equal(memory[0].status, 'submitted_success');
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).items[0].status, 'submitted_success');
  });
});

test('N2-2: Datei fehlt und der Lock scheitert: Fehler, auf der Platte nur eine leere Huelle, nie die Daten', async () => {
  await withTmpDir(async (dir) => {
    const file = path.join(dir, 'store.json');
    await withLock(lockThrows, async () => {
      await assert.rejects(writeJsonFileLocked(file, { items: ['neu'] }), /already being held/);
    });
    assert.equal(await fs.readFile(file, 'utf8'), '');
    assert.deepEqual(fsSync.readdirSync(dir).filter((e) => e.includes('.tmp.')), []);
  });
});

test('N2-2: Store, Datei fehlt und der Lock scheitert: ok false, Speicher und Platte ohne die Aenderung', async () => {
  await withTmpDir(async (dir) => {
    const file = path.join(dir, 'jobs.json');
    let memory = [{ id: 'X' }];
    const store = createMultisigJobStore({
      filePath: file, getItems: () => memory, setItems: (i) => { memory = i; }, sanitize: (j) => j, update: updateJsonFileLocked,
    });
    await withLock(lockThrows, async () => {
      assert.deepEqual(await store.updateJobs((items) => ({ items: [...items, { id: 'NEU' }] })), { ok: false });
    });
    assert.deepEqual(memory.map((j) => j.id), ['X']);
    await assert.rejects(fs.readFile(file), { code: 'ENOENT' });
  });
});

test('SKM-04: Schon der erste Mutator liest unter Lock und legt keine Platzhalterdatei an', async () => {
  await withTmpDir(async (dir) => {
    const file = path.join(dir, 'jobs.json');
    await updateJsonFileLocked(file, async write => {
      await assert.rejects(fs.lstat(file), { code: 'ENOENT' });
      await assert.rejects(lockfile.lock(file, { realpath: false, retries: 0 }), { code: 'ELOCKED' });
      await write({ items: [{ id: 'neu' }] });
    });
    assert.deepEqual(await fs.readdir(dir), ['jobs.json']);
    assert.deepEqual(JSON.parse(await fs.readFile(file)), { items: [{ id: 'neu' }] });
  });
});

test('N2-2: eine vorhandene Datei wird von der Huelle nicht geleert, und eine leere Huelle wird beim naechsten Schreiben gefuellt', async () => {
  await withTmpDir(async (dir) => {
    const file = path.join(dir, 'store.json');
    await fs.writeFile(file, '');
    await writeJsonFileLocked(file, { items: [1] });
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { items: [1] });
    await writeJsonFileLocked(file, { items: [2] });
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { items: [2] });
  });
});
