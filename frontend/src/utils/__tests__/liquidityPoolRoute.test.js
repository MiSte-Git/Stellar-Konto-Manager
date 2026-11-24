import { describe, expect, it } from 'vitest';
import {
  isLiquidityPoolDetailPath, liquidityPoolDetailPath, liquidityPoolDetailSubpath, parseLiquidityPoolDetailPath,
} from '../liquidityPoolRoute.js';
import { isLiquidityPoolsPath } from '../basePath.js';

const ID = 'a468d41d8e9b8f3c7209651608b74b7db7ac9952dcae0cdf24871d1d9c7b0088';

describe('liquidityPoolRoute', () => {
  it('baut und liest den Pfad /trading/pools/<id>', () => {
    expect(liquidityPoolDetailSubpath(ID)).toBe(`trading/pools/${ID}`);
    expect(liquidityPoolDetailPath(ID)).toBe(`/trading/pools/${ID}`);
    expect(parseLiquidityPoolDetailPath(`/trading/pools/${ID}`)).toEqual({ poolId: ID });
    expect(parseLiquidityPoolDetailPath(`/trading/pools/${ID}/`)).toEqual({ poolId: ID });
    expect(parseLiquidityPoolDetailPath(`/trading/pools/${ID.toUpperCase()}`)).toEqual({ poolId: ID });
  });

  it('meldet ungueltige IDs als invalid statt null', () => {
    expect(parseLiquidityPoolDetailPath('/trading/pools/xyz')).toEqual({ poolId: '', invalid: true });
    expect(parseLiquidityPoolDetailPath(`/trading/pools/${ID}0`)).toEqual({ poolId: '', invalid: true });
    expect(parseLiquidityPoolDetailPath('/trading/pools/%E0%A4%A')).toEqual({ poolId: '', invalid: true });
  });

  it('trennt Liste und Pool-Ansicht', () => {
    expect(parseLiquidityPoolDetailPath('/trading/pools')).toBeNull();
    expect(parseLiquidityPoolDetailPath(`/trading/pools/${ID}/x`)).toBeNull();
    expect(parseLiquidityPoolDetailPath(`/assets/${ID}`)).toBeNull();
    expect(isLiquidityPoolDetailPath(`/trading/pools/${ID}`)).toBe(true);
    expect(isLiquidityPoolsPath(`/trading/pools/${ID}`)).toBe(false);
    expect(isLiquidityPoolsPath('/trading/pools')).toBe(true);
  });
});
