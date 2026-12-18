const express = require('express');
const session = require('express-session');
const rateLimit = require('express-rate-limit');
const StellarSdk = require('@stellar/stellar-sdk');
const { spawn } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs/promises');
const fsSync = require('fs');
const crypto = require('crypto');
const { searchAssets, fetchAssetFacts, fetchExpertDirectoryEntry } = require('./services/tradeService.js');
const { createCorsMiddleware } = require('./services/corsConfig.js');
const { requireAllowedOrigin, requireJsonContentType } = require('./services/requestGuard.js');
const { createApiSecurityHeadersMiddleware } = require('./services/securityHeaders.js');
const { handleFederationRequest, HOP_HEADER: FEDERATION_HOP_HEADER } = require('./services/federationService.js');
const { updateJsonFileLocked } = require('./services/jsonFileStore.js');
const { createSignerCache } = require('./services/signerCache.js');
const { createHorizonBudget, resolveListBudgetMs } = require('./services/horizonBudget.js');
const { networkParamFromQuery, parseJobListQuery } = require('./services/jobListQuery.js');
const { boundedHorizonServer, isHorizonNotFound } = require('./services/horizonTransport.js');
const { createAccountMetaFetch } = require('./services/accountMetaFetch.js');
const { createMultisigJobStore, replaceJobIfUnchanged } = require('./services/multisigJobStore.js');
// Als Modul, nicht destrukturiert: Tests ersetzen postTransaction (test/helpers/horizonAccountsMock.js).
const horizonSubmit = require('./services/horizonSubmit.js');
const { createChallenge, consumeChallenge, verifyChallengeSignature } = require('./services/challengeStore.js');
const { createChallengeLimiter } = require('./services/challengeRateLimit.js');
const { createJobCreateLimiter, createJobListLimiter, createAssetLogoLimiter, createDomainListingLimiter } = require('./services/rateLimit.js');
const { fetchDomainListing } = require('./services/domainListing.js');
const { fetchAssetLogo, logoSuccessHeaders, logoErrorHeaders, logoRequestRefusal, HOP_HEADER: LOGO_HOP_HEADER } = require('./services/assetLogo.js');
const { filterValidSignatures, foreignOpSourcesOf, requiredWeightForOperations, signatureKey, txSourceBaseAccount, verifyCollected } = require('./services/txSignatures.js');
const { isInteractiveSigner, normalizeHorizonSigners } = require('./services/signerAuth.js');
const { isLocalRequest } = require('./services/network.js');
const { asciiTrim, isClassicAccount } = require('./services/addressKind.js');
const { trimSpaceTab } = require('./services/edgeTrim.js');
const stellarNetworks = require('./services/stellarNetworks.js');
const { computeMultisigLifecycleStatus, extractMaxTimeUnix, mapSubmitResultCodeToLifecycleStatus, isMultisigTimeboundWithinCap, MULTISIG_JOB_MAX_TIMEBOUND_SECONDS } = require('./services/multisigLifecycle.js');
const { parseAccountSequence } = require('./services/accountSequence.js');
const { applyDecline, dropDeclinesOfCollected, normalizeDeclineReason, withSanitizedDeclines } = require('./services/multisigDecline.js');
const { normalizeCreatedBy, withSanitizedCreatedBy } = require('./services/multisigCreatedBy.js');
const { withMultisigJobLock } = require('./services/multisigJobLock.js');
const { submitErrorResult, submitSuccessResult, withSanitizedSubmitResult } = require('./services/submitResult.js');
const { expireStalePendingJobs } = require('./services/multisigJobsGuard.js');
const { sentJobRetention, withDeletableAt } = require('./services/multisigRetention.js');
const { createXlmPriceService, createPriceRouter } = require('./services/xlmPrice.js');
const {
  SUBMIT_UNCLEAR_STATUS, SUBMIT_UNCLEAR_MAX_RESOLVES_PER_REQUEST,
  isUnclearSubmitError, isUnclearSubmitSuccess, isSequenceConsumed, isUnclearResolveDue, parseLedgerClosedAt, isLedgerPastMaxTime, unclearOutcome,
  isExternalCheckCandidate, compareResolvePriority, transactionLookupFromRecord, externalOutcome,
  externalUnconsumedOutcome, isPastMaxTimeByClock,
} = require('./services/submitUnclear.js');

// Lightweight .env loader (root .env and backend/.env) without extra deps
(function loadDotEnv() {
  const applyDotEnv = (filePath) => {
    try {
      if (!fsSync.existsSync(filePath)) return;
      const text = fsSync.readFileSync(filePath, 'utf8');
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
        if (!m) continue;
        const key = m[1];
        let val = m[2];
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith('\'') && val.endsWith('\''))) {
          val = val.slice(1, -1);
        }
        if (process.env[key] === undefined) process.env[key] = val;
      }
    } catch (e) {
      console.warn('dotenv.load.failed', filePath, e?.message || e);
    }
  };
  try {
    const rootEnv = path.join(process.cwd(), '.env');
    const backendEnv = path.join(process.cwd(), 'backend', '.env');
    applyDotEnv(rootEnv);
    applyDotEnv(backendEnv);
  } catch {}
})();

const app = express();
// Der Vite-Dev-Proxy haengt die Client-Adresse als X-Forwarded-For an (xfwd: true, G2). Nur einer Gegenstelle auf
// Loopback wird der Header geglaubt: Dann zaehlen die Rate-Limiter je echtem Client statt alle Anfragen als 127.0.0.1,
// und express-rate-limit meldet nicht mehr ERR_ERL_UNEXPECTED_X_FORWARDED_FOR. Eine entfernte Gegenstelle kann sich so
// keine andere Adresse geben. composeMail prueft unabhaengig davon Peer und alle Header (services/network.js).
app.set('trust proxy', 'loopback');
const port = parseInt(process.env.PORT, 10) || 3000;
const HORIZON_URL = stellarNetworks.horizonUrlFor('public');
const horizon = new StellarSdk.Horizon.Server(HORIZON_URL);

// Zusatz zu SGA-16: network der toleranten Routen (Trade, Konto der Federation, Logo, Domain) aus dem rohen
// Query-String, nicht aus req.query (qs machte aus network=a&network=b ein Array, PHP nahm den letzten Wert).
// Mehrdeutig oder fehlend: null, networkFromQuery ergibt public. Gleich wie api/trade.php und api/federation.php.
function networkParam(req) {
  const url = String(req.originalUrl ?? '');
  return networkParamFromQuery(url.includes('?') ? url.slice(url.indexOf('?') + 1) : '');
}

function getTradeHorizon(network = 'PUBLIC') {
  const net = stellarNetworks.networkFromQuery(network);
  return net === 'public' ? horizon : new StellarSdk.Horizon.Server(stellarNetworks.horizonUrlFor(net));
}

// Security headers (Backlog P1.2) on every response, preflights and errors
// included - same values as api/securityHeaders.php (parity checked by
// test/securityHeaders.test.js). Registered first so no route can skip them.
app.use(createApiSecurityHeadersMiddleware());

// Explicit CORS headers for routes restricted to known dev/prod origins
// (was previously a wildcard '*' — finding B3). Origin allowlist + middleware
// factory live in services/corsConfig.js (finding #9) so it's a single
// source of truth shared with no duplicated per-route logic. Every one of
// these middlewares rejects a foreign Origin with 403 (G3).
//
// These path-scoped middlewares are registered BEFORE the global fallback
// below on purpose: each handles (and short-circuits) its own OPTIONS
// preflight with the extra headers/credentials those routes specifically
// need (x-job-token, cookies). If the global fallback ran first, it would
// answer those preflights itself - without x-job-token/credentials allowed -
// and the browser would block the real request before these more specific
// middlewares ever got a chance to run.
app.use('/api/multisig', createCorsMiddleware({
  methods: ['GET', 'POST', 'OPTIONS'],
  headers: ['Origin', 'X-Requested-With', 'Content-Type', 'Accept', 'x-job-token'],
}));

// Session-cookie-protected routes (bugtracker admin auth, finding A2) need a
// specific origin + Access-Control-Allow-Credentials - '*' cannot be combined
// with cookies per the fetch/CORS spec.
app.use(['/api/admin', '/api/bugreport'], createCorsMiddleware({
  methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
  headers: ['Content-Type'],
  credentials: true,
}));

// Global allowlist fallback for every route not already covered above
// (/api/composeMail, /trustlines, /api/trade/*, /expert) - replaces the
// previous cors middleware call, configured to reflect *any* request's
// Origin header at the CORS layer. That made the browser's same-origin
// policy no protection at all for these routes: a state-changing POST like
// /api/composeMail (see below) would still run server-side when triggered
// from an arbitrary third-party page, even though that page couldn't read
// the (CORS-blocked) response. Runs before express.json()/routes. Like the
// path-scoped middlewares above, it answers a request whose Origin header is
// outside the allowlist with 403 forbidden_origin (G3, preflight included), so
// such a request never reaches express.json() or a route handler. Requests
// without an Origin header (same-origin GET, scripts) pass through unchanged.
app.use(createCorsMiddleware({
  methods: ['GET', 'POST', 'OPTIONS'],
  headers: ['Content-Type'],
}));
// Buendel 2: Job anlegen ist je IP begrenzt (20 je 300 s wie PHP, multisigJobsGuard.php). Wie dort wird vor allen
// Pruefungen gezaehlt, auch vor dem Lesen des Bodys: Der Limiter steht deshalb vor express.json(), ein kaputter
// Body zaehlt mit. Nur dieser Pfad, nicht die Routen unter /api/multisig/jobs/:id. Der globale Limiter gilt zusaetzlich.
app.post('/api/multisig/jobs', createJobCreateLimiter());
app.use(express.json()); // built into Express 4.16+ (finding #16), no separate body-parser dependency needed

// XLM-Kurs ueber den SKM-Server (services/xlmPrice.js, Plan lokal/plan-xlm-kurs-server.md): vor Session und globalem
// Limiter, damit offene Tabs hinter einer gemeinsamen IP nie gesperrt werden. Die Last fangen Server-Cache und
// Cache-Control ab, nach aussen gehen hoechstens die Abrufe aus dem Dienst. Demo-Key nur aus der Umgebung.
app.use('/api/price', createPriceRouter(express, createXlmPriceService({ apiKey: process.env.COINGECKO_DEMO_API_KEY })));

// Uses the default in-memory MemoryStore. server.js is documented (README)
// as the local/dev backend only - the production variant is the PHP backend
// on cyon hosting, which uses PHP's own session mechanism instead. A
// restarted dev server dropping admin sessions is an accepted, correctly-
// scoped tradeoff here; swapping in a persistent store (e.g. connect-sqlite3,
// connect-redis) would only be warranted if this backend were ever run as
// more than a single dev instance.
app.use(session({
  name: 'skm_admin_session',
  secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  rolling: true, // finding #13: refresh cookie.maxAge on every request, so this is an inactivity timeout, not an absolute session lifetime
  cookie: {
    httpOnly: true,
    secure: 'auto', // https in prod, plain http in local dev
    sameSite: 'lax',
    maxAge: 30 * 60 * 1000, // 30 min inactivity timeout (finding #13)
  },
}));

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100, // renamed from `max` (express-rate-limit v7+, finding #16)
  ipv6Subnet: 64, // wie api/rateLimit.php (Default der Bibliothek waere /56)
  message: 'Too many requests from this IP, please try again later.',
});
app.use(limiter);

// Health check endpoint removed (no longer used). 

const composeMailEnabled = process.env.ENABLE_COMPOSE_MAIL !== '0';
const sanitizeHeader = (value = '') => value.replace(/[\r\n]+/g, ' ').trim();
const normalizeBody = (value = '') => value.replace(/\r\n/g, '\n');

function timingSafeEqualStrings(a = '', b = '') {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function createComposeFile({ to, subject, body }) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stm-compose-'));
  const tmpFile = path.join(tmpDir, 'compose.eml');
  const payload = [
    `To: ${sanitizeHeader(to)}`,
    `Subject: ${sanitizeHeader(subject)}`,
    '',
    normalizeBody(body)
  ].join('\n');
  await fs.writeFile(tmpFile, payload, 'utf8');
  const scheduleCleanup = () => {
    setTimeout(() => {
      fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }, 60_000);
  };
  return { tmpFile, scheduleCleanup };
}

if (composeMailEnabled) {
  app.post('/api/composeMail', async (req, res) => {
    try {
      // composeMail spawns a local GUI mail client on whatever machine runs
      // this process - only ever meaningful triggered from the same machine's
      // own frontend (per README, server.js is the local/dev backend only).
      // The CORS allowlist above stops a *browser* from completing a
      // cross-origin drive-by request, but CORS is a browser-enforced policy,
      // not server-side authentication - a non-browser caller (curl, a local
      // script, or a remote client if this port were ever reachable beyond
      // localhost) ignores the Origin header entirely. Checking the actual
      // TCP peer address instead lets the endpoint stay unauthenticated (no
      // extra secret to configure for a pure dev convenience feature) while
      // still only being triggerable from the same host.
      // G2: hinter dem Vite-Proxy ist die Peer-Adresse immer Loopback; deshalb
      // zaehlen zusaetzlich die vom Proxy angehaengten Forwarded-Adressen.
      if (!isLocalRequest(req)) {
        return res.status(403).json({ ok: false, error: 'composeMail.forbidden' });
      }
      const { to, subject = '', body = '' } = req.body || {};
      if (!to || typeof to !== 'string') {
        return res.status(400).json({ ok: false, error: 'composeMail.invalidRecipient' });
      }
      const target = process.env.COMPOSE_MAIL_BIN || 'claws-mail';
      const mailto = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

      let args;
      let cleanup = () => {};
      try {
        const fileInfo = await createComposeFile({ to, subject, body });
        args = ['--compose-from-file', fileInfo.tmpFile];
        cleanup = fileInfo.scheduleCleanup;
      } catch (composeFileError) {
        console.warn('composeMail temp file failed, falling back to mailto syntax', composeFileError);
        args = ['--compose', mailto];
      }

      const child = spawn(target, args, {
        detached: true,
        stdio: 'ignore',
      });
      // G1: Fehlt das Mailprogramm, meldet spawn das asynchron als error-Event.
      // Ohne Listener beendet das den ganzen Prozess. Auf spawn oder error warten
      // und den Fehler als Antwort melden.
      try {
        await new Promise((resolve, reject) => {
          child.once('error', reject);
          child.once('spawn', resolve);
        });
      } catch (spawnError) {
        console.error('composeMail spawn failed', spawnError?.code || spawnError?.message || spawnError);
        cleanup();
        return res.status(500).json({ ok: false, error: 'composeMail.spawnFailed' });
      }
      // Spaetere Fehler des Kindprozesses duerfen den Server nie beenden.
      child.on('error', () => {});
      child.unref();
      cleanup();
      res.json({ ok: true });
    } catch (error) {
      console.error('composeMail error', error);
      res.status(500).json({ ok: false, error: 'composeMail.spawnFailed' });
    }
  });
}

// --- Bugreport storage (file-backed) ---
const DATA_DIR = process.env.BUG_DB_DIR || path.join(process.cwd(), 'data');
const BUG_DB_PATH = process.env.BUG_DB_PATH || path.join(DATA_DIR, 'bugreports.json');
const MULTISIG_DB_PATH = process.env.MULTISIG_DB_PATH || path.join(DATA_DIR, 'multisig_jobs.json');
console.log('Bug DB path resolved to:', BUG_DB_PATH);
let bugDb;
async function readBugDb() {
  let entry;
  try {
    entry = await fs.lstat(BUG_DB_PATH);
  } catch (error) {
    if (error.code === 'ENOENT') return { lastId: 0, items: [] };
    throw error;
  }
  if (entry.isSymbolicLink()) entry = await fs.stat(BUG_DB_PATH);
  if (!entry.isFile()) throw new Error('bugdb_not_regular_file');
  const text = await fs.readFile(BUG_DB_PATH, 'utf8');
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('bugdb_invalid_json');
  }
  if (!Array.isArray(data?.items)) throw new Error('bugdb_invalid_structure');
  const lastId = Number(data.lastId) || data.items.reduce((m, it) => Math.max(m, Number(it.id) || 0), 0);
  return { lastId, items: data.items };
}

const bugDbReady = readBugDb().then(
  (data) => { bugDb = data; },
  (error) => { console.error('bugdb.load.failed', error?.message || error); },
);

// Lesen, Validieren und Schreiben gehören zum selben Lock. GET sieht den
// neuen Bestand erst nach dem atomaren Dateitausch.
async function updateBugDb(buildNext) {
  await bugDbReady;
  await fs.mkdir(path.dirname(BUG_DB_PATH), { recursive: true });
  return updateJsonFileLocked(BUG_DB_PATH, async (write) => {
    const { next, value } = buildNext(await readBugDb());
    if (next) {
      await write(next);
      bugDb = next;
    }
    return value;
  });
}
// SKM-04: Jede Anfrage liest ihren eigenen Stand. Ein Ladefehler hinterlässt
// keinen leeren Cache, und eine reparierte Datei ist ab der nächsten Anfrage nutzbar.
async function loadMultisigItems() {
  let entry;
  try {
    entry = await fs.lstat(MULTISIG_DB_PATH);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await fs.mkdir(path.dirname(MULTISIG_DB_PATH), { recursive: true });
    return [];
  }
  // Ein vorhandener Link ohne erreichbares Ziel ist kein Erstbestand.
  if (entry.isSymbolicLink()) entry = await fs.stat(MULTISIG_DB_PATH);
  if (!entry.isFile()) throw new Error('jobs_not_regular_file');
  const bytes = await fs.readFile(MULTISIG_DB_PATH);
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    // JSON.parse kann einen Ausschnitt der Jobdatei in die Fehlermeldung aufnehmen.
    throw new Error('jobs_invalid_json');
  }
  if (!Array.isArray(data?.items)) throw new Error('jobs_invalid_structure');
  return data.items.map(j => withSanitizedCreatedBy(withSanitizedDeclines(j)));
}

// Der Mutator liest unter Dateilock und in der Schreibwarteschlange. Horizon-Aufrufe
// bleiben außerhalb. R-7/J2: Altwerte bei jedem erfolgreichen Schreiben bereinigen.
const updateMultisigDb = createMultisigJobStore({
  filePath: MULTISIG_DB_PATH,
  getItems: loadMultisigItems,
  sanitize: (j) => withSanitizedCreatedBy(withSanitizedDeclines(withSanitizedSubmitResult(j))),
  update: updateJsonFileLocked,
  prepare: () => fs.mkdir(path.dirname(MULTISIG_DB_PATH), { recursive: true }),
  log: (msg, e) => console.error(msg, e?.message || e),
}).updateJobs;

const allowedStatus = new Set(['open', 'in_progress', 'closed', 'rejected']);
const allowedPriority = new Set(['low', 'normal', 'high', 'urgent']);
const allowedCategory = new Set(['bug', 'idea', 'improve', 'other']);
const allowedPage = new Set(['start','trustlines','trustlineCompare','balance','xlmByMemo','sendPayment','investedTokens','createAccount','multisigEdit','settings','feedback','other']);
const ADMIN_SECRET = process.env.BUGTRACKER_ADMIN_SECRET || '';
const multisigStatus = new Set(['pending_signatures', 'ready_to_submit', 'submit_unclear', 'submitted_success', 'submitted_failed', 'expired', 'obsolete_seq', 'rejected']);
const multisigFinalStatus = new Set(['submitted_success', 'submitted_failed', 'expired', 'obsolete_seq', 'rejected']);

// Bugtracker admin session auth (finding A2): replaces the client-side secret
// comparison (VITE_BUGTRACKER_ADMIN_SECRET baked into the JS bundle) with a
// real server-side login that sets a session cookie. Same endpoint paths and
// JSON contracts as the PHP variant (api/admin.php) so the frontend needs no
// backend-specific branching.
// G4: Origin und Content-Type werden als Route-Middleware vor dem Handler
// geprueft (services/requestGuard.js), gleich wie in api/admin.php.
app.post('/api/admin/login', requireAllowedOrigin, requireJsonContentType, (req, res) => {
  const provided = sanitizeHeader(String(req.body?.secret || ''));
  if (!ADMIN_SECRET || !timingSafeEqualStrings(provided, ADMIN_SECRET)) {
    return res.status(401).json({ ok: false, error: 'forbidden' });
  }
  req.session.regenerate((err) => {
    if (err) return res.status(500).json({ ok: false, error: 'session_failed' });
    req.session.bugtrackerAdmin = true;
    res.json({ ok: true });
  });
});

app.get('/api/admin/check', (req, res) => {
  res.json({ authenticated: !!req.session?.bugtrackerAdmin });
});

// G4: kein Body, darum nur die Origin-Pruefung.
app.post('/api/admin/logout', requireAllowedOrigin, (req, res) => {
  req.session.destroy(() => {
    res.json({ ok: true });
  });
});

function requireAdminSession(req, res) {
  if (!req.session?.bugtrackerAdmin) {
    res.status(403).json({ ok: false, error: 'bugReport.admin.forbidden' });
    return false;
  }
  return true;
}

app.post('/api/bugreport', async (req, res) => {
  // Datenschutz: Gespeicherte Felder stehen im Abschnitt Auf dem Server dieser Anwendung gespeicherte Daten
  // (Fehlermeldungen) in frontend/src/locales/de/legal.json (Review XD-45). Wer hier Felder ergaenzt, passt den Text an.
  try {
    const { url, userAgent, language, title, subject, description, ts, appVersion, priority, category, page, reportToken, contactEmail, rejectionReason, comment } = req.body || {};
    const nowIso = new Date().toISOString();
    const clamp = (s = '') => String(s || '').slice(0, 5000);
    const emailNorm = typeof contactEmail === 'string' ? contactEmail.trim() : '';
    const emailValid = emailNorm && /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(emailNorm) ? emailNorm : null;
    // N4: a newly-submitted report is always "open", regardless of what the
    // (unauthenticated) reporter's payload claims - otherwise anyone could
    // file a report that's already "closed"/"rejected" and never show up in
    // the admin queue. Status transitions after creation go through the
    // admin-only PATCH route below.
    const normalizedStatus = 'open';
    const normalizedRejectionReason = typeof rejectionReason === 'string' ? clamp(rejectionReason) : null;
    const normalizedComment = typeof comment === 'string' ? clamp(comment).trim() : null;

    // Variant A compatibility: frontend historically sends "subject" (Betreff). Map it to "title".
    const normalizedTitle = typeof title === 'string'
      ? clamp(title).trim()
      : (typeof subject === 'string' ? clamp(subject).trim() : null);

    if (!normalizedTitle) {
      return res.status(400).json({ ok: false, error: 'bugReport.invalidPayload.title' });
    }

    // Backward compatibility: some clients send "rejection_reason" instead of "rejectionReason"
    const rejectionReasonSnake = req.body && typeof req.body.rejection_reason === 'string' ? clamp(req.body.rejection_reason) : null;
    const normalizedRejectionReasonFinal = normalizedRejectionReason ?? rejectionReasonSnake;

    const report = {
      ts: typeof ts === 'string' ? ts : nowIso,
      url: clamp(url),
      userAgent: clamp(userAgent),
      language: clamp(language),
      reportToken: typeof reportToken === 'string' ? clamp(reportToken) : null,
      title: normalizedTitle,
      comment: normalizedComment,
      description: typeof description === 'string' ? clamp(description) : null,
      rejectionReason: normalizedRejectionReasonFinal,
      appVersion: appVersion ? clamp(appVersion) : null,
      status: normalizedStatus,
      priority: allowedPriority.has(priority) ? priority : 'normal',
      category: allowedCategory.has(category) ? category : 'bug',
      page: allowedPage.has(page) ? page : 'other',
      contactEmail: emailValid,
    };
    const id = await updateBugDb((current) => {
      const id = current.lastId + 1;
      return { next: { lastId: id, items: [{ id, ...report }, ...current.items] }, value: id };
    });
    res.json({ ok: true, id });
  } catch (e) {
    console.error('bugreport.post.failed', e?.message || e);
    res.status(500).json({ ok: false, error: 'bugReport.saveFailed' });
  }
});

app.get('/api/bugreport', async (req, res) => {
  try {
    // Listing exposes contact emails/free-text reports - admin-only (was
    // unprotected before the A2 fix, since the admin UI's client-side secret
    // check was the only prior gate).
    if (!requireAdminSession(req, res)) return;

    let { limit = '20', offset = '0', status, priority, category, page, q, sort, dir } = req.query;
    await bugDbReady;
    let items = (bugDb ?? await readBugDb()).items.slice();
    if (status && allowedStatus.has(String(status))) items = items.filter((r) => r.status === status);
    if (priority && allowedPriority.has(String(priority))) items = items.filter((r) => r.priority === priority);
    if (category && allowedCategory.has(String(category))) items = items.filter((r) => r.category === category);
    if (page) {
      const pages = Array.isArray(page) ? page.map(String) : [String(page)];
      const keep = new Set(pages.filter((p) => allowedPage.has(p)));
      if (keep.size > 0) items = items.filter((r) => keep.has(String(r.page || 'other')));
    }
    if (q && String(q).trim()) {
      const needle = String(q).trim().toLowerCase();
      items = items.filter((r) => {
        const desc = String(r.description || '');
        const email = r.contactEmail || '';
        const page = r.page || '';
        const fields = [String(r.id), r.ts, r.url, r.userAgent, r.language, r.title || '', r.category, r.status, r.priority, r.appVersion || '', desc, email, page];
        return fields.some((s) => String(s || '').toLowerCase().includes(needle));
      });
    }
    if (sort) {
      const key = String(sort);
      const asc = String(dir || 'asc').toLowerCase() !== 'desc';
      const getVal = (r) => {
        switch (key) {
          case 'id': return Number(r.id) || 0;
          case 'ts': return r.ts || '';
          case 'url': return r.url || '';
          case 'language': return r.language || '';
          case 'email': return r.contactEmail || '';
          case 'userAgent': return r.userAgent || '';
          case 'description': return r.description || '';
          case 'category': return r.category || '';
          case 'status': return r.status || '';
          case 'priority': return r.priority || '';
          case 'appVersion': return r.appVersion || '';
          case 'page': return r.page || '';
          default: return '';
        }
      };
      items.sort((a, b) => {
        const va = getVal(a);
        const vb = getVal(b);
        let cmp;
        if (key === 'id') cmp = (va) - (vb);
        else if (key === 'ts') cmp = new Date(va).getTime() - new Date(vb).getTime();
        else cmp = String(va).localeCompare(String(vb));
        return asc ? cmp : -cmp;
      });
    }
    const total = items.length;
    const lim = Math.min(100, Math.max(1, parseInt(String(limit), 10) || 20));
    const off = Math.max(0, parseInt(String(offset), 10) || 0);
    const pageItems = items.slice(off, off + lim);
    res.json({ total, items: pageItems });
  } catch (e) {
    console.error('bugreport.list.failed', e?.message || e);
    res.status(500).json({ ok: false, error: 'bugReport.listFailed' });
  }
});

// G4: Origin und Content-Type vor der Admin-Pruefung (services/requestGuard.js).
app.patch('/api/bugreport/:id', requireAllowedOrigin, requireJsonContentType, async (req, res) => {
  try {
    if (!requireAdminSession(req, res)) return;
    const id = parseInt(String(req.params.id), 10);
    const { status, priority, contactEmail, rejectionReason, comment } = req.body || {};
    const failure = await updateBugDb((current) => {
      const index = current.items.findIndex((r) => r.id === id);
      if (index < 0) return { value: { status: 404, error: 'bugReport.notFound' } };
      const item = { ...current.items[index] };

      if (allowedStatus.has(status)) item.status = status;
      if (allowedPriority.has(priority)) item.priority = priority;
      if (typeof contactEmail === 'string' || contactEmail === null) item.contactEmail = contactEmail;
      if (typeof rejectionReason === 'string' || rejectionReason === null) item.rejectionReason = rejectionReason;
      if (typeof comment === 'string' || comment === null) item.comment = (typeof comment === 'string' ? comment.trim() : null);

      if (item.status === 'rejected' && !String(item.rejectionReason || '').trim()) {
        return { value: { status: 400, error: 'bugReport.rejectionReason.required' } };
      }
      const items = current.items.slice();
      items[index] = item;
      return { next: { lastId: current.lastId, items } };
    });

    if (failure) return res.status(failure.status).json({ ok: false, error: failure.error });
    res.json({ ok: true });
  } catch (e) {
    console.error('bugreport.patch.failed', e?.message || e);
    res.status(500).json({ ok: false, error: 'bugReport.saveFailed' });
  }
});

// --- Pending multisig jobs (file-backed, no secrets stored) ---
const { normalizeNetwork, networkIdForListFilter } = stellarNetworks;

// Fee-Bump-Transaktionen sind als Multisig-Job nicht vorgesehen (#15): Beim Anlegen und beim Merge
// wird ausdruecklich mit 'fee_bump_not_supported' abgelehnt, nicht nur beilaeufig als ungueltiges
// XDR. Pendant: api/multisig.php (gleicher Code, gleiche Reihenfolge).
const FEE_BUMP_CODE = 'fee_bump_not_supported';

function parseTxAndHash(txXdr, network) {
  let tx;
  try {
    const passphrase = stellarNetworks.passphraseFor(network);
    tx = StellarSdk.TransactionBuilder.fromXDR(txXdr, passphrase);
  } catch (e) {
    const err = new Error(e?.message || 'invalid_xdr');
    err.code = 'invalid_xdr';
    throw err;
  }
  if (tx instanceof StellarSdk.FeeBumpTransaction) {
    const err = new Error(FEE_BUMP_CODE);
    err.code = FEE_BUMP_CODE;
    throw err;
  }
  try {
    // Buffer.from: ab stellar-sdk v17 liefert hash() ein Uint8Array, dessen toString('hex') kein Hex ist.
    const hashHex = Buffer.from(tx.hash()).toString('hex');
    return { tx, hashHex };
  } catch (e) {
    const err = new Error(e?.message || 'invalid_xdr');
    err.code = 'invalid_xdr';
    throw err;
  }
}

// Antwort fuer einen Fehler aus parseTxAndHash: Fee-Bump mit eigenem Code, sonst invalid_xdr.
function parseErrorBody(e) {
  if (e?.code === FEE_BUMP_CODE) return { ok: false, error: FEE_BUMP_CODE };
  return { ok: false, error: 'invalid_xdr', detail: e?.message || 'invalid_xdr' };
}

function newJobId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 10)}`;
}

// Per-job access token (B3): required to view a job's full XDR or merge a signature
// into it. Sent/checked via the x-job-token header, never via the URL, so it never
// ends up in browser history or server access logs.
function newAccessToken() {
  return crypto.randomBytes(32).toString('base64url');
}

// SGB-2: Brauchbar ist nur ein String aus 1 bis 128 Zeichen [A-Za-z0-9_-], gleich in api/multisig.php
// (isUsableJobToken). Erzeugt werden 43 Zeichen base64url; das Frontend verlangt zusaetzlich mindestens 32.
// Kein String() mehr: aus ['tok-a'] wurde 'tok-a', aus {} '[object Object]', und ein solcher Header galt.
const JOB_TOKEN_RE = /^[A-Za-z0-9_-]{1,128}$/;
function isUsableJobToken(value) {
  return typeof value === 'string' && JOB_TOKEN_RE.test(value);
}

function hasValidJobToken(job, req) {
  const expected = job?.accessToken;
  if (!isUsableJobToken(expected)) return false;
  const raw = req.headers['x-job-token'];
  if (typeof raw !== 'string') return false;
  // Rand nur Leerzeichen und Tab (HTTP-OWS), wie PHP. sanitizeHeader (JS-trim) entfernte auch NBSP und FF.
  // SGC-18: linear (trimSpaceTab) statt /^[ \t]+|[ \t]+$/g, und vor dem Vergleich dieselbe Formregel wie fuer das
  // gespeicherte Token (Laenge 1 bis 128), gleich in api/multisig.php.
  const provided = trimSpaceTab(raw);
  if (!isUsableJobToken(provided)) return false;
  return timingSafeEqualStrings(provided, expected);
}

// R1: Ohne Timeout haelt ein haengendes Horizon den Job-Lock (Ablehnen, Loeschen, Merge)
// und die Anfrage beliebig lange. Nach HORIZON_LOAD_TIMEOUT_MS gilt die Abfrage als
// fehlgeschlagen (horizon_timeout). Die Antwort des SDK danach wird verworfen.
const HORIZON_LOAD_TIMEOUT_MS = Number(process.env.HORIZON_LOAD_TIMEOUT_MS) > 0 ? Number(process.env.HORIZON_LOAD_TIMEOUT_MS) : 10_000;

// B3-1: Speichern scheiterte, nachdem schon an Horizon gesendet wurde (Anlegen, Merge).
const SAVE_FAILED_AFTER_SUBMIT = 'multisig.jobs.save_failed_after_submit';

// SFR-11: timeoutMs kleiner als HORIZON_LOAD_TIMEOUT_MS nur in der Liste (Rest des Zeitbudgets).
// SFX-12: Kontoabfragen (Liste, Detail, Token, Merge, Ablehnen, Loeschen, Anlegen) ueber horizonReadServerForNet:
// Der Transport bricht nach timeoutMs tatsaechlich ab und folgt keiner Weiterleitung (wie PHP).
// Review SGG-2: rohe Kontodaten (GET /accounts/{id}) ueber den CallBuilder, nicht loadAccount/AccountResponse. Das SDK
// normalisiert die Sequence dort ueber BigNumber (0x64, 1e2 und 0100 werden 100) und wirft bei einer Zahl oder bei
// Text schon beim Erzeugen. Gleicher Transport (Frist, keine Weiterleitung), 404 wie bisher NotFoundError. Gleich wie
// fetchAccountSigners in api/multisig.php (Rohwert aus dem JSON).
async function loadAccount(net, accountId, timeoutMs = HORIZON_LOAD_TIMEOUT_MS) {
  const server = horizonReadServerForNet(net, timeoutMs);
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('horizon_timeout'), { code: 'horizon_timeout' })), timeoutMs);
  });
  const load = server.accounts().accountId(accountId).call();
  load.catch(() => {}); // kein unbehandeltes Rejection, falls der Timeout zuerst kommt
  try {
    return await Promise.race([load, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// R2: Horizon antwortet 404 = das Konto gibt es nicht, also ist niemand dessen Signer (403).
// Jeder andere Fehler (Netz, Timeout, 5xx) sagt nichts ueber die Signer: 503 horizon_unavailable.
function isAccountNotFound(err) {
  // Review SGH-4: auch NotFoundError des SDK mit beliebigem Antwortkoerper (services/horizonTransport.js).
  return isHorizonNotFound(err);
}
function sendSignerLookupFailed(res, err) {
  if (isAccountNotFound(err)) return res.status(403).json({ ok: false, error: 'forbidden' });
  return res.status(503).json({ ok: false, error: 'horizon_unavailable' });
}

function extractSignerMeta(account) {
  const signers = Array.isArray(account?.signers) ? account.signers : [];
  const thresholds = account?.thresholds || {};
  return {
    // Mit Signer-Typ aus Horizon (ADR 0012, Plan 8.2 Teilschritt 5): wird im Job gespeichert.
    signers: normalizeHorizonSigners({ signers }),
    thresholds: {
      low: Number(thresholds.low_threshold ?? 0),
      med: Number(thresholds.med_threshold ?? 0),
      high: Number(thresholds.high_threshold ?? 0),
    },
    // G5 stage 1: the account's current live sequence number, used by
    // computeMultisigLifecycleStatus() to detect a job whose baked-in
    // sequence has already been consumed by another transaction.
    // Review SGG-2: Rohwert aus dem JSON (fehlt das Feld: null); geprueft wird er erst mit parseAccountSequence.
    sequence: account && Object.prototype.hasOwnProperty.call(account, 'sequence') ? account.sequence : null,
  };
}

function horizonServerForNet(net) {
  return new StellarSdk.Horizon.Server(stellarNetworks.horizonUrlFor(net));
}

// SFX-12: Lese-Abfragen (Konto, Transaktion, GET /) mit harter Transportgrenze timeoutMs und ohne Weiterleitungen
// (services/horizonTransport.js). Senden nutzt weiter horizonServerForNet.
function horizonReadServerForNet(net, timeoutMs) {
  return boundedHorizonServer(stellarNetworks.horizonUrlFor(net), timeoutMs);
}

// Node equivalent of api/multisig.php's fetchAccountSignersCached() - a
// persistent process can just hold this in memory (no file-backed cache
// needed, unlike PHP's per-request CGI model). Same TTL rationale: listing
// or merging several jobs of the same account within a short window should
// not each trigger their own Horizon round-trip. G5 stage 1: this is now
// called from the merge route's normal (non-heal) path too, not just when
// job.signers is empty, because the lifecycle check needs the account's live
// sequence number regardless of whether the stored signer snapshot is
// already populated.
// SFR-11: Mit options.budget (nur die Liste) startet ein Abruf nur bei freiem Zeitbudget und endet spaetestens mit ihm.
// Ist es erschoepft, kommt dasselbe Ergebnis wie bei nicht erreichbarem Horizon (ok false, nie gecacht) mit
// budgetExhausted: Es gilt der gespeicherte Stand. Gleich wie fetchAccountSignersCached in api/multisig.php.
// SFY-13: Ladefunktion in services/accountMetaFetch.js (Budgetabgleich vor jeder Auswertung, auch eines 404).
const fetchAccountMetaCached = createSignerCache(createAccountMetaFetch({
  loadAccount, extractSignerMeta, isAccountNotFound, defaultTimeoutMs: HORIZON_LOAD_TIMEOUT_MS,
}));

// Gespeichertes XDR eines Jobs fuer Lesen, Klaerung und Ablehnen. Liest wie parseTx in api/multisig.php auch
// einen Fee-Bump (Altjob von vor #15); Anlegen und Merge nehmen keinen an (parseTxAndHash). Nicht lesbar: null.
function parseJobTx(job) {
  try {
    const passphrase = stellarNetworks.passphraseFor(job.network);
    return StellarSdk.TransactionBuilder.fromXDR(job.txXdrCurrent || job.txXdrOriginal || '', passphrase);
  } catch {
    return null;
  }
}

// Operationen fuer das noetige Gewicht. Ein Fee-Bump zaehlt ohne Operationen (strenges Mindestgewicht
// max(low, med, 1)), wie requiredWeightForOperations in api/txSignatures.php. Das SDK gaebe bei einem
// Fee-Bump sonst die inneren Operationen heraus, PHP nicht.
function jobTxOperations(tx) {
  return tx instanceof StellarSdk.FeeBumpTransaction ? [] : tx.operations;
}

// Lesen eines Jobs (Liste, Detail, Ablehnen, Loeschen): Neuberechnung ohne Speichern, gleich wie
// summarizeJob in api/multisig.php (F-11 / F-8). Offene Jobs mit antwortendem Horizon: Signer,
// Schwellen und requiredWeight live, collected aus verifyCollected gegen diese Signer, Status aus
// Lebenszyklus bzw. Gewicht. Antwortet Horizon nicht, gilt der gespeicherte Stand (Signer, Schwellen,
// requiredWeight), der Status wird daraus berechnet. Endzustaende: keine Abfrage, Status bleibt.
// submit_unclear (F-2): Signer und Gewicht live wie bei offenen Jobs, der Status bleibt; aendern darf
// ihn nur die Klaerung (resolveUnclearJobs). Gespeicherte collectedSigners nur bei nicht lesbarem XDR.
// Dauerhaft aendern nur Anlegen, Merge, Ablehnen, Loeschen und die Klaerung (ueber updateMultisigDb()).
function recomputeJobState(job, tx, liveMeta, nowUnix) {
  const isFinal = multisigFinalStatus.has(job.status);
  const signers = liveMeta ? (liveMeta.signers || []) : (Array.isArray(job.signers) ? job.signers : []);
  let requiredWeight;
  if (liveMeta && tx) {
    requiredWeight = requiredWeightForOperations(jobTxOperations(tx), liveMeta.thresholds);
  } else if (job.requiredWeight !== undefined && job.requiredWeight !== null) {
    requiredWeight = Number(job.requiredWeight);
  } else {
    requiredWeight = tx ? requiredWeightForOperations(jobTxOperations(tx), job.thresholds || {}) : Number(job.thresholds?.med || 0);
  }
  const collectedSigners = tx ? verifyCollected(tx, signers) : (Array.isArray(job.collectedSigners) ? job.collectedSigners : []);
  const collectedWeight = collectedSigners.reduce((acc, s) => acc + Number(s.weight || 0), 0);
  // ADR 0013: fremde op.source-Konten aus dem XDR (auch fuer Altjobs ohne gespeichertes Feld).
  const foreignOpSources = tx ? foreignOpSourcesOf(tx, job.accountId) : (Array.isArray(job.foreignOpSources) ? job.foreignOpSources : []);
  const out = { ...job, signers, requiredWeight, collectedSigners, collectedWeight, foreignOpSources };
  if (liveMeta) out.thresholds = liveMeta.thresholds;
  if (!isFinal && job.status !== SUBMIT_UNCLEAR_STATUS) {
    // Sequenz von accountId genuegt: K1 erzwingt beim Anlegen und Merge, dass die Tx-Quelle
    // (Basiskonto) gleich accountId ist. Altjobs von vor K1 nehmen keine Signatur mehr an und laufen ab.
    const accountSequence = liveMeta ? liveMeta.sequence : null;
    const lifecycleStatus = tx ? computeMultisigLifecycleStatus(tx, accountSequence, nowUnix) : null;
    out.status = lifecycleStatus || ((requiredWeight > 0 && collectedWeight >= requiredWeight) ? 'ready_to_submit' : 'pending_signatures');
  }
  return out;
}

// Name historisch (G5): berechnet inzwischen den ganzen Lesestand neu, siehe recomputeJobState.
// SFR-11: budget nur in der Liste. Dann traegt jeder Job liveCheckIncomplete (nur in der Antwort): Signer und Sequence
// eines offenen Jobs kamen nicht live (Budget erschoepft oder Horizon-Fehler), es gilt der gespeicherte Stand. Die
// Abrufe laufen parallel (PHP nacheinander), jeder mit dem Rest des Budgets als Frist.
async function annotateJobsLifecycleStatus(items, budget = null) {
  const nowUnix = Math.floor(Date.now() / 1000);
  const liveKeys = new Set();
  for (const j of items) {
    if (!multisigFinalStatus.has(j.status)) liveKeys.add(`${j.network}::${j.accountId}`);
  }
  const metaByKey = new Map();
  await Promise.all(Array.from(liveKeys).map(async (key) => {
    const sep = key.indexOf('::');
    const net = key.slice(0, sep);
    const accountId = key.slice(sep + 2);
    metaByKey.set(key, await fetchAccountMetaCached(net, accountId, { budget }));
  }));
  return items.map((j) => {
    const meta = multisigFinalStatus.has(j.status) ? null : metaByKey.get(`${j.network}::${j.accountId}`);
    const out = recomputeJobState(j, parseJobTx(j), meta && meta.ok ? meta : null, nowUnix);
    if (budget) out.liveCheckIncomplete = !!meta && !meta.ok && !meta.notFound;
    return out;
  });
}

// SFX-13: Nach allen Horizon-Abrufen der Liste (Signer und Klaerung) mit einem gemeinsamen Zeitpunkt nachziehen, vor
// Statusfilter und Ausgabe: Ein offener Job (pending_signatures, ready_to_submit), dessen maxTime inzwischen vorbei
// ist, wird expired, auch bei ungepruefter Sequence (gleiche Regel wie computeMultisigLifecycleStatus). Sonst kann ein
// waehrend des Abrufs abgelaufener Job noch als wartend erscheinen (Node nahm die Zeit vor dem parallelen Laden).
// Endzustaende (auch Ergebnisse der Klaerung), submit_unclear und obsolete_seq bleiben, ledgerCheckPending und
// liveCheckIncomplete bleiben stehen, gespeichert wird nichts. Gleich wie skm_apply_list_time_states in api/multisig.php.
const LIST_OPEN_STATUSES = new Set(['pending_signatures', 'ready_to_submit']);
function applyListTimeStates(items, nowUnix) {
  return items.map((j) => {
    if (!LIST_OPEN_STATUSES.has(j.status)) return j;
    const tx = parseJobTx(j);
    return computeMultisigLifecycleStatus(tx, null, nowUnix) === 'expired' ? { ...j, status: 'expired' } : j;
  });
}

// K1: Signer und Gewichte eines Jobs kommen aus accountId, das Netz prueft die
// Signaturen aber gegen die Quelle der Transaktion. Beide muessen uebereinstimmen.
// Gleicher Wortlaut wie in api/multisig.php.
const ACCOUNT_MISMATCH_BODY = { ok: false, error: 'account_mismatch', detail: 'Transaction source does not match accountId.' };

// F-2: Sende-Timeout wie PHP (curl 20 s). Ohne ihn wartet das SDK bis zu 60 s und haelt so lange den
// Job-Lock. Nach dem Timeout gilt das Ergebnis als unklar (submit_unclear), die Antwort danach wird
// verworfen. Optional per HORIZON_SUBMIT_TIMEOUT_MS (Tests).
const HORIZON_SUBMIT_TIMEOUT_MS = Number(process.env.HORIZON_SUBMIT_TIMEOUT_MS) > 0 ? Number(process.env.HORIZON_SUBMIT_TIMEOUT_MS) : 20_000;

async function submitTx(tx, network) {
  const horizon = horizonServerForNet(network);
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('submit_timeout'), { code: 'submit_timeout' })), HORIZON_SUBMIT_TIMEOUT_MS);
  });
  // R-5: ohne SEP-29-Pruefung des SDK, wie PHP. Sonst laedt das SDK vor dem POST die Zielkonten; verlangt eines
  // ein Memo oder scheitert das Laden, wirft es ohne HTTP-Status, und der Job wuerde submit_unclear, obwohl
  // nichts gesendet wurde. SEP-29 ist eine Pruefung fuer Wallets beim Bauen, nicht fuer das Einreichen
  // einer schon von allen Signern bestaetigten Transaktion.
  // Buendel 2: Das POST macht services/horizonSubmit.js selbst (gleiche URL und Form wie das SDK) und liest
  // result_xdr nicht. Das SDK dekodiert es und wirft bei kaputtem result_xdr ohne HTTP-Antwort; der Job wurde
  // dann submit_unclear, obwohl Horizon mit Hash geantwortet hat. PHP wertet 2xx mit Hash als Erfolg.
  const submit = horizonSubmit.postTransaction(horizon, tx);
  submit.catch(() => {}); // kein unbehandeltes Rejection, falls der Timeout zuerst kommt
  try {
    return await Promise.race([submit, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Senden eines Jobs mit Einordnung des Ergebnisses (F-2), gleich wie in api/multisig.php:
// Erfolg mit passendem Hash -> submitted_success; keine Antwort, Timeout, 408, 429, >= 500 ohne Fehlernachweis
// oder 2xx ohne passenden Hash -> submit_unclear; sonst Ablehnung (submitted_failed, beim Merge tx_bad_seq und
// tx_too_late als obsolete_seq/expired). submittedResult immer im F-3-Format.
async function submitJobTx(tx, network, { mapLifecycleCodes }) {
  const expectedHash = Buffer.from(tx.hash()).toString('hex');
  let result;
  try {
    result = await submitTx(tx, network);
  } catch (submitErr) {
    if (isUnclearSubmitError(submitErr)) {
      return { status: SUBMIT_UNCLEAR_STATUS, submittedResult: submitErrorResult(submitErr) };
    }
    // G5 stage 1 (nur Merge): a submission that fails specifically because the sequence/timebound
    // died between our pre-merge check and Horizon's authoritative processing must not be reported
    // as a generic submitted_failed - safety net for that TOCTOU gap (the account sequence used
    // there can be up to 30s cached).
    const resultCode = submitErr?.response?.data?.extras?.result_codes?.transaction;
    const mapped = mapLifecycleCodes ? mapSubmitResultCodeToLifecycleStatus(resultCode) : null;
    // F-3: nur Fehlertext und result_codes, nie envelope_xdr/result_xdr (die Liste ist ohne Token lesbar).
    return { status: mapped || 'submitted_failed', submittedResult: submitErrorResult(submitErr) };
  }
  if (isUnclearSubmitSuccess(result, expectedHash)) {
    return { status: SUBMIT_UNCLEAR_STATUS, submittedResult: submitErrorResult(new Error('submit_unclear')) };
  }
  return { status: 'submitted_success', submittedResult: submitSuccessResult({ ...result, hash: expectedHash }) };
}

// R-3: Ergebnis eines Sendens nach dem Write-ahead schreiben (Anlegen, Merge), unter dem Job-Lock des
// Aufrufers. Nur wenn der Job noch submit_unclear ist; hat die Klaerung ihn inzwischen entschieden, bleibt
// das (Ledger-Daten gehen vor). Scheitert das Speichern, bleibt im Speicher wie in der Datei der
// Write-ahead-Stand (submit_unclear): 500 save_failed_after_submit, die Klaerung uebernimmt.
async function applySubmitOutcome(jobId, sent) {
  const saved = await updateMultisigDb((items) => {
    const current = items.find((j) => j.id === jobId);
    if (!current || current.status !== SUBMIT_UNCLEAR_STATUS) return { value: { job: current } };
    const updated = { ...current, status: sent.status, submittedAt: new Date().toISOString(), submittedResult: sent.submittedResult };
    return { items: items.map((j) => (j.id === jobId ? updated : j)), value: { job: updated } };
  });
  if (!saved.ok) return { error: SAVE_FAILED_AFTER_SUBMIT };
  return saved.value;
}

// F-2: Abruf GET /transactions/{hash} fuer die Klaerung. 404 = nicht im Ledger, alles andere ohne
// Datensatz (Netz, Timeout, 5xx) = Fehler, der Job bleibt dann unklar. Der Datensatz zaehlt nur zum
// abgefragten Hash (auch als innerer Hash eines Fee-Bumps), siehe transactionLookupFromRecord (ADR 0014).
async function lookupJobTransaction(network, hash, timeoutMs = HORIZON_LOAD_TIMEOUT_MS) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('horizon_timeout'), { code: 'horizon_timeout' })), timeoutMs);
  });
  const call = horizonReadServerForNet(network, timeoutMs).transactions().transaction(hash).call();
  call.catch(() => {});
  try {
    const rec = await Promise.race([call, timeout]);
    // Das SDK legt das Ledger als ledger_attr ab (ledger wird zur Link-Funktion).
    return transactionLookupFromRecord(rec, hash);
  } catch (err) {
    if (isAccountNotFound(err)) return { kind: 'not_found' };
    return { kind: 'error' };
  } finally {
    clearTimeout(timer);
  }
}

// R-1: Ledger-Zeit von Horizon (GET /, history_latest_ledger_closed_at) als Unix-Sekunden, null bei
// Fehler, Timeout oder fehlendem Feld. Nur nach einem 404 in der Klaerung abgefragt.
async function fetchLedgerClosedAt(network, timeoutMs = HORIZON_LOAD_TIMEOUT_MS) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('horizon_timeout'), { code: 'horizon_timeout' })), timeoutMs);
  });
  const call = horizonReadServerForNet(network, timeoutMs).root();
  call.catch(() => {});
  try {
    const root = await Promise.race([call, timeout]);
    return parseLedgerClosedAt(root?.history_latest_ledger_closed_at);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// F-2: Klaerung offener submit_unclear-Jobs beim Lesen (Liste, Detail). Nur mit Live-Kontodaten und
// nur, wenn das Ergebnis feststehen kann (Sequence der Tx-Quelle verbraucht oder maxTime laut Serveruhr
// vorbei), hoechstens SUBMIT_UNCLEAR_MAX_RESOLVES_PER_REQUEST Abfragen je Anfrage. Gefunden ist sofort
// endgueltig, ein 404 erst, wenn Horizon einen Ledger mehr als 60 s nach maxTime meldet (R-1, Ledger-Zeit aus GET /,
// einmal je Netz und Anfrage, nur nach einem 404; siehe unclearOutcome). Gespeichert wird
// unter dem Job-Lock und nur, wenn der Job dort noch submit_unclear ist. Scheitert das Speichern,
// bleibt der Job unklar (auch in der Antwort). Gleich wie resolveUnclearJobs in api/multisig.php.
//
// ADR 0014: Dieselbe Klaerung prueft auch Jobs, die ausserhalb von SKM gesendet worden sein koennen: gespeichert
// offen oder in einem Endzustand, den SKM ohne Blick ins Ledger setzt (isExternalCheckCandidate), mit laut
// Live-Daten verbrauchter Sequence. Gemeinsames Budget, Reihenfolge nach compareResolvePriority. Ergebnis aus
// externalOutcome, gespeichert unter dem Job-Lock nur, wenn der Job dort noch denselben Status hat wie beim
// Lesen und noch Kandidat ist. Jede gespeicherte Klaerung (auch submit_unclear) setzt ledgerCheckedAt: Der Job
// ist im Ledger geprueft und wird danach nie wieder abgefragt. Gesendet wird nie.
// ES-11: Konto, dessen Sequence die Job-Transaktion verbraucht, also das Basiskonto der Tx-Quelle. Seit K1 gleich
// accountId; bei Altjobs von vor K1 ein anderes Konto. Gleich wie skm_sequence_account_of in api/multisig.php.
function sequenceAccountOf(job, tx) {
  return (tx && txSourceBaseAccount(tx)) || job.accountId;
}

// Sequence laut Live-Kontodaten verbraucht: true/false, null = unbekannt (Horizon-Fehler, Timeout, unlesbare
// Konto-Sequence nach Review SGF-1, isSequenceConsumed). Kennt Horizon das
// Konto nicht (404, z. B. nach einem accountMerge), kann die Transaktion nicht mehr ins Ledger, die Sequence gilt als
// verbraucht (ES-4). Gleich wie skm_sequence_consumed_from_meta in api/multisig.php.
function sequenceConsumedFromMeta(tx, meta) {
  if (!meta) return null;
  if (meta.ok) return isSequenceConsumed(tx.sequence, meta.sequence);
  return meta.notFound ? true : null;
}

// ADR 0014: Gespeicherter Job ist Kandidat der Klaerung und seine Sequence laut Live-Daten verbraucht (consumed aus
// sequenceConsumedFromMeta). Unbekannt (null) zaehlt als verbraucht: Im Zweifel nicht loeschen und nicht zum Neuanlegen
// auffordern (ES-8). Fee-Bump-Altjobs (keine eigene Sequence) nie. Gleich wie skm_ledger_check_pending in api/multisig.php.
function isLedgerCheckPending(storedJob, tx, consumed) {
  return isExternalCheckCandidate(storedJob) && !!tx && !(tx instanceof StellarSdk.FeeBumpTransaction)
    && consumed !== false;
}

// SFR-11: Mit budget (nur die Liste) startet jeder Horizon-Abruf der Klaerung (Kontodaten, Transaktion, Ledger-Zeit)
// nur bei freiem Zeitbudget und endet spaetestens mit ihm. Fehlt einem Kandidaten deshalb oder wegen eines
// Horizon-Fehlers eine noetige Abfrage, bleibt er wie gespeichert (unklar bzw. ledgerCheckPending) und traegt
// liveCheckIncomplete. Die Grenze von SUBMIT_UNCLEAR_MAX_RESOLVES_PER_REQUEST setzt das Feld nicht (ES-8 zeigt sie).
// Gleich wie resolveUnclearJobs in api/multisig.php.
async function resolveUnclearJobs(items, storedItems, budget = null) {
  const nowUnix = Math.floor(Date.now() / 1000);
  const storedById = new Map(storedItems.map((x) => [x.id, x]));
  const loadTimeout = () => (budget ? budget.callTimeout(HORIZON_LOAD_TIMEOUT_MS) : HORIZON_LOAD_TIMEOUT_MS);
  // R-1: Ledger-Zeit hoechstens einmal je Netz und Anfrage (Promise, damit auch ein Fehler gemerkt bleibt).
  const ledgerClosedAtByNet = new Map();
  const ledgerClosedAt = (net) => {
    if (!ledgerClosedAtByNet.has(net)) {
      const timeoutMs = loadTimeout();
      // SFX-12: eine Antwort nach Ablauf des Budgets gilt als Fehler (null).
      ledgerClosedAtByNet.set(net, timeoutMs === null
        ? Promise.resolve(null)
        : fetchLedgerClosedAt(net, timeoutMs).then((at) => (budget && !budget.allowsResult() ? null : at)));
    }
    return ledgerClosedAtByNet.get(net);
  };
  const candidates = [];
  items.forEach((j, index) => {
    let readStatus;
    if (j.status === SUBMIT_UNCLEAR_STATUS) {
      readStatus = SUBMIT_UNCLEAR_STATUS;
    } else {
      // Der gespeicherte Status zaehlt, nicht der neu berechnete (ein offener Job zeigt beim Lesen schon obsolete_seq).
      const stored = storedById.get(j.id);
      if (!isExternalCheckCandidate(stored)) return;
      readStatus = stored.status;
    }
    const tx = parseJobTx(j);
    // Fee-Bump (Altjob): keine eigene Sequence und kein Zeitfenster, bleibt wie er ist (wie in api/multisig.php).
    if (!tx || tx instanceof StellarSdk.FeeBumpTransaction) return;
    candidates.push({
      index, job: j, tx, readStatus, unclear: readStatus === SUBMIT_UNCLEAR_STATUS, maxTimeUnix: extractMaxTimeUnix(tx),
      // ES-2: mindestens eine gueltige gesammelte Signatur eines Signers des Job-Kontos (verifyCollected beim Lesen).
      signed: Number(j.collectedWeight || 0) > 0,
    });
  });
  candidates.sort((a, b) => compareResolvePriority(a, b, nowUnix));

  let lookupsLeft = SUBMIT_UNCLEAR_MAX_RESOLVES_PER_REQUEST;
  const resolved = new Map();
  // SFR-11: Kandidaten, denen eine noetige Horizon-Abfrage fehlte.
  const incomplete = new Set();
  // ES-8: Kandidaten (nicht submit_unclear) mit verbrauchter oder unbekannter Sequence, die diese Anfrage nicht klaert.
  const pending = new Set();
  for (const c of candidates) {
    const j = c.job;
    // Kontodaten auch nach erschoepftem Budget (gecacht 30 s), damit ledgerCheckPending fuer jeden Kandidaten stimmt.
    // ES-11: Sequence der Tx-Quelle (bei Altjobs von vor K1 nicht accountId).
    const meta = await fetchAccountMetaCached(j.network, sequenceAccountOf(j, c.tx), { budget });
    const sequenceConsumed = sequenceConsumedFromMeta(c.tx, meta);
    if (!c.unclear && sequenceConsumed !== false) pending.add(c.index);
    // Horizon-Fehler oder Zeitbudget erschoepft: diesmal nicht klaeren.
    if (sequenceConsumed === null) {
      incomplete.add(c.index);
      continue;
    }
    let outcome;
    if (!c.unclear && !sequenceConsumed) {
      // ES-9: Endzustand mit freier Sequence. Erst nach maxTime plus Marge laut Serveruhr nach der Ledger-Zeit fragen
      // (keine Abfrage der Transaktion, kein Budget); entscheidet die Ledger-Zeit (R-1), bleibt der Status. Review
      // SGE-6: ein gespeichert offener Job wird dann expired (externalUnconsumedOutcome).
      if (!isPastMaxTimeByClock(c.maxTimeUnix, nowUnix) || !externalUnconsumedOutcome(c.readStatus, true)) continue;
      const closedAt = await ledgerClosedAt(j.network);
      if (closedAt === null) incomplete.add(c.index);
      outcome = externalUnconsumedOutcome(c.readStatus, isLedgerPastMaxTime(c.maxTimeUnix, closedAt));
    } else {
      if (c.unclear && !isUnclearResolveDue({ sequenceConsumed, maxTimeUnix: c.maxTimeUnix, nowUnix })) continue;
      if (lookupsLeft <= 0) continue;
      const timeoutMs = loadTimeout();
      if (timeoutMs === null) {
        incomplete.add(c.index);
        continue;
      }
      lookupsLeft -= 1;
      let lookup = await lookupJobTransaction(j.network, j.txHash, timeoutMs);
      // SFX-12: eine Antwort nach Ablauf des Budgets gilt als Fehler, wird also nicht uebernommen.
      if (budget && !budget.allowsResult()) lookup = { kind: 'error' };
      if (lookup.kind === 'error') incomplete.add(c.index);
      // Ein 404 ist nur endgueltig, wenn Horizon einen Ledger mehr als 60 s nach maxTime meldet (R-1, nicht die Serveruhr).
      const closedAt = lookup.kind === 'not_found' ? await ledgerClosedAt(j.network) : null;
      if (lookup.kind === 'not_found' && closedAt === null) incomplete.add(c.index);
      const ledgerPast = lookup.kind === 'not_found' && isLedgerPastMaxTime(c.maxTimeUnix, closedAt);
      outcome = c.unclear ? unclearOutcome(lookup, sequenceConsumed, ledgerPast) : externalOutcome(lookup, ledgerPast, c.readStatus);
    }
    if (!outcome) continue;
    const saved = await withMultisigJobLock(j.id, async () => {
      const result = await updateMultisigDb((stored) => {
        const current = stored.find((x) => x.id === j.id);
        // Geloescht oder inzwischen geaendert (Merge, Ablehnen, Waechter, Senden): nichts speichern.
        if (!current || current.status !== c.readStatus) return {};
        if (!c.unclear && !isExternalCheckCandidate(current)) return {};
        const at = new Date().toISOString();
        const updated = c.unclear
          ? { ...current, status: outcome.status, resolvedAt: at, ledgerCheckedAt: at, ...(outcome.submittedResult ? { submittedResult: outcome.submittedResult } : {}) }
          : { ...current, ...outcome, ledgerCheckedAt: at };
        return { items: stored.map((x) => (x.id === j.id ? updated : x)), value: updated };
      });
      return result.ok ? (result.value || null) : null;
    });
    if (!saved) continue;
    pending.delete(c.index);
    // Live im Ledger geklaert; gespeicherte Signer spielen fuer den Endzustand keine Rolle mehr.
    incomplete.delete(c.index);
    resolved.set(c.index, c.unclear
      ? { ...j, status: saved.status, submittedResult: saved.submittedResult, resolvedAt: saved.resolvedAt, ledgerCheckedAt: saved.ledgerCheckedAt }
      : {
        ...j,
        status: saved.status,
        submittedResult: saved.submittedResult,
        submittedAt: saved.submittedAt,
        submittedExternally: saved.submittedExternally,
        ledgerCheckedAt: saved.ledgerCheckedAt,
      });
  }
  // ES-8: ledgerCheckPending nur in der Antwort, nie gespeichert. Gleich wie api/multisig.php.
  return items.map((j, i) => {
    const out = { ...(resolved.get(i) || j), ledgerCheckPending: pending.has(i) };
    if (budget) out.liveCheckIncomplete = (out.liveCheckIncomplete === true && !resolved.has(i)) || incomplete.has(i);
    return out;
  });
}

app.post('/api/multisig/jobs', async (req, res) => {
  // B3-1: wurde schon an Horizon gesendet, bevor das Speichern scheitert, kommt ein eigener
  // Code (die Transaktion kann im Netz sein). Gleicher Code wie PHP.
  let submitAttempted = false;
  try {
    const { network, accountId, txXdr, createdBy } = req.body || {};
    // Nur ein String ist ein Netz: Array, Zahl, Objekt ergeben 400 invalid_network (wie PHP, nie 200/500).
    const net = normalizeNetwork(typeof network === 'string' ? network : null);
    if (!net) return res.status(400).json({ ok: false, error: 'invalid_network' });
    if (typeof accountId !== 'string' || !isClassicAccount(asciiTrim(accountId))) {
      return res.status(400).json({ ok: false, error: 'invalid_account' });
    }
    if (!txXdr || typeof txXdr !== 'string') return res.status(400).json({ ok: false, error: 'invalid_xdr' });
    let parsed;
    try {
      parsed = parseTxAndHash(txXdr, net);
    } catch (e) {
      return res.status(400).json(parseErrorBody(e));
    }
    if (txSourceBaseAccount(parsed.tx) !== asciiTrim(accountId)) {
      return res.status(400).json(ACCOUNT_MISMATCH_BODY);
    }

    // G5 stage 2: reject a timebound longer than the app's own cap before any
    // Horizon work - clientside multisigTimeoutSeconds is clamped to the same
    // value, but that's trivially bypassable via a direct POST.
    const maxTimeUnix = extractMaxTimeUnix(parsed.tx);
    if (!isMultisigTimeboundWithinCap(maxTimeUnix, Math.floor(Date.now() / 1000))) {
      return res.status(400).json({ ok: false, error: 'timebound_too_long', maxAllowedSeconds: MULTISIG_JOB_MAX_TIMEBOUND_SECONDS });
    }

    // F-8: Ohne Signer-Daten kein Job (wie api/multisig.php). Frueher entstand bei einem
    // Horizon-Ausfall ein Job mit leeren Signern und noetigem Gewicht 1.
    const signerMeta = await fetchAccountMetaCached(net, asciiTrim(accountId));
    if (!signerMeta.ok) {
      return signerMeta.notFound
        ? res.status(400).json({ ok: false, error: 'account_not_found' })
        : res.status(503).json({ ok: false, error: 'horizon_unavailable' });
    }
    // ADR 0014 (ES-1): Eine Transaktion mit verbrauchter Sequence oder abgelaufener maxTime kann nie mehr ins Ledger.
    // Kein Job: sonst liesse sich eine alte, schon ausgefuehrte Transaktion eines fremden Kontos als Job anlegen, die
    // Klaerung zeigte sie als "ausserhalb von SKM gesendet" und belegte das Budget. Gleich wie api/multisig.php.
    const deadStatus = computeMultisigLifecycleStatus(parsed.tx, signerMeta.sequence, Math.floor(Date.now() / 1000));
    if (deadStatus) return res.status(409).json({ ok: false, error: 'tx_not_viable', status: deadStatus });
    // Review SGG-1: Ohne verwertbare Konto-Sequence ist offen, ob die Transaktion noch ausfuehrbar ist; sicher abgelaufen
    // entscheidet schon oben. Kein Job, kein Senden (wie bei nicht erreichbarem Horizon). Gleich wie api/multisig.php.
    if (parseAccountSequence(signerMeta.sequence) === null) return res.status(503).json({ ok: false, error: 'horizon_unavailable' });
    const requiredWeight = requiredWeightForOperations(parsed.tx.operations, signerMeta.thresholds);
    const signers = signerMeta.signers || [];
    const collectedSigners = signers.length ? verifyCollected(parsed.tx, signers) : [];
    const collectedWeight = collectedSigners.reduce((acc, s) => acc + Number(s.weight || 0), 0);
    const nowIso = new Date().toISOString();
    // ADR 0013: Gewicht und Signer fremder op.source-Konten prueft das Backend nicht. Ein solcher Job
    // wird nie automatisch gesendet, auch wenn das Gewicht des Job-Kontos erreicht ist (sonst tx_bad_auth).
    const foreignOpSources = foreignOpSourcesOf(parsed.tx, asciiTrim(accountId));
    const shouldSubmit = collectedWeight >= requiredWeight && requiredWeight > 0 && foreignOpSources.length === 0;
    const job = {
      id: newJobId(),
      accessToken: newAccessToken(),
      network: net,
      accountId: asciiTrim(accountId),
      txHash: parsed.hashHex,
      txXdrOriginal: txXdr,
      txXdrCurrent: txXdr,
      status: collectedWeight >= requiredWeight && requiredWeight > 0 ? 'ready_to_submit' : 'pending_signatures',
      createdAt: nowIso,
      // G5 stage 1: precomputed once here so the dependency-free
      // expireStalePendingJobs() guard never needs to parse XDR itself.
      maxTimeUnix,
      // Buendel 2: Angabe des Anlegers, von SKM nie geprueft; ungueltig oder leer: Feld fehlt, Anlegen gelingt trotzdem.
      ...(normalizeCreatedBy(createdBy) !== null ? { createdBy: normalizeCreatedBy(createdBy) } : {}),
      signers,
      requiredWeight,
      collectedSigners,
      collectedWeight,
      foreignOpSources,
    };
    // R-3: Erreicht die Signatur schon die Schwelle, sendet das Backend sofort (z. B. Single-Sig). Write-ahead:
    // Der Job wird vorher als submit_unclear gespeichert, erst dann gesendet und das Ergebnis geschrieben.
    // Stirbt der Prozess oder scheitert das Speichern danach, steht er gesperrt da und wird geklaert, nie
    // erneut gesendet. Alles unter dem Job-Lock (gleiche Reihenfolge wie api/multisig.php).
    if (shouldSubmit) {
      job.status = SUBMIT_UNCLEAR_STATUS;
      job.submittedAt = nowIso;
      job.submittedResult = null;
    }
    const outcome = await withMultisigJobLock(job.id, async () => {
      // Der Ablauf anderer Jobs (expireStalePendingJobs) gilt nur mit, wenn das Speichern gelingt. Beim Speichern
      // fehlgeschlagen nie Erfolg melden (wie PHP, dort wirft saveJobs). Vor dem Senden: es wurde nichts gesendet.
      const saved = await updateMultisigDb((items) => {
        const next = expireStalePendingJobs([job, ...items]);
        // F4: respond with the post-guard object, not the pre-guard `job` reference - a dead-on-arrival XDR
        // (already-expired timebound) can be marked 'expired' by the guard call above, and the response must
        // reflect that rather than the stale object from before it ran.
        return { items: next, value: next.find((j) => j.id === job.id) || job };
      });
      if (!saved.ok) return { error: 'multisig.jobs.save_failed' };
      const responseJob = saved.value;
      if (!shouldSubmit) return { job: responseJob };
      submitAttempted = true;
      // Beim Anlegen ohne Abbildung von tx_bad_seq/tx_too_late (wie bisher und wie PHP).
      const sent = await submitJobTx(parsed.tx, net, { mapLifecycleCodes: false });
      return applySubmitOutcome(job.id, sent);
    });
    if (outcome.error) return res.status(500).json({ ok: false, error: outcome.error });
    res.json(withSanitizedSubmitResult(outcome.job));
  } catch (e) {
    console.error('multisig.jobs.post.failed', e);
    res.status(500).json({ ok: false, error: submitAttempted ? SAVE_FAILED_AFTER_SUBMIT : 'multisig.jobs.save_failed' });
  }
});

// R-8: eigenes Rate-Limit fuer die Liste, gleiches Budget und gleiche Antwort wie
// api/multisig.php (60 je Minute und IP); der globale Limiter gilt zusaetzlich.
const jobListLimiter = createJobListLimiter();
// SFR-11: nur fuer Tests kleiner (wie HORIZON_LOAD_TIMEOUT_MS); sonst LIST_BUDGET_MS, gleich wie PHP.
// SFX-12: nach oben auf LIST_BUDGET_MS begrenzt (resolveListBudgetMs). Die 40 s beginnen erst nach Laden und Filtern
// der Jobdatei.
const LIST_BUDGET_EFFECTIVE_MS = resolveListBudgetMs(process.env.MULTISIG_LIST_BUDGET_MS);
app.get('/api/multisig/jobs', jobListLimiter, async (req, res) => {
  try {
    // SFX-11: Mehrfach gesetzte oder nicht skalare Filter (status, accountId, signer, network, limit, offset) vor allem
    // anderen 400, aus dem rohen Query-String nach derselben Regel wie PHP. SFY-12: Auch Aliase (fuehrendes Plus oder
    // Leerzeichen, Nullbyte im Namen) ergeben 400, und die Werte kommen nur aus dieser Auswertung, nie aus req.query
    // (qs liest Namen anders als PHP). Gleich wie api/multisig.php.
    const rawQuery = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?') + 1) : '';
    const parsedQuery = parseJobListQuery(rawQuery);
    if (!parsedQuery.ok) return res.status(400).json({ ok: false, error: 'invalid_query' });
    const query = parsedQuery.values;
    const { status } = query;
    // SFZ-12: Ein mitgeschickter Netzwert muss ohne Trimmen ein aktives Netz oder ein Alias sein (Gross- und
    // Kleinschreibung nur fuer A-Z egal), sonst 400 invalid_network, vor der Scope-Pruefung. Leer gilt als fehlend.
    // Vorher entfernten Node und PHP unterschiedliche Randzeichen, und ein unbekannter Wert hob den Netzfilter still
    // auf. Gleich wie api/multisig.php, Faelle in test/assets/job-list-filter.json.
    const listNetwork = query.network === undefined || query.network === '' ? null : networkIdForListFilter(query.network);
    if (query.network !== undefined && query.network !== '' && listNetwork === null) {
      return res.status(400).json({ ok: false, error: 'invalid_network' });
    }
    // SFR-10: Leer, nur Leerraum (asciiTrim, gleiche Zeichen wie trim in PHP) oder kein String gilt als fehlend.
    // Sonst wird exakt verglichen, ohne trim (vorher listete signer=%20 ohne accountId alle Jobs des Netzes).
    // Gleich wie api/multisig.php, Faelle in test/assets/job-list-filter.json.
    const scopeParam = (value) => (typeof value === 'string' && asciiTrim(value) !== '' ? value : null);
    const accountId = scopeParam(query.accountId);
    const signer = scopeParam(query.signer);
    // Without a scoping filter this would enumerate every job of every
    // account (accountId/signer/status/createdBy metadata across all users) -
    // the frontend's two legitimate discovery flows ("my own jobs" by
    // accountId, "jobs where I'm a signer" by signer public key) always send
    // one of these, so requiring it here costs no real functionality. Mirrors
    // the identical fix in api/multisig.php (analyse_multisig.md a3);
    // checked before any job data is even read.
    if (accountId === null && signer === null) {
      return res.status(400).json({ ok: false, error: 'accountId_or_signer_required' });
    }
    // SFR-10: Ein unbekannter Status ist ein Fehler (vorher still ignoriert, PHP lieferte eine leere Seite). Leer: kein Filter.
    if (status !== undefined && status !== '' && (typeof status !== 'string' || !multisigStatus.has(status))) {
      return res.status(400).json({ ok: false, error: 'invalid_status' });
    }
    const storedItems = await loadMultisigItems();
    let items = storedItems;
    if (listNetwork !== null) items = items.filter((j) => j.network === listNetwork);
    if (accountId !== null) items = items.filter((j) => j.accountId === accountId);
    if (signer !== null) {
      items = items.filter((j) => Array.isArray(j.signers) && j.signers.some((si) => si.publicKey === signer));
    }
    // SFR-10: gezaehlt vor dem Statusfilter wie PHP. Node teilt nicht in Seiten (limit/offset werden ignoriert, die
    // ganze gefilterte Liste kommt in einer Antwort); PHP zaehlt dieselbe Menge und liefert hoechstens eine Seite.
    const total = items.length;
    // SFR-11: ein Zeitbudget fuer alle Horizon-Abrufe dieser Anfrage (Signer, Klaerung, Ledger-Zeit).
    const budget = createHorizonBudget(LIST_BUDGET_EFFECTIVE_MS);
    // G5 stage 1: recompute expired/obsolete_seq before the status filter
    // below runs, so ?status=... is evaluated against each job's actual
    // current viability, not a possibly-stale stored status.
    items = await annotateJobsLifecycleStatus(items, budget);
    // F-2: vor dem Statusfilter, damit ?status= den geklaerten Stand sieht.
    items = await resolveUnclearJobs(items, storedItems, budget);
    // SFX-13: ein gemeinsamer Zeitpunkt nach allen Horizon-Abrufen, vor Statusfilter und Ausgabe.
    items = applyListTimeStates(items, Math.floor(Date.now() / 1000));
    // Vor dem Statusfilter: Ein ungeprueft berechneter Status kann auch das Filterergebnis verfaelschen.
    const partial = items.some((j) => j.liveCheckIncomplete === true);
    if (status) items = items.filter((j) => j.status === status);
    // accessToken is never included in the list response (B3-follow-up): anyone
    // who knows a public accountId/signer key could otherwise read every pending
    // job's token straight out of the list, defeating the per-job token check
    // below. Clients fetch the token per job via GET /:id/token instead, which
    // verifies the requester's public key against the account's live signers.
    // Node liefert die ganze Liste; der Zaehler sagt dem Frontend, dass sie vollstaendig ist (Review SF-7, Paritaet
    // mit PHP, das hoechstens eine Seite liefert). SFR-10: Zaehler vor dem Statusfilter.
    res.set('X-Total-Count', String(total));
    // SFR-11: mindestens ein Job ohne vollstaendige Live-Pruefung (Feld liveCheckIncomplete).
    if (partial) res.set('X-Skm-List-Partial', '1');
    res.set('Access-Control-Expose-Headers', 'X-Total-Count, X-Skm-List-Partial');
    res.json(items.map(({ txXdrCurrent, txXdrOriginal, accessToken, ...meta }) => withMissingSigners(meta)));
  } catch (e) {
    console.error('multisig.jobs.list.failed', e);
    res.status(500).json({ ok: false, error: 'multisig.jobs.list_failed' });
  }
});

app.get('/api/multisig/jobs/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const job = await findMultisigJob(id);
    if (!job) return res.status(404).json({ ok: false, error: 'not_found' });
    if (!hasValidJobToken(job, req)) return res.status(403).json({ ok: false, error: 'forbidden' });
    const [annotated] = await annotateJobsLifecycleStatus([job]);
    const [resolved] = await resolveUnclearJobs([annotated], [job]);
    res.json(withMissingSigners(resolved));
  } catch (e) {
    console.error('multisig.jobs.get.failed', e);
    res.status(500).json({ ok: false, error: 'multisig.jobs.get_failed' });
  }
});

// Paritaet mit summarizeJob in api/multisig.php (#16): Signer, die noch signieren koennen und noch
// nicht signiert haben (Gewicht > 0, Typ Ed25519). Nur in der Antwort, nicht gespeichert. Altjobs ohne
// Signer-Typ: Typ aus dem Schluessel (signerTypeOf).
// F-3: bereinigt dabei auch submittedResult von Altjobs (envelope_xdr/result_xdr fallen weg).
function withMissingSigners(job) {
  const collected = new Set((Array.isArray(job?.collectedSigners) ? job.collectedSigners : []).map((s) => s?.publicKey).filter(Boolean));
  const missingSigners = (Array.isArray(job?.signers) ? job.signers : []).filter((s) => (
    s?.publicKey && Number(s.weight || 0) > 0 && !collected.has(s.publicKey) && isInteractiveSigner({ key: s.publicKey, type: s.type })
  ));
  const missingWeight = missingSigners.reduce((acc, s) => acc + Number(s.weight || 0), 0);
  // J1: deletableAt nur in der Antwort (gesendete Jobs), nie gespeichert.
  return withDeletableAt({ ...withSanitizedSubmitResult(job), missingSigners, missingWeight }, Math.floor(Date.now() / 1000));
}

async function findMultisigJob(id) {
  const items = await loadMultisigItems();
  return items.find((j) => j.id === id);
}

// Nur Strings: ein Array mit einem gueltigen Key oder eine Zahl ergibt null (400 invalid_signer),
// wie in api/multisig.php. Vorher machte String(['G...']) daraus einen gueltigen Key (R-1).
// SGC-19: signer unveraendert streng lesen, wie challenge und wie api/multisig.php. Vorher entfernte Node per
// sanitizeHeader().trim() Unicode-Leerraum (NBSP), PHP per trim() NUL: verschiedene Antworten fuer denselben Wert.
// JSON hat keinen Rand-Leerraum, unser Client sendet den Key aus dem Keypair. Strkey mit Pruefsumme (addressKind.js).
function parseSignerPublicKey(raw) {
  return typeof raw === 'string' && isClassicAccount(raw) ? raw : null;
}

// SGC-19: signature unveraendert, kein trim (Node entfernte NBSP, PHP NUL). Kein String oder leer: '' (400
// missing_signature, Nonce bleibt). Jeder andere String verbraucht die Challenge und geht in die strenge Pruefung.
function signatureField(raw) {
  return typeof raw === 'string' ? raw : '';
}

// Issues a short-lived, single-use nonce for (jobId, signerPublicKey) - the
// first half of the possession proof required by the /token endpoint below
// (H1 fix): naming a public key is not enough, the caller must additionally
// sign this nonce with the matching private key. Eigenes Rate-Limit je IP (C2), gleich
// wie in api/multisig.php; der globale Limiter gilt zusaetzlich.
const challengeLimiter = createChallengeLimiter();
app.post('/api/multisig/jobs/:id/challenge', challengeLimiter, async (req, res) => {
  try {
    const { id } = req.params;
    const job = await findMultisigJob(id);
    if (!job) return res.status(404).json({ ok: false, error: 'not_found' });

    const signerPk = parseSignerPublicKey(req.body?.signer);
    if (!signerPk) return res.status(400).json({ ok: false, error: 'invalid_signer' });

    const { challenge, expiresAt } = createChallenge(id, signerPk);
    res.json({ challenge, expiresAt });
  } catch (e) {
    console.error('multisig.jobs.challenge.failed', e);
    res.status(500).json({ ok: false, error: 'multisig.jobs.challenge_failed' });
  }
});

// Issues a job's access token to a caller who proves BOTH that they hold the
// private key for the claimed signer public key (a valid signature over
// `skm:token:` plus the nonce from /challenge above, sent back in the body field
// `challenge`; exactly that nonce is checked first and consumed regardless of
// outcome so it can never be replayed) AND - via the account's real, live
// signer list, never the client-supplied job.signers snapshot - that this
// public key is an active signer (weight > 0) of the job's account. This is
// the only way to obtain a job's token now that the list endpoint no longer
// includes it. (H1 fix: merely naming an active signer's public key used to
// be sufficient, even without ever holding its private key.)
app.post('/api/multisig/jobs/:id/token', async (req, res) => {
  try {
    const { id } = req.params;
    const job = await findMultisigJob(id);
    if (!job) return res.status(404).json({ ok: false, error: 'not_found' });

    const signerPk = parseSignerPublicKey(req.body?.signer);
    if (!signerPk) return res.status(400).json({ ok: false, error: 'invalid_signer' });
    const signature = signatureField(req.body?.signature);
    if (!signature) return res.status(400).json({ ok: false, error: 'missing_signature' });

    // Nur genau die mitgeschickte Nonce dieses Jobs und Signers wird verbraucht, andere offene bleiben.
    const pending = consumeChallenge(id, signerPk, req.body?.challenge);
    if (!pending) return res.status(400).json({ ok: false, error: 'challenge_missing_or_expired' });
    if (!verifyChallengeSignature(pending.nonce, signature, signerPk, 'token')) {
      return res.status(403).json({ ok: false, error: 'invalid_signature' });
    }

    let signerMeta;
    try {
      const account = await loadAccount(job.network, job.accountId);
      signerMeta = extractSignerMeta(account);
    } catch (loadErr) {
      return sendSignerLookupFailed(res, loadErr);
    }
    const isActiveSigner = (signerMeta.signers || []).some(
      (s) => s.publicKey === signerPk && Number(s.weight || 0) > 0
    );
    if (!isActiveSigner) return res.status(403).json({ ok: false, error: 'forbidden' });

    // SGB-2: Ohne brauchbares gespeichertes Token keine Erfolgsantwort (vorher 200 ohne Feld). Erst nach Challenge,
    // Signatur und Signer, die Challenge ist dann wie bei 403 und 503 verbraucht. Gleich in api/multisig.php.
    if (!isUsableJobToken(job.accessToken)) return res.status(409).json({ ok: false, error: 'token_unavailable' });
    res.json({ accessToken: job.accessToken });
  } catch (e) {
    console.error('multisig.jobs.token.failed', e);
    res.status(500).json({ ok: false, error: 'multisig.jobs.token_failed' });
  }
});

// Ablehnen: Der Signer beweist wie beim Token den Besitz seines Keys (signierte Challenge),
// das Job-Token allein sagt nicht, welcher Signer es ist. Signer und Gewichte kommen live
// aus dem Konto. Reicht das Gewicht der uebrigen Signer nicht mehr, wird der Job abgelehnt
// (rejected, Endzustand). Wer schon signiert hat, kann nicht mehr ablehnen.
app.post('/api/multisig/jobs/:id/decline', (req, res) => withMultisigJobLock(req.params.id, async () => {
  try {
    const { id } = req.params;
    const job = await findMultisigJob(id);
    if (!job) return res.status(404).json({ ok: false, error: 'not_found' });

    const signerPk = parseSignerPublicKey(req.body?.signer);
    if (!signerPk) return res.status(400).json({ ok: false, error: 'invalid_signer' });
    const signature = signatureField(req.body?.signature);
    if (!signature) return res.status(400).json({ ok: false, error: 'missing_signature' });
    // J2: Grund Pflicht. Wie Signer und Signatur eine Pruefung der Eingabe, also vor dem Verbrauch der Challenge:
    // ein Tippfehler kostet keine Challenge (Budget 20 je Minute), und Dritte verbrauchen ohnehin keine fremde Nonce.
    const reason = normalizeDeclineReason(req.body?.reason);
    if (reason === null) return res.status(400).json({ ok: false, error: 'invalid_reason' });

    // Nur genau die mitgeschickte Nonce dieses Jobs und Signers wird verbraucht, andere offene bleiben.
    const pending = consumeChallenge(id, signerPk, req.body?.challenge);
    if (!pending) return res.status(400).json({ ok: false, error: 'challenge_missing_or_expired' });
    if (!verifyChallengeSignature(pending.nonce, signature, signerPk, 'decline')) {
      return res.status(403).json({ ok: false, error: 'invalid_signature' });
    }

    let signerMeta;
    try {
      signerMeta = extractSignerMeta(await loadAccount(job.network, job.accountId));
    } catch (loadErr) {
      return sendSignerLookupFailed(res, loadErr);
    }
    const isActiveSigner = (signerMeta.signers || []).some((s) => s.publicKey === signerPk && Number(s.weight || 0) > 0);
    if (!isActiveSigner) return res.status(403).json({ ok: false, error: 'forbidden' });

    const [current] = await annotateJobsLifecycleStatus([job]);
    // F-2: submit_unclear ist nicht final, aber gesperrt (die Transaktion kann im Ledger sein).
    if (multisigFinalStatus.has(current.status) || current.status === SUBMIT_UNCLEAR_STATUS) {
      return res.status(409).json({ ok: false, error: current.status });
    }
    // Aus dem neu berechneten Stand (F-11), wie summarizeJob in PHP: zaehlt auch eine Signatur im XDR,
    // die der gespeicherte Stand nicht kennt (z. B. Job bei Horizon-Ausfall angelegt).
    if ((current.collectedSigners || []).some((c) => c.publicKey === signerPk)) {
      return res.status(409).json({ ok: false, error: 'already_signed' });
    }

    // Noetiges Gewicht aus den aktuellen Thresholds, nicht aus dem Stand beim Anlegen: Wurde
    // ein Threshold inzwischen gesenkt, darf der Job nicht faelschlich abgelehnt werden.
    const tx = parseJobTx(job);
    const requiredWeight = tx
      ? requiredWeightForOperations(jobTxOperations(tx), signerMeta.thresholds)
      : Number(job.requiredWeight || 0);
    const result = applyDecline({ ...job, requiredWeight }, signerPk, signerMeta.signers, new Date().toISOString(), reason);
    const updated = { ...job, requiredWeight, declinedSigners: result.declinedSigners, status: result.status };
    // N2-4: nur schreiben, wenn der gespeicherte Status noch dem gelesenen gleicht (der Waechter eines anderen
    // Requests kann den Job waehrend des Wartens auf Horizon auf expired gesetzt haben), sonst 409 mit dem aktuellen.
    const saved = await updateMultisigDb((items) => {
      const r = replaceJobIfUnchanged(items, job.id, job.status, updated);
      return r.items ? { items: r.items, value: {} } : { value: r };
    });
    if (!saved.ok) return res.status(500).json({ ok: false, error: 'multisig.jobs.decline_failed' });
    if (saved.value.missing) return res.status(404).json({ ok: false, error: 'not_found' });
    if (saved.value.conflict) {
      return res.status(409).json({ ok: false, error: saved.value.conflict, status: saved.value.conflict });
    }
    res.json({ ok: true, status: result.status, declinedSigners: result.declinedSigners });
  } catch (e) {
    console.error('multisig.jobs.decline.failed', e);
    res.status(500).json({ ok: false, error: 'multisig.jobs.decline_failed' });
  }
}));

// Einzelnen Job loeschen (C1): nur aktuelle Signer des Job-Kontos und nur im Endzustand.
// Der Signer beweist den Besitz seines Keys wie beim Ablehnen per signierter Challenge, hier
// mit eigenem Zweck `delete`; eine token- oder decline-Signatur gilt nicht. Das Job-Token
// reicht nicht: Es hat auch, wer den Job angelegt hat (Anlegen ist offen), und es bleibt
// gueltig, wenn der Signer spaeter aus dem Konto entfernt wird. Signer und Gewicht kommen
// deshalb live aus dem Konto. Ein offener Job wuerde durch Loeschen nicht unwirksam,
// signiertes XDR kann anderswo liegen; dafuer gibt es Ablehnen und Widerruf.
// Gleiche Reihenfolge der Pruefungen wie in api/multisig.php.
app.post('/api/multisig/jobs/:id/delete', (req, res) => withMultisigJobLock(req.params.id, async () => {
  try {
    const { id } = req.params;
    const job = await findMultisigJob(id);
    if (!job) return res.status(404).json({ ok: false, error: 'not_found' });

    const signerPk = parseSignerPublicKey(req.body?.signer);
    if (!signerPk) return res.status(400).json({ ok: false, error: 'invalid_signer' });
    const signature = signatureField(req.body?.signature);
    if (!signature) return res.status(400).json({ ok: false, error: 'missing_signature' });

    // Nur genau die mitgeschickte Nonce dieses Jobs und Signers wird verbraucht, andere offene bleiben.
    const pending = consumeChallenge(id, signerPk, req.body?.challenge);
    if (!pending) return res.status(400).json({ ok: false, error: 'challenge_missing_or_expired' });
    if (!verifyChallengeSignature(pending.nonce, signature, signerPk, 'delete')) {
      return res.status(403).json({ ok: false, error: 'invalid_signature' });
    }

    let signerMeta;
    try {
      signerMeta = extractSignerMeta(await loadAccount(job.network, job.accountId));
    } catch (loadErr) {
      return sendSignerLookupFailed(res, loadErr);
    }
    const isActiveSigner = (signerMeta.signers || []).some((s) => s.publicKey === signerPk && Number(s.weight || 0) > 0);
    if (!isActiveSigner) return res.status(403).json({ ok: false, error: 'forbidden' });

    const [current] = await annotateJobsLifecycleStatus([job]);
    if (!multisigFinalStatus.has(current.status)) return res.status(409).json({ ok: false, error: 'not_final', status: current.status });
    // J1: Gesendete Jobs bleiben 90 Tage ab dem Senden (Serveruhr). Erst nach Signer- und Endzustand-Pruefung, damit
    // ein fremder Aufrufer nichts ueber den Job erfaehrt; vor ledger_check_pending. Gleich wie api/multisig.php.
    const retention = sentJobRetention(current, Math.floor(Date.now() / 1000));
    if (!retention.deletable) {
      return res.status(409).json({ ok: false, error: 'retention_period', status: current.status, deletableAt: retention.deletableAt });
    }
    // ADR 0014 (ES-3): Ein Kandidat mit verbrauchter Sequence kann ausserhalb von SKM gesendet worden sein. Erst nach
    // der Klaerung beim Lesen loeschbar, sonst ginge der Nachweis verloren und der Auftrag wuerde neu angelegt.
    // ES-11: Sequence der Tx-Quelle; seit K1 ist das accountId, dessen Kontodaten schon geladen sind.
    const jobTx = parseJobTx(job);
    const seqAccount = sequenceAccountOf(job, jobTx);
    const seqMeta = seqAccount === job.accountId ? { ok: true, ...signerMeta } : await fetchAccountMetaCached(job.network, seqAccount);
    if (isLedgerCheckPending(job, jobTx, jobTx ? sequenceConsumedFromMeta(jobTx, seqMeta) : false)) {
      return res.status(409).json({ ok: false, error: 'ledger_check_pending', status: current.status });
    }
    const saved = await updateMultisigDb((items) => (
      items.some((j) => j.id === id) ? { items: items.filter((j) => j.id !== id), value: true } : {}
    ));
    if (!saved.ok) return res.status(500).json({ ok: false, error: 'multisig.jobs.delete_failed' });
    if (!saved.value) return res.status(404).json({ ok: false, error: 'not_found' });
    res.json({ ok: true });
  } catch (e) {
    console.error('multisig.jobs.delete_one.failed', e);
    res.status(500).json({ ok: false, error: 'multisig.jobs.delete_failed' });
  }
}));

app.post('/api/multisig/jobs/:id/merge-signed-xdr', (req, res) => withMultisigJobLock(req.params.id, async () => {
  let submitAttempted = false; // B3-1
  try {
    const { id } = req.params;
    const { signedXdr } = req.body || {};
    const stored = await findMultisigJob(id);
    if (!stored) return res.status(404).json({ ok: false, error: 'not_found' });
    if (!hasValidJobToken(stored, req)) return res.status(403).json({ ok: false, error: 'forbidden' });
    // Buendel 2 (B3-3): gearbeitet wird auf einer Kopie, das gespeicherte Objekt bleibt bis zum erfolgreichen
    // Schreiben unveraendert (signers, requiredWeight, maxTimeUnix, Status werden unten gesetzt).
    const job = { ...stored };
    if (!signedXdr || typeof signedXdr !== 'string') {
      return res.status(400).json({ ok: false, error: 'invalid_xdr' });
    }
    const net = job.network;
    let incoming;
    try {
      incoming = parseTxAndHash(signedXdr, net);
    } catch (e) {
      return res.status(400).json(parseErrorBody(e));
    }
    if (incoming.hashHex !== job.txHash) {
      return res.status(400).json({ ok: false, error: 'mismatched_hash' });
    }
    // K1: Altjobs von vor dieser Pruefung bleiben gespeichert, nehmen aber keine
    // Signatur mehr an. Damit gibt es fuer sie auch keine automatische Einreichung.
    if (txSourceBaseAccount(incoming.tx) !== job.accountId) {
      return res.status(400).json(ACCOUNT_MISMATCH_BODY);
    }
    const current = parseTxAndHash(job.txXdrCurrent || job.txXdrOriginal, net);

    // Backfill for jobs stored before maxTimeUnix existed (G5 stage 1) -
    // self-healing, mirrors the empty-signers heal further below. Keeps
    // expireStalePendingJobs()'s dependency-free expiry guard accurate for
    // jobs created before this field existed.
    if (job.maxTimeUnix === undefined) {
      job.maxTimeUnix = extractMaxTimeUnix(current.tx);
    }

    // Review Buendel 2, N2-4: Waechter auf den gelesenen Stand, bevor gearbeitet oder gesendet wird. Ein Job, den er
    // abgelaufen nennt (Zeitgrenze vorbei oder, bei Altjobs ohne Zeitgrenze, aelter als 7 Tage), wird als expired
    // gespeichert und mit 409 abgewiesen, wie ein Endzustand. Vorher kam ein solcher Altjob bis zum Senden durch, weil
    // der Write-ahead submit_unclear vom Waechter ausgenommen ist. Gleich wie api/multisig.php.
    const [guardedRead] = expireStalePendingJobs([job]);
    if (guardedRead.status !== job.status) {
      const savedGuard = await updateMultisigDb((items) => {
        const r = replaceJobIfUnchanged(items, job.id, stored.status, guardedRead);
        return r.items ? { items: r.items } : {};
      });
      if (!savedGuard.ok) console.error('multisig.jobs.merge.guard_save_failed', job.id);
      return res.status(409).json({ ok: false, error: guardedRead.status, job: withSanitizedSubmitResult(guardedRead) });
    }

    // G5 stage 1 / b6-equivalent: a job already in a final state (e.g.
    // submitted_success) never accepts another merge - checked before any
    // Horizon lookup or signature work, both to avoid pointless cost and,
    // critically, so a genuinely successful submission can never be silently
    // overwritten. Without this, a stray signature arriving after success
    // used to fall through to the `else` branch below and incorrectly revert
    // a true submitted_success back to pending_signatures.
    // F-2: submit_unclear ebenso, sonst wuerde ein weiterer Merge erneut senden.
    if (multisigFinalStatus.has(job.status) || job.status === SUBMIT_UNCLEAR_STATUS) {
      return res.status(409).json({ ok: false, error: job.status, job: withSanitizedSubmitResult(job) });
    }

    // Signers/thresholds are always (re-)derived from the real on-chain account
    // state, never trusted from the request body (C2). G5 stage 1: fetched
    // unconditionally now (cached, short TTL) - not just when job.signers is
    // empty - because the lifecycle check below needs the account's live
    // sequence number regardless of whether the stored signer snapshot is
    // already populated.
    const meta = await fetchAccountMetaCached(net, job.accountId);
    // F-9: Antwortet Horizon nicht, wird nichts geaendert und nichts gesendet (wie api/multisig.php).
    // Frueher rechnete Node mit dem gespeicherten Signer-Stand weiter und sendete gegebenenfalls.
    if (!meta.ok) {
      return res.status(502).json({ ok: false, error: 'signers_unavailable' });
    }
    let signers = Array.isArray(job.signers) ? job.signers : [];
    // Fail closed on an empty signer list: filterValidSignatures() below would
    // otherwise wipe every previously collected signature from txXdrCurrent -
    // irrecoverably, since the XDR is their only home. An empty snapshot only
    // ever means the account lookup failed when the job was created (the
    // best-effort fallback in the create route), because an existing account
    // always has at least its master key as a signer.
    if (meta.ok) {
      signers = meta.signers || [];
      job.signers = signers;
      job.requiredWeight = requiredWeightForOperations(current.tx.operations, meta.thresholds);
    }
    if (!signers.length) {
      return res.status(502).json({ ok: false, error: 'signers_unavailable' });
    }

    // G5 stage 1: reject the merge outright if the job's underlying
    // transaction is already dead - its sequence has been consumed by
    // another transaction, or its timebound has passed. Checked before
    // touching any signature state so a doomed merge attempt never gets
    // recorded as if it mattered.
    // Sequenz von accountId genuegt: K1 (oben) erzwingt, dass die Tx-Quelle (Basiskonto) gleich accountId ist.
    const accountSequence = meta.ok ? meta.sequence : null;
    const lifecycleStatus = computeMultisigLifecycleStatus(current.tx, accountSequence, Math.floor(Date.now() / 1000));
    if (lifecycleStatus) {
      const dead = { ...job, status: lifecycleStatus };
      // Schreibfehler hier aendern die Antwort nicht (der Job ist tot, 409 stimmt weiter), werden aber nicht
      // verschluckt: Speicher und Datei bleiben dann beim alten Stand, der naechste Lesezugriff berechnet ihn neu.
      // N2-4: nur ueber den gelesenen Stand schreiben; hat ihn inzwischen etwas anderes geaendert, bleibt das stehen.
      const savedDead = await updateMultisigDb((items) => {
        const r = replaceJobIfUnchanged(items, job.id, stored.status, dead);
        return r.items ? { items: r.items } : {};
      });
      if (!savedDead.ok) console.error('multisig.jobs.merge.dead_save_failed', job.id);
      return res.status(409).json({ ok: false, error: lifecycleStatus, job: withSanitizedSubmitResult(dead) });
    }
    // Review SGG-1: Ohne verwertbare Konto-Sequence keine Aenderung der Signaturen und kein Senden (sicher abgelaufen
    // entscheidet schon oben). Wie ein Horizon-Ausfall: 502 signers_unavailable. Gleich wie api/multisig.php.
    if (parseAccountSequence(accountSequence) === null) {
      return res.status(502).json({ ok: false, error: 'signers_unavailable' });
    }

    // signatureKey arbeitet auf rohen Bytes (stellar-sdk v16 und v17). Eine
    // eingehende Signatur, deren Bytes nicht lesbar sind, wird nicht uebernommen;
    // gespeicherte Signaturen stammen aus geprueftem XDR und muessen lesbar sein.
    // Bewusst OHNE try/catch fuer die gespeicherten Signaturen: Wirft signatureKey
    // hier (z. B. falsche Annahme ueber die XDR-Form nach einem SDK-Update), bricht
    // der Merge ab, bevor filterValidSignatures laeuft. Sonst wuerde der Filter
    // alle gespeicherten Signaturen verwerfen und txXdrCurrent unwiderruflich leeren.
    // Review SGF-7: Keys, deren gueltige Signatur im gespeicherten XDR schon zaehlt, mit denselben live geholten Signern
    // unter demselben Job-Lock. Daraus newSigners fuer die 200-Antwort (nie gespeichert). Gleich wie api/multisig.php.
    const collectedBefore = new Set(verifyCollected(current.tx, signers).map((s) => s.publicKey));
    const existingKeys = new Set(current.tx.signatures.map((s) => signatureKey(s)));
    incoming.tx.signatures.forEach((sig) => {
      let key;
      try {
        key = signatureKey(sig);
      } catch {
        return;
      }
      if (!existingKeys.has(key)) {
        current.tx.signatures.push(sig);
        existingKeys.add(key);
      }
    });

    // M1 fix: drop anything that doesn't verify against a real account signer
    // and cap at Stellar's 20-signature protocol limit before persisting -
    // previously every submitted signature was stored verbatim, valid or not.
    // `tx.signatures` has no public setter (stellar-sdk throws "Transaction is
    // immutable" on assignment) - the array itself is mutable in place, so
    // clear it and push the filtered set back rather than reassigning it.
    const validSignatures = filterValidSignatures(current.tx, signers);
    current.tx.signatures.length = 0;
    current.tx.signatures.push(...validSignatures);
    const newXdr = current.tx.toXDR();
    const collected = verifyCollected(current.tx, signers);
    // SGF-7: verifyCollected liefert je Key hoechstens einen Eintrag, die Liste ist also ohne Doppelte.
    const newSigners = collected.map((s) => s.publicKey).filter((k) => !collectedBefore.has(k));
    const collectedWeight = collected.reduce((acc, s) => acc + Number(s.weight || 0), 0);
    const requiredWeight = Number(job.requiredWeight || 0);
    const weightReached = requiredWeight > 0 && collectedWeight >= requiredWeight;
    // ADR 0013: mit fremden op.source-Konten nie automatisch senden (Gewicht dieser Konten ungeprueft).
    const foreignOpSources = foreignOpSourcesOf(current.tx, job.accountId);

    const updated = {
      ...job,
      foreignOpSources,
      txXdrCurrent: newXdr,
      collectedSigners: collected,
      collectedWeight,
      declinedSigners: dropDeclinesOfCollected(job.declinedSigners, collected),
    };

    // Auto-submit when threshold reached. R-3: Write-ahead wie beim Anlegen: erst als submit_unclear mit
    // der neuen Signatur speichern, dann senden, dann das Ergebnis schreiben. Scheitert das Speichern
    // davor, wird nicht gesendet (merge_failed).
    if (weightReached && foreignOpSources.length === 0) {
      const pending = { ...updated, status: SUBMIT_UNCLEAR_STATUS, submittedAt: new Date().toISOString(), submittedResult: null };
      // N2-4: Write-ahead nur ueber den gelesenen Stand. Vorher der Waechter auf den frischen Stand (mit dem hier
      // nachgetragenen maxTimeUnix): Ist der Job danach abgelaufen (Zeitgrenze vorbei oder, bei Altjobs ohne
      // Zeitgrenze, aelter als 7 Tage), wird er als expired gespeichert und nicht gesendet. Vorher war der Write-ahead
      // submit_unclear vom Waechter ausgenommen, ein solcher Altjob wurde trotzdem gesendet.
      const savedPending = await updateMultisigDb((items) => {
        const r = replaceJobIfUnchanged(items, job.id, stored.status, pending);
        if (!r.items) return { value: r };
        const [guarded] = expireStalePendingJobs([{ ...r.current, maxTimeUnix: job.maxTimeUnix }]);
        if (guarded.status !== r.current.status) {
          return { items: expireStalePendingJobs(items.map((j) => (j.id === job.id ? guarded : j))), value: { expired: guarded } };
        }
        const next = r.items;
        return { items: expireStalePendingJobs(next), value: {} };
      });
      // Write-ahead muss auf der Platte stehen, sonst wird nicht gesendet.
      if (!savedPending.ok) return res.status(500).json({ ok: false, error: 'multisig.jobs.merge_failed' });
      if (savedPending.value.missing) return res.status(404).json({ ok: false, error: 'not_found' });
      if (savedPending.value.conflict) {
        return res.status(409).json({ ok: false, error: savedPending.value.conflict, status: savedPending.value.conflict });
      }
      if (savedPending.value.expired) {
        const expired = savedPending.value.expired;
        return res.status(409).json({ ok: false, error: expired.status, job: withSanitizedSubmitResult(expired) });
      }
      submitAttempted = true;
      // tx_bad_seq/tx_too_late werden obsolete_seq/expired, unklar wird submit_unclear (submitJobTx).
      const sent = await submitJobTx(current.tx, net, { mapLifecycleCodes: true });
      const outcome = await applySubmitOutcome(job.id, sent);
      if (outcome.error) return res.status(500).json({ ok: false, error: outcome.error });
      // SGF-7: nur in der Antwort, nach dem Senden und unabhaengig von dessen Ergebnis.
      return res.json({ ...withSanitizedSubmitResult(outcome.job), newSigners });
    } else {
      // Fremde op.source mit erreichtem Gewicht: kein Senden, ready_to_submit (ADR 0013). Sonst
      // pending_signatures. Der Status kommt immer aus dem Gewicht, auch ohne neue Signatur: Ist das
      // Gewicht seit dem Speichern gefallen (Signer oder Threshold geaendert), darf ein gespeichertes
      // ready_to_submit nicht stehen bleiben (FS-3). Gleich wie api/multisig.php.
      updated.status = weightReached ? 'ready_to_submit' : 'pending_signatures';
    }

    // N2-4: nur ueber den gelesenen Stand, sonst 409 mit dem aktuellen Status.
    const savedUpdate = await updateMultisigDb((items) => {
      const r = replaceJobIfUnchanged(items, job.id, stored.status, updated);
      if (!r.items) return { value: r };
      const next = expireStalePendingJobs(r.items);
      // Antwort mit dem gespeicherten Stand nach dem Waechter (F4 wie beim Anlegen).
      return { items: next, value: { job: next.find((j) => j.id === job.id) || updated } };
    });
    if (!savedUpdate.ok) {
      return res.status(500).json({ ok: false, error: submitAttempted ? SAVE_FAILED_AFTER_SUBMIT : 'multisig.jobs.merge_failed' });
    }
    if (savedUpdate.value.missing) return res.status(404).json({ ok: false, error: 'not_found' });
    if (savedUpdate.value.conflict) {
      return res.status(409).json({ ok: false, error: savedUpdate.value.conflict, status: savedUpdate.value.conflict });
    }
    res.json({ ...withSanitizedSubmitResult(savedUpdate.value.job), newSigners });
  } catch (e) {
    console.error('multisig.jobs.merge.failed', e);
    res.status(500).json({ ok: false, error: submitAttempted ? SAVE_FAILED_AFTER_SUBMIT : 'multisig.jobs.merge_failed' });
  }
}));

app.get('/trustlines', async (req, res) => {
  const { publicKey } = req.query;

  if (!publicKey) {
    return res.status(400).json({ ok: false, error: 'Public key is required' });
  }

  try {
    let account;
    if (publicKey.includes('*')) {
      // Horizon.Server has no resolveFederationAddress() method (never did in
      // recent SDK versions); SEP-2 federation lookups go through the
      // dedicated Federation.Server.resolve() helper instead.
      const resolved = await StellarSdk.Federation.Server.resolve(publicKey);
      if (!resolved || !resolved.account_id) {
        throw new Error('Invalid federation address');
      }
      account = await horizon.accounts().accountId(resolved.account_id).call();
    } else {
      StellarSdk.Keypair.fromPublicKey(publicKey);
      account = await horizon.accounts().accountId(publicKey).call();
    }

    const trustlines = account.balances
      .filter(balance => balance.asset_type !== 'native')
      .map(balance => ({
        assetCode: balance.asset_code || 'Unknown',
        balance: balance.balance,
        creationDate: 'N/A',
      }));

    res.json({ trustlines });
  } catch (error) {
    console.error('Error fetching trustlines:', error.message);
    res.status(500).json({ ok: false, error: 'Failed to fetch trustlines' });
  }
});

// SEP-2 federation via the backend (Backlog P1.2), so the frontend CSP's
// connect-src doesn't have to allow arbitrary domains. type=name: forward
// (name*domain -> account), type=id: reverse lookup with home_domain check
// and forward cross-check - see services/federationService.js. Each lookup
// fans out to up to three outbound requests, hence the own, tighter limit
// on top of the global one. PHP twin: api/federation.php.
const federationLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  ipv6Subnet: 64, // wie api/rateLimit.php (Default der Bibliothek waere /56)
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, error: 'federation.rateLimited' },
});
// Loop guard (see HOP_HEADER in services/federationService.js): refused
// before it costs rate-limit budget or outbound requests, same as PHP.
async function refuseFederationHop(req, res, next) {
  if (!req.get(FEDERATION_HOP_HEADER)) return next();
  const { status, body } = await handleFederationRequest({}, { incomingHop: true });
  res.status(status).json(body);
}
app.get('/api/federation', refuseFederationHop, federationLimiter, async (req, res) => {
  const { status, body } = await handleFederationRequest(req.query || {}, {
    loadHomeDomain: async (accountId) => {
      const account = await getTradeHorizon(networkParam(req)).loadAccount(accountId);
      return account?.home_domain || '';
    },
  });
  res.set('Cache-Control', 'no-store');
  res.status(status).json(body);
});

app.get('/api/trade/assets/search', async (req, res) => {
  const { code, issuer, limit } = req.query;
  const network = networkParam(req);
  try {
    const items = await searchAssets({
      assetCode: code,
      issuer,
      limit,
      horizon: getTradeHorizon(network),
    });
    res.json({ items });
  } catch (error) {
    const message = error?.message || 'assetSearch.failed:generic';
    const status = String(message).startsWith('assetSearch.invalidInput') ? 400 : 502;
    res.status(status).json({ ok: false, error: message });
  }
});

app.get('/api/trade/assets/facts', async (req, res) => {
  const { code, issuer } = req.query;
  const network = networkParam(req);
  try {
    const facts = await fetchAssetFacts({
      assetCode: code,
      issuer,
      horizon: getTradeHorizon(network),
    });
    res.json(facts);
  } catch (error) {
    const message = error?.message || 'assetFacts.failed:generic';
    const status = String(message).startsWith('assetSearch.invalidInput') ? 400 : 502;
    res.status(status).json({ ok: false, error: message });
  }
});

// Was eine Domain in ihrer stellar.toml nennt (Token, Konten, Netz), services/domainListing.js, Gegenstueck
// api/domainListing.php. Eigenes Rate-Limit (Abruf nach aussen je Anfrage), der globale Limiter gilt zusaetzlich.
const domainListingLimiter = createDomainListingLimiter();
// no-store vor dem Limiter, damit auch 429 nicht zwischengespeichert wird (Review HD-5, PHP setzt es fuer trade.php).
app.get('/api/trade/domain', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, domainListingLimiter, async (req, res) => {
  try {
    const listing = await fetchDomainListing({ domain: req.query?.domain, network: stellarNetworks.networkFromQuery(networkParam(req)) });
    res.json(listing);
  } catch (error) {
    const message = String(error?.message || '');
    if (message.startsWith('domainSearch.invalidInput')) return res.status(400).json({ ok: false, error: message });
    return res.status(502).json({ ok: false, error: 'domainSearch.failed' });
  }
});

// Third-party StellarExpert directory hint for the selected asset's issuer.
// Deliberately its own endpoint (not part of /facts): /facts is called once
// per search result, this only once per selected asset - that plus the
// service-level cache keeps us inside the public API's rate limits.
// fetchExpertDirectoryEntry never throws on upstream failure (it degrades to
// status "unavailable"), so an outage there can't block the token display.
app.get('/api/trade/assets/expert', async (req, res) => {
  const { issuer } = req.query;
  const network = networkParam(req);
  try {
    const entry = await fetchExpertDirectoryEntry({ issuer, network });
    res.json(entry);
  } catch (error) {
    const message = error?.message || 'assetExpert.failed:generic';
    const status = String(message).startsWith('assetSearch.invalidInput') ? 400 : 502;
    res.status(status).json({ ok: false, error: message });
  }
});

// Logo aus der stellar.toml des Issuers (services/assetLogo.js, Gegenstueck api/assetLogo.php). Eigenes
// Rate-Limit vor allen Pruefungen, der globale Limiter gilt zusaetzlich. Ungueltige Eingabe, 429 und
// voruebergehende Fehler werden nicht zwischengespeichert, die uebrigen Fehler eine Stunde, ein Logo 24 Stunden.
// Hop-Header (eigener Abruf, Schleife) und Sec-Fetch-Dest ausser image werden vor dem Limiter mit 404 no-store
// abgelehnt, ohne Abruf nach aussen und ohne Budget zu verbrauchen.
const assetLogoLimiter = createAssetLogoLimiter();
function refuseLogoRequest(req, res, next) {
  res.set('Cache-Control', 'no-store');
  const refusal = logoRequestRefusal(req.get(LOGO_HOP_HEADER), req.get('sec-fetch-dest'));
  if (!refusal) return next();
  return res.status(refusal.status).json({ ok: false, error: `assetLogo.${refusal.error}` });
}
app.get('/api/trade/assets/logo', refuseLogoRequest, assetLogoLimiter, async (req, res) => {
  const { code, issuer } = req.query;
  const network = networkParam(req);
  let result;
  try {
    result = await fetchAssetLogo({ assetCode: code, issuer, horizon: getTradeHorizon(network) });
  } catch (error) {
    const message = String(error?.message || '');
    if (message.startsWith('assetSearch.invalidInput')) return res.status(400).json({ ok: false, error: message });
    result = { ok: false, error: 'fetchFailed', status: 502 };
  }
  if (!result.ok) {
    res.set(logoErrorHeaders(result.error));
    return res.status(result.status).send(JSON.stringify({ ok: false, error: `assetLogo.${result.error}` }));
  }
  res.set(logoSuccessHeaders(result));
  // Ein gecachtes Logo darf nicht fuer einen Aufruf als Dokument dienen (Sec-Fetch-Dest). vary haengt an,
  // Vary: Origin der CORS-Middleware bleibt.
  res.vary('Sec-Fetch-Dest');
  return res.status(200).end(result.bytes);
});

// Proxy for StellarExpert Explorer API (Full-History) to avoid CORS in dev/prod
app.use('/expert', async (req, res) => {
  try {
    const tail = req.originalUrl.replace(/^\/expert/, '/explorer/public');
    const target = `https://api.stellar.expert${tail}`;
    const method = req.method || 'GET';
    const headers = { 'accept': 'application/json' };
    // Forward JSON bodies if present
    let body;
    if (method !== 'GET' && method !== 'HEAD' && req.is('application/json')) {
      body = JSON.stringify(req.body);
      headers['content-type'] = 'application/json';
    }
    const r = await fetch(target, { method, headers, body });
    const outHeaders = {};
    r.headers.forEach((v, k) => {
      if (k.toLowerCase() === 'content-type' || k.toLowerCase() === 'cache-control') outHeaders[k] = v;
    });
    res.status(r.status);
    for (const [k, v] of Object.entries(outHeaders)) res.setHeader(k, v);
    const buf = await r.arrayBuffer();
    res.send(Buffer.from(buf));
  } catch (e) {
    console.error('Expert proxy failed:', e?.message || e);
    res.status(502).json({ ok: false, error: 'expert.proxy.failed' });
  }
});

// Inbound-Zuordnung entfernt – nicht mehr erforderlich, da E‑Mail optional direkt mitgesendet wird.

// Webhook-Integration entfernt: Postmark-Inbound wird nicht mehr benötigt.

// G5: Fehler aus Middleware (vor allem express.json bei kaputtem JSON) nie als Stacktrace
// mit Body-Ausschnitt ausgeben, wie Express es ausserhalb von production tut. Kaputtes JSON
// ergibt 400 invalid_json wie in PHP; jeder andere Fehler eine feste 4xx/500-Antwort.
// Weder err.message noch err.body (enthaelt den Request-Inhalt) gelangen in die Antwort.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ ok: false, error: 'invalid_json' });
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ ok: false, error: 'payload_too_large' });
  }
  console.error('request.failed', err?.type || err?.name || 'error');
  return res.status(500).json({ ok: false, error: 'server_error' });
});

app.listen(port, () => {
  console.log(`Backend server running at http://localhost:${port}`);
  console.log(`Bug DB file: ${BUG_DB_PATH}`);
  try { fs.access(BUG_DB_PATH).then(()=>console.log('Bug DB file exists')).catch(()=>console.log('Bug DB file will be created on first write')); } catch {}
});
