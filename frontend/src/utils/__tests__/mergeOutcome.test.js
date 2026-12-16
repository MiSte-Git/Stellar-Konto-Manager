import { acceptMergeResponse, clarifiesOpenOutcome, classifyMergeError, interruptMergeOutcome, isSubmitUnclearError, jobIsSignable, signerOutcome, startMergeOutcome } from '../multisig/mergeOutcome.js';

const job = { jobId: 'job-1', expectedJob: { txHash: 'h1' }, accessToken: 't' };

describe('mergeOutcome (Review SGB Baustein 3)', () => {
  it('Unterbrechung nur waehrend posting', () => {
    const op = startMergeOutcome(job, ['GA']);
    expect(interruptMergeOutcome(op)).toBe(true);
    expect(op.interrupted).toBe(true);
    op.phase = 'ended';
    expect(interruptMergeOutcome(op)).toBe(false);
    expect(interruptMergeOutcome(null)).toBe(false);
  });
  it.each([
    [{ code: 'job_integrity' }, 'rejected'],
    [{ status: 400 }, 'rejected'], [{ status: 403 }, 'rejected'], [{ status: 404 }, 'rejected'], [{ status: 422 }, 'rejected'],
    [{ status: 409 }, 'unknown'], [{ status: 500 }, 'unknown'], [{ status: 502 }, 'unknown'],
    [{ code: 'invalid_response', status: 200 }, 'unknown'], [new Error('Failed to fetch'), 'unknown'],
  ])('classifyMergeError %j', (e, expected) => {
    expect(classifyMergeError(e, 'job_integrity')).toBe(expected);
  });
  it('acceptMergeResponse verlangt ID und lokalen Hash', () => {
    const op = startMergeOutcome(job);
    expect(acceptMergeResponse(op, { id: 'job-1', txHash: 'h1', status: 'pending_signatures' })).not.toBeNull();
    expect(acceptMergeResponse(op, { txHash: 'h1', status: 'pending_signatures' })).toBeNull();
    expect(acceptMergeResponse(op, { id: 'job-1', txHash: 'h2', status: 'pending_signatures' })).toBeNull();
    expect(acceptMergeResponse(op, { id: 'job-1', txHash: 'h1', status: 'weird' })).toBeNull();
    expect(acceptMergeResponse(startMergeOutcome({ jobId: 'job-1' }), { id: 'job-1', txHash: 'h1', status: 'expired' })).toBeNull();
  });
  it.each([
    [{ status: 'submitted_success' }, true],
    [{ status: 'submit_unclear', ledgerCheckPending: true }, false],
    [{ status: 'submit_unclear', liveCheckIncomplete: true }, false],
    [{ status: 'pending_signatures', collectedSigners: [] }, false],
    [{ status: 'pending_signatures', collectedSigners: [{ publicKey: 'GA' }] }, true],
    [{ status: 'expired' }, true],
  ])('clarifiesOpenOutcome %j', (j, expected) => {
    expect(clarifiesOpenOutcome(j, ['GA'])).toBe(expected);
  });
  // Review SGC-8, SGC-9: fehlender Status, unvollstaendige Pruefung oder fehlendes Token geben nie frei.
  const TOKEN = `tok_${'x'.repeat(32)}`;
  it.each([
    [{ accessToken: TOKEN }, false], [{ status: 'pending_signatures', accessToken: TOKEN }, true],
    [{ status: 'ready_to_submit', accessToken: TOKEN }, true],
    [{ status: 'expired', accessToken: TOKEN }, false], [{ status: 'submit_unclear', accessToken: TOKEN }, false],
    [{ status: 'pending_signatures', ledgerCheckPending: true, accessToken: TOKEN }, false],
    [{ status: 'pending_signatures', liveCheckIncomplete: true, accessToken: TOKEN }, false],
    [{ status: 'pending_signatures', outcomeOpen: true, accessToken: TOKEN }, false],
    [{ status: 'pending_signatures' }, false], [{ status: 'pending_signatures', accessToken: 'tok' }, false],
    [{ status: 'pending_signatures', accessToken: { v: TOKEN } }, false],
  ])('jobIsSignable %j', (d, expected) => {
    expect(jobIsSignable(d)).toBe(expected);
  });

  // Review SGC-2: Nach ausdruecklichem submit_unclear klaert ein Endzustand nur mit belastbarer Klaerung.
  const at = '2026-12-15T10:00:00.000Z';
  it.each([
    [{ status: 'expired' }, false], [{ status: 'obsolete_seq' }, false], [{ status: 'rejected' }, false],
    [{ status: 'rejected', resolvedAt: at }, false], [{ status: 'obsolete_seq', resolvedAt: '0' }, false],
    [{ status: 'obsolete_seq', resolvedAt: at }, true], [{ status: 'expired', resolvedAt: '2026-12-15T10:00:00+00:00' }, true],
    [{ status: 'obsolete_seq', resolvedAt: at, ledgerCheckPending: true }, false],
    [{ status: 'submitted_failed' }, true], [{ status: 'submit_unclear' }, true],
    // Review SGD-4: ein offener Stand klaert ein ausdrueckliches submit_unclear nie, auch mit eigener Signatur.
    [{ status: 'pending_signatures', collectedSigners: [{ publicKey: 'GA' }] }, false],
    [{ status: 'ready_to_submit', collectedSigners: [{ publicKey: 'GA' }] }, false],
  ])('clarifiesOpenOutcome nach submit_unclear %j', (j, expected) => {
    expect(clarifiesOpenOutcome(j, ['GA'], { submitUnclear: true })).toBe(expected);
  });
  it.each([[{ status: 'expired' }], [{ status: 'obsolete_seq' }], [{ status: 'rejected' }]])(
    'clarifiesOpenOutcome ohne submit_unclear zeigt den Endzustand %j',
    (j) => { expect(clarifiesOpenOutcome(j, ['GA'])).toBe(true); },
  );
  it('isSubmitUnclearError erkennt Code und Meldung', () => {
    expect(isSubmitUnclearError({ code: 'submit_unclear' })).toBe(true);
    expect(isSubmitUnclearError(new Error('submit_unclear'))).toBe(true);
    expect(isSubmitUnclearError({ status: 409, code: 'expired' })).toBe(false);
    expect(isSubmitUnclearError(null)).toBe(false);
  });
  it('classifyMergeError mit mehreren lokalen Codes', () => {
    expect(classifyMergeError({ code: 'job_access_missing' }, ['job_integrity', 'job_access_missing'])).toBe('rejected');
    expect(classifyMergeError({ code: 'other', status: 409 }, ['job_integrity', 'job_access_missing'])).toBe('unknown');
  });

  // Review SGC-7: Annahme der eigenen Signatur.
  it.each([
    ['neu aufgenommen', [], [{ publicKey: 'GA' }], { accepted: true, newSignature: true }],
    ['schon vorhanden', [{ publicKey: 'GA' }], [{ publicKey: 'GA' }], { accepted: true, newSignature: false }],
    ['herausgefiltert', [], [], { accepted: false, newSignature: false }],
    ['zwischenzeitlich entfernt', [{ publicKey: 'GA' }], [{ publicKey: 'GB' }], { accepted: false, newSignature: false }],
    ['Antwort ohne Liste', [], undefined, { accepted: false, newSignature: false }],
  ])('signerOutcome %s', (_n, before, after, expected) => {
    expect(signerOutcome(before, after, ['GA'])).toEqual(expected);
  });
  it('signerOutcome ohne eigene Keys ist nie angenommen', () => {
    expect(signerOutcome([], [{ publicKey: 'GA' }], [])).toEqual({ accepted: false, newSignature: false });
  });
});
