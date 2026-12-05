// Lage des Tooltips der Kursgrafik (PriceChart), eigene Datei wegen Fast Refresh.

/**
 * Lage des Tooltips zum Punkt bei xPct Prozent der Breite: in der linken Haelfte von links, in der rechten von rechts
 * ausgerichtet. Mit fester linker Kante ragte er am rechten Rand auf 360 px ueber die Karte (Review XD-39).
 */
export function tooltipPosition(xPct) {
  const x = Math.min(100, Math.max(0, Number(xPct) || 0));
  if (x <= 50) return { left: `${Math.max(0, x - 15)}%` };
  return { right: `${Math.max(0, 100 - x - 15)}%` };
}
