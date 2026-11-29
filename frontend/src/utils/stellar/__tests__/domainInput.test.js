import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { looksLikeDomainInput, normalizeDomainInput } from '../domainInput.js';
import { parseAssetSearchQuery } from '../../../components/trading/assetSearchUtils.js';

// Gemeinsame Fixture mit beiden Backends (test/assets/domain-listing.json): Frontend, services/domainListing.js und
// api/domainListing.php muessen jede Eingabe gleich lesen.
const here = path.dirname(fileURLToPath(import.meta.url));
const fx = JSON.parse(fs.readFileSync(path.join(here, '..', '..', '..', '..', '..', 'test', 'assets', 'domain-listing.json'), 'utf8'));

describe('domainInput', () => {
  it.each(fx.inputs)('Eingabe %j -> %j', (raw, expected) => {
    expect(normalizeDomainInput(raw)).toBe(expected);
  });

  it('erkennt Domains an Punkt oder Schema, nicht Codes, Adressen oder CODE:ISSUER', () => {
    expect(looksLikeDomainInput('circle.com')).toBe(true);
    expect(looksLikeDomainInput('https://circle.com')).toBe(true);
    expect(looksLikeDomainInput('USDC')).toBe(false);
    expect(looksLikeDomainInput('GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F')).toBe(false);
    expect(looksLikeDomainInput('USDC:G.A')).toBe(false);
  });

  it('Suche: Domain nur mit allowDomain; ohne bleibt es wie bisher', () => {
    expect(parseAssetSearchQuery('Circle.com', { allowDomain: true })).toEqual({ domain: 'circle.com', mode: 'domain' });
    expect(parseAssetSearchQuery('https://circle.com/x', { allowDomain: true })).toEqual({ domain: 'circle.com', mode: 'domain' });
    expect(parseAssetSearchQuery('аpple.com', { allowDomain: true })).toEqual({ error: 'domainInvalid' });
    expect(parseAssetSearchQuery('localhost.', { allowDomain: true })).toEqual({ error: 'domainInvalid' });
    expect(parseAssetSearchQuery('circle.com')).toEqual({ error: 'queryInvalid' });
    expect(parseAssetSearchQuery('USDC', { allowDomain: true })).toEqual({ code: 'USDC', mode: 'code' });
  });
});
