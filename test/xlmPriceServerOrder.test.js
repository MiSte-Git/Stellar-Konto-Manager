// Review XC-19: Die Kursrouten stehen im echten server.js vor Session und globalem Limiter (100 je Fenster und IP).
// 150 Anfragen an eine Kursroute bekommen nie 429. Ungueltige Abfrage (400), damit kein Kursanbieter gefragt wird.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 3988;
const BAD = `http://127.0.0.1:${PORT}/api/price/xlm/history?currency=eur&source=bad`;
let server;
let dataDir;

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-price-order-'));
  const dbPath = path.join(dataDir, 'multisig_jobs.json');
  fs.writeFileSync(dbPath, JSON.stringify({ items: [] }));
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), BUG_DB_DIR: dataDir, MULTISIG_DB_PATH: dbPath, COINGECKO_DEMO_API_KEY: '' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i += 1) {
    try { await fetch(BAD); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('server did not start');
});

test.after(() => {
  server?.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('XC-19: 150 Anfragen an die Kursroute im echten server.js, keine 429', async () => {
  const statuses = new Set();
  for (let i = 0; i < 150; i += 1) {
    const r = await fetch(BAD);
    statuses.add(r.status);
    await r.arrayBuffer();
  }
  assert.deepEqual([...statuses], [400]);
});

// Review XC2-15: Der Lasttest oben belegt nur die Grenze des Limiters. Die Kursrouten stehen auch vor der Session;
// geprueft an der Reihenfolge in server.js, mit einer Admin-Route als Gegenprobe (die braucht die Session).
test('XC2-15: Kursrouten vor Session und globalem Limiter, Admin-Routen dahinter', () => {
  // Ohne Kommentare: eine auskommentierte alte Zeile zaehlt nicht als Registrierung (Review XC3-12). Grob, aber fuer
  // server.js ausreichend: Blockkommentare und Zeilen, die mit // beginnen.
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  // Genau eine ausfuehrbare Registrierung der Kursroute
  assert.equal(src.split("app.use('/api/price', createPriceRouter(").length - 1, 1, 'eine Registrierung');
  const price = src.indexOf("app.use('/api/price', createPriceRouter(");
  const session = src.indexOf('app.use(session(');
  const limiter = src.indexOf('app.use(limiter);');
  const admin = src.indexOf("'/api/admin/check'");
  for (const [name, i] of Object.entries({ price, session, limiter, admin })) assert.ok(i > -1, name);
  assert.ok(price < session, 'Kurs vor Session');
  assert.ok(price < limiter, 'Kurs vor Limiter');
  assert.ok(admin > session, 'Gegenprobe: Admin hinter der Session');
});
