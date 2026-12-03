# HyperCore perpetual and outcome authorization profiles

PriorSeal now supports three cloid-bound IOC profiles: the existing HyperCore spot profile, a mainnet perp profile that records the exact perp coin and optional HIP-3 DEX identity, and a HIP-4 outcome profile for testnet. Each intent commits to one account, asset id, side, limit price, size, cloid, expiry, and profile/network. HIP-3's DEX and qualified coin are included in the signed intent so observation cannot silently switch DEXes.

The SDK helpers build the intent and serialize the exact unsigned `order` action for the caller's wallet. They do not sign, submit, custody credentials, or set leverage. The caller signs with its own Hyperliquid wallet flow, submits directly to Hyperliquid, then sends the cloid to PriorSeal's existing execution observation endpoint.

PriorSeal observes `orderStatus` and paginated `userFillsByTime` records from Hyperliquid Info API, checks the returned market/side/price/size/cloid against the authorization, and stores request/response hashes plus fill completeness. This is API-sourced execution evidence; it is not an independent HyperCore consensus proof or HIP-3 oracle review.

HIP-4 uses `hyperliquid:testnet` and `https://api.hyperliquid-testnet.xyz/info` because the current official API reference documents `outcomeMeta` as testnet-only. Do not use this profile to represent a mainnet prediction-market transaction. PriorSeal verifies the order and fills; it does not verify event semantics or settlement correctness.

## SDK outline

```ts
const intent = buildHyperliquidOutcomeIocIntent({
  intentId: 'prediction-001',
  account,
  amount: '1',
  outcomeId: 123,
  side: 0,
  isBuy: true,
  limitPrice: '0.40',
  size: '2',
  clientOrderId,
  nonce,
  expiresAfter,
  validUntil,
})

const unsignedAction = buildHyperliquidIocSubmission(intent)
// The user's wallet signs and submits unsignedAction.action.
```

The mainnet perp helper takes `coin` and, for a HIP-3 asset, the matching `dex`, `dexIndex`, and `marketIndex` from the reviewed Hyperliquid Info metadata. PriorSeal checks `assetId = 100000 + dexIndex * 10000 + marketIndex` and signs all of those values with the intent. The user must first review the DEX-specific oracle and contract specification in Insight; correct identity binding does not establish oracle quality or event-market suitability.

Official references: [HIP-3](https://hyperliquid.gitbook.io/hyperliquid-docs/hyperliquid-improvement-proposals-hips/hip-3-builder-deployed-perpetuals), [HIP-4](https://hyperliquid.gitbook.io/hyperliquid-docs/hyperliquid-improvement-proposals-hips/hip-4-outcome-markets), and [asset ids](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/asset-ids).
