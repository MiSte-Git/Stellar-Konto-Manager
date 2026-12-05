// Lage des Hinweisfelds am Signierstatus (SigningStatus.jsx), eigene Datei wegen Fast Refresh.

export const HINT_WIDTH = 256;
export const HINT_MARGIN = 8;

/**
 * Feste Lage unter dem Chip: rechtsbuendig zum Chip, aber nie ueber den Rand des Fensters (Review XD-38, E2E 360 px).
 * @param {{ left: number, right: number, bottom: number }} rect Rechteck des Chips
 * @param {number} viewportWidth
 */
export function hintPosition(rect, viewportWidth) {
  const vw = Math.max(0, Number(viewportWidth) || 0);
  const width = Math.max(0, Math.min(HINT_WIDTH, vw - 2 * HINT_MARGIN));
  const maxLeft = Math.max(HINT_MARGIN, vw - HINT_MARGIN - width);
  const left = Math.min(maxLeft, Math.max(HINT_MARGIN, rect.right - width));
  return { top: `${Math.round(rect.bottom + 4)}px`, left: `${Math.round(left)}px`, width: `${Math.round(width)}px` };
}
