# Changelog

## 0.16.2 — 2026-12-04

- Publish the HIP-4 settlement commitment helpers introduced in 0.16.0; no
  additional SDK API changes from that version.
- Keep npm 11 dependency installation scoped to the SDK lock file by disabling
  workspace discovery in the release workflow.

## 0.16.0 — 2026-12-04

- Add `insightSettlement` to `buildHyperliquidOutcomeIocIntent` and export
  `hyperliquidInsightOutcomeSettlementCommitment`, allowing callers to bind an
  Insight HIP-4 settlement-check digest into an unsigned outcome IOC intent.
  The commitment covers the digest bytes; it does not authenticate the source
  or prove that the settlement is correct.
