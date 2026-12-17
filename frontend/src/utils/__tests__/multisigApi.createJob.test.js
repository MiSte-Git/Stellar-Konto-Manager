// Review DD-2/DD-3: createMultisigJobFromXdr mit Zeitlimit. Ohne Antwort Fehler mit Code job_create_timeout und dem
// Text-Schluessel als message (Ausgang offen), mit Antwort unveraendert.
import { createMultisigJobFromXdr } from '../multisigApi.js';
import { JOB_CREATE_TIMEOUT_MS } from '../multisig/jobCreateTimeout.js';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('createMultisigJobFromXdr', () => {
  it('bricht nach dem Zeitlimit ab (Gegenprobe kurz davor noch offen)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fetchMock = vi.fn((_url, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    vi.stubGlobal('fetch', fetchMock);
    let settled = null;
    const p = createMultisigJobFromXdr({ network: 'testnet', accountId: 'G', txXdr: 'X' }).then(
      () => { settled = 'ok'; },
      (e) => { settled = e; },
    );
    await vi.advanceTimersByTimeAsync(JOB_CREATE_TIMEOUT_MS - 1);
    expect(settled).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(settled.code).toBe('job_create_timeout');
    expect(settled.message).toBe('multisig:errors.jobCreateTimeout');
  });

  it('mit Antwort wie bisher; das Zeitlimit wird aufgeraeumt', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ id: 'j1', txHash: 'h' }) })));
    const job = await createMultisigJobFromXdr({ network: 'testnet', accountId: 'G', txXdr: 'X' });
    expect(job).toMatchObject({ id: 'j1', hash: 'h', xdr: 'X' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('Buendel 2 Punkt 4: schickt kein createdBy mehr mit (nur Netz, Konto und XDR)', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ id: 'j1', txHash: 'h' }) }));
    vi.stubGlobal('fetch', fetchMock);
    await createMultisigJobFromXdr({ network: 'testnet', accountId: 'G', txXdr: 'X' });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toEqual({ network: 'testnet', accountId: 'G', txXdr: 'X' });
    expect(body).not.toHaveProperty('createdBy');
  });
});

// Review SGG-10: 2xx ohne gueltige, eindeutige Job-ID: kein Fehler create_failed (der Job kann angelegt sein), sondern
// offener Anlageausgang ohne ID, Token und Werte aus der Antwort; XDR das gesendete. Gegenprobe mit den ID-Formen
// beider Server.
describe('createMultisigJobFromXdr: Antwort ohne gueltige Job-ID (SGG-10)', () => {
  const respond = (status, body) => vi.stubGlobal('fetch', vi.fn(async () => (status === 204
    ? new Response(null, { status })
    : new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }))));
  afterEach(() => vi.unstubAllGlobals());
  it.each([
    ['leeres Objekt', 200, {}],
    ['204 ohne Inhalt', 204, null],
    ['kaputtes JSON', 200, '{x'],
    ['null', 200, 'null'],
    ['ID kein Text', 200, { id: 7, accessToken: 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' }],
    ['leere ID', 200, { id: '  ' }],
    ['Leerzeichen am Rand', 200, { id: ' job-1 ', status: 'submitted_success' }],
    ['widerspruechliche IDs', 200, { id: 'job-1', jobId: 'job-9', txHash: 'f'.repeat(64) }],
  ])('%s: offener Ausgang', async (_n, status, body) => {
    respond(status, body);
    const job = await createMultisigJobFromXdr({ network: 'testnet', accountId: 'G', txXdr: 'LOKAL' });
    expect(job).toEqual({
      id: '', outcomeOpen: true, hash: '', xdr: 'LOKAL', requiredWeight: null, collectedSigners: [], accessToken: '',
      status: '', submitReason: '',
    });
  });
  it.each([
    ['Node UUID', { id: '3f2b8c1e-9d4a-4b7e-8c21-5a6f0e9d1b37' }],
    ['Node Rueckfall als jobId', { jobId: 'lq8x2k-9f3a1b2c' }],
    ['PHP 24 Hex', { id: '0123456789abcdef01234567', jobId: '0123456789abcdef01234567' }],
  ])('Gegenprobe %s: Job mit ID', async (_n, body) => {
    respond(200, body);
    const job = await createMultisigJobFromXdr({ network: 'testnet', accountId: 'G', txXdr: 'LOKAL' });
    expect(job.id).toBe(body.id || body.jobId);
    expect(job.outcomeOpen).toBeUndefined();
  });
});
