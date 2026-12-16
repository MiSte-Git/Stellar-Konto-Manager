import { hasLedgerClarification, isResolvedClarification, isTxHash, parseAccessToken, parseJob, parseServerTimestamp, readCheckFlag } from '../multisig/jobResponse.js';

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

describe('parseJob: Widersprueche (SGC-9)', () => {
  const base = { id: 'job-1', txHash: 'h1', status: 'pending_signatures' };
  it.each([
    ['ok false', { ...base, ok: false }, 'not_ok'],
    ['ok null', { ...base, ok: null }, 'not_ok'],
    ['id und jobId verschieden', { ...base, jobId: 'job-2' }, 'id'],
    ['jobId verschieden ohne Erwartung', { id: 'A', jobId: 'B', txHash: 'h1', status: 'pending_signatures' }, 'id'],
  ])('%s', (_n, data, reason) => {
    const opts = data.id === 'A' ? {} : { expectedId: 'job-1', expectedHash: 'h1' };
    expect(parseJob(data, opts)).toEqual({ ok: false, reason });
  });
  it.each([
    ['ok true', { ...base, ok: true }], ['id gleich jobId', { ...base, jobId: 'job-1' }], ['nur jobId', { jobId: 'job-1', txHash: 'h1', status: 'expired' }],
  ])('Gegenprobe %s', (_n, data) => {
    expect(parseJob(data, { expectedId: 'job-1', expectedHash: 'h1' }).ok).toBe(true);
  });
});

describe('isResolvedClarification (SGC-2, gemeinsam mit der Liste)', () => {
  const at = '2026-12-15T10:00:00.000Z';
  it.each([
    [{ status: 'obsolete_seq', resolvedAt: at }, true], [{ status: 'expired', resolvedAt: '2026-12-15T10:00:00+00:00' }, true],
    [{ status: 'rejected', resolvedAt: at }, false], [{ status: 'obsolete_seq' }, false], [{ status: 'obsolete_seq', resolvedAt: '2026-02-30T10:00:00Z' }, false],
    [{ status: 'obsolete_seq', resolvedAt: at, ledgerCheckPending: true }, false], [{ status: 'expired', resolvedAt: at, liveCheckIncomplete: true }, false],
  ])('%j', (job, expected) => { expect(isResolvedClarification(job)).toBe(expected); });
});

describe('isTxHash (SGC-14)', () => {
  it.each([
    ['a'.repeat(64), true], ['0123456789abcdef'.repeat(4), true], ['A'.repeat(64), false], ['a'.repeat(63), false],
    ['a'.repeat(65), false], [' '.repeat(64), false], ['', false], [null, false], [{}, false], [`${'a'.repeat(63)}g`, false],
  ])('%j -> %s', (value, expected) => { expect(isTxHash(value)).toBe(expected); });
});

describe('isResolvedClarification: nur UTC-Formen der Server, nicht vor der Anlage (SGC-22)', () => {
  const base = { status: 'expired', createdAt: '2026-10-31T12:00:00Z' };
  it.each([
    ['Node', '2026-12-14T10:00:00.000Z', true], ['PHP', '2026-12-14T10:00:00+00:00', true], ['Z ohne ms (SGD-17)', '2026-12-14T10:00:00Z', false],
    ['+01:00', '2026-12-14T11:00:00+01:00', false], ['-23:59', '0100-01-01T00:00:00-23:59', false],
    ['Mikrosekunden +23:59', '2026-12-15T13:01:01.000001+23:59', false], ['Mikrosekunden Z', '2026-12-14T10:00:00.000001Z', false],
    ['vor createdAt', '2026-10-30T10:00:00.000Z', false], ['30. Februar', '2026-02-30T10:00:00Z', false],
  ])('%s', (_n, resolvedAt, expected) => {
    expect(isResolvedClarification({ ...base, resolvedAt })).toBe(expected);
  });
  it('ohne createdAt (Altjob) zaehlt nur die Form, ein unlesbares createdAt reicht nicht (SGD-17)', () => {
    expect(isResolvedClarification({ status: 'obsolete_seq', resolvedAt: '2026-12-14T10:00:00.000Z' })).toBe(true);
    expect(isResolvedClarification({ status: 'obsolete_seq', resolvedAt: '2026-12-14T10:00:00.000Z', createdAt: 'x' })).toBe(false);
    expect(isResolvedClarification({ status: 'expired', resolvedAt: '0100-01-01T00:00:00Z', createdAt: 'x' })).toBe(false);
    expect(isResolvedClarification({ status: 'expired', resolvedAt: '0100-01-01T00:00:00.000Z' })).toBe(true);
  });
});

describe('parseJob: Eintraege der Signerlisten (SGD-8)', () => {
  const base = { id: 'job-1', txHash: 'h1', status: 'pending_signatures' };
  it.each([
    ['signers [null]', { signers: [null] }], ['collectedSigners [null]', { collectedSigners: [null] }],
    ['declinedSigners Objekt', { declinedSigners: {} }], ['declinedSigners [1]', { declinedSigners: [1] }],
    ['publicKey Zahl', { signers: [{ publicKey: 5 }] }], ['Eintrag Liste', { missingSigners: [[]] }],
  ])('%s: verworfen', (_n, extra) => {
    expect(parseJob({ ...base, ...extra }, { expectedId: 'job-1', expectedHash: 'h1' })).toEqual({ ok: false, reason: 'signers' });
  });
  it.each([
    ['regulaer', { signers: [{ publicKey: 'GA', weight: 1 }], declinedSigners: [{ publicKey: 'GB', reason: 'x' }] }],
    ['Altjob ohne publicKey im Eintrag', { collectedSigners: [{ weight: 1 }] }],
    ['Listen fehlen', {}],
  ])('Gegenprobe %s', (_n, extra) => {
    expect(parseJob({ ...base, ...extra }, { expectedId: 'job-1', expectedHash: 'h1' }).ok).toBe(true);
  });
});

// Review SGE-14: ein mitgeliefertes createdAt (auch null oder leer) muss lesbar sein; nur ein fehlendes Feld ist ein Altjob.
describe('isResolvedClarification: createdAt null oder leer belegt nichts (SGE-14)', () => {
  const at = '2026-12-14T10:00:00.000Z';
  it.each([['null', null], ['leer', ''], ['unlesbar', 'x']])('createdAt %s', (_n, createdAt) => {
    expect(isResolvedClarification({ status: 'expired', resolvedAt: at, createdAt })).toBe(false);
    expect(isResolvedClarification({ status: 'expired', resolvedAt: '0100-01-01T00:00:00.000Z', createdAt })).toBe(false);
  });
  it('Gegenprobe: fehlendes Feld und undefined zaehlen nur die Form', () => {
    expect(isResolvedClarification({ status: 'expired', resolvedAt: at })).toBe(true);
    expect(isResolvedClarification({ status: 'expired', resolvedAt: at, createdAt: undefined })).toBe(true);
  });
});

// Review SGE-1, SGE-2: belegte Ledger-Klaerung fuer Detail und Listenstand, gleiche Regeln wie resolvedAt.
describe('hasLedgerClarification (SGE-1, SGE-2)', () => {
  const created = '2026-12-14T09:00:00.000Z';
  it.each([
    ['Node', { ledgerCheckedAt: '2026-12-14T10:00:00.000Z', createdAt: created }, true],
    ['PHP', { ledgerCheckedAt: '2026-12-14T10:00:00+00:00', createdAt: '2026-12-14T09:00:00+00:00' }, true],
    ['Altjob ohne createdAt', { ledgerCheckedAt: '2026-12-14T10:00:00.000Z' }, true],
    ['fehlt', { createdAt: created }, false],
    ['nacktes Z', { ledgerCheckedAt: '2026-12-14T10:00:00Z', createdAt: created }, false],
    ['anderer Offset', { ledgerCheckedAt: '2026-12-14T11:00:00+01:00', createdAt: created }, false],
    ['vor der Anlage', { ledgerCheckedAt: '2026-12-14T08:00:00.000Z', createdAt: created }, false],
    ['createdAt null', { ledgerCheckedAt: '2026-12-14T10:00:00.000Z', createdAt: null }, false],
    ['ledgerCheckPending', { ledgerCheckedAt: '2026-12-14T10:00:00.000Z', createdAt: created, ledgerCheckPending: true }, false],
    ['liveCheckIncomplete', { ledgerCheckedAt: '2026-12-14T10:00:00.000Z', createdAt: created, liveCheckIncomplete: true }, false],
    ['Flag als Text', { ledgerCheckedAt: '2026-12-14T10:00:00.000Z', createdAt: created, ledgerCheckPending: 'false' }, false],
    ['Flags false', { ledgerCheckedAt: '2026-12-14T10:00:00.000Z', createdAt: created, ledgerCheckPending: false, liveCheckIncomplete: false }, true],
  ])('%s', (_n, job, expected) => {
    expect(hasLedgerClarification({ status: 'expired', ...job })).toBe(expected);
  });
  it('kein Objekt', () => {
    expect(hasLedgerClarification(null)).toBe(false);
    expect(hasLedgerClarification(undefined)).toBe(false);
  });
  it('resolvedAt ersetzt ledgerCheckedAt nicht', () => {
    expect(hasLedgerClarification({ status: 'expired', resolvedAt: '2026-12-14T10:00:00.000Z' })).toBe(false);
  });
});
