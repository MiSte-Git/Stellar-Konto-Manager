import { afterEach, describe, expect, it, vi } from 'vitest';
import { declineMultisigJob, deleteMultisigJob, getPendingMultisigJob } from '../multisigApi.js';

// Review SGC-16: echte API-Huelle, fetch als Attrappe.
const respond = (status, body) => {
  const fetchMock = vi.fn(async () => (status === 204
    ? new Response(null, { status })
    : new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};
afterEach(() => vi.unstubAllGlobals());

describe('Review SGC-16: GET behaelt den HTTP-Status', () => {
  it.each([[403], [404], [500]])('%i: Status bleibt am Fehler', async (status) => {
    respond(status, { ok: false, error: 'forbidden' });
    await expect(getPendingMultisigJob('j', 'tok')).rejects.toMatchObject({ status });
  });
  it('kaputtes 2xx: Code invalid_response', async () => {
    respond(200, '{x');
    await expect(getPendingMultisigJob('j', 'tok')).rejects.toMatchObject({ code: 'invalid_response' });
  });
});

describe('Review SGC-16: Ablehnen und Loeschen zaehlen nur ok:true mit vereinbarten Feldern', () => {
  const decline = () => declineMultisigJob('j', 'G', 's', 'c', 'Grund');
  const remove = () => deleteMultisigJob('j', 'G', 's', 'c');
  it.each([
    ['leere 204', 204, null],
    ['kaputtes JSON', 200, '{x'],
    ['ok false', 200, { ok: false, status: 'pending_signatures', declinedSigners: [] }],
    ['ohne ok', 200, { status: 'pending_signatures', declinedSigners: [] }],
    ['ohne declinedSigners', 200, { ok: true, status: 'pending_signatures' }],
    ['Status kein Text', 200, { ok: true, status: 1, declinedSigners: [] }],
  ])('Ablehnen, %s: invalid_response, kein Erfolg', async (_n, status, body) => {
    respond(status, body);
    await expect(decline()).rejects.toMatchObject({ code: 'invalid_response', mayBeDone: true });
  });
  it('Ablehnen Gegenprobe: regulaere Antwort beider Server', async () => {
    respond(200, { ok: true, status: 'rejected', declinedSigners: [{ publicKey: 'G' }] });
    await expect(decline()).resolves.toMatchObject({ ok: true, status: 'rejected' });
  });
  it.each([
    ['leere 204', 204, null],
    ['kaputtes JSON', 200, '{x'],
    ['ok false', 200, { ok: false }],
    ['leeres Objekt', 200, {}],
  ])('Loeschen, %s: invalid_response, kein Erfolg', async (_n, status, body) => {
    respond(status, body);
    await expect(remove()).rejects.toMatchObject({ code: 'invalid_response' });
  });
  it('Loeschen Gegenprobe: { ok: true }', async () => {
    respond(200, { ok: true });
    await expect(remove()).resolves.toEqual({ ok: true });
  });
  it('Fehlerantwort behaelt Status, Fehlercode und Wartezeit', async () => {
    respond(429, { ok: false, error: 'too_many_requests', retryAfter: 12 });
    await expect(remove()).rejects.toMatchObject({ status: 429, message: 'too_many_requests', retryAfter: 12 });
  });
});

describe('Review SGD-12, SGD-13: Ablehnung nur mit eigenem Eintrag, GET-Fehler benannt', () => {
  const decline = () => declineMultisigJob('j', 'GME', 's', 'c', 'Grund');
  it.each([
    ['leere Liste, offen', { ok: true, status: 'pending_signatures', declinedSigners: [] }],
    ['leere Liste, gesendet', { ok: true, status: 'submitted_success', declinedSigners: [] }],
    ['leere Liste, abgelehnt', { ok: true, status: 'rejected', declinedSigners: [] }],
    ['nur fremder Signer', { ok: true, status: 'pending_signatures', declinedSigners: [{ publicKey: 'GOTHER' }] }],
    ['null als Element', { ok: true, status: 'rejected', declinedSigners: [null] }],
    ['leerer Status', { ok: true, status: '', declinedSigners: [{ publicKey: 'GME' }] }],
    ['gesendet als Folgestatus', { ok: true, status: 'submitted_success', declinedSigners: [{ publicKey: 'GME' }] }],
  ])('%s: invalid_response', async (_n, body) => {
    respond(200, body);
    await expect(decline()).rejects.toMatchObject({ code: 'invalid_response' });
  });
  it.each([
    ['Job bleibt offen', { ok: true, status: 'pending_signatures', declinedSigners: [{ publicKey: 'GME' }] }],
    ['Job abgelehnt', { ok: true, status: 'rejected', declinedSigners: [{ publicKey: 'GOTHER' }, { publicKey: 'GME' }] }],
  ])('Gegenprobe %s', async (_n, body) => {
    respond(200, body);
    await expect(decline()).resolves.toMatchObject({ ok: true });
  });
  it('GET-Fehler heisst get_failed, nicht create_failed', async () => {
    respond(500, { ok: false });
    await expect(getPendingMultisigJob('j', 'tok')).rejects.toMatchObject({ message: 'multisig.jobs.get_failed', status: 500 });
  });
});
