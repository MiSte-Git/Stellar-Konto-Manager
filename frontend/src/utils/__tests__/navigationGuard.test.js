import {
  RESTORE_TIMEOUT_MS, confirmNavigation, hasNavigationGuard, isNavigationPromptOpen, registerNavigationGuard,
  requestNavigation, setNavigationNotice, setNavigationPrompt,
} from '../navigationGuard.js';
import { navigateToPath, openMainView, consumePendingMainView, setMainMounted } from '../appNavigation.js';
import { answered, mockNavigationPrompt } from '../../test/navigationPromptHelper.js';

// Navigationswaechter (Review N21-3, KS-9): fragt im Dialog der App vor dem Verlassen nach,
// bei Bleiben bleibt die Seite, nach Trotzdem verlassen wird der Wechsel ausgefuehrt.
describe('navigationGuard', () => {
  let prompt;
  let unregister = null;
  // Spaeter registrierter Listener steht fuer Router und Main
  const later = vi.fn();

  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    prompt = mockNavigationPrompt(false);
    later.mockReset();
    window.addEventListener('popstate', later);
  });
  afterEach(async () => {
    unregister?.();
    unregister = null;
    window.removeEventListener('popstate', later);
    prompt.stop();
    // Freigabe einer bestaetigten Rueckfrage gilt bis zum naechsten Task
    await new Promise((r) => setTimeout(r, 0));
  });

  const beforeUnloadPrevented = () => {
    const ev = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev);
    return ev.defaultPrevented;
  };

  it('ohne Waechter: keine Rueckfrage, Wechsel sofort, kein beforeunload', async () => {
    expect(hasNavigationGuard()).toBe(false);
    const leave = vi.fn();
    expect(requestNavigation(leave)).toBe(true);
    expect(leave).toHaveBeenCalledTimes(1);
    expect(await confirmNavigation()).toBe(true);
    expect(prompt).not.toHaveBeenCalled();
    expect(beforeUnloadPrevented()).toBe(false);
  });

  it('mit Waechter: fragt mit dem Text der Seite, beforeunload gesetzt; nach Abmelden beides weg', async () => {
    unregister = registerNavigationGuard(() => 'Key sichern?');
    expect(hasNavigationGuard()).toBe(true);
    expect(beforeUnloadPrevented()).toBe(true);
    expect(await confirmNavigation()).toBe(false);
    expect(prompt.mock.calls[0][0]).toBe('Key sichern?');

    unregister();
    unregister = null;
    expect(hasNavigationGuard()).toBe(false);
    expect(beforeUnloadPrevented()).toBe(false);
  });

  it('Wechsel wartet auf die Antwort: Bleiben ruft onStay, Trotzdem verlassen onLeave', async () => {
    unregister = registerNavigationGuard('Bleiben?');
    const leave = vi.fn();
    const stay = vi.fn();
    expect(requestNavigation(leave, stay)).toBe(false);
    expect(leave).not.toHaveBeenCalled();
    await answered();
    expect(stay).toHaveBeenCalledTimes(1);
    expect(leave).not.toHaveBeenCalled();

    prompt.answer = true;
    expect(requestNavigation(leave, stay)).toBe(false);
    expect(leave).not.toHaveBeenCalled();
    await answered();
    expect(leave).toHaveBeenCalledTimes(1);
    expect(stay).toHaveBeenCalledTimes(1);
    // Nachfolgende Pruefung im selben Ablauf fragt nicht erneut
    expect(requestNavigation(leave)).toBe(true);
    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it('fail-closed: ohne angemeldeten Dialog oder mit offener Rueckfrage bleibt die Seite', async () => {
    unregister = registerNavigationGuard('Bleiben?');
    prompt.stop();
    const leave = vi.fn();
    const stay = vi.fn();
    expect(requestNavigation(leave, stay)).toBe(false);
    expect(stay).toHaveBeenCalledTimes(1);
    expect(leave).not.toHaveBeenCalled();

    // Dialog wirft oder liefert keinen Wahrheitswert: bleiben
    const stopThrow = setNavigationPrompt(() => { throw new Error('x'); });
    try {
      expect(await confirmNavigation()).toBe(false);
    } finally { stopThrow(); }
    const stopOdd = setNavigationPrompt(() => 'ja');
    try {
      expect(await confirmNavigation()).toBe(false);
    } finally { stopOdd(); }

    // Zweite Anfrage, waehrend die erste offen ist: sofort bleiben, die erste bleibt offen
    let answer;
    const stopOpen = setNavigationPrompt(() => new Promise((r) => { answer = r; }));
    try {
      const first = confirmNavigation();
      expect(isNavigationPromptOpen()).toBe(true);
      expect(await confirmNavigation()).toBe(false);
      answer(true);
      expect(await first).toBe(true);
      expect(isNavigationPromptOpen()).toBe(false);
    } finally { stopOpen(); }
    prompt = mockNavigationPrompt(false);
  });

  // Review C5-1
  it('letzter Waechter meldet sich bei offener Frage ab: Frage endet als Bleiben, spaete Antwort wirkt nicht', async () => {
    unregister = registerNavigationGuard('Bleiben?');
    let answer;
    let signal;
    const stop = setNavigationPrompt((_text, opts) => { signal = opts.signal; return new Promise((r) => { answer = r; }); });
    try {
      const leave = vi.fn();
      const stay = vi.fn();
      expect(requestNavigation(leave, stay)).toBe(false);
      expect(signal.aborted).toBe(false);
      unregister();
      unregister = null;
      expect(signal.aborted).toBe(true);
      await answered();
      expect(stay).toHaveBeenCalledTimes(1);
      expect(isNavigationPromptOpen()).toBe(false);
      answer(true);
      await answered();
      expect(leave).not.toHaveBeenCalled();
      // Danach ohne Waechter: neuer Wechsel sofort
      expect(requestNavigation(leave)).toBe(true);
      expect(leave).toHaveBeenCalledTimes(1);
    } finally { stop(); }

    // Gegenprobe: Abmelden eines von zwei Waechtern bricht nicht ab
    const u1 = registerNavigationGuard('A');
    const u2 = registerNavigationGuard('B');
    let sig2;
    const stop2 = setNavigationPrompt((_t, opts) => { sig2 = opts.signal; return new Promise(() => {}); });
    try {
      requestNavigation(() => {});
      u2();
      expect(sig2.aborted).toBe(false);
      u1();
      expect(sig2.aborted).toBe(true);
      await answered();
    } finally { stop2(); }
  });

  // Review C5-8
  it('Texte aller Waechter, ohne Doppel und Leeres; nur leere Texte: leerer Text an den Dialog', async () => {
    const u1 = registerNavigationGuard('Erster Text');
    const u2 = registerNavigationGuard(() => { throw new Error('x'); });
    const u3 = registerNavigationGuard('Zweiter Text');
    const u4 = registerNavigationGuard('Erster Text');
    try {
      await confirmNavigation();
      expect(prompt.mock.calls[0][0]).toBe('Erster Text\n\nZweiter Text');
    } finally { u1(); u2(); u3(); u4(); }
    unregister = registerNavigationGuard('  ');
    await confirmNavigation();
    expect(prompt.mock.calls[1][0]).toBe('');
  });

  // Review C5-4
  it('Freigabe gilt nur bis zum naechsten Task; eine aeltere Freigabe loescht keine neuere nicht vorzeitig', async () => {
    unregister = registerNavigationGuard('Bleiben?');
    prompt.answer = true;
    expect(await confirmNavigation()).toBe(true);
    expect(requestNavigation(() => {})).toBe(true); // Folgepruefung im selben Task
    await new Promise((r) => setTimeout(r, 0));
    // Gegenprobe: unabhaengiger Wechsel nach der Task-Grenze fragt wieder
    prompt.answer = false;
    expect(await confirmNavigation()).toBe(false);
    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it('Browser-Zurueck mit Bleiben: URL sofort wiederhergestellt, Router/Main sehen das Ereignis nicht', async () => {
    unregister = registerNavigationGuard('Bleiben?');
    // Browser hat die URL schon geaendert, dann kommt popstate
    window.history.replaceState({}, '', '/quiz');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(window.location.pathname).toBe('/');
    expect(prompt).toHaveBeenCalledTimes(1);
    await answered();
    expect(later).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/');
  });

  it('Gegenprobe: ersetzte URL mit Trotzdem verlassen wird erneut angesteuert, ohne zweite Rueckfrage', async () => {
    unregister = registerNavigationGuard('Bleiben?');
    prompt.answer = true;
    window.history.replaceState({}, '', '/quiz');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(later).not.toHaveBeenCalled();
    await answered();
    expect(later).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/quiz');
    // z. B. setMenuSelection in main.jsx, ausgeloest vom selben popstate
    expect(await confirmNavigation()).toBe(true);
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it('navigateToPath auf eine eigene Route: wartet auf die Antwort, bei Bleiben bleibt die URL', async () => {
    unregister = registerNavigationGuard('Bleiben?');
    expect(navigateToPath('story')).toBe(false);
    await answered();
    expect(window.location.pathname).toBe('/');
    expect(later).not.toHaveBeenCalled();

    prompt.answer = true;
    const before = vi.fn();
    expect(navigateToPath('story', { onBeforeNavigate: before })).toBe(false);
    expect(window.location.pathname).toBe('/');
    await answered();
    expect(before).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/story');
    expect(later).toHaveBeenCalledTimes(1);
    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it('openMainView ohne Main: Ansicht nur vorgemerkt, wenn der Wechsel wirklich passiert', async () => {
    window.history.replaceState({}, '', '/story');
    setMainMounted(false);
    unregister = registerNavigationGuard('Bleiben?');
    try {
      openMainView('payments');
      await answered();
      expect(window.location.pathname).toBe('/story');
      expect(consumePendingMainView()).toBe(null);

      prompt.answer = true;
      openMainView('payments');
      await answered();
      expect(window.location.pathname).toBe('/');
      expect(consumePendingMainView()).toBe('payments');
    } finally {
      setMainMounted(false);
    }
  });

  // KS-5: Bleiben hinterlaesst keinen zusaetzlichen History-Eintrag
  it('Browser-Zurueck mit Bleiben: zurueck auf den alten Eintrag ohne neuen; zweimal Zurueck ohne Schleife', async () => {
    window.history.pushState({}, '', '/page');
    unregister = registerNavigationGuard('Bleiben?');
    const len = window.history.length;

    window.history.back();
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(window.location.pathname).toBe('/page'));
    await new Promise((r) => setTimeout(r, 20));
    expect(window.history.length).toBe(len);
    expect(later).not.toHaveBeenCalled();

    // Zweites Zurueck: wieder genau eine Rueckfrage, gleicher Stand
    window.history.back();
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(window.location.pathname).toBe('/page'));
    await new Promise((r) => setTimeout(r, 20));
    expect(window.history.length).toBe(len);
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(later).not.toHaveBeenCalled();

    // Gegenprobe: Trotzdem verlassen geht nach dem Rueckweg wirklich zurueck, Router sieht es einmal
    prompt.answer = true;
    window.history.back();
    await vi.waitFor(() => expect(window.location.pathname).toBe('/'));
    await vi.waitFor(() => expect(later).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(later).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/');
    expect(window.history.length).toBe(len);
    expect(prompt).toHaveBeenCalledTimes(3);
  });

  it('Antwort kommt erst nach dem Rueckweg: Ziel wird trotzdem erreicht', async () => {
    window.history.pushState({}, '', '/page');
    unregister = registerNavigationGuard('Bleiben?');
    let answer;
    const stop = setNavigationPrompt(() => new Promise((r) => { answer = r; }));
    try {
      window.history.back();
      await vi.waitFor(() => expect(typeof answer).toBe('function'));
      await vi.waitFor(() => expect(window.location.pathname).toBe('/page'));
      await new Promise((r) => setTimeout(r, 20));
      expect(later).not.toHaveBeenCalled();
      answer(true);
      await vi.waitFor(() => expect(window.location.pathname).toBe('/'));
      await vi.waitFor(() => expect(later).toHaveBeenCalledTimes(1));
    } finally {
      stop();
    }
  });

  it('Link mit pushState + popstate und Bleiben: Schritt rueckgaengig, Zurueck fuehrt nicht auf das Ziel', async () => {
    unregister = registerNavigationGuard('Bleiben?');
    const startIdx = window.history.state?.__skmIdx;
    expect(Number.isInteger(startIdx)).toBe(true);
    // So oeffnen Story, Quiz usw. ihre Route
    window.history.pushState({}, '', '/story');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(prompt).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(window.location.pathname).toBe('/'));
    await new Promise((r) => setTimeout(r, 20));
    // Wieder am alten Eintrag (nicht an einem neuen dahinter)
    expect(window.history.state?.__skmIdx).toBe(startIdx);
    expect(later).not.toHaveBeenCalled();

    window.history.back();
    await new Promise((r) => setTimeout(r, 30));
    expect(window.location.pathname).not.toBe('/story');
  });

  // Review C5-11 b
  it('zweites Zurueck bei offener Frage: bleibt, die erste Antwort fuehrt genau einmal auf ihr Ziel', async () => {
    window.history.pushState({}, '', '/a');
    window.history.pushState({}, '', '/page');
    unregister = registerNavigationGuard('Bleiben?');
    let answer;
    const stop = setNavigationPrompt(() => new Promise((r) => { answer = r; }));
    try {
      window.history.back();
      await vi.waitFor(() => expect(typeof answer).toBe('function'));
      await vi.waitFor(() => expect(window.location.pathname).toBe('/page'));
      await new Promise((r) => setTimeout(r, 20));
      // Zweites Zurueck, waehrend die Frage offen ist: sofort zurueckgestellt
      window.history.back();
      await new Promise((r) => setTimeout(r, 40));
      expect(window.location.pathname).toBe('/page');
      expect(later).not.toHaveBeenCalled();
      answer(true);
      await vi.waitFor(() => expect(window.location.pathname).toBe('/a'));
      await vi.waitFor(() => expect(later).toHaveBeenCalledTimes(1));
      await new Promise((r) => setTimeout(r, 40));
      expect(later).toHaveBeenCalledTimes(1);
      expect(window.location.pathname).toBe('/a');
    } finally { stop(); }
  });

  // Review C5-11 c
  it('Sprung um zwei Eintraege: Bleiben stellt zurueck, Trotzdem verlassen landet auf dem Ziel; Vor ebenso', async () => {
    window.history.pushState({}, '', '/a');
    window.history.pushState({}, '', '/b');
    window.history.pushState({}, '', '/page');
    unregister = registerNavigationGuard('Bleiben?');
    const len = window.history.length;
    window.history.go(-2);
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(window.location.pathname).toBe('/page'));
    await new Promise((r) => setTimeout(r, 30));
    expect(later).not.toHaveBeenCalled();
    expect(window.history.length).toBe(len);

    prompt.answer = true;
    window.history.go(-2);
    await vi.waitFor(() => expect(window.location.pathname).toBe('/a'));
    await vi.waitFor(() => expect(later).toHaveBeenCalledTimes(1));
    expect(window.history.length).toBe(len);

    // Vor um einen Eintrag, Bleiben
    prompt.answer = false;
    window.history.forward();
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(3));
    await vi.waitFor(() => expect(window.location.pathname).toBe('/a'));
    await new Promise((r) => setTimeout(r, 30));
    expect(later).toHaveBeenCalledTimes(1);
  });

  // Review C5-6, C5-11 d
  it('Trotzdem verlassen ohne Wirkung von history.go: Seite bleibt, Hinweis', async () => {
    window.history.pushState({}, '', '/a');
    window.history.pushState({}, '', '/page');
    unregister = registerNavigationGuard('Bleiben?');
    const notice = vi.fn();
    const stopNotice = setNavigationNotice(notice);
    let answer;
    const stop = setNavigationPrompt(() => new Promise((r) => { answer = r; }));
    try {
      window.history.back();
      await vi.waitFor(() => expect(typeof answer).toBe('function'));
      await vi.waitFor(() => expect(window.location.pathname).toBe('/page'));
      await new Promise((r) => setTimeout(r, 20));
      const goSpy = vi.spyOn(window.history, 'go').mockImplementation(() => {});
      try {
        answer(true);
        await answered();
        expect(goSpy).toHaveBeenCalledWith(-1);
      } finally { goSpy.mockRestore(); }
      await new Promise((r) => setTimeout(r, RESTORE_TIMEOUT_MS + 50));
      expect(notice).toHaveBeenCalledTimes(1);
      expect(window.location.pathname).toBe('/page');
      expect(later).not.toHaveBeenCalled();
    } finally { stop(); stopNotice(); }
  });

  it('wartendes Verlassen verfaellt, wenn statt des Rueckwegs ein anderes popstate kommt: Hinweis, kein Wechsel', async () => {
    window.history.pushState({}, '', '/a');
    window.history.pushState({}, '', '/page');
    unregister = registerNavigationGuard('Bleiben?');
    const notice = vi.fn();
    const stopNotice = setNavigationNotice(notice);
    prompt.answer = true;
    // Rueckweg des Waechters (go(+1)) bleibt aus, damit Verlassen auf ihn wartet
    const realGo = window.history.go.bind(window.history);
    const goSpy = vi.spyOn(window.history, 'go').mockImplementation((d) => { if (d < 0) realGo(d); });
    try {
      window.history.back();
      await vi.waitFor(() => expect(goSpy).toHaveBeenCalledWith(1));
      await answered();
      // Fremdes popstate eines anderen Eintrags (z. B. Aufrufer mit pushState + popstate)
      window.history.__skmRawReplace({ __skmIdx: 999 }, '', '/fremd');
      window.dispatchEvent(new PopStateEvent('popstate', { state: { __skmIdx: 999 } }));
      expect(notice).toHaveBeenCalledTimes(1);
    } finally {
      goSpy.mockRestore();
      stopNotice();
    }
    unregister();
    unregister = null;
    window.history.__skmRawReplace({ __skmIdx: 0 }, '', '/');
  });

  it('bestehender History-State bleibt beim Nummerieren erhalten', () => {
    window.history.pushState({ usr: 1, key: 'k', idx: 3 }, '', '/x');
    expect(window.history.state).toMatchObject({ usr: 1, key: 'k', idx: 3 });
    expect(Number.isInteger(window.history.state.__skmIdx)).toBe(true);
    window.history.replaceState({ a: 1 }, '', '/y');
    expect(window.history.state).toMatchObject({ a: 1 });
  });

  it('Glossar per pushState + popstate (Glossar-Link) und Schliessen per Zurueck: keine Rueckfrage', async () => {
    unregister = registerNavigationGuard('Bleiben?');
    window.history.pushState({}, '', '/glossar');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(prompt).not.toHaveBeenCalled();
    expect(later).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/glossar');

    window.history.back();
    await vi.waitFor(() => expect(window.location.pathname).toBe('/'));
    await vi.waitFor(() => expect(later).toHaveBeenCalledTimes(2));
    expect(prompt).not.toHaveBeenCalled();
    // Backup-Overlay ebenso, auch mit Anker im Glossar-Link
    expect(navigateToPath('settings/backup')).toBe(true);
    expect(navigateToPath('')).toBe(true);
    expect(navigateToPath('glossar#g-multisigCorporate')).toBe(true);
    expect(prompt).not.toHaveBeenCalled();
    // Gegenprobe: vom Overlay auf eine andere Route fragt
    expect(navigateToPath('story')).toBe(false);
    expect(prompt).toHaveBeenCalledTimes(1);
    await answered();
  });

  it('Overlays (Glossar) lassen Main gemountet: keine Rueckfrage', () => {
    unregister = registerNavigationGuard('Bleiben?');
    expect(navigateToPath('glossar')).toBe(true);
    expect(prompt).not.toHaveBeenCalled();
    // Overlay schliessen (zurueck zur Startroute von Main): ebenfalls ohne Rueckfrage
    expect(navigateToPath('')).toBe(true);
    expect(prompt).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/');
  });

  // KS-6: Links innerhalb der App fragen wie ein Menuewechsel nach
  describe('Link-Klicks', () => {
    let link;
    let reached;
    const onReach = (e) => { reached += 1; e.preventDefault(); }; // jsdom navigiert sonst

    const makeLink = (href, attrs = {}) => {
      const a = document.createElement('a');
      a.setAttribute('href', href);
      Object.entries(attrs).forEach(([k, v]) => a.setAttribute(k, v));
      const span = document.createElement('span');
      span.textContent = 'Link';
      a.appendChild(span);
      document.body.appendChild(a);
      a.addEventListener('click', onReach);
      return a;
    };
    // Klick auf ein Kind des Links (wie Text oder Icon in einem echten Link)
    const click = (a, init = {}) => {
      const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
      a.firstChild.dispatchEvent(ev);
      return ev;
    };

    beforeEach(() => { reached = 0; });
    afterEach(() => { link?.remove(); link = null; });

    it('interner Link mit Waechter: angehalten, Bleiben blockiert, Trotzdem verlassen loest ihn aus', async () => {
      unregister = registerNavigationGuard('Bleiben?');
      link = makeLink('/legal');
      const ev = click(link);
      expect(prompt.mock.calls[0][0]).toBe('Bleiben?');
      expect(ev.defaultPrevented).toBe(true);
      await answered();
      expect(reached).toBe(0);

      prompt.answer = true;
      click(link);
      expect(reached).toBe(0);
      await answered();
      expect(prompt).toHaveBeenCalledTimes(2);
      expect(reached).toBe(1);
      // Nachfolgende Pruefung im selben Ablauf (z. B. navigateToPath im onClick) fragt nicht erneut
      expect(await confirmNavigation()).toBe(true);
      expect(prompt).toHaveBeenCalledTimes(2);
    });

    // Review C5-5, C5-11 f
    it('eigene Handler an Link und Kind: null nach Bleiben, genau einmal nach Trotzdem verlassen; document-Listener ebenso', async () => {
      unregister = registerNavigationGuard('Bleiben?');
      link = makeLink('/legal');
      const onChild = vi.fn();
      const onLink = vi.fn();
      const onDoc = vi.fn();
      link.firstChild.addEventListener('click', onChild);
      link.addEventListener('click', onLink);
      document.addEventListener('click', onDoc, true);
      try {
        click(link);
        await answered();
        expect(onChild).not.toHaveBeenCalled();
        expect(onLink).not.toHaveBeenCalled();
        expect(onDoc).not.toHaveBeenCalled();
        prompt.answer = true;
        click(link);
        await answered();
        expect(onChild).toHaveBeenCalledTimes(1);
        expect(onLink).toHaveBeenCalledTimes(1);
        expect(onDoc).toHaveBeenCalledTimes(1);
        expect(reached).toBe(1);
      } finally {
        document.removeEventListener('click', onDoc, true);
      }
    });

    it('SVG-Link: href per getAttribute, wird angehalten wie ein normaler Link', async () => {
      unregister = registerNavigationGuard('Bleiben?');
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      const a = document.createElementNS('http://www.w3.org/2000/svg', 'a');
      a.setAttribute('href', '/legal');
      const shape = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      a.appendChild(shape);
      svg.appendChild(a);
      document.body.appendChild(svg);
      let hits = 0;
      a.addEventListener('click', (e) => { hits += 1; e.preventDefault(); });
      try {
        shape.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
        expect(prompt).toHaveBeenCalledTimes(1);
        await answered();
        expect(hits).toBe(0);
        prompt.answer = true;
        shape.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
        await answered();
        expect(hits).toBe(1);
      } finally { svg.remove(); }
    });

    it('Link nach der Antwort nicht mehr im Dokument: Ziel wird direkt angesteuert', async () => {
      unregister = registerNavigationGuard('Bleiben?');
      prompt.answer = true;
      link = makeLink('/legal');
      click(link);
      link.remove();
      await answered();
      expect(reached).toBe(0);
      expect(window.location.pathname).toBe('/legal');
      expect(later).toHaveBeenCalledTimes(1);
    });

    it('auch Links mit absoluter URL gleicher Origin und Query fragen nach', async () => {
      unregister = registerNavigationGuard('Bleiben?');
      link = makeLink(`${window.location.origin}/trading/pools?pool=x`);
      click(link);
      expect(prompt).toHaveBeenCalledTimes(1);
      await answered();
      expect(reached).toBe(0);
    });

    it('extern, target=_blank, Download, Strg/Cmd/Shift/Mitteltaste: keine Rueckfrage', () => {
      unregister = registerNavigationGuard('Bleiben?');
      const cases = [
        [makeLink('https://example.org/x'), {}],
        [makeLink('/legal', { target: '_blank' }), {}],
        [makeLink('/legal', { download: '' }), {}],
        [makeLink('/legal'), { ctrlKey: true }],
        [makeLink('/legal'), { metaKey: true }],
        [makeLink('/legal'), { shiftKey: true }],
        [makeLink('/legal'), { button: 1 }],
        [makeLink('mailto:a@example.org'), {}],
      ];
      cases.forEach(([a, init]) => { click(a, init); a.remove(); });
      expect(prompt).not.toHaveBeenCalled();
      expect(reached).toBe(cases.length);
    });

    it('Overlay-Link und reiner Anker: keine Rueckfrage', () => {
      unregister = registerNavigationGuard('Bleiben?');
      const a1 = makeLink('/glossar#g-multisig');
      const a2 = makeLink('#oben');
      click(a1); click(a2);
      a1.remove(); a2.remove();
      expect(prompt).not.toHaveBeenCalled();
      expect(reached).toBe(2);
    });

    it('Gegenprobe: ohne Waechter laufen Links unveraendert', () => {
      link = makeLink('/legal');
      const ev = click(link);
      expect(prompt).not.toHaveBeenCalled();
      expect(reached).toBe(1);
      expect(ev.defaultPrevented).toBe(true); // nur durch onReach
    });

    it('bestaetigter Link mit Seitenwechsel: beforeunload fragt nicht ein zweites Mal', async () => {
      unregister = registerNavigationGuard('Bleiben?');
      prompt.answer = true;
      link = makeLink('/legal');
      let prevented = null;
      link.addEventListener('click', () => { prevented = beforeUnloadPrevented(); });
      click(link);
      await answered();
      expect(prevented).toBe(false);
    });
  });

  // KS-7: Overlay auf einer anderen Route als der Startroute geoeffnet
  it('Glossar auf anderer Route geoeffnet, Schliessen per Zurueck: keine Rueckfrage', async () => {
    window.history.pushState({}, '', '/trading/assets');
    unregister = registerNavigationGuard('Bleiben?');
    window.history.pushState({}, '', '/glossar');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(prompt).not.toHaveBeenCalled();

    window.history.back();
    await vi.waitFor(() => expect(window.location.pathname).toBe('/trading/assets'));
    await vi.waitFor(() => expect(later).toHaveBeenCalledTimes(2));
    expect(prompt).not.toHaveBeenCalled();

    // Gegenprobe: vom Overlay auf eine andere Route als die Herkunft fragt weiter
    expect(navigateToPath('glossar')).toBe(true);
    expect(navigateToPath('story')).toBe(false);
    expect(prompt).toHaveBeenCalledTimes(1);
    await answered();
  });

  // Randfall 1: Anker-Sprung legt einen Eintrag ohne State an
  it('Anker-Sprung: keine Rueckfrage, Eintrag wird fortlaufend nummeriert', async () => {
    window.history.pushState({}, '', '/page');
    unregister = registerNavigationGuard('Bleiben?');
    const startIdx = window.history.state.__skmIdx;
    window.location.hash = 'abschnitt';
    await vi.waitFor(() => expect(later).toHaveBeenCalledTimes(1));
    expect(prompt).not.toHaveBeenCalled();
    expect(window.history.state?.__skmIdx).toBe(startIdx + 1);
    // Folgende Eintraege bleiben nummeriert
    window.history.pushState({}, '', '/page2');
    expect(window.history.state.__skmIdx).toBe(startIdx + 2);
  });

  it('Bleiben auf einem Eintrag ohne Nummer: keine doppelte Nummer; Trotzdem verlassen zeigt das Ziel', async () => {
    window.history.pushState({}, '', '/page');
    unregister = registerNavigationGuard('Bleiben?');
    const startIdx = window.history.state.__skmIdx;
    // Fremder State-Typ bleibt unnummeriert
    window.history.pushState('fremd', '', '/foreign');
    expect(window.history.state).toBe('fremd');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/page');
    // Frueher: neuer Eintrag mit der Nummer des alten (startIdx) -> falsche Schritte bei history.go
    expect(window.history.state?.__skmIdx).not.toBe(startIdx);
    await answered();
    expect(later).not.toHaveBeenCalled();

    prompt.answer = true;
    window.history.pushState('fremd', '', '/foreign');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(window.location.pathname).toBe('/page');
    await answered();
    expect(window.location.pathname).toBe('/foreign');
    expect(later).toHaveBeenCalledTimes(1);
    // Position unbekannt: Der Eintrag bleibt ohne Nummer. Fuer die folgenden Tests neu nummerieren.
    window.history.__skmRawReplace({ __skmIdx: 0 }, '');
  });

  // Randfall 2: history.go ohne Wirkung darf kein spaeteres popstate verschlucken
  it('Bleiben ohne Rueckweg-popstate: spaeteres Vor wird nicht verschluckt', async () => {
    window.history.pushState({}, '', '/a');
    window.history.pushState({}, '', '/page');
    unregister = registerNavigationGuard('Bleiben?');
    // Nur der Rueckweg des Waechters (go(+1)) bleibt ohne Wirkung, Browser-Zurueck nicht
    const realGo = window.history.go.bind(window.history);
    const goSpy = vi.spyOn(window.history, 'go').mockImplementation((d) => { if (d < 0) realGo(d); });
    try {
      window.history.back();
      await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
      expect(goSpy).toHaveBeenCalledWith(1);
    } finally {
      goSpy.mockRestore();
    }
    // Nutzer verlaesst die Seite (z. B. Fertig) und geht spaeter wieder vor
    unregister();
    unregister = null;
    await new Promise((r) => setTimeout(r, RESTORE_TIMEOUT_MS + 50));
    expect(window.location.pathname).toBe('/a');
    window.history.forward();
    await vi.waitFor(() => expect(window.location.pathname).toBe('/page'));
    await vi.waitFor(() => expect(later).toHaveBeenCalledTimes(1));
  });
});
