// TO-8: Trustlines vergleichen loescht nicht mehr selbst (Attrappe mit Secret-Abfrage entfernt), sondern gibt die
// Schluessel der loeschbaren gemeinsamen Trustlines an Meine Trustlines weiter. Fail-closed: ohne geladene Pool-Nutzung
// nichts vorwaehlen. Review T8: eigenes Konto, Zielfeld-Aenderung, Netz- und Kontowechsel, Server je Netz, Live-Region.
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Keypair } from '@stellar/stellar-sdk';
import i18n from '../../i18n.js';
import CompareTrustlines from '../CompareTrustlines.jsx';
import { commonTrustlines, compareStatus } from '../compareTrustlinesStatus.js';

const hoisted = vi.hoisted(() => ({ usage: null, usageCalls: [], servers: [] }));
vi.mock('../liquidity/hooks/usePoolTrustlineUsage.js', () => ({
  default: (publicKey, network) => {
    hoisted.usageCalls.push({ publicKey, network });
    return publicKey ? hoisted.usage : { status: 'idle', bound: new Map(), reload: () => {} };
  },
}));
vi.mock('../../utils/stellar/stellarUtils.js', async (importOriginal) => {
  const orig = await importOriginal();
  return {
    ...orig,
    getHorizonServerForNetwork: (network) => {
      const server = { network };
      hoisted.servers.push(server);
      return server;
    },
  };
});

const SOURCE = Keypair.random().publicKey();
const OTHER_SOURCE = Keypair.random().publicKey();
const DEST = Keypair.random().publicKey();
const DEST2 = Keypair.random().publicKey();
const ISS_A = Keypair.random().publicKey();
const ISS_B = Keypair.random().publicKey();
const ISS_C = Keypair.random().publicKey();
const tl = (code, issuer, balance) => ({ assetCode: code, assetIssuer: issuer, assetBalance: balance });

const FREE = tl('FREE', ISS_A, '0.0000000');
const RICH = tl('RICH', ISS_B, '5.0000000');
const POOLED = tl('POOL', ISS_C, '0.0000000');
const ONLY_SOURCE = tl('MINE', ISS_A, '0.0000000');

const ready = (boundKeys = []) => ({ status: 'ready', bound: new Map(boundKeys.map((k) => [k, [{}]])), reload: vi.fn() });

function makeProps(overrides = {}) {
  return {
    sourcePublicKey: SOURCE,
    network: 'PUBLIC',
    destinationPublicKey: DEST,
    setDestinationPublicKey: vi.fn(),
    setError: vi.fn(),
    setResults: vi.fn(),
    loadTrustlines: vi.fn(async (pk) => (pk === SOURCE ? [FREE, RICH, POOLED, ONLY_SOURCE] : [FREE, RICH, POOLED])),
    onOpenInTrustlines: vi.fn(),
    setMenuSelection: vi.fn(),
    menuSelection: 'compare',
    isLoading: false,
    setIsLoading: vi.fn(),
    ...overrides,
  };
}
const ui = (props) => <I18nextProvider i18n={i18n}><CompareTrustlines {...props} /></I18nextProvider>;
function setup(overrides = {}) {
  const props = makeProps(overrides);
  return { props, ...render(ui(props)) };
}

const compare = async () => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Trustlines vergleichen' })); });
};
const statuses = () => within(screen.getByTestId('compare-table')).getAllByRole('row').slice(1).map((r) => r.getAttribute('data-status'));

beforeEach(async () => {
  await i18n.changeLanguage('de');
  hoisted.usage = ready([`POOL:${ISS_C}`]);
  hoisted.usageCalls = [];
  hoisted.servers = [];
  window.localStorage.clear();
});

describe('compareTrustlinesStatus', () => {
  it('gemeinsame Trustlines nach Code und Issuer, Status nach Bestand und Pool-Bindung', () => {
    expect(commonTrustlines([FREE, ONLY_SOURCE], [tl('FREE', ISS_A, '1'), tl('MINE', ISS_B, '0')])).toEqual([FREE]);
    const usage = ready([`POOL:${ISS_C}`]);
    expect(compareStatus(FREE, usage)).toBe('deletable');
    expect(compareStatus(tl('X', ISS_A, '0'), usage)).toBe('deletable');
    expect(compareStatus(RICH, usage)).toBe('hasBalance');
    expect(compareStatus(tl('X', ISS_A, '0.0000001'), usage)).toBe('hasBalance');
    expect(compareStatus(tl('X', ISS_A, undefined), usage)).toBe('hasBalance');
    expect(compareStatus(POOLED, usage)).toBe('bound');
    expect(compareStatus(FREE, { status: 'loading' })).toBe('checking');
    expect(compareStatus(FREE, { status: 'idle' })).toBe('checking');
    expect(compareStatus(FREE, { status: 'error' })).toBe('unknown');
    expect(compareStatus(RICH, { status: 'error' })).toBe('hasBalance');
  });
});

describe('CompareTrustlines (TO-8)', () => {
  it('zeigt gemeinsame Trustlines mit Status und gibt nur die Schluessel der loeschbaren weiter', async () => {
    const { props } = setup();
    await compare();
    const table = await screen.findByTestId('compare-table');
    expect(statuses()).toEqual(['deletable', 'hasBalance', 'bound']);
    expect(table).not.toHaveTextContent('MINE');
    const heading = screen.getByRole('heading', { name: `3 gemeinsame Trustlines mit ${DEST.slice(0, 4)}…${DEST.slice(-4)}` });
    expect(table).toHaveAttribute('aria-labelledby', heading.id);
    expect(within(table).getByRole('rowheader', { name: 'FREE' })).toBeInTheDocument();
    expect(screen.getByTestId('compare-summary')).toHaveTextContent('1 davon ist in deinem Konto löschbar');
    expect(hoisted.usageCalls.at(-1)).toEqual({ publicKey: SOURCE, network: 'PUBLIC' });
    expect(props.setResults).toHaveBeenCalledWith([]);
    const open = screen.getByTestId('compare-open-trustlines');
    expect(open).toHaveTextContent('In Meine Trustlines öffnen (1 vorgewählt)');
    fireEvent.click(open);
    expect(props.onOpenInTrustlines).toHaveBeenCalledWith([`FREE:${ISS_A}`]);
  });

  it('laedt beide Konten ueber den Server des Netzes der Ansicht (T8-6)', async () => {
    const { props } = setup({ network: 'TESTNET' });
    await compare();
    await screen.findByTestId('compare-table');
    expect(props.loadTrustlines).toHaveBeenCalledTimes(2);
    for (const [, server] of props.loadTrustlines.mock.calls) expect(server).toEqual({ network: 'TESTNET' });
  });

  it('keine Secret-Abfrage und nur die erwarteten Knoepfe', async () => {
    const { container } = setup();
    await compare();
    await screen.findByTestId('compare-table');
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(screen.queryByText(/Secret Key/i)).toBeNull();
    const names = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent.trim());
    const expected = ['Trustlines vergleichen', 'In Meine Trustlines öffnen (1 vorgewählt)'];
    const known = names.filter((n) => expected.includes(n));
    expect(known).toEqual(expected);
    // Uebrige Knoepfe gehoeren zum Adressfeld und zum Menuekopf, keiner loescht Trustlines oder bestaetigt.
    expect(names.filter((n) => !expected.includes(n) && /trustline|bestätig|^ja$|entfern/i.test(n))).toEqual([]);
  });

  it('Pool-Nutzung noch nicht geladen: nichts vorgewaehlt, Knopf gesperrt', async () => {
    hoisted.usage = { status: 'loading', bound: new Map(), reload: vi.fn() };
    const { props } = setup();
    await compare();
    await screen.findByTestId('compare-table');
    expect(statuses()).toEqual(['checking', 'hasBalance', 'checking']);
    expect(screen.getByTestId('compare-summary')).toHaveTextContent('Bis dahin wird nichts vorgewählt');
    const open = screen.getByTestId('compare-open-trustlines');
    expect(open).toBeDisabled();
    fireEvent.click(open);
    expect(props.onOpenInTrustlines).not.toHaveBeenCalled();
  });

  it('Pool-Nutzung nicht ladbar: gesperrt, erneuter Versuch ausserhalb der Live-Region (fail-closed)', async () => {
    hoisted.usage = { status: 'error', bound: new Map(), reload: vi.fn() };
    setup();
    await compare();
    await screen.findByTestId('compare-table');
    expect(statuses()).toEqual(['unknown', 'hasBalance', 'unknown']);
    const summary = screen.getByTestId('compare-summary');
    expect(summary).toHaveTextContent('ließ sich nicht prüfen');
    const retry = screen.getByRole('button', { name: 'Erneut versuchen' });
    expect(summary).not.toContainElement(retry);
    expect(screen.getByTestId('compare-open-trustlines')).toBeDisabled();
    fireEvent.click(retry);
    expect(hoisted.usage.reload).toHaveBeenCalled();
  });

  it('nur Trustlines mit Bestand oder Bindung: Knopf gesperrt mit 0 vorgewaehlt', async () => {
    setup({ loadTrustlines: vi.fn(async () => [RICH, POOLED]) });
    await compare();
    await screen.findByTestId('compare-table');
    expect(screen.getByTestId('compare-open-trustlines')).toBeDisabled();
    expect(screen.getByTestId('compare-open-trustlines')).toHaveTextContent('(0 vorgewählt)');
  });

  it('Live-Region besteht schon vor dem Ergebnis; ohne gemeinsame Trustlines Hinweis, keine Tabelle, keine Pool-Pruefung', async () => {
    setup({ loadTrustlines: vi.fn(async (pk) => (pk === DEST ? [tl('OTHER', ISS_B, '0')] : [FREE])) });
    const summary = screen.getByTestId('compare-summary');
    expect(summary).toHaveAttribute('role', 'status');
    expect(summary).toHaveTextContent('');
    await compare();
    expect(screen.getByTestId('compare-summary')).toBe(summary);
    expect(summary).toHaveTextContent('Keine gemeinsamen Trustlines gefunden.');
    expect(screen.queryByTestId('compare-table')).toBeNull();
    expect(hoisted.usageCalls.every((c) => c.publicKey === '')).toBe(true);
  });

  it('Zielkonto gleich dem geladenen Konto: Hinweis, nichts geladen, nichts vorgewaehlt (T8-4)', async () => {
    const { props } = setup({ destinationPublicKey: SOURCE });
    await compare();
    expect(screen.getByTestId('compare-summary')).toHaveTextContent('Das Zielkonto ist dein geladenes Konto');
    expect(props.loadTrustlines).not.toHaveBeenCalled();
    expect(screen.queryByTestId('compare-table')).toBeNull();
  });

  it('ungueltige Zieladresse: Fehler, nichts geladen', async () => {
    const { props } = setup({ destinationPublicKey: 'kein-konto' });
    await compare();
    expect(props.setError).toHaveBeenCalledWith(expect.stringMatching(/./));
    expect(props.loadTrustlines).not.toHaveBeenCalled();
  });

  it('Zielkonto nicht gefunden: Hinweis als Alert am Feld, keine Tabelle', async () => {
    const loadTrustlines = vi.fn(async (pk) => { if (pk === DEST) throw new Error('Konto nicht gefunden'); return [FREE]; });
    setup({ loadTrustlines, network: 'TESTNET' });
    await compare();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Testnet');
    expect(document.getElementById('compare-destination')).toHaveAttribute('aria-describedby', alert.id);
    expect(screen.queryByTestId('compare-table')).toBeNull();
  });

  it('Fehler beim Laden des eigenen Kontos geht an setError', async () => {
    const { props } = setup({ loadTrustlines: vi.fn(async () => { throw new Error('boom'); }) });
    await compare();
    expect(props.setError).toHaveBeenLastCalledWith('boom');
    expect(props.setIsLoading).toHaveBeenLastCalledWith(false);
  });

  it('Eingabe im Zielfeld nach dem Vergleich verwirft das Ergebnis (T8-5)', async () => {
    const { props } = setup();
    await compare();
    await screen.findByTestId('compare-table');
    fireEvent.change(document.getElementById('compare-destination'), { target: { value: DEST2 } });
    expect(props.setDestinationPublicKey).toHaveBeenCalledWith(DEST2);
    expect(screen.queryByTestId('compare-table')).toBeNull();
    expect(screen.queryByTestId('compare-open-trustlines')).toBeNull();
  });

  it('Konto- oder Netzwechsel verwirft das Ergebnis, auch zurueck zum alten Konto (A -> B -> A)', async () => {
    const props = makeProps();
    const { rerender } = render(ui(props));
    await compare();
    await screen.findByTestId('compare-table');
    rerender(ui({ ...props, sourcePublicKey: OTHER_SOURCE }));
    expect(screen.queryByTestId('compare-table')).toBeNull();
    rerender(ui(props));
    expect(screen.queryByTestId('compare-table')).toBeNull();
    await compare();
    await screen.findByTestId('compare-table');
    rerender(ui({ ...props, network: 'TESTNET' }));
    expect(screen.queryByTestId('compare-table')).toBeNull();
  });

  it('eine spaete Antwort eines aelteren Vergleichs ueberschreibt den neueren nicht', async () => {
    // Lauf 1 haengt am Quellkonto; Lauf 2 liefert FREE als gemeinsam, Lauf 1 haette RICH geliefert.
    let releaseFirst;
    let sourceCalls = 0;
    let run = 0;
    const loadTrustlines = vi.fn(async (pk) => {
      if (pk === SOURCE) {
        sourceCalls += 1;
        const mine = sourceCalls;
        if (mine === 1) await new Promise((resolve) => { releaseFirst = resolve; });
        run = mine;
        return [FREE, RICH];
      }
      return run === 1 ? [RICH] : [FREE];
    });
    setup({ loadTrustlines });
    await compare();
    await compare();
    await screen.findByTestId('compare-table');
    expect(statuses()).toEqual(['deletable']);
    await act(async () => { releaseFirst(); });
    expect(loadTrustlines).toHaveBeenCalledTimes(4);
    expect(statuses()).toEqual(['deletable']);
  });
});
