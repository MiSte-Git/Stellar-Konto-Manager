// LP Stufe 4: Erklaerung fuer Laien (PoolExplainer), Glossar Pool Shares, Info-Icons an Pool Shares.
import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../../i18n.js';
import deGlossary from '../../../locales/de/glossary.json';
import PoolExplainer from '../PoolExplainer.jsx';
import GlossaryInfoIcon from '../../GlossaryInfoIcon.jsx';
import { FactList, FactRow } from '../LiquidityDialogShell.jsx';
import { getGroupedGlossarySlugs } from '../../../utils/glossary.ts';

const navigateToPath = vi.hoisted(() => vi.fn());
vi.mock('../../../utils/appNavigation.js', () => ({ navigateToPath }));

const wrap = (ui) => render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);

beforeEach(async () => {
  navigateToPath.mockReset();
  await i18n.changeLanguage('de');
});

describe('PoolExplainer', () => {
  it('Kurztext sichtbar, Details zugeklappt und per Klick aufklappbar', () => {
    wrap(<PoolExplainer />);
    const box = screen.getByTestId('pool-explainer');
    expect(box).toHaveTextContent('Pool Shares');
    expect(box).toHaveTextContent('0,30 %');
    const details = box.querySelector('details');
    expect(details.open).toBe(false);
    fireEvent.click(within(box).getByText('So funktioniert ein Liquidity Pool'));
    expect(details.open).toBe(true);
    const titles = [...details.querySelectorAll('dt')].map((el) => el.textContent);
    expect(titles).toEqual(['Einzahlen', 'Pool Shares', 'Gebühren', 'Impermanenter Verlust', 'Kursrisiko', 'Abheben und Reserve']);
    expect(details).toHaveTextContent('rund 70,7 XLM und 14,1 USDC');
    expect(details).toHaveTextContent('1 XLM Reserve');
  });

  it('Gebuehr aus dem Pool, ungueltig faellt auf den Protokollwert zurueck', () => {
    const { unmount } = wrap(<PoolExplainer feeBps={100} />);
    expect(screen.getByTestId('pool-explainer')).toHaveTextContent('1,00 %');
    unmount();
    wrap(<PoolExplainer feeBps="abc" />);
    expect(screen.getByTestId('pool-explainer')).toHaveTextContent('0,30 %');
  });

  it('Glossar-Links zeigen auf die Eintraege und navigieren in der App', () => {
    wrap(<PoolExplainer />);
    const link = screen.getByRole('link', { name: 'Pool Shares' });
    expect(link.getAttribute('href')).toMatch(/glossar#g-poolShares$/);
    expect(screen.getByRole('link', { name: 'Impermanenter Verlust' }).getAttribute('href')).toMatch(/#g-impermanentLoss$/);
    expect(screen.getByRole('link', { name: 'Liquiditätspool' }).getAttribute('href')).toMatch(/#g-liquidityPool$/);
    fireEvent.click(link);
    expect(navigateToPath).toHaveBeenCalledWith('glossar#g-poolShares');
    navigateToPath.mockReset();
    fireEvent.click(link, { ctrlKey: true });
    expect(navigateToPath).not.toHaveBeenCalled();
  });
});

describe('GlossaryInfoIcon', () => {
  it('Standard: normaler Link ohne App-Navigation und ohne neuen Tab', () => {
    wrap(<GlossaryInfoIcon term="poolShares" />);
    const icon = screen.getByTestId('glossary-icon-poolShares');
    expect(icon.getAttribute('href')).toMatch(/glossar#g-poolShares$/);
    expect(icon).not.toHaveAttribute('target');
    expect(icon).toHaveAttribute('aria-label', deGlossary.poolShares.short);
    fireEvent.click(icon);
    expect(navigateToPath).not.toHaveBeenCalled();
  });

  it('inApp: Linksklick navigiert in der App, Strg-Klick nicht', () => {
    wrap(<GlossaryInfoIcon term="poolShares" mode="inApp" variant="light" />);
    const icon = screen.getByTestId('glossary-icon-poolShares');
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
    expect(icon.getAttribute('aria-label')).toContain('neuem Tab');
    fireEvent.click(icon);
    expect(navigateToPath).not.toHaveBeenCalled();
  });
});

describe('Info-Icons an Faktenzeilen', () => {
  it('FactList (Dialoge) oeffnet den Glossar-Eintrag in neuem Tab, Zeilen ohne glossary ohne Icon', () => {
    wrap(<FactList rows={[['Pool Shares', '5', { glossary: 'poolShares' }], ['Gebühr', '0,00001 XLM']]} />);
    const icons = screen.getAllByTestId('glossary-icon-poolShares');
    expect(icons).toHaveLength(1);
    expect(icons[0]).toHaveAttribute('target', '_blank');
    // Das i kommt aus CSS: der Textinhalt der Zeile bleibt Label plus Wert.
    expect(icons[0].textContent).toBe('');
    expect(screen.getByText('Pool Shares').closest('div')).toHaveTextContent(/^Pool Shares5$/);
  });

  it('FactRow (Seiten) navigiert in der App', () => {
    wrap(<dl><FactRow label="Pool Shares" value="5" glossaryTerm="poolShares" /></dl>);
    const icon = screen.getByTestId('glossary-icon-poolShares');
    expect(icon).not.toHaveAttribute('target');
    fireEvent.click(icon);
    expect(navigateToPath).toHaveBeenCalledWith('glossar#g-poolShares');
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

  it('impermanentLoss nicht mehr als temporaer beschrieben, Beispiel und Endgueltigkeit genannt', () => {
    expect(deGlossary.impermanentLoss.short).not.toMatch(/temporär/i);
    expect(deGlossary.impermanentLoss.desc).toContain('5,7 %');
    expect(deGlossary.impermanentLoss.desc).toContain('endgültig');
    expect(deGlossary.liquidityPool.desc).toContain('0,30 %');
    expect(deGlossary.liquidityToken.desc).toContain('Pool Shares');
  });
});
