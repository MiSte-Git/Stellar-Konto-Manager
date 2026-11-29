// Testhilfe: Trustline-Asset vormerken wie im echten Ablauf. openAddTrustline merkt erst mit dem
// Wechsel vor (Main ruft before aus stm:openMenu, Review C5-3); hier steht ein Listener fuer Main.
import { openAddTrustline } from '../utils/appNavigation.js';

export function prefillTrustlineAsset(asset) {
  const asMain = (e) => { if (typeof e?.detail?.before === 'function') e.detail.before(); };
  window.addEventListener('stm:openMenu', asMain);
  try {
    openAddTrustline(asset);
  } finally {
    window.removeEventListener('stm:openMenu', asMain);
  }
}
