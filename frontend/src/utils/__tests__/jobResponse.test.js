import { parseAccessToken, parseJob, parseServerTimestamp, readCheckFlag } from '../multisig/jobResponse.js';

describe('parseAccessToken (SGB-2)', () => {
  it.each([
    ['Node base64url', 'a'.repeat(20) + '-_' + 'B'.repeat(21), true],
    ['PHP hex', 'ab'.repeat(32), true],
    ['fehlend', undefined, false],
    ['null', null, false],
    ['leer', '', false],
    ['Leerraum', '   ', false],
    ['Objekt', { t: 1 }, false],
    ['zu kurz', 'abc', false],
    ['Leerzeichen innen', 'a'.repeat(20) + ' ' + 'a'.repeat(20), false],
  ])('%s', (_n, value, ok) => {
    expect(parseAccessToken(value) !== null).toBe(ok);
  });
});

describe('parseServerTimestamp (SGB-12)', () => {
  it.each([
    ['Node', '2026-12-14T10:00:00.000Z', Date.UTC(2026, 11, 14, 10)],
    ['PHP', '2026-12-14T10:00:00+00:00', Date.UTC(2026, 11, 14, 10)],
    ['PHP mit Offset', '2026-12-14T11:00:00+01:00', Date.UTC(2026, 11, 14, 10)],
    ['Schaltjahr', '2028-02-29T00:00:00Z', Date.UTC(2028, 1, 29)],
  ])('liest %s', (_n, value, expected) => {
    expect(parseServerTimestamp(value)).toBe(expected);
  });
  it.each(['0', '2026-02-30T10:00:00Z', '2027-02-29T00:00:00Z', '2026-12-14', '2026-12-14T24:00:00Z', 'not-a-date', '', null, {}, 1765706400000, '2026-12-14T10:00:00'])(
    'lehnt %s ab', (value) => { expect(parseServerTimestamp(value)).toBeNull(); },
  );
});

describe('readCheckFlag', () => {
  it.each([
    [{}, false], [{ f: false }, false], [{ f: true }, true], [{ f: null }, true], [{ f: 'false' }, true], [{ f: 0 }, true],
  ])('%j', (job, expected) => { expect(readCheckFlag(job, 'f')).toBe(expected); });
});

describe('parseJob', () => {
  const base = { id: 'job-1', txHash: 'h1', status: 'submit_unclear' };
  it('nimmt eine passende Antwort an und normalisiert Flags', () => {
    const r = parseJob({ ...base, ledgerCheckPending: null }, { expectedId: 'job-1', expectedHash: 'h1' });
    expect(r.ok).toBe(true);
    expect(r.job.ledgerCheckPending).toBe(true);
    expect(r.job.liveCheckIncomplete).toBe(false);
  });
  it('akzeptiert jobId statt id', () => {
    expect(parseJob({ jobId: 'job-1', txHash: 'h1', status: 'expired' }, { expectedId: 'job-1', expectedHash: 'h1' }).ok).toBe(true);
  });
  it.each([
    ['ohne ID', { txHash: 'h1', status: 'expired' }, 'id'],
    ['andere ID', { ...base, id: 'job-2' }, 'id'],
    ['ohne Hash', { id: 'job-1', status: 'expired' }, 'hash'],
    ['leerer Hash', { ...base, txHash: '' }, 'hash'],
    ['anderer Hash', { ...base, txHash: 'h2' }, 'hash'],
    ['unbekannter Status', { ...base, status: 'done' }, 'status'],
    ['leerer Status', { ...base, status: '' }, 'status'],
    ['Liste', [], 'not_object'],
    ['null', null, 'not_object'],
  ])('lehnt %s ab', (_n, data, reason) => {
    expect(parseJob(data, { expectedId: 'job-1', expectedHash: 'h1' })).toEqual({ ok: false, reason });
  });
});
