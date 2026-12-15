import { acceptMergeResponse, clarifiesOpenOutcome, classifyMergeError, interruptMergeOutcome, jobIsSignable, startMergeOutcome } from '../multisig/mergeOutcome.js';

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
  it.each([
    [{}, true], [{ status: 'pending_signatures' }, true], [{ status: 'ready_to_submit' }, true],
    [{ status: 'expired' }, false], [{ status: 'submit_unclear' }, false],
    [{ status: 'pending_signatures', ledgerCheckPending: true }, false], [{ status: 'pending_signatures', outcomeOpen: true }, false],
  ])('jobIsSignable %j', (d, expected) => {
    expect(jobIsSignable(d)).toBe(expected);
  });
});
