import { Account, Keypair, MuxedAccount } from '@stellar/stellar-sdk';
import {
  clearSendPaymentDraft, clearSentPaymentsForTests, draftGeneration, findSentPayment, forgetSentPayment, originalInitial, readSendPaymentDraft,
  recordSentPayment, settleSentPaymentsByHash, writeSendPaymentDraft,
} from '../sendPaymentDraft.js';
import { clearAllSessionSecrets } from '../sessionSecrets.js';

const SECRET = 'SDAIDSY2LAXR5HPEJ2CKWQ3QV67VPYLXB6C2ATBY3J7VRKT6YD7SYV6Y';
const base = { network: 'PUBLIC', account: 'GA', dest: 'GB', amount: '5', assetKey: 'XLM', memoType: 'text', memoVal: 'r1' };

beforeEach(() => { clearSendPaymentDraft(); clearSentPaymentsForTests(); });

describe('sendPaymentDraft', () => {
  it('returns the draft only for its own network', () => {
    writeSendPaymentDraft({ dest: 'GB', amount: '5', network: 'PUBLIC' });
    expect(readSendPaymentDraft('PUBLIC')?.amount).toBe('5');
    expect(readSendPaymentDraft('TESTNET')).toBeNull();
  });

  it('does not keep fields that look like a secret key', () => {
    writeSendPaymentDraft({ dest: SECRET, amount: '5', memoVal: `x ${SECRET}`, network: 'PUBLIC' });
    const d = readSendPaymentDraft('PUBLIC');
    expect(d.dest).toBe('');
    expect(d.memoVal).toBe('');
    expect(d.amount).toBe('5');
  });

  it('F11: filters autoFilledMemo and the values of initial, which do not come from an input field', () => {
    writeSendPaymentDraft({ dest: 'GB', autoFilledMemo: `memo ${SECRET}`, initial: { recipient: SECRET, amount: 5, memoText: `x ${SECRET}`, label: 'ok' }, network: 'PUBLIC' });
    const d = readSendPaymentDraft('PUBLIC');
    expect(d.autoFilledMemo).toBe('');
    expect(d.initial).toEqual({ recipient: '', amount: 5, memoText: '', label: 'ok' });
    expect(JSON.stringify(d)).not.toContain(SECRET);
  });

  it('N5: eine bereinigte Kopie von initial fuehrt ueber originalInitial zum Original zurueck, ohne das Secret zu tragen', () => {
    const initial = { recipient: 'GB', amount: 5, memoText: `x ${SECRET}` };
    writeSendPaymentDraft({ dest: 'GB', initial, network: 'PUBLIC' });
    const d = readSendPaymentDraft('PUBLIC');
    expect(d.initial).not.toBe(initial);
    expect(originalInitial(d.initial)).toBe(initial);
    expect(JSON.stringify(d)).not.toContain(SECRET);
    // Jeder weitere Schreibvorgang bleibt beim selben Original (keine Kopie von der Kopie als neues Original).
    writeSendPaymentDraft({ dest: 'GB', initial: d.initial, network: 'PUBLIC' });
    expect(originalInitial(readSendPaymentDraft('PUBLIC').initial)).toBe(initial);
    // Ohne Kopie, undefined und null bleiben sie selbst.
    const plain = { recipient: 'GB' };
    expect(originalInitial(plain)).toBe(plain);
    expect(originalInitial(undefined)).toBeUndefined();
    expect(originalInitial(null)).toBeNull();
  });

  it('F11: keeps harmless autoFilledMemo and the same initial object (the page recognizes initial by identity)', () => {
    const initial = { recipient: 'GB', amount: 5, memoText: 'r1' };
    writeSendPaymentDraft({ dest: 'GB', autoFilledMemo: 'r1', initial, network: 'PUBLIC' });
    const d = readSendPaymentDraft('PUBLIC');
    expect(d.autoFilledMemo).toBe('r1');
    expect(d.initial).toBe(initial);
  });

  it('F11: a missing or null autoFilledMemo and initial stay as they are', () => {
    writeSendPaymentDraft({ dest: 'GB', autoFilledMemo: null, initial: undefined, network: 'PUBLIC' });
    const d = readSendPaymentDraft('PUBLIC');
    expect(d.autoFilledMemo).toBeNull();
    expect(d.initial).toBeUndefined();
  });

  it('ignores writes from an instance mounted before the lock', () => {
    const gen = draftGeneration();
    expect(writeSendPaymentDraft({ amount: '1', network: 'PUBLIC' }, gen)).toBe(true);
    clearAllSessionSecrets();
    expect(readSendPaymentDraft('PUBLIC')).toBeNull();
    expect(writeSendPaymentDraft({ amount: '2', network: 'PUBLIC' }, gen)).toBe(false);
    expect(readSendPaymentDraft('PUBLIC')).toBeNull();
    expect(writeSendPaymentDraft({ amount: '3', network: 'PUBLIC' }, draftGeneration())).toBe(true);
  });

  it('remembers sent payments per account, network and exact data', () => {
    recordSentPayment(base, { hash: 'h1', at: 1000 });
    expect(findSentPayment(base, 2000)).toMatchObject({ hash: 'h1', status: 'success' });
    expect(findSentPayment({ ...base, account: 'GC' }, 2000)).toBeNull();
    expect(findSentPayment({ ...base, network: 'TESTNET' }, 2000)).toBeNull();
    expect(findSentPayment({ ...base, amount: '6' }, 2000)).toBeNull();
    expect(findSentPayment({ ...base, memoType: 'id' }, 2000)).toBeNull();
    expect(findSentPayment({ ...base, dest: ' GB ' }, 2000)).not.toBeNull();
    expect(findSentPayment(base, 1000 + 21 * 60 * 60 * 1000)).toBeNull();
  });

  it('ignores the memo value when there is no memo', () => {
    recordSentPayment({ ...base, memoType: 'none', memoVal: 'alt' }, { status: 'ambiguous', at: 1000 });
    expect(findSentPayment({ ...base, memoType: 'none', memoVal: '' }, 2000)?.status).toBe('ambiguous');
  });
});

describe('F5: Hinweis bereits gesendet', () => {
  const G = Keypair.random().publicKey();
  const SRC = Keypair.random().publicKey();
  const M = new MuxedAccount(new Account(G, '0'), '42').accountId();
  const pay = { network: 'PUBLIC', account: SRC, dest: G, amount: '5', assetKey: 'XLM', memoType: 'none', memoVal: '' };

  it('L1: Vermerke ueberleben das Sperren, der Entwurf nicht', () => {
    writeSendPaymentDraft({ dest: G, amount: '5', network: 'PUBLIC' });
    recordSentPayment(pay, { hash: 'h1', at: 1000 });
    clearAllSessionSecrets();
    expect(readSendPaymentDraft('PUBLIC')).toBeNull();
    expect(findSentPayment(pay, 2000)).toMatchObject({ hash: 'h1', status: 'success' });
  });

  it('L2: Betrag, Memo ID und Memo-Hash normalisiert verglichen', () => {
    recordSentPayment({ ...pay, amount: '1.0' }, { at: 1000 });
    expect(findSentPayment({ ...pay, amount: '1' }, 2000)).not.toBeNull();
    expect(findSentPayment({ ...pay, amount: '01.000' }, 2000)).not.toBeNull();
    expect(findSentPayment({ ...pay, amount: '1.0000001' }, 2000)).toBeNull();
    recordSentPayment({ ...pay, memoType: 'id', memoVal: '007' }, { at: 1000 });
    expect(findSentPayment({ ...pay, memoType: 'id', memoVal: '7' }, 2000)).not.toBeNull();
    recordSentPayment({ ...pay, memoType: 'hash', memoVal: '0xAB' }, { at: 1000 });
    expect(findSentPayment({ ...pay, memoType: 'hash', memoVal: 'ab' }, 2000)).not.toBeNull();
    // Gegenprobe: Text-Memo bleibt gross/klein-sensitiv
    recordSentPayment({ ...pay, memoType: 'text', memoVal: 'Rate' }, { at: 1000 });
    expect(findSentPayment({ ...pay, memoType: 'text', memoVal: 'rate' }, 2000)).toBeNull();
  });

  it('L2: Federation-Eingabe und G-Adresse sind dieselbe Zahlung, in beide Richtungen', () => {
    recordSentPayment({ ...pay, dest: 'bob*Example.com', resolvedDest: G }, { at: 1000 });
    expect(findSentPayment(pay, 2000)).not.toBeNull();
    expect(findSentPayment({ ...pay, dest: 'bob*example.com' }, 2000)).not.toBeNull();
    clearSentPaymentsForTests();
    recordSentPayment({ ...pay, resolvedDest: G }, { at: 1000 });
    // Formular mit Federation-Eingabe, aufgeloest auf G
    expect(findSentPayment({ ...pay, dest: 'bob*example.com', federationAccount: G }, 2000)).not.toBeNull();
    // Gegenprobe: noch nicht aufgeloest
    expect(findSentPayment({ ...pay, dest: 'bob*example.com' }, 2000)).toBeNull();
    // Gegenprobe: anderes Konto
    expect(findSentPayment({ ...pay, dest: Keypair.random().publicKey() }, 2000)).toBeNull();
  });

  it('L2: M-Adresse gleich G plus Memo ID, nicht aber G ohne Memo oder mit Zusatz-Memo', () => {
    recordSentPayment({ ...pay, dest: M, resolvedDest: M }, { at: 1000 });
    expect(findSentPayment({ ...pay, dest: G, memoType: 'id', memoVal: '42' }, 2000)).not.toBeNull();
    expect(findSentPayment({ ...pay, dest: M.toLowerCase() }, 2000)).not.toBeNull();
    expect(findSentPayment(pay, 2000)).toBeNull();
    expect(findSentPayment({ ...pay, dest: G, memoType: 'id', memoVal: '43' }, 2000)).toBeNull();
    expect(findSentPayment({ ...pay, dest: M, memoType: 'text', memoVal: 'x' }, 2000)).toBeNull();
    expect(findSentPayment({ ...pay, dest: G, memoType: 'id', memoVal: '42', amount: '6' }, 2000)).toBeNull();
  });

  it('unlesbare Betraege treffen sich nicht ueber das Routing', () => {
    recordSentPayment({ ...pay, dest: M, amount: 'abc' }, { at: 1000 });
    expect(findSentPayment({ ...pay, dest: G, memoType: 'id', memoVal: '42', amount: 'xyz' }, 2000)).toBeNull();
    expect(findSentPayment({ ...pay, dest: M, amount: 'abc' }, 2000)).not.toBeNull();
  });

  it('L3: Job und XDR werden vermerkt, gesendet geht vor und wird nicht ersetzt', () => {
    recordSentPayment(pay, { hash: 'j1', status: 'job', jobId: 'job-1', at: 1000 });
    expect(findSentPayment(pay, 2000)).toMatchObject({ status: 'job', jobId: 'job-1' });
    recordSentPayment(pay, { hash: 'x1', status: 'xdr', at: 1500 });
    expect(findSentPayment(pay, 2000)?.status).toBe('xdr');
    recordSentPayment(pay, { hash: 's1', status: 'success', at: 1600 });
    recordSentPayment(pay, { hash: 'j2', status: 'job', at: 1700 });
    expect(findSentPayment(pay, 2000)).toMatchObject({ status: 'success', hash: 's1' });
    // nicht ausgefuehrt entfernt nur unklare Vermerke, nie einen Erfolg (F5R-1)
    forgetSentPayment(pay);
    expect(findSentPayment(pay, 2000)).toMatchObject({ status: 'success', hash: 's1' });
  });

  it('Klaerung per Hash gleicht nur unklare Vermerke von Konto und Netz an', () => {
    recordSentPayment(pay, { hash: 'AA', status: 'ambiguous', at: 1000 });
    expect(settleSentPaymentsByHash({ network: 'TESTNET', account: SRC, hashes: ['aa'], status: 'success' })).toBe(false);
    expect(settleSentPaymentsByHash({ network: 'PUBLIC', account: SRC, hashes: ['aa'], status: 'success' })).toBe(true);
    expect(findSentPayment(pay, 2000)?.status).toBe('success');
  });

  it('L3: unklar, danach nicht ausgefuehrt: Job-Vermerk bleibt', () => {
    recordSentPayment(pay, { hash: 'j1', status: 'job', at: 1000 });
    recordSentPayment(pay, { hash: 'u1', status: 'ambiguous', at: 1500 });
    expect(findSentPayment(pay, 2000)?.status).toBe('ambiguous');
    forgetSentPayment(pay, 'U1');
    expect(findSentPayment(pay, 2000)).toMatchObject({ status: 'job', hash: 'j1' });
  });

  it('F5R-1: Erfolg bleibt, wenn eine gleichwertige Zahlung (1.0) unklar und dann nicht ausgefuehrt ist', () => {
    recordSentPayment({ ...pay, amount: '1' }, { hash: 'a1', status: 'success', at: 1000 });
    recordSentPayment({ ...pay, amount: '1.0' }, { hash: 'b1', status: 'ambiguous', at: 1500 });
    forgetSentPayment({ ...pay, amount: '1.0' }, 'b1');
    expect(findSentPayment({ ...pay, amount: '1' }, 2000)).toMatchObject({ status: 'success', hash: 'a1' });
    // auch ohne Hash nie den Erfolg
    forgetSentPayment({ ...pay, amount: '1' });
    expect(findSentPayment({ ...pay, amount: '1' }, 2000)).toMatchObject({ status: 'success' });
  });

  it('F5R-1: mit Hash wird nur der Vermerk mit genau diesem Hash vergessen', () => {
    recordSentPayment(pay, { hash: 'u1', status: 'ambiguous', at: 1000 });
    forgetSentPayment(pay, 'other');
    expect(findSentPayment(pay, 2000)?.status).toBe('ambiguous');
    forgetSentPayment(pay, 'u1');
    expect(findSentPayment(pay, 2000)).toBeNull();
  });

  it('F5R-2: Ersetzen uebernimmt Ziele, der Federation-Name trifft auch ohne Aufloesung', () => {
    recordSentPayment({ ...pay, dest: 'bob*x.com', resolvedDest: G }, { hash: 'a1', at: 1000 });
    recordSentPayment(pay, { hash: 'b1', at: 1500 });
    expect(findSentPayment({ ...pay, dest: 'bob*x.com' }, 2000)).toMatchObject({ hash: 'b1' });
  });

  it('F5R-3: 20 XDR-Vermerke verdraengen keinen gesendeten', () => {
    recordSentPayment(pay, { hash: 's1', status: 'success', at: 1000 });
    for (let i = 0; i < 25; i += 1) {
      recordSentPayment({ ...pay, dest: Keypair.random().publicKey() }, { hash: `x${i}`, status: 'xdr', at: 1100 + i });
    }
    expect(findSentPayment(pay, 2000)).toMatchObject({ status: 'success', hash: 's1' });
  });

  it('F5R-4: Secret in federationAccount wird nicht vermerkt, jobId nur in sicherer Form', () => {
    recordSentPayment({ ...pay, federationAccount: SECRET }, { at: 1000 });
    expect(findSentPayment(pay, 2000)).toBeNull();
    recordSentPayment(pay, { status: 'job', jobId: SECRET, at: 1000 });
    expect(findSentPayment(pay, 2000).jobId).toBe('');
    recordSentPayment(pay, { status: 'job', jobId: 'job-1_a', at: 1100 });
    expect(findSentPayment(pay, 2000).jobId).toBe('job-1_a');
  });

  it('Klaerung per Hash laesst Job- und XDR-Vermerke mit gleichem Hash unberuehrt', () => {
    recordSentPayment(pay, { hash: 'AA', status: 'job', at: 1000 });
    expect(settleSentPaymentsByHash({ network: 'PUBLIC', account: SRC, hashes: ['aa'], status: 'notApplied' })).toBe(false);
    expect(findSentPayment(pay, 2000)?.status).toBe('job');
  });

  it('unlesbare Memo ID trifft nur denselben Rohtext', () => {
    recordSentPayment({ ...pay, memoType: 'id', memoVal: 'abc' }, { at: 1000 });
    expect(findSentPayment({ ...pay, memoType: 'id', memoVal: 'abc' }, 2000)).not.toBeNull();
    expect(findSentPayment({ ...pay, memoType: 'id', memoVal: 'abd' }, 2000)).toBeNull();
  });

  it('vermerkt nichts mit Secret-Muster', () => {
    recordSentPayment({ ...pay, memoType: 'text', memoVal: SECRET }, { at: 1000 });
    expect(findSentPayment({ ...pay, memoType: 'text', memoVal: SECRET }, 2000)).toBeNull();
  });
});
