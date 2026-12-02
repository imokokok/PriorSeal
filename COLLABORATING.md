# Collaborate with PriorSeal

PriorSeal's primary offer, **Verified Action**, connects explicit, pre-execution authorization to observed EVM and Solana execution through independently verifiable evidence. It is open to focused design partnerships with teams building agents, treasury automation, wallets, policy or risk systems, and transaction infrastructure. The best first engagement connects one bounded, high-value execution path to PriorSeal and asks an independent reviewer to verify the resulting evidence outside the service.

Use PriorSeal independently when a Verified Action is the need. For oracle transparency and risk assessments, [Insight](https://www.oracleinsight.xyz/) is a separate offer. A combined pilot can bind Insight assessment evidence to PriorSeal authorization and execution without merging their trust roots.

## Suggested two-week pilot

1. Select one existing EVM or Solana execution path and define its exact authorization boundary.
2. Prepare the canonical EVM intent or Solana compiled-message authorization before execution.
3. Bind any external quote, simulation, risk, policy or approval record through a namespaced context commitment when relevant.
4. Observe the submitted transaction through the PriorSeal API.
5. Export the v3 receipt or verification bundle and verify it locally with a separately pinned issuer key.

A pilot succeeds when the partner can reproduce the authorization, timing, execution state and compliance result; identify the operational, user-consent, partner-review, or audit question that the evidence resolves; distinguish non-compliance from unavailable or unrelated evidence; and retain the receipt without depending on the PriorSeal HTTP verifier.

PriorSeal does not custody keys or funds, choose the partner's trade, provide investment advice, or guarantee economic safety. In the standard EVM profile the partner constructs, signs and submits its transaction. The partner always owns its agent, wallet, business policy and execution path.

## Start

- Review the product boundaries and evidence flow in [README.md](README.md), and follow the security reporting process in [SECURITY.md](SECURITY.md).
- Try the [live console](https://priorseal.xyz/app) or install [`priorseal-sdk`](https://www.npmjs.com/package/priorseal-sdk).
- Run `npm run example:receipt` followed by `npm run verify:receipt` for a self-contained local receipt.
- [Open a redacted developer pilot request](https://github.com/imokokok/PriorSeal/issues/new?template=pilot.yml) with the execution path, network and intended evidence consumer. Do not include private keys, credentials, wallet or transaction data, confidential counterparties, commercial terms, or production database information in a public Issue.

For protocol or implementation contributions, follow [CONTRIBUTING.md](CONTRIBUTING.md). Report security issues privately as described in [SECURITY.md](SECURITY.md).
