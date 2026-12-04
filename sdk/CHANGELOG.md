# Changelog

## 0.16.1 — 2026-12-04

- Re-release the HIP-4 settlement commitment SDK helpers with the corrected
  npm publishing workflow. No SDK API changes from 0.16.0.

## 0.16.0 — 2026-12-04

- Add `insightSettlement` to `buildHyperliquidOutcomeIocIntent` and export
  `hyperliquidInsightOutcomeSettlementCommitment`, allowing callers to bind an
  Insight HIP-4 settlement-check digest into an unsigned outcome IOC intent.
  The commitment covers the digest bytes; it does not authenticate the source
  or prove that the settlement is correct.
