import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CREATED_BY_MAX, CREATED_BY_MIN, normalizeCreatedBy } from '../createdBy.js';
import { normalizeDeclineReason } from '../declineReason.js';

// Buendel 2, Punkt 4: gleiche Faelle wie normalizeCreatedBy (Node) und skm_normalize_created_by (PHP).
const fixture = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', 'test', 'assets', 'created-by.json'), 'utf8'));

describe('Fixture created-by (Node, PHP, Frontend)', () => {
  it('Grenzen wie im Backend', () => {
    expect(CREATED_BY_MIN).toBe(fixture.min);
    expect(CREATED_BY_MAX).toBe(fixture.max);
    expect(fixture.cases.length).toBeGreaterThan(40);
  });
  for (const c of fixture.cases) {
    it(c.name, () => {
      expect(normalizeCreatedBy(c.input)).toBe(c.expect);
    });
  }
  it('einzelnes Surrogat wird abgelehnt', () => {
    expect(normalizeCreatedBy('Anna\uD800')).toBeNull();
  });
});

describe('createdBy und Ablehnungsgrund teilen die Regeln, nur die Laenge unterscheidet sich', () => {
  it('2 Zeichen: createdBy gueltig, Grund nicht; 65 Zeichen: createdBy nicht, Grund schon', () => {
    expect(normalizeCreatedBy('ab')).toBe('ab');
    expect(normalizeDeclineReason('ab')).toBeNull();
    expect(normalizeCreatedBy('a'.repeat(65))).toBeNull();
    expect(normalizeDeclineReason('a'.repeat(65))).toBe('a'.repeat(65));
  });
});
