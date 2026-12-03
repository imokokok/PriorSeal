# Changelog

## 2026-11-05 — capability-gap documentation close-out (P1-3 / P1-5 / P2)

Documentation close-out across the insight and PriorSeal repositories. Every
item below already exists in code; this entry records the capabilities the
README/SDK docs now describe. `insight` has no CHANGELOG.md, so the insight-side
items are recorded here as well.

- **reviewed-profile registry** (insight, `src/lib/reviewed/`): 38 descriptors
  across 8 groups (lending / swap / perp / prediction), a read-only heartbeat
  (`heartbeat.ts`: anchor consistency + activity) and a pure freshness gate
  (`guard.ts`: any non-ACTIVE status → BLOCK). **Status: wired into production
  guard decision paths with EVIDENCE-GRADED enforcement** — only first-hand
  disproved profiles (today just `drift-v2-mainnet`) are hard-BLOCKed by default;
  every other profile is advisory-only, and a `strict` switch (default false,
  reserved until heartbeat infra is ready) BLOCKs all non-ACTIVE profiles.
  `drift-v2-mainnet` is registered `STALE` (P0-1 first-hand check:
  on-chain AMM frozen since 2026-04-01, ~218 days; official repo archived and
  migrated to Velocity; all instructions commented out; constants still
  correct). **Needs manual review registration**: all 38 descriptors carry
  `reviewedAt: 2026-11-05` and most have no captured activity signal
  (activityStatus UNKNOWN → fail-closed STALE).
- **ERC-4626 vault reduction** (insight, `lending/erc4626VaultDecoder.ts` and
  `vaultMarketMapping.ts`): a generic `deposit`/`mint`/`redeem`/`withdraw`
  decoder wired into `baseLendingGuard.ts` **by default**, but the reviewed
  Morpho Blue Base market registry starts **empty and fail-closed** — every
  vault is refused until markets are registered through review or injected as
  `reviewedMarkets`. **Needs manual review registration**: concrete Morpho
  Blue Base `marketId` / `loanAsset` pairs. This is **not** curator-vault
  support.
- **Monad exact-order binding + EIP-712 attestation** (insight,
  `perps/monadPerpGuardAttestation.ts`): binds the canonical `payloadHash` of
  a **centralized Perpl order payload**, not chain calldata, so the
  attestation cannot prove on-chain execution. **Status: lib-layer module +
  tests only, no HTTP verify route and no REST/MCP wiring**; an eligible
  attester key is required to sign. **Needs manual review registration**: the
  Perpl order-payload schema / binding surface and attester-key trust.
- **AUSD independent coverage** (insight, `perps/monadPerpGuard.ts`):
  `requireIndependentAusdCoverage` strict mode is **opt-in, default off**;
  default behaviour is unchanged (insufficient coverage is disclosed, not
  BLOCKed). AUSD has no independent cross-oracle coverage today. **Needs
  manual review registration**: populate the UNVERIFIED AUSD coverage registry
  before strict mode can pass.
- **Prediction entry-chain × settlement-chain mapping** (insight,
  `settlementEvidence/venueChainMapping.ts`): pure offline classification over
  declared metadata, called by `polymarketGuard.ts` **by default**; five venue
  classes, `solana-native` projects are `UNVERIFIED` name-only placeholders,
  `unknown` fails closed. It is one chain-agnostic metadata screen, not four
  per-chain guards and not execution risk control. **Needs manual review
  registration**: first-party program ids / settlement addresses for
  Solana-native venues.
- **Settlement independent re-read** (PriorSeal SDK,
  `settlement-independent-reread.ts`): `independentlyVerifySettlement(
  settlement, { rpcUrl | provider | reader })` uses the caller's own RPC to
  recompute the calldata hash, ERC-20 `Transfer` amounts and chain/block
  against the settlement's claims; `verifySettlementWithIndependentReread`
  composes it with the offline verifier. **opt-in, default off** — with no RPC
  source it returns `UNKNOWN` and never changes existing verifier behaviour.
  Default offline verification stays signature-only and inherits Insight's RPC
  reconciliation claims (`swapTxHash`, `calldataHash`, `fillStatus`, amounts,
  `blockNumber`, `executedPrice`); off-chain quote fields (`executedPrice`,
  `realizedSlippageBps`, `executedAt`) are never independently verifiable.

- **Multichain swap authorization closure** (PriorSeal SDK,
  `insight-base-agent-swap-guard.ts` / `insight-base-agent-swap-guard-settlement.ts`):
  the Base Agent Swap Guard adapter now binds decisions and settlements for
  all three reviewed EVM chains — Base 8453, BNB 56 and Monad 143 — mirroring
  Insight's `SUPPORTED_CHAIN_IDS` and its six reviewed EVM profiles
  (Base 3 / BNB 2 / Monad 1) with a profile→pinned-chain consistency check.
  The intent asset label is chain-aware (`eip155:<chainId>/erc20:<token>`;
  the single-argument form still returns the Base prefix); the EIP-712
  signing domain is unchanged (chainId: 1). Unsupported chains (e.g. 1) and
  profile/chain mismatches fail closed. Tests cover the full 56/143 loop
  (decision → intents → authorization bundle), settlement cross-binding,
  chain-mismatch rejection and cross-chain contradiction detection.

Docs touched by this close-out: `insight/README.md` (capability matrix +
"Scope & non-goals"), the published [`priorseal-sdk` package](https://www.npmjs.com/package/priorseal-sdk) (guard inventory + settlement
re-read boundary). New reports / quickstarts and the rebuilt upper-level report
live outside the repositories under `~/.workbuddy/insight-capability-gap/`.

## Unreleased

- Completed the production persistence cutover to Cloudflare D1, verified the former database contents as a preserved subset of D1, and removed obsolete Neon configuration, dependencies, migration tooling, and local credentials.
- Added opt-in exact-call coverage commitments that independently verify Insight source/destination readiness, cap authorization lifetime and recheck before provider entry without changing existing authorization or receipt formats.
- Require an observed transaction to match the requested transaction hash and chain before persistence, and report complete transfer or exact-call correlation separately from one-use authorization consumption so a final mismatched attempt cannot reopen permission to retry.
- Add optional Base Sepolia observation support for bounded nonproduction pilots without making its RPC a production deployment requirement.
- Hardened receipt and authorization verification across Node and the browser: canonical Ed25519 signatures, exact schema fields, issuer-key status and pair validation, signed validity/timeline invariants, transparent-log metadata checks, immutable receipt-ID collision handling, and explicit external-check/trust-source states in the console.
- Enforce EVM transparency-anchor chain identity, configured finality, and pre-execution ordering before issuing or validating an execution receipt.
- Require production `evm-anchor` deployments to configure a verifiable anchor and include that check in production readiness.

- Hardened user and organization authorization issuance by requiring an explicit transaction nonce, rejecting contradictory intent-sender/delegated-executor identities, and evaluating the active policy before wallet signing.
- Made ERC-1271 verification establish every RPC endpoint's chain identity and distinguish unavailable chain state from an invalid contract signature.
- Kept Node and Cloudflare startup behavior aligned for file-backed and inline policy, key-registry, witness-endpoint, transparency-anchor, and issuer-key configuration; ambiguous dual sources now fail startup.
- Made authorization policies fail closed on malformed allowlists and invalid numeric limits, rejected misleading transfer-semantic limits for new exact-call authorizations, and preserved partner-owned context-commitment semantics.
- Hardened new intent issuance against the unused `chainIds` field and ambiguous string confirmation thresholds while retaining historical receipt verification.
- Expanded the console's pre-sign review to show canonical advanced constraints and require an explicit transaction nonce; clarified that its optional call fields remain v1 constraints rather than the router-oriented exact-call v2 profile.
- Added a synthetic BoundaryAttest v0.2 paired fixture that independently verifies both trust domains, binds the RFC 8785/JCS claim digest through an exact-call context commitment, and exercises freshness, replay, digest, signature, and signer-key failures.
- Added a design-partner collaboration guide, structured GitHub pilot/integration requests, and direct website, SDK, OpenAPI and source links.
- Kept the console's SDK version synchronized with the published package, corrected the production API example and upgraded the self-contained receipt example to authorization-bound receipt v3.
- Standardized repository development and release checks on Node.js 22 while retaining Node.js 20+ support for SDK consumers.
- Added SDK support for matching namespaced external assessment commitments while preserving PriorSeal's evidence-only, non-enforcement boundary.
- Added the Cloudflare Workers production adapter with static assets, Hyperdrive-backed Neon access, queue-driven observation processing, scheduled recovery, custom-domain routes, fail-closed schema checks, repeatable no-spend production smoke tests, and a production runbook.
- Added generic namespaced context commitments to exact-call intents, an official exact-call/wallet SDK flow, durable final observation results with resume/poll helpers, and portable verification bundles that require an out-of-band trusted issuer key.
- Added `priorseal.intent.v2` with the `priorseal.execution-profile.exact-call.v1` profile for swap/router and other multi-transfer contract calls. Exact-call binding uses the signed chain, executor, nonce, call target, calldata hash, native value, time window and finality constraints instead of guessing semantics from Transfer logs.
- Added the `priorseal-sdk/verifier` local-verification entry point for independently checking receipt hashes, policies, bindings, EOA and Ed25519 signatures, RFC 3161 timestamps, witness quorum and transparency chains without calling PriorSeal.
- Added a TypeScript SDK for browser and Node.js integrations, wallet authorization, execution observation and evidence retrieval; the console now consumes the SDK and includes a dedicated integration workspace.
- Added authorization v2, binding principal/authorizer types and agent identity into EIP-712 while retaining v1 verification compatibility.
- Prevented unrelated transactions from claiming single-use authorizations; executor, chain and transaction nonce now identify a claim candidate.
- Unified v2 issuer-key status and validity checks across server and browser verification.
- Made authorization acceptance and observation evidence transactional in PostgreSQL, delayed log insertion until independent ordering evidence succeeds, and detect transactions removed by reorgs.
- Added policy-enforced confirmation floors, cross-chain asset rejection, authorization-nonce uniqueness, and stricter RPC confirmation/status validation. Fallback RPC sources now prefer pending/mined evidence over stale not-found responses and preserve pending transaction nonces.

- Added EIP-712 and ERC-1271 signed, single-use authorizations that bind a principal, agent executor, canonical intent, validity window, audience and policy hash.
- Added authorization acceptance receipts, an ordered transparency log with signed checkpoints, optional externally anchored checkpoints, and authorized execution receipt schema v2.
- Added exact EVM call constraints, post-hoc authorization detection, persistent authorization storage, HTTP preparation/acceptance APIs, and browser wallet signing.
- Added unaudited Safe execution-module and transparency-anchor reference contracts with compile checks.
- Added fail-closed production configuration, verified-full PostgreSQL TLS normalization, custody-free anchor preparation/recording commands, and an enforced pre-execution anchor gate.
- Added Gas-free multi-operator witness quorum: standalone Ed25519 witness service, parallel 2-of-3 collection, policy-bound public keys, durable attestations, fail-closed execution gating, and server/browser receipt verification.
- Added the simpler Gas-free DigiCert RFC 3161 mode: policy-bound timestamping, pinned-root CMS verification, nonce/imprint checks, durable token evidence, pre-execution enforcement, and server/browser offline verification.
- Redacted RPC endpoints from all new observation and receipt evidence.
- Bound action and containing-block execution time to intents; receipts no longer expire with their intent window.
- Added idempotent observation replay and synchronous reorg evidence across repeated observations.
- Added browser-local Ed25519 receipt verification and historical public-key registry file support.
- Made receipts immutable in memory/PostgreSQL and fixed persistent worker attempt accounting.
- Fixed atomic-amount form validation and the self-contained receipt example.
- Added a three-minute quickstart with API/signing readiness and progress states.
- Added a browser-local audit workspace with outcome, chain and evidence search filters.
- Added portable audit-bundle export containing filtered receipts and available intent/observation context.
- Hardened protocol inputs, receipt identity and verifier key checks.
- Split HTTP interface and added OpenAPI, health checks, idempotency and safe request handling.
- Added PostgreSQL observations/idempotency/job migrations, RPC resilience, CI, container assets and operational documentation.
