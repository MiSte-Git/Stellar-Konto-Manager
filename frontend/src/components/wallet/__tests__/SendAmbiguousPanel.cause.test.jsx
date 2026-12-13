import i18n from '../../../i18n.js';
import { causeText } from '../ambiguousCauseText.js';

// Review SF-8: Antwort ohne passenden Hash nicht als Netzwerkfehler anzeigen.
describe('SendAmbiguousPanel causeText', () => {
  const t = (key, params) => i18n.t(key, params);
  it('nennt bei unverified die Antwort und den empfangenen Hash', async () => {
    await i18n.changeLanguage('de');
    const text = causeText({ cause: { kind: 'unverified', status: null, received: 'abababab…abababab' } }, t);
    expect(text).toContain('Horizon hat geantwortet');
    expect(text).toContain('abababab…abababab');
    expect(text).not.toMatch(/Netzwerkfehler/);
    expect(causeText({ cause: { kind: 'unverified', received: '' } }, t)).toContain('–');
    expect(causeText({ cause: { kind: 'network' } }, t)).toMatch(/Netzwerkfehler/);
  });
});
