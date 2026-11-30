# Multichain lending Telegram assessment

## Current model

The former transaction-bound lending flow is retired: its legacy Worker endpoint returns `410 Gone`. It is not part of the current Telegram scenario path. The guided Mini App now collects read-only assessment inputs for reviewed lending deployments. Production availability must be established through the release gates in [the four-scene rollout](telegram-four-scenes.md); source code alone is not evidence that the Bot is live.

## Assessment contract

- The user selects a reviewed network, protocol, action, assets, and any market or vault references required by that protocol.
- Collateral and debt amounts describe the user's estimate after a hypothetical action. The Bot does not read the user's wallet or claim to simulate protocol execution.
- Current protocol parameters and oracle evidence are read only after the user confirms the displayed inputs, price, and credit cost.
- Every protocol/network pair has an explicit server-side schema and reviewed deployment mapping. Unsupported combinations, unknown markets, stale data, and inconsistent sources fail closed.
- The signed result binds the selected scenario and input fields. PriorSeal verifies the signed assessment before displaying or attaching it.
- The response contains no wallet authorization, transaction envelope, calldata, or execution result. `ALLOW` is an assessment only.

## Security boundary

No wallet connection, wallet authorization, signature request, transaction construction, submission, relay, position read, or transaction reconciliation is part of this assessment flow. A verdict of `ALLOW` is not an instruction or permission to act.
