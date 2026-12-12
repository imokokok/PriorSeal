# PriorSeal

**Know what your Agent was authorized to do—and verify what happened.**

[![CI](https://github.com/imokokok/PriorSeal/actions/workflows/ci.yml/badge.svg)](https://github.com/imokokok/PriorSeal/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/priorseal-sdk)](https://www.npmjs.com/package/priorseal-sdk) [![MIT License](https://img.shields.io/badge/license-MIT-151513.svg)](LICENSE)

[Public verifier](https://priorseal.xyz/verify) · [Agent developer guide](https://priorseal.xyz/developers) · [MCP adoption guide](https://priorseal.xyz/integrations/mcp) · [TypeScript SDK](https://www.npmjs.com/package/priorseal-sdk) · [API specification](https://priorseal.xyz/openapi/v1.json) · [Pilot collaboration](COLLABORATING.md)

PriorSeal's primary product is **Verified Action** for onchain Agents. It links a principal's bounded, time-limited, single-use authorization for an Agent-proposed action to the execution PriorSeal observes, then delivers a portable receipt for independent review. The principal keeps control of the wallet; the Agent integrator constructs, signs, and submits the subject transaction through its own execution path.

```text
Agent proposal → Exact bounded intent → Principal authorization → Configured pre-execution proof
                                                                        ↓
Independent review ← Portable receipt ← Observed execution ← Integrator-owned submission
```

The Agent application or runtime is the primary customer and integration target. The wallet owner remains the principal who authorizes the exact action and can inspect its receipt. PriorSeal does not custody funds or transaction-signing keys, submit the subject transaction, or turn one authorization into an open-ended mandate. A service payment pays for PriorSeal's service; only the principal's signed authorization defines the action boundary.

## Start here

| Goal | Where to go |
| --- | --- |
| Install PriorSeal in an Agent | [Verified Action plugin and installation guide](docs/integrations/priorseal-verified-action.md) |
| Integrate an Agent workflow | [Developer guide](https://priorseal.xyz/developers), [MCP guide](https://priorseal.xyz/integrations/mcp), and [SDK guide](sdk/README.md) |
| Inspect or verify a receipt | [Public verifier](https://priorseal.xyz/verify); see the [offline example](#try-and-verify) to verify locally. |
| Integrate a bounded action from TypeScript | [SDK guide](sdk/README.md) and [published SDK](https://www.npmjs.com/package/priorseal-sdk) |
| Let an Agent discover PriorSeal or hand off to purchase | [MCP adoption guide](https://priorseal.xyz/integrations/mcp) |
| Read PriorSeal's product scope and boundaries | [Product positioning](docs/product/positioning.md) |

## Try and verify

### Agent integration

Use the [TypeScript SDK](sdk/README.md) or [MCP integration guide](https://priorseal.xyz/integrations/mcp) to connect an Agent to bounded authorization, execution observation and portable receipt verification. Review evidence is available at `/v1/receipts/{receiptId}/evidence`; the Agent's wallet integration still obtains the principal's explicit signature before execution.

### Offline example

Repository development requires Node.js 22.x (pinned to 22.23.2). This example creates a temporary key pair and a **synthetic execution**, so it needs no RPC endpoint, wallet, or funds:

```bash
npm ci
npm run example:receipt
npm run verify:receipt
```

The verifier should report `valid: true`, `code: OK`, `outcome: COMPLETED`, `executionStatus: CONFIRMED`, and `complianceStatus: COMPLIANT`. Those results describe the synthetic fixture; they are not proof of an onchain transaction. For a receipt from another issuer, independently trust the issuer key before relying on its signature.

To verify a different receipt and trusted public key locally:

```bash
npm run verify:receipt -- /path/to/receipt.json /path/to/public-key.pem
```

## What a Verified Action includes

1. The principal signs one bounded, time-limited, single-use authorization for an exact intent.
2. PriorSeal accepts that authorization and records the configured pre-execution evidence.
3. The integrator-owned executor submits the subject action.
4. PriorSeal observes the identified execution and reports its finality and supported compliance result.
5. The user or an independent reviewer receives a portable verification bundle.

Uncertain, expired, pending, unavailable, reverted, reorged, or mismatched states remain explicit; they are not converted into permission to retry or claim completion.

`Seal`, `Witness`, `Match`, and `Review` are the capability layers behind one product, **Verified Action**:

```text
Seal → Witness → Match → Review = Verified Action
```

`Witness` describes the configured assurance mode; it does not imply every deployment uses the same proof. `Review` provides portable evidence, but a receipt does not establish trust in its own issuer key.

## Supported profiles and evidence limits

The standard product promise is a bounded authorization linked to a supported EVM or Solana execution and portable evidence. Exact network, action, proof mode, and dependencies vary by deployment. Check `GET /v1/capabilities` and the relevant integration guide before treating a profile as available.

EVM transfer receipts compare the supported sender, recipient, asset, amount, chain, and timing fields. Exact EVM calls bind chain, executor, nonce, target, calldata hash, and native value. Solana receipts bind the complete compiled transaction message. PriorSeal does not infer arbitrary contract or economic semantics from a matching transaction.

New authorizations are limited to supported EVM transfers, exact EVM calls, and full compiled Solana transactions. ERC-4337, Safe, EIP-7702, and Hyperliquid action profiles are not available for new authorization or observation; existing signed receipts remain available for verification.

A valid receipt is evidence of signed claims, not a guarantee of economic safety, token legitimacy, profitability, or an infallible RPC view. Reviewers must independently establish trust in the issuer key and expected audience. Some checks require external chain state and cannot be verified fully offline.

## Public service and payment

Public x402 discovery exposes one PriorSeal Verified Action service-credit checkout at `GET /v1/verified-action?operation=standard-action`. The checkout funds an existing authenticated Agent account. `GET /v1/receipts/{receiptId}/evidence` returns the portable Review bundle without a separate export payment.

Payment buys only the selected PriorSeal service. `standard-action` purchases Agent Credits for an existing authenticated account; credits meter stateful authorization and observation work. The MCP surface supports the complete bounded authorization, observation, receipt, and Review workflow. No PriorSeal service payment authorizes the subject-chain transaction.

## Integrate with TypeScript

The published [`priorseal-sdk`](https://www.npmjs.com/package/priorseal-sdk) supports Node.js 20+ and modern browsers. It prepares wallet authorization, calls the API, resumes durable observations, and verifies receipts locally. It does not sign or broadcast execution transactions.

```bash
npm install priorseal-sdk
```

See the [SDK guide](sdk/README.md) for intent construction, recovery checkpoints, exact calls, and offline verification. The HTTP contract is available as [OpenAPI](https://priorseal.xyz/openapi/v1.json); the primary flow uses authorization preparation, authorization acceptance, and execution observation.

## Representative examples

- [Create a synthetic signed receipt](examples/create-signed-receipt.mjs) and [verify it offline](examples/verify-signed-receipt.mjs).
- [Persist and resume an observation](examples/durable-state/README.md).

The synthetic receipt demonstrates the verifier format; it is not evidence of a real on-chain action.

## Local development

After `npm ci`, copy `.env.example` to `.env.local`, configure development issuer key-file paths and an RPC endpoint for the chain you want to observe, then start the API and UI in separate terminals:

```bash
cp .env.example .env.local
npm run start:api
```

```bash
npm --prefix web run dev
```

The UI uses Vite's displayed local URL and proxies API calls to port 3000. Follow the approved setup for your deployment environment. Never put private keys, credential-bearing RPC URLs, or database secrets in Git.

## Work with PriorSeal

For a design-partner pilot, choose one bounded execution path, identify the evidence consumer, and agree on the assurance mode and success criteria. Ask an independent reviewer to reproduce the result from the exported evidence. Public Issues are only for redacted developer collaboration. See [COLLABORATING.md](COLLABORATING.md) or [open a redacted pilot request](https://github.com/imokokok/PriorSeal/issues/new?template=pilot.yml). Code contributions follow [CONTRIBUTING.md](CONTRIBUTING.md); security reports follow [SECURITY.md](SECURITY.md).

MIT licensed. See [LICENSE](LICENSE).
