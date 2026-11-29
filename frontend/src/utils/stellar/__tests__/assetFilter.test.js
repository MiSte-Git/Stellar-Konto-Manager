import { filterAssets, matchesAssetQuery, matchesOnlyByHomeDomain, queryUsesHomeDomain } from '../assetFilter.js';

const ISSUER = 'GCTAWY73CNMLONWUID7TMJT55NW4MS2MHMW26O222UGG2PRFE6ZXEH7N';
const OTHER = 'GDEUQ2MX3YXMITFOTC3CO3GW5V3XE3IVG7JKLZZAOZ7WFYIN256INDUS';
const POOL = '36009c163d095cc05a20f415f9ae2709993c1430506931075376005ada4696d2';
const assets = [
  { code: 'LDEX', issuer: ISSUER },
  { code: 'LLOYDSCE', issuer: OTHER },
  { code: 'ldex', issuer: OTHER },
  { isPool: true, code: '', issuer: POOL, pairCodes: ['XLM', 'LDEX'] },
];

describe('assetFilter', () => {
  it('leere Suche zeigt alles', () => {
    expect(filterAssets(assets, '  ')).toHaveLength(4);
  });
  it('Code ohne Gross-/Kleinschreibung, trifft auch Schreibvarianten und Pools mit dem Code', () => {
    expect(filterAssets(assets, 'ldex').map((a) => a.issuer)).toEqual([ISSUER, OTHER, POOL]);
  });
  it('Issuer als Teilstring', () => {
    expect(filterAssets(assets, 'EH7N').map((a) => a.code)).toEqual(['LDEX']);
    expect(filterAssets(assets, 'indus').map((a) => a.code)).toEqual(['LLOYDSCE', 'ldex']);
  });
  it('CODE:ISSUER verlangt beides', () => {
    expect(filterAssets(assets, `LDEX:${OTHER}`).map((a) => a.code)).toEqual(['ldex']);
    expect(filterAssets(assets, 'LLOYDS:GCTA')).toHaveLength(0);
  });
  it('Pool ueber Paar und Pool-ID', () => {
    expect(matchesAssetQuery(assets[3], 'xlm / ldex')).toBe(true);
    expect(matchesAssetQuery(assets[3], '36009c')).toBe(true);
    expect(matchesAssetQuery(assets[3], 'usdc')).toBe(false);
  });
  // Home-Domain des Issuers (Entscheidung Michael 29.11.)
  it('Home-Domain als Teilstring ohne Gross-/Kleinschreibung; ohne Domain kein Treffer', () => {
    const withDomain = [{ code: 'USDC', issuer: ISSUER, homeDomain: 'centre.io' }, { code: 'XYZ', issuer: OTHER, homeDomain: '' }, { code: 'ABC', issuer: OTHER }];
    expect(filterAssets(withDomain, 'Centre').map((a) => a.code)).toEqual(['USDC']);
    expect(filterAssets(withDomain, 'centre.io').map((a) => a.code)).toEqual(['USDC']);
    expect(filterAssets(withDomain, 'gibts.nicht')).toHaveLength(0);
    // Gegenprobe: CODE:ISSUER trifft keine Domain
    expect(filterAssets(withDomain, 'USDC:centre')).toHaveLength(0);
    // Kein Text-Wert: nie Treffer
    expect(matchesAssetQuery({ code: 'A', issuer: ISSUER, homeDomain: { toString: () => 'evil' } }, 'object')).toBe(false);
    expect(matchesAssetQuery({ code: 'A', issuer: ISSUER, homeDomain: { toString: () => 'evil' } }, 'evil')).toBe(false);
  });
  it('matchesOnlyByHomeDomain nur, wenn weder Code noch Issuer treffen', () => {
    const a = { code: 'USDC', issuer: ISSUER, homeDomain: 'usdc.example' };
    expect(matchesOnlyByHomeDomain(a, 'example')).toBe(true);
    expect(matchesOnlyByHomeDomain(a, 'usdc')).toBe(false);
    expect(matchesOnlyByHomeDomain({ ...a, isPool: true }, 'example')).toBe(false);
    expect(matchesOnlyByHomeDomain(a, '')).toBe(false);
  });
  it('queryUsesHomeDomain bei jedem Text ausser CODE:ISSUER', () => {
    expect(queryUsesHomeDomain('c')).toBe(true);
    expect(queryUsesHomeDomain('circle.com')).toBe(true);
    expect(queryUsesHomeDomain('USDC:GA')).toBe(false);
    expect(queryUsesHomeDomain('  ')).toBe(false);
  });
});
