// Review SFY-11: Seiten lesen das Netz nicht selbst aus localStorage mit eigener Auslegung, sondern ueber
// readStoredNetworkId (gleiche Normalisierung wie Kopf, Zahlung senden und Key-Speicher).
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

const pages = ['BalancePage.jsx', 'MuxedAccountsPage.jsx', 'ReceivePage.jsx', 'WalletHome.jsx', 'SendPaymentPage.jsx'];

describe('Netz lesen in den Seiten (SFY-11)', () => {
  it.each(pages)('%s vergleicht SKM_NETWORK nicht selbst', (file) => {
    const src = readFileSync(resolve(here, '../../pages', file), 'utf8');
    expect(src).not.toMatch(/getItem\(\s*['"]SKM_NETWORK['"]\s*\)\s*(===|\|\|)/);
    expect(src).toMatch(/readStoredNetworkId/);
  });
});
