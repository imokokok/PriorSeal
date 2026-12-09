# PriorSeal product positioning

## Core

**Link a person's explicit, bounded authorization for an Agent-proposed onchain action to the execution PriorSeal observes, then deliver a portable receipt for independent review.**

PriorSeal's primary product is **Verified Action**. It answers a narrow question: was this exact action authorized before execution, and did the observed result comply with the authorization's supported fields? The receipt preserves the signed permission, configured pre-execution evidence, execution state, and match result for the user or an independent reviewer to verify.

Its product path is **Agent proposal → exact bounded intent → principal authorization → configured pre-execution proof → integrator-owned execution → observation and supported match → signed receipt → independent review**. The Agent application or runtime is the primary integrating customer. The wallet-controlling principal authorizes the action and receives its evidence. PriorSeal does not take custody of funds or transaction-signing power.

中文：**PriorSeal 将用户对 Agent 提议行动的明确、有界授权，与其后观察到的执行结果关联起来，并交付可供独立复核的便携凭证。**

## Agent-native commercial framing

PriorSeal delivers **Verified Action**, the per-use authorization-and-execution proof for Agent applications and the people they serve. An Agent runtime can prepare a bounded action, call PriorSeal to obtain authorization and observation evidence, and retrieve a portable receipt for the principal, operator or reviewer. The principal—not PriorSeal and not the Agent's service-payment wallet—retains control of the onchain action through an explicit signed authorization.

This deliberately separates three roles that can be held by different
accounts:

| Role | What it controls | What it establishes |
| --- | --- | --- |
| Service payer | Payment for PriorSeal service usage | The service charge, not permission over the subject transaction |
| Principal / authorizer | The bounded action the Agent may take | The exact action boundary the principal signed |
| Executor | Submission of the subject action | The transaction submitted through the integrator-owned path |
| Reviewer | Independent review of the portable receipt | Whether the supported authorization and execution evidence match |

Public x402 discovery exposes one Bazaar product and resource: **PriorSeal
Verified Action** at `/v1/verified-action`. The `operation` input selects one
service, and the server returns that operation's quote. Supported operations
are `readiness`, `evidence`, `evidence-bundle`, and `standard-action`. Current production quotes are `$0.02` for each read-only
operation and `$0.12` for Standard Action, which grants 12 Agent Credits to an
existing authenticated account. Agent Credits meter stateful authorization and
observation work. Evidence operations are choices within the same Verified Action resource, not separate x402 products. Every
payment buys the selected PriorSeal service; the principal's signed
authorization controls the subject-chain action.

中文：**Verified Action 将服务付费、用户授权、集成方执行和独立复核连成一个产品流程；只有用户签署的有界授权才定义 Agent 可执行的行动范围。**

独立商业化的当前范围、已验证能力与生产上线门槛见
[PriorSeal 独立商业化就绪度](standalone-commercial-readiness.md)。

## Public copy

- Homepage headline: **Know what your Agent was authorized to do—and verify what happened.**
- Short description: **Verified Action links a principal's bounded, single-use authorization for a supported EVM or Solana Agent action to the observed execution and a portable receipt that others can verify independently.**
- SDK description: **A TypeScript client for Agents and wallets to prepare explicit authorization, observe supported EVM and Solana execution, check supported fields, and produce portable verification evidence.**

## Product architecture, not four SKUs

`Seal`, `Witness`, `Match`, and `Review` describe the capability layers that produce a Verified Action. They organize the product workflow and its assurance options:

| Layer | Customer-facing role | Commercial role now |
| --- | --- | --- |
| Seal | Bounded principal authorization | Required input to a Verified Action |
| Witness | Proof that approval preceded execution | Assurance selection for the agreed path |
| Match | Observed execution against approved boundaries | Primary value customers evaluate |
| Review | Portable verification for the Agent, principal, and reviewer | Included delivery; integrations choose where their own records are retained |

The product hierarchy is **Verified Action → Seal, Witness, Match, and Review stages → reviewed chain, venue, and action profiles**. Profiles describe supported configurations. REST, SDK, MCP, and wallet integrations are entry paths into the same workflow; x402 and Credits are service-billing methods. Evidence retrieval supports review and reuse within Verified Action. An execution observation without its linked authorization remains an execution fact; it does not establish authorization compliance. The standard Verified Action profile is the default commercial promise; advanced profiles require explicit deployment and customer scope.

## Current product focus

PriorSeal is optimizing for **an Agent runtime or Agent application integrating one consequential onchain action and its portable proof trail**. Agent developers and operators are the primary customers and integration users. The wallet owner remains the principal who explicitly authorizes the bounded action and can inspect the receipt. Product priorities are a clear Agent API, reliable execution observation, one-time recovery, and evidence an independent reviewer can verify. A treasury operator can adopt the same bounded workflow for a defined Agent action path. The current roadmap stays focused on that path and does not expand into generic organization workflow software, SSO, RBAC, hosted team archives, approval chains, or enterprise retention without a new product decision.

## Three independently selectable offers

| Offer | Buyer need | Evidence scope |
| --- | --- | --- |
| Insight | Oracle transparency, monitoring, and risk assessment | Oracle observations and assessments; supported execution-price/fill evidence |
| PriorSeal | Verified Action: explicit authorization and execution accountability | Principal-signed permission, ordering evidence, observed EVM or Solana execution, and supported authorization compliance |
| Insight + PriorSeal — **Trusted Agent Execution** | Make one high-value Agent decision inspectable, explicitly authorized and independently provable | Linked original artifacts with separate keys, trust checks, and verification scopes |

Combined description: **Trusted Agent Execution: oracle risk intelligence, explicit authorization, and verifiable execution evidence for high-value onchain Agent actions.**

中文：**可信 Agent 执行：提供预言机风险评估、明确授权与可独立复核的执行证据，连接链上行动的依据、权限和结果。**

### Integrated offer: Trusted Agent Execution

This offer connects the independently selectable Insight and PriorSeal products around one buyer outcome while preserving their separate trust roots and verification scopes:

`Insight assessment → integrator-owned execution boundary → principal's bounded authorization → observed execution → PriorSeal receipt → independent review`

| Stage | Responsible party | What it establishes | What it does not establish |
| --- | --- | --- | --- |
| Decision | Insight | The signed assessment or simulation evidence for the proposed action | Authority to transact or proof that an application enforced the assessment |
| Control | Wallet, Safe, policy service, or Agent runtime | Whether the integrator requires the named evidence and authorization before its own submission path proceeds | A PriorSeal claim that every execution path was gated |
| Accountability | PriorSeal | The scope and timing of authorization, observed execution, and supported compliance | Economic safety, risk scoring, custody, or transaction submission |

The buyer promise is: **do not merely trust an Agent's explanation—inspect what informed the action, who approved its exact boundary, and whether the observed execution stayed within it.** Start with one defined execution route, an identified evidence consumer, explicit assessment and authorization inputs, and a reproducible review of the exported evidence.

## External decision evidence

An integration may bind the digest of an external assessment or other evidence to a Verified Action. PriorSeal records that commitment alongside the bounded authorization and observed execution; it does not interpret the external decision, enforce the integrator's policy, or merge trust roots. The integrator remains responsible for verifying required evidence and enforcing its submission gate.

## Claim boundaries

- PriorSeal does not construct, sign, or broadcast execution transactions and does not hold transaction-signing keys or funds.
- An Agent ID bound into an authorization identifies the application-declared proposer; it is not a reputation, performance or identity claim unless separately verified.
- A single-use authorization is not a session, budget, recurring or unattended trading mandate.
- Compliance concerns the authorization's supported bound fields. It does not guarantee economic safety, token legitimacy, profitability, or an infallible RPC view.
- Independently confirm issuer keys and the expected audience. Discovery keys packaged with evidence cannot establish their own trust.
- Independent ordering evidence depends on proof mode: RFC 3161, witness quorum, or EVM anchor. Issuer-only acceptance has a narrower scope.
- Some checks, including ERC-1271 account authority and EVM anchor inclusion, require external chain state. Do not describe every proof mode as fully offline.
- External assessment commitments bind evidence digests. They do not prove that an application enforced the assessment or make PriorSeal the issuer of that assessment.
- Preserve pending, unavailable, reverted, and reorg states. A signed receipt can contain explicit non-compliance or uncertainty.

Keep current README, homepage, SEO, API descriptions, SDK introductions, collaboration introductions, and repository About copy consistent with this scope. Preserve protocol identifiers, signed fields, frozen examples, and historical records when updating wording.
