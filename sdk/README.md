# PriorSeal SDK

TypeScript helpers for building explicit authorization intents and verifying
execution evidence. Install the published package with:

```sh
npm install priorseal-sdk
```

## Hyperliquid HIP-3 and HIP-4

The SDK builds unsigned IOC intents for Hyperliquid. It does not hold exchange
credentials, sign exchange actions, or submit orders.

- HIP-3 perpetual intents bind the selected DEX and market indexes and may
  include an Insight assessment digest.
- HIP-4 outcome intents bind the outcome, side, network, and IOC fields. They
  may include an Insight assessment digest and a separate settlement-check
  digest via `insightSettlement`.
- `hyperliquidInsightOutcomeSettlementCommitment` validates and formats the
  settlement digest commitment. A digest binds bytes to the intent; it does not
  authenticate Insight, the venue response, or settlement truth.

See the [Hyperliquid integration guide](https://github.com/imokokok/PriorSeal/blob/main/docs/integrations/hyperliquid.md)
for the complete flow and trust boundaries.
