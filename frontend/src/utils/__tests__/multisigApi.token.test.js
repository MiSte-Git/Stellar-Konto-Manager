import { afterEach, describe, expect, it, vi } from 'vitest';
import { getMultisigJobAccessToken, getPendingMultisigJob } from '../multisigApi.js';

const respond = (status, body) => vi.stubGlobal('fetch', vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })));
afterEach(() => vi.unstubAllGlobals());

describe('Review SGB-2: Token-Antwort', () => {
  it.each([
    ['ohne Feld', {}],
    ['null', { accessToken: null }],
    ['leer (PHP Altjob)', { accessToken: '' }],
    ['Leerraum', { accessToken: '   ' }],
    ['Objekt', { accessToken: { t: 1 } }],
    ['kaputtes JSON', '{x'],
  ])('%s: Fehler statt Erfolg', async (_n, body) => {
    respond(200, body);
    await expect(getMultisigJobAccessToken('j', 'G', 's', 'c')).rejects.toMatchObject({ code: 'invalid_response' });
  });
  it.each([
    ['Node base64url', 'A'.repeat(43)],
    ['PHP hex', 'ab'.repeat(32)],
  ])('Gegenprobe %s: Token wird geliefert', async (_n, token) => {
    respond(200, { accessToken: token });
    await expect(getMultisigJobAccessToken('j', 'G', 's', 'c')).resolves.toBe(token);
  });
  it('Fehler des Backends behalten Status und Code', async () => {
    respond(403, { ok: false, error: 'forbidden' });
    await expect(getMultisigJobAccessToken('j', 'G', 's', 'c')).rejects.toMatchObject({ status: 403, code: 'forbidden' });
  });
});

describe('Review SGB-8: Job-Abruf', () => {
  it('2xx mit unlesbarem JSON ist ein Fehler', async () => {
    respond(200, '{x');
    await expect(getPendingMultisigJob('j', 't')).rejects.toMatchObject({ code: 'invalid_response' });
  });
  it('Gegenprobe: gueltige Antwort', async () => {
    respond(200, { id: 'j', status: 'expired' });
    await expect(getPendingMultisigJob('j', 't')).resolves.toEqual({ id: 'j', status: 'expired' });
  });
});
