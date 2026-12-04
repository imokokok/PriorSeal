# Hyperliquid HIP-3 and HIP-4 authorization commitments

PriorSeal builds non-custodial, unsigned Hyperliquid IOC authorization intents. It does not hold exchange credentials, sign Hyperliquid actions, submit orders, or verify Insight's market data itself.

## HIP-3 perpetual IOC

`buildHyperliquidPerpIocIntent` can bind the selected DEX and market indexes to the exchange asset id. Callers may supply `insightAssessment` to include the canonical Insight HIP-3 assessment digest in `contextCommitments` under `insight.hyperliquid.hip3-assessment.v1`.

## HIP-4 outcome IOC

`buildHyperliquidOutcomeIocIntent` binds the outcome id, Yes/No side, network, IOC fields, and optional Insight HIP-4 assessment digest. `insightSettlement` adds a settlement-check digest under `insight.hyperliquid.hip4-settlement.v1`.

Use `hyperliquidInsightOutcomeSettlementCommitment` when constructing the context commitment directly. The helper validates the commitment schema and digest format. It commits the digest bytes to the intent; it does not establish the verifier's identity, authenticate the upstream venue response, prove that a settlement is correct, or re-run an Insight assessment.

Keep the original Insight assessment and its source evidence alongside the intent and receipt. A digest by itself cannot recover or validate the evidence it represents.
