# PriorSeal SDK

TypeScript helpers for building explicit authorization intents and verifying
execution evidence. Install the published package with:

```sh
npm install priorseal-sdk
```

## Hyperliquid spot and perpetual orders

The SDK builds unsigned IOC intents for Hyperliquid. It does not hold exchange
credentials, sign exchange actions, or submit orders.

- Spot and perpetual intents bind the account, market, price, size, IOC window,
  and client order id. HIP-3 perpetual intents also bind the selected DEX and
  market indexes.
- The SDK prepares the authorization and verifies observed order and fill
  evidence. The integrator retains exchange credentials, submits the order,
  and enforces any external policy or evidence checks.

See the [Hyperliquid integration guide](https://github.com/imokokok/PriorSeal/blob/main/docs/integrations/hyperliquid.md)
for the complete flow and trust boundaries.
