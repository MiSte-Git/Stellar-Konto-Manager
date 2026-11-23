// Node-Umgebung: unter jsdom erkennt das SDK den Buffer-Polyfill nicht, Memo hash/return waere dort memoInvalid (CE-7).
// @vitest-environment node
import { Keypair } from '@stellar/stellar-sdk';
import { buildListCsv, buildResultCsv, exportFileName, LIST_HEADER, RESULT_HEADER } from '../batchCsvExport.js';
import { parseBatchCsv } from '../batchCsvImport.js';
import { createEmptyRow } from '../batchPaymentStore.js';

const A = Keypair.random().publicKey();
const B = Keypair.random().publicKey();
const ISSUER = Keypair.random().publicKey();
const SECRET = Keypair.random().secret();
const enc = (s) => new TextEncoder().encode(s);
const pick = (r) => [r.source, r.dest, r.assetKey, r.amount, r.memoType, r.memoVal];

describe('buildListCsv', () => {
  it('Roundtrip: Export und danach Import ergeben dieselben Zeilen', () => {
    const rows = [
      createEmptyRow({ source: A, dest: B, amount: '1,5', memoType: 'text', memoVal: 'Miete; Mai "2026"' }),
      createEmptyRow({ source: A, dest: B, assetKey: `USDC:${ISSUER}`, amount: '2', memoType: 'id', memoVal: '42' }),
      createEmptyRow({ source: A, dest: B, amount: "1'000", memoType: 'none', memoVal: '' }),
      createEmptyRow({ source: A, dest: B, amount: '3', memoType: 'id', memoVal: '18446744073709551615' }),
      createEmptyRow({ source: A, dest: B, amount: '4', memoType: 'hash', memoVal: 'ab'.repeat(32) }),
      createEmptyRow({ source: A, dest: B, amount: '5', memoType: 'return', memoVal: 'cd'.repeat(32) }),
      createEmptyRow({ source: A, dest: B, amount: '6', memoType: 'text', memoVal: 'Grüsse aus Zürich' }),
    ];
    const out = buildListCsv(rows);
    expect(out.ok).toBe(true);
    expect(out.count).toBe(7);
    const back = parseBatchCsv(enc(out.text));
    expect(back.ok).toBe(true);
    expect(back.errors).toEqual([]);
    expect(back.rows.map((x) => pick(x.row))).toEqual(rows.map(pick));
  });

  it('Format: BOM, Semikolon, CRLF, Kopfzeile wie der Import', () => {
    const { text } = buildListCsv([createEmptyRow({ source: A, dest: B, amount: '1' })]);
    expect(text.startsWith('﻿')).toBe(true);
    expect(text.split('\r\n')[0]).toBe('﻿' + LIST_HEADER.join(';'));
    expect(text.split('\r\n')[1]).toBe(`${A};${B};XLM;1;text;`);
    expect(text.endsWith('\r\n')).toBe(true);
  });

  it('Entwuerfe mit Fehlern werden exportiert, so wie sie eingegeben sind', () => {
    const out = buildListCsv([createEmptyRow({ source: 'falsch', dest: '', amount: 'abc' })]);
    expect(out.ok).toBe(true);
    expect(out.text).toContain('falsch;;XLM;abc;text;');
  });

  it('Formelschutz: Memo =abc wird zu \'=abc, der Import lehnt die Zeile ab statt den Apostroph zu senden', () => {
    const out = buildListCsv([createEmptyRow({ source: A, dest: B, amount: '1', memoVal: '=HYPERLINK(1)' })]);
    expect(out.text).toContain(";'=HYPERLINK(1)");
    const back = parseBatchCsv(enc(out.text));
    expect(back.rows).toEqual([]);
    expect(back.errors.map((e) => e.code)).toEqual(['importMemoFormulaPrefix']);
  });

  it('Leerzeichen am Rand des Memos: der Import uebernimmt es getrimmt, wie buildMemo beim Senden', () => {
    const back = parseBatchCsv(enc(buildListCsv([createEmptyRow({ source: A, dest: B, amount: '1', memoVal: '  Miete  ' })]).text));
    expect(back.rows.map((x) => x.row.memoVal)).toEqual(['Miete']);
  });

  it('Zeilenumbruch im Memo: der Import lehnt die Zeile ab, statt sie zu veraendern', () => {
    const back = parseBatchCsv(enc(buildListCsv([createEmptyRow({ source: A, dest: B, amount: '1', memoVal: 'a\nb' })]).text));
    expect(back.rows).toEqual([]);
    expect(back.errors.map((e) => e.code)).toEqual(['importInvalidCharacters']);
  });

  it('CE-1: Leerzeichen vor dem Formelzeichen, der Import lehnt den Apostroph ab (Gegenprobe ohne Formelzeichen)', () => {
    for (const memo of [' =x', ' +1', ' @a', '  -Rechnung 7']) {
      const out = buildListCsv([createEmptyRow({ source: A, dest: B, amount: '1', memoVal: memo })]);
      expect(out.text).toContain(`;'${memo}`);
      const back = parseBatchCsv(enc(out.text));
      expect(back.rows).toEqual([]);
      expect(back.errors.map((e) => e.code)).toEqual(['importMemoFormulaPrefix']);
    }
    const plain = parseBatchCsv(enc(buildListCsv([createEmptyRow({ source: A, dest: B, amount: '1', memoVal: ' x' })]).text));
    expect(plain.rows.map((x) => x.row.memoVal)).toEqual(['x']);
  });

  it('Formelschutz in jeder Zelle der Liste', () => {
    const { text } = buildListCsv([{ source: '=A', dest: '+B', assetKey: '@C', amount: '-5', memoType: 'text', memoVal: 'ok' }]);
    expect(text.split('\r\n')[1]).toBe("'=A;'+B;'@C;'-5;text;ok");
  });

  it('CE-4: Feld ueber 200 Zeichen ergibt keine Datei, auch vor der Secret-Pruefung (Gegenprobe 200 Zeichen)', () => {
    expect(buildListCsv([createEmptyRow({ source: A, dest: B, amount: '1', memoVal: 'S'.repeat(300000) })])).toEqual({ ok: false, code: 'fieldTooLong' });
    expect(buildListCsv([createEmptyRow({ source: A, dest: B, amount: '1', memoVal: 'x'.repeat(201) })]).code).toBe('fieldTooLong');
    expect(buildListCsv([createEmptyRow({ source: A, dest: B, amount: '1', memoVal: 'x'.repeat(200) })]).ok).toBe(true);
  });

  it('Secret Key in einer Zelle: keine Datei', () => {
    expect(buildListCsv([createEmptyRow({ source: A, dest: SECRET, amount: '1' })])).toEqual({ ok: false, code: 'containsSecret' });
    expect(buildListCsv([createEmptyRow({ source: A, dest: B, amount: '1', memoVal: `x ${SECRET} y` })]).ok).toBe(false);
  });

  it('Secret Key ueber Zellen verteilt: keine Datei (wie Import CI-6)', () => {
    const out = buildListCsv([createEmptyRow({ source: A, dest: B, amount: '1', memoType: 'text', memoVal: SECRET.slice(0, 20) }),
      createEmptyRow({ source: A, dest: B, amount: SECRET.slice(20), memoType: 'none' })]);
    // Gegenprobe zur verteilten Form innerhalb EINER Zeile: Memo endet, naechste Zeile ist eigener Datensatz.
    expect(out.ok).toBe(true);
    const split = buildListCsv([{ source: A, dest: B, assetKey: 'XLM', amount: '1', memoType: 'text', memoVal: '' },
      { source: SECRET.slice(0, 30), dest: SECRET.slice(30), assetKey: 'XLM', amount: '', memoType: 'none', memoVal: '' }]);
    expect(split).toEqual({ ok: false, code: 'containsSecret' });
  });

  it('leere Liste: keine Datei', () => {
    expect(buildListCsv([])).toEqual({ ok: false, code: 'exportEmpty' });
  });
});

describe('buildResultCsv', () => {
  const item = {
    source: A, dest: B, federation: 'bob*example.com', assetKey: 'XLM', amount: '1.5', memoType: 'text', memoVal: 'Miete',
    status: 'Unklar', statusCode: 'ambiguous', hint: 'Nicht erneut senden', hash: 'ab'.repeat(32), message: 'Timeout',
  };

  it('Spalten mit Netz, Status, Status-Code, Hinweis, Hash, Meldung und einem Stand fuer alle Zeilen', () => {
    const at = Date.UTC(2026, 10, 23, 8, 53, 0);
    const out = buildResultCsv([item, { ...item, status: 'Gesendet', statusCode: 'success', hint: '', message: '' }], { network: 'TESTNET', at });
    expect(out.ok).toBe(true);
    const lines = out.text.split('\r\n');
    expect(lines[0]).toBe('\uFEFF' + RESULT_HEADER.join(';'));
    expect(lines[1]).toBe(`TESTNET;${A};${B};bob*example.com;XLM;1.5;text;Miete;Unklar;ambiguous;Nicht erneut senden;${'ab'.repeat(32)};Timeout;2026-11-23T08:53:00.000Z`);
    expect(lines[2]).toContain(';Gesendet;success;;');
  });

  it('CE-3: der Bericht ist doppelt nicht importierbar (Pflichtspalten fehlen, Status-Spalten unbekannt)', () => {
    const text = buildResultCsv([item], { network: 'PUBLIC' }).text;
    const back = parseBatchCsv(enc(text));
    expect(back.ok).toBe(false);
    expect(back.error).toEqual({ code: 'importMissingColumns', missing: ['source', 'dest', 'amount'] });
    // Gegenprobe zur zweiten Sperre: auch mit den Spaltennamen des Imports bleiben die Status-Spalten unbekannt.
    const renamed = text.replace('Senderkonto;Empfaengerkonto', 'Sender;Empfaenger').replace('Zahlungsbetrag', 'Betrag');
    expect(parseBatchCsv(enc(renamed)).error.code).toBe('importUnknownColumns');
  });

  it('Secret Key in jeder Zelle des Berichts: keine Datei', () => {
    for (const field of ['source', 'dest', 'federation', 'assetKey', 'amount', 'memoVal', 'status', 'statusCode', 'hint', 'hash', 'message']) {
      expect(buildResultCsv([{ ...item, [field]: `x ${SECRET}` }], { network: 'PUBLIC' })).toEqual({ ok: false, code: 'containsSecret' });
    }
    expect(buildResultCsv([item], { network: SECRET }).code).toBe('containsSecret');
  });

  it('Formelschutz in jeder Zelle des Berichts', () => {
    const line = buildResultCsv([{ ...item, federation: '=f', message: '-m', hint: '+h' }], { network: 'PUBLIC', at: 0 }).text.split('\r\n')[1];
    expect(line).toContain(";'=f;");
    expect(line).toContain(";'+h;");
    expect(line).toContain(";'-m;");
  });

  it('ueberlange Zelle im Bericht: keine Datei', () => {
    expect(buildResultCsv([{ ...item, message: 'x'.repeat(2001) }], { network: 'PUBLIC' })).toEqual({ ok: false, code: 'fieldTooLong' });
  });

  it('leer: keine Datei', () => {
    expect(buildResultCsv([], { network: 'PUBLIC' })).toEqual({ ok: false, code: 'exportEmpty' });
  });
});

describe('exportFileName', () => {
  it('Netz und lokale Uhrzeit, Ergebnis mit eigenem Namen', () => {
    const at = new Date(2026, 10, 23, 9, 5).getTime();
    expect(exportFileName('list', 'TESTNET', at)).toBe('skm-sammelzahlung-testnet-2026-11-23-0905.csv');
    expect(exportFileName('result', 'PUBLIC', at)).toBe('skm-sammelzahlung-ergebnis-public-2026-11-23-0905.csv');
  });
});
