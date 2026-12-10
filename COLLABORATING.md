# Collaborate with PriorSeal

PriorSeal's primary offer, **Verified Action**, connects an individual's explicit, pre-execution authorization for an Agent-proposed action to observed EVM or Solana execution through independently verifiable evidence. Design partnerships focus on Agent developers and runtime operators integrating one bounded action and its proof trail. Wallet, policy, risk and transaction systems may take part as components of that Agent integration.

An Agent integration can bind a separately issued quote, simulation, risk assessment or policy decision as optional context. PriorSeal records its digest without interpreting the decision or merging trust roots; [Insight](https://www.oracleinsight.xyz/) is one possible external evidence source.

## Suggested two-week pilot

1. Select one existing Agent-operated EVM or Solana execution path and define its exact authorization boundary.
2. Prepare the canonical EVM intent or Solana compiled-message authorization before execution.
3. Bind any external quote, simulation, risk, policy or approval record through a namespaced context commitment when relevant.
4. Observe the submitted transaction through the PriorSeal API.
5. Export the v3 receipt or verification bundle and verify it locally with a separately pinned issuer key.

A pilot succeeds when the Agent integrator can reproduce the authorization, timing, execution state and compliance result; identify the user-consent or independent-review question the evidence resolves; distinguish non-compliance from unavailable or unrelated evidence; and retain the receipt without depending on the PriorSeal HTTP verifier.

PriorSeal does not custody keys or funds, choose the partner's trade, provide investment advice, or guarantee economic safety. In the standard EVM profile the partner constructs, signs and submits its transaction. The partner always owns its agent, wallet, business policy and execution path.

## Start

- Review the product boundaries and evidence flow in [README.md](README.md), and follow the security reporting process in [SECURITY.md](SECURITY.md).
- Try the [live console](https://priorseal.xyz/app) or install [`priorseal-sdk`](https://www.npmjs.com/package/priorseal-sdk).
- Run `npm run example:receipt` followed by `npm run verify:receipt` for a self-contained local receipt.
- [Open a redacted developer pilot request](https://github.com/imokokok/PriorSeal/issues/new?template=pilot.yml) with the execution path, network and intended evidence consumer. Do not include private keys, credentials, wallet or transaction data, confidential counterparties, commercial terms, or production database information in a public Issue.

For protocol or implementation contributions, follow [CONTRIBUTING.md](CONTRIBUTING.md). Report security issues privately as described in [SECURITY.md](SECURITY.md).
