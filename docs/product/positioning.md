# PriorSeal product positioning

## Core

**Link a person's explicit, bounded authorization for an Agent-proposed onchain action to the execution PriorSeal observes, then deliver a portable receipt for independent review.**

PriorSeal's primary product is **Verified Action**. It answers a narrow question: was this exact action authorized before execution, and did the observed result comply with the authorization's supported fields? The receipt preserves the signed permission, configured pre-execution evidence, execution state, and match result for the user or an independent reviewer to verify.

Its product path is **Agent proposal → exact bounded intent → principal authorization → configured pre-execution proof → integrator-owned execution → observation and supported match → signed receipt → independent review**. The person controlling the wallet is the primary beneficiary and evidence consumer. A wallet or Agent application can be the integrating customer or buyer. PriorSeal does not take custody of funds or transaction-signing power.

中文：**PriorSeal 将用户对 Agent 提议行动的明确、有界授权，与其后观察到的执行结果关联起来，并交付可供独立复核的便携凭证。**

## Agent-native commercial framing

PriorSeal delivers **Verified Action**, the per-use authorization-and-execution proof for Agents and the people they serve. An Agent can prepare a bounded action, call PriorSeal to obtain authorization and observation evidence, and retrieve a portable receipt for its user, operator or reviewer. The principal—not PriorSeal and not the Agent's service-payment wallet—retains control of the onchain action through an explicit signed authorization.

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
are `readiness`, `evidence`, `evidence-bundle`, `fresh-check`, and
`standard-action`. Current production quotes are `$0.02` for each read-only
operation and `$0.12` for Standard Action, which grants 12 Agent Credits to an
existing authenticated account. Agent Credits meter stateful authorization and
observation work. Evidence and Fresh Evidence Check are operation choices
within the same Verified Action resource, not separate x402 products. Every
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
| Review | Portable verification and user-controlled evidence handling | Included delivery; local evidence is the default |

The product hierarchy is **Verified Action → Seal, Witness, Match, and Review stages → reviewed chain, venue, and action profiles**. Profiles describe supported configurations. REST, SDK, MCP, and wallet integrations are entry paths into the same workflow; x402 and Credits are service-billing methods. Evidence and Fresh Evidence Check are read-only Verified Action operations that support evidence review and reuse; they do not create additional products or x402 listings. An execution observation without its linked authorization remains an execution fact; it does not establish authorization compliance. The standard Verified Action profile is the default commercial promise; advanced profiles require explicit deployment and customer scope.

## Current product focus

PriorSeal is optimizing for **one person, one wallet, one Agent-proposed consequential action, and one portable proof trail**. The wallet owner is the primary beneficiary and evidence consumer; the Agent or wallet application is the integration path and may be the commercial buyer. Product priorities are understandable proposal review, explicit confirmation, one-time execution recovery, and evidence the person or an independent reviewer can verify. A wallet, Agent application, or treasury operator may adopt the bounded workflow for a defined action path. The current roadmap stays focused on that path and does not expand into generic organization workflow software, SSO, RBAC, hosted team archives, approval chains, or enterprise retention without a new product decision.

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

## Boundary with Insight's four scenarios

Insight's lending, perpetual, DEX swap, and prediction-market scenarios are assessment domains. They do not create four additional PriorSeal products. PriorSeal remains centered on one product, **Verified Action**, and applies it only to execution profiles whose authorization, ordering, observation, and matching semantics have been reviewed.

| Insight scenario | PriorSeal classification |
| --- | --- |
| Lending | A reviewed exact-call binding can form a Verified Action when the principal authorizes that same call before execution and PriorSeal later observes and matches the supported execution. An Insight lending assessment by itself remains assessment evidence. |
| Perpetuals | A Verified Action is available only for a specifically supported and configured order profile. A read-only leverage or oracle assessment does not authorize or prove an order. |
| DEX swaps | Reviewed exact-call bindings can form a Verified Action for their admitted routes and call shapes. A quote or risk report without principal authorization and execution matching remains assessment evidence. |
| Prediction markets | Current market and resolution-source evidence integrations verify or preserve signed evidence. They do not authorize a market order or match its execution, so they remain evidence integrations rather than Verified Actions. |

In a joint workflow, Insight owns its assessment and signing key; PriorSeal verifies that artifact and may bind its digest as context. The integrator owns the policy gate and execution path; the principal authorizes the exact action; PriorSeal records the configured pre-execution proof, observes the identified execution, and reports the supported match. A read-only four-scenario assessment experience remains an Insight assessment journey even when PriorSeal verifies its signed result.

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
