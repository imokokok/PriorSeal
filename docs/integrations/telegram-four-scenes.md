# Telegram bot: four-scenario product and rollout

This document describes the four core Telegram scenes, alongside the separately added Kalshi market assessment. English is the default display language; users can switch to Simplified Chinese with the menu button or `/language`, and the preference is saved per Telegram account. User-facing flows show price and available balance before confirmation. Prediction-market quote confirmations last up to two minutes; lending and perp confirmations last seven days; DEX parameter confirmations expire after ten minutes. An opted-in public account read adds a ten-minute address-entry token after confirmation; the quote stores no account address and is deleted when the address is submitted or it expires. Current market data is fetched after confirmation. The Bot never prepares wallet calls, signs, or broadcasts.

The product does not create PriorSeal authorizations, connect to wallets, or act on wallet or exchange credentials. It does not sign, place orders, submit transactions, or relay user transactions.

Scenario assessments now carry a signed evidence contract (`insight.telegram-assessment-evidence.v2`). It binds the normalized request, labels user-declared values, and lists source observations with collection time and source age only where the provider reports them. PriorSeal rejects v2 reports whose request hash, provenance schema, source timestamps, chain references, or signature are malformed. `accountState` distinguishes `not_read`, `public_read`, and `unavailable`; the raw address is excluded from the signed report, and the hashed address is bound to the account read.

| Scenario | User entry | Insight role | PriorSeal role | Current state |
| --- | --- | --- | --- | --- |
| Polymarket | `/start` → **Assess Polymarket**; send an event/market link or use `/check <link|slug|ID> [outcome]` | Assess an open binary market and selected outcome | Verify signed decisions and evidence | Event links list open child markets; market outcomes and quote/balance are shown before confirmation |
| Kalshi | `/start` → **Assess Kalshi**; send a Kalshi market link or use `/kalshi <ticker>` | Assess open binary markets and the selected YES/NO side | Verify the signed Kalshi Guard decision | Shows YES/NO quotes, cost, and balance before confirmation; rejects non-binary markets; no forecasts or orders |
| Multichain lending | Menu → guided Mini App | Assess reviewed deployments on Base, Polygon, Arbitrum, BNB Chain, Monad, and HyperEVM using caller-declared post-action collateral and debt | Verify signed assessment evidence | After confirmation, optionally re-enter an address for one-time public reads only on deployments wired to the Aave/Compound/Morpho importer and supported chain RPC; unsupported or failed reads are reported as unavailable; post-action values remain user-declared |
| Perpetuals | Menu → guided Mini App | Assess reviewed markets on Hyperliquid, Synthetix/Base, Aster/BNB Chain, and Perpl/Monad | Verify signed assessment evidence | After confirmation, optionally re-enter an EVM address for Hyperliquid or Aster public account reads. Drift is disabled while its program is paused; Velocity has no reviewed live-account reader in this flow. No order signing or submission |
| DEX swap | Menu → guided Mini App | EVM routes across Base, BNB Chain, and Monad plus Solana Jupiter SOL/USDC; direction, input amount, maximum slippage, and expiry | Verify signed assessment evidence | Signed assessment binds route, direction, amount, slippage cap, and ten-minute expiry. Jupiter gives an aggregator quote pinned to a verified finalized slot, not a single-pool simulation. No recipient, calldata, or execution |

The signed evidence is source-aware but not a single-block snapshot for every provider. Lending records protocol parameter source labels, Oracle Safety attestation references, and the chain-head block window around its live reads; its contract calls are not pinned to that window. DEX records the quote block number/hash and freshness. Perps records venue timestamps/freshness where exposed and Oracle Safety attestation references. Polymarket records Gamma/CLOB sources and the CLOB timestamp/hash where available; Kalshi records its public API source but has no independent settlement proof or API observation timestamp. Missing upstream freshness stays unknown in the evidence.

## Hard boundary

The Telegram Worker and Mini Apps may collect assessment inputs, call Insight, verify signed decisions, and display or retain read-only evidence. The Bot must not collect a transaction recipient, construct calldata, connect to a wallet, sign, broadcast, place, modify, cancel, forward, or relay a user's transaction or order. It must not retain wallet secrets or exchange credentials. A verdict of `ALLOW` is an assessment result only, not authorization to act.

PriorSeal verifies the signed Insight assessment and presents the verified evidence. Its separate authorization and execution-verification products are not performed by these four assessment flows.

## Polymarket

- `/start` and `/menu` open the four-scenario menu. Send a Polymarket event or market URL directly, or use `/check <event/market link|slug|ID> [outcome]`. A market URL loads that market's two actual outcomes. An event URL lists its currently open, tradable child markets in pages; choose one child market, then choose Yes or No. A bare slug or ID can be entered with `/check`.
- The menu also links to Insight's native event explorer and open-position viewer. Those pages open on Insight directly; public account addresses are entered there and are never sent to the Telegram Worker.
- The outcome picker displays the question and market ID. Selecting an outcome fetches a live CLOB midpoint and tick size, then shows the Insight assessment price and linked-account available balance. A separate confirmation starts the signed read-only assessment. The quote expires within 120 seconds; the bot refreshes active/open/accepting-orders state, market identity, quote, price, and balance before running. A price move greater than one market tick or a price/balance/state change discards the old quote and requires a new confirmation. `active/open` describes tradability at read time and does not verify final resolution or settlement.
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

The Telegram menu opens the standalone `/telegram/scenarios?scenario=base_lending` Mini App. It collects network, protocol, action, assets, caller-declared post-action collateral/debt values, and protocol-specific market references. It exposes the EVM, Monad, and HyperEVM protocol deployments already supported by Insight's read-only lending guards: Aave, Compound, Morpho, Moonwell, Venus, Lista Moolah, Euler, Dolomite, Fluid T1, and HyperLend. Morpho/Lista require a market ID; Euler/Fluid require a market or vault address; Euler borrowing also requires the collateral vault; Dolomite requires collateral/loan market IDs and an account number. Fluid T1 is supply-only. After the user confirms the quote, an optional address form enables one-time reads only for Aave Base/Polygon/Arbitrum, Compound V3 Base/Arbitrum, Morpho Blue Base, and Venus Core BNB, which have configured importers and supported RPC chains. Other deployments do not offer the account-read option. The scenario still labels its post-action USD values as caller-declared. The raw address is entered only after confirmation, held only in memory while the read runs, and never stored in the quote or signed report; the signed report binds only an address hash. No wallet connection, signature, calldata, or transaction envelope is used. The legacy `/lending` text command remains available for existing users.

Solana lending is not exposed in this Telegram scenario. Insight's Solana lending path is an unsigned-transaction simulation guard; reusing it here would require transaction construction, which this Bot deliberately does not do. An indexed portfolio snapshot is not treated as a substitute for a live, protocol-verified what-if assessment.

## Perpetuals

The Telegram menu opens the standalone `/telegram/scenarios?scenario=hyperliquid_perps` Mini App. Users select a supported venue/market, long/short, notional, and margin. The current reviewed set is Hyperliquid BTC/ETH, Synthetix Base BTC/ETH/SOL/XRP/DOGE/PEPE, Aster BNB BTC/ETH, and Perpl Monad BTC/ETH/SOL/MON. After confirming the assessment quote, users can re-enter an EVM public address for Hyperliquid or Aster; Insight reads its anonymous public account endpoint once and returns a limited position summary. Synthetix and Perpl use caller-declared size and margin only. Synthetix account positions require an EIP-712 signature, so this no-signature Bot does not request them. Drift is not offered while its program is paused. Velocity's public Data API serves indexed snapshots and directs live position reads to its on-chain SDK; neither is represented here as a verified live account read. The raw address is held only in memory for the read and is not stored in the quote or signed report; the report binds only its hash. The Bot never predicts liquidation, authorizes, or submits an order.

## DEX swap

The Telegram menu opens the standalone `/telegram/scenarios?scenario=dex_swap` Mini App. Users choose a reviewed route, direction, input amount, maximum slippage, and ten-minute deadline. EVM profiles use fresh pool quote and spot/TWAP evidence on Base, BNB Chain, Monad, and HyperEVM. HyperEVM currently admits only the code-pinned HyperSwap V3 WHYPE/USDC 0.05% pool. Solana supports exact-input SOL/USDC through Jupiter and binds its route quote to a verified finalized slot; Jupiter access may be rate limited when keyless. A Jupiter quote is aggregator route evidence, not a single-pool state simulation. The bot repeats the inputs with price and available balance before confirmation. The signed assessment binds these values and validates the expiry window. It does not bind a recipient, claim that slippage is enforced in executable calldata, or contain wallet calls. The swap itself remains outside the Bot. The legacy `/swap` text command remains available for its two Base Aerodrome routes.

The Mini App enables these reviewed profiles:

- `base-aerodrome-slipstream-weth-usdc-cl100`
- `base-aerodrome-slipstream-usdc-usdt-cl1`
- `base-weth-usdc`
- `base-uniswap-v3-weth-usdc-500`
- `base-pancakeswap-v3-usdc-usdt`
- `bnb-pancakeswap-v3-usdt-usdc`
- `bnb-pancakeswap-v3-usdt-wbnb`
- `monad-wmon-usdc`
- `hyperevm-hyperswap-v3-whype-usdc-500`
- `solana-jupiter-sol-usdc`

The full signed assessment is attached as evidence. Settlement verification of a user-performed trade remains outside this Telegram product and must not be offered by the bot.

## Account, trial, billing, and release gates

All three scenarios require a linked authenticated Insight account and use its existing credit wallet. The account screen shows current price and available credits before confirmation. Prepared confirmations are private-chat-bound, single-use, and available for seven days. The market read and assessment are performed only after confirmation. Charges are idempotent and scene-labelled; failures, signature-verification failures, and undelivered report files invoke an idempotent compensation route. Signed reports declare a 30-day validity window; after it, their signature remains historical evidence of the snapshot, not a current assessment.

Each scene returns only a signed read-only assessment. A successful `ALLOW` is not transaction authorization. Production release additionally requires the Worker’s Ed25519 request-signing private key, the pinned Insight verification key, the Telegram account/scenario migrations, and a smoke check that `/start`, account pricing, scenario confirmation, assessment signature verification, billing, and refund behavior are coherent. If any check is unavailable, that scene must fail closed and must not be described as live.

## Operations and data handling

The Worker uses webhook verification, the configured private beta allowlist, and per-chat request limits. Keep `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_INTEGRATION_PRIVATE_KEY`, `INSIGHT_API_KEY`, and the chat allowlist in Worker secrets. Insight pins only the matching public verification key; no shared integration secret is needed in Vercel. Do not log request bodies, wallet keys, API keys, link tokens, or bot credentials; failure logs contain only bounded reason codes.
