# Insight × PriorSeal Telegram Bot

## Product boundary

The Bot is one Telegram entry for two independently usable product systems and one optional combined workflow. **Insight Pre-Trade** checks decision evidence before an action across prediction markets, lending, perpetuals, and reviewed DEX routes. **PriorSeal Verify Action** binds a user's authorization for one specific action to post-execution evidence. The combined workflow may attach an Insight report to a PriorSeal action request, but each product verifies its own evidence. Insight assessment credits, when applicable, are handled when the assessment is generated; attaching that report does not charge Insight again. The action request separately shows the PriorSeal service fee payer and the user's wallet gas. A signed Insight report is not a PriorSeal Verified Action, and its commitment does not prove that an integrator enforces an Insight policy.

An optional action handoff is available only when its Worker secrets, public origins, pinned PriorSeal issuer key, and explicit private chat allowlist are configured. A user can start an action directly with `/authorize`; a trusted server can use the integration API. The Bot sends a short-lived link to PriorSeal Web. The human user reviews the exact call and signs a one-use authorization in an EIP-1193 wallet. After PriorSeal accepts it, the same wallet can submit the exact transaction after a second explicit confirmation in the wallet UI. PriorSeal Web reports the transaction hash through the scoped handoff capability. The Bot never receives a wallet secret, signs, or broadcasts. It asks PriorSeal to observe the transaction, verifies the included native evidence bundle against its statically pinned issuer key, and delivers a locally verified Action Evidence Passport in the Telegram private chat. When an Insight report is attached, the Passport also verifies that report against Insight's separately fetched public key registry and confirms its SHA-256 commitment is present in the wallet-signed authorization.

The Bot does not run continuous alerts or accept x402 payments. An action handoff is not enabled in production merely because this code exists; the Bot, PriorSeal API, portal, allowlist, and keys must all be configured and smoke-tested together. The human user can start a request with `/authorize` and submits the call from their own EIP-1193 wallet. No separate Agent product or custodial executor is required.

## Telegram menu and user flow

English is the default until a user chooses a language. `/start` and `/menu` open a short product home with four choices: **Insight Pre-Trade**, **PriorSeal Verify Action**, **Use both**, and **Account & settings**. The language button switches between English and Simplified Chinese and stores that user's preference.

- **Insight Pre-Trade** opens four scenarios: prediction markets, lending protocols, DEX swap, and perpetuals. Prediction markets then branches into Polymarket or Kalshi. The Bot asks for the relevant link or form inputs, shows the quote and cost, waits for confirmation, and fetches the fresh assessment only after confirmation.
- **PriorSeal Verify Action** explains the one-action authorization and evidence flow. The action handoff button appears only when the deployment passes its readiness checks. Receipt verification remains available at all times.
- **Use both** describes the optional sequence: run Insight, then attach its signed report to a PriorSeal request when useful. PriorSeal separately verifies the action authorization and execution evidence; an Insight result never approves or authorizes a transaction.
- **Account & settings** groups Insight account linking, credits, recent usage, privacy, and language controls.

Inline navigation edits the current menu message when Telegram permits it, so moving between product and scenario pages does not append a new menu at each step. `/start`, `/menu`, `/help`, `/language`, `/account`, `/usage`, `/privacy`, `/authorize`, and `/cancel` are the concise BotFather command set. Scenario-specific commands such as `/check`, `/kalshi`, `/lending`, `/perp`, and `/swap` remain supported for direct users but are not promoted as top-level product categories.

## Data ownership

- Insight owns account links, credits, assessment records, and usage billing. The Bot calls the existing `/api/telegram/*` endpoints through the `INSIGHT_WEB` service binding; it does not connect directly to an Insight database. P3 owns the Insight database cutover and migration lineage.
- The Bot's existing `TelegramBotState` Durable Object stores Telegram update deduplication, short-lived quotes and confirmations, and bounded action-handoff state. Its expiry rules make this integration state; it is not the authoritative account, credit ledger, authorization, or receipt database.
- PriorSeal owns action authorization, execution observation, and signed receipt evidence through its current API and database. The Bot stores only the handoff data needed to complete its flow and verifies the returned evidence before delivery.
- The combined flow attaches a signed Insight report only when requested. Avoid adding a second permanent copy or per-message database writes; keep Bot-side copies within the existing expiry policy.

## PriorSeal action handoff API

The optional server integration routes require `Authorization: Bearer <TELEGRAM_ACTION_INTEGRATION_SECRET>` and should be called only by a trusted server. Never send this credential to Telegram or browser code. The action request must target a positive Telegram user ID present in `ALLOWED_CHAT_IDS`; wildcards are rejected. A user can create the same validated handoff directly in a private Bot chat with `/authorize`, without an integration bearer.

### Create an action request in Telegram

Send `/authorize` followed by one JSON object containing a `transaction`. The Bot takes the Telegram user ID from the private chat, generates request and intent IDs, defaults the authorization expiry to one hour, and applies the configured chain allowlist, per-user limit, and the same strict parser used by the server integration route. After a successful `/lending`, `/perp`, or `/swap` assessment, the Bot includes an `insightAssessmentRecordId` hint. Supplying that ID explicitly attaches the still-valid signed report to the action request; it does not sign or submit a transaction.

```json
{"transaction":{"chainId":8453,"from":"0x1111111111111111111111111111111111111111","to":"0x2222222222222222222222222222222222222222","nonce":"7","value":"0","data":"0xa9059cbb"},"constraints":{"minConfirmations":12},"insightAssessmentRecordId":123456}
```

`insightAssessmentRecordId` is optional and belongs to the same Telegram user. The Bot stores the un-attached scenario report only until its validity window ends (and at most 30 days), then rejects it. Once attached to an action, a separate signed-report copy is retained until 30 days after the requested authorization expiry so delayed finality can still produce the evidence passport after the transaction payload is erased at authorization expiry. The Web review page shows the scenario, verdict, attester, assessment hash, and validity window before wallet signing. A signed report and its context commitment do not establish that the integrator enforces an Insight recommendation or policy gate.

Optional top-level fields are `asset`, `amount`, `expiresAt`, `constraints`, and `contextCommitments`. Asset and amount are descriptive metadata; they do not validate token transfers, price, output, or slippage. The Bot creates no request if the JSON, sender, chain, expiry, constraints, private-chat allowlist, or deployment configuration is invalid.

### Create an action request

`POST /integration/v1/action-requests`

```json
{
  "requestId": "agent-run-2026-12-03-01",
  "telegramUserId": 145034722,
  "intentId": "payment-approval-01",
  "transaction": {
    "chainId": 8453,
    "from": "0x1111111111111111111111111111111111111111",
    "to": "0x2222222222222222222222222222222222222222",
    "nonce": "7",
    "value": "0",
    "data": "0x"
  },
  "asset": "eip155:8453/native",
  "amount": "0",
  "expiresAt": 1796300000,
  "constraints": {
    "minConfirmations": 12,
    "finalityRequirement": "CONFIRMATIONS",
    "maxToleratedReorgDepth": 2,
    "maxGasUsed": "250000"
  },
  "contextCommitments": [],
  "insightAssessment": {
    "request": { "scenario": "base_lending", "input": { "protocolId": "example" } },
    "decision": { "schema": "insight.telegram-scenario-assessment.v2" }
  }
}
```

The abbreviated `decision` in this example is shape-only; it must be replaced with the complete signed Insight decision and cannot be submitted as written. The `insightAssessment` object is an optional signed attachment. The service rejects it unless the Insight signature, attester key, validity window, and request binding verify against `https://www.oracleinsight.xyz/.well-known/oracle-keys.json`. It hashes the canonical report bytes with SHA-256 and adds the digest as the `insight.telegram-assessment.v1` context commitment before the EIP-712 intent is prepared. The portal receives only a verified summary; the report itself is bundled into the returned Action Evidence Passport.

The `expiresAt` number above is illustrative; replace it with the current Unix time plus no more than 86,400 seconds. `requestId` is the caller's idempotency key. Reusing it with the same request returns the existing state; changing the payload returns `409`. Requests must expire within 24 hours, are limited to five per Telegram user per hour, and an unused review link expires after at most 10 minutes. After the user accepts the authorization, its short-lived reporting capability remains valid only until the authorization expires. The server validates and canonicalizes every field before messaging the user.

### Read action status

`GET /integration/v1/action-requests/{requestId}?telegramUserId=145034722`

The response reports `PENDING`, `AUTHORIZED`, `OBSERVING`, `RECEIPT_VERIFIED`, `FAILED`, or `EXPIRED`, plus the intent hash, authorization and observation identifiers, receipt ID, outcome, and whether the receipt was delivered. `RECEIPT_VERIFIED` means the receipt signature and request binding passed local verification; the receipt's outcome and compliance fields separately describe execution. It never returns the browser handoff token or integration credential.

### Submit an execution reference

After the user submits through their wallet, PriorSeal Web calls this browser endpoint with the transaction hash:

`POST /telegram/action-handoffs/{requestId}/execution`

It requires the exact PriorSeal portal `Origin` and the short-lived `X-Telegram-Action-Handoff` header from the review link. The bearer integration credential is never sent to the browser. The same transaction can instead be reported by a trusted server caller through:

`POST /integration/v1/action-requests/{requestId}/execution`

```json
{
  "telegramUserId": 145034722,
  "chainId": 8453,
  "txHash": "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
}
```

The chain must match the signed intent. A request can bind only one transaction hash; a different hash returns `409`. Pending finality returns `202` and an observation job ID. PriorSeal Web checks the same transaction every 15 seconds for up to five minutes while the page remains open; checking again never broadcasts another transaction. If PriorSeal does not provide a trackable job ID, the endpoint returns `503` and requires operator attention; do not resubmit the transaction. Delivery uses the `includedEvidenceBundle` from the metered observation response and its idempotent recovery path; the Bot does not call the standalone x402 bundle export. Before sending, it builds and verifies an Action Evidence Passport against the pinned PriorSeal key and, when attached, Insight's public key registry and signed authorization-context commitment. Non-final, rejected, mismatched, or unverifiable results are never represented as a verified Passport.

The wallet handoff browser endpoints accept requests only from the exact configured PriorSeal portal origin. The browser receives only the public transaction scope and short-lived capability; it never receives the integration bearer or PriorSeal API key.

## Assessment flow

1. `/menu` opens the product home. The user selects Insight Pre-Trade, then one of four scenarios; prediction markets branches to Polymarket or Kalshi. Scene buttons check linked-account access, current scene price, and available credits before opening the Mini App.
2. Telegram `web_app_data` is untrusted and validated against server-side field, route, address, and protocol allowlists. Optional public-address reads are one-time and only appear in supported forms.
3. The Bot rechecks account access, price, balance, and request scope, then asks for one-time confirmation. Market and route previews are timestamped and are not assessment evidence.
4. Only after confirmation does the Bot fetch fresh assessment data from Insight. It verifies the signed result and binds it to the submitted request before reporting the result, its limitations, source timestamps, and actual charge.
5. If a result cannot be verified or delivered, the existing idempotent billing/refund path handles that assessment. This does not authorize or execute a blockchain transaction.

`/unlink` clears pending assessment and action-link state. It does not delete completed Insight billing, accepted PriorSeal authorization records, or saved receipts. Un-attached scenario reports are deleted at signed expiry (at most 30 days). For an unaccepted action, the transaction payload is cleared when its unused review link expires; after acceptance, the full transaction payload is cleared at authorization expiry while the separate attached signed report and Bot-side action status metadata are retained until 30 days after that expiry. Telegram and PriorSeal apply their own retention policies to delivered messages and signed receipts. Verified BLS source evidence is kept by the Bot for up to 30 days.

Quote-preview expiry, assessment collection time, signed-report windows, one-time action-link expiry, authorization expiry, and chain finality are separate time concepts. A historical report or authorization window does not guarantee that market data remain fresh or that a transaction is safe.

Assessment replies put the conclusion, main reasons, input summary, and source timestamp first. Additional verification details expand in place for text results; scenario assessments keep the first view concise and attach the complete signed evidence JSON for users who want the full report.

## Commands and account controls

- `/start`, `/menu`, `/help`, `/language`
- `/authorize <transaction JSON>` to create your own wallet action request
- `/check` for Polymarket and `/kalshi` for supported Kalshi markets; both belong to the prediction-markets scenario
- `/lending`, `/perp`, `/swap` for supported scenario inputs
- `/account`, `/usage`, `/link`, `/unlink`, `/privacy`, `/cancel`

Only the concise core command set is registered in BotFather. The additional direct commands remain available when typed manually.

The private-chat allowlist applies to assessments and action requests. `/cancel` clears pending Bot-side confirmations and unapproved action requests. The user reviews the action in PriorSeal Web, signs the one-use authorization, then confirms the exact transaction in the same wallet. The Bot observes and verifies; it does not sign or broadcast.

## Deployment configuration

Keep all values below in server-side Worker secrets or protected deployment variables. The public key is not secret, but its pin must be provisioned out of band and must not be accepted from the receipt or a key registry.

- Existing Bot/Insight secrets: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `WEBHOOK_SETUP_SECRET`, Insight API credentials, signing material, and key-registry configuration.
- Action handoff: `TELEGRAM_ACTION_PUBLIC_ORIGIN` (HTTPS custom domain under `priorseal.xyz`), `TELEGRAM_ACTION_PORTAL_ORIGIN` (the exact browser origin, normally `https://priorseal.xyz`), `TELEGRAM_ACTION_ALLOWED_CHAIN_IDS` (comma-separated chain IDs enabled by the PriorSeal deployment), and a private `ALLOWED_CHAT_IDS` list. Do not use `*`. The action-request route stays disabled until the chain list is explicitly configured, and rejects requests for other chains before messaging the user. Add `TELEGRAM_ACTION_INTEGRATION_SECRET` only if a trusted server will use the optional integration API.
- Metered action service: configure `PRIORSEAL_AGENT_API_KEY` as a Cloudflare Worker secret for an active, funded PriorSeal Agent Credits account. The bot reads the public `verified_action` quote and checks that the account can cover authorization acceptance plus execution observation before creating a wallet handoff. It refuses the request if the credential, product quote, or current balance cannot be verified. The quoted service fee is committed into the signed authorization context and is paid by the integration account; network gas is separate and paid from the user's wallet. The Telegram bot does not accept x402 payment, and the Agent API key never goes to the browser.
- Wallet acceptance: the browser prepares the authorization and asks the user's EIP-1193 wallet to sign. Only the signed authorization POST is proxied through the Telegram Worker, which adds its private Agent credential and idempotency key before forwarding it to PriorSeal. The Bot does not sign or broadcast transactions; the user submits the exact reviewed transaction in the wallet as a separate step.
- PriorSeal service: `PRIORSEAL_API_BASE_URL` (HTTPS API origin), and `PRIORSEAL_AGENT_API_KEY` when the deployment meters these API routes.
- Receipt trust pin: `PRIORSEAL_RECEIPT_ISSUER`, `PRIORSEAL_RECEIPT_KEY_ID`, and `PRIORSEAL_RECEIPT_PUBLIC_KEY_PEM`.

The portal origin must match the deployed site's final origin exactly. The action API public origin must be a PriorSeal-controlled HTTPS custom domain because the Web client rejects other hosts. The issuer and key ID must match the public key provisioned out of band. Rotate the pin deliberately with a coordinated deployment.

The project uses the Node version in `.node-version`. Build the SDK before Worker bundling (`npm run sdk:build`); then run the Bot and Web type checks and focused action-handoff tests. Production readiness still requires valid Worker secrets and allowlist, a working custom domain, and a live smoke test. A menu/webhook smoke test does not establish real Telegram wallet authorization and transaction-observation E2E; that E2E remains deferred and is not claimed as passed by this release. The user creates the request in the Bot, signs and submits from their EIP-1193 wallet, and keeps PriorSeal Web open while it checks pending finality. This README describes the code contract, not a live deployment or a passed full action-flow readiness check.
