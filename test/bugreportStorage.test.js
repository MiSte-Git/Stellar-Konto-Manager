const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const root = path.join(__dirname, '..');
const base = 'http://127.0.0.1:3955/api';
const origin = 'http://localhost:5173';
const secret = 'bugreport-storage-test';
const marker = 'skm-05-simulated-write-error';
const job = {
  id: 'synthetischer-job',
  accountId: 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F',
  network: 'testnet',
  status: 'expired',
};
const seed = {
  id: 4,
  title: 'Synthetischer Bericht',
  url: 'https://example.test',
  status: 'open',
  priority: 'normal',
  contactEmail: 'test@example.test',
  rejectionReason: null,
  comment: null,
};

let dataDir;
let dbPath;
let jobsPath;
let server;
let cookie;

async function send(method, route, body) {
  const response = await fetch(base + route, {
    method,
    headers: { origin, 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  return {
    status: response.status,
    body: await response.json(),
    cookie: response.headers.get('set-cookie')?.split(';')[0],
  };
}

async function startServer() {
  cookie = null;
  server = spawn(process.execPath, ['--require', './test/helpers/failMarkedWrite.js', 'server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: '3955',
      BUG_DB_DIR: dataDir,
      BUG_DB_PATH: dbPath,
      MULTISIG_DB_PATH: jobsPath,
      BUGTRACKER_ADMIN_SECRET: secret,
      SKM_TEST_FAIL_WRITE_MARKER: marker,
    },
    stdio: 'ignore',
  });
  let ready = false;
  for (let i = 0; i < 100 && server.exitCode === null; i += 1) {
    try {
      ready = (await send('GET', '/admin/check')).status === 200;
      if (ready) break;
    } catch { /* Server startet noch. */ }
    await delay(50);
  }
  assert.ok(ready, 'Lokaler Node-Testserver ist erreichbar');
  const login = await send('POST', '/admin/login', { secret });
  assert.equal(login.status, 200);
  assert.ok(login.cookie);
  cookie = login.cookie;
}

async function stopServer() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const exited = once(server, 'exit');
  server.kill();
  await exited;
}

const storedBytes = () => fs.readFile(dbPath, 'utf8');
const create = (title) => send('POST', '/bugreport', { title, url: seed.url });
const patch = (body) => send('PATCH', `/bugreport/${seed.id}`, body);
const list = async () => {
  const response = await send('GET', '/bugreport?limit=100');
  assert.equal(response.status, 200);
  return response.body;
};

test.before(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'skm-bugreport-store-'));
  dbPath = path.join(dataDir, 'bugreports.json');
  jobsPath = path.join(dataDir, 'multisig_jobs.json');
  await fs.writeFile(dbPath, JSON.stringify({ lastId: seed.id, items: [seed] }));
  await startServer();
});

test.after(async () => {
  await stopServer();
  if (dataDir) await fs.rm(dataDir, { recursive: true, force: true });
});

test('SKM-05: Ablehnen ohne Grund ändert weder GET noch die Datei', async () => {
  const before = await storedBytes();
  const result = await patch({ status: 'rejected', priority: 'high', rejectionReason: '  ', comment: 'Verwerfen' });
  assert.equal(result.status, 400);
  assert.deepEqual(result.body, { ok: false, error: 'bugReport.rejectionReason.required' });
  assert.deepEqual(await list(), { total: 1, items: [seed] });
  assert.equal(await storedBytes(), before);
});

test('SKM-05: Schreibfehler beim Anlegen und Bearbeiten lässt GET und Dateibytes unverändert', async () => {
  const before = await storedBytes();
  for (const mutate of [() => create(marker), () => patch({ priority: 'urgent', comment: marker })]) {
    const result = await mutate();
    assert.equal(result.status, 500);
    assert.deepEqual(result.body, { ok: false, error: 'bugReport.saveFailed' });
    assert.deepEqual(await list(), { total: 1, items: [seed] });
    assert.equal(await storedBytes(), before);
  }
});

test('SKM-05/SKM-21: Neustart liest den bisherigen Bestand, Wiederherstellung und erneutes Speichern gelingen', async () => {
  const backup = path.join(dataDir, 'backup.json');
  const jobsBackup = path.join(dataDir, 'jobs-backup.json');
  await fs.copyFile(dbPath, backup);
  await fs.writeFile(jobsBackup, JSON.stringify({ items: [job] }));
  await stopServer();
  await startServer();
  assert.deepEqual(await list(), { total: 1, items: [seed] });

  const added = await create('Erfolgreich gespeichert');
  assert.equal(added.status, 200);
  assert.deepEqual(added.body, { ok: true, id: seed.id + 1 });
  assert.equal((await list()).total, 2);
  assert.equal(JSON.parse(await storedBytes()).lastId, seed.id + 1);

  await stopServer();
  await fs.copyFile(backup, dbPath);
  await fs.copyFile(jobsBackup, jobsPath);
  await startServer();
  assert.deepEqual(await list(), { total: 1, items: [seed] });
  const jobs = await send('GET', `/multisig/jobs?network=testnet&accountId=${job.accountId}`);
  assert.equal(jobs.status, 200);
  assert.deepEqual(jobs.body.map(({ id, status }) => ({ id, status })), [{ id: job.id, status: job.status }]);
});

test('SKM-05: Parallele Anlagen und Änderungen behalten jeden bestätigten Stand', async () => {
  const [priority, rejection, failed, ...created] = await Promise.all([
    patch({ priority: 'urgent' }),
    patch({ status: 'rejected', rejectionReason: 'Synthetischer Grund' }),
    create(marker),
    ...Array.from({ length: 6 }, (_, index) => create(`Parallel ${index}`)),
  ]);
  assert.equal(priority.status, 200);
  assert.equal(rejection.status, 200);
  assert.equal(failed.status, 500);
  assert.ok(created.every(({ status, body }) => status === 200 && body.ok));
  const ids = created.map(({ body }) => body.id).sort((a, b) => a - b);
  assert.deepEqual(ids, [5, 6, 7, 8, 9, 10]);

  const saved = JSON.parse(await storedBytes());
  assert.equal(saved.lastId, 10);
  assert.equal(saved.items.length, 7);
  assert.deepEqual(await list(), { total: 7, items: saved.items });
  assert.deepEqual(saved.items.find(({ id }) => id === seed.id), {
    ...seed, priority: 'urgent', status: 'rejected', rejectionReason: 'Synthetischer Grund',
  });
  assert.deepEqual(saved.items.filter(({ id }) => id !== seed.id).map(({ title }) => title).sort(),
    Array.from({ length: 6 }, (_, index) => `Parallel ${index}`));
});
