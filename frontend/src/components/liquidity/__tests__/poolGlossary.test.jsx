// LP Stufe 4: Erklaerung fuer Laien (PoolExplainer), Glossar Pool Shares, Info-Icons an Pool Shares.
// Review ST4: Fee-Fallback, nachgerechnetes Beispiel, kein Renditeversprechen, Glossar-Modus aus dem Dialograhmen,
// Icon-Name und Trefferflaeche, MainMenu-Gegenprobe, Fallback in einer anderen Sprache.
// Tastatur: details/summary oeffnet der Browser nativ mit Enter/Leertaste; jsdom bildet das nicht nach, daher kein Test.
import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { LiquidityPoolFeeV18 } from '@stellar/stellar-sdk';
import i18n from '../../../i18n.js';
import deGlossary from '../../../locales/de/glossary.json';
import deLiquidity from '../../../locales/de/liquidity.json';
import PoolExplainer from '../PoolExplainer.jsx';
import { GLOSSARY_TERMS, SECTIONS, explainerFeeBps } from '../poolExplainerData.js';
import GlossaryInfoIcon from '../../GlossaryInfoIcon.jsx';
import MainMenu from '../../MainMenu.jsx';
import LiquidityDialogShell, { FactList, FactRow } from '../LiquidityDialogShell.jsx';
import { getGroupedGlossarySlugs } from '../../../utils/glossary.ts';

const navigateToPath = vi.hoisted(() => vi.fn());
vi.mock('../../../utils/appNavigation.js', () => ({ navigateToPath }));

const wrap = (ui) => render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
const de1 = (n) => new Intl.NumberFormat('de', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n);

beforeEach(async () => {
  navigateToPath.mockReset();
  await i18n.changeLanguage('de');
});

describe('PoolExplainer', () => {
  it('Kurztext sichtbar, Details zugeklappt und per Klick aufklappbar, Bereich benannt', () => {
    wrap(<PoolExplainer />);
    const box = screen.getByTestId('pool-explainer');
    expect(box).toHaveAttribute('aria-label', 'So funktioniert ein Liquidity Pool');
    expect(box).toHaveTextContent('Pool Shares');
    expect(box).toHaveTextContent('0,30 %');
    const details = box.querySelector('details');
    expect(details.open).toBe(false);
    fireEvent.click(within(box).getByText('So funktioniert ein Liquidity Pool'));
    expect(details.open).toBe(true);
    const titles = [...details.querySelectorAll('dt')].map((el) => el.textContent);
    expect(titles).toEqual(['Einzahlen', 'Pool Shares', 'Gebühren', 'Impermanenter Verlust', 'Kursrisiko', 'Abheben und Reserve']);
    expect(details).toHaveTextContent('derzeit 1 XLM');
    expect(details).toHaveTextContent('besondere Trustline');
  });

  it('Gebuehr: nur ganze Zahl 1 bis 10000 bps, sonst Protokollwert (ST4-2)', () => {
    for (const bad of [null, '', 0, -5, undefined, 'abc', 30.5, '30', 10001, NaN, []]) {
      expect(explainerFeeBps(bad)).toBe(LiquidityPoolFeeV18);
    }
    expect(explainerFeeBps(100)).toBe(100);
    expect(explainerFeeBps(1)).toBe(1);
    const { unmount } = wrap(<PoolExplainer feeBps={100} />);
    expect(screen.getByTestId('pool-explainer')).toHaveTextContent('1,00 %');
    unmount();
    for (const bad of [null, '', 0]) {
      const r = wrap(<PoolExplainer feeBps={bad} />);
      expect(screen.getByTestId('pool-explainer')).toHaveTextContent('0,30 %');
      expect(screen.getByTestId('pool-explainer')).not.toHaveTextContent('0,00 %');
      r.unmount();
    }
  });

  it('Beispiel Impermanent Loss nachgerechnet (x * y = k), Prozent auf das Behalten bezogen (ST4-1)', () => {
    const xlm = 100;
    const usdc = 10;
    const newPrice = 0.2;
    const k = xlm * usdc;
    const x = Math.sqrt(k / newPrice);
    const y = x * newPrice;
    const pool = x * newPrice + y;
    const hold = xlm * newPrice + usdc;
    const lossPct = ((hold - pool) / hold) * 100;
    const explainer = deLiquidity.explainer.impermanentLoss.text;
    expect(explainer).toContain(`rund ${de1(x)} XLM und ${de1(y)} USDC, zusammen rund ${de1(pool)} USDC`);
    expect(explainer).toContain(`wären es ${hold} USDC`);
    expect(explainer).toContain(`rund ${de1(hold - pool)} USDC oder ${de1(lossPct)} % weniger wert`);
    expect(explainer).not.toMatch(/% mehr/);
    const glossary = deGlossary.impermanentLoss.desc;
    expect(glossary).toContain(`rund ${de1(x)} XLM und ${de1(y)} USDC, zusammen rund ${de1(pool)} USDC`);
    expect(glossary).toContain(`rund ${de1(hold - pool)} USDC (${de1(lossPct)} %)`);
  });

  it('kein Renditeversprechen in Erklaerung, Intro und LP-Glossar', () => {
    const texts = [
      deLiquidity.page.intro,
      deLiquidity.explainer.teaser,
      ...SECTIONS.map((key) => deLiquidity.explainer[key].text),
      ...['liquidityPool', 'poolShares', 'impermanentLoss', 'liquidityToken'].flatMap((key) => [deGlossary[key].short, deGlossary[key].desc]),
    ];
    for (const text of texts) {
      expect(text).not.toMatch(/garantier|Rendite|verdien|sicher(e|er|es)? (Gewinn|Ertrag)|bekommst anteilig/i);
      const withoutDenial = text.replace(/Einen festen Zins gibt es nicht\./g, '');
      expect(withoutDenial).not.toMatch(/Zins/);
    }
  });

  it('Glossar-Links: existierende Eintraege mit Anzeigetitel, Navigation in der App', () => {
    for (const term of GLOSSARY_TERMS) expect(deGlossary[term]?.title).toBeTruthy();
    wrap(<PoolExplainer />);
    const link = screen.getByRole('link', { name: 'Pool Shares' });
    expect(link.getAttribute('href')).toMatch(/glossar#g-poolShares$/);
    expect(screen.getByRole('link', { name: 'Impermanenter Verlust (Impermanent Loss)' }).getAttribute('href')).toMatch(/#g-impermanentLoss$/);
    expect(screen.getByRole('link', { name: 'Liquiditätspool (Liquidity Pool)' }).getAttribute('href')).toMatch(/#g-liquidityPool$/);
    expect(screen.getByRole('link', { name: 'Trustline' }).getAttribute('href')).toMatch(/#g-trustline$/);
    fireEvent.click(link);
    expect(navigateToPath).toHaveBeenCalledWith('glossar#g-poolShares');
    navigateToPath.mockReset();
    fireEvent.click(link, { ctrlKey: true });
    expect(navigateToPath).not.toHaveBeenCalled();
  });

  it('andere Sprache: keine rohen Schluessel, Fallback auf Deutsch', async () => {
    await i18n.changeLanguage('en');
    wrap(<PoolExplainer />);
    const box = screen.getByTestId('pool-explainer');
    expect(box.textContent).not.toMatch(/explainer\.|liquidity:|glossary:/);
    expect(box.textContent.length).toBeGreaterThan(100);
    expect(screen.getByRole('link', { name: /Pool Shares/ })).toBeInTheDocument();
  });
});

describe('GlossaryInfoIcon', () => {
  it('Standard: normaler Link, Name Glossar plus Begriff, Kurztext als title', () => {
    wrap(<GlossaryInfoIcon term="poolShares" />);
    const icon = screen.getByTestId('glossary-icon-poolShares');
    expect(icon.getAttribute('href')).toMatch(/glossar#g-poolShares$/);
    expect(icon).not.toHaveAttribute('target');
    expect(icon).not.toHaveAttribute('rel');
    expect(icon).toHaveAttribute('aria-label', 'Glossar: Pool Shares');
    expect(icon).toHaveAttribute('title', deGlossary.poolShares.short);
    expect(icon.textContent).toBe('');
    fireEvent.click(icon);
    expect(navigateToPath).not.toHaveBeenCalled();
  });

  it('inApp: Linksklick navigiert in der App, Strg-Klick nicht, kein target/rel', () => {
    wrap(<GlossaryInfoIcon term="poolShares" mode="inApp" variant="light" />);
    const icon = screen.getByTestId('glossary-icon-poolShares');
    expect(icon).not.toHaveAttribute('target');
    expect(icon).not.toHaveAttribute('rel');
    fireEvent.click(icon, { ctrlKey: true });
    expect(navigateToPath).not.toHaveBeenCalled();
    fireEvent.click(icon);
    expect(navigateToPath).toHaveBeenCalledWith('glossar#g-poolShares');
  });

  it('newTab: neuer Tab mit rel noopener, Hinweis im Label, keine App-Navigation', () => {
    wrap(<GlossaryInfoIcon term="poolShares" mode="newTab" />);
    const icon = screen.getByTestId('glossary-icon-poolShares');
    expect(icon).toHaveAttribute('target', '_blank');
    expect(icon.getAttribute('rel')).toContain('noopener');
    expect(icon).toHaveAttribute('aria-label', 'Glossar: Pool Shares (öffnet in neuem Tab)');
    fireEvent.click(icon);
    expect(navigateToPath).not.toHaveBeenCalled();
  });

  it('light vergroessert die Trefferflaeche, dark (Menue) nicht', () => {
    const { unmount } = wrap(<GlossaryInfoIcon term="poolShares" variant="light" />);
    expect(screen.getByTestId('glossary-icon-poolShares').className).toMatch(/(^| )relative( |$)/);
    expect(screen.getByTestId('glossary-icon-poolShares').className).toContain('after:-inset-1');
    unmount();
    wrap(<GlossaryInfoIcon term="poolShares" />);
    expect(screen.getByTestId('glossary-icon-poolShares').className).not.toMatch(/(^| )relative( |$)/);
  });

  it('MainMenu: Icon bleibt dunkel und absolut positioniert, normaler Link, i nur per CSS', () => {
    wrap(<MainMenu onSelect={() => {}} />);
    const icon = screen.getByTestId('glossary-icon-tokenTrading');
    expect(icon.className).toContain('absolute');
    expect(icon.className).toContain('bg-black/40');
    expect(icon.className).not.toMatch(/(^| )relative( |$)/);
    expect(icon).not.toHaveAttribute('target');
    expect(icon.textContent).toBe('');
    expect(icon.getAttribute('aria-label')).toMatch(/^Glossar: /);
  });
});

describe('Info-Icons an Faktenzeilen', () => {
  it('ausserhalb des Dialograhmens navigiert die Zeile in der App, Textinhalt bleibt Label plus Wert', () => {
    wrap(<FactList rows={[['Pool Shares', '5', { glossary: 'poolShares' }], ['Gebühr', '0,00001 XLM']]} />);
    const icons = screen.getAllByTestId('glossary-icon-poolShares');
    expect(icons).toHaveLength(1);
    expect(icons[0]).not.toHaveAttribute('target');
    expect(icons[0].textContent).toBe('');
    expect(screen.getByText('Pool Shares').closest('div')).toHaveTextContent(/^Pool Shares5$/);
    fireEvent.click(icons[0]);
    expect(navigateToPath).toHaveBeenCalledWith('glossar#g-poolShares');
  });

  it('im LiquidityDialogShell oeffnen FactList und FactRow einen neuen Tab (ST4-10)', () => {
    wrap(
      <LiquidityDialogShell title="Test" onClose={() => {}}>
        <FactList rows={[['Pool Shares', '5', { glossary: 'poolShares' }]]} />
        <dl><FactRow label="Total" value="9" glossaryTerm="liquidityPool" /></dl>
      </LiquidityDialogShell>,
    );
    expect(screen.getByTestId('glossary-icon-poolShares')).toHaveAttribute('target', '_blank');
    const row = screen.getByTestId('glossary-icon-liquidityPool');
    expect(row).toHaveAttribute('target', '_blank');
    fireEvent.click(row);
    expect(navigateToPath).not.toHaveBeenCalled();
  });

  it('glossaryMode ueberschreibt den Kontext ausdruecklich', () => {
    wrap(<dl><FactRow label="Pool Shares" value="5" glossaryTerm="poolShares" glossaryMode="newTab" /></dl>);
    expect(screen.getByTestId('glossary-icon-poolShares')).toHaveAttribute('target', '_blank');
  });
});

describe('Glossar-Eintraege LP', () => {
  it('poolShares ist gruppiert und vollstaendig, alle gruppierten Eintraege haben einen deutschen Titel', () => {
    const groups = getGroupedGlossarySlugs();
    const market = groups.find((g) => g.id === 'marketsTrading');
    expect(market.slugs).toContain('poolShares');
    for (const field of ['title', 'original', 'short', 'desc']) expect(deGlossary.poolShares[field]).toBeTruthy();
    const missing = groups.flatMap((g) => g.slugs).filter((slug) => !deGlossary[slug]?.title);
    expect(missing).toEqual([]);
  });

  it('impermanentLoss nicht temporaer, endgueltig genannt; Begriffe einheitlich (Plural Token)', () => {
    expect(deGlossary.impermanentLoss.short).not.toMatch(/temporär/i);
    expect(deGlossary.impermanentLoss.desc).toContain('endgültig');
    expect(deGlossary.liquidityPool.desc).toContain('0,30 %');
    expect(deGlossary.liquidityToken.desc).toContain('Pool Shares');
    expect(deGlossary.poolShares.desc).toContain('derzeit 1 XLM');
    for (const key of ['liquidityPool', 'poolShares', 'impermanentLoss', 'liquidityToken']) {
      expect(`${deGlossary[key].short} ${deGlossary[key].desc}`).not.toMatch(/Tokens/);
    }
  });
});
