# Telegram bot: four-scenario product and rollout

This document describes the four-scene read-only Telegram product. English is the default display language; users can switch to Simplified Chinese with the menu button or `/language`, and the preference is saved per Telegram account. User-facing flows show price and available balance before confirmation. Polymarket quote confirmations last up to two minutes; lending, perp, and DEX confirmations last seven days. Current market data is fetched after confirmation. Old JSON commands and transaction-bound Mini Apps remain disabled. New scenario release is conditional on Insight and PriorSeal production deployments and the production secret/DB checks described below.

The product does not create PriorSeal authorizations and does not connect to wallets, sign, place orders, submit transactions, or relay user transactions.

| Scenario | User entry | Insight role | PriorSeal role | Current state |
| --- | --- | --- | --- | --- |
| Polymarket | `/start` → **Assess Polymarket**; send an event/market link or use `/check <link|slug|ID> [outcome]` | Assess an open binary market and selected outcome | Verify signed decisions and evidence | Event links list open child markets; market outcomes and quote/balance are shown before confirmation |
| Multichain lending | Menu → guided Mini App | Assess reviewed deployments on Base, Polygon, Arbitrum, BNB Chain, Monad, and HyperEVM using caller-declared post-action collateral and debt | Verify signed assessment evidence | Assessment-only; linked Insight account required; no wallet reads; exact market references required where the guard needs them |
| Hyperliquid perps | Menu → guided Mini App | Assess caller-declared BTC/ETH size and margin with live venue/oracle context | Verify signed assessment evidence | Assessment-only; linked Insight account required |
| DEX swap | Menu → guided Mini App | Assess input amount and direction for one of eight reviewed routes across Base, BNB Chain, and Monad | Verify signed assessment evidence | Assessment-only; no recipient or calldata |

## Hard boundary

The Telegram Worker and Mini Apps may collect assessment inputs, call Insight, verify signed decisions, and display or retain read-only evidence. They must not create wallet authorization, connect to a wallet, sign, broadcast, place, modify, cancel, forward, or relay a user's transaction or order. They must not retain wallet secrets or exchange credentials. A verdict of `ALLOW` is an assessment result only; it is not permission to execute. Any action the user chooses to take happens independently outside this Telegram integration.

PriorSeal's separate authorization and execution-verification products remain outside these assessment flows. The Telegram integration never signs, submits, broadcasts, or relays a user's transaction or order. The review Mini App does not accept imported unsigned order artifacts.

## Polymarket

- `/start` and `/menu` open the four-scenario menu. Send a Polymarket event or market URL directly, or use `/check <event/market link|slug|ID> [outcome]`. A market URL loads that market's two actual outcomes. An event URL lists its currently open, tradable child markets in pages; choose one child market, then choose Yes or No. A bare slug or ID can be entered with `/check`.
- The menu also links to Insight's native event explorer and open-position viewer. Those pages open on Insight directly; public account addresses are entered there and are never sent to the Telegram Worker.
- The outcome picker displays the question and market ID. Selecting an outcome fetches a live CLOB midpoint and tick size, then shows the Insight assessment price and linked-account available balance. A separate confirmation starts the signed read-only assessment. The quote expires within 120 seconds; the bot refreshes market state, quote, price, and balance before running. A price move greater than one market tick or a price/balance change discards the old quote and requires a new confirmation.
- Outcome-specific assessments use Insight's generic binary-market evaluator and bind the signed result to the exact child market ID and outcome. Polymarket represents multi-option events as grouped binary markets, so the bot never adds child-market probabilities together or treats them as exhaustive. Event lists contain only open child markets with two tradable outcomes; very large event records are bounded and the user can fall back to a direct child-market link.
- The Worker records only successful confirmation-to-Telegram-delivery duration, without Telegram IDs or request contents. Samples are retained for 30 days (up to 10,000); after 1,000 samples, the reserve is `ceil(P99.9 × 1.5)`. The latency-derived reserve remains a separate bounded safeguard for legacy short-window price contracts.
- If the signed assessment's outcome probability moves more than one market tick from the confirmed midpoint, it is not delivered; linked charges are refunded, sponsored reservations are released, and the user must review a fresh quote. The user never prepares or copies expiring timestamps.
- Polymarket requests are private-chat-only. A failed assessment returns a retry/menu action and never asks the user to edit a timestamp.
- One successful sponsored sample is available before linking, limited to one per Telegram account and a global ceiling of 200 Insight credits per UTC calendar month (currently at most ten samples at 20 credits each). This pilot subsidy is available only to the configured private beta allowlist; it fails closed if current pricing or the shared budget is unavailable. `/link` opens a 15-minute one-time confirmation on the authenticated Insight website. `/account` reports linked status and credits; `/usage` lists the last ten billed assessments; `/privacy` opens the privacy notice; `/help` and `/cancel` explain or exit the flow; `/unlink` removes the association. Linked successful assessments consume the user's Insight credits idempotently; failed assessments and undelivered trials release their reservations.
- `/evidence <market-id>` requires a linked Insight account, explicit confirmation, and a reviewed BLS macro-market binding. It charges only after signed evidence is verified, retains only the signed artifact for up to 30 days, and compensates failed delivery. `/evidence-record <record-id>` rechecks the commitment; retrieval is not a fresh assessment.
- This bot does not create or manage CLOB orders.

## Multichain lending

The Telegram menu opens the standalone `/telegram/scenarios?scenario=base_lending` Mini App. It collects network, protocol, action, assets, caller-declared post-action collateral/debt values, and protocol-specific market references. It exposes the EVM, Monad, and HyperEVM protocol deployments already supported by Insight's read-only lending guards: Aave, Compound, Morpho, Moonwell, Venus, Lista Moolah, Euler, Dolomite, Fluid T1, and HyperLend. Morpho/Lista require a market ID; Euler/Fluid require a market or vault address; Euler borrowing also requires the collateral vault; Dolomite requires collateral/loan market IDs and an account number. Fluid T1 is supply-only. The bot repeats the network, protocol, values, and market reference with current price and available balance before asking for confirmation. It does not read an address or a user's actual wallet position and returns the signed guard result without calldata, a transaction envelope, or wallet interaction. The legacy `/lending` text command remains available for existing users.

## Hyperliquid perps

The Telegram menu opens the standalone `/telegram/scenarios?scenario=hyperliquid_perps` Mini App. Users select BTC/ETH, long/short, notional, and margin. The bot repeats these inputs with price and available balance before a separate confirmation that expires after seven days. Current venue and oracle data are collected after confirmation. All position values are caller-declared. The signed report has no IOC expiry, order envelope, signature request, or exchange authorization. The legacy `/perp` text command remains available.

## DEX swap

The Telegram menu opens the standalone `/telegram/scenarios?scenario=dex_swap` Mini App. Users choose a reviewed route, direction, and input amount. The bot repeats those inputs with price and available balance before confirmation; current quote and risk evidence is read after confirmation. It never collects a recipient or constructs approval/swap calldata. The result remains an assessment and does not claim to assess a transaction-specific slippage limit or execution outcome. The legacy `/swap` text command remains available for its two Base Aerodrome routes.

The Mini App enables these reviewed profiles:

- `base-aerodrome-slipstream-weth-usdc-cl100`
- `base-aerodrome-slipstream-usdc-usdt-cl1`
- `base-weth-usdc`
- `base-uniswap-v3-weth-usdc-500`
- `base-pancakeswap-v3-usdc-usdt`
- `bnb-pancakeswap-v3-usdt-usdc`
- `bnb-pancakeswap-v3-usdt-wbnb`
- `monad-wmon-usdc`

Settlement verification of a user-performed trade is outside this Telegram product and must not be offered by the bot.

## Account, trial, billing, and release gates

All three scenarios require a linked authenticated Insight account and use its existing credit wallet. The account screen shows current price and available credits before confirmation. Prepared confirmations are private-chat-bound, single-use, and available for seven days. The market read and assessment are performed only after confirmation. Charges are idempotent and scene-labelled; failures, signature-verification failures, and undelivered report files invoke an idempotent compensation route. Signed reports declare a 30-day validity window; after it, their signature remains historical evidence of the snapshot, not a current assessment.

Each scene returns only a signed read-only report. A successful `ALLOW` remains a risk assessment, never transaction authorization. Production release additionally requires the Worker’s Ed25519 request-signing private key, the pinned Insight verification key, Supabase migration `telegram_readonly_scenarios`, and a smoke check that `/start`, account pricing, scenario confirmation, assessment signature verification, billing, and refund behavior are coherent. If any check is unavailable, that scene must fail closed and must not be described as live.

## Operations and data handling

The Worker uses webhook verification, the configured private beta allowlist, and per-chat request limits. Keep `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_INTEGRATION_PRIVATE_KEY`, `INSIGHT_API_KEY`, and the chat allowlist in Worker secrets. Insight pins only the matching public verification key; no shared integration secret is needed in Vercel. Do not log request bodies, wallet keys, API keys, link tokens, or bot credentials; failure logs contain only bounded reason codes.
