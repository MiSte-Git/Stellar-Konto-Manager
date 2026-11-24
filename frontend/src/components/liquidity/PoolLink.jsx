import React from 'react';
import { navigateToPath } from '../../utils/appNavigation.js';
import { liquidityPoolDetailPath, liquidityPoolDetailSubpath } from '../../utils/liquidityPoolRoute.js';

/** Link zur Pool-Ansicht /trading/pools/<id>, in der App per navigateToPath (mit Navigationswaechter). */
export default function PoolLink({ poolId, children, className = 'text-blue-700 underline hover:no-underline dark:text-blue-300' }) {
  return (
    <a
      href={liquidityPoolDetailPath(poolId)}
      onClick={(e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigateToPath(liquidityPoolDetailSubpath(poolId));
      }}
      className={className}
    >
      {children}
    </a>
  );
}
