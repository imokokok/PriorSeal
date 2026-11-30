# Insight × PriorSeal Telegram bot

This bot is an assessment and evidence interface. It does not connect to a wallet, request authorization or signatures, place or relay orders, or submit transactions. Reviewed EVM swap routes can return exact unsigned calls for the user to inspect and sign independently in their own wallet. A successful `ALLOW` is never authorization.

## User flow

1. Send `/start` in a private chat. Choose **Assess Polymarket** for Polymarket, or **Assess Kalshi** and send a Kalshi market link or `/kalshi <ticker>`. Kalshi assessments support binary markets only; the bot shows the YES/NO quote and asks you to choose a side before showing the assessment price and confirmation. It does not forecast outcomes or place orders. For Polymarket, send a specific market link, slug, or ID; the bot loads the open binary market and displays its actual outcome names as buttons. You may also use `/check <market link|slug|ID>`; add an exact outcome name to skip the picker. It supports Polymarket binary markets generally, not only BTC or five-minute markets. The menu also links to Insight's event explorer and open-position viewer; users enter any public address directly on the Insight page, and the bot never receives or stores it.
2. The bot first shows an assessment quote with the market ID/slug, selected outcome, current midpoint, tick size, and (for linked accounts) current cost and available balance. The quote stays usable for at most 120 seconds. A separate confirmation starts the assessment. Before starting, the bot rechecks the midpoint, account cost, and balance; a price move greater than one live price tick requires a new confirmation. The additional market-window reserve applies only to the legacy BTC five-minute flow.
3. One successful assessment is sponsored before account linking. A failed assessment or failed Telegram delivery does not consume that trial.
4. To continue, use `/link`, sign in on the official Insight website, and explicitly confirm the one-time account link. It expires after 15 minutes and can be used once.
5. Use `/account` to check the Insight credit balance and price. Linked assessments debit credits only after Insight returns a trusted signed result. `/usage` shows recent assessment and source-evidence charges. The bot does not require users to create an API key. `/unlink` removes the association.
6. The other three scenes open a guided Mini App from the menu: lending across Base, Polygon, Arbitrum, BNB Chain, Monad, and HyperEVM; reviewed perpetual markets on Hyperliquid, Base/Synthetix, BNB Chain/Aster, Monad/Perpl, and Solana/Drift; and nine DEX route options on Base, BNB Chain, or Monad. Perp checks use caller-declared size and margin with venue/oracle evidence. Six reviewed Aerodrome and PancakeSwap routes return an expiring exact unsigned swap preparation; three Uniswap routes remain quote-only. The form returns the selected inputs to the bot, which repeats the chain, protocol, position values, amount, and recipient with current price and balance before a separate confirmation. They require a linked Insight account; current market and protocol data is read only after confirmation.
7. English is the default. Tap **🌐 中文** in the menu or send `/language` to switch to Simplified Chinese; the choice is saved for the Telegram account. The menu button then changes to **🌐 English**.

The two-minute quote review window for general Polymarket markets is separate from the market-close buffer. The Worker records successful confirmation-to-Telegram-delivery durations without Telegram IDs or request contents, retaining at most 10,000 samples for 30 days. The measured reserve and market-close cutoff are retained for the legacy BTC five-minute flow only. Price drift is measured against the live market tick size, not a fixed percentage.

The bot shows current venue quotes, assessment price, and available account balance before asking for confirmation. Kalshi assessments use the Kalshi venue quote and official API metadata; only signed Insight Guard results bound to the exact ticker and YES/NO side are accepted. Quotes expire within two minutes; assessment data is refreshed only after confirmation. Reports do not forecast outcomes, recommend a trade, or submit an order. Do not use old payload examples containing JSON, Unix deadlines, unsigned orders, recipients, or transaction calldata.

## Configure the Worker

Use the pinned Node.js version (`nvm use`) and the root-installed Wrangler.

1. Create a bot with BotFather. Set `ALLOWED_CHAT_IDS` to comma-separated Telegram IDs for the initial private beta. With the setting absent, assessments are disabled; `/start` returns the chat ID so an administrator can add it. Use `*` only when deliberately opening the bot to everyone.
2. Store these values as Cloudflare Worker secrets. Enter them only at Wrangler prompts; never place values in source, config, shell arguments, or logs.

   ```sh
   npx wrangler secret put TELEGRAM_BOT_TOKEN --config telegram-bot/wrangler.jsonc
   npx wrangler secret put TELEGRAM_WEBHOOK_SECRET --config telegram-bot/wrangler.jsonc
   npx wrangler secret put WEBHOOK_SETUP_SECRET --config telegram-bot/wrangler.jsonc
   npx wrangler secret put INSIGHT_API_KEY --config telegram-bot/wrangler.jsonc
   npx wrangler secret put TELEGRAM_INTEGRATION_PRIVATE_KEY --config telegram-bot/wrangler.jsonc
   npx wrangler secret put ALLOWED_CHAT_IDS --config telegram-bot/wrangler.jsonc
   ```

   `TELEGRAM_INTEGRATION_PRIVATE_KEY` is an Ed25519 PKCS#8 PEM private key. Insight pins the matching public key in server code and verifies signed method, path, body, and timestamp headers. Keep the private key only in this Cloudflare Worker secret; do not configure a shared secret in Vercel. The Worker also needs `INSIGHT_BASE_URL` and `INSIGHT_KEY_REGISTRY_URL` from its config.

   The scenario Mini App defaults to `https://priorseal.xyz/telegram/scenarios`. To use another HTTPS deployment, optionally set `LENDING_MINI_APP_URL` and its exact HTTPS origin in `LENDING_MINI_APP_ORIGIN`; the Worker rejects a URL whose origin does not match. Register the Mini App domain for the bot with BotFather before release.

3. Generate types and inspect the deployment preview before an initial/manual deployment:

   ```sh
   npm run sdk:build
   npx wrangler types telegram-bot/worker-configuration.d.ts --config telegram-bot/wrangler.jsonc
   npx wrangler deploy --config telegram-bot/wrangler.jsonc --dry-run
   npx wrangler deploy --config telegram-bot/wrangler.jsonc
   ```

   Production releases from `main` deploy both the core PriorSeal Worker and this Telegram Worker after CI succeeds. The release workflow verifies that the Telegram Worker version tagged with the release SHA receives 100% of traffic.

   The Telegram Worker routes Insight API and key-registry requests through the
   `INSIGHT_WEB` Service Binding to the `insight-web` Worker. Both Workers must
   be deployed in the same Cloudflare account. Telegram and external provider
   requests continue to use normal HTTPS fetch.

4. After deployment, send one `POST` request to the Worker URL plus `/admin/register-webhook` with `Authorization: Bearer <WEBHOOK_SETUP_SECRET>`. This registers the webhook and the visible Telegram command menu. Then delete `WEBHOOK_SETUP_SECRET`; the registration endpoint returns 404 when it is absent.

The first deployment creates the SQLite-backed Durable Object migration declared in `wrangler.jsonc`. Keep the chat allowlist, bot token, webhook secret, Ed25519 private key, and Insight assessment key private.

## Four-scene rollout

| Scene | Current state | Planned user input | Hard boundary |
| --- | --- | --- | --- |
| Polymarket | Controlled pilot | BTC market and Up/Down buttons | No order placement or trade authorization |
| Multichain lending | Guided Mini App | Reviewed deployments on Base, Polygon, Arbitrum, BNB Chain, Monad, and HyperEVM; user-declared post-action collateral and debt, with market references for isolated/vault protocols | No wallet position read, raw calls, or calldata; selected market parameters are read live and unsupported markets fail closed |
| Perpetuals | Guided Mini App | Reviewed markets on Hyperliquid, Base/Synthetix, BNB Chain/Aster, Monad/Perpl, and Solana/Drift; long/short, size and margin | Assessment only; no user position read, signing, or exchange submission |
| DEX swap | Guided Mini App | Nine reviewed Base, BNB Chain, and Monad route options; selected direction and input amount; recipient for exact Guard routes | Exact unsigned approval/swap calls only on six reviewed Aerodrome/PancakeSwap pools; three Uniswap routes are quote-only; no signing or submission |

The public scenario Mini App returns choices to the bot; price and available balance are repeated in Telegram before the user confirms. For Guard-enabled EVM swaps, the signed evidence includes exact unsigned calls bound to the recipient and quote validity. The Bot never signs or submits these calls. Product contracts and release gates are in [the four-scene design](../docs/integrations/telegram-four-scenes.md).

## Data handling

The Durable Object deduplicates Telegram updates, enforces per-chat request limits, caps the sponsored sample at one successful assessment per Telegram account, and retains previously collected signed Polymarket evidence for at most 30 days. New evidence collection requires a linked Insight account, explicit confirmation, and reviewed BLS market bindings; each successful signed record is billed to the user and retained for at most 30 days. It does not store message text, usernames, or user wallet secrets. Logs may include bounded failure codes, never payloads, credentials, link challenges, or API keys.
