import { afterEach, describe, expect, it, vi } from 'vitest';
import { mergeSignedXdr } from '../multisigApi.js';

function mockResponse(status, body) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));
}

afterEach(() => vi.unstubAllGlobals());

describe('mergeSignedXdr', () => {
  it('reicht Fehlercode und Status des Backends weiter', async () => {
    mockResponse(400, { ok: false, error: 'account_mismatch' });
    await expect(mergeSignedXdr({ jobId: 'j', signedXdr: 'x' })).rejects.toMatchObject({ message: 'account_mismatch', status: 400 });
  });

  it('faellt ohne Fehlercode auf merge_failed zurueck', async () => {
    mockResponse(500, {});
    await expect(mergeSignedXdr({ jobId: 'j', signedXdr: 'x' })).rejects.toMatchObject({ message: 'multisig.jobs.merge_failed', status: 500 });
  });

  it('sendet das Token als Header', async () => {
    mockResponse(200, { status: 'pending_signatures' });
    await mergeSignedXdr({ jobId: 'j', signedXdr: 'x', accessToken: 'tok' });
    expect(fetch.mock.calls[0][1].headers['x-job-token']).toBe('tok');
  });
});

describe('Review SGB-8: Merge-Antworten', () => {
  it('behaelt den Backend-Code neben dem Text', async () => {
    mockResponse(500, { ok: false, error: 'multisig.jobs.save_failed_after_submit' });
    await expect(mergeSignedXdr({ jobId: 'j', signedXdr: 'x' })).rejects.toMatchObject({ code: 'multisig.jobs.save_failed_after_submit', status: 500 });
  });
  it('2xx mit unlesbarem JSON ist ein eigener Fehler, nie Erfolg', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{kaputt', { status: 200 })));
    await expect(mergeSignedXdr({ jobId: 'j', signedXdr: 'x' })).rejects.toMatchObject({ code: 'invalid_response', mayBeSent: true });
  });
  it('204 ohne Inhalt ist ebenso ungueltig', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    await expect(mergeSignedXdr({ jobId: 'j', signedXdr: 'x' })).rejects.toMatchObject({ code: 'invalid_response' });
  });
});
