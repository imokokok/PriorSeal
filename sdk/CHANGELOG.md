# Changelog

## 0.16.3 — 2026-12-04

- Add `insightSettlement` to `buildHyperliquidOutcomeIocIntent` and export
  `hyperliquidInsightOutcomeSettlementCommitment`, allowing callers to bind an
  Insight HIP-4 settlement-check digest into an unsigned outcome IOC intent.
  The commitment covers digest bytes; it does not authenticate the source or
  prove that the settlement is correct.
- Resolve SDK package dependencies while bundling the repository's verifier
  source so `npm pack` works with SDK-only installation.

## 0.16.0 — 2026-12-04

- Add `insightSettlement` to `buildHyperliquidOutcomeIocIntent` and export
  `hyperliquidInsightOutcomeSettlementCommitment`, allowing callers to bind an
  Insight HIP-4 settlement-check digest into an unsigned outcome IOC intent.
  The commitment covers the digest bytes; it does not authenticate the source
  or prove that the settlement is correct.
