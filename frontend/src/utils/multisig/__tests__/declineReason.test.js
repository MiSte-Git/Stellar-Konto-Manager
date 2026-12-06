import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DECLINE_REASON_MAX, DECLINE_REASON_MIN, declineReasonState, normalizeDeclineReason } from '../declineReason.js';

// J2: gleiche Faelle wie normalizeDeclineReason (Node) und skm_normalize_decline_reason (PHP).
const fixture = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', 'test', 'assets', 'decline-reason.json'), 'utf8'));
const SECRET = 'SDAIDSY2LAXR5HPEJ2CKWQ3QV67VPYLXB6C2ATBY3J7VRKT6YD7SYV6Y';

describe('Fixture decline-reason (Node, PHP, Frontend)', () => {
  it('Grenzen wie im Backend', () => {
    expect(DECLINE_REASON_MIN).toBe(fixture.min);
    expect(DECLINE_REASON_MAX).toBe(fixture.max);
    expect(fixture.cases.length).toBeGreaterThan(40);
  });
  for (const c of fixture.cases) {
    it(c.name, () => {
      expect(normalizeDeclineReason(c.input)).toBe(c.expect);
      // Formularstand passt zur Pruefung: gueltig genau dann, wenn kein Problem gemeldet wird
      const state = declineReasonState(c.input);
      expect(state.reason).toBe(typeof c.input === 'string' ? c.expect : null);
      expect(state.problem === null).toBe(typeof c.input === 'string' && c.expect !== null);
    });
  }
  it('einzelnes Surrogat wird abgelehnt', () => {
    expect(normalizeDeclineReason('abc\uD800')).toBeNull();
    expect(declineReasonState('abc\uD800').problem).toBe('chars');
  });
});

describe('declineReasonState', () => {
  it('meldet den Grund passend fuer das Formular', () => {
    expect(declineReasonState('')).toEqual({ length: 0, problem: 'short', reason: null });
    expect(declineReasonState('  ab  ')).toMatchObject({ length: 2, problem: 'short' });
    expect(declineReasonState('x'.repeat(201))).toMatchObject({ length: 201, problem: 'long' });
    expect(declineReasonState('Betrag ‮falsch')).toMatchObject({ problem: 'chars' });
    expect(declineReasonState('Zeile 1\nZeile 2')).toMatchObject({ problem: 'chars' });
    expect(declineReasonState(`Mein Key ist ${SECRET}`)).toMatchObject({ problem: 'secret' });
    expect(declineReasonState(SECRET.match(/.{1,4}/g).join(' '))).toMatchObject({ problem: 'secret' });
    expect(declineReasonState(' Betrag falsch ')).toEqual({ length: 13, problem: null, reason: 'Betrag falsch' });
    // Review J-1 und J-3
    expect(declineReasonState(SECRET.match(/.{1,4}/g).join('-'))).toMatchObject({ problem: 'secret', reason: null });
    expect(declineReasonState(`key: ${SECRET.toLowerCase()}`)).toMatchObject({ problem: 'secret', reason: null });
    expect(declineReasonState('abc\u3164')).toMatchObject({ problem: 'chars', reason: null });
    expect(declineReasonState('x\u0301\u0302\u0303\u0304 nein')).toMatchObject({ problem: 'chars', reason: null });
  });
  it('zaehlt Codepoints, nicht UTF-16-Einheiten', () => {
    expect(declineReasonState('😀😀😀').length).toBe(3);
    expect(declineReasonState('😀😀😀').reason).toBe('😀😀😀');
  });
});
