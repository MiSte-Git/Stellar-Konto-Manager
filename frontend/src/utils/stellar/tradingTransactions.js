import { Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { poolIdFor, toStroops } from './liquidityPools.js';

export function buildChangeTrustTransaction({
  account,
  asset,
  limit,
  fee,
  networkPassphrase,
  timeoutSeconds = 60,
}) {
  return new TransactionBuilder(account, { fee, networkPassphrase })
    .addOperation(Operation.changeTrust({ asset, limit }))
    .setTimeout(timeoutSeconds)
    .build();
}

export function buildPathPaymentStrictSendTransaction({
  account,
  sendAsset,
  sendAmount,
  destination,
  destAsset,
  destMin,
  path = [],
  fee,
  networkPassphrase,
  timeoutSeconds = 60,
}) {
  return new TransactionBuilder(account, { fee, networkPassphrase })
    .addOperation(Operation.pathPaymentStrictSend({
      sendAsset,
      sendAmount,
      destination,
      destAsset,
      destMin,
      path,
    }))
    .setTimeout(timeoutSeconds)
    .build();
}

export function buildChangeTrustAndPathPaymentStrictSendTransaction({
  account,
  trustAsset,
  trustLimit,
  sendAsset,
  sendAmount,
  destination,
  destAsset,
  destMin,
  path = [],
  fee,
  networkPassphrase,
  timeoutSeconds = 60,
}) {
  return new TransactionBuilder(account, { fee, networkPassphrase })
    .addOperation(Operation.changeTrust({ asset: trustAsset, limit: trustLimit }))
    .addOperation(Operation.pathPaymentStrictSend({
      sendAsset,
      sendAmount,
      destination,
      destAsset,
      destMin,
      path,
    }))
    .setTimeout(timeoutSeconds)
    .build();
}

export function buildManageSellOfferTransaction({
  account,
  selling,
  buying,
  amount,
  price,
  offerId = '0',
  fee,
  networkPassphrase,
  timeoutSeconds = 60,
}) {
  return new TransactionBuilder(account, { fee, networkPassphrase })
    .addOperation(Operation.manageSellOffer({
      selling,
      buying,
      amount,
      price,
      offerId: String(offerId || '0'),
    }))
    .setTimeout(timeoutSeconds)
    .build();
}

/**
 * Liquidity-Pool-Einzahlung als eine atomare Transaktion:
 * changeTrust je fehlendes Asset (nie fuer XLM und nie fuer ein Asset, dessen
 * Issuer das Konto selbst ist), changeTrust(poolAsset) falls noetig, dann
 * liquidityPoolDeposit. Betraege als Dezimal-Strings, Preise als
 * { n, d } (siehe quoteDeposit).
 */
export function buildLiquidityDepositTransaction({
  account,
  missingTrustAssets = [],
  poolAsset,
  needPoolTrust,
  liquidityPoolId,
  maxAmountA,
  maxAmountB,
  minPrice,
  maxPrice,
  fee,
  networkPassphrase,
  timeoutSeconds = 60,
}) {
  const builder = new TransactionBuilder(account, { fee, networkPassphrase });
  const accountId = account.accountId();
  (Array.isArray(missingTrustAssets) ? missingTrustAssets : []).forEach((asset) => {
    if (!asset || asset.isNative()) throw new Error('submitTransaction.failed:liquidity.invalidInput');
    if (asset.getIssuer() === accountId) return;
    builder.addOperation(Operation.changeTrust({ asset }));
  });
  if (needPoolTrust) {
    if (!poolAsset) throw new Error('submitTransaction.failed:liquidity.invalidInput');
    builder.addOperation(Operation.changeTrust({ asset: poolAsset }));
  }
  builder.addOperation(Operation.liquidityPoolDeposit({
    liquidityPoolId,
    maxAmountA,
    maxAmountB,
    minPrice,
    maxPrice,
  }));
  return builder.setTimeout(timeoutSeconds).build();
}

/**
 * Liquidity-Pool-Abhebung: liquidityPoolWithdraw, optional danach
 * changeTrust(poolAsset, limit 0). Das Entfernen ist nur zulaessig, wenn amount
 * dem gesamten Share-Bestand des Kontos (account.balances) entspricht; sonst
 * wuerde die Transaktion ohnehin scheitern (Pool-Trustline mit Restbestand).
 */
export function buildLiquidityWithdrawTransaction({
  account,
  liquidityPoolId,
  amount,
  minAmountA,
  minAmountB,
  removePoolTrust = false,
  poolAsset,
  fee,
  networkPassphrase,
  timeoutSeconds = 60,
}) {
  if (removePoolTrust) {
    const line = (account?.balances || []).find(
      (b) => b.asset_type === 'liquidity_pool_shares' && b.liquidity_pool_id === liquidityPoolId
    );
    if (!line || !poolAsset || toStroops(line.balance) !== toStroops(amount)) {
      throw new Error('submitTransaction.failed:liquidity.removeTrustPartial');
    }
  }
  const builder = new TransactionBuilder(account, { fee, networkPassphrase })
    .addOperation(Operation.liquidityPoolWithdraw({ liquidityPoolId, amount, minAmountA, minAmountB }));
  if (removePoolTrust) builder.addOperation(Operation.changeTrust({ asset: poolAsset, limit: '0' }));
  return builder.setTimeout(timeoutSeconds).build();
}

/**
 * Pool-Share-Trustline entfernen (LP Stufe 3): genau eine Operation changeTrust(poolAsset, limit 0).
 * Nur zulaessig, wenn das Konto diese Trustline hat, ihr Bestand genau 0 ist und poolAsset zu
 * liquidityPoolId gehoert; sonst wirft der Builder, bevor etwas signiert wird (Shares oder ein
 * anderer Pool wuerden die Transaktion ohnehin scheitern lassen bzw. das Falsche entfernen).
 */
export function buildRemovePoolTrustlineTransaction({
  account,
  liquidityPoolId,
  poolAsset,
  fee,
  networkPassphrase,
  timeoutSeconds = 60,
}) {
  const line = (account?.balances || []).find(
    (b) => b.asset_type === 'liquidity_pool_shares' && b.liquidity_pool_id === liquidityPoolId
  );
  if (!line) throw new Error('submitTransaction.failed:liquidity.removeTrustMissing');
  if (toStroops(line.balance) !== 0n) throw new Error('submitTransaction.failed:liquidity.removeTrustHasShares');
  const params = poolAsset?.getLiquidityPoolParameters?.();
  if (!params || poolIdFor(params.assetA, params.assetB) !== liquidityPoolId) {
    throw new Error('liquidityPools.poolIdMismatch');
  }
  return new TransactionBuilder(account, { fee, networkPassphrase })
    .addOperation(Operation.changeTrust({ asset: poolAsset, limit: '0' }))
    .setTimeout(timeoutSeconds)
    .build();
}
