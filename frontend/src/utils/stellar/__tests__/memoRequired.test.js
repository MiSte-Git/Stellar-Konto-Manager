import { describe, it, expect } from 'vitest';
import { accountRequiresMemo, isAccountRequiresMemoError, memoRequirement, MEMO_REQUIRED_DATA_KEY } from '../memoRequired.js';

describe('accountRequiresMemo (SEP-29)', () => {
  it('erkennt config.memo_required = "1" (base64 MQ==)', () => {
    expect(accountRequiresMemo({ data_attr: { [MEMO_REQUIRED_DATA_KEY]: 'MQ==' } })).toBe(true);
  });

  it('ignoriert andere Werte, andere Keys und fehlende Daten', () => {
    expect(accountRequiresMemo({ data_attr: { [MEMO_REQUIRED_DATA_KEY]: 'MA==' } })).toBe(false); // "0"
    expect(accountRequiresMemo({ data_attr: { [MEMO_REQUIRED_DATA_KEY]: '1' } })).toBe(false); // nicht base64
    expect(accountRequiresMemo({ data_attr: { other: 'MQ==' } })).toBe(false);
    expect(accountRequiresMemo({ data_attr: {} })).toBe(false);
    expect(accountRequiresMemo({})).toBe(false);
    expect(accountRequiresMemo(null)).toBe(false);
  });
});

// Review SFR-8: fehlende oder unlesbare Kontodaten sind keine Entwarnung.
describe('memoRequirement', () => {
  it('required, none und unknown', () => {
    expect(memoRequirement({ data_attr: { [MEMO_REQUIRED_DATA_KEY]: 'MQ==' } })).toBe('required');
    expect(memoRequirement({ data_attr: {} })).toBe('none');
    expect(memoRequirement({ data_attr: { other: 'MQ==' } })).toBe('none');
    expect(memoRequirement({ data_attr: { [MEMO_REQUIRED_DATA_KEY]: 'MA==' } })).toBe('none');
    for (const account of [{}, null, { data_attr: null }, { data_attr: [] }, { data_attr: 'x' },
      { data_attr: { [MEMO_REQUIRED_DATA_KEY]: null } }, { data_attr: { [MEMO_REQUIRED_DATA_KEY]: 1 } }]) {
      expect(memoRequirement(account)).toBe('unknown');
    }
  });
});

describe('isAccountRequiresMemoError', () => {
  it('erkennt den Fehler des stellar-sdk am Namen', () => {
    const err = new Error('account requires memo');
    err.name = 'AccountRequiresMemoError';
    expect(isAccountRequiresMemoError(err)).toBe(true);
    expect(isAccountRequiresMemoError(new Error('x'))).toBe(false);
    expect(isAccountRequiresMemoError(undefined)).toBe(false);
  });
});

// Review SFX-3: Ein Eintrag, der kein gueltiges Base64 ist, ist beschaedigt, kein anderer Wert. Auch die Vorpruefung
// (Einzel- und Sammelzahlung) sperrt dann.
describe('memoRequirement: beschaedigte Darstellung (SFX-3)', () => {
  it.each(['!!', '', 'MQ', 'M Q==', 'MQ==\n', '1', 'MQ===', 'Zm9v!'])('kein gueltiges Base64 (%j): unknown', (value) => {
    expect(memoRequirement({ data_attr: { [MEMO_REQUIRED_DATA_KEY]: value } })).toBe('unknown');
  });

  it.each(['MA==', 'MjA=', 'dHJ1ZQ=='])('gueltiger anderer Wert (%j): none', (value) => {
    expect(memoRequirement({ data_attr: { [MEMO_REQUIRED_DATA_KEY]: value } })).toBe('none');
  });
});

// Review SFY-4: kanonisches Base64 (Fuellbits null, 1 bis 64 Bytes, unveraendert beim erneuten Kodieren).
describe('memoRequirement: nicht kanonisch (SFY-4)', () => {
  it.each(['MR==', 'Mf==', 'MZ==', 'A'.repeat(88)])('%j: unknown', (value) => {
    expect(memoRequirement({ data_attr: { [MEMO_REQUIRED_DATA_KEY]: value } })).toBe('unknown');
  });

  it.each([['MQ==', 'required'], ['MA==', 'none'], ['AAAA', 'none'], ['A'.repeat(84) + 'AA==', 'none']])('%j: %s', (value, expected) => {
    expect(memoRequirement({ data_attr: { [MEMO_REQUIRED_DATA_KEY]: value } })).toBe(expected);
  });
});
