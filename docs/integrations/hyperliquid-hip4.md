# HyperCore perpetual and outcome authorization profiles

PriorSeal supports three cloid-bound IOC profiles: the existing HyperCore spot profile, a mainnet perp profile that records the exact perp coin and optional HIP-3 DEX identity, and a HIP-4 outcome profile for mainnet or testnet. HIP-4 remains testnet by default for backwards compatibility; callers must choose `network: 'mainnet'` explicitly. Each intent commits to one account, asset id, side, limit price, size, cloid, expiry, and network. HIP-3's DEX and qualified coin are included in the signed intent so observation cannot silently switch DEXes.

The SDK helpers build the intent and serialize the exact unsigned `order` action for the caller's wallet. They do not sign, submit, custody credentials, or set leverage. The caller signs with its own Hyperliquid wallet flow, submits directly to Hyperliquid, then sends the cloid to PriorSeal's existing execution observation endpoint.

PriorSeal observes `orderStatus` and paginated `userFillsByTime` records from the Info API selected by the signed network reference, checks the returned market/side/price/size/cloid against the authorization, and stores request/response hashes plus fill completeness. This is API-sourced execution evidence; it is not an independent HyperCore consensus proof or HIP-3 oracle review.

The official Info and HIP-4 overview pages document mainnet outcomes and spot-like outcome trading. The separate HIP-4 deployer-actions page remains testnet-only; PriorSeal does not deploy or settle outcomes. PriorSeal verifies the order and fills on the intent's selected network; it does not verify market wording, template correctness, or settlement correctness.

An Insight HIP-3 or HIP-4 result can be bound into the same intent through `insightAssessment`. The caller supplies the digest of its canonical assessment payload; PriorSeal includes that digest in the signed intent under a product-specific namespace. This commits the authorization to those assessment bytes but does not authenticate who produced the bytes or independently rerun Insight's assessment.

## SDK outline

```ts
const intent = buildHyperliquidOutcomeIocIntent({
  intentId: 'prediction-001',
  account,
  amount: '1',
  outcomeId: 123,
  side: 0,
  network: 'mainnet',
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

To bind the Insight result, provide `insightAssessment: { algorithm: 'keccak256', digest: '0x<64 hex digits>' }`. HIP-3 perp intents use the corresponding HIP-3 assessment namespace. Keep the assessment itself in the user's evidence archive; only its digest is copied into the signed intent.

The mainnet perp helper takes `coin` and, for a HIP-3 asset, the matching `dex`, `dexIndex`, and `marketIndex` from the reviewed Hyperliquid Info metadata. PriorSeal checks `assetId = 100000 + dexIndex * 10000 + marketIndex` and signs all of those values with the intent. The user must first review the DEX-specific oracle and contract specification in Insight; correct identity binding does not establish oracle quality or event-market suitability.

Official references: [HIP-3](https://hyperliquid.gitbook.io/hyperliquid-docs/hyperliquid-improvement-proposals-hips/hip-3-builder-deployed-perpetuals), [HIP-4](https://hyperliquid.gitbook.io/hyperliquid-docs/hyperliquid-improvement-proposals-hips/hip-4-outcome-markets), [outcome Info API](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/spot), [HIP-4 deployer actions](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/hip-4-deployer-actions), and [asset ids](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/asset-ids).
