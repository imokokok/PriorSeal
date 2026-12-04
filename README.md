# PriorSeal

**Make high-value Agent actions explainable, explicitly authorized, and independently provable.**

[![CI](https://github.com/imokokok/PriorSeal/actions/workflows/ci.yml/badge.svg)](https://github.com/imokokok/PriorSeal/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/priorseal-sdk)](https://www.npmjs.com/package/priorseal-sdk)
[![MIT License](https://img.shields.io/badge/license-MIT-151513.svg)](LICENSE)

[Live console](https://priorseal.xyz/app) · [MCP adoption guide](https://priorseal.xyz/integrations/mcp) · [TypeScript SDK](https://www.npmjs.com/package/priorseal-sdk) · [PriorSeal MCP](https://priorseal.xyz/integrations/mcp) · [API specification](https://priorseal.xyz/openapi/v1.json) · [Pilot collaboration](COLLABORATING.md)

An Agent can propose a transaction, but a transaction hash alone cannot show **who authorized the action, what they approved, whether the observed execution matched it, or whether the user still had a final say**. PriorSeal's primary product, **Verified Action**, connects a principal-signed, time-bounded authorization to an identified EVM or Solana execution in a portable receipt that another party can verify independently. It preserves the relationship between **what an Agent proposed, what was authorized before action, and what was observed afterward**.

```text
Agent proposal → Bounded intent → Principal signature → Acceptance + time evidence
                                → EVM / Solana observation → Signed receipt → Independent review
```

PriorSeal is for an individual using an EVM or Solana wallet with an Agent, and for the wallet or Agent builder serving that person. A Verified Action is one bounded path through authorization, pre-execution proof, execution matching, and portable review. PriorSeal sits beside the system that constructs, signs, and submits transactions; it does not hold wallet keys, move funds, or turn a single authorization into open-ended automation.

## Try it

### Use the hosted console

Open the [PriorSeal console](https://priorseal.xyz/app). Its quickstart checks the deployment's configured capabilities before wallet signing. You can create an authorization, observe a transaction, export the receipt, and review it in the [public verifier](https://priorseal.xyz/verify). The console's activity list is browser-local; it is not a complete server-side history.

### Run the offline example

Repository development requires **Node.js 22.x** (pinned to 22.23.2). This example generates a temporary key pair and a **synthetic execution** so you can inspect the receipt and verifier without an RPC endpoint or funds:

```bash
npm ci
npm run example:receipt
npm run verify:receipt
```

The verifier should report `valid: true`, `code: OK`, `outcome: COMPLETED`, `executionStatus: CONFIRMED`, and `complianceStatus: COMPLIANT`. These are results for the synthetic fixture, not proof of an on-chain transaction. Confirm the public key independently before relying on a receipt from another issuer.

The artifacts are written to the ignored `examples/receipt-artifacts/` directory. To verify a different receipt and trusted public key:

```bash
npm run verify:receipt -- /path/to/receipt.json /path/to/public-key.pem
```

## Choose your integration path

| Need | Start here |
| --- | --- |
| Integrate a bounded action from TypeScript | [SDK package](https://www.npmjs.com/package/priorseal-sdk) and [exact-call partner reference](examples/exact-call-partner-reference-v1/) |
| Let an AI Agent discover or complete a Verified Action | [MCP adoption guide](https://priorseal.xyz/integrations/mcp) and [PriorSeal MCP](https://priorseal.xyz/integrations/mcp) |
| Assess oracle inputs independently | [Insight](https://github.com/imokokok/Insight#readme) and [`oracle-insight-guard`](https://www.npmjs.com/package/oracle-insight-guard) |

Insight and PriorSeal work independently. Insight provides oracle transparency and risk intelligence; PriorSeal provides authorization and execution evidence. Together, an integrator can connect assessment, its own execution boundary, authorization, execution, and review while keeping each product’s trust checks separate. The integration must enforce required checks before submitting an action. A read-only Insight assessment that PriorSeal verifies remains an assessment/evidence integration; call it a PriorSeal Verified Action only when a principal authorized the exact action before execution and PriorSeal observed and matched the supported execution. The four Insight scenario names describe integration contexts, not additional PriorSeal product categories. Start with the offline example before connecting a wallet, RPC endpoint, or API key.

Public x402 access is one resource, `GET /v1/verified-action`. Its `operation` input selects a server-priced readiness report, evidence envelope or bundle, **Fresh Evidence Check**, or Standard Action credit purchase. The quote varies by operation; payment buys only the selected PriorSeal service and never authorizes a customer transaction. A Fresh Evidence Check re-observes the transaction named in an authorization-bound receipt and returns a new issuer-signed report; it does not submit an action or predict future safety. The free MCP surface supports discovery and purchase handoff only. Query `GET /v1/capabilities` for live pricing, rails, and resources.

## Verified Action: four capability layers

PriorSeal organizes its implementation around four layers. They can be called independently where their input exists, but they are not four parallel market claims: together they produce a Verified Action.

1. **Seal — authorization.** A principal defines and signs one exact, time-bounded action.
2. **Witness — pre-execution proof.** The deployment records that authorization before execution through its configured proof mode.
3. **Match — execution verification.** PriorSeal observes the submitted action and checks supported fields against the authorization.
4. **Review — portable evidence.** A customer or reviewer verifies the signed receipt and bundle independently.

The standard release profile is the default product promise; witness quorum, EVM anchoring, ERC-4337/7702/Safe, and Hyperliquid are advanced profiles that require explicit deployment scope. Organization workspaces and enterprise retention are not on the current product roadmap. An execution observation without an authorization remains an execution fact; it is not a claim that an action complied with prior approval.

## What the evidence covers

1. **Authority.** A user or organization signs a time-bounded, single-use EIP-712, ERC-1271, or Solana Ed25519 message authorization for an Agent and executor. An application-declared Agent ID can be bound into the signed authorization but is not an identity or performance proof without separate verification. A deployment policy can bind a reviewed principal identity to an account; without that registry, a human-readable principal ID is self-asserted.
2. **Ordering.** PriorSeal accepts the authorization before execution. Production deployments require an independent pre-execution proof mode: RFC 3161 timestamp, witness quorum, or EVM anchor. The default development `issuer` mode provides only an issuer acceptance statement.
3. **Execution.** PriorSeal observes a specified transaction through configured EVM or Solana RPC sources, or a bounded Hyperliquid HyperCore spot IOC order through its public Info API, and compares supported fields with the signed intent. Solana support binds the complete legacy, v0, or v1 compiled message, including resolved v0 address lookup accounts and v1 resource configuration, and currently observes confirmed mainnet-beta transactions. Hyperliquid support binds a cloid, IOC parameters, and matching fills; it does not submit exchange actions or hold API-wallet credentials. Pending, unavailable, reverted, and reorged states remain explicit.
4. **Review.** An Ed25519-signed v3 receipt separates evidence validity, execution state, and authorization compliance. A reviewer can download it and verify its hashes, signatures, policy result, and binding locally with an independently confirmed issuer key. The Verified Action `evidence-bundle` operation can additionally carry a signed payment-to-resource evidence statement without conflating the payment rail with the subject execution chain. Configured production x402 rails are Ethereum mainnet (`eip155:1`), Base (`eip155:8453`), BNB Smart Chain (`eip155:56`), Solana mainnet-beta, and Hyperliquid HyperCore mainnet through its separate facilitator; Base Sepolia is staging-only.

For EVM contract calls, the `priorseal.intent.v2` exact-call profile binds the transaction envelope: chain, executor, nonce, target, calldata hash, and native value. The Solana transaction profile binds the signed message bytes represented as compiled instruction and account data. Optional context commitments bind digests of external decisions, assessments, or a block-pinned ERC-8004 identity snapshot without claiming that PriorSeal made those decisions..

For ERC-4337 smart accounts, a second `intent.v2` profile binds the canonical UserOperation hash and supports commitments from Insight's signed risk assessments. EIP-7702 observation supports predelegated EntryPoint v0.7 accounts and marker-based v0.8/v0.9 flows, binding a signed authorization tuple when the operation requests a fresh delegation; all profiles pin delegate code and verify exact bundle calldata plus transaction-level delegation state..

**A valid receipt is evidence of signed claims, not a guarantee of economic safety or an infallible RPC view.** ERC-1271 authority and EVM anchors require additional chain-state checks for complete verification. A key included in a downloaded bundle is discovery data; the reviewer must establish trust in that key separately.

## Local development

### Run the API and console locally

After `npm ci`, copy `.env.example` to `.env.local`, configure development issuer key-file paths and an RPC endpoint for the chain you want to observe, then start the API and UI in separate terminals:

```bash
cp .env.example .env.local
npm run start:api
```

```bash
npm --prefix web run dev
```

The UI uses Vite's displayed local URL and proxies API calls to port 3000. For database setup, key handling, and production configuration, follow your deployment environment's approved setup. Never put private keys, credential-bearing RPC URLs, or database secrets in Git.

## Integrate with TypeScript

The published [`priorseal-sdk`](https://www.npmjs.com/package/priorseal-sdk) supports Node.js 20+ and modern browsers. It prepares wallet authorization, calls the API, resumes durable observations, and verifies receipts locally. It does **not** sign or broadcast execution transactions.

```bash
npm install priorseal-sdk
```

```ts
import { createPriorSealClient } from 'priorseal-sdk'

const priorseal = createPriorSealClient({ baseUrl: 'https://priorseal.xyz' })
const capabilities = await priorseal.capabilities()

const flow = await priorseal.authorizeWithWallet({
  intent,
  audience: capabilities.audience,
  principal: { type: 'user', id: 'user:42' },
  delegate: { agentId: 'agent:treasury', executor: intent.sender },
}, window.ethereum)

// Your execution system submits the authorized transaction and supplies txHash.
const evidence = await priorseal.observeExecutionUntilFinal({
  authorizationId: flow.accepted.authorization.authorizationId,
  chainId: Number(intent.chainId),
  txHash,
  confirmations: 12,
})
```

This is an integration outline: `intent`, `txHash`, and the wallet provider come from your application. For an executable example with no wallet or RPC dependency, use the [offline example](#run-the-offline-example).

The [SDK package](https://www.npmjs.com/package/priorseal-sdk) covers intent construction, recovery checkpoints, exact calls, and offline verification. The HTTP contract is available as [OpenAPI](https://priorseal.xyz/openapi/v1.json); the main flow uses `POST /v1/authorizations/prepare`, `POST /v1/authorizations`, and `POST /v1/executions/observe`.

## Examples and integrations

These examples have different evidence scopes. Read each example's README before treating its result as an integration or production claim.

| Example | What it demonstrates |
| --- | --- |
| [Exact-call SDK integration](examples/web3-agent-kit-context-binding-v1/) | Binds a partner-owned call-envelope digest to a principal-signed authorization. |
| [Base swap v2 fixture](examples/web3-agent-kit-base-swap-v2/) | Combines signed Insight advisory input, an agent-side policy decision, and PriorSeal authorization in a synthetic flow. |
| [Base Sepolia live evidence](examples/web3-agent-kit-base-sepolia-live-v1/) | Verifies one real testnet transaction authorized before signing; it does not include a live Insight attestation. |
| [RWA v2](examples/rwa-v2/) | Links assessment evidence to exact calls and reports integrity, trust, time, policy, and execution separately. |
| [APS decision binding](examples/aps-priorseal-decision-binding-v1/) | Correlates an independently verified APS decision with authorization and synthetic execution evidence. |
| [Open Evidence Lab exact-call matrix](examples/open-evidence-lab-exact-call-matrix-v1/) | Synthetic, offline interoperability case for validating a signed request against its observed execution envelope. |
| [Consumer disposition example](examples/priorseal-consumer-disposition-v1/) | Applies a small downstream policy to the matrix report: accept an exact completed match, reject mismatches, and hold incomplete evidence for review. |

### Integration references

The hosted [MCP adoption guide](https://priorseal.xyz/integrations/mcp) and [API specification](https://priorseal.xyz/openapi/v1.json) describe the public service surface. Executable examples remain in the repository under `examples/`.


Other partner fixtures are under [`examples/`](examples/). Insight can be used independently for assessment evidence; PriorSeal can be used independently for Verified Action evidence; a combined workflow can bind the two without merging their trust roots.

## Documentation

- [Live console](https://priorseal.xyz/app) and [public verifier](https://priorseal.xyz/verify)
- [MCP adoption guide](https://priorseal.xyz/integrations/mcp) and [API specification](https://priorseal.xyz/openapi/v1.json)
- [TypeScript SDK package](https://www.npmjs.com/package/priorseal-sdk)
- Repository guidance: [COLLABORATING.md](COLLABORATING.md), [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), and [LICENSE](LICENSE)

## Work with PriorSeal

For a pilot, choose one bounded EVM or Solana execution path and ask an independent reviewer to reproduce the authorization, timing, observation, and compliance result from its exported evidence. Public Issues are only for redacted developer collaboration. See the [collaboration guide](COLLABORATING.md) or [open a redacted pilot request](https://github.com/imokokok/PriorSeal/issues/new?template=pilot.yml). Code contributions follow [CONTRIBUTING.md](CONTRIBUTING.md); security reports follow [SECURITY.md](SECURITY.md).

MIT licensed. See [LICENSE](LICENSE).
