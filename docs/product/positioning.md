# PriorSeal product position

## Product

PriorSeal gives one Agent action an explicit, bounded authorization and a portable receipt that links that authorization to an execution PriorSeal observed. The individual wallet owner is the principal. Agent developers integrate the API and SDK; the integrator keeps execution and transaction signing in its own system.

The product is one workflow: **Verified Action**. Seal, Witness, Match, and Review name the stages that produce and check its evidence; they are not separate products.

## Core workflow

1. The Agent proposes one exact action for one individual principal.
2. PriorSeal prepares a short-lived authorization for that action.
3. The individual reviews and signs it with their own EVM or Solana wallet.
4. PriorSeal validates the signature and records acceptance and configured ordering evidence.
5. The integrator submits the authorized transaction through its own execution path. PriorSeal never signs or broadcasts it.
6. PriorSeal observes the EVM transaction or Solana transaction, compares supported fields with the authorization, and issues a signed receipt.
7. The Agent, user, or reviewer independently checks the receipt using an issuer key trusted through a separate source.

## Supported action boundary

- **EVM transfer:** match the supported sender, recipient, asset, amount, chain, and timing evidence.
- **EVM exact call:** bind the chain, executor, nonce, target, calldata hash, native value, and supported timing/finality fields. The receipt does not interpret arbitrary contract semantics.
- **Solana transaction:** bind the complete compiled transaction message, including resolved address-table inputs where applicable, then observe its signature and execution/finality state.
- **Authorizers:** EIP-712 for individual EVM wallets, Solana Ed25519 for individual Solana wallets, and EIP-1271 only when a deployment explicitly configures the required EVM RPC verification.
- **Ordering evidence:** issuer acceptance, RFC 3161 timestamp, configured witness quorum, or a verified transparency anchor according to the deployment profile. The receipt records which mode was used.

A transaction hash is not proof by itself. `COMPLIANT` describes only the supported field comparison. Execution status is a separate claim. Pending, unavailable, reverted, reorged, or ambiguous observations cannot be presented as compliant. A receipt captures an observation at issuance time; later chain reorganizations may change the current canonical view.

## Explicit non-goals

PriorSeal does not custody assets or keys, sign or broadcast the subject transaction, run a wallet, choose an investment, enforce an external risk decision, or guarantee economic outcomes. A single-use authorization is not a recurring or unattended trading mandate.

PriorSeal is for individual principals and Agent integrations. Organization principals, team consoles, SSO, RBAC, approval chains, and organization-wide retention are outside the product.

New issuance and observation do not support Hyperliquid venue orders, ERC-4337 user operations, Safe account execution, or EIP-7702 delegation. Existing receipts that contain those historical profiles remain verifiable offline; that compatibility does not make those profiles current product support.

ERC-8004 identity/reputation evaluation, wallet-guard state machines, Evidence Passport packaging, and agent-framework-specific adapters are outside the product. An Agent may bind its own proposal digest as context, but PriorSeal does not identify, rank, or attest to the Agent.

## Service billing

A service charge, including an x402 payment or Agent credit debit, pays only for PriorSeal API work. It does not grant permission over the subject-chain action. The individual principal's signature is the authority for that action.

Public x402 checkout sells one Standard Action service-credit pack to an authenticated Agent account. The receipt Review bundle is available directly from the receipt route and does not require a separate export payment. Billing and API delivery support the same Verified Action workflow; they do not create another action protocol, custody service, or organization product.

## Go-to-market sequence

The next product milestone is evidence that Match correctly relates a real integrator-submitted EVM or Solana transaction to its signed authorization, followed by one real Agent integration and a review of its operating and billing model. No customer, pilot, or production result is claimed until it has been demonstrated. Do not add protocol or distribution layers before that evidence identifies a concrete gap.
