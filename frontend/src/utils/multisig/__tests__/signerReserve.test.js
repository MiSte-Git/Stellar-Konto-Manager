import { ESTIMATED_FEE_PER_OP_STROOPS, checkSignerReserve, hasReadableReserveData, loadBaseReserveStroops, newSignerKeys, planSetOptionsOps } from '../signerReserve.js';

const A = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const B = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';
const C = 'GCTAWY73CNMLONWUID7TMJT55NW4MS2MHMW26O222UGG2PRFE6ZXEH7N';
const acct = (balance, extra = {}) => ({
  signers: [{ key: A, weight: 1 }, { key: B, weight: 1 }],
  subentry_count: 1,
  balances: [{ asset_type: 'native', balance, selling_liabilities: '0.0000000' }],
  ...extra,
});

// Buendel 5 Teil D
describe('signerReserve', () => {
  it('neue Signer: nur mit Gewicht > 0, nicht schon im Konto, ohne Doppel; ohne Konto alle neu', () => {
    const planned = [{ key: B, weight: 1 }, { key: C, weight: 1 }, { key: C, weight: 2 }, { key: 'GXX', weight: 0 }, { key: ` ${C} `, weight: 1 }];
    expect(newSignerKeys(acct('10'), planned)).toEqual([C]);
    expect(newSignerKeys(acct('10'), [{ key: C, weight: 0 }])).toEqual([]);
    expect(newSignerKeys(null, [{ key: B, weight: 1 }])).toEqual([B]);
  });

  it('reicht genau: ok; ein Stroop zu wenig: insufficient mit fehlendem Betrag', () => {
    // Reserve vorher (2 + 1) * 0,5 = 1,5 XLM; neuer Signer 0,5 XLM; Fee 300 Stroops
    const fee = 300n;
    const exact = checkSignerReserve(acct('2.0000300'), { newSigners: 1, feeStroops: fee });
    expect(exact.status).toBe('ok');
    const short = checkSignerReserve(acct('2.0000299'), { newSigners: 1, feeStroops: fee });
    expect(short).toMatchObject({ status: 'insufficient', newSigners: 1, reserve: 5000000n, fee, missing: 1n, available: 5000299n });
  });

  it('Verkaufsauftraege, Sponsoring und mehrere Signer zaehlen mit', () => {
    const res = checkSignerReserve(acct('5', { num_sponsoring: 1, balances: [{ asset_type: 'native', balance: '5', selling_liabilities: '1' }] }), { newSigners: 3 });
    // frei: 5 - 1 - (2 + 1 + 1) * 0,5 = 2; noetig 1,5
    expect(res.status).toBe('ok');
    expect(checkSignerReserve(acct('5', { num_sponsoring: 1, balances: [{ asset_type: 'native', balance: '5', selling_liabilities: '1' }] }), { newSigners: 5 }).status).toBe('insufficient');
  });

  it('fail-closed: ohne Konto oder ohne XLM-Saldo unknown; ohne neue Signer immer ok', () => {
    expect(checkSignerReserve(null, { newSigners: 1 }).status).toBe('unknown');
    expect(checkSignerReserve({ signers: [] }, { newSigners: 1 }).status).toBe('unknown');
    expect(checkSignerReserve({ balances: [{ asset_type: 'native' }] }, { newSigners: 1 }).status).toBe('unknown');
    expect(checkSignerReserve(null, { newSigners: 0 }).status).toBe('ok');
    expect(ESTIMATED_FEE_PER_OP_STROOPS).toBe(100n);
  });
});

// Sonnet-Review Teil D
describe('signerReserve (Review D5)', () => {
  it('D5-7: unlesbare oder fehlende Nebenfelder ergeben unknown, nicht eine laxe Rechnung', () => {
    expect(hasReadableReserveData(acct('10'))).toBe(true);
    const noSub = acct('10'); delete noSub.subentry_count;
    expect(checkSignerReserve(noSub, { newSigners: 1 }).status).toBe('unknown');
    expect(checkSignerReserve(acct('abc'), { newSigners: 1 }).status).toBe('unknown');
    expect(checkSignerReserve(acct('10', { balances: [{ asset_type: 'native', balance: '10', selling_liabilities: 'x' }] }), { newSigners: 1 }).status).toBe('unknown');
    expect(checkSignerReserve(acct('10', { subentry_count: 'zwei' }), { newSigners: 1 }).status).toBe('unknown');
    expect(checkSignerReserve(acct('10', { num_sponsoring: 'x' }), { newSigners: 1 }).status).toBe('unknown');
    // Gegenprobe: dieselben Konten mit lesbaren Feldern sind ok
    expect(checkSignerReserve(acct('10', { num_sponsoring: 0, num_sponsored: 0 }), { newSigners: 1 }).status).toBe('ok');
  });

  it('num_sponsored senkt die Reserve des Kontos', () => {
    // ohne: 2 - (2 + 1) * 0,5 = 0,5 frei, ein neuer Signer passt genau ohne Fee
    expect(checkSignerReserve(acct('2'), { newSigners: 2 }).status).toBe('insufficient');
    // mit einem gesponserten Eintrag: 2 - (2 + 1 - 1) * 0,5 = 1 frei, zwei neue Signer passen
    expect(checkSignerReserve(acct('2', { num_sponsored: 1 }), { newSigners: 2 }).status).toBe('ok');
  });

  it('D5-8: Fee als Number oder negativ ergibt unknown statt still 0', () => {
    expect(checkSignerReserve(acct('10'), { newSigners: 1, feeStroops: 300 }).status).toBe('unknown');
    expect(checkSignerReserve(acct('10'), { newSigners: 1, feeStroops: -1n }).status).toBe('unknown');
    expect(checkSignerReserve(acct('10'), { newSigners: 1, feeStroops: 300n }).status).toBe('ok');
  });

  it('D5-3: mit requireFee wird auch ohne neue Signer die Fee gegen das freie XLM geprueft', () => {
    // genau auf Mindestguthaben: (2 + 1) * 0,5 = 1,5
    expect(checkSignerReserve(acct('1.5'), { newSigners: 0, feeStroops: 100n }).status).toBe('ok');
    expect(checkSignerReserve(acct('1.5'), { newSigners: 0, feeStroops: 100n, requireFee: true })).toMatchObject({ status: 'insufficient', missing: 100n, newSigners: 0 });
    expect(checkSignerReserve(acct('1.50001'), { newSigners: 0, feeStroops: 100n, requireFee: true }).status).toBe('ok');
    expect(checkSignerReserve(null, { newSigners: 0, feeStroops: 100n, requireFee: true }).status).toBe('unknown');
  });

  it('D5-2: Base Reserve als Parameter (vom Ledger), ungueltig ergibt unknown', () => {
    expect(checkSignerReserve(acct('2.5'), { newSigners: 1, baseReserve: 5000000n }).status).toBe('ok');
    expect(checkSignerReserve(acct('2.5'), { newSigners: 1, baseReserve: 10000000n }).status).toBe('insufficient');
    expect(checkSignerReserve(acct('2.5'), { newSigners: 1, baseReserve: 0n }).status).toBe('unknown');
  });

  it('loadBaseReserveStroops liest den letzten Ledger und wirft bei unlesbarem Wert', async () => {
    const server = (rec) => ({ ledgers: () => ({ order: () => ({ limit: () => ({ call: async () => ({ records: rec ? [rec] : [] }) }) }) }) });
    await expect(loadBaseReserveStroops(server({ base_reserve_in_stroops: 5000000 }))).resolves.toBe(5000000n);
    await expect(loadBaseReserveStroops(server({ base_reserve_in_stroops: '10000000' }))).resolves.toBe(10000000n);
    await expect(loadBaseReserveStroops(server({}))).rejects.toThrow();
    await expect(loadBaseReserveStroops(server(null))).rejects.toThrow();
    await expect(loadBaseReserveStroops(server({ base_reserve_in_stroops: 'x' }))).rejects.toThrow();
  });

  it('D5-4: planSetOptionsOps zaehlt wie der Bau, auch entfernte Signer', () => {
    const th = { low: 1, med: 2, high: 2 };
    const curTh = { low_threshold: 1, med_threshold: 2, high_threshold: 2 };
    // 20 bestehende Signer, alle entfernt, einer neu: 1 Hinzufuegen + 20 Entfernen
    const cur = new Map(Array.from({ length: 20 }, (_, i) => [`K${i}`, 1]));
    const ops = planSetOptionsOps({ currentMaster: 1, plannedMaster: 1, currentSigners: cur, plannedSigners: new Map([[C, 1]]), currentThresholds: curTh, plannedThresholds: th });
    expect(ops).toHaveLength(21);
    // Reihenfolge: Master hoch zuerst, dann hinzufuegen, dann entfernen, Schwellen, Master runter zuletzt
    const order = planSetOptionsOps({
      currentMaster: 1, plannedMaster: 3, currentSigners: new Map([[A, 2]]), plannedSigners: new Map([[B, 1]]),
      currentThresholds: curTh, plannedThresholds: { low: 1, med: 1, high: 1 },
    });
    expect(order).toEqual([
      { masterWeight: 3 },
      { signer: { ed25519PublicKey: B, weight: 1 } },
      { signer: { ed25519PublicKey: A, weight: 0 } },
      { lowThreshold: 1, medThreshold: 1, highThreshold: 1 },
    ]);
    const lower = planSetOptionsOps({ currentMaster: 2, plannedMaster: 1, currentSigners: new Map(), plannedSigners: new Map(), currentThresholds: curTh, plannedThresholds: th });
    expect(lower).toEqual([{ masterWeight: 1 }]);
    // nur Gewicht senken: eine Operation, kein neuer Signer
    expect(planSetOptionsOps({ currentMaster: 1, plannedMaster: 1, currentSigners: new Map([[A, 2]]), plannedSigners: new Map([[A, 1]]), currentThresholds: curTh, plannedThresholds: th }))
      .toEqual([{ signer: { ed25519PublicKey: A, weight: 1 } }]);
  });
});
