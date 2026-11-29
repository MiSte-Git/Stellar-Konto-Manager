import { NotFoundError } from '@stellar/stellar-sdk';
import {
  ERROR_TTL_MS, cachedIssuerHomeDomain, cleanHomeDomain, clearIssuerHomeDomainCache, isRetryDue, loadIssuerHomeDomain,
} from '../issuerHomeDomains.js';

const ISSUER = 'GCTAWY73CNMLONWUID7TMJT55NW4MS2MHMW26O222UGG2PRFE6ZXEH7N';
const OTHER = 'GDEUQ2MX3YXMITFOTC3CO3GW5V3XE3IVG7JKLZZAOZ7WFYIN256INDUS';

describe('issuerHomeDomains', () => {
  beforeEach(() => { clearIssuerHomeDomainCache(); vi.useRealTimers(); });

  it('laedt je Netz und Issuer einmal, teilt laufende Abfragen, getrennt nach Netz', async () => {
    const server = { loadAccount: vi.fn(async () => ({ home_domain: 'Centre.IO' })) };
    const [a, b] = await Promise.all([
      loadIssuerHomeDomain('PUBLIC', ISSUER, { server }),
      loadIssuerHomeDomain('PUBLIC', ISSUER, { server }),
    ]);
    expect(a).toEqual({ status: 'ok', domain: 'centre.io' });
    expect(b).toBe(a);
    await loadIssuerHomeDomain('PUBLIC', ISSUER, { server });
    expect(server.loadAccount).toHaveBeenCalledTimes(1);
    expect(cachedIssuerHomeDomain('TESTNET', ISSUER)).toBeNull();
    await loadIssuerHomeDomain('TESTNET', ISSUER, { server });
    expect(server.loadAccount).toHaveBeenCalledTimes(2);
  });

  it('Konto nicht im Netz: missing ohne Domain; Fehler: error, bleibt bis zum neuen Versuch nach ERROR_TTL_MS', async () => {
    const notFound = { loadAccount: vi.fn(async () => { throw new NotFoundError('nf', {}); }) };
    expect(await loadIssuerHomeDomain('PUBLIC', ISSUER, { server: notFound })).toEqual({ status: 'missing', domain: '' });

    vi.useFakeTimers({ toFake: ['Date'] });
    const down = { loadAccount: vi.fn(async () => { throw new Error('net'); }) };
    expect((await loadIssuerHomeDomain('PUBLIC', OTHER, { server: down })).status).toBe('error');
    expect((await loadIssuerHomeDomain('PUBLIC', OTHER, { server: down })).status).toBe('error');
    expect(down.loadAccount).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + ERROR_TTL_MS + 1);
    // Review HD-6: Der abgelaufene Fehler bleibt lesbar (kein Zurueck auf noch nicht geladen), ist aber faellig
    expect(cachedIssuerHomeDomain('PUBLIC', OTHER).status).toBe('error');
    expect(isRetryDue(cachedIssuerHomeDomain('PUBLIC', OTHER))).toBe(true);
    const up = { loadAccount: vi.fn(async () => ({ home_domain: 'x.org' })) };
    expect(await loadIssuerHomeDomain('PUBLIC', OTHER, { server: up })).toEqual({ status: 'ok', domain: 'x.org' });
  });

  it('ungueltiger Issuer laedt nichts', async () => {
    const server = { loadAccount: vi.fn() };
    expect((await loadIssuerHomeDomain('PUBLIC', 'GABC', { server })).status).toBe('error');
    expect(server.loadAccount).not.toHaveBeenCalled();
  });

  it('cleanHomeDomain: nur ASCII-Hostnamen, sonst leer', () => {
    expect(cleanHomeDomain(' Example.COM ')).toBe('example.com');
    expect(cleanHomeDomain('xn--80ak6aa92e.com')).toBe('xn--80ak6aa92e.com');
    expect(cleanHomeDomain('аpple.com')).toBe(''); // kyrillisches a
    expect(cleanHomeDomain('a b.com')).toBe('');
    expect(cleanHomeDomain('x\u0000.com')).toBe('');
    expect(cleanHomeDomain(42)).toBe('');
    expect(cleanHomeDomain('a'.repeat(254))).toBe('');
  });
});
