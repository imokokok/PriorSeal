# PriorSeal Agent SDK

The TypeScript SDK helps an Agent integration prepare one bounded authorization, collect a principal-controlled signature, record acceptance, submit through the integrator-owned executor, observe the resulting EVM or Solana transaction, and verify the resulting receipt.

## Supported action profiles

- EVM transfers.
- Exact EVM calls, bound to chain, executor, nonce, target, calldata hash, and native value.
- Full compiled Solana transactions, including v0 messages with resolved address-table inputs.

PriorSeal does not hold the principal's key, sign or broadcast the subject transaction, or interpret arbitrary contract semantics. An Agent service payment is separate from authorization over the subject transaction.

The primary package exports the client, supported intent builders, Agent proposal commitments, execution observation, and receipt verification helpers. The `priorseal-sdk/verifier` entry point supports local receipt and verification-bundle checks with independently selected issuer trust. It does not include Hyperliquid action builders, ERC-4337/Safe/EIP-7702 authorizers, Agent identity/reputation evaluation, wallet-guard state machines, or Evidence Passport packaging.

Historical receipts can still be verified. That read-only compatibility does not enable new authorization or observation for retired profiles.

## Build

```sh
npm install
npm run build
```
