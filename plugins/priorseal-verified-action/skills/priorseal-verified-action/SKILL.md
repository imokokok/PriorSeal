---
name: priorseal-verified-action
description: Use PriorSeal MCP to prepare a bounded authorization for an onchain Agent action, then observe execution and review its portable evidence. Use when the user asks to authorize, execute through their own Agent runtime, or verify a supported EVM or Solana action with PriorSeal.
---

# PriorSeal Verified Action

Use the PriorSeal MCP tools to connect one exact, principal-approved action to its later observed execution and receipt. First call `priorseal_get_capabilities`; use only action and evidence profiles the live deployment reports.

## Prepare and present the action

1. Collect the exact intent required by the selected supported profile. Do not fill missing recipients, amounts, calldata, chain identifiers, expiry, executor, or evidence commitments with guesses.
2. Call `priorseal_prepare_controlled_execution` with the complete preparation request. This prepares authorization and returns the deployment capabilities and handoff plan. It does not evaluate the Agent's external policy or authorize execution.
3. Before asking for a signature, show the principal the exact supported action fields, expiry, configured evidence mode, and any known PriorSeal service charge. Explain that a signature authorizes only those bounded fields.
4. Obtain the principal's explicit approval and signature through the host's wallet flow. If the host cannot safely present and collect that signature, stop and hand off the signing payload; do not sign or claim approval.

## Accept, execute, and observe

1. Submit the signed authorization using `priorseal_accept_authorization`. Pass the signed request under `input` and a fresh, unique `idempotencyKey` for this logical acceptance. Reuse that key only when retrying the same request; use a new key for a new action. A metered deployment can require the Agent credential and charge service credits.
2. Before the subject transaction is submitted, the integrator-owned executor must independently enforce its policy and verify that the transaction still matches the signed authorization, is unexpired, and has not already been used. Do not treat PriorSeal acceptance as the submission gate.
3. Only the host's own wallet/executor may sign or submit the subject transaction, and only after the principal approves the exact transaction. PriorSeal MCP never signs or broadcasts it.
4. After the host has submitted the transaction and has its transaction hash, call `priorseal_observe_execution` with the complete observation request and a new unique `idempotencyKey`. Reuse that key only for retries of that observation. If the result is pending, follow the returned next action and read the observation job; do not submit a duplicate transaction or report completion.
5. Retrieve the receipt and evidence bundle with the read tools. `priorseal_get_evidence_bundle` returns a purchase handoff when that resource is paid; it does not include the paid bundle. Verify receipts using issuer keys trusted independently of the receipt and the deployment's convenience verifier.

## Credentials and stop conditions

- For OpenAI plugin installs, connect an EVM or Solana wallet through PriorSeal OAuth when the host requests access. The wallet signs a one-time service login message; it does not authorize or submit the subject-chain transaction. The host keeps OAuth tokens in its protected credential store. For custom clients, an operator-issued `x-priorseal-agent-key` remains supported; never put that key or an OAuth token in a prompt, skill file, source control, or user-visible transcript.
- New wallet accounts start with 0 service credits. Call `priorseal_get_service_credits` before metered actions. The current production Standard Action pack is 12 credits for $0.12 through x402. The balance tool only displays the pack; it does not pay. A user must explicitly use an x402-capable payment client to purchase credits. Do not initiate a payment, imply a free grant, or proceed with a metered action when the account is unfunded.
- Acceptance and observation persist service state and may consume credits. If the host has not already authorized that charge and state change, explain the known cost and ask before making the call.
- Stop when the profile is unsupported, the principal has not signed, the action is expired or mismatched, required evidence is unavailable, or the issuer key is not independently trusted. Do not silently weaken checks, reuse an expired authorization, or switch to a different transaction.
- The package provides PriorSeal MCP and this workflow skill. It does not provide a wallet, transaction executor, risk oracle, or a Bankr `PreparedAction` adapter.
