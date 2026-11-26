// TO-8: Trustlines vergleichen loescht nicht mehr selbst (Attrappe mit Secret-Abfrage entfernt), sondern waehlt die
// loeschbaren gemeinsamen Trustlines in Meine Trustlines vor. Fail-closed: ohne geladene Pool-Nutzung nichts vorwaehlen.
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Keypair } from '@stellar/stellar-sdk';
import i18n from '../../i18n.js';
import CompareTrustlines from '../CompareTrustlines.jsx';
import { commonTrustlines, compareStatus } from '../compareTrustlinesStatus.js';

const hoisted = vi.hoisted(() => ({ usage: null, usageCalls: [] }));
vi.mock('../liquidity/hooks/usePoolTrustlineUsage.js', () => ({
  default: (publicKey, network) => {
    hoisted.usageCalls.push({ publicKey, network });
    return publicKey ? hoisted.usage : { status: 'idle', bound: new Map(), reload: () => {} };
  },
}));

const SOURCE = Keypair.random().publicKey();
const OTHER_SOURCE = Keypair.random().publicKey();
const DEST = Keypair.random().publicKey();
const ISS_A = Keypair.random().publicKey();
const ISS_B = Keypair.random().publicKey();
const ISS_C = Keypair.random().publicKey();
const tl = (code, issuer, balance) => ({ assetCode: code, assetIssuer: issuer, assetBalance: balance });

const FREE = tl('FREE', ISS_A, '0.0000000');
const RICH = tl('RICH', ISS_B, '5.0000000');
const POOLED = tl('POOL', ISS_C, '0.0000000');
const ONLY_SOURCE = tl('MINE', ISS_A, '0.0000000');

const ready = (boundKeys = []) => ({ status: 'ready', bound: new Map(boundKeys.map((k) => [k, [{}]])), reload: vi.fn() });

function setup(overrides = {}) {
  const props = {
    sourcePublicKey: SOURCE,
    network: 'PUBLIC',
    destinationPublicKey: DEST,
    setDestinationPublicKey: vi.fn(),
    setError: vi.fn(),
    setResults: vi.fn(),
    loadTrustlines: vi.fn(async (pk) => (pk === DEST ? [FREE, RICH, POOLED] : [FREE, RICH, POOLED, ONLY_SOURCE])),
    onOpenInTrustlines: vi.fn(),
    setMenuSelection: vi.fn(),
    menuSelection: 'compare',
    isLoading: false,
    setIsLoading: vi.fn(),
    ...overrides,
  };
  const utils = render(<I18nextProvider i18n={i18n}><CompareTrustlines {...props} /></I18nextProvider>);
  return { props, ...utils };
}

const compare = async () => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Trustlines vergleichen' })); });
};

beforeEach(async () => {
  await i18n.changeLanguage('de');
  hoisted.usage = ready([`POOL:${ISS_C}`]);
  hoisted.usageCalls = [];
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
    expect(compareStatus(POOLED, usage)).toBe('bound');
    expect(compareStatus(FREE, { status: 'loading' })).toBe('checking');
    expect(compareStatus(FREE, { status: 'idle' })).toBe('checking');
    expect(compareStatus(FREE, { status: 'error' })).toBe('unknown');
    expect(compareStatus(RICH, { status: 'error' })).toBe('hasBalance');
  });
});

describe('CompareTrustlines (TO-8)', () => {
  it('zeigt gemeinsame Trustlines mit Status und waehlt nur loeschbare in Meine Trustlines vor', async () => {
    const { props } = setup();
    await compare();
    const table = await screen.findByTestId('compare-table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.getAttribute('data-status'))).toEqual(['deletable', 'hasBalance', 'bound']);
    expect(table).not.toHaveTextContent('MINE');
    expect(screen.getByRole('heading', { name: '3 gemeinsame Trustlines' })).toBeInTheDocument();
    expect(screen.getByTestId('compare-summary')).toHaveTextContent('1 davon ist in deinem Konto löschbar');
    expect(rows[2]).toHaveTextContent('an einen Liquidity Pool gebunden');
    expect(hoisted.usageCalls.at(-1)).toEqual({ publicKey: SOURCE, network: 'PUBLIC' });
    expect(props.setResults).toHaveBeenCalledWith([]);
    const open = screen.getByTestId('compare-open-trustlines');
    expect(open).toHaveTextContent('In Meine Trustlines öffnen (1 vorgewählt)');
    fireEvent.click(open);
    expect(props.onOpenInTrustlines).toHaveBeenCalledWith([FREE]);
  });

  it('keine Secret-Abfrage mehr und kein Loeschen im Vergleich', async () => {
    const { container } = setup();
    await compare();
    await screen.findByTestId('compare-table');
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(screen.queryByText(/Secret Key/i)).toBeNull();
    // Nur der Knopf zum Leeren des Eingabefelds darf loeschen heissen; kein Trustline-Loeschen, keine Bestaetigung.
    const names = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent);
    expect(names.filter((n) => /trustline.*löschen|^löschen$|^ja$/i.test(n))).toEqual([]);
  });

  it('Pool-Nutzung noch nicht geladen: nichts vorgewaehlt, Knopf gesperrt', async () => {
    hoisted.usage = { status: 'loading', bound: new Map(), reload: vi.fn() };
    const { props } = setup();
    await compare();
    const table = await screen.findByTestId('compare-table');
    expect(within(table).getAllByRole('row').slice(1).map((r) => r.getAttribute('data-status'))).toEqual(['checking', 'hasBalance', 'checking']);
    expect(screen.getByTestId('compare-summary')).toHaveTextContent('Bis dahin wird nichts vorgewählt');
    const open = screen.getByTestId('compare-open-trustlines');
    expect(open).toBeDisabled();
    fireEvent.click(open);
    expect(props.onOpenInTrustlines).not.toHaveBeenCalled();
  });

  it('Pool-Nutzung nicht ladbar: gesperrt mit erneutem Versuch (fail-closed)', async () => {
    hoisted.usage = { status: 'error', bound: new Map(), reload: vi.fn() };
    setup();
    await compare();
    await screen.findByTestId('compare-table');
    expect(screen.getByTestId('compare-summary')).toHaveTextContent('ließ sich nicht prüfen');
    expect(screen.getByTestId('compare-open-trustlines')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }));
    expect(hoisted.usage.reload).toHaveBeenCalled();
  });

  it('nur Trustlines mit Bestand oder Bindung: Knopf gesperrt mit 0 vorgewaehlt', async () => {
    const loadTrustlines = vi.fn(async () => [RICH, POOLED]);
    setup({ loadTrustlines });
    await compare();
    await screen.findByTestId('compare-table');
    expect(screen.getByTestId('compare-open-trustlines')).toBeDisabled();
    expect(screen.getByTestId('compare-open-trustlines')).toHaveTextContent('(0 vorgewählt)');
  });

  it('keine gemeinsamen Trustlines: Hinweis, keine Tabelle, Pool-Nutzung wird nicht geladen', async () => {
    const loadTrustlines = vi.fn(async (pk) => (pk === DEST ? [tl('OTHER', ISS_B, '0')] : [FREE]));
    setup({ loadTrustlines });
    await compare();
    expect(await screen.findByTestId('compare-none')).toHaveTextContent('Keine doppelten Trustlines gefunden.');
    expect(screen.queryByTestId('compare-table')).toBeNull();
    expect(hoisted.usageCalls.every((c) => c.publicKey === '')).toBe(true);
  });

  it('Zielkonto nicht gefunden: Hinweis im Netz, keine Tabelle', async () => {
    const loadTrustlines = vi.fn(async (pk) => { if (pk === DEST) throw new Error('Konto nicht gefunden'); return [FREE]; });
    setup({ loadTrustlines, network: 'TESTNET' });
    await compare();
    expect(await screen.findByText(/Testnet/)).toBeInTheDocument();
    expect(screen.queryByTestId('compare-table')).toBeNull();
  });

  it('nach einem Kontowechsel wird das alte Ergebnis nicht mehr gezeigt', async () => {
    const { props, rerender } = setup();
    await compare();
    await screen.findByTestId('compare-table');
    rerender(<I18nextProvider i18n={i18n}><CompareTrustlines {...props} sourcePublicKey={OTHER_SOURCE} /></I18nextProvider>);
    expect(screen.queryByTestId('compare-table')).toBeNull();
    expect(screen.queryByTestId('compare-open-trustlines')).toBeNull();
  });

  it('eine spaete Antwort eines aelteren Vergleichs ueberschreibt den neueren nicht', async () => {
    let releaseFirst;
    let call = 0;
    const loadTrustlines = vi.fn(async (pk) => {
      call += 1;
      if (call === 1) await new Promise((resolve) => { releaseFirst = resolve; });
      // Reihenfolge: 1 Quelle (alt, wartet), 2 Quelle (neu), 3 Ziel (neu) -> FREE, 4 Ziel (alt) -> RICH.
      if (pk === DEST) return call === 3 ? [FREE] : [RICH];
      return [FREE, RICH];
    });
    setup({ loadTrustlines });
    await compare();
    await compare();
    await waitFor(() => expect(screen.getByTestId('compare-table')).toBeInTheDocument());
    const statusesNow = within(screen.getByTestId('compare-table')).getAllByRole('row').slice(1).map((r) => r.getAttribute('data-status'));
    await act(async () => { releaseFirst(); });
    const statusesAfter = within(screen.getByTestId('compare-table')).getAllByRole('row').slice(1).map((r) => r.getAttribute('data-status'));
    expect(statusesNow).toEqual(['deletable']);
    expect(loadTrustlines).toHaveBeenCalledTimes(4);
    expect(statusesAfter).toEqual(['deletable']);
  });
});
