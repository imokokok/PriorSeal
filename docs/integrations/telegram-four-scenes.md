# Telegram bot: four-scenario product and rollout

This document describes the four-scene Telegram product. English is the default display language; users can switch to Simplified Chinese with the menu button or `/language`, and the preference is saved per Telegram account. User-facing flows show price and available balance before confirmation. Polymarket quote confirmations last up to two minutes; lending, perp, and DEX confirmations last seven days. Current market data is fetched after confirmation. The Bot never signs or broadcasts; the reviewed EVM swap flow may return expiring unsigned calls for the user to inspect in their wallet.

The product does not create PriorSeal authorizations, connect to wallets, or act on wallet or exchange credentials. It does not sign, place orders, submit transactions, or relay user transactions.

| Scenario | User entry | Insight role | PriorSeal role | Current state |
| --- | --- | --- | --- | --- |
| Polymarket | `/start` → **Assess Polymarket**; send an event/market link or use `/check <link|slug|ID> [outcome]` | Assess an open binary market and selected outcome | Verify signed decisions and evidence | Event links list open child markets; market outcomes and quote/balance are shown before confirmation |
| Kalshi | `/start` → **Assess Kalshi**; send a Kalshi market link or use `/kalshi <ticker>` | Assess open binary markets and the selected YES/NO side | Verify the signed Kalshi Guard decision | Shows YES/NO quotes, cost, and balance before confirmation; rejects non-binary markets; no forecasts or orders |
| Multichain lending | Menu → guided Mini App | Assess reviewed deployments on Base, Polygon, Arbitrum, BNB Chain, Monad, and HyperEVM using caller-declared post-action collateral and debt | Verify signed assessment evidence | Assessment-only; linked Insight account required; no wallet reads; exact market references required where the guard needs them |
| Perpetuals | Menu → guided Mini App | Assess reviewed markets on Hyperliquid, Synthetix/Base, Aster/BNB Chain, Perpl/Monad, and Drift/Solana | Verify signed assessment evidence | Caller-declared size and margin; live venue/oracle evidence; no order signing or submission |
| DEX swap | Menu → guided Mini App | Nine reviewed route options across Base, BNB Chain, and Monad; six support exact pre-signing Guard | Verify signed assessment evidence | Exact amount, recipient, quote freshness, slippage, price impact, TWAP/reference checks; returns unsigned approval/swap calls only |

## Hard boundary

The Telegram Worker and Mini Apps may collect assessment inputs, call Insight, verify signed decisions, and display or retain evidence. The EVM DEX Guard can prepare exact unsigned approval/swap calls; these are not authorization. The Bot must not connect to a wallet, sign, broadcast, place, modify, cancel, forward, or relay a user's transaction or order. It must not retain wallet secrets or exchange credentials. A verdict of `ALLOW` is a risk result only; users must inspect the exact recipient, token, calldata, amount, slippage and expiry in their wallet and independently decide whether to sign.

PriorSeal's separate authorization and execution-verification products remain outside these assessment flows. Exact transaction authorization and settlement verification are not performed by this Telegram integration.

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

## Kalshi

- Send a `kalshi.com/markets/...` link directly, or use `/kalshi <ticker>`. The bot validates the ticker with Kalshi's public market API and only accepts an open binary market. Scalar markets and malformed or stale market responses fail closed.
- The bot displays the market title and YES/NO bid and ask, then asks the user to select one side. It shows the selected-side reference price, assessment price, available balance, and close time before requesting explicit confirmation. The confirmation expires after two minutes; before assessment, the bot refreshes the Kalshi quote and requires a new confirmation if it moves by more than one cent.
- After confirmation, Insight evaluates the selected Kalshi market using the `kalshi-prediction-mainnet` Guard. Telegram accepts only a signed decision whose hash, trusted key, ticker, action, and short validity window verify. Linked assessments use the existing Telegram billing flow; eligible allowlisted users may use the one-time sponsored sample.
- The report labels the probability as a Kalshi venue quote. Kalshi's official API-declared settlement metadata is not independently recomputed. The bot does not forecast, recommend a side, connect a wallet, create an order, or submit a transaction.

## Multichain lending

The Telegram menu opens the standalone `/telegram/scenarios?scenario=base_lending` Mini App. It collects network, protocol, action, assets, caller-declared post-action collateral/debt values, and protocol-specific market references. It exposes the EVM, Monad, and HyperEVM protocol deployments already supported by Insight's read-only lending guards: Aave, Compound, Morpho, Moonwell, Venus, Lista Moolah, Euler, Dolomite, Fluid T1, and HyperLend. Morpho/Lista require a market ID; Euler/Fluid require a market or vault address; Euler borrowing also requires the collateral vault; Dolomite requires collateral/loan market IDs and an account number. Fluid T1 is supply-only. The bot repeats the network, protocol, values, and market reference with current price and available balance before asking for confirmation. It does not read an address or a user's actual wallet position and returns the signed guard result without calldata, a transaction envelope, or wallet interaction. The legacy `/lending` text command remains available for existing users.

## Hyperliquid perps

The Telegram menu opens the standalone `/telegram/scenarios?scenario=hyperliquid_perps` Mini App. Users select a supported venue/market, long/short, notional, and margin. The current reviewed set is Hyperliquid BTC/ETH, Synthetix Base BTC/ETH/SOL/XRP/DOGE/PEPE, Aster BNB BTC/ETH, Perpl Monad BTC/ETH/SOL/MON, and Drift Solana BTC/ETH/SOL. The Bot repeats the selected inputs with price and available balance before a separate confirmation that expires after seven days. Current venue and oracle data are collected after confirmation. All position values are caller-declared; the signed report does not read account positions or create an order. Exact order binding remains available through each venue's Guard/API where implemented, but Telegram does not yet collect or authorize those order payloads. The legacy `/perp` text command remains available for its Hyperliquid lane.

## DEX swap

The Telegram menu opens the standalone `/telegram/scenarios?scenario=dex_swap` Mini App. Users choose a reviewed route, direction, input amount and (on Guard-enabled routes) their wallet recipient. The bot repeats these inputs with price and available balance before confirmation; current quote and risk evidence is read after confirmation. Aerodrome Slipstream on Base, PancakeSwap V3 on Base/BNB Chain, and PancakeSwap V3 on Monad use the exact Guard to check quote freshness, min-out/slippage, price impact, TWAP/reference deviation and recipient binding, then return unsigned approval/swap calls with a short validity window. Two legacy Uniswap quote routes remain quote-only. Solana Orca exact-transaction Guard and settlement verification are not exposed in Telegram because the current Mini App has no wallet transaction-import/signing flow. The legacy `/swap` text command remains available for its two Base Aerodrome routes.

The Mini App enables these reviewed profiles:

- `base-aerodrome-slipstream-weth-usdc-cl100`
- `base-aerodrome-slipstream-usdc-usdt-cl1`
- `base-weth-usdc`
- `base-uniswap-v3-weth-usdc-500`
- `base-pancakeswap-v3-usdc-usdt`
- `bnb-pancakeswap-v3-usdt-usdc`
- `bnb-pancakeswap-v3-usdt-wbnb`
- `monad-wmon-usdc`
- `monad-pancakeswap-v3-wmon-usdc-500`

The exact calldata and full signed assessment are attached as evidence. Settlement verification of a user-performed trade remains outside this Telegram product and must not be offered by the bot.

## Account, trial, billing, and release gates

All three scenarios require a linked authenticated Insight account and use its existing credit wallet. The account screen shows current price and available credits before confirmation. Prepared confirmations are private-chat-bound, single-use, and available for seven days. The market read and assessment are performed only after confirmation. Charges are idempotent and scene-labelled; failures, signature-verification failures, and undelivered report files invoke an idempotent compensation route. Signed reports declare a 30-day validity window; after it, their signature remains historical evidence of the snapshot, not a current assessment.

Each scene returns a signed assessment. An EVM swap `ALLOW` may additionally carry expiring unsigned calls, but is never transaction authorization. Production release additionally requires the Worker’s Ed25519 request-signing private key, the pinned Insight verification key, Supabase migration `telegram_readonly_scenarios`, and a smoke check that `/start`, account pricing, scenario confirmation, assessment signature verification, billing, and refund behavior are coherent. If any check is unavailable, that scene must fail closed and must not be described as live.

## Operations and data handling

The Worker uses webhook verification, the configured private beta allowlist, and per-chat request limits. Keep `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_INTEGRATION_PRIVATE_KEY`, `INSIGHT_API_KEY`, and the chat allowlist in Worker secrets. Insight pins only the matching public verification key; no shared integration secret is needed in Vercel. Do not log request bodies, wallet keys, API keys, link tokens, or bot credentials; failure logs contain only bounded reason codes.
