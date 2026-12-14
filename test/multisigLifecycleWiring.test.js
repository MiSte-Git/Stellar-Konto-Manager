// Regression guards for how server.js wires in the G5 stage 1 lifecycle
// logic (services/multisigLifecycle.js, services/multisigJobsGuard.js - see
// test/multisigLifecycle.test.js and test/multisigJobsGuard.test.js for the
// actual decision-logic tests). Mirrors test/multisigLifecycleWiring.test.php
// - keep both in sync.
//
// server.js isn't structured for HTTP-level testing (it calls app.listen()
// at module load time - see test/multisigSignersGuard.test.js's header
// comment), so this checks the source directly for the specific patterns the
// G5 stage 1 change requires.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

test('server.js requires the new lifecycle and jobs-guard modules', () => {
  assert.ok(serverSource.includes("require('./services/multisigLifecycle.js')"), 'multisigLifecycle.js must be required');
  assert.ok(serverSource.includes("require('./services/multisigJobsGuard.js')"), 'multisigJobsGuard.js must be required');
});

// --- POST /jobs (create): maxTimeUnix precomputed + write-time guard --------

const createRouteIndex = serverSource.indexOf("app.post('/api/multisig/jobs', async");
const listRouteIndex = serverSource.indexOf("app.get('/api/multisig/jobs', jobListLimiter, async");
test('sanity: the create route exists and precedes the list route', () => {
  assert.ok(createRouteIndex > -1);
  assert.ok(listRouteIndex > createRouteIndex);
});
const createBlock = serverSource.slice(createRouteIndex, listRouteIndex);

test('the create route precomputes and stores maxTimeUnix (reusing the cap-check variable) on the new job', () => {
  assert.ok(createBlock.includes('const maxTimeUnix = extractMaxTimeUnix(parsed.tx);'));
  assert.ok(createBlock.includes('maxTimeUnix,'), 'the job object must reuse the variable, not recompute it');
});

test('G5 stage 2: the create route rejects a timebound beyond the cap before any Horizon lookup', () => {
  const capCheckIndex = createBlock.indexOf('const maxTimeUnix = extractMaxTimeUnix(parsed.tx);');
  const capRejectIndex = createBlock.indexOf("error: 'timebound_too_long'");
  // F-8: das Anlegen holt Signer ueber den Cache-Abruf (wie PHP fetchAccountSignersCached).
  const horizonFetchIndex = createBlock.indexOf('fetchAccountMetaCached(net, asciiTrim(accountId))');
  assert.ok(capCheckIndex > -1, 'the create route must compute maxTimeUnix right after parsing the tx');
  assert.ok(capRejectIndex > -1, 'the create route must reject with timebound_too_long');
  assert.ok(horizonFetchIndex > -1, 'sanity: the create route still loads the account from Horizon');
  assert.ok(capCheckIndex < horizonFetchIndex, 'the cap check must precede the Horizon lookup - cheapest possible early-out');
  assert.ok(capRejectIndex < horizonFetchIndex, 'the cap rejection must precede the Horizon lookup too');
  assert.ok(
    createBlock.includes('isMultisigTimeboundWithinCap(maxTimeUnix, Math.floor(Date.now() / 1000))'),
    'the cap check must call isMultisigTimeboundWithinCap()'
  );
});

test('the create route runs expireStalePendingJobs() on the full item list before saving (write-time guard parity)', () => {
  // Buendel 2: Der Waechter laeuft im Mutator von updateMultisigDb, der Speicher wird erst nach dem Schreiben ersetzt.
  const updateIndex = createBlock.indexOf('await updateMultisigDb(');
  const guardIndex = createBlock.indexOf('expireStalePendingJobs([job, ...items])');
  const checkIndex = createBlock.indexOf('if (!saved.ok)');
  assert.ok(updateIndex > -1, 'the create route saves through updateMultisigDb');
  assert.ok(guardIndex > updateIndex, 'the guard call must run on the full item list inside the save mutator');
  assert.ok(checkIndex > guardIndex, 'the guard must run before the save result is checked');
});

test('F4: the create route responds with the post-guard job object, not the pre-guard reference', () => {
  const guardIndex = createBlock.indexOf('expireStalePendingJobs([job, ...items])');
  const valueIndex = createBlock.indexOf('value: next.find((j) => j.id === job.id) || job');
  const responseVarIndex = createBlock.indexOf('const responseJob = saved.value;');
  // F-3: die Antwort laeuft zusaetzlich durch withSanitizedSubmitResult (ohne envelope_xdr/result_xdr).
  // R-3: responseJob kommt als outcome.job aus dem Job-Lock (ohne Senden unveraendert, mit Senden das
  // geschriebene Ergebnis aus applySubmitOutcome).
  const respondIndex = createBlock.indexOf('res.json(withSanitizedSubmitResult(outcome.job));');
  assert.ok(createBlock.includes('if (!shouldSubmit) return { job: responseJob };'), 'ohne Senden antwortet die Route mit dem Objekt nach dem Waechter');
  assert.ok(guardIndex > -1, 'sanity: the guard call exists');
  assert.ok(valueIndex > guardIndex, 'the response job must be looked up from the guarded item list, after the guard ran');
  assert.ok(responseVarIndex > valueIndex, 'the response must use the job returned by the save, not the pre-guard object');
  assert.ok(respondIndex > -1, 'the route must respond with the post-guard object');
  assert.ok(!createBlock.includes('res.json(job);'), 'must no longer respond with the stale pre-guard `job` reference');
});

// --- GET /jobs (list) and GET /jobs/:id: read-time lifecycle overlay --------

const detailRouteIndex = serverSource.indexOf("app.get('/api/multisig/jobs/:id', async");
const mergeRouteIndex = serverSource.indexOf("app.post('/api/multisig/jobs/:id/merge-signed-xdr', (req, res) => withMultisigJobLock(req.params.id, async");
test('sanity: list, detail and merge routes exist in that order', () => {
  assert.ok(listRouteIndex > -1);
  assert.ok(detailRouteIndex > listRouteIndex);
  assert.ok(mergeRouteIndex > detailRouteIndex);
});
const listBlock = serverSource.slice(listRouteIndex, detailRouteIndex);
const detailBlock = serverSource.slice(detailRouteIndex, mergeRouteIndex);

test('the list route recomputes lifecycle status before applying the ?status= filter', () => {
  const annotateIndex = listBlock.indexOf('items = await annotateJobsLifecycleStatus(items, budget);');
  const statusFilterIndex = listBlock.indexOf('if (status) items = items.filter((j) => j.status === status);');
  assert.ok(annotateIndex > -1, 'the list route must call annotateJobsLifecycleStatus()');
  assert.ok(statusFilterIndex > -1 && annotateIndex < statusFilterIndex, 'annotation must run before the status filter sees the jobs');
});

test('the detail route recomputes lifecycle status before responding', () => {
  assert.ok(detailBlock.includes('await annotateJobsLifecycleStatus([job])'));
});

test('annotateJobsLifecycleStatus() never touches a job already in a final state', () => {
  const fnIndex = serverSource.indexOf('async function annotateJobsLifecycleStatus(items, budget = null)');
  assert.ok(fnIndex > -1, 'sanity: the helper exists');
  const fnBody = serverSource.slice(fnIndex, serverSource.indexOf('\n}', fnIndex));
  assert.ok(fnBody.includes('multisigFinalStatus.has(j.status)'), 'must check against the final-states set');
});

// --- merge route: reject already-final jobs before any Horizon lookup --------

const mergeBlock = serverSource.slice(mergeRouteIndex);

test('merge route backfills maxTimeUnix for jobs stored before the field existed', () => {
  assert.ok(mergeBlock.includes('job.maxTimeUnix = extractMaxTimeUnix(current.tx);'));
});

test('merge route rejects an already-final job with HTTP 409, before any Horizon lookup', () => {
  // F-2: submit_unclear ist nicht final, aber genauso gesperrt (sonst wuerde erneut gesendet).
  const finalCheckIndex = mergeBlock.indexOf('if (multisigFinalStatus.has(job.status) || job.status === SUBMIT_UNCLEAR_STATUS) {');
  const metaFetchIndex = mergeBlock.indexOf('fetchAccountMetaCached(net, job.accountId)');
  assert.ok(finalCheckIndex > -1, 'the already-final guard must exist');
  assert.ok(metaFetchIndex > -1 && finalCheckIndex < metaFetchIndex, 'the guard must precede the (Horizon-costing) account meta fetch');
  const guardSnippet = mergeBlock.slice(finalCheckIndex, finalCheckIndex + 200);
  assert.match(guardSnippet, /res\.status\(409\)\.json/, 'must be a hard 409 rejection, not a silent accept');
});

test('merge route computes lifecycle status against the live account sequence before merging signatures', () => {
  const lifecycleIndex = mergeBlock.indexOf('computeMultisigLifecycleStatus(current.tx, accountSequence,');
  const signatureMergeIndex = mergeBlock.indexOf('current.tx.signatures.push(sig);');
  assert.ok(lifecycleIndex > -1, 'the sequence/timebound check must exist');
  assert.ok(signatureMergeIndex > -1 && lifecycleIndex < signatureMergeIndex, 'the check must precede any signature being merged in');
});

test('merge route persists a lifecycle-dead status with HTTP 409 rather than silently accepting the signature', () => {
  const lifecycleIfIndex = mergeBlock.indexOf('if (lifecycleStatus) {');
  assert.ok(lifecycleIfIndex > -1);
  const branch = mergeBlock.slice(lifecycleIfIndex, lifecycleIfIndex + 1000);
  assert.match(branch, /res\.status\(409\)\.json/, 'must respond 409 for a lifecycle-dead job');
  assert.ok(branch.includes('await updateMultisigDb('), 'the corrected status must be persisted, not just returned');
  assert.ok(branch.indexOf('await updateMultisigDb(') < branch.indexOf('res.status(409)'), 'persisted before answering');
});

// --- merge route: submit-failure result-code mapping (TOCTOU safety net) -----

test('merge route maps a failed submission\'s Horizon result code to a lifecycle status (TOCTOU safety net)', () => {
  // Seit F-2 sendet submitJobTx() fuer Anlegen und Merge; nur der Merge bildet tx_bad_seq/tx_too_late ab.
  assert.ok(mergeBlock.includes('submitJobTx(current.tx, net, { mapLifecycleCodes: true })'), 'merge must submit with lifecycle mapping');
  const fnStart = serverSource.indexOf('async function submitJobTx(');
  const fnEnd = serverSource.indexOf('\n}\n', fnStart);
  assert.ok(fnStart > -1 && fnEnd > fnStart, 'submitJobTx must exist');
  const fnBlock = serverSource.slice(fnStart, fnEnd);
  const catchIndex = fnBlock.indexOf('} catch (submitErr) {');
  const unclearIndex = fnBlock.indexOf('if (isUnclearSubmitError(submitErr)) {');
  const mappedIndex = fnBlock.indexOf('const mapped = mapLifecycleCodes ? mapSubmitResultCodeToLifecycleStatus(resultCode) : null;');
  assert.ok(catchIndex > -1 && mappedIndex > -1);
  assert.ok(mappedIndex > catchIndex, 'the mapping must happen inside the submit-failure catch block');
  assert.ok(unclearIndex > catchIndex && unclearIndex < mappedIndex, 'F-2: an unclear result is decided before any rejection mapping');
  assert.ok(fnBlock.includes("return { status: mapped || 'submitted_failed', submittedResult: submitErrorResult(submitErr) };"), 'must fall back to submitted_failed only when nothing was mapped');
});

test('create route submits without lifecycle mapping (unchanged behaviour)', () => {
  assert.ok(serverSource.includes('submitJobTx(parsed.tx, net, { mapLifecycleCodes: false })'));
});

test('merge route runs expireStalePendingJobs() on the full item list before saving (write-time guard parity)', () => {
  assert.ok(mergeBlock.includes('expireStalePendingJobs(next)'), 'the guard runs on the full list inside the save mutator');
  assert.ok(!mergeBlock.includes('multisigDb.items ='), 'the merge route never assigns the in-memory list directly');
});
