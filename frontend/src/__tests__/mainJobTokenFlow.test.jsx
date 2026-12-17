import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { txHashHex } from '../utils/stellar/txHash.js';

// Review SGG-12: Zusammenspiel von main.jsx und dem echten Job-Detail (kein Ersatz wie in mainJobTokenLock.test.jsx).
// Zum Job (openMultisigJob) uebergibt das Navigationstoken; nach einer Sitzungssperre und nach einem Kontowechsel
// A -> B -> A liest, importiert oder signiert das Detail nie mehr mit diesem Token, ohne Anmeldung keine Challenge.
// Gezaehlt werden Abrufe des Jobs mit dem Token, Token-Einloesungen, Challenges und Merges, fuer beide Tokenformen der
// Server. Gegenprobe: ohne die Kontobereinigung in main.jsx (setActiveJobToken beim Kontowechsel) scheitert A -> B -> A.
const ACC_A = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const ACC_B = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';
const SECRET_A = 'SDAIDSY2LAXR5HPEJ2CKWQ3QV67VPYLXB6C2ATBY3J7VRKT6YD7SYV6Y';
const TOKEN_NODE = 'CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk';
const TOKEN_PHP = '0b'.repeat(32);
const SOURCE = Keypair.random().publicKey();
const JOB_XDR = new TransactionBuilder(new Account(SOURCE, '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.payment({ destination: ACC_A, asset: Asset.native(), amount: '1' }))
  .setTimeout(86400)
  .build()
  .toXDR();
const SIGNED_BY_A = (() => {
  const tx = TransactionBuilder.fromXDR(JOB_XDR, Networks.TESTNET);
  tx.sign(Keypair.fromSecret(SECRET_A));
  return tx.toXDR();
})();

const hoisted = vi.hoisted(() => ({
  getJob: vi.fn(),
  merge: vi.fn(),
  challenge: vi.fn(),
  redeem: vi.fn(),
  submit: vi.fn(),
}));

vi.mock('../pages/MultisigJobList.jsx', () => ({ default: () => <div data-testid="stub-job-list" /> }));
vi.mock('../utils/multisigApi.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getPendingMultisigJob: hoisted.getJob,
  mergeSignedXdr: hoisted.merge,
  getMultisigJobChallenge: hoisted.challenge,
  getMultisigJobAccessToken: hoisted.redeem,
}));
vi.mock('../utils/stellar/stellarUtils.js', async (importOriginal) => {
  const orig = await importOriginal();
  return (await import('../test/horizonMock.js')).withNetworkServer({
    ...orig,
    handleSourceSubmit: (...args) => hoisted.submit(...args),
    getHorizonServer: (...args) => {
      const server = orig.getHorizonServer(...args);
      server.ledgers = () => ({ order: () => ({ limit: () => ({ call: async () => ({ records: [] }) }) }) });
      server.loadAccount = async (pk) => ({ accountId: () => pk, id: pk, sequence: '99', sequenceNumber: () => '99', signers: [], thresholds: {} });
      return server;
    },
  });
});

vi.setConfig({ testTimeout: 60000 });
const SLOW = { timeout: 20000 };

const job = (overrides = {}) => {
  const tx = TransactionBuilder.fromXDR(JOB_XDR, Networks.TESTNET);
  return {
    id: 'job-1',
    txHash: txHashHex(tx),
    accountId: SOURCE,
    network: 'testnet',
    status: 'pending_signatures',
    signers: [{ publicKey: ACC_A, weight: 1 }, { publicKey: ACC_B, weight: 1 }],
    requiredWeight: 2,
    collectedSigners: [],
    collectedWeight: 0,
    txXdr: JOB_XDR,
    txXdrCurrent: JOB_XDR,
    ...overrides,
  };
};
const usesOf = (token) => hoisted.getJob.mock.calls.filter((c) => c[1] === token).length;
const mergesWith = (token) => hoisted.merge.mock.calls.filter((c) => c[0]?.accessToken === token).length;
const settle = (ms = 50) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const headerInput = () => document.querySelector('.wallet-input');

async function mountAs(account) {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.localStorage.setItem('SKM_NET_INIT', '1');
  window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
  window.localStorage.setItem('SKM_LAST_ACCOUNT', account);
  window.history.replaceState({}, '', '/multisig/jobs');
  document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules();
  await act(async () => { await import('../main.jsx'); });
  const i18n = (await import('../i18n.js')).default;
  await act(async () => { await i18n.changeLanguage('de'); });
  await screen.findByTestId('stub-job-list', {}, SLOW);
  await waitFor(() => expect(headerInput()?.value).toBe(account), SLOW);
}
async function openJob(token) {
  const { openMultisigJob } = await import('../components/multisig/multisigNavigation.js');
  act(() => { openMultisigJob('job-1', token); });
  await waitFor(() => expect(usesOf(token)).toBeGreaterThan(0), SLOW);
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Jetzt signieren' }).length).toBeGreaterThan(0), SLOW);
}
async function switchAccount(account) {
  await act(async () => { fireEvent.change(headerInput(), { target: { value: account } }); });
  await act(async () => { fireEvent.submit(headerInput().closest('form')); });
  await waitFor(() => expect(headerInput().value).toBe(account), SLOW);
  await settle();
}
const counts = () => ({ challenges: hoisted.challenge.mock.calls.length, redeems: hoisted.redeem.mock.calls.length, merges: hoisted.merge.mock.calls.length });

describe('main.jsx mit echtem Job-Detail: Navigationstoken nach Sperre und Kontowechsel (SGG-12)', () => {
  beforeEach(() => {
    hoisted.getJob.mockReset();
    hoisted.getJob.mockImplementation(async () => job());
    hoisted.merge.mockReset();
    hoisted.merge.mockImplementation(async () => job());
    hoisted.challenge.mockReset();
    hoisted.challenge.mockResolvedValue({ challenge: 'AAAA' });
    hoisted.redeem.mockReset();
    hoisted.submit.mockReset();
    hoisted.submit.mockImplementation(async (input) => ({ publicKey: String(input).trim(), summary: { xlmBalance: '1.0000000' } }));
  });

  it.each([['Node', TOKEN_NODE], ['PHP', TOKEN_PHP]])('Zum Job (%s), Sperre, Neu laden, Import: nie mit dem Token', async (_n, token) => {
    await mountAs(ACC_A);
    await openJob(token);
    const before = counts();
    const { clearAllSessionSecrets } = await import('../utils/sessionSecrets.js');
    act(() => { clearAllSessionSecrets(); });
    await settle();
    const usesAtLock = usesOf(token);
    expect(await screen.findByTestId('job-unlock')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Neu laden' }));
    await settle();
    fireEvent.change(document.querySelector('textarea'), { target: { value: SIGNED_BY_A } });
    fireEvent.click(screen.getByRole('button', { name: 'Signiertes XDR mergen' }));
    await settle();
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    await settle();
    expect(usesOf(token)).toBe(usesAtLock);
    expect(mergesWith(token)).toBe(0);
    expect(counts()).toEqual(before);
  });

  it.each([['Node', TOKEN_NODE], ['PHP', TOKEN_PHP]])('Zum Job (%s), Kontowechsel A -> B -> A: kein Abruf mit dem Token, Anmeldung', async (_n, token) => {
    await mountAs(ACC_A);
    await openJob(token);
    const before = counts();
    const usesAtSwitch = usesOf(token);
    await switchAccount(ACC_B);
    await switchAccount(ACC_A);
    await settle(100);
    expect(await screen.findByTestId('job-unlock')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Neu laden' }));
    await settle();
    expect(usesOf(token)).toBe(usesAtSwitch);
    expect(mergesWith(token)).toBe(0);
    expect(counts()).toEqual(before);
  });

  it('Kontrolle: ohne Sperre und Wechsel liest Neu laden mit dem Token (der Test sieht eine Verwendung)', async () => {
    await mountAs(ACC_A);
    await openJob(TOKEN_NODE);
    const uses = usesOf(TOKEN_NODE);
    fireEvent.click(screen.getByRole('button', { name: 'Neu laden' }));
    await waitFor(() => expect(usesOf(TOKEN_NODE)).toBe(uses + 1));
    expect(screen.queryByTestId('job-unlock')).toBeNull();
  });
});
