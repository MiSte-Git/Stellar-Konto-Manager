import { buildMaintenanceCsv, parseMaintenanceCsv } from '../maintenanceCsv.js';

const columns = ['Slug', 'Titel', 'Beschreibung', 'Original'];
const required = ['Slug', 'Titel', 'Beschreibung'];
const parse = (text) => parseMaintenanceCsv(new TextEncoder().encode(text), columns, required);

describe('CSV für Glossar und Quiz', () => {
  it('erhält Unicode, Trennzeichen, Anführungszeichen und Zeilenumbrüche beim Wiederimport', () => {
    const row = { Slug: 'Test', Titel: 'Ä, ё; "Begriff"', Beschreibung: 'Erste Zeile\nZweite Zeile', Original: '' };
    const csv = buildMaintenanceCsv(columns, [row]);
    expect(csv.startsWith('\uFEFFSlug;Titel;Beschreibung;Original\r\n')).toBe(true);
    expect(parse(csv)).toEqual({ data: [{ row, line: 2 }], skippedEmpty: 0 });
  });

  it('schützt Tabellenzellen und erhält den ursprünglichen Text beim Wiederimport', () => {
    const sample = { Slug: 'Test', Titel: ' = Beispiel', Beschreibung: "'Zitat", Original: "'- Text" };
    const csv = buildMaintenanceCsv(columns, [sample]);
    expect(csv).toContain("Test;' = Beispiel;''Zitat;''- Text");
    expect(parse(csv).data[0].row).toEqual(sample);
  });

  it.each([',', '\t'])('liest Alternativ-Trennzeichen %j mit vertauschten Spalten', (separator) => {
    const text = ['Titel', 'Slug', 'Beschreibung'].join(separator) + '\n' + ['Titel', 'test', '"A\nB"'].join(separator);
    expect(parse(text)?.data[0]?.row).toEqual({ Slug: 'test', Titel: 'Titel', Beschreibung: 'A\nB' });
  });

  it('behält die Dateizeile nach einem mehrzeiligen Feld und einer Leerzeile', () => {
    const csv = 'Slug;Titel;Beschreibung\r\na;A;"1\r\n2"\r\n\r\nb;B;3';
    const parsed = parse(csv);
    expect(parsed.skippedEmpty).toBe(1);
    expect(parsed.data.map(({ line }) => line)).toEqual([2, 5]);
  });

  it.each([
    'Slug;Titel\na;b',
    'Slug;Titel;Beschreibung;Titel\na;b;c;d',
    'Slug;Titel;Beschreibung\na;b;c;unerwartet',
    'Slug;Titel;Beschreibung\na;"b"c;d',
    'Slug;Titel;Beschreibung\na;b;"offen',
  ])('weist fehlerhafte Struktur zurück', (text) => {
    expect(parse(text)).toBeNull();
  });

  it('meldet unlesbare UTF-8-Dateien und unterscheidet leere Dateien', () => {
    expect(parseMaintenanceCsv(Uint8Array.of(0xff), columns, required)).toBeNull();
    expect(parse('\uFEFF\r\n')).toEqual({ data: [], skippedEmpty: 0 });
  });
});
