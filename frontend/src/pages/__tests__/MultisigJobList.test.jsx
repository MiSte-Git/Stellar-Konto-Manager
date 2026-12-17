import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';
import MultisigJobList from '../MultisigJobList.jsx';
import { deleteRetryWaitSeconds } from '../../utils/multisig/deleteRetry.js';
import { needsSignatureFrom } from '../../utils/multisig/jobSigningState.js';

const ME_SECRET = 'SDAIDSY2LAXR5HPEJ2CKWQ3QV67VPYLXB6C2ATBY3J7VRKT6YD7SYV6Y';
const hoisted = vi.hoisted(() => ({
  challenge: vi.fn(),
  token: vi.fn(),
  del: vi.fn(),
  sessionSecret: vi.fn(),
}));
// Review SGD-18: Zwecke der Challenge-Signaturen (ohne Key) mitschreiben, damit Tests die Wirkung zaehlen.
const signedPurposes = vi.hoisted(() => []);
vi.mock('../../utils/multisigApi.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getMultisigJobChallenge: hoisted.challenge,
  getMultisigJobAccessToken: hoisted.token,
  signMultisigJobChallenge: (_secret, _challenge, purpose) => { signedPurposes.push(purpose); return `signature:${purpose}`; },
  deleteMultisigJob: hoisted.del,
}));
vi.mock('../../utils/sessionSecrets.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getSessionSecret: hoisted.sessionSecret,
}));

const ME = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const OTHER = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';
const FOREIGN_ACCOUNT = 'GCZLMFGOQMVLH352AAUEBUBATMKM7OB6GUTJQ47DOXJDYUYKXDJEZQ7B';

// Review SGC-14: Hashes im Serverformat (64 Hexzeichen, klein), abgeleitet aus einem Namen.
const hx = (name) => {
  let out = '';
  for (let round = 0; out.length < 64; round += 1) {
    let h = 2166136261;
    for (const c of `${name}#${round}`) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
    out += h.toString(16).padStart(8, '0');
  }
  return out.slice(0, 64);
};
// Die Liste zeigt die ersten 12 Zeichen des Hashes.
const shownHash = (id) => new RegExp(hx(`${id}hash`).slice(0, 12));
const job = (id, o = {}) => ({
  id,
  txHash: hx(`${id}hash`),
  accountId: FOREIGN_ACCOUNT,
  status: 'pending_signatures',
  signers: [{ publicKey: ME, weight: 1 }, { publicKey: OTHER, weight: 1 }],
  collectedSigners: [],
  createdAt: '2026-10-31T12:00:00Z',
  ...o,
});

describe('needsSignatureFrom', () => {
  it('nur wartende Jobs, bei denen ich Signer mit Gewicht bin und noch nicht signiert habe', () => {
    expect(needsSignatureFrom(job('a'), ME)).toBe(true);
    expect(needsSignatureFrom(job('a', { collectedSigners: [{ publicKey: ME }] }), ME)).toBe(false);
    expect(needsSignatureFrom(job('a', { status: 'ready_to_submit' }), ME)).toBe(false);
    expect(needsSignatureFrom(job('a', { status: 'expired' }), ME)).toBe(false);
    expect(needsSignatureFrom(job('a', { signers: [{ publicKey: ME, weight: 0 }] }), ME)).toBe(false);
    expect(needsSignatureFrom(job('a', { signers: [{ publicKey: OTHER, weight: 1 }] }), ME)).toBe(false);
    expect(needsSignatureFrom(job('a'), '')).toBe(false);
    expect(needsSignatureFrom(job('a', { declinedSigners: [{ publicKey: ME }] }), ME)).toBe(false);
  });
});

describe('MultisigJobList: Abruf und Pagination', () => {
  const firstPage = Array.from({ length: 100 }, (_, i) => job(`erledigt-${i}`, { status: 'expired' }));
  const json = (rows, total) => new Response(JSON.stringify(rows), {
    headers: total == null ? {} : { 'X-Total-Count': String(total) },
  });
  const params = (url) => new URL(url, window.location.origin).searchParams;
  const more = () => screen.getByRole('button', { name: i18n.t('multisig:list.loadMore') });
  const retry = () => screen.getByRole('button', { name: i18n.t('multisig:list.retryLoad') });
  const jobCheckbox = (id) => ({ name: i18n.t('multisig:list.select', { id }) });
  const findJob = (id) => screen.findByRole('checkbox', jobCheckbox(id));
  const queryJob = (id) => screen.queryByRole('checkbox', jobCheckbox(id));
  const empty = () => screen.queryByText(i18n.t('multisig:list.empty'));
  const list = (publicKey = ME) => (
    <I18nextProvider i18n={i18n}>
      <MultisigJobList publicKey={publicKey} />
    </I18nextProvider>
  );
  // Server wie PHP: Liste je Abfrage, Seite per Offset (hier pageSize statt 100), Zaehler im Header.
  const serve = (lists, pageSize = 100) => async (url) => {
    const query = params(url);
    const rows = (query.has('signer') ? lists.signer : lists.account) || [];
    const offset = Number(query.get('offset'));
    return json(rows.slice(offset, offset + pageSize), rows.length);
  };
  const offsets = () => fetchMock.mock.calls.map(([url]) => params(url).get('offset'));
  let fetchMock;

  beforeEach(() => { fetchMock = vi.spyOn(window, 'fetch'); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('findet den offenen 101. Job trotz null sichtbarer Treffer auf Seite eins', async () => {
    fetchMock.mockImplementation(serve({ account: [], signer: [...firstPage, job('offen-101')] }));
    render(list());
    fireEvent.click(screen.getByRole('checkbox', { name: i18n.t('multisig:list.filter.mine') }));
    await screen.findByText(i18n.t('multisig:list.filteredProgress', { count: 100 }));
    expect(empty()).toBeNull();
    expect(screen.queryAllByTestId('job-row')).toHaveLength(0);
    fireEvent.click(more());
    expect(await findJob('offen-101')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: i18n.t('multisig:list.loadMore') })).toBeNull();
    // Folgeseite beginnt beim letzten bekannten Job (Review SF-7).
    expect(offsets()).toEqual(['0', '0', '99']);
  });

  it('dedupliziert Konto- und Signertreffer sowie überlappende Seiten mit getrennten Offsets', async () => {
    fetchMock.mockImplementation(serve({
      signer: [job('gemeinsam'), job('signer-mitte'), job('signer-alt')],
      account: [job('gemeinsam'), job('eigen-neu'), job('eigen-mitte'), job('eigen-alt')],
    }, 2));
    render(list());
    await findJob('signer-mitte');
    expect(screen.getAllByTestId('job-row')).toHaveLength(3);
    fireEvent.click(more());
    await findJob('signer-alt');
    await findJob('eigen-mitte');
    expect(screen.getAllByTestId('job-row')).toHaveLength(5);
    fireEvent.click(more());
    await findJob('eigen-alt');
    expect(screen.getAllByTestId('job-row')).toHaveLength(6);
    // Konto: 0, 1, 2; Signer: 0, 1 (je Folgeseite ab dem letzten bekannten Job).
    expect(offsets()).toEqual(['0', '0', '1', '1', '2']);
  });

  it('SF-7: Loeschung zwischen zwei Seiten laedt von vorn, kein Job wird uebersprungen', async () => {
    const rows = Array.from({ length: 5 }, (_, i) => job(`j-${i}`));
    let current = rows;
    fetchMock.mockImplementation(async (url) => (params(url).has('signer') ? json([], 0) : serve({ account: current }, 2)(url)));
    render(list());
    await findJob('j-1');
    current = rows.filter((r) => r.id !== 'j-0');
    fireEvent.click(more());
    expect(await findJob('j-2')).toBeInTheDocument();
    expect(queryJob('j-0')).toBeNull();
    // Nach dem Neuladen: alle uebrigen Jobs erreichbar, keiner fehlt.
    fireEvent.click(more());
    await findJob('j-3');
    fireEvent.click(more());
    expect(await findJob('j-4')).toBeInTheDocument();
    expect(screen.getAllByTestId('job-row')).toHaveLength(4);
  });

  // Review SFR-9: neuerer Stand des Ankers, veraenderter Zaehler und widerspruechliche Seiten.
  it('SFR-9: beim Nachladen gilt der neuere Stand eines bekannten Jobs', async () => {
    let rows = [job('a'), job('b'), job('c')];
    fetchMock.mockImplementation(async (url) => (params(url).has('signer') ? json([], 0) : serve({ account: rows }, 2)(url)));
    render(list());
    await findJob('b');
    const row = () => screen.getAllByTestId('job-row').find((r) => within(r).queryByRole('checkbox', jobCheckbox('b')));
    expect(row().textContent).toContain(i18n.t('multisig:list.status.pending_signatures'));
    rows = [job('a'), job('b', { status: 'submitted_success' }), job('c')];
    fireEvent.click(more());
    await findJob('c');
    await waitFor(() => expect(row().textContent).toContain(i18n.t('multisig:list.status.submitted_success')));
  });

  it('SFR-9: neuer Job vorn (Zaehler waechst) laedt von vorn', async () => {
    let rows = [job('a'), job('b'), job('c')];
    fetchMock.mockImplementation(async (url) => (params(url).has('signer') ? json([], 0) : serve({ account: rows }, 2)(url)));
    render(list());
    await findJob('b');
    rows = [job('neu'), job('a'), job('b'), job('c')];
    fireEvent.click(more());
    expect(await findJob('neu')).toBeInTheDocument();
    expect(offsets().filter((o) => o === '0').length).toBeGreaterThanOrEqual(3);
  });

  it.each([
    ['doppelte ID in einer Folgeseite', [job('a'), job('b')], () => json([job('b'), job('b')], 3), 'loadMoreFailed'],
  ])('SFR-9: %s ist ein Fehler', async (_name, first, second, key) => {
    let call = 0;
    fetchMock.mockImplementation(async (url) => {
      if (params(url).has('signer')) return json([], 0);
      call += 1;
      return call === 1 ? json(first, 3) : second();
    });
    render(list());
    await findJob('b');
    fireEvent.click(more());
    expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t(`multisig:list.${key}`));
  });

  it('SFR-9: mehr Zeilen als der Zaehler ist ein Fehler', async () => {
    fetchMock.mockImplementation(async (url) => (params(url).has('signer') ? json([], 0) : json([job('a'), job('b'), job('c')], 1)));
    render(list());
    expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('multisig:list.loadFailed'));
  });

  it('SF-7: volle Seite ohne Gesamtzaehler gilt als Fehler, nicht als vollstaendige Liste', async () => {
    fetchMock.mockImplementation(async (url) => (params(url).has('signer') ? json([]) : json(firstPage)));
    render(list());
    expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('multisig:list.loadFailed'));
  });

  // Review SFX-14: Eine Abfrage liefert ueber Seitengrenzen dieselbe ID erneut (nicht nur den Anker).
  it('SFX-14: [A,B] und danach ab Offset 1 [B,A] bei Zaehler 3 ist ein Fehler, keine vollstaendige Liste', async () => {
    let call = 0;
    fetchMock.mockImplementation(async (url) => {
      if (params(url).has('signer')) return json([], 0);
      call += 1;
      return call === 1 ? json([job('a'), job('b')], 3) : json([job('b'), job('a')], 3);
    });
    render(list());
    await findJob('b');
    fireEvent.click(more());
    expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('multisig:list.loadMoreFailed'));
  });

  it('SFX-14 Gegenprobe: dieselben IDs in Konto- und Signerabfrage ueber mehrere Seiten bleiben erlaubt', async () => {
    fetchMock.mockImplementation(serve({
      account: [job('x'), job('y'), job('z')],
      signer: [job('y'), job('x'), job('z')],
    }, 2));
    render(list());
    await findJob('y');
    fireEvent.click(more());
    await findJob('z');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getAllByTestId('job-row')).toHaveLength(3);
  });

  // Review SFX-15: Doppelmeldungen desselben Jobs werden konservativ zusammengefuehrt.
  it.each([
    ['Signerabfrage traegt die Warnung', false, true],
    ['Kontoabfrage traegt die Warnung', true, false],
  ])('SFX-15: Erstladen, %s: Zeile behaelt die Warnung und ist nicht auswaehlbar', async (_n, accountFlag, signerFlag) => {
    fetchMock.mockImplementation(serve({
      account: [job('dup', { accountId: ME, status: 'expired', liveCheckIncomplete: accountFlag })],
      signer: [job('dup', { accountId: ME, status: 'expired', liveCheckIncomplete: signerFlag })],
    }));
    render(list());
    await findJob('dup');
    expect(screen.getByRole('checkbox', jobCheckbox('dup'))).toBeDisabled();
    expect(screen.getAllByTestId('job-live-check-incomplete-hint')).toHaveLength(1);
  });

  it('SFX-15: Erstladen, Endzustand in einer Antwort und offen in der anderen: Endzustand bleibt', async () => {
    fetchMock.mockImplementation(serve({
      account: [job('dup')],
      signer: [job('dup', { status: 'submitted_success' })],
    }));
    render(list());
    await findJob('dup');
    const row = screen.getAllByTestId('job-row')[0];
    expect(row.textContent).toContain(i18n.t('multisig:list.status.submitted_success'));
  });

  it('SFX-15: Nachladen mit offenem Stand setzt einen belegten Endzustand nicht zurueck', async () => {
    let rows = [job('a'), job('b', { status: 'submitted_success' }), job('c')];
    fetchMock.mockImplementation(async (url) => (params(url).has('signer') ? json([], 0) : serve({ account: rows }, 2)(url)));
    render(list());
    await findJob('b');
    rows = [job('a'), job('b'), job('c')];
    fireEvent.click(more());
    await findJob('c');
    const row = screen.getAllByTestId('job-row').find((r) => within(r).queryByRole('checkbox', jobCheckbox('b')));
    expect(row.textContent).toContain(i18n.t('multisig:list.status.submitted_success'));
  });

  it('SFX-15 Gegenprobe: Nachladen mit neuer, vollstaendiger Pruefung hebt die Warnung auf', async () => {
    let rows = [job('a', { accountId: ME, status: 'expired' }), job('b', { accountId: ME, status: 'expired', liveCheckIncomplete: true }), job('c', { accountId: ME, status: 'expired' })];
    fetchMock.mockImplementation(async (url) => (params(url).has('signer') ? json([], 0) : serve({ account: rows }, 2)(url)));
    render(list());
    await findJob('b');
    expect(screen.getByRole('checkbox', jobCheckbox('b'))).toBeDisabled();
    rows = rows.map((r) => (r.id === 'b' ? { ...r, liveCheckIncomplete: false } : r));
    fireEvent.click(more());
    await findJob('c');
    await waitFor(() => expect(screen.getByRole('checkbox', jobCheckbox('b'))).not.toBeDisabled());
  });

  // Review SFY-5: Doppeltreffer nach Beweiskraft (Ledger, unklar, abgeleitet, offen); Widerspruch gleicher Beweiskraft
  // macht den Stand unsicher.
  const rowOf = (id) => screen.getAllByTestId('job-row').find((r) => within(r).queryByRole('checkbox', jobCheckbox(id)));
  it.each([
    ['abgeleitet gegen Ledger', { status: 'expired' }, { status: 'submitted_success' }, 'submitted_success'],
    ['Ledger gegen abgeleitet', { status: 'submitted_success' }, { status: 'expired' }, 'submitted_success'],
    ['offen gegen unklar', {}, { status: 'submit_unclear' }, 'submit_unclear'],
    ['unklar gegen offen', { status: 'submit_unclear' }, {}, 'submit_unclear'],
  ])('SFY-5: Erstladen %s: der belegte Stand gilt', async (_n, accountOverrides, signerOverrides, expected) => {
    fetchMock.mockImplementation(serve({
      account: [job('dup', { accountId: ME, ...accountOverrides })],
      signer: [job('dup', { accountId: ME, ...signerOverrides })],
    }));
    render(list());
    await findJob('dup');
    expect(rowOf('dup').textContent).toContain(i18n.t(`multisig:list.status.${expected}`));
  });

  it('SFY-5: Erstladen, gesendet gegen fehlgeschlagen: unsicher, nicht auswaehlbar, Hinweis mit Neu laden', async () => {
    fetchMock.mockImplementation(serve({
      account: [job('dup', { accountId: ME, status: 'submitted_success' })],
      signer: [job('dup', { accountId: ME, status: 'submitted_failed' })],
    }));
    render(list());
    await findJob('dup');
    expect(screen.getByRole('checkbox', jobCheckbox('dup'))).toBeDisabled();
    const hints = screen.getAllByTestId('job-live-check-incomplete-hint');
    expect(hints).toHaveLength(1);
    expect(hints[0]).toHaveTextContent(i18n.t('multisig:list.conflictRow'));
    // Eigener Hinweis mit Neu laden, nicht der Text zu Zeitlimit oder Horizon-Ausfall.
    expect(screen.getByTestId('job-list-conflict')).toHaveTextContent(i18n.t('multisig:list.conflictCheck'));
    expect(screen.queryByText(i18n.t('multisig:list.partialCheck'))).toBeNull();
    expect(within(screen.getByTestId('job-list-partial')).getByRole('button', { name: i18n.t('common:refresh') })).toBeInTheDocument();
  });

  it('SFY-5: Nachladen mit abgeleitetem Stand ersetzt kein Ledger-Ergebnis', async () => {
    let rows = [job('a'), job('b', { status: 'submitted_success' }), job('c')];
    fetchMock.mockImplementation(async (url) => (params(url).has('signer') ? json([], 0) : serve({ account: rows }, 2)(url)));
    render(list());
    await findJob('b');
    rows = [job('a'), job('b', { status: 'expired' }), job('c')];
    fireEvent.click(more());
    await findJob('c');
    expect(rowOf('b').textContent).toContain(i18n.t('multisig:list.status.submitted_success'));
  });

  it('SFY-5 Gegenprobe: Nachladen mit gleicher Beweiskraft uebernimmt den neueren Stand ohne Warnung', async () => {
    let rows = [job('a', { accountId: ME }), job('b', { accountId: ME, status: 'expired' }), job('c', { accountId: ME })];
    fetchMock.mockImplementation(async (url) => (params(url).has('signer') ? json([], 0) : serve({ account: rows }, 2)(url)));
    render(list());
    await findJob('b');
    rows = rows.map((r) => (r.id === 'b' ? { ...r, status: 'obsolete_seq' } : r));
    fireEvent.click(more());
    await findJob('c');
    await waitFor(() => expect(rowOf('b').textContent).toContain(i18n.t('multisig:list.status.obsolete_seq')));
    expect(screen.queryAllByTestId('job-live-check-incomplete-hint')).toHaveLength(0);
  });

  // Review SFZ-5: gegensaetzliche Ledger-Ergebnisse auch ueber die Seitengrenze; Versandhinweis bleibt.
  it.each([
    ['gesendet, dann fehlgeschlagen', 'submitted_success', 'submitted_failed'],
    ['fehlgeschlagen, dann gesendet', 'submitted_failed', 'submitted_success'],
  ])('SFZ-5: Nachladen %s (gleicher Hash): Konflikt, gesendet bleibt, nicht auswaehlbar, Hinweis', async (_n, first, second) => {
    let rows = [job('a', { accountId: ME }), job('b', { accountId: ME, status: first, txHash: hx('h-b') }), job('c', { accountId: ME })];
    fetchMock.mockImplementation(async (url) => (params(url).has('signer') ? json([], 0) : serve({ account: rows }, 2)(url)));
    render(list());
    await findJob('b');
    expect(screen.queryByTestId('job-list-conflict')).toBeNull();
    rows = rows.map((r) => (r.id === 'b' ? { ...r, status: second } : r));
    fireEvent.click(more());
    await findJob('c');
    expect(rowOf('b').textContent).toContain(i18n.t('multisig:list.status.submitted_success'));
    expect(screen.getByRole('checkbox', jobCheckbox('b'))).toBeDisabled();
    expect(screen.getByTestId('job-list-conflict')).toHaveTextContent(i18n.t('multisig:list.conflictCheck'));
  });

  // Review SFZ-10: belegte Klaerung eines unklaren Submits gilt auch beim Nachladen; ein nur abgeleiteter Ablauf nicht.
  it.each([
    ['expired mit resolvedAt', { status: 'expired', resolvedAt: '2026-12-14T10:00:00.000Z', ledgerCheckedAt: '2026-12-14T10:00:00.000Z' }, 'expired'],
    ['obsolete_seq mit resolvedAt', { status: 'obsolete_seq', resolvedAt: '2026-12-14T10:00:00.000Z', ledgerCheckedAt: '2026-12-14T10:00:00.000Z' }, 'obsolete_seq'],
    ['expired ohne resolvedAt', { status: 'expired' }, 'submit_unclear'],
    ['expired mit resolvedAt, Pruefung ausstehend', { status: 'expired', resolvedAt: '2026-12-14T10:00:00.000Z', ledgerCheckPending: true }, 'submit_unclear'],
  ])('SFZ-10: Nachladen, unklar gegen %s', async (_n, later, expected) => {
    let rows = [job('a', { accountId: ME }), job('b', { accountId: ME, status: 'submit_unclear' }), job('c', { accountId: ME })];
    fetchMock.mockImplementation(async (url) => (params(url).has('signer') ? json([], 0) : serve({ account: rows }, 2)(url)));
    render(list());
    await findJob('b');
    rows = rows.map((r) => (r.id === 'b' ? { ...r, ...later } : r));
    fireEvent.click(more());
    await findJob('c');
    await waitFor(() => expect(rowOf('b').textContent).toContain(i18n.t(`multisig:list.status.${expected}`)));
  });

  it('SFZ-10: Erstladen, geklaerter Stand neben unklarem in der anderen Abfrage: Klaerung gilt', async () => {
    fetchMock.mockImplementation(serve({
      account: [job('dup', { accountId: ME, status: 'submit_unclear' })],
      signer: [job('dup', { accountId: ME, status: 'expired', resolvedAt: '2026-12-14T10:00:00.000Z', ledgerCheckedAt: '2026-12-14T10:00:00.000Z' })],
    }));
    render(list());
    await findJob('dup');
    expect(rowOf('dup').textContent).toContain(i18n.t('multisig:list.status.expired'));
  });

  describe('SFR-11: unvollstaendige Live-Pruefung', () => {
    const partialJson = (rows, total) => new Response(JSON.stringify(rows), {
      headers: { 'X-Total-Count': String(total), 'X-Skm-List-Partial': '1' },
    });
    const hint = () => screen.queryByTestId('job-list-partial');

    it('zeigt den Hinweis bei X-Skm-List-Partial als Status mit Neu laden; Neu laden ohne Partial entfernt ihn', async () => {
      let partial = true;
      fetchMock.mockImplementation(async (url) => {
        if (params(url).has('signer')) return json([], 0);
        return partial ? partialJson([job('a')], 1) : json([job('a')], 1);
      });
      render(list());
      await findJob('a');
      expect(hint()).not.toBeNull();
      expect(screen.getByText(i18n.t('multisig:list.partialCheck')).closest('[role="status"]')).not.toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      partial = false;
      fireEvent.click(hint().querySelector('button'));
      await waitFor(() => expect(hint()).toBeNull());
      expect(queryJob('a')).not.toBeNull();
    });

    it('zeigt den Hinweis auch ohne Header, wenn ein Job liveCheckIncomplete traegt', async () => {
      fetchMock.mockImplementation(async (url) => (params(url).has('signer')
        ? json([job('s', { liveCheckIncomplete: true })], 1) : json([job('a', { liveCheckIncomplete: false })], 1)));
      render(list());
      await findJob('s');
      expect(hint()).not.toBeNull();
    });

    it('kein Hinweis bei vollstaendig geprueften Jobs', async () => {
      fetchMock.mockImplementation(async (url) => (params(url).has('signer') ? json([], 0) : json([job('a', { liveCheckIncomplete: false })], 1)));
      render(list());
      await findJob('a');
      expect(hint()).toBeNull();
    });

    it('Neustart nach verschobener Liste (SF-7) bestimmt den Hinweis neu', async () => {
      const rows = Array.from({ length: 4 }, (_, i) => job(`p-${i}`));
      let current = rows;
      let partial = true;
      fetchMock.mockImplementation(async (url) => {
        const query = params(url);
        if (query.has('signer')) return json([], 0);
        const offset = Number(query.get('offset'));
        const page = current.slice(offset, offset + 2);
        return partial ? partialJson(page, current.length) : json(page, current.length);
      });
      render(list());
      await findJob('p-1');
      expect(hint()).not.toBeNull();
      // Job p-0 geloescht, danach antwortet der Server vollstaendig geprueft: Nachladen merkt die Verschiebung und
      // laedt von vorn; der alte Hinweis darf dabei nicht haengen bleiben.
      current = rows.filter((r) => r.id !== 'p-0');
      partial = false;
      fireEvent.click(more());
      await waitFor(() => expect(queryJob('p-0')).toBeNull());
      await findJob('p-2');
      expect(hint()).toBeNull();
    });

    it('Nachladen behaelt den Hinweis der ersten Seite', async () => {
      const rows = Array.from({ length: 3 }, (_, i) => job(`n-${i}`));
      fetchMock.mockImplementation(async (url) => {
        const query = params(url);
        if (query.has('signer')) return json([], 0);
        const offset = Number(query.get('offset'));
        return offset === 0 ? partialJson(rows.slice(0, 2), 3) : json(rows.slice(offset, offset + 2), 3);
      });
      render(list());
      await findJob('n-1');
      fireEvent.click(more());
      await findJob('n-2');
      expect(hint()).not.toBeNull();
    });

    it('Kontowechsel verwirft den Hinweis des vorigen Kontos', async () => {
      fetchMock.mockImplementation(async (url) => {
        const query = params(url);
        if (query.has('signer')) return json([], 0);
        return query.get('accountId') === ME ? partialJson([job('alt')], 1) : json([job('neu')], 1);
      });
      const { rerender } = render(list());
      await findJob('alt');
      expect(hint()).not.toBeNull();
      rerender(list(OTHER));
      await findJob('neu');
      expect(hint()).toBeNull();
    });

    it('Zeile: nicht live gepruefter Endzustand nennt den Grund und ist nicht auswaehlbar', async () => {
      fetchMock.mockImplementation(async (url) => (params(url).has('signer') ? json([], 0) : partialJson([
        job('ungeprueft', { accountId: ME, status: 'expired', liveCheckIncomplete: true }),
        job('geprueft', { accountId: ME, status: 'expired', liveCheckIncomplete: false }),
      ], 2)));
      render(list());
      await findJob('ungeprueft');
      const rowHints = screen.getAllByTestId('job-live-check-incomplete-hint');
      expect(rowHints).toHaveLength(1);
      expect(rowHints[0].closest('[data-testid="job-row"]').querySelector('input[type="checkbox"]'))
        .toBe(screen.getByRole('checkbox', jobCheckbox('ungeprueft')));
      expect(rowHints[0]).toHaveTextContent(i18n.t('multisig:list.liveCheckIncomplete'));
      expect(screen.getByRole('checkbox', jobCheckbox('ungeprueft'))).toBeDisabled();
      expect(screen.getByRole('checkbox', jobCheckbox('ungeprueft'))).toHaveAttribute('title', i18n.t('multisig:list.liveCheckIncomplete'));
      expect(screen.getByRole('checkbox', jobCheckbox('geprueft'))).not.toBeDisabled();
    });
  });

  it('SFR-11: nimmt eine Antwort nach 21 s an (Server-Budget 40 s, Abbruch erst nach 60 s)', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async (url, { signal } = {}) => new Promise((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      setTimeout(() => resolve(params(url).has('signer') ? json([], 0) : json([job('spaet')], 1)), 21_000);
    }));
    render(list());
    await act(async () => { await vi.advanceTimersByTimeAsync(21_000); });
    expect(queryJob('spaet')).not.toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('verwirft die verspätete Seite des vorherigen Kontos', async () => {
    let finishOldPage;
    let oldSignal;
    fetchMock.mockImplementation(async (url, { signal } = {}) => {
      const query = params(url);
      if (query.has('signer')) return json([], 0);
      if (query.get('accountId') === OTHER) return json([job('neues-konto')], 1);
      if (fetchMock.mock.calls.filter(([u]) => params(u).get('accountId') === ME).length > 1) {
        oldSignal = signal;
        return new Promise((resolve) => { finishOldPage = resolve; });
      }
      return json([job('altes-konto')], 2);
    });
    const { rerender } = render(list());
    await findJob('altes-konto');
    fireEvent.click(more());
    rerender(list(OTHER));
    expect(await findJob('neues-konto')).toBeInTheDocument();
    expect(oldSignal.aborted).toBe(true);
    await act(async () => { finishOldPage(json([job('altes-konto'), job('spaeter-treffer')], 2)); });
    expect(queryJob('spaeter-treffer')).toBeNull();
    expect(queryJob('altes-konto')).toBeNull();
    expect(screen.getAllByTestId('job-row')).toHaveLength(1);
  });

  it('wertet die vollständige Node-Liste ohne Gesamtzähler aus', async () => {
    fetchMock.mockImplementation(async (url) => params(url).has('signer')
      ? json([...firstPage, job('node-101')]) : json([]));
    render(list());
    fireEvent.click(screen.getByRole('checkbox', { name: i18n.t('multisig:list.filter.mine') }));
    expect(await findJob('node-101')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: i18n.t('multisig:list.loadMore') })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('zeigt nach einer gültigen leeren Liste den Leerzustand', async () => {
    fetchMock.mockImplementation(async () => json([]));
    render(list());
    expect(await screen.findByText(i18n.t('multisig:list.empty'))).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('zeigt den Leerzustand bei aktiver Filterung erst am Ende der letzten Seite', async () => {
    fetchMock.mockImplementation(serve({ account: [], signer: firstPage.slice(0, 3) }, 2));
    render(list());
    fireEvent.click(screen.getByRole('checkbox', { name: i18n.t('multisig:list.filter.mine') }));
    await screen.findByText(i18n.t('multisig:list.filteredProgress', { count: 2 }));
    expect(empty()).toBeNull();
    fireEvent.click(more());
    expect(await screen.findByText(i18n.t('multisig:list.empty'))).toBeInTheDocument();
    expect(screen.getByText(i18n.t('multisig:list.filteredProgress', { count: 3 }))).toBeInTheDocument();
  });

  it.each([
    ['HTML bei HTTP 200', () => new Response('<html>Fehler</html>')],
    ['JSON-Objekt', () => json({ items: [] })],
    ['Liste mit ungültiger Zeile', () => json([{}])],
    ['Job mit ungültiger Signer-Liste', () => json([job('ungueltig', { signers: {} })])],
    ['HTTP-Fehler mit gültigem Array', () => new Response('[]', { status: 503 })],
  ])('zeigt bei %s einen Fehler und erlaubt einen neuen Abruf', async (_name, failedResponse) => {
    fetchMock.mockImplementation(async () => failedResponse());
    render(list());
    expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('multisig:list.loadFailed'));
    expect(empty()).toBeNull();
    fetchMock.mockImplementation(async () => json([]));
    fireEvent.click(retry());
    expect(await screen.findByText(i18n.t('multisig:list.empty'))).toBeInTheDocument();
  });

  it('beendet einen hängenden Body-Abruf bei Zeitüberschreitung', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async (_url, { signal } = {}) => ({
      ok: true,
      json: () => new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      }),
    }));
    render(list());
    await act(async () => { await vi.advanceTimersByTimeAsync(59_000); });
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(screen.getByRole('alert')).toHaveTextContent(i18n.t('multisig:list.loadTimedOut'));
    expect(empty()).toBeNull();
  });

  it('behält Jobs bei einem Seitenfehler und wiederholt den fehlgeschlagenen Offset', async () => {
    let fail = true;
    fetchMock.mockImplementation(async (url) => {
      const query = params(url);
      if (query.has('signer')) return json([]);
      if (fetchMock.mock.calls.filter(([u]) => params(u).has('accountId')).length === 1) return json([job('vorhanden')], 2);
      return fail ? new Response('', { status: 503 }) : json([job('vorhanden'), job('nachgeladen')], 2);
    });
    render(list());
    await findJob('vorhanden');
    fireEvent.click(more());
    expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('multisig:list.loadMoreFailed'));
    expect(queryJob('vorhanden')).toBeInTheDocument();
    expect(empty()).toBeNull();
    fail = false;
    fireEvent.click(retry());
    expect(await findJob('nachgeladen')).toBeInTheDocument();
    expect(offsets()).toEqual(['0', '0', '0', '0']);
  });

  it('kennzeichnet alte Daten nach fehlgeschlagener Aktualisierung und entfernt den Hinweis nach Erfolg', async () => {
    fetchMock.mockImplementation(async () => json([job('alter-stand')]));
    render(list());
    await findJob('alter-stand');
    fetchMock.mockImplementation(async () => new Response('', { status: 500 }));
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common:refresh') }));
    expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('multisig:list.stale'));
    expect(queryJob('alter-stand')).toBeInTheDocument();
    fetchMock.mockImplementation(async () => json([]));
    fireEvent.click(retry());
    expect(await screen.findByText(i18n.t('multisig:list.empty'))).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(queryJob('alter-stand')).toBeNull();
  });
});

describe('MultisigJobList: Filter', () => {
  const urls = [];
  beforeEach(() => {
    urls.length = 0;
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    vi.spyOn(window, 'fetch').mockImplementation(async (url) => {
      urls.push(String(url));
      const list = String(url).includes('signer=')
        ? [job('fremd-offen'), job('fremd-signiert', { collectedSigners: [{ publicKey: ME }] })]
        : [job('eigen-abgelaufen', { accountId: ME, status: 'expired' })];
      return { ok: true, json: async () => list };
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  const renderList = () => render(
    <I18nextProvider i18n={i18n}>
      <MultisigJobList publicKey={ME} onBack={() => {}} onOpenDetail={() => {}} />
    </I18nextProvider>
  );

  it('zeigt mit "nur noch signieren" die Jobs fremder Konten, auch ohne die zweite Checkbox, und ohne missingSigners vom Backend', async () => {
    renderList();
    const assigned = screen.getByRole('checkbox', { name: /Auch Aufträge, bei denen ich Signer bin/ });
    fireEvent.click(assigned);
    expect(assigned).not.toBeChecked();
    await waitFor(() => expect(screen.getByText(shownHash('eigen-abgelaufen'))).toBeInTheDocument());

    fireEvent.click(screen.getByRole('checkbox', { name: /Nur Aufträge, die ich noch signieren muss/ }));
    await waitFor(() => expect(screen.getByText(shownHash('fremd-offen'))).toBeInTheDocument());
    expect(screen.queryByText(shownHash('fremd-signiert'))).toBeNull();
    expect(screen.queryByText(shownHash('eigen-abgelaufen'))).toBeNull();
    expect(urls.some((u) => u.includes(`signer=${ME}`))).toBe(true);
    expect(assigned).toBeChecked();
    expect(assigned).toBeDisabled();
  });

  it('Netzwerkfehler (Safari: Load failed) zeigt eine verstaendliche Meldung statt des rohen Texts', async () => {
    window.fetch.mockImplementation(async () => { throw new TypeError('Load failed'); });
    renderList();
    const box = await screen.findByTestId('job-list-error');
    expect(box).toHaveTextContent(i18n.t('multisig:list.loadFailedNetwork'));
    expect(box).toHaveTextContent('Load failed');
  });

  it('markiert veraltete Jobs und bietet dort kein Signieren an', async () => {
    const onOpenDetail = vi.fn();
    window.fetch.mockImplementation(async () => ({ ok: true, json: async () => [job('tot', { accountId: ME, status: 'obsolete_seq' })] }));
    render(
      <I18nextProvider i18n={i18n}>
        <MultisigJobList publicKey={ME} onBack={() => {}} onOpenDetail={onOpenDetail} />
      </I18nextProvider>
    );
    expect(await screen.findByTestId('job-dead-hint')).toHaveTextContent(i18n.t('multisig:list.deadHint'));
    expect(screen.queryByRole('button', { name: i18n.t('multisig:list.details') })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:list.detailsOnly') }));
    expect(onOpenDetail).toHaveBeenCalledWith('tot', {
      id: 'tot', status: 'obsolete_seq', createdAt: '2026-10-31T12:00:00Z', txHash: hx('tothash'),
    });
  });

  it('ES-8: gibt ledgerCheckPending an das Detail weiter (dort ohne Key nicht ladbar)', async () => {
    const onOpenDetail = vi.fn();
    window.fetch.mockImplementation(async () => ({ ok: true, json: async () => [job('offen-geprueft', { accountId: ME, status: 'obsolete_seq', ledgerCheckPending: true })] }));
    render(
      <I18nextProvider i18n={i18n}>
        <MultisigJobList publicKey={ME} onBack={() => {}} onOpenDetail={onOpenDetail} />
      </I18nextProvider>
    );
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('multisig:list.detailsOnly') }));
    expect(onOpenDetail).toHaveBeenCalledWith('offen-geprueft', expect.objectContaining({ id: 'offen-geprueft', status: 'obsolete_seq', ledgerCheckPending: true }));
  });

  // Review SGE-1: Das Detail bekommt den Klaerungsbeleg mit (ohne Key kann es den Job nicht laden), nur bekannte Felder.
  it('SGE-1: gibt ledgerCheckedAt, createdAt, Hash und beide Flags an das Detail weiter, sonst nichts', async () => {
    const onOpenDetail = vi.fn();
    window.fetch.mockImplementation(async () => ({ ok: true, json: async () => [job('geklaert', {
      accountId: ME, status: 'expired', ledgerCheckPending: false, liveCheckIncomplete: false,
      ledgerCheckedAt: '2026-11-01T10:00:00.000Z', createdAt: '2026-10-31T12:00:00.000Z',
    })] }));
    render(
      <I18nextProvider i18n={i18n}>
        <MultisigJobList publicKey={ME} onBack={() => {}} onOpenDetail={onOpenDetail} />
      </I18nextProvider>
    );
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('multisig:list.detailsOnly') }));
    expect(onOpenDetail).toHaveBeenCalledWith('geklaert', {
      id: 'geklaert', status: 'expired', ledgerCheckPending: false, liveCheckIncomplete: false,
      ledgerCheckedAt: '2026-11-01T10:00:00.000Z', createdAt: '2026-10-31T12:00:00.000Z', txHash: hx('geklaerthash'),
    });
  });

  // Review SGG-5: resolvedAt geht unveraendert mit (beide Serverformen und ein unbrauchbarer Wert); das Detail bewertet ihn.
  it.each([
    ['Node', '2026-11-01T10:00:00.000Z'],
    ['PHP', '2026-11-01T10:00:00+00:00'],
    ['unbrauchbar', 'gestern'],
  ])('SGG-5: gibt resolvedAt (%s) unveraendert an das Detail weiter', async (_n, resolvedAt) => {
    const onOpenDetail = vi.fn();
    window.fetch.mockImplementation(async () => ({ ok: true, json: async () => [job('geklaert', {
      accountId: ME, status: 'expired', resolvedAt, ledgerCheckedAt: '2026-11-01T10:00:00.000Z',
    })] }));
    render(
      <I18nextProvider i18n={i18n}>
        <MultisigJobList publicKey={ME} onBack={() => {}} onOpenDetail={onOpenDetail} />
      </I18nextProvider>
    );
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('multisig:list.detailsOnly') }));
    expect(onOpenDetail).toHaveBeenCalledWith('geklaert', expect.objectContaining({ resolvedAt, ledgerCheckedAt: '2026-11-01T10:00:00.000Z' }));
  });

  it('zeigt submit_unclear als Sendestatus unklar und bietet kein Loeschen an (F-2)', async () => {
    window.fetch.mockImplementation(async () => ({ ok: true, json: async () => [job('unklar', { accountId: ME, status: 'submit_unclear' })] }));
    renderList();
    expect(await screen.findByText('Sendestatus unklar')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Job unklar auswählen' })).toBeDisabled();
    expect(screen.queryByTestId('job-dead-hint')).toBeNull();
  });

  it('ADR 0013: markiert Jobs mit fremden Quellkonten, nicht im Endzustand', async () => {
    window.fetch.mockImplementation(async () => ({ ok: true, json: async () => [
      job('bereit', { accountId: ME, status: 'ready_to_submit', foreignOpSources: ['GOTHER'] }),
      job('fertig', { accountId: ME, status: 'submitted_success', foreignOpSources: ['GOTHER'] }),
      job('normal', { accountId: ME, status: 'ready_to_submit', foreignOpSources: [] }),
      job('unklar', { accountId: ME, status: 'submit_unclear', foreignOpSources: ['GOTHER'] }),
    ] }));
    renderList();
    const hints = await screen.findAllByTestId('job-foreign-sources-hint');
    expect(hints).toHaveLength(1);
    expect(hints[0]).toHaveTextContent('Fremde Quellkonten, wird nicht automatisch gesendet');
  });

  it('ADR 0014: kennzeichnet ausserhalb von SKM gesendete Jobs, ohne Hinweis zu fremder Quelle', async () => {
    window.fetch.mockImplementation(async () => ({ ok: true, json: async () => [
      job('extern', { accountId: ME, status: 'submitted_success', submittedExternally: true, foreignOpSources: ['GOTHER'] }),
      job('externFehl', { accountId: ME, status: 'submitted_failed', submittedExternally: true }),
      job('skm', { accountId: ME, status: 'submitted_success' }),
      job('offen', { accountId: ME, status: 'ready_to_submit', submittedExternally: true }),
    ] }));
    renderList();
    const hints = await screen.findAllByTestId('job-submitted-externally-hint');
    expect(hints.map((h) => h.textContent)).toEqual([
      'Im Ledger gefunden, nicht über diesen Job gesendet',
      'Im Ledger gefunden, nicht über diesen Job gesendet, fehlgeschlagen',
    ]);
    expect(screen.queryByTestId('job-foreign-sources-hint')).toBeNull();
  });

  it('ES-8: noch nicht geklaert (ledgerCheckPending): Hinweis statt "Kann nicht mehr signiert werden", nicht loeschbar', async () => {
    window.fetch.mockImplementation(async () => ({ ok: true, json: async () => [
      job('ungeklaert', { accountId: ME, status: 'obsolete_seq', ledgerCheckPending: true }),
      job('abgelehnt', { accountId: ME, status: 'rejected', ledgerCheckPending: true }),
      job('geklaert', { accountId: ME, status: 'obsolete_seq', ledgerCheckPending: false }),
    ] }));
    renderList();
    const hints = await screen.findAllByTestId('job-ledger-check-pending-hint');
    expect(hints).toHaveLength(2);
    expect(hints[0]).toHaveTextContent('Noch nicht geklärt, ob die Transaktion schon im Ledger steht. Nicht neu anlegen.');
    // Gegenprobe: der geklaerte Job behaelt den bisherigen Hinweis.
    expect(screen.getAllByTestId('job-dead-hint')).toHaveLength(1);
    expect(screen.getByRole('checkbox', { name: 'Job ungeklaert auswählen' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Job abgelehnt auswählen' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Job geklaert auswählen' })).not.toBeDisabled();
  });

  it('bietet kein Loeschen aller Testnet-Jobs mehr an', async () => {
    renderList();
    await waitFor(() => expect(screen.getByText(shownHash('eigen-abgelaufen'))).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /Testnet-Jobs löschen/ })).toBeNull();
  });

  describe('Ausblenden und Loeschen', () => {
    const downloads = [];
    // Review J-6: nach dem Export eigene Bestaetigung, erst dann wird geloescht.
    const confirmExported = async () => {
      fireEvent.click(await screen.findByTestId('job-delete-confirm-ok'));
    };
    beforeEach(() => {
      Object.values(hoisted).forEach((fn) => fn.mockReset());
      // Je Job eine eigene Nonce: das Loeschen muss genau die Nonce seiner Challenge mitschicken.
      hoisted.challenge.mockImplementation(async (id) => ({ challenge: `nonce-${id}` }));
      hoisted.token.mockImplementation(async (id) => `tok-${id}`);
      hoisted.del.mockResolvedValue({ ok: true });
      hoisted.sessionSecret.mockResolvedValue('');
      // J1: Export vor dem Loeschen (jsdom kennt createObjectURL nicht).
      downloads.length = 0;
      URL.createObjectURL = vi.fn((blob) => { downloads.push({ blob }); return 'blob:skm-test'; });
      URL.revokeObjectURL = vi.fn();
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click() {
        downloads[downloads.length - 1].name = this.download;
      });
      window.fetch.mockImplementation(async (url) => {
        urls.push(String(url));
        const list = String(url).includes('signer=')
          ? [job('fremd-offen', { declinedSigners: [{ publicKey: OTHER }] }), job('fremd-gesendet', { status: 'submitted_success' })]
          : [job('eigen-abgelaufen', { accountId: ME, status: 'expired' }), job('eigen-abgelehnt', { accountId: ME, status: 'rejected' })];
        return { ok: true, json: async () => list };
      });
    });

    it('erklaert bei offenen Jobs, warum sie nicht loeschbar sind; abgeschlossene ohne Hinweis (Michael 06.12.)', async () => {
      renderList();
      await waitFor(() => expect(screen.getAllByTestId('job-row')).toHaveLength(4));
      const hints = screen.getAllByTestId('job-open-not-deletable-hint');
      expect(hints).toHaveLength(1);
      expect(hints[0].closest('[data-testid="job-row"]')).toHaveTextContent('Wartet auf Signaturen');
      expect(hints[0]).toHaveTextContent('Die Transaktion bleibt bis zum Ablauf gültig');
    });

    it('nennt im Loeschfeld, wer loeschen darf und dass das Ledger bleibt', async () => {
      hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
      renderList();
      await waitFor(() => expect(screen.getAllByTestId('job-row')).toHaveLength(4));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Alle abgeschlossenen auswählen' }));
      fireEvent.click(screen.getByRole('button', { name: 'Auswahl löschen (3)' }));
      const panel = await screen.findByTestId('job-delete-panel');
      expect(panel).toHaveTextContent('Löschen darf jeder aktuelle Signer des Kontos, egal wer den Auftrag angelegt hat.');
      expect(panel).toHaveTextContent('bleibt im Ledger für alle sichtbar');
    });

    describe('J1: Aufbewahrung gesendeter Jobs und Export vor dem Loeschen', () => {
      const FUTURE = '2099-02-24T12:00:00Z';
      const PAST = '2020-01-01T00:00:00Z';
      const listWith = (sent) => window.fetch.mockImplementation(async (url) => ({
        ok: true,
        json: async () => (String(url).includes('signer=')
          ? sent
          : [job('eigen-abgelaufen', { accountId: ME, status: 'expired' })]),
      }));
      // Ueber arrayBuffer und TextDecoder: der FileReader von jsdom scheitert bei groesseren Dateien am Buffer-Polyfill.
      const readBlob = async (blob) => new TextDecoder().decode(await blob.arrayBuffer());

      it('gesendete Jobs vor deletableAt sind nicht auswaehlbar und zeigen das Datum, danach wieder auswaehlbar', async () => {
        listWith([
          job('gesendet-frisch', { status: 'submitted_success', deletableAt: FUTURE }),
          job('gesendet-alt', { status: 'submitted_failed', deletableAt: PAST }),
          job('gesendet-ohne', { status: 'submitted_success', deletableAt: null }),
        ]);
        renderList();
        await waitFor(() => expect(screen.getAllByTestId('job-row')).toHaveLength(4));
        expect(screen.getByRole('checkbox', { name: 'Job gesendet-frisch auswählen' })).toBeDisabled();
        expect(screen.getByRole('checkbox', { name: 'Job gesendet-ohne auswählen' })).toBeDisabled();
        expect(screen.getByRole('checkbox', { name: 'Job gesendet-alt auswählen' })).not.toBeDisabled();
        const hints = screen.getAllByTestId('job-retention-hint');
        expect(hints).toHaveLength(2);
        expect(hints[0]).toHaveTextContent('An das Netz gesendet (Ergebnis siehe Status), in SKM ab 24.02.2099 löschbar, bis dahin nur ausblenden.');
        expect(hints[1]).toHaveTextContent('kein lesbarer Sendezeitpunkt');
        // Review J-5: kein Satz ueber das Ledger (submitted_failed kann eine Ablehnung vor dem Ledger sein)
        expect(hints[0]).not.toHaveTextContent('Ledger');
        // Alle auswaehlen nimmt nur die loeschbaren, Ausblenden bleibt moeglich.
        fireEvent.click(screen.getByRole('checkbox', { name: 'Alle abgeschlossenen auswählen' }));
        expect(screen.getByRole('button', { name: 'Auswahl löschen (2)' })).toBeInTheDocument();
        expect(screen.getAllByRole('button', { name: 'Ausblenden' })).toHaveLength(4);
      });

      it('meldet 409 retention_period mit eigenem Grund und Datum', async () => {
        hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
        listWith([job('gesendet-alt', { status: 'submitted_success', deletableAt: PAST })]);
        hoisted.del.mockImplementation(async (id) => {
          if (id === 'gesendet-alt') throw Object.assign(new Error('retention_period'), { status: 409, deletableAt: FUTURE });
          return { ok: true };
        });
        renderList();
        await waitFor(() => expect(screen.getAllByTestId('job-row')).toHaveLength(2));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Alle abgeschlossenen auswählen' }));
        fireEvent.click(screen.getByRole('button', { name: 'Auswahl löschen (2)' }));
        await screen.findByTestId('job-delete-panel');
        fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
        await confirmExported();
        const result = await screen.findByTestId('job-delete-result');
        expect(result).toHaveTextContent('1 Jobs gelöscht.');
        expect(result).toHaveTextContent('gesendet, erst ab 24.02.2099 löschbar');
      });

      it('speichert vor der ersten Anfrage die ausgewaehlten Jobs als JSON und sagt das im Loeschfeld', async () => {
        hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
        listWith([job('gesendet-alt', { status: 'submitted_success', deletableAt: PAST })]);
        renderList();
        await waitFor(() => expect(screen.getAllByTestId('job-row')).toHaveLength(2));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Alle abgeschlossenen auswählen' }));
        fireEvent.click(screen.getByRole('button', { name: 'Auswahl löschen (2)' }));
        const panel = await screen.findByTestId('job-delete-panel');
        expect(panel).toHaveTextContent('Zuerst speichert SKM die ausgewählten Jobs als JSON-Datei');
        fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
        await confirmExported();
        await screen.findByTestId('job-delete-result');
        expect(downloads).toHaveLength(1);
        expect(downloads[0].name).toMatch(new RegExp(`^multisig-jobs-testnet-${ME}-.+-loeschung\\.json$`));
        const exported = JSON.parse(await readBlob(downloads[0].blob));
        expect(exported.map((j) => j.id).sort()).toEqual(['eigen-abgelaufen', 'gesendet-alt']);
        expect(URL.createObjectURL.mock.invocationCallOrder[0]).toBeLessThan(hoisted.challenge.mock.invocationCallOrder[0]);
        expect(hoisted.del).toHaveBeenCalledTimes(2);
      });

      it('J-6: erst Datei, dann eigene Bestaetigung mit Fokus auf Abbrechen; geloescht wird erst nach Jetzt loeschen', async () => {
        hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
        renderList();
        await waitFor(() => expect(screen.getAllByTestId('job-row')).toHaveLength(4));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Alle abgeschlossenen auswählen' }));
        fireEvent.click(screen.getByRole('button', { name: 'Auswahl löschen (3)' }));
        await screen.findByTestId('job-delete-panel');
        fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
        const dialog = await screen.findByTestId('job-delete-confirm');
        expect(dialog).toHaveTextContent('Datei gespeichert? 3 Jobs jetzt löschen');
        expect(dialog).toHaveTextContent('Prüfe, ob die Datei gespeichert wurde');
        // DialogShell setzt den Anfangsfokus im Effekt nach dem Rendern; unter Last kann findBy vorher zurueckkehren.
        await waitFor(() => expect(screen.getByTestId('job-delete-confirm-cancel')).toHaveFocus());
        expect(downloads).toHaveLength(1);
        // Blob-URL noch nicht freigegeben (manche Browser lesen die Datei erst nach dem Speichern-Dialog)
        expect(URL.revokeObjectURL).not.toHaveBeenCalled();
        expect(hoisted.challenge).not.toHaveBeenCalled();
        expect(hoisted.del).not.toHaveBeenCalled();
        // Waehrend der Rueckfrage startet ein weiterer Klick keinen zweiten Export
        expect(screen.getByRole('button', { name: 'Löschen' })).toBeDisabled();
        fireEvent.click(screen.getByTestId('job-delete-confirm-ok'));
        const result = await screen.findByTestId('job-delete-result');
        expect(result).toHaveTextContent('3 Jobs gelöscht.');
        expect(hoisted.del).toHaveBeenCalledTimes(3);
        expect(downloads).toHaveLength(1);
        // geloescht werden genau die exportierten Jobs
        const exported = JSON.parse(await readBlob(downloads[0].blob)).map((j) => j.id).sort();
        expect(hoisted.del.mock.calls.map((c) => c[0]).sort()).toEqual(exported);
      });

      it('J-6: Abbrechen in der Rueckfrage loescht nichts und leert das Key-Feld', async () => {
        renderList();
        await waitFor(() => expect(screen.getAllByTestId('job-row')).toHaveLength(4));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Alle abgeschlossenen auswählen' }));
        fireEvent.click(screen.getByRole('button', { name: 'Auswahl löschen (3)' }));
        await screen.findByTestId('job-delete-panel');
        fireEvent.change(screen.getByLabelText('Secret Key zum Löschen'), { target: { value: ME_SECRET } });
        fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
        await screen.findByTestId('job-delete-confirm');
        fireEvent.click(screen.getByTestId('job-delete-confirm-cancel'));
        expect(await screen.findByText('Nicht gelöscht. Die Datei wurde trotzdem an den Browser übergeben.')).toBeInTheDocument();
        expect(screen.queryByTestId('job-delete-confirm')).toBeNull();
        expect(screen.getByLabelText('Secret Key zum Löschen')).toHaveValue('');
        expect(hoisted.challenge).not.toHaveBeenCalled();
        expect(hoisted.del).not.toHaveBeenCalled();
      });

      it('J-6: Kontowechsel waehrend der Rueckfrage schliesst sie, es wird nichts geloescht', async () => {
        hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
        const ui = (pk) => (
          <I18nextProvider i18n={i18n}>
            <MultisigJobList publicKey={pk} onBack={() => {}} onOpenDetail={() => {}} />
          </I18nextProvider>
        );
        const view = render(ui(ME));
        await waitFor(() => expect(screen.getAllByTestId('job-row')).toHaveLength(4));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Alle abgeschlossenen auswählen' }));
        fireEvent.click(screen.getByRole('button', { name: 'Auswahl löschen (3)' }));
        await screen.findByTestId('job-delete-panel');
        fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
        await screen.findByTestId('job-delete-confirm');
        view.rerender(ui(OTHER));
        await waitFor(() => expect(screen.queryByTestId('job-delete-confirm')).toBeNull());
        expect(hoisted.del).not.toHaveBeenCalled();
      });

      it('loescht nichts, wenn der Export scheitert', async () => {
        hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
        URL.createObjectURL = vi.fn(() => { throw new Error('kein Speicher'); });
        renderList();
        await waitFor(() => expect(screen.getAllByTestId('job-row')).toHaveLength(4));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Alle abgeschlossenen auswählen' }));
        fireEvent.click(screen.getByRole('button', { name: 'Auswahl löschen (3)' }));
        await screen.findByTestId('job-delete-panel');
        fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
        expect(await screen.findByText('Die JSON-Datei mit den ausgewählten Jobs konnte nicht erstellt werden. Es wurde nichts gelöscht.')).toBeInTheDocument();
        expect(hoisted.challenge).not.toHaveBeenCalled();
        expect(hoisted.del).not.toHaveBeenCalled();
        expect(screen.getByTestId('job-delete-panel')).toBeInTheDocument();
      });
    });

    it('blendet nur lokal aus und wieder ein', async () => {
      const view = renderList();
      await waitFor(() => expect(screen.getAllByTestId('job-row')).toHaveLength(4));
      fireEvent.click(screen.getAllByRole('button', { name: 'Ausblenden' })[0]);
      expect(screen.getAllByTestId('job-row')).toHaveLength(3);
      view.unmount();
      renderList();
      await waitFor(() => expect(screen.getAllByTestId('job-row')).toHaveLength(3));
      fireEvent.click(screen.getByRole('checkbox', { name: /Ausgeblendete anzeigen \(1\)/ }));
      expect(screen.getAllByTestId('job-row')).toHaveLength(4);
      fireEvent.click(screen.getByRole('button', { name: 'Einblenden' }));
      expect(screen.queryByRole('checkbox', { name: /Ausgeblendete anzeigen/ })).toBeNull();
      expect(screen.getAllByTestId('job-row')).toHaveLength(4);
    });

    it('waehlt nur abgeschlossene Jobs und loescht sie mit dem eingegebenen Key', async () => {
      renderList();
      await waitFor(() => expect(screen.getAllByTestId('job-row')).toHaveLength(4));
      expect(screen.getByRole('checkbox', { name: 'Job fremd-offen auswählen' })).toBeDisabled();
      expect(screen.getAllByText(/abgelehnt/).length).toBeGreaterThan(0);
      fireEvent.click(screen.getByRole('checkbox', { name: 'Alle abgeschlossenen auswählen' }));
      fireEvent.click(screen.getByRole('button', { name: 'Auswahl löschen (3)' }));
      const panel = await screen.findByTestId('job-delete-panel');
      fireEvent.change(screen.getByLabelText('Secret Key zum Löschen'), { target: { value: 'SKAPUTT' } });
      fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
      expect(await screen.findByText('Ungültiger Secret Key.')).toBeInTheDocument();
      expect(hoisted.del).not.toHaveBeenCalled();
      expect(panel).toBeInTheDocument();
    });

    it('ADR 0014 (ES-3): Loeschen vor der Klaerung meldet einen eigenen Grund', async () => {
      hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
      hoisted.del.mockImplementation(async (id) => {
        if (id === 'eigen-abgelaufen') throw Object.assign(new Error('ledger_check_pending'), { status: 409 });
        return { ok: true };
      });
      renderList();
      await waitFor(() => expect(screen.getAllByTestId('job-row')).toHaveLength(4));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Alle abgeschlossenen auswählen' }));
      fireEvent.click(screen.getByRole('button', { name: 'Auswahl löschen (3)' }));
      await screen.findByTestId('job-delete-panel');
      fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
      await confirmExported();
      const result = await screen.findByTestId('job-delete-result');
      expect(result).toHaveTextContent('noch nicht im Ledger geprüft, die Liste später neu laden und dann löschen');
    });

    it('loescht mit gemerktem Key ohne Abfrage und meldet Fehler je Job', async () => {
      hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
      hoisted.del.mockImplementation(async (id) => {
        if (id === 'fremd-gesendet') throw Object.assign(new Error('forbidden'), { status: 403 });
        if (id === 'eigen-abgelehnt') throw Object.assign(new Error('not_final'), { status: 409 });
        return { ok: true };
      });
      renderList();
      await waitFor(() => expect(screen.getAllByTestId('job-row')).toHaveLength(4));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Alle abgeschlossenen auswählen' }));
      fireEvent.click(screen.getByRole('button', { name: 'Auswahl löschen (3)' }));
      await screen.findByTestId('job-delete-panel');
      expect(screen.queryByLabelText('Secret Key zum Löschen')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
      await confirmExported();
      const result = await screen.findByTestId('job-delete-result');
      expect(result).toHaveTextContent('1 Jobs gelöscht.');
      expect(result).toHaveTextContent('kein Signer');
      expect(result).toHaveTextContent('nicht abgeschlossen');
      expect(hoisted.del.mock.calls.map((c) => c[0]).sort()).toEqual(['eigen-abgelaufen', 'eigen-abgelehnt', 'fremd-gesendet']);
      // C1: Signatur mit Zweck delete direkt an den Loesch-Endpunkt, kein Token mehr.
      expect(hoisted.del).toHaveBeenCalledWith('eigen-abgelaufen', ME, 'signature:delete', 'nonce-eigen-abgelaufen');
      hoisted.del.mock.calls.forEach(([id, , , nonce]) => expect(nonce).toBe(`nonce-${id}`));
      expect(hoisted.challenge).toHaveBeenCalledWith('eigen-abgelaufen', ME);
      expect(hoisted.token).not.toHaveBeenCalled();
    });
    it('R2: meldet bei nicht erreichbarem Horizon (503) "Horizon nicht erreichbar" statt "kein Signer"', async () => {
      hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
      hoisted.del.mockImplementation(async () => { throw Object.assign(new Error('horizon_unavailable'), { status: 503 }); });
      renderList();
      await waitFor(() => expect(screen.getAllByTestId('job-row')).toHaveLength(4));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Alle abgeschlossenen auswählen' }));
      fireEvent.click(screen.getByRole('button', { name: 'Auswahl löschen (3)' }));
      await screen.findByTestId('job-delete-panel');
      fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
      await confirmExported();
      const result = await screen.findByTestId('job-delete-result');
      expect(result).toHaveTextContent('Horizon nicht erreichbar');
      expect(result).not.toHaveTextContent('kein Signer');
    });
    describe('429 beim Loeschen mehrerer Jobs: warten und weiter', () => {
      // Nur setInterval ist gefaelscht, waitFor und findBy laufen mit echten Timeouts weiter.
      beforeEach(() => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }); });
      afterEach(() => { vi.useRealTimers(); });

      const tooMany = (retryAfter) => Object.assign(new Error('too_many_requests'), { status: 429, retryAfter });
      const startDelete = async () => {
        await waitFor(() => expect(screen.getAllByTestId('job-row')).toHaveLength(4));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Alle abgeschlossenen auswählen' }));
        fireEvent.click(screen.getByRole('button', { name: 'Auswahl löschen (3)' }));
        await screen.findByTestId('job-delete-panel');
        const button = screen.getByRole('button', { name: 'Löschen' });
        fireEvent.click(button);
        fireEvent.click(button);
        await confirmExported();
      };

      it('wartet nach Retry-After mit Countdown und loescht danach denselben Job, Doppelklick ergibt einen Lauf', async () => {
        hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
        hoisted.challenge
          .mockImplementationOnce(async (id) => ({ challenge: `nonce-${id}` }))
          .mockImplementationOnce(async () => { throw tooMany(2); });
        renderList();
        await startDelete();
        const wait = await screen.findByTestId('job-delete-wait');
        expect(wait).toHaveTextContent('Es geht in 2 s automatisch weiter (1 von 3 erledigt)');
        await act(async () => { vi.advanceTimersByTime(1000); });
        expect(screen.getByTestId('job-delete-wait')).toHaveTextContent('in 1 s');
        expect(hoisted.del).toHaveBeenCalledTimes(1);
        await act(async () => { vi.advanceTimersByTime(1000); });
        const result = await screen.findByTestId('job-delete-result');
        expect(result).toHaveTextContent('3 Jobs gelöscht.');
        expect(result).not.toHaveTextContent('nicht mehr versucht');
        expect(screen.queryByTestId('job-delete-wait')).toBeNull();
        expect(hoisted.del).toHaveBeenCalledTimes(3);
        // derselbe Job nach dem Warten mit neuer Challenge
        expect(hoisted.challenge).toHaveBeenCalledTimes(4);
        expect(hoisted.challenge.mock.calls[1][0]).toBe(hoisted.challenge.mock.calls[2][0]);
      });

      it('hoert nach wiederholtem 429 fuer denselben Job auf und meldet die nicht versuchten Jobs', async () => {
        hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
        hoisted.del.mockImplementationOnce(async () => ({ ok: true }));
        hoisted.del.mockImplementation(async () => { throw tooMany(1); });
        renderList();
        await startDelete();
        for (let i = 0; i < 3; i += 1) {
          await screen.findByTestId('job-delete-wait');
          await act(async () => { vi.advanceTimersByTime(1000); });
        }
        const result = await screen.findByTestId('job-delete-result');
        expect(result).toHaveTextContent('1 Jobs gelöscht.');
        expect(result).toHaveTextContent('wiederholt zu viele Anfragen gemeldet. 2 Jobs wurden nicht mehr versucht');
        // erster Job plus vier Versuche fuer den zweiten (einmal plus drei nach dem Warten)
        expect(hoisted.del).toHaveBeenCalledTimes(5);
      });

      it('Abbrechen waehrend des Wartens beendet das Loeschen ohne weitere Anfrage', async () => {
        hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
        hoisted.del.mockImplementationOnce(async () => ({ ok: true }));
        hoisted.del.mockImplementationOnce(async () => { throw tooMany(30); });
        renderList();
        await startDelete();
        await screen.findByTestId('job-delete-wait');
        fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
        const result = await screen.findByTestId('job-delete-result');
        expect(result).toHaveTextContent('1 Jobs gelöscht.');
        expect(result).toHaveTextContent('Abgebrochen. 2 Jobs wurden nicht mehr versucht.');
        await act(async () => { vi.advanceTimersByTime(60_000); });
        expect(hoisted.del).toHaveBeenCalledTimes(2);
      });

      it('Kontowechsel mitten im Loeschen: kein Ergebnis und keine Jobs des alten Kontos beim neuen (B1-1)', async () => {
        hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
        let resolveDel;
        hoisted.del.mockImplementationOnce(() => new Promise((resolve) => { resolveDel = resolve; }));
        const listFor = (url) => (String(url).includes(OTHER)
          ? [job('b-eigen', { accountId: OTHER, status: 'expired' })]
          : String(url).includes('signer=')
            ? [job('fremd-offen'), job('fremd-gesendet', { status: 'submitted_success' })]
            : [job('eigen-abgelaufen', { accountId: ME, status: 'expired' }), job('eigen-abgelehnt', { accountId: ME, status: 'rejected' })]);
        window.fetch.mockImplementation(async (url) => ({ ok: true, json: async () => listFor(url) }));
        const ui = (pk) => (
          <I18nextProvider i18n={i18n}>
            <MultisigJobList publicKey={pk} onBack={() => {}} onOpenDetail={() => {}} />
          </I18nextProvider>
        );
        const view = render(ui(ME));
        await startDelete();
        await waitFor(() => expect(hoisted.del).toHaveBeenCalledTimes(1));

        view.rerender(ui(OTHER));
        await waitFor(() => expect(screen.getAllByTestId('job-row')).toHaveLength(1));
        await act(async () => { resolveDel({ ok: true }); });
        // dem alten Lauf Zeit geben, ein Ergebnis oder die alte Liste zu schreiben
        await new Promise((r) => { setTimeout(r, 50); });
        expect(screen.queryByTestId('job-delete-result')).toBeNull();
        const rows = screen.getAllByTestId('job-row');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toHaveTextContent(OTHER);
        expect(hoisted.del).toHaveBeenCalledTimes(1);
      });

      it('Abbrechen waehrend einer laufenden Anfrage zaehlt den Job und versucht keinen weiteren', async () => {
        hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
        let resolveDel;
        hoisted.del.mockImplementationOnce(() => new Promise((resolve) => { resolveDel = resolve; }));
        renderList();
        await startDelete();
        await waitFor(() => expect(hoisted.del).toHaveBeenCalledTimes(1));
        fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
        await act(async () => { resolveDel({ ok: true }); });
        const result = await screen.findByTestId('job-delete-result');
        expect(result).toHaveTextContent('1 Jobs gelöscht.');
        expect(result).toHaveTextContent('Abgebrochen. 2 Jobs wurden nicht mehr versucht.');
        expect(hoisted.del).toHaveBeenCalledTimes(1);
      });

      it('Abbrechen nach einem Fehler: Fehler und Abbruch stehen beide im Ergebnis', async () => {
        hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
        let rejectDel;
        hoisted.del.mockImplementationOnce(() => new Promise((_, reject) => { rejectDel = reject; }));
        renderList();
        await startDelete();
        await waitFor(() => expect(hoisted.del).toHaveBeenCalledTimes(1));
        fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
        await act(async () => { rejectDel(Object.assign(new Error('forbidden'), { status: 403 })); });
        const result = await screen.findByTestId('job-delete-result');
        expect(result).toHaveTextContent('0 Jobs gelöscht.');
        expect(result).toHaveTextContent('kein Signer');
        expect(result).toHaveTextContent('Abgebrochen. 2 Jobs wurden nicht mehr versucht.');
      });

      it('Verlassen der Seite waehrend des Wartens sendet keine weitere Anfrage', async () => {
        hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
        hoisted.del.mockImplementationOnce(async () => { throw tooMany(5); });
        const view = renderList();
        await startDelete();
        await screen.findByTestId('job-delete-wait');
        view.unmount();
        await act(async () => { vi.advanceTimersByTime(10_000); });
        expect(hoisted.del).toHaveBeenCalledTimes(1);
        expect(hoisted.challenge).toHaveBeenCalledTimes(1);
      });
    });

    it('begrenzt die Wartezeit nach 429 und nimmt ohne Angabe 60 s', () => {
      expect(deleteRetryWaitSeconds({ retryAfter: 17 })).toBe(17);
      expect(deleteRetryWaitSeconds({ retryAfter: 0.2 })).toBe(1);
      expect(deleteRetryWaitSeconds({ retryAfter: 9999 })).toBe(120);
      expect(deleteRetryWaitSeconds({})).toBe(60);
      expect(deleteRetryWaitSeconds({ retryAfter: 'x' })).toBe(60);
      expect(deleteRetryWaitSeconds({ retryAfter: -3 })).toBe(60);
    });
  });
});

describe('SGA Gruppe 3: Jobliste', () => {
  const json = (rows, total) => new Response(JSON.stringify(rows), {
    headers: total == null ? {} : { 'X-Total-Count': String(total) },
  });
  const params = (url) => new URL(url, window.location.origin).searchParams;
  const jobCheckbox = (id) => ({ name: i18n.t('multisig:list.select', { id }) });
  const findJob = (id) => screen.findByRole('checkbox', jobCheckbox(id));
  const rowOf = (id) => screen.getAllByTestId('job-row').find((r) => within(r).queryByRole('checkbox', jobCheckbox(id)));
  const more = () => screen.getByRole('button', { name: i18n.t('multisig:list.loadMore') });
  const list = () => (
    <I18nextProvider i18n={i18n}>
      <MultisigJobList publicKey={ME} />
    </I18nextProvider>
  );
  const serve = (getRows, pageSize = 2) => async (url) => {
    if (params(url).has('signer')) return json([], 0);
    const rows = getRows();
    const offset = Number(params(url).get('offset'));
    return json(rows.slice(offset, offset + pageSize), rows.length);
  };
  let fetchMock;
  beforeEach(() => {
    fetchMock = vi.spyOn(window, 'fetch');
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
  });

  // Review SGA-5: Kopf und Liste lesen dasselbe Netz.
  it.each([
    ['Randzeichen', ' testnet ', 'testnet'],
    ['Kleinbuchstaben', 'testnet', 'testnet'],
    ['Alias', 'test', 'testnet'],
    ['Mainnet', 'PUBLIC', 'public'],
    ['unbekannt', 'xyz', 'public'],
  ])('SGA-5: gespeichertes Netz mit %s: Konto- und Signerabfrage im Netz des Kopfs', async (_n, stored, expected) => {
    window.localStorage.setItem('SKM_NETWORK', stored);
    fetchMock.mockImplementation(async () => json([], 0));
    render(list());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls.map(([url]) => params(url).get('network'))).toEqual([expected, expected]);
  });

  it('SGA-5: Netzwechsel per Ereignis fragt danach das neue Netz ab', async () => {
    fetchMock.mockImplementation(async () => json([], 0));
    render(list());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    act(() => {
      window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
      window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'PUBLIC' }));
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    expect(fetchMock.mock.calls.slice(2).map(([url]) => params(url).get('network'))).toEqual(['public', 'public']);
  });

  // Review SGA-3: nur ein lesbarer, zum Hash passender Beleg bei abgeschlossener Pruefung schlaegt einen unklaren Submit.
  const later = [
    ['resolvedAt als Objekt', { status: 'expired', resolvedAt: {} }],
    ['resolvedAt unlesbar', { status: 'expired', resolvedAt: 'not-a-date' }],
    ['anderer Hash', { status: 'expired', resolvedAt: '2026-12-14T10:00:00.000Z', txHash: hx('h-anders') }],
    ['ledgerCheckPending als Text', { status: 'expired', resolvedAt: '2026-12-14T10:00:00.000Z', ledgerCheckPending: 'true' }],
  ];
  it.each(later)('SGA-3: Nachladen, unklar gegen %s: bleibt unklar und nicht auswaehlbar', async (_n, change) => {
    let rows = [job('a', { accountId: ME }), job('b', { accountId: ME, status: 'submit_unclear', txHash: hx('h-b') }), job('c', { accountId: ME })];
    fetchMock.mockImplementation(serve(() => rows));
    render(list());
    await findJob('b');
    rows = rows.map((r) => (r.id === 'b' ? { ...r, ...change } : r));
    fireEvent.click(more());
    await findJob('c');
    expect(rowOf('b').textContent).toContain(i18n.t('multisig:list.status.submit_unclear'));
    expect(screen.getByRole('checkbox', jobCheckbox('b'))).toBeDisabled();
  });

  it.each(later)('SGA-3: Erstladen, unklar neben %s in der anderen Abfrage: bleibt unklar', async (_n, change) => {
    fetchMock.mockImplementation(async (url) => (params(url).has('signer')
      ? json([job('dup', { accountId: ME, txHash: hx('h-dup'), ...change })], 1)
      : json([job('dup', { accountId: ME, status: 'submit_unclear', txHash: hx('h-dup') })], 1)));
    render(list());
    await findJob('dup');
    expect(rowOf('dup').textContent).toContain(i18n.t('multisig:list.status.submit_unclear'));
    expect(screen.getByRole('checkbox', jobCheckbox('dup'))).toBeDisabled();
  });

  it('SGA-3: anderer Hash fuer dieselbe ID zeigt den Widerspruchshinweis', async () => {
    fetchMock.mockImplementation(async (url) => (params(url).has('signer')
      ? json([job('dup', { accountId: ME, status: 'expired', resolvedAt: '2026-12-14T10:00:00.000Z', ledgerCheckedAt: '2026-12-14T10:00:00.000Z', txHash: hx('h-2') })], 1)
      : json([job('dup', { accountId: ME, status: 'submit_unclear', txHash: hx('h-1') })], 1)));
    render(list());
    await findJob('dup');
    expect(screen.getByTestId('job-list-conflict')).toBeInTheDocument();
  });

  it('SGA-3: ledgerCheckPending als Text macht einen Endzustand nicht loeschbar', async () => {
    fetchMock.mockImplementation(serve(() => [job('x', { accountId: ME, status: 'expired', ledgerCheckPending: 'false' })]));
    render(list());
    expect(await findJob('x')).toBeDisabled();
  });

  it('SGA-3 Gegenprobe: lesbarer Beleg mit gleichem Hash (PHP-Format) klaert den unklaren Submit', async () => {
    let rows = [job('a', { accountId: ME }), job('b', { accountId: ME, status: 'submit_unclear', txHash: hx('h-b') }), job('c', { accountId: ME })];
    fetchMock.mockImplementation(serve(() => rows));
    render(list());
    await findJob('b');
    rows = rows.map((r) => (r.id === 'b' ? { ...r, status: 'expired', resolvedAt: '2026-12-14T10:00:00+00:00', ledgerCheckedAt: '2026-12-14T10:00:00+00:00', ledgerCheckPending: false } : r));
    fireEvent.click(more());
    await findJob('c');
    await waitFor(() => expect(rowOf('b').textContent).toContain(i18n.t('multisig:list.status.expired')));
  });

  describe('SGA-4: vorgemerkte Loeschung', () => {
    let rows;
    let gate;
    beforeEach(() => {
      Object.values(hoisted).forEach((fn) => fn.mockReset());
      hoisted.challenge.mockImplementation(async (id) => ({ challenge: `nonce-${id}` }));
      hoisted.del.mockResolvedValue({ ok: true });
      hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
      URL.createObjectURL = vi.fn(() => 'blob:skm-test');
      URL.revokeObjectURL = vi.fn();
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      rows = [job('a', { accountId: ME }), job('b', { accountId: ME, status: 'expired', txHash: hx('h-b') }), job('c', { accountId: ME })];
      gate = null;
      const base = serve(() => rows);
      fetchMock.mockImplementation(async (url) => {
        if (gate && params(url).get('offset') !== '0') await gate;
        return base(url);
      });
    });
    const exportB = async () => {
      render(list());
      fireEvent.click(await findJob('b'));
      fireEvent.click(screen.getByRole('button', { name: 'Auswahl löschen (1)' }));
      await screen.findByTestId('job-delete-panel');
      fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
      await screen.findByTestId('job-delete-confirm');
    };
    const changedText = () => i18n.t('multisig:list.deleteListChanged');

    it('waehrend des Nachladens: Jetzt loeschen loescht nichts', async () => {
      await exportB();
      let open;
      gate = new Promise((r) => { open = r; });
      fireEvent.click(more());
      fireEvent.click(screen.getByTestId('job-delete-confirm-ok'));
      await screen.findByText(changedText());
      open();
      await findJob('c');
      expect(hoisted.challenge).not.toHaveBeenCalled();
      expect(hoisted.del).not.toHaveBeenCalled();
    });

    it('nach dem Nachladen mit neuem Widerspruch: Jetzt loeschen loescht nichts', async () => {
      await exportB();
      rows = rows.map((r) => (r.id === 'b' ? { ...r, status: 'submit_unclear' } : r));
      fireEvent.click(more());
      await findJob('c');
      fireEvent.click(screen.getByTestId('job-delete-confirm-ok'));
      await screen.findByText(changedText());
      expect(hoisted.challenge).not.toHaveBeenCalled();
      expect(hoisted.del).not.toHaveBeenCalled();
    });

    it('Stand aendert sich waehrend des Loeschlaufs: der naechste Job wird nicht geloescht', async () => {
      rows = [job('b', { accountId: ME, status: 'expired', txHash: hx('h-b') }), job('d', { accountId: ME, status: 'expired', txHash: hx('h-d') }), job('c', { accountId: ME })];
      let releaseFirst;
      hoisted.del.mockImplementationOnce(() => new Promise((r) => { releaseFirst = () => r({ ok: true }); }));
      render(list());
      await findJob('d');
      fireEvent.click(screen.getByRole('checkbox', { name: 'Alle abgeschlossenen auswählen' }));
      fireEvent.click(screen.getByRole('button', { name: 'Auswahl löschen (2)' }));
      await screen.findByTestId('job-delete-panel');
      fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
      fireEvent.click(await screen.findByTestId('job-delete-confirm-ok'));
      await waitFor(() => expect(hoisted.del).toHaveBeenCalledTimes(1));
      rows = rows.map((r) => (r.id === 'd' ? { ...r, status: 'submit_unclear' } : r));
      fireEvent.click(more());
      await findJob('c');
      await act(async () => { releaseFirst(); await new Promise((r) => setTimeout(r, 20)); });
      await screen.findByText(changedText());
      expect(hoisted.del).toHaveBeenCalledTimes(1);
      expect(hoisted.del.mock.calls[0][0]).toBe('b');
    });

    it('Gegenprobe: unveraendert nachgeladen, dann genau ein Loeschaufruf fuer b', async () => {
      await exportB();
      fireEvent.click(more());
      await findJob('c');
      fireEvent.click(screen.getByTestId('job-delete-confirm-ok'));
      await waitFor(() => expect(hoisted.del).toHaveBeenCalledTimes(1));
      expect(hoisted.del.mock.calls[0][0]).toBe('b');
    });
  });
});

describe('SGB Gruppe 1: Jobliste', () => {
  const json = (rows, total) => new Response(JSON.stringify(rows), {
    headers: total == null ? {} : { 'X-Total-Count': String(total) },
  });
  const params = (url) => new URL(url, window.location.origin).searchParams;
  const jobCheckbox = (id) => ({ name: i18n.t('multisig:list.select', { id }) });
  const findJob = (id) => screen.findByRole('checkbox', jobCheckbox(id));
  const rowOf = (id) => screen.getAllByTestId('job-row').find((r) => within(r).queryByRole('checkbox', jobCheckbox(id)));
  const more = () => screen.getByRole('button', { name: i18n.t('multisig:list.loadMore') });
  const list = () => (
    <I18nextProvider i18n={i18n}>
      <MultisigJobList publicKey={ME} />
    </I18nextProvider>
  );
  const serve = (getRows, pageSize = 2) => async (url) => {
    if (params(url).has('signer')) return json([], 0);
    const rows = getRows();
    const offset = Number(params(url).get('offset'));
    return json(rows.slice(offset, offset + pageSize), rows.length);
  };
  const hold = () => {
    let release;
    const promise = new Promise((r) => { release = r; });
    return { promise, release: (v) => release(v) };
  };
  let fetchMock;
  beforeEach(() => {
    fetchMock = vi.spyOn(window, 'fetch');
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
  });

  // Review SGB-12: unbrauchbare Klaerungsbelege verdraengen einen unklaren Submit nicht.
  const weak = [
    ['resolvedAt "0"', { status: 'expired', resolvedAt: '0' }],
    ['30. Februar', { status: 'expired', resolvedAt: '2026-02-30T10:00:00.000Z' }],
    ['ledgerCheckPending null', { status: 'expired', resolvedAt: '2026-12-14T10:00:00.000Z', ledgerCheckPending: null }],
    ['liveCheckIncomplete', { status: 'expired', resolvedAt: '2026-12-14T10:00:00.000Z', liveCheckIncomplete: true }],
    ['leerer Hash', { status: 'expired', resolvedAt: '2026-12-14T10:00:00.000Z', txHash: '' }],
    ['rejected', { status: 'rejected', resolvedAt: '2026-12-14T10:00:00.000Z' }],
  ];
  it.each(weak)('SGB-12: Erstladen, unklar neben %s: bleibt unklar und gesperrt', async (_n, change) => {
    fetchMock.mockImplementation(async (url) => (params(url).has('signer')
      ? json([job('dup', { accountId: ME, txHash: hx('h-dup'), ...change })], 1)
      : json([job('dup', { accountId: ME, status: 'submit_unclear', txHash: hx('h-dup') })], 1)));
    render(list());
    await findJob('dup');
    expect(rowOf('dup').textContent).toContain(i18n.t('multisig:list.status.submit_unclear'));
    expect(screen.getByRole('checkbox', jobCheckbox('dup'))).toBeDisabled();
  });
  it.each(weak)('SGB-12: Nachladen, unklar gegen %s: bleibt unklar', async (_n, change) => {
    let rows = [job('a', { accountId: ME }), job('b', { accountId: ME, status: 'submit_unclear', txHash: hx('h-b') }), job('c', { accountId: ME })];
    fetchMock.mockImplementation(serve(() => rows));
    render(list());
    await findJob('b');
    rows = rows.map((r) => (r.id === 'b' ? { ...r, ...change } : r));
    fireEvent.click(more());
    await findJob('c');
    expect(rowOf('b').textContent).toContain(i18n.t('multisig:list.status.submit_unclear'));
  });
  it('SGB-12: ledgerCheckPending null macht einen Endzustand nicht loeschbar', async () => {
    fetchMock.mockImplementation(serve(() => [job('x', { accountId: ME, status: 'expired', ledgerCheckPending: null })]));
    render(list());
    expect(await findJob('x')).toBeDisabled();
  });
  it('SGB-12 Gegenprobe: Node-Format mit Millisekunden klaert den unklaren Submit', async () => {
    fetchMock.mockImplementation(async (url) => (params(url).has('signer')
      ? json([job('dup', { accountId: ME, status: 'expired', resolvedAt: '2026-12-14T10:00:00.000Z', ledgerCheckedAt: '2026-12-14T10:00:00.000Z', ledgerCheckPending: false, txHash: hx('h-dup') })], 1)
      : json([job('dup', { accountId: ME, status: 'submit_unclear', txHash: hx('h-dup') })], 1)));
    render(list());
    await findJob('dup');
    expect(rowOf('dup').textContent).toContain(i18n.t('multisig:list.status.expired'));
  });

  // Review SGB-13: Ein Hash-Widerspruch bleibt bis zum vollstaendigen Neuabruf.
  it('SGB-13: dritte Antwort mit gueltiger Klaerung hebt den Widerspruch nicht auf', async () => {
    let accountRows = [job('a', { accountId: ME }), job('b', { accountId: ME, status: 'submit_unclear', txHash: hx('h1') }), job('c', { accountId: ME })];
    fetchMock.mockImplementation(async (url) => {
      if (params(url).has('signer')) return json([job('b', { accountId: ME, status: 'expired', txHash: hx('h2') })], 1);
      return serve(() => accountRows)(url);
    });
    render(list());
    await findJob('b');
    expect(screen.getByTestId('job-list-conflict')).toBeInTheDocument();
    accountRows = accountRows.map((r) => (r.id === 'b' ? { ...r, status: 'expired', resolvedAt: '2026-12-14T10:00:00.000Z', ledgerCheckedAt: '2026-12-14T10:00:00.000Z', ledgerCheckPending: false } : r));
    fireEvent.click(more());
    await findJob('c');
    expect(screen.getByTestId('job-list-conflict')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', jobCheckbox('b'))).toBeDisabled();
    expect(rowOf('b').textContent).toContain(i18n.t('multisig:list.status.submit_unclear'));
  });

  describe('Loeschablauf', () => {
    let rows;
    beforeEach(() => {
      Object.values(hoisted).forEach((fn) => fn.mockReset());
      hoisted.challenge.mockImplementation(async (id) => ({ challenge: `nonce-${id}` }));
      hoisted.del.mockResolvedValue({ ok: true });
      hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
      URL.createObjectURL = vi.fn(() => 'blob:skm-test');
      URL.revokeObjectURL = vi.fn();
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      rows = [job('a', { accountId: ME, status: 'expired', txHash: hx('h-a') }), job('b', { accountId: ME, status: 'expired', txHash: hx('h-b') }), job('c', { accountId: ME })];
      fetchMock.mockImplementation(serve(() => rows));
    });
    const openPanelWith = async (...ids) => {
      render(list());
      for (const id of ids) fireEvent.click(await findJob(id));
      fireEvent.click(screen.getByRole('button', { name: `Auswahl löschen (${ids.length})` }));
      await screen.findByTestId('job-delete-panel');
    };
    const lock = async () => {
      const { clearAllSessionSecrets } = await import('../../utils/sessionSecrets.js');
      act(() => { clearAllSessionSecrets(); });
    };

    it('SGB-16: Auswahl waehrend des Key-Lesens gesperrt, geloescht wird nur die Auswahl vom Klick', async () => {
      await openPanelWith('b');
      const key = hold();
      hoisted.sessionSecret.mockImplementationOnce(() => key.promise);
      fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
      await waitFor(() => expect(screen.getByRole('checkbox', jobCheckbox('a'))).toBeDisabled());
      expect(screen.getByRole('checkbox', jobCheckbox('b'))).toBeDisabled();
      await act(async () => { key.release(ME_SECRET); await new Promise((r) => setTimeout(r, 10)); });
      fireEvent.click(await screen.findByTestId('job-delete-confirm-ok'));
      await waitFor(() => expect(hoisted.del).toHaveBeenCalledTimes(1));
      expect(hoisted.del.mock.calls[0][0]).toBe('b');
    });

    it('SGB-17: Abbrechen waehrend des Key-Lesens: kein Export, keine Bestaetigung', async () => {
      await openPanelWith('b');
      const key = hold();
      hoisted.sessionSecret.mockImplementationOnce(() => key.promise);
      fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
      fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
      await act(async () => { key.release(ME_SECRET); await new Promise((r) => setTimeout(r, 10)); });
      expect(URL.createObjectURL).not.toHaveBeenCalled();
      expect(screen.queryByTestId('job-delete-confirm')).toBeNull();
      expect(screen.getByRole('checkbox', jobCheckbox('b'))).not.toBeDisabled();
    });

    it('SGB-15: Sperre vor der letzten Bestaetigung: kein Loeschen', async () => {
      await openPanelWith('b');
      fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
      await screen.findByTestId('job-delete-confirm');
      await lock();
      expect(screen.queryByTestId('job-delete-confirm')).toBeNull();
      expect(hoisted.challenge).not.toHaveBeenCalled();
      expect(hoisted.del).not.toHaveBeenCalled();
    });

    it.each([
      ['Sperre', async () => lock()],
      ['Nachladen mit neuem Widerspruch', async () => {
        rows = rows.map((r) => (r.id === 'b' ? { ...r, status: 'submit_unclear' } : r));
        fireEvent.click(more());
        await findJob('c');
      }],
    ])('SGB-14/15: %s waehrend der Challenge: kein Delete', async (_n, change) => {
      const challenge = hold();
      hoisted.challenge.mockImplementationOnce(() => challenge.promise);
      await openPanelWith('b');
      fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
      fireEvent.click(await screen.findByTestId('job-delete-confirm-ok'));
      await waitFor(() => expect(hoisted.challenge).toHaveBeenCalledTimes(1));
      await change();
      await act(async () => { challenge.release({ challenge: 'nonce-b' }); await new Promise((r) => setTimeout(r, 20)); });
      expect(hoisted.del).not.toHaveBeenCalled();
    });

    it('SGB-14 Gegenprobe: ohne Aenderung eine Challenge und ein Delete', async () => {
      await openPanelWith('b');
      fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
      fireEvent.click(await screen.findByTestId('job-delete-confirm-ok'));
      await waitFor(() => expect(hoisted.del).toHaveBeenCalledTimes(1));
      expect(hoisted.challenge).toHaveBeenCalledTimes(1);
    });
  });
});

describe('SGC Gruppe H3: Jobliste', () => {
  const json = (rows, total) => new Response(JSON.stringify(rows), {
    headers: total == null ? {} : { 'X-Total-Count': String(total) },
  });
  const params = (url) => new URL(url, window.location.origin).searchParams;
  const jobCheckbox = (id) => ({ name: i18n.t('multisig:list.select', { id }) });
  const findJob = (id) => screen.findByRole('checkbox', jobCheckbox(id));
  const rowOf = (id) => screen.getAllByTestId('job-row').find((r) => within(r).queryByRole('checkbox', jobCheckbox(id)));
  const more = () => screen.getByRole('button', { name: i18n.t('multisig:list.loadMore') });
  const list = () => (
    <I18nextProvider i18n={i18n}>
      <MultisigJobList publicKey={ME} />
    </I18nextProvider>
  );
  const serve = (getRows, pageSize = 2) => async (url) => {
    if (params(url).has('signer')) return json([], 0);
    const rows = getRows();
    const offset = Number(params(url).get('offset'));
    return json(rows.slice(offset, offset + pageSize), rows.length);
  };
  const hold = () => {
    let release;
    const promise = new Promise((r) => { release = r; });
    return { promise, release: (v) => release(v) };
  };
  const statusText = (s) => i18n.t(`multisig:list.status.${s}`);
  let fetchMock;
  beforeEach(() => {
    fetchMock = vi.spyOn(window, 'fetch');
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
  });

  // Review SGC-14: ohne Hash im Serverformat nicht loeschbar, auch als einzelner Treffer.
  it.each([
    ['leer', ''], ['nur Leerraum', '   '], ['kein Hex', 'XYZ'], ['Grossbuchstaben', 'A'.repeat(64)], ['zu kurz', 'a'.repeat(63)], ['fehlend', undefined],
  ])('SGC-14: einzelner Endzustand mit Hash %s: nicht auswaehlbar', async (_n, hash) => {
    fetchMock.mockImplementation(serve(() => [job('x', { accountId: ME, status: 'expired', txHash: hash })]));
    render(list());
    expect(await findJob('x')).toBeDisabled();
  });
  it('SGC-14 Gegenprobe: Hash im Serverformat ist auswaehlbar', async () => {
    fetchMock.mockImplementation(serve(() => [job('x', { accountId: ME, status: 'expired', txHash: hx('h-x') })]));
    render(list());
    expect(await findJob('x')).not.toBeDisabled();
  });
  it('SGC-14: Doppelmeldung mit gleichem Leerraum-Hash: Klaerung zaehlt nicht', async () => {
    fetchMock.mockImplementation(async (url) => (params(url).has('signer')
      ? json([job('dup', { accountId: ME, status: 'expired', resolvedAt: '2026-12-14T10:00:00.000Z', ledgerCheckPending: false, txHash: '  ' })], 1)
      : json([job('dup', { accountId: ME, status: 'submit_unclear', txHash: '  ' })], 1)));
    render(list());
    await findJob('dup');
    expect(rowOf('dup').textContent).toContain(statusText('submit_unclear'));
    expect(screen.getByRole('checkbox', jobCheckbox('dup'))).toBeDisabled();
  });

  // Review SGD-16: widerspruechliche Zeile (ok false, id und jobId verschieden) ist nicht auswaehlbar.
  it.each([
    ['ok false', { ok: false }], ['ok null', { ok: null }], ['jobId verschieden', { jobId: 'other' }],
  ])('SGD-16: abgelaufene Zeile mit %s: nicht auswaehlbar, Hinweis auf Widerspruch', async (_n, extra) => {
    fetchMock.mockImplementation(serve(() => [job('b', { accountId: ME, status: 'expired', txHash: hx('h-b'), ...extra })]));
    render(list());
    expect(await findJob('b')).toBeDisabled();
    expect(screen.getByTestId('job-list-conflict')).toBeInTheDocument();
  });
  it('SGD-16 Gegenprobe: ok true und gleiche jobId bleiben auswaehlbar', async () => {
    fetchMock.mockImplementation(serve(() => [job('b', { accountId: ME, status: 'expired', txHash: hx('h-b'), ok: true, jobId: 'b' })]));
    render(list());
    expect(await findJob('b')).not.toBeDisabled();
  });

  // Review SGC-15: ein belegter Ledger-Erfolg bleibt im Widerspruch sichtbar, in beiden Reihenfolgen.
  it.each([
    ['fehlgeschlagen, dann gesendet', 'submitted_failed', 'submitted_success'],
    ['gesendet, dann fehlgeschlagen', 'submitted_success', 'submitted_failed'],
  ])('SGC-15: Konflikt, Nachladen %s: gesendet bleibt sichtbar, Sperre bleibt', async (_n, first, later) => {
    let accountRows = [job('a', { accountId: ME }), job('b', { accountId: ME, status: first, txHash: hx('h1') }), job('c', { accountId: ME })];
    fetchMock.mockImplementation(async (url) => {
      if (params(url).has('signer')) return json([job('b', { accountId: ME, status: 'expired', txHash: hx('h2') })], 1);
      return serve(() => accountRows)(url);
    });
    render(list());
    await findJob('b');
    expect(screen.getByTestId('job-list-conflict')).toBeInTheDocument();
    accountRows = accountRows.map((r) => (r.id === 'b' ? { ...r, status: later } : r));
    fireEvent.click(more());
    await findJob('c');
    expect(rowOf('b').textContent).toContain(statusText('submitted_success'));
    expect(screen.getByRole('checkbox', jobCheckbox('b'))).toBeDisabled();
    expect(screen.getByTestId('job-list-conflict')).toBeInTheDocument();
  });

  // Review SGC-22: nur die beiden UTC-Formen der Server und keine Klaerung vor der Anlage.
  const implausible = [
    ['Offset +01:00', '2026-12-14T11:00:00+01:00'],
    ['extremer Offset', '0100-01-01T00:00:00-23:59'],
    ['Mikrosekunden mit +23:59', '2026-12-15T13:01:01.000001+23:59'],
    ['vor der Anlage', '2026-10-30T10:00:00.000Z'],
  ];
  it.each(implausible)('SGC-22: Erstladen, unklar neben Klaerung mit %s: bleibt unklar und gesperrt', async (_n, at) => {
    fetchMock.mockImplementation(async (url) => (params(url).has('signer')
      ? json([job('dup', { accountId: ME, status: 'expired', resolvedAt: at, ledgerCheckPending: false, txHash: hx('h-dup') })], 1)
      : json([job('dup', { accountId: ME, status: 'submit_unclear', txHash: hx('h-dup') })], 1)));
    render(list());
    await findJob('dup');
    expect(rowOf('dup').textContent).toContain(statusText('submit_unclear'));
    expect(screen.getByRole('checkbox', jobCheckbox('dup'))).toBeDisabled();
  });
  it.each(implausible)('SGC-22: Nachladen am Seitenanker, unklar gegen Klaerung mit %s: bleibt unklar', async (_n, at) => {
    let rows = [job('a', { accountId: ME }), job('b', { accountId: ME, status: 'submit_unclear', txHash: hx('h-b') }), job('c', { accountId: ME })];
    fetchMock.mockImplementation(serve(() => rows));
    render(list());
    await findJob('b');
    rows = rows.map((r) => (r.id === 'b' ? { ...r, status: 'expired', resolvedAt: at, ledgerCheckPending: false } : r));
    fireEvent.click(more());
    await findJob('c');
    expect(rowOf('b').textContent).toContain(statusText('submit_unclear'));
  });
  it.each([['Node', '2026-12-14T10:00:00.000Z'], ['PHP', '2026-12-14T10:00:00+00:00']])('SGC-22 Gegenprobe: %s-Form klaert', async (_n, at) => {
    fetchMock.mockImplementation(async (url) => (params(url).has('signer')
      ? json([job('dup', { accountId: ME, status: 'expired', resolvedAt: at, ledgerCheckPending: false, txHash: hx('h-dup') })], 1)
      : json([job('dup', { accountId: ME, status: 'submit_unclear', txHash: hx('h-dup') })], 1)));
    render(list());
    await findJob('dup');
    expect(rowOf('dup').textContent).toContain(statusText('expired'));
  });

  describe('Loeschablauf', () => {
    let rows;
    beforeEach(() => {
      Object.values(hoisted).forEach((fn) => fn.mockReset());
      hoisted.challenge.mockImplementation(async (id) => ({ challenge: `nonce-${id}` }));
      hoisted.del.mockResolvedValue({ ok: true });
      hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
      URL.createObjectURL = vi.fn(() => 'blob:skm-test');
      URL.revokeObjectURL = vi.fn();
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      rows = [job('a', { accountId: ME, status: 'expired', txHash: hx('h-a') }), job('b', { accountId: ME, status: 'expired', txHash: hx('h-b') }), job('c', { accountId: ME })];
      fetchMock.mockImplementation(serve(() => rows));
    });
    const openPanelWith = async (...ids) => {
      render(list());
      for (const id of ids) fireEvent.click(await findJob(id));
      fireEvent.click(screen.getByRole('button', { name: `Auswahl löschen (${ids.length})` }));
      await screen.findByTestId('job-delete-panel');
    };
    const lock = async () => {
      const { clearAllSessionSecrets } = await import('../../utils/sessionSecrets.js');
      act(() => { clearAllSessionSecrets(); });
    };

    // Review SGC-12: nach der Sperre ist die Auswahl wieder frei und ein neuer Lauf moeglich.
    it('SGC-12: Sperre bei offener Bestaetigung: Auswahl frei, danach neu auswaehlen und loeschen', async () => {
      await openPanelWith('b');
      fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
      await screen.findByTestId('job-delete-confirm');
      await lock();
      expect(hoisted.del).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
      expect(screen.getByRole('checkbox', jobCheckbox('a'))).not.toBeDisabled();
      expect(screen.getByRole('checkbox', jobCheckbox('b'))).not.toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: 'Auswahl löschen (1)' }));
      await screen.findByTestId('job-delete-panel');
      fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
      fireEvent.click(await screen.findByTestId('job-delete-confirm-ok'));
      await waitFor(() => expect(hoisted.del).toHaveBeenCalledTimes(1));
      expect(hoisted.challenge).toHaveBeenCalledTimes(1);
    });

    it('SGC-12: Sperre waehrend der Wartezeit nach 429: sofort beendet, kein weiterer Versuch', async () => {
      hoisted.del.mockRejectedValueOnce(Object.assign(new Error('too_many_requests'), { status: 429, retryAfter: 30 }));
      await openPanelWith('b');
      fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
      fireEvent.click(await screen.findByTestId('job-delete-confirm-ok'));
      await screen.findByTestId('job-delete-wait');
      await lock();
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      expect(screen.queryByTestId('job-delete-wait')).toBeNull();
      expect(hoisted.del).toHaveBeenCalledTimes(1);
    });

    // Review SGC-13: Netz der Anzeige und gespeichertes Netz muessen vor dem Lesen uebereinstimmen.
    it('SGC-13: gespeichertes Netz weicht vor dem Oeffnen ab: kein Lesen, kein Feld', async () => {
      render(list());
      fireEvent.click(await findJob('b'));
      window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
      fireEvent.click(screen.getByRole('button', { name: 'Auswahl löschen (1)' }));
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
      expect(screen.queryByTestId('job-delete-panel')).toBeNull();
      expect(hoisted.sessionSecret).not.toHaveBeenCalled();
    });

    it('SGC-13: gespeichertes Netz weicht vor dem Loeschen ab: kein Export, keine Challenge, kein Delete', async () => {
      await openPanelWith('b');
      window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
      fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
      expect(URL.createObjectURL).not.toHaveBeenCalled();
      expect(screen.queryByTestId('job-delete-confirm')).toBeNull();
      expect(hoisted.challenge).not.toHaveBeenCalled();
      expect(hoisted.del).not.toHaveBeenCalled();
    });

    it('SGC-13: spaet zurueckkehrendes Key-Lesen oeffnet nach Sperre kein Feld; Knopf waehrend des Lesens gesperrt', async () => {
      render(list());
      fireEvent.click(await findJob('b'));
      const key = hold();
      hoisted.sessionSecret.mockImplementationOnce(() => key.promise);
      const open = screen.getByRole('button', { name: 'Auswahl löschen (1)' });
      fireEvent.click(open);
      await waitFor(() => expect(open).toBeDisabled());
      await lock();
      await act(async () => { key.release(ME_SECRET); await new Promise((r) => setTimeout(r, 10)); });
      expect(screen.queryByTestId('job-delete-panel')).toBeNull();
    });

    it('SGC-13: Key-Feld waehrend der Bestaetigung gesperrt, nach Sperre geleert', async () => {
      hoisted.sessionSecret.mockResolvedValue('');
      await openPanelWith('b');
      const field = screen.getByLabelText('Secret Key zum Löschen');
      fireEvent.change(field, { target: { value: ME_SECRET } });
      fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
      await screen.findByTestId('job-delete-confirm');
      expect(screen.getByLabelText('Secret Key zum Löschen')).toBeDisabled();
      await lock();
      expect(screen.getByLabelText('Secret Key zum Löschen')).toHaveValue('');
    });

    // Review SGC-16: 2xx ohne ok:true zaehlt nicht als geloescht.
    it('SGC-16: unklare Loeschantwort: nicht gezaehlt, eigener Grund, Liste neu geladen', async () => {
      hoisted.del.mockRejectedValueOnce(Object.assign(new Error('multisig.jobs.delete_failed'), { code: 'invalid_response', status: 200, mayBeDone: true }));
      await openPanelWith('b');
      const calls = fetchMock.mock.calls.length;
      fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
      fireEvent.click(await screen.findByTestId('job-delete-confirm-ok'));
      const result = await screen.findByTestId('job-delete-result');
      expect(result).toHaveTextContent(i18n.t('multisig:list.deleteDone', { n: 0 }));
      expect(screen.getByText(new RegExp(i18n.t('multisig:list.deleteUnclear').slice(0, 20)))).toBeInTheDocument();
      await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(calls));
    });
  });
});

describe('SGD Gruppe J5: Loeschen in der Jobliste', () => {
  const json = (rows, total) => new Response(JSON.stringify(rows), {
    headers: total == null ? {} : { 'X-Total-Count': String(total) },
  });
  const params = (url) => new URL(url, window.location.origin).searchParams;
  const jobCheckbox = (id) => ({ name: i18n.t('multisig:list.select', { id }) });
  const findJob = (id) => screen.findByRole('checkbox', jobCheckbox(id));
  const list = () => (
    <I18nextProvider i18n={i18n}>
      <MultisigJobList publicKey={ME} />
    </I18nextProvider>
  );
  const serve = (getRows, pageSize = 2) => async (url) => {
    if (params(url).has('signer')) return json([], 0);
    const rows = getRows();
    const offset = Number(params(url).get('offset'));
    return json(rows.slice(offset, offset + pageSize), rows.length);
  };
  let fetchMock;
  let rows;
  beforeEach(() => {
    fetchMock = vi.spyOn(window, 'fetch');
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    Object.values(hoisted).forEach((fn) => fn.mockReset());
    signedPurposes.length = 0;
    hoisted.challenge.mockImplementation(async (id) => ({ challenge: `nonce-${id}` }));
    hoisted.del.mockResolvedValue({ ok: true });
    hoisted.sessionSecret.mockResolvedValue(ME_SECRET);
    URL.createObjectURL = vi.fn(() => 'blob:skm-test');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    rows = [job('a', { accountId: ME, status: 'expired', txHash: hx('h-a') }), job('b', { accountId: ME, status: 'expired', txHash: hx('h-b') })];
    fetchMock.mockImplementation(serve(() => rows));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
  });
  const openPanelWith = async (...ids) => {
    render(list());
    for (const id of ids) fireEvent.click(await findJob(id));
    fireEvent.click(screen.getByRole('button', { name: `Auswahl löschen (${ids.length})` }));
    await screen.findByTestId('job-delete-panel');
  };
  const lock = async () => {
    const { clearAllSessionSecrets } = await import('../../utils/sessionSecrets.js');
    act(() => { clearAllSessionSecrets(); });
  };

  // Review SGD-14: kein zweites Oeffnen bei offenem Feld; Fehler vor dem ersten Oeffnen sichtbar.
  it('SGD-14: bei offenem Feld ist Auswahl loeschen gesperrt', async () => {
    await openPanelWith('b');
    expect(screen.getByRole('button', { name: 'Auswahl löschen (1)' })).toBeDisabled();
  });

  it('SGD-14: abweichendes Netz vor dem ersten Oeffnen: Meldung ausserhalb des Felds, kein Lesen', async () => {
    render(list());
    fireEvent.click(await findJob('b'));
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    fireEvent.click(screen.getByRole('button', { name: 'Auswahl löschen (1)' }));
    expect(await screen.findByTestId('job-delete-open-error')).toHaveTextContent(i18n.t('multisig:list.deleteListChanged'));
    expect(screen.queryByTestId('job-delete-panel')).toBeNull();
    expect(hoisted.sessionSecret).not.toHaveBeenCalled();
  });

  it('SGD-14: Abbrechen schliesst Feld und Meldung', async () => {
    await openPanelWith('b');
    fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
    fireEvent.click(await screen.findByTestId('job-delete-confirm-cancel'));
    fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
    expect(screen.queryByTestId('job-delete-panel')).toBeNull();
    expect(screen.queryByTestId('job-delete-open-error')).toBeNull();
  });

  // Review SGD-15: nach der Sperre neue Key-Eingabe; danach genau ein Export, eine Challenge-Signatur, ein Delete.
  it('SGD-15: Sperre bei offener Bestaetigung (Key war gemerkt): Feld verlangt den Key, neuer Lauf genau einmal', async () => {
    await openPanelWith('b');
    expect(screen.queryByLabelText('Secret Key zum Löschen')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
    await screen.findByTestId('job-delete-confirm');
    hoisted.sessionSecret.mockResolvedValue('');
    await lock();
    const field = await screen.findByLabelText('Secret Key zum Löschen');
    URL.createObjectURL.mockClear();
    fireEvent.change(field, { target: { value: ME_SECRET } });
    fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
    fireEvent.click(await screen.findByTestId('job-delete-confirm-ok'));
    await waitFor(() => expect(hoisted.del).toHaveBeenCalledTimes(1));
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(signedPurposes).toEqual(['delete']);
  });

  it('SGD-15: Netz hin und zurueck vor dem naechsten Rendern: Bestaetigung weg, keine Challenge-Signatur, kein Delete', async () => {
    await openPanelWith('b');
    fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
    await screen.findByTestId('job-delete-confirm');
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'TESTNET', newValue: 'PUBLIC' }));
      window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'PUBLIC', newValue: 'TESTNET' }));
    });
    expect(screen.queryByTestId('job-delete-confirm')).toBeNull();
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(signedPurposes).toEqual([]);
    expect(hoisted.del).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox', jobCheckbox('b'))).not.toBeDisabled();
  });

  it('SGD-15 Gegenprobe: ohne Wechsel genau eine Challenge-Signatur und ein Delete', async () => {
    await openPanelWith('b');
    fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
    fireEvent.click(await screen.findByTestId('job-delete-confirm-ok'));
    await waitFor(() => expect(hoisted.del).toHaveBeenCalledTimes(1));
    expect(signedPurposes).toEqual(['delete']);
  });
});
