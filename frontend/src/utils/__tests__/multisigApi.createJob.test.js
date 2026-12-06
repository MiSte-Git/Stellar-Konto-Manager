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
