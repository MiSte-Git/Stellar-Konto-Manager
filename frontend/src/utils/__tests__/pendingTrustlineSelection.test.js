// TO-8, Review T8-1 bis T8-3: Vorauswahl aus Trustlines vergleichen gehoert zu Konto und Netz und wird erst gegen die
// frisch geladene Liste von Meine Trustlines aufgeloest.
import { pendingSelectionStep, resolvePendingSelection, selectionOwner } from '../pendingTrustlineSelection.js';

const A = 'GAAA';
const B = 'GBBB';
const pending = { owner: 'PUBLIC:GAAA', keys: ['FREE:ISS', 'RICH:ISS', 'GONE:ISS'] };

describe('pendingTrustlineSelection', () => {
  it('Besitzer aus Netz und Konto, leer ohne Konto', () => {
    expect(selectionOwner('PUBLIC', A)).toBe('PUBLIC:GAAA');
    expect(selectionOwner('TESTNET', A)).toBe('TESTNET:GAAA');
    expect(selectionOwner('PUBLIC', '')).toBe('');
  });

  it('Schritte: none, drop bei anderem Konto/Netz/ohne Konto/abgebrochener Navigation, wait bis geladen, apply', () => {
    const base = { owner: 'PUBLIC:GAAA', menuSelection: 'listAll', loadedOwner: 'PUBLIC:GAAA' };
    expect(pendingSelectionStep(null, base)).toBe('none');
    expect(pendingSelectionStep(pending, base)).toBe('apply');
    expect(pendingSelectionStep(pending, { ...base, owner: `PUBLIC:${B}` })).toBe('drop');
    expect(pendingSelectionStep(pending, { ...base, owner: 'TESTNET:GAAA' })).toBe('drop');
    expect(pendingSelectionStep(pending, { ...base, owner: '' })).toBe('drop');
    expect(pendingSelectionStep(pending, { ...base, menuSelection: 'compare' })).toBe('drop');
    expect(pendingSelectionStep(pending, { ...base, menuSelection: null })).toBe('drop');
    expect(pendingSelectionStep(pending, { ...base, loadedOwner: '' })).toBe('wait');
    expect(pendingSelectionStep(pending, { ...base, loadedOwner: `PUBLIC:${B}` })).toBe('wait');
  });

  it('loest gegen die geladene Liste auf: fehlende und solche mit Bestand fallen weg, Objekte aus der Liste', () => {
    const free = { assetCode: 'FREE', assetIssuer: 'ISS', assetBalance: '0.0000000' };
    const rich = { assetCode: 'RICH', assetIssuer: 'ISS', assetBalance: '1.0000000' };
    const other = { assetCode: 'OTHER', assetIssuer: 'ISS', assetBalance: '0' };
    const resolved = resolvePendingSelection(pending.keys, [free, rich, other]);
    expect(resolved).toEqual([free]);
    expect(resolved[0]).toBe(free);
    expect(resolvePendingSelection(undefined, [free])).toEqual([]);
    expect(resolvePendingSelection(pending.keys, undefined)).toEqual([]);
  });
});
