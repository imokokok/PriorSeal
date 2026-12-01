import { verifyInsightPolymarketGuardDecision } from '../../sdk/src/insight-polymarket-guard.js'
import { verifyInsightPolymarketMarketAssessmentAttestation } from '../../sdk/src/insight-polymarket-market-assessment.js'
import { hashTypedData, keccak256, toBytes, verifyTypedData } from 'viem'
import {
  collectMarketEvidence,
  readStoredMarketEvidence,
} from './source-evidence.js'
import { upstreamAssessmentFailure, upstreamHttpError, upstreamTransportError } from './upstream-errors.ts'
import {
  COLD_START_MARKET_RESERVE_MS,
  hasUsableMarketWindow,
  exceedsOnePriceTick,
  priceContractEndTimeMs,
  quoteExpiryMs,
  USER_REVIEW_WINDOW_MS,
} from './assessment-window.js'
import {
  fetchKalshiMarketReference,
  kalshiTickerFromReference,
  fetchMarketReference,
  fetchPolymarketEventChoice,
  fetchPolymarketMarketChoice,
  type MarketReference,
  type KalshiMarketReference,
  type PolymarketEventChoice,
  type PolymarketEventMarketChoice,
  type PolymarketMarketChoice,
} from './market-data.js'
import { verifyInsightKalshiGuardDecision } from './kalshi-assessment.js'
import { createInsightFetcher } from './insight-fetch.js'
import { parseScenarioAccountAddressData, parseScenarioMiniAppData } from './scenario-mini-app-api.js'
import { accountReadMatchesEvidence } from './scenario-evidence.js'
import {
  MAX_SCENARIO_REQUESTS_PER_DAY,
  MAX_SCENARIO_REQUESTS_PER_HOUR,
  TelegramBotState,
  SPONSORED_TRIAL_MONTHLY_CREDIT_CAP,
} from './telegram-state.js'
import type { KeyRegistry } from 'verify-insight-receipt'

export { TelegramBotState } from './telegram-state.js'

type Env = Cloudflare.Env & {
  TELEGRAM_BOT_TOKEN?: string
  TELEGRAM_WEBHOOK_SECRET?: string
  WEBHOOK_SETUP_SECRET?: string
  INSIGHT_API_KEY?: string
  TELEGRAM_INTEGRATION_PRIVATE_KEY?: string
  ALLOWED_CHAT_IDS?: string
  LENDING_MINI_APP_ORIGIN?: string
  LENDING_MINI_APP_URL?: string
}

type TelegramMessage = { chat: { id: number }; from?: { id: number; language_code?: string }; text?: string; web_app_data?: { data: string; button_text?: string } }
type TelegramCallbackQuery = { id: string; from: { id: number; language_code?: string }; message?: TelegramMessage; data?: string }
type TelegramUpdate = { update_id: number; message?: TelegramMessage; callback_query?: TelegramCallbackQuery }
type GuardVerdict = 'ALLOW' | 'CAUTION' | 'BLOCK'
type BotCommand = 'start' | 'help' | 'menu' | 'usage' | 'privacy' | 'language' | 'cancel' | 'check' | 'kalshi' | 'evidence' | 'evidence-record' | 'link' | 'unlink' | 'account' | 'lending' | 'perp' | 'swap' | 'scenario-run'
type PolymarketReference = { kind: 'event' | 'market'; value: string; allowEventFallback: boolean }
type TelegramScenario = 'base_lending' | 'hyperliquid_perps' | 'dex_swap'

const MAX_BODY_BYTES = 32 * 1024
const MAX_RESPONSE_BYTES = 512 * 1024
const PROTOCOL_ID = 'polymarket-prediction-mainnet'
const INSIGHT_POLYMARKET_EVENTS_URL = 'https://www.oracleinsight.xyz/polymarket/markets'
const INSIGHT_POLYMARKET_POSITIONS_URL = 'https://www.oracleinsight.xyz/polymarket'
const COMMAND_PATTERN = /^\/(start|help|menu|usage|privacy|cancel|check|kalshi|evidence-record|evidence|link|unlink|account|lending|perp|swap)(?:@[a-z0-9_]+)?(?:\s+([\s\S]*))?$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value)
  return actual.length === keys.length && actual.every((key) => keys.includes(key))
}

async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
  const length = Number(request.headers.get('content-length'))
  if (Number.isFinite(length) && length > maxBytes) return null
  return readBoundedStream(request.body, maxBytes)
}

async function readBoundedStream(body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<string | null> {
  if (!body) return ''
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return null }
}

async function secretMatches(expected: string, actual: string | null): Promise<boolean> {
  if (!actual || !expected) return false
  const digest = async (value: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
  const [left, right] = await Promise.all([digest(expected), digest(actual)])
  let difference = 0
  for (let index = 0; index < left.length; index++) difference |= left[index]! ^ right[index]!
  return difference === 0
}

function allowedChat(chatId: number, raw: string | undefined): boolean {
  if (!raw) return false
  const entries = raw.split(',').map((value) => value.trim()).filter(Boolean)
  if (entries.length === 1 && entries[0] === '*') return true
  return entries.includes(String(chatId))
}

function parseTelegramMessage(value: unknown): TelegramMessage | null {
  if (!isRecord(value) || !isRecord(value.chat) || !Number.isSafeInteger(value.chat.id) ||
      (value.text !== undefined && typeof value.text !== 'string') ||
      (value.web_app_data !== undefined && (!isRecord(value.web_app_data) || typeof value.web_app_data.data !== 'string' || value.web_app_data.data.length > 4_096 || (value.web_app_data.button_text !== undefined && (typeof value.web_app_data.button_text !== 'string' || value.web_app_data.button_text.length > 64))))) return null
  return {
    chat: { id: value.chat.id as number },
    ...(isRecord(value.from) && Number.isSafeInteger(value.from.id) ? { from: { id: value.from.id as number, ...(typeof value.from.language_code === 'string' ? { language_code: value.from.language_code.slice(0, 16) } : {}) } } : {}),
    ...(typeof value.text === 'string' ? { text: value.text } : {}),
    ...(isRecord(value.web_app_data) && typeof value.web_app_data.data === 'string' ? { web_app_data: { data: value.web_app_data.data, ...(typeof value.web_app_data.button_text === 'string' ? { button_text: value.web_app_data.button_text } : {}) } } : {}),
  }
}

function parseUpdate(value: unknown): TelegramUpdate | null {
  if (!isRecord(value) || !Number.isSafeInteger(value.update_id) || (value.update_id as number) < 0) return null
  if (value.message !== undefined) {
    const message = parseTelegramMessage(value.message)
    if (!message) return null
    return { update_id: value.update_id as number, message }
  }
  if (value.callback_query !== undefined) {
    const query = value.callback_query
    if (!isRecord(query) || typeof query.id !== 'string' || query.id.length > 256 || !isRecord(query.from) ||
        !Number.isSafeInteger(query.from.id) || (query.data !== undefined && typeof query.data !== 'string')) return null
    const message = query.message === undefined ? undefined : parseTelegramMessage(query.message)
    if (query.message !== undefined && !message) return null
    return {
      update_id: value.update_id as number,
      callback_query: {
        id: query.id,
        from: { id: query.from.id as number, ...(typeof query.from.language_code === 'string' ? { language_code: query.from.language_code.slice(0, 16) } : {}) },
        ...(message ? { message } : {}),
        ...(typeof query.data === 'string' ? { data: query.data } : {}),
      },
    }
  }
  return {
    update_id: value.update_id as number,
  }
}

function commandOf(text: string): { command: BotCommand; args: string } | null {
  const match = COMMAND_PATTERN.exec(text.trim())
  if (!match) return null
  const command = match[1]?.toLowerCase()
  if (command !== 'start' && command !== 'help' && command !== 'menu' && command !== 'usage' && command !== 'privacy' && command !== 'language' && command !== 'cancel' && command !== 'check' && command !== 'kalshi' && command !== 'evidence' && command !== 'evidence-record' && command !== 'link' && command !== 'unlink' && command !== 'account' &&
      command !== 'lending' && command !== 'perp' && command !== 'swap') return null
  return { command, args: match[2]?.trim() ?? '' }
}

function isSupportedPriceContractSlug(slug: string): boolean {
  return priceContractEndTimeMs(slug) !== undefined
}

async function sendTelegramMessage(
  env: Env,
  chatId: number,
  text: string,
  replyMarkup?: Record<string, unknown>,
): Promise<boolean> {
  if (!env.TELEGRAM_BOT_TOKEN) return false
  try {
    const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) return false
    const resultText = await readBoundedStream(response.body, 8 * 1024)
    if (resultText === null) return false
    const result: unknown = JSON.parse(resultText)
    return isRecord(result) && result.ok === true
  } catch { return false }
}

async function answerTelegramCallback(env: Env, callbackQueryId: string, text?: string): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN) return
  try {
    await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ callback_query_id: callbackQueryId, ...(text ? { text: text.slice(0, 180) } : {}) }),
      signal: AbortSignal.timeout(5_000),
    })
  } catch { /* the chat reply below remains the source of truth */ }
}

function scenarioMiniAppUrl(env: Env, scenario: TelegramScenario): string | null {
  const rawUrl = env.LENDING_MINI_APP_URL?.trim() || 'https://priorseal.xyz/telegram/scenarios'
  const expectedOrigin = env.LENDING_MINI_APP_ORIGIN?.trim() || 'https://priorseal.xyz'
  try {
    const url = new URL(rawUrl)
    const origin = new URL(expectedOrigin)
    if (url.protocol !== 'https:' || origin.protocol !== 'https:' || origin.origin !== expectedOrigin || url.origin !== origin.origin || url.username || url.password || url.hash) return null
    url.search = ''
    url.searchParams.set('scenario', scenario)
    return url.toString()
  } catch { return null }
}

function scenarioButton(env: Env, scenario: TelegramScenario, text: string): Record<string, unknown> {
  const url = scenarioMiniAppUrl(env, scenario)
  return url ? { text, web_app: { url } } : { text, callback_data: `scene:${scenario}` }
}

function assessmentMenu(env: Env): Record<string, unknown> {
  return { inline_keyboard: [
    [{ text: 'Assess Polymarket', callback_data: 'market:generic:menu' }, scenarioButton(env, 'base_lending', 'Assess lending')],
    [{ text: 'Assess Kalshi', callback_data: 'market:kalshi:menu' }],
    [{ text: 'Explore Polymarket events', url: INSIGHT_POLYMARKET_EVENTS_URL }, { text: 'View positions', url: INSIGHT_POLYMARKET_POSITIONS_URL }],
    [scenarioButton(env, 'hyperliquid_perps', 'Assess perps'), scenarioButton(env, 'dex_swap', 'Assess swap')],
    [{ text: 'Link Insight account', callback_data: 'account:link' }, { text: 'Credits & account', callback_data: 'account:status' }],
    [{ text: '🌐 中文', callback_data: 'language:zh' }],
  ] }
}

function localizedMenu(locale: 'en' | 'zh', env: Env): Record<string, unknown> {
  if (locale === 'en') return assessmentMenu(env)
  return { inline_keyboard: [
    [{ text: '评估 Polymarket', callback_data: 'market:generic:menu' }, scenarioButton(env, 'base_lending', '评估借贷')],
    [{ text: '评估 Kalshi', callback_data: 'market:kalshi:menu' }],
    [{ text: '浏览 Polymarket 事件', url: INSIGHT_POLYMARKET_EVENTS_URL }, { text: '查看持仓', url: INSIGHT_POLYMARKET_POSITIONS_URL }],
    [scenarioButton(env, 'hyperliquid_perps', '评估永续'), scenarioButton(env, 'dex_swap', '评估 Swap')],
    [{ text: '绑定 Insight 账户', callback_data: 'account:link' }, { text: '积分与账户', callback_data: 'account:status' }],
    [{ text: '🌐 English', callback_data: 'language:en' }],
  ] }
}

function languageKeyboard(): Record<string, unknown> {
  return { inline_keyboard: [[
    { text: 'English', callback_data: 'language:en' },
    { text: '简体中文', callback_data: 'language:zh' },
  ]] }
}

function parseScenarioCommand(command: BotCommand, raw: string): { scenario: TelegramScenario; request: Record<string, unknown> } | null {
  const parts = raw.trim().split(/\s+/).filter(Boolean)
  const number = (value: string | undefined) => value && /^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,8})?$/.test(value) ? Number(value) : Number.NaN
  if (command === 'lending' && parts.length === 5) {
    const [action, collateralSymbol, loanSymbol, collateralValue, debtValue] = parts
    if (!['supply', 'borrow'].includes(action!.toLowerCase()) || !['WETH', 'USDC'].includes(collateralSymbol!.toUpperCase()) || !['WETH', 'USDC'].includes(loanSymbol!.toUpperCase())) return null
    const collateral = number(collateralValue); const debt = number(debtValue)
    if (!Number.isFinite(collateral) || collateral <= 0 || !Number.isFinite(debt) || debt < 0) return null
    return { scenario: 'base_lending', request: { scenario: 'base_lending', input: { chainId: 8453, protocolId: 'aave-v3-base', action: action!.toLowerCase(), collateralSymbol: collateralSymbol!.toUpperCase(), loanSymbol: loanSymbol!.toUpperCase(), collateralValueUsd: collateral, debtValueUsd: debt } } }
  }
  if (command === 'perp' && parts.length === 4) {
    const [action, asset, size, margin] = parts
    if (!['long', 'short'].includes(action!.toLowerCase()) || !['BTC', 'ETH'].includes(asset!.toUpperCase())) return null
    const sizeUsd = number(size); const marginValueUsd = number(margin)
    if (!Number.isFinite(sizeUsd) || sizeUsd <= 0 || !Number.isFinite(marginValueUsd) || marginValueUsd <= 0) return null
    return { scenario: 'hyperliquid_perps', request: { scenario: 'hyperliquid_perps', input: { protocolId: 'hyperliquid-perps-mainnet', action: action!.toLowerCase() === 'long' ? 'open_long' : 'open_short', assetSymbol: asset!.toUpperCase(), marginAssetSymbol: 'USDC', sizeUsd, marginValueUsd } } }
  }
  if (command === 'swap' && parts.length === 3) {
    const [pair, direction, amountIn] = parts
    const profileId = pair!.toLowerCase() === 'weth-usdc' ? 'base-aerodrome-slipstream-weth-usdc-cl100' : pair!.toLowerCase() === 'usdc-usdt' ? 'base-aerodrome-slipstream-usdc-usdt-cl1' : null
    if (!profileId || !['forward', 'reverse'].includes(direction!.toLowerCase()) || !/^(?:0\.(?:0*[1-9][0-9]*)|[1-9][0-9]*(?:\.[0-9]+)?)$/.test(amountIn!)) return null
    return { scenario: 'dex_swap', request: { scenario: 'dex_swap', input: { profileId, direction: direction!.toLowerCase() === 'forward' ? 'token0-to-token1' : 'token1-to-token0', amountIn } } }
  }
  return null
}

function scenarioInputSummary(scenario: string, request: Record<string, unknown>, locale: 'en' | 'zh', accountReadRequested = false): string {
  const input = isRecord(request.input) ? request.input : {}
  if (scenario === 'base_lending') {
    const chains: Record<string, string> = { '56': 'BNB Chain', '137': 'Polygon', '143': 'Monad', '999': 'HyperEVM', '42161': 'Arbitrum', '8453': 'Base' }
    const protocols: Record<string, string> = {
      'aave-v3-base': 'Aave V3', 'morpho-blue-base': 'Morpho Blue', 'compound-v3-base': 'Compound V3', 'moonwell-base': 'Moonwell',
      'aave-v3-polygon': 'Aave V3', 'morpho-blue-polygon': 'Morpho Blue', 'aave-v3-arbitrum': 'Aave V3', 'compound-v3-arbitrum': 'Compound V3',
      'morpho-blue-arbitrum': 'Morpho Blue', 'euler-v2-arbitrum': 'Euler V2', 'dolomite-arbitrum': 'Dolomite', 'fluid-vault-t1-arbitrum': 'Fluid T1',
      'aave-v3-bnb': 'Aave V3', 'venus-core-bnb': 'Venus Core', 'lista-moolah-bnb': 'Lista Moolah', 'euler-v2-base': 'Euler V2',
      'fluid-vault-t1-base': 'Fluid T1', 'morpho-blue-hyperevm': 'Morpho Blue', 'euler-v2-hyperevm': 'Euler V2',
      'hyperlend-core-hyperevm': 'HyperLend Core', 'aave-v3-monad': 'Aave V3', 'morpho-blue-monad': 'Morpho Blue', 'euler-v2-monad': 'Euler V2',
    }
    const chain = chains[String(input.chainId)] ?? 'Unknown chain'
    const protocol = protocols[String(input.protocolId)] ?? 'Lending protocol'
    const reference = typeof input.marketId === 'string' ? `; market ID: ${input.marketId}`
      : typeof input.marketAddress === 'string' ? `; market: ${input.marketAddress}${typeof input.collateralVaultAddress === 'string' ? `; collateral vault: ${input.collateralVaultAddress}` : ''}`
        : input.protocolId === 'dolomite-arbitrum' ? `; collateral market: ${String(input.collateralMarketId)}; borrow market: ${String(input.loanMarketId)}; account: ${String(input.accountNumber)}` : ''
    const referenceZh = typeof input.marketId === 'string' ? `；市场 ID：${input.marketId}`
      : typeof input.marketAddress === 'string' ? `；市场地址：${input.marketAddress}${typeof input.collateralVaultAddress === 'string' ? `；抵押金库：${input.collateralVaultAddress}` : ''}`
        : input.protocolId === 'dolomite-arbitrum' ? `；抵押市场：${String(input.collateralMarketId)}；借款市场：${String(input.loanMarketId)}；账户：${String(input.accountNumber)}` : ''
    return locale === 'zh'
      ? `网络：${chain}；协议：${protocol}；操作：${input.action === 'supply' ? '存入' : '借款'}；抵押：${String(input.collateralSymbol)}；借款资产：${String(input.loanSymbol)}；操作后抵押价值：$${String(input.collateralValueUsd)}；总债务：$${String(input.debtValueUsd)}${accountReadRequested ? '；确认后进行一次公开仓位读取' : ''}${referenceZh}`
      : `Network: ${chain}; protocol: ${protocol}; action: ${String(input.action)}; collateral: ${String(input.collateralSymbol)}; borrow asset: ${String(input.loanSymbol)}; post-action collateral: $${String(input.collateralValueUsd)}; total debt: $${String(input.debtValueUsd)}${accountReadRequested ? '; one-time public position read after confirmation' : ''}${reference}`
  }
  if (scenario === 'hyperliquid_perps') {
    const leverage = typeof input.sizeUsd === 'number' && typeof input.marginValueUsd === 'number' && input.marginValueUsd > 0 ? (input.sizeUsd / input.marginValueUsd).toFixed(2) : '—'
    return locale === 'zh'
      ? `交易场所：${String(input.protocolId)}；市场：${String(input.assetSymbol)} 永续；方向：${input.action === 'open_short' ? '做空' : '做多'}；名义仓位：$${String(input.sizeUsd)}；保证金：$${String(input.marginValueUsd)}；估算杠杆：${leverage}×${accountReadRequested ? '；确认后读取该场所公开账户状态' : ''}`
      : `Venue: ${String(input.protocolId)}; market: ${String(input.assetSymbol)} perpetual; direction: ${input.action === 'open_short' ? 'short' : 'long'}; notional: $${String(input.sizeUsd)}; margin: $${String(input.marginValueUsd)}; estimated leverage: ${leverage}×${accountReadRequested ? '; read this venue public account state after confirmation' : ''}`
  }
  const routeNames: Record<string, string> = {
    'base-aerodrome-slipstream-weth-usdc-cl100': 'Base · Aerodrome · WETH / USDC',
    'base-aerodrome-slipstream-usdc-usdt-cl1': 'Base · Aerodrome · USDC / USDT',
    'base-weth-usdc': 'Base · Uniswap · WETH / USDC',
    'base-uniswap-v3-weth-usdc-500': 'Base · Uniswap · WETH / USDC · 0.05%',
    'base-pancakeswap-v3-usdc-usdt': 'Base · PancakeSwap · USDC / USDT',
    'bnb-pancakeswap-v3-usdt-usdc': 'BNB Chain · PancakeSwap · USDT / USDC',
    'bnb-pancakeswap-v3-usdt-wbnb': 'BNB Chain · PancakeSwap · USDT / WBNB',
    'monad-wmon-usdc': 'Monad · WMON / USDC',
    'hyperevm-hyperswap-v3-whype-usdc-500': 'HyperEVM · HyperSwap · WHYPE / USDC · 0.05%',
    'solana-jupiter-sol-usdc': 'Solana · Jupiter · SOL / USDC',
  }
  const routeName = typeof input.profileId === 'string' ? routeNames[input.profileId] ?? 'Reviewed DEX route' : 'Reviewed DEX route'
  return locale === 'zh'
    ? `兑换路线：${routeName}；方向：${input.direction === 'token1-to-token0' ? '第二种资产换第一种' : '第一种资产换第二种'}；输入数量：${String(input.amountIn)}；最大滑点：${String(input.maxSlippageBps)} 基点；有效至：${new Date(Number(input.deadlineUnixSeconds) * 1000).toISOString()}；未绑定收款地址`
    : `Route: ${routeName}; direction: ${input.direction === 'token1-to-token0' ? 'second asset to first' : 'first asset to second'}; input amount: ${String(input.amountIn)}; max slippage: ${String(input.maxSlippageBps)} bps; expires: ${new Date(Number(input.deadlineUnixSeconds) * 1000).toISOString()}; recipient is not bound`
}

function marketSideKeyboard(): Record<string, unknown> {
  return { inline_keyboard: [[
    { text: 'Assess Up', callback_data: 'market:btc:up' },
    { text: 'Assess Down', callback_data: 'market:btc:down' },
  ], [{ text: 'Cancel', callback_data: 'menu:cancel' }]] }
}

function localizedMarketSideKeyboard(locale: 'en' | 'zh'): Record<string, unknown> {
  if (locale === 'en') return marketSideKeyboard()
  return { inline_keyboard: [[
    { text: '查看上涨风险', callback_data: 'market:btc:up' },
    { text: '查看下跌风险', callback_data: 'market:btc:down' },
  ], [{ text: '取消', callback_data: 'menu:cancel' }]] }
}

function marketSelectionKeyboard(token: string, outcomes: string[], locale: 'en' | 'zh'): Record<string, unknown> {
  return { inline_keyboard: [
    outcomes.map((outcome, index) => ({ text: outcome.slice(0, 48), callback_data: `market:select:${token}:${index}` })),
    [{ text: locale === 'zh' ? '取消' : 'Cancel', callback_data: 'menu:cancel' }],
  ] }
}

function eventMarketSelectionKeyboard(token: string, page: number, pageCount: number, markets: PolymarketEventMarketChoice[], locale: 'en' | 'zh'): Record<string, unknown> {
  const rows = markets.map((market, index) => [{
    text: market.label.slice(0, 48),
    callback_data: `market:event:${token}:select:${page}:${index}`,
  }])
  const navigation = [
    ...(page > 0 ? [{ text: locale === 'zh' ? '上一页' : 'Previous', callback_data: `market:event:${token}:page:${page - 1}` }] : []),
    ...(page + 1 < pageCount ? [{ text: locale === 'zh' ? '下一页' : 'Next', callback_data: `market:event:${token}:page:${page + 1}` }] : []),
  ]
  return { inline_keyboard: [...rows, ...(navigation.length ? [navigation] : []), [{ text: locale === 'zh' ? '取消' : 'Cancel', callback_data: 'menu:cancel' }]] }
}

function kalshiSideKeyboard(token: string, locale: 'en' | 'zh'): Record<string, unknown> {
  return { inline_keyboard: [
    [
      { text: locale === 'zh' ? '评估 YES' : 'Assess YES', callback_data: 'kalshi-select:' + token + ':yes' },
      { text: locale === 'zh' ? '评估 NO' : 'Assess NO', callback_data: 'kalshi-select:' + token + ':no' },
    ],
    [{ text: locale === 'zh' ? '取消' : 'Cancel', callback_data: 'menu:cancel' }],
  ] }
}

function kalshiConfirmationKeyboard(token: string, locale: 'en' | 'zh'): Record<string, unknown> {
  return { inline_keyboard: [
    [{ text: locale === 'zh' ? '确认并评估' : 'Confirm assessment', callback_data: 'kalshi-confirm:' + token }],
    [{ text: locale === 'zh' ? '取消' : 'Cancel', callback_data: 'menu:cancel' }],
  ] }
}

function polymarketReference(raw: string): PolymarketReference | null {
  const value = raw.trim()
  if (/^[0-9]{1,100}$/.test(value)) return { kind: 'market', value, allowEventFallback: false }
  if (/^[a-z0-9][a-z0-9_-]{1,199}$/i.test(value)) return { kind: 'market', value, allowEventFallback: true }
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || !['polymarket.com', 'www.polymarket.com'].includes(url.hostname.toLowerCase()) ||
        url.username || url.password || url.port) return null
    const parts = url.pathname.split('/').filter(Boolean)
    const isSlug = (slug: string | undefined) => Boolean(slug && /^[a-z0-9][a-z0-9_-]{1,199}$/i.test(slug))
    if (parts[0] === 'event' && parts.length === 2 && isSlug(parts[1])) {
      return { kind: 'event', value: parts[1]!, allowEventFallback: false }
    }
    if (parts[0] === 'event' && parts.length >= 3 && isSlug(parts[2])) {
      return { kind: 'market', value: parts[2]!, allowEventFallback: false }
    }
    if (parts[0] === 'market' && isSlug(parts[1])) {
      return { kind: 'market', value: parts[1]!, allowEventFallback: false }
    }
    return null
  } catch { return null }
}

function directPolymarketLinkCommand(text: string): { command: 'check'; args: string } | null {
  if (text.length > 2_000 || !polymarketReference(text)) return null
  if (!/^https:\/\/(?:www\.)?polymarket\.com\/(?:event|market)\//i.test(text.trim())) return null
  return { command: 'check', args: text.trim() }
}

function directKalshiLinkCommand(text: string): { command: 'kalshi'; args: string } | null {
  if (text.length > 2_000 || !/^https:\/\/(?:www\.)?kalshi\.com\/markets\//i.test(text.trim())) return null
  try { return { command: 'kalshi', args: kalshiTickerFromReference(text.trim()) } } catch { return null }
}

function parseCheckArgs(raw: string): { market: string | null; outcome: string | null } {
  const match = /^(\S+)(?:\s+([\s\S]+))?$/.exec(raw.trim())
  if (!match) return { market: null, outcome: null }
  let outcome = match[2]?.trim() ?? null
  if (outcome?.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(outcome)
      if (typeof parsed === 'string') outcome = parsed
    } catch { /* plain outcome text remains available for exact validation below */ }
  }
  return { market: match[1] ?? null, outcome }
}

async function localeOf(env: Env, update: TelegramUpdate): Promise<'en' | 'zh'> {
  const telegramUserId = update.message?.from?.id ?? update.callback_query?.from.id
  if (typeof telegramUserId !== 'number' || !Number.isSafeInteger(telegramUserId) || telegramUserId <= 0) return 'en'
  try {
    return await env.STATE.getByName(String(telegramUserId)).getLocale(telegramUserId)
  } catch { return 'en' }
}

function confirmationKeyboard(token: string, locale: 'en' | 'zh'): Record<string, unknown> {
  return { inline_keyboard: [[
    { text: locale === 'zh' ? '确认并评估' : 'Confirm and assess', callback_data: `confirm:${token}` },
    { text: locale === 'zh' ? '取消' : 'Cancel', callback_data: 'menu:cancel' },
  ]] }
}

function assessableBtcPriceContractSlug(nowMs = Date.now(), reserveMs = COLD_START_MARKET_RESERVE_MS): string {
  const windowSeconds = 5 * 60
  const startSeconds = Math.floor(nowMs / 1_000 / windowSeconds) * windowSeconds
  const endMs = (startSeconds + windowSeconds) * 1_000
  // Preserve two full minutes for the user's review, then the measured service
  // reserve. A button click never embeds a timestamp.
  const selectedStart = endMs - nowMs >= USER_REVIEW_WINDOW_MS + reserveMs ? startSeconds : startSeconds + windowSeconds
  return `btc-updown-5m-${selectedStart}`
}

function marketLatencyObject(env: Env): TelegramBotState {
  return env.STATE.getByName('polymarket-latency-global-v1')
}

function localizedQuoteUnavailable(locale: 'en' | 'zh'): string {
  return locale === 'zh'
    ? '当前市场报价或评估服务状态无法验证，没有发起评估或扣费。请稍后重试。'
    : 'The market quote or assessment service could not be verified. No assessment ran and no credits were charged; please retry later.'
}

async function issueAssessmentQuote(
  env: Env,
  state: TelegramBotState,
  telegramUserId: number,
  slug: string,
  side: string,
  cost: number,
  linked: boolean,
  available: number,
  locale: 'en' | 'zh',
  marketChoice: PolymarketMarketChoice | null = null,
  reserveOverride?: { reserveMs: number; source: 'cold-start-cap' | 'measured-p999' } | null,
): Promise<{ text: string; keyboard: Record<string, unknown> } | null> {
  const priceContractEndMs = priceContractEndTimeMs(slug)
  const reserve = priceContractEndMs === undefined
    ? null
    : reserveOverride === undefined
      ? await marketLatencyObject(env).getPolymarketLatencyReserve(Math.floor(Date.now() / 1_000))
      : reserveOverride
  if (priceContractEndMs !== undefined && !reserve) return null
  if (reserve) console.log(JSON.stringify({ event: 'polymarket_latency_reserve_applied', reserveMs: reserve.reserveMs, source: reserve.source }))
  const reference = await fetchMarketReference(slug, side, marketChoice)
  // Start the user's quote window only after the market reference has loaded.
  // The market lookup is service latency, not time the user should have to spend.
  const nowMs = Date.now()
  const nowSeconds = Math.floor(nowMs / 1_000)
  const expiresAtMs = priceContractEndMs === undefined
    ? nowMs + USER_REVIEW_WINDOW_MS
    : hasUsableMarketWindow(priceContractEndMs, nowMs, reserve!.reserveMs)
      ? quoteExpiryMs(priceContractEndMs, nowMs, reserve!.reserveMs)
      : undefined
  const expiresAt = expiresAtMs === undefined ? nowSeconds : Math.floor(expiresAtMs / 1_000)
  if (expiresAt <= nowSeconds) return null
  const token = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, '0')).join('')
  await state.createAssessmentQuote(token, telegramUserId, slug, side, cost, reference.price, reference.tickSize, expiresAt, nowSeconds)
  const price = reference.price.toFixed(3)
  const ttl = expiresAt - nowSeconds
  const expiryCopy = locale === 'zh'
    ? `报价有效 ${ttl} 秒（最长 2 分钟）；市场参考价 ${price}，最小价格跳动 ${reference.tickSize}。`
    : `Quote valid for ${ttl} seconds (up to 2 minutes); market reference midpoint ${price}, tick size ${reference.tickSize}.`
  const quoteText = linked
    ? locale === 'zh'
      ? `评估报价\n市场 ID / slug：${safeField(slug, 200)}\n结果：${safeField(side, 100)}\n费用：${cost} Insight 积分\n当前可用余额：${available}\n${expiryCopy}\n\n确认后才会运行只读市场评估并扣费。确认时会复核市场报价、账户余额和费用。`
      : `Assessment quote\nMarket ID / slug: ${safeField(slug, 200)}\nOutcome: ${safeField(side, 100)}\nPrice: ${cost} Insight credits\nAvailable balance: ${available}\n${expiryCopy}\n\nConfirm to run the read-only market assessment and charge credits. The bot rechecks the quote, balance, and fee first.`
    : locale === 'zh'
      ? `免费试用报价\n市场 ID / slug：${safeField(slug, 200)}\n结果：${safeField(side, 100)}\n用户费用：0 积分（由试点额度赞助）\n${expiryCopy}\n\n每个 Telegram 账户限一次，试点每月总额上限 ${SPONSORED_TRIAL_MONTHLY_CREDIT_CAP} 积分。确认后才会启动。`
      : `Sponsored trial quote\nMarket ID / slug: ${safeField(slug, 200)}\nOutcome: ${safeField(side, 100)}\nYour cost: 0 credits (covered by the pilot)\n${expiryCopy}\n\nOne per Telegram account; the pilot has a global monthly ceiling of ${SPONSORED_TRIAL_MONTHLY_CREDIT_CAP} credits. Confirm to start.`
  return { text: quoteText, keyboard: confirmationKeyboard(token, locale) }
}

async function issueKalshiQuote(
  state: TelegramBotState,
  telegramUserId: number,
  reference: KalshiMarketReference,
  side: 'yes' | 'no',
  cost: number,
  linked: boolean,
  available: number,
  locale: 'en' | 'zh',
): Promise<{ text: string; keyboard: Record<string, unknown> }> {
  const now = Math.floor(Date.now() / 1_000)
  const expiresAt = now + 120
  const token = Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('')
  await state.createAssessmentQuote(token, telegramUserId, reference.ticker, side, cost,
    reference.chosenSidePrice, reference.tickSize, expiresAt, now)
  const yesBid = reference.yesBid === null ? 'n/a' : String(Math.round(reference.yesBid * 100)) + '¢'
  const yesAsk = reference.yesAsk === null ? 'n/a' : String(Math.round(reference.yesAsk * 100)) + '¢'
  const noBid = reference.noBid === null ? 'n/a' : String(Math.round(reference.noBid * 100)) + '¢'
  const noAsk = reference.noAsk === null ? 'n/a' : String(Math.round(reference.noAsk * 100)) + '¢'
  const close = reference.closeTime ?? (locale === 'zh' ? '未提供' : 'not provided')
  const quote = String(Math.round(reference.chosenSidePrice * 100)) + '¢'
  const text = linked
    ? locale === 'zh'
      ? 'Kalshi 评估报价\n' + safeField(reference.title, 220) + '\nTicker：' + reference.ticker + '\n选项：' + side.toUpperCase() + ' · 当前参考价 ' + quote +
        '\nYES 买/卖：' + yesBid + ' / ' + yesAsk + ' · NO 买/卖：' + noBid + ' / ' + noAsk + '\n收盘时间：' + close +
        '\n费用：' + cost + ' Insight 积分 · 可用余额：' + available + '\n报价有效 120 秒。\n\n确认后才会运行只读评估并扣费；若报价变化超过 1¢，需要重新确认。'
      : 'Kalshi assessment quote\n' + safeField(reference.title, 220) + '\nTicker: ' + reference.ticker + '\nSide: ' + side.toUpperCase() + ' · current reference ' + quote +
        '\nYES bid/ask: ' + yesBid + ' / ' + yesAsk + ' · NO bid/ask: ' + noBid + ' / ' + noAsk + '\nClose: ' + close +
        '\nCost: ' + cost + ' Insight credits · available: ' + available + '\nQuote expires in 120 seconds.\n\nConfirm to run the read-only assessment. A move greater than 1¢ requires fresh confirmation.'
    : locale === 'zh'
      ? 'Kalshi 赞助试点评估报价\n' + safeField(reference.title, 220) + '\nTicker：' + reference.ticker + '\n选项：' + side.toUpperCase() + ' · 当前参考价 ' + quote +
        '\nYES 买/卖：' + yesBid + ' / ' + yesAsk + ' · NO 买/卖：' + noBid + ' / ' + noAsk + '\n收盘时间：' + close +
        '\n个人费用：0（试点赞助）\n报价有效 120 秒。\n\n每个 Telegram 账户仅一次；确认后才运行只读评估。'
      : 'Kalshi sponsored pilot quote\n' + safeField(reference.title, 220) + '\nTicker: ' + reference.ticker + '\nSide: ' + side.toUpperCase() + ' · current reference ' + quote +
        '\nYES bid/ask: ' + yesBid + ' / ' + yesAsk + ' · NO bid/ask: ' + noBid + ' / ' + noAsk + '\nClose: ' + close +
        '\nYour cost: 0 (sponsored pilot)\nQuote expires in 120 seconds. One per Telegram account; confirm to run the read-only assessment.'
  return { text, keyboard: kalshiConfirmationKeyboard(token, locale) }
}

async function sendTelegramEvidenceRecord(env: Env, chatId: number, caption: string, recordId: number, payload: unknown): Promise<boolean> {
  if (!env.TELEGRAM_BOT_TOKEN) return false
  let content: string
  try { content = JSON.stringify(payload) } catch { return false }
  if (new TextEncoder().encode(content).byteLength > 64 * 1024) return false
  try {
    const form = new FormData()
    form.set('chat_id', String(chatId))
    form.set('caption', caption.slice(0, 1_024))
    form.set('document', new Blob([content], { type: 'application/json' }), `priorseal-assessment-evidence-${recordId}.json`)
    const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendDocument`, {
      method: 'POST', body: form, signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) return false
    const resultText = await readBoundedStream(response.body, 8 * 1024)
    if (resultText === null) return false
    const result: unknown = JSON.parse(resultText)
    return isRecord(result) && result.ok === true
  } catch { return false }
}

async function fetchJson(env: Env, url: string, init: RequestInit, maxBytes = MAX_RESPONSE_BYTES): Promise<unknown> {
  const service = url.includes('/.well-known/oracle-keys.json') ? 'KEY_REGISTRY' : 'INSIGHT'
  let response: Response
  const startedAt = Date.now()
  try {
    response = await createInsightFetcher(env.INSIGHT_WEB)(url, { ...init, signal: AbortSignal.timeout(15_000) })
  } catch (error) {
    console.error(JSON.stringify({
      event: 'insight_upstream_fetch_failed',
      service,
      path: new URL(url).pathname,
      transport: env.INSIGHT_WEB ? 'service_binding' : 'public_fetch',
      elapsedMs: Date.now() - startedAt,
      errorName: error instanceof Error ? error.name : 'UNKNOWN',
    }))
    throw upstreamTransportError(service)
  }
  if (!response.ok) throw upstreamHttpError(response, service)
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > maxBytes) throw new Error(`${service}_RESPONSE_TOO_LARGE`)
  const text = await readBoundedStream(response.body, maxBytes)
  if (text === null) throw new Error(`${service}_RESPONSE_TOO_LARGE`)
  try { return JSON.parse(text) as unknown } catch { throw new Error(`${service}_INVALID_JSON`) }
}

async function signedInsightJson(env: Env, url: string, init: RequestInit, maxBytes = MAX_RESPONSE_BYTES): Promise<unknown> {
  const pem = env.TELEGRAM_INTEGRATION_PRIVATE_KEY
  if (!pem) throw new Error('TELEGRAM_ACCOUNT_SERVICE_UNAVAILABLE')
  const keyBytes = decodeBase64(pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, ''))
  const key = await crypto.subtle.importKey('pkcs8', keyBytes, { name: 'Ed25519' }, false, ['sign'])
  const method = (init.method ?? 'GET').toUpperCase()
  const body = typeof init.body === 'string' ? new TextEncoder().encode(init.body) : new Uint8Array()
  const bodyDigest = new Uint8Array(await crypto.subtle.digest('SHA-256', body))
  const bodyHash = Array.from(bodyDigest, byte => byte.toString(16).padStart(2, '0')).join('')
  const timestamp = String(Math.floor(Date.now() / 1_000))
  const path = new URL(url).pathname
  const message = new TextEncoder().encode(`${timestamp}\n${method}\n${path}\n${bodyHash}`)
  const signature = new Uint8Array(await crypto.subtle.sign('Ed25519', key, message))
  const headers = new Headers(init.headers)
  headers.delete('authorization')
  headers.set('x-telegram-key-id', 'telegram-ed25519-v1')
  headers.set('x-telegram-timestamp', timestamp)
  headers.set('x-telegram-signature', encodeBase64(signature))
  return fetchJson(env, url, { ...init, headers }, maxBytes)
}

function decodeBase64(value: string): Uint8Array {
  const decoded = atob(value)
  return Uint8Array.from(decoded, char => char.charCodeAt(0))
}

function encodeBase64(value: Uint8Array): string {
  let binary = ''
  for (const byte of value) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function polymarketAssessmentFailure(error: unknown, locale: 'en' | 'zh' = 'en'): string {
  if (locale === 'zh') return '当前无法生成或验证可信评估。没有发起交易，评估失败不会扣除用户积分；请稍后重试。'
  const message = error instanceof Error ? error.message : ''
  if (message === 'INSIGHT_INVALID_JSON') return 'Insight returned an unreadable assessment response. No assessment was accepted.'
  if (message === 'KEY_REGISTRY_INVALID_JSON' || message === 'KEY_REGISTRY_INVALID') {
    return 'The trusted key registry returned invalid data. No assessment was accepted.'
  }
  if (message === 'INSIGHT_RESPONSE_TOO_LARGE' || message === 'KEY_REGISTRY_RESPONSE_TOO_LARGE') {
    return 'An upstream verification response exceeded the bot safety limit. No assessment was accepted.'
  }
  if (message.startsWith('ATTESTATION_')) {
    return 'Insight returned a decision that failed trusted signature verification. No assessment was accepted.'
  }
  if (message === 'ATTESTED_RESULT_MISMATCH') {
    return 'Insight returned a signed assessment for a different market or side. No assessment was accepted.'
  }
  return upstreamAssessmentFailure(error, 'Could not return a trusted assessment right now. Please try again later.')
}

type TelegramAccountStatus = {
  linked: boolean
  ready?: boolean
  balance?: number
  frozen?: number
  assessmentCostCredits?: number
  scenarioAssessmentCostCredits?: number
  sourceEvidenceCostCredits?: number
}

function insightBase(env: Env): URL {
  if (!env.INSIGHT_BASE_URL || !env.TELEGRAM_INTEGRATION_PRIVATE_KEY) throw new Error('TELEGRAM_ACCOUNT_SERVICE_UNAVAILABLE')
  const base = new URL(env.INSIGHT_BASE_URL)
  if (base.protocol !== 'https:' || base.origin !== 'https://www.oracleinsight.xyz') throw new Error('BOT_UPSTREAM_URL_INVALID')
  return base
}

async function telegramAccountStatus(env: Env, telegramUserId: number): Promise<TelegramAccountStatus> {
  const endpoint = new URL('/api/telegram/account', insightBase(env))
  const response = await signedInsightJson(env, endpoint.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ telegramUserId: String(telegramUserId) }),
  }, 16 * 1024)
  if (!isRecord(response) || response.success !== true || typeof response.linked !== 'boolean') {
    throw new Error('TELEGRAM_ACCOUNT_SERVICE_UNAVAILABLE')
  }
  for (const field of ['assessmentCostCredits', ...(response.linked ? ['balance', 'frozen'] : [])]) {
    const value = response[field]
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('TELEGRAM_ACCOUNT_SERVICE_UNAVAILABLE')
  }
  if (response.scenarioAssessmentCostCredits !== undefined && (!Number.isSafeInteger(response.scenarioAssessmentCostCredits) || (response.scenarioAssessmentCostCredits as number) <= 0)) throw new Error('TELEGRAM_ACCOUNT_SERVICE_UNAVAILABLE')
  if (response.sourceEvidenceCostCredits !== undefined && (!Number.isSafeInteger(response.sourceEvidenceCostCredits) || (response.sourceEvidenceCostCredits as number) <= 0)) throw new Error('TELEGRAM_ACCOUNT_SERVICE_UNAVAILABLE')
  if (response.linked && (response.frozen as number) > (response.balance as number)) throw new Error('TELEGRAM_ACCOUNT_SERVICE_UNAVAILABLE')
  return {
    linked: response.linked,
    ...(typeof response.ready === 'boolean' ? { ready: response.ready } : {}),
    ...(typeof response.balance === 'number' ? { balance: response.balance } : {}),
    ...(typeof response.frozen === 'number' ? { frozen: response.frozen } : {}),
    assessmentCostCredits: response.assessmentCostCredits as number,
    ...(typeof response.sourceEvidenceCostCredits === 'number' ? { sourceEvidenceCostCredits: response.sourceEvidenceCostCredits } : {}),
    ...(typeof response.scenarioAssessmentCostCredits === 'number' ? { scenarioAssessmentCostCredits: response.scenarioAssessmentCostCredits } : {}),
  }
}

const TELEGRAM_SCENARIO_DOMAIN = { name: 'Insight Telegram Read-only Assessment', version: '1' } as const
const TELEGRAM_SCENARIO_TYPES = { TelegramScenarioAssessment: [
  { name: 'assessmentHash', type: 'bytes32' }, { name: 'scenario', type: 'string' },
  { name: 'verdict', type: 'uint8' }, { name: 'issuedAt', type: 'uint256' },
  { name: 'validUntil', type: 'uint256' }, { name: 'schemaVersion', type: 'uint256' },
] } as const

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (isRecord(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  throw new Error('SCENARIO_RESPONSE_INVALID')
}

function normalizedScenarioRequest(request: Record<string, unknown>): Record<string, unknown> {
  if (!isRecord(request.input)) return request
  const input = { ...request.input }
  if (typeof input.accountAddress === 'string') {
    input.accountAddressHash = keccak256(toBytes(input.accountAddress.toLowerCase()))
    delete input.accountAddress
  }
  if (request.scenario === 'base_lending' && input.chainId === undefined) input.chainId = 8453
  return { ...request, input }
}

function isVerifiedScenarioEvidenceContract(value: unknown, request: Record<string, unknown>): boolean {
  if (!isRecord(value) || !hasExactKeys(value, ['schema', 'version', 'requestHash', 'request', 'evaluatedAt', 'inputSources', 'observations', 'accountState', 'transactionAuthority']) ||
      value.schema !== 'insight.telegram-assessment-evidence.v2' || value.version !== 2 ||
      value.transactionAuthority !== 'none' || !['not_read', 'public_read', 'unavailable'].includes(String(value.accountState)) ||
      typeof value.requestHash !== 'string' || !/^0x[\da-f]{64}$/i.test(value.requestHash) ||
      !isRecord(value.request) || canonicalJson(value.request) !== canonicalJson(request) ||
      value.requestHash.toLowerCase() !== keccak256(toBytes(canonicalJson(value.request))).toLowerCase() ||
      typeof value.evaluatedAt !== 'string' || !Number.isFinite(Date.parse(value.evaluatedAt)) ||
      !Array.isArray(value.inputSources) || value.inputSources.length < 1 || value.inputSources.length > 32 ||
      !Array.isArray(value.observations) || value.observations.length < 1 || value.observations.length > 24) return false
  const validKinds = new Set(['user_declared', 'user_selected', 'reviewed_configuration'])
  if (!value.inputSources.every((item) => isRecord(item) && hasExactKeys(item, ['path', 'kind']) && typeof item.path === 'string' && item.path.length > 0 &&
      item.path.length <= 120 && validKinds.has(String(item.kind)))) return false
  const observationKinds = new Set(['protocol_parameters', 'oracle_assessment', 'venue_market', 'onchain_quote', 'account_state'])
  const observationsValid = value.observations.every((item) => {
    if (!isRecord(item) || !hasExactKeys(item, ['kind', 'provider', 'status', 'retrievedAt', 'observedAt', 'freshnessSeconds', 'chain', 'attestation']) ||
        !observationKinds.has(String(item.kind)) || typeof item.provider !== 'string' ||
        item.provider.length < 1 || item.provider.length > 100 || !['observed', 'unavailable'].includes(String(item.status)) ||
        typeof item.retrievedAt !== 'string' || !Number.isFinite(Date.parse(item.retrievedAt)) ||
        !(item.observedAt === null || (typeof item.observedAt === 'string' && Number.isFinite(Date.parse(item.observedAt)))) ||
        !(item.freshnessSeconds === null || (typeof item.freshnessSeconds === 'number' && Number.isFinite(item.freshnessSeconds) && item.freshnessSeconds >= 0))) return false
    if (item.chain !== null && (!isRecord(item.chain) || !hasExactKeys(item.chain, ['chainId', 'blockNumber', 'blockHash', 'readWindow']) || !Number.isSafeInteger(item.chain.chainId) ||
        (item.chain.blockNumber !== null && (typeof item.chain.blockNumber !== 'string' || !/^(0|[1-9][0-9]*)$/.test(item.chain.blockNumber))) ||
        (item.chain.blockHash !== null && (typeof item.chain.blockHash !== 'string' || !/^0x[\da-f]{64}$/i.test(item.chain.blockHash))) ||
        !(item.chain.readWindow === null || (isRecord(item.chain.readWindow) && hasExactKeys(item.chain.readWindow, ['startBlock', 'endBlock']) &&
          (item.chain.readWindow.startBlock === null || (typeof item.chain.readWindow.startBlock === 'string' && /^(0|[1-9][0-9]*)$/.test(item.chain.readWindow.startBlock))) &&
          (item.chain.readWindow.endBlock === null || (typeof item.chain.readWindow.endBlock === 'string' && /^(0|[1-9][0-9]*)$/.test(item.chain.readWindow.endBlock))))))) return false
    if (item.attestation !== null && (!isRecord(item.attestation) || !hasExactKeys(item.attestation, ['uid', 'attester']) || typeof item.attestation.uid !== 'string' ||
        typeof item.attestation.attester !== 'string')) return false
    return true
  })
  if (!observationsValid) return false
  const accountRows = value.observations.filter((item) => isRecord(item) && item.kind === 'account_state')
  if (value.accountState === 'not_read') return accountRows.length === 0
  if (accountRows.length !== 1) return false
  return isRecord(accountRows[0]) && accountRows[0].status === (value.accountState === 'public_read' ? 'observed' : 'unavailable')
}

function scenarioEvidenceSummary(value: unknown, locale: 'en' | 'zh'): string | null {
  if (!isRecord(value) || !Array.isArray(value.observations)) return null
  const rows = value.observations.filter(isRecord).slice(0, 6).map((source) => {
    const provider = typeof source.provider === 'string' ? safeField(source.provider, 48) : 'unknown'
    const age = typeof source.freshnessSeconds === 'number' && Number.isFinite(source.freshnessSeconds)
      ? `${Math.ceil(source.freshnessSeconds)}s`
      : locale === 'zh' ? '时效未报告' : 'age unavailable'
    return `${provider} (${source.status === 'unavailable' ? (locale === 'zh' ? '不可用' : 'unavailable') : age})`
  })
  return rows.length ? `${locale === 'zh' ? '数据来源 / 时效' : 'Data sources / age'}: ${rows.join('; ')}` : null
}

async function assessLinkedScenario(env: Env, telegramUserId: number, updateId: number, request: Record<string, unknown>, locale: 'en' | 'zh'): Promise<{ text: string; evidence: Record<string, unknown> }> {
  const base = insightBase(env)
  const registryUrl = new URL(env.INSIGHT_KEY_REGISTRY_URL ?? '', base)
  if (registryUrl.origin !== base.origin || registryUrl.pathname !== '/.well-known/oracle-keys.json') throw new Error('BOT_UPSTREAM_URL_INVALID')
  const [response, registry] = await Promise.all([
    signedInsightJson(env, new URL('/api/telegram/scenario-assessment', base).toString(), {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ telegramUserId: String(telegramUserId), updateId, request }),
    }),
    fetchJson(env, registryUrl.toString(), { headers: { accept: 'application/json' } }),
  ])
  if (!isRecord(response) || response.success !== true || !isRecord(response.billing) || response.billing.chargeConfirmed !== true ||
      typeof response.billing.chargedCredits !== 'number' || !isRecord(response.data) || !isRecord(response.data.assessment) || !isRecord(response.data.attestation) || !isRecord(registry)) throw new Error('SCENARIO_RESPONSE_INVALID')
  const decision = response.data
  const attestation = decision.attestation
  const data = isRecord(attestation.data) ? attestation.data : null
  const expectedAssessmentSchema = request.scenario === 'base_lending'
    ? 'insight.telegram-lending-readonly-assessment.v1'
    : request.scenario === 'hyperliquid_perps'
      ? 'insight.telegram-perps-readonly-assessment.v2'
      : request.scenario === 'dex_swap'
        ? 'insight.telegram-dex-readonly-assessment.v1'
        : null
  if (!data || !['insight.telegram-scenario-assessment.v1', 'insight.telegram-scenario-assessment.v2'].includes(String(decision.schema)) || decision.scenario !== request.scenario ||
      !expectedAssessmentSchema || decision.assessment.schema !== expectedAssessmentSchema ||
      !isRecord(decision.assessment.scope) || decision.assessment.scope.transactionAuthority !== 'none' ||
      canonicalJson(decision.assessment.request) !== canonicalJson(normalizedScenarioRequest(request)) ||
      attestation.type !== 'TelegramScenarioAssessment' || data.scenario !== decision.scenario ||
      ![1, 2].includes(Number(data.schemaVersion)) ||
      (String(decision.schema).endsWith('.v2') !== (Number(data.schemaVersion) === 2)) ||
      (data.schemaVersion === 2 && !isVerifiedScenarioEvidenceContract(decision.assessment.evidenceContract, normalizedScenarioRequest(request))) ||
      !Number.isSafeInteger(data.issuedAt) || !Number.isSafeInteger(data.validUntil) || (data.validUntil as number) <= (data.issuedAt as number) || (data.validUntil as number) - (data.issuedAt as number) > 30 * 86_400 ||
      !Number.isSafeInteger(data.verdict) || !/^0x[\da-f]{64}$/i.test(String(data.assessmentHash)) ||
      typeof attestation.attester !== 'string' || typeof attestation.signature !== 'string' || typeof attestation.uid !== 'string') throw new Error('SCENARIO_ATTESTATION_INVALID')
  const committed = keccak256(toBytes(canonicalJson({ scenario: decision.scenario, assessment: decision.assessment })))
  if (committed.toLowerCase() !== String(data.assessmentHash).toLowerCase()) throw new Error('SCENARIO_HASH_MISMATCH')
  const riskVerdict = decision.assessment.verdict
  const expectedVerdict = riskVerdict === 'ALLOW' ? 0 : riskVerdict === 'CAUTION' ? 1 : riskVerdict === 'BLOCK' ? 2 : -1
  if (expectedVerdict < 0 || data.verdict !== expectedVerdict || attestation.signedAt !== new Date(Number(data.issuedAt) * 1000).toISOString() ||
      attestation.validForSeconds !== Number(data.validUntil) - Number(data.issuedAt)) throw new Error('SCENARIO_ATTESTATION_INVALID')
  const keys = Array.isArray(registry.public_keys) ? registry.public_keys : registry.keys
  const revoked = Array.isArray(registry.revoked_keys) ? registry.revoked_keys : registry.revoked
  if (!Array.isArray(keys) || !Array.isArray(revoked)) throw new Error('KEY_REGISTRY_INVALID')
  const key = keys.find((item) => isRecord(item) && typeof item.public_key === 'string' && item.public_key.toLowerCase() === attestation.attester.toLowerCase())
  if (!isRecord(key) || key.role === 'sample' || key.role === 'trail-signer' || key.revoked === true ||
      revoked.some(item => isRecord(item) && item.key_id === key.key_id) ||
      (typeof key.validFrom === 'string' && Date.parse(key.validFrom) > (data.issuedAt as number) * 1000) ||
      (typeof key.validUntil === 'string' && Date.parse(key.validUntil) < (data.issuedAt as number) * 1000)) throw new Error('SCENARIO_ATTESTER_UNTRUSTED')
  const message = { assessmentHash: String(data.assessmentHash) as `0x${string}`, scenario: String(data.scenario), verdict: Number(data.verdict), issuedAt: BigInt(Number(data.issuedAt)), validUntil: BigInt(Number(data.validUntil)), schemaVersion: BigInt(Number(data.schemaVersion)) }
  const typedData = { domain: TELEGRAM_SCENARIO_DOMAIN, types: TELEGRAM_SCENARIO_TYPES, primaryType: 'TelegramScenarioAssessment' as const, message }
  if (canonicalJson(attestation.eip712) !== canonicalJson({ domain: TELEGRAM_SCENARIO_DOMAIN, types: TELEGRAM_SCENARIO_TYPES, primaryType: 'TelegramScenarioAssessment' }) ||
      hashTypedData(typedData).toLowerCase() !== attestation.uid.toLowerCase() || !(await verifyTypedData({ ...typedData, address: attestation.attester as `0x${string}`, signature: attestation.signature as `0x${string}` }))) throw new Error('SCENARIO_SIGNATURE_INVALID')
  const scenarioLabel = decision.scenario === 'base_lending'
    ? (locale === 'zh' ? '多链借贷' : 'Multichain lending')
    : decision.scenario === 'hyperliquid_perps'
      ? (locale === 'zh' ? '永续合约风险评估' : 'Perpetual market risk check')
      : (locale === 'zh' ? 'DEX 报价评估' : 'DEX quote assessment')
  const verdictLabel = riskVerdict === 'ALLOW'
    ? (locale === 'zh' ? '低风险信号' : 'ALLOW')
    : riskVerdict === 'CAUTION'
      ? (locale === 'zh' ? '需谨慎复核' : 'CAUTION')
      : (locale === 'zh' ? '风险阻断' : 'BLOCK')
  const detail = (value: unknown, limit: number) => Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string').slice(0, limit).map(item => safeField(item, 220))
    : []
  const notes = detail(decision.assessment.reasons, 3)
  const limitations = detail(decision.assessment.limitations, 3)
  const requestInput = isRecord(request.input) ? request.input : null
  const scope = isRecord(decision.assessment.scope) ? decision.assessment.scope : null
  const market = isRecord(decision.assessment.market) ? decision.assessment.market : null
  const projected = isRecord(decision.assessment.projected) ? decision.assessment.projected : null
  const evidenceContract = isRecord(decision.assessment.evidenceContract) ? decision.assessment.evidenceContract : null
  const quote = isRecord(decision.assessment.quote) ? decision.assessment.quote : null
  const accountRead = isRecord(decision.assessment.accountRead) ? decision.assessment.accountRead : null
  const expectedAddressHash = isRecord(request.input) && typeof request.input.accountAddress === 'string'
    ? keccak256(toBytes(request.input.accountAddress.toLowerCase())).toLowerCase()
    : null
  if ((expectedAddressHash !== null && accountRead?.addressHash !== expectedAddressHash) ||
      (expectedAddressHash === null && accountRead !== null) ||
      (Number(data.schemaVersion) === 2 && !accountReadMatchesEvidence(expectedAddressHash, accountRead, evidenceContract))) {
    throw new Error('SCENARIO_ACCOUNT_BINDING_INVALID')
  }
  const accountLines: string[] = []
  if (accountRead?.status === 'observed') {
    for (const [key, label] of [['collaterals', locale === 'zh' ? '已读抵押' : 'Read collateral'], ['borrows', locale === 'zh' ? '已读借款' : 'Read debt'], ['positions', locale === 'zh' ? '已读永续仓位' : 'Read perp positions']] as const) {
      const rows = Array.isArray(accountRead[key]) ? accountRead[key].filter(isRecord).slice(0, 3) : []
      if (!rows.length) continue
      const values = rows.map((row) => {
        const symbol = typeof row.symbol === 'string' ? row.symbol : typeof row.asset === 'string' ? row.asset : 'asset'
        const amount = typeof row.amount === 'number' && Number.isFinite(row.amount) ? row.amount.toPrecision(5)
          : typeof row.size === 'number' && Number.isFinite(row.size) ? row.size.toPrecision(5) : null
        const usd = typeof row.valueUsd === 'number' && Number.isFinite(row.valueUsd) ? ` · $${row.valueUsd.toFixed(2)}`
          : typeof row.positionValueUsd === 'number' && Number.isFinite(row.positionValueUsd) ? ` · $${row.positionValueUsd.toFixed(2)}` : ''
        return `${safeField(symbol, 32)}${amount ? ` ${amount}` : ''}${usd}`
      })
      accountLines.push(`${label}: ${values.join(', ')}`)
    }
    if (!accountLines.length) accountLines.push(locale === 'zh' ? '公开账户读取成功；未发现开放仓位。' : 'Public account read succeeded; no open positions were returned.')
  }
  const sourceRows = evidenceContract && Array.isArray(evidenceContract.observations)
    ? evidenceContract.observations.filter(isRecord).slice(0, 6)
    : []
  const sourceSummary = sourceRows.map((source) => {
    const provider = typeof source.provider === 'string' ? safeField(source.provider, 48) : 'unknown'
    const freshness = typeof source.freshnessSeconds === 'number' && Number.isFinite(source.freshnessSeconds)
      ? `${Math.ceil(source.freshnessSeconds)}s`
      : null
    const status = source.status === 'unavailable'
      ? (locale === 'zh' ? '不可用' : 'unavailable')
      : freshness ?? (locale === 'zh' ? '时效未报告' : 'age unavailable')
    return `${provider} (${status})`
  })
  const exactInput = market && isRecord(market.exactInput) ? market.exactInput : null
  const routeLabel = market && typeof market.market === 'string' ? market.market : null
  const assetPair = market && typeof market.sourceAsset === 'string' && typeof market.destinationAsset === 'string'
    ? `${market.sourceAsset} → ${market.destinationAsset}`
    : null
  const summary = [
    `${locale === 'zh' ? '场景' : 'Scenario'}: ${scenarioLabel}`,
    ...(typeof scope?.protocolId === 'string' ? [`${locale === 'zh' ? '交易场所' : 'Venue'}: ${safeField(scope.protocolId, 100)}`] : []),
    ...(routeLabel ? [`${locale === 'zh' ? '兑换路线' : 'Route'}: ${safeField(routeLabel, 120)}${assetPair ? ` · ${assetPair}` : ''}`] : []),
    ...(decision.scenario === 'dex_swap' && requestInput
      ? [
          `${locale === 'zh' ? '输入数量' : 'Input amount'}: ${safeField(requestInput.amountIn, 48)}`,
          ...(typeof quote?.estimatedAmountOut === 'number' && Number.isFinite(quote.estimatedAmountOut)
            ? [`${locale === 'zh' ? '预估输出' : 'Estimated output'}: ${quote.estimatedAmountOut.toPrecision(8)}${typeof market?.market === 'string' && market.market.includes('/') ? ` ${market.market.split('/')[requestInput.direction === 'token1-to-token0' ? 0 : 1]}` : ''}`]
            : []),
          ...(typeof quote?.minimumAmountOut === 'string' && typeof market?.market === 'string' && market.market.includes('/')
            ? [`${locale === 'zh' ? '报价最小输出参考' : 'Quoted minimum output reference'}: ${safeField(quote.minimumAmountOut, 48)} ${market.market.split('/')[1]}`]
            : []),
          ...(typeof quote?.priceImpactPct === 'number' && Number.isFinite(quote.priceImpactPct)
            ? [`${locale === 'zh' ? '路线价格影响' : 'Route price impact'}: ${quote.priceImpactPct.toFixed(4)}%`]
            : []),
          `${locale === 'zh' ? '最大滑点约束' : 'Maximum slippage constraint'}: ${safeField(requestInput.maxSlippageBps, 16)} bps`,
          `${locale === 'zh' ? '参数有效期至' : 'Parameter expiry'}: ${new Date(Number(requestInput.deadlineUnixSeconds) * 1000).toISOString()}`,
          locale === 'zh' ? '收款地址未绑定；此滑点约束没有转化为可执行交易参数。' : 'Recipient is not bound; this slippage constraint is not encoded into an executable transaction.',
        ]
      : []),
    ...(typeof projected?.effectiveLeverage === 'number' && Number.isFinite(projected.effectiveLeverage)
      ? [`${locale === 'zh' ? '预估杠杆' : 'Estimated leverage'}: ${projected.effectiveLeverage.toFixed(2)}×`] : []),
    ...(typeof exactInput?.priceImpactBps === 'number' && Number.isFinite(exactInput.priceImpactBps)
      ? [`${locale === 'zh' ? '价格影响' : 'Price impact'}: ${(exactInput.priceImpactBps / 100).toFixed(2)}%`] : []),
    ...(typeof exactInput?.effectiveDestinationPerSource === 'number' && Number.isFinite(exactInput.effectiveDestinationPerSource) && assetPair
      ? [`${locale === 'zh' ? '报价比例' : 'Quote rate'}: 1 ${assetPair.split(' → ')[0]} ≈ ${exactInput.effectiveDestinationPerSource.toPrecision(6)} ${assetPair.split(' → ')[1]}`] : []),
    `${locale === 'zh' ? '评估' : 'Verdict'}: ${verdictLabel}`,
    `${locale === 'zh' ? '评估时间' : 'Assessment time'}: ${String(decision.assessment.evaluatedAt ?? 'n/a')}`,
    ...(sourceSummary.length ? [`${locale === 'zh' ? '数据来源 / 时效' : 'Data sources / age'}: ${sourceSummary.join('; ')}`] : []),
    ...accountLines,
    ...(evidenceContract?.accountState === 'not_read'
      ? [locale === 'zh' ? '账户仓位：未读取；评估中的金额按用户填写值处理。' : 'Account positions: not read; assessment amounts are caller-declared.']
      : evidenceContract?.accountState === 'unavailable'
        ? [locale === 'zh' ? '账户仓位：本次读取不可用；评估仍按用户填写值处理。' : 'Account positions: read unavailable; assessment still uses caller-declared values.']
        : evidenceContract?.accountState === 'public_read'
          ? [locale === 'zh' ? '账户仓位：通过公开接口临时读取，本次完成后不保存。' : 'Account positions: read once from a public source and not retained by this assessment.']
          : []),
    ...(notes.length ? [`${locale === 'zh' ? '判断依据' : 'Review notes'}: ${notes.join('; ')}`] : []),
    ...(limitations.length ? [`${locale === 'zh' ? '范围限制' : 'Scope limits'}: ${limitations.join('; ')}`] : []),
    `${locale === 'zh' ? '评估签名有效至' : 'Assessment attestation valid through'}: ${new Date(Number(data.validUntil) * 1000).toISOString()}`,
    `${locale === 'zh' ? '签名评估摘要' : 'Signed assessment'}: ${committed}`,
    `${locale === 'zh' ? 'PriorSeal 签名验证' : 'PriorSeal verification'}: ${locale === 'zh' ? '通过' : 'passed'}`,
    `${locale === 'zh' ? '交易权限' : 'Transaction authority'}: none`,
    `${locale === 'zh' ? 'Insight 扣除积分' : 'Insight credits charged'}: ${String(isRecord(response.billing) ? response.billing.chargedCredits : 'confirmed')}`,
    locale === 'zh' ? '这是只读风险评估，不是交易指令或结果保证；机器人不代签、不广播。' : 'This is a read-only risk assessment, not a trade instruction or guarantee. The bot does not sign or broadcast.',
  ].join('\n')
  return { text: summary, evidence: decision }
}

async function telegramUsage(env: Env, telegramUserId: number): Promise<Array<{ assessedAt: string; chargedCredits: number; verdict?: GuardVerdict }>> {
  const endpoint = new URL('/api/telegram/usage', insightBase(env))
  const response = await signedInsightJson(env, endpoint.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ telegramUserId: String(telegramUserId) }),
  }, 16 * 1024)
  if (!isRecord(response) || response.success !== true || !Array.isArray(response.assessments)) throw new Error('TELEGRAM_USAGE_UNAVAILABLE')
  return response.assessments.flatMap((row) => isRecord(row) && typeof row.assessedAt === 'string' &&
    Number.isFinite(Date.parse(row.assessedAt)) && typeof row.chargedCredits === 'number' && Number.isFinite(row.chargedCredits) && row.chargedCredits > 0
    ? [{ assessedAt: row.assessedAt, chargedCredits: row.chargedCredits,
        ...(row.verdict === 'ALLOW' || row.verdict === 'CAUTION' || row.verdict === 'BLOCK' ? { verdict: row.verdict } : {}) }]
    : [])
}

async function telegramAccountLink(env: Env, telegramUserId: number): Promise<string> {
  const endpoint = new URL('/api/telegram/link/start', insightBase(env))
  const response = await signedInsightJson(env, endpoint.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ telegramUserId: String(telegramUserId) }),
  }, 16 * 1024)
  if (!isRecord(response) || response.success !== true || typeof response.link !== 'string') {
    throw new Error('TELEGRAM_ACCOUNT_SERVICE_UNAVAILABLE')
  }
  const link = new URL(response.link)
  if (link.origin !== 'https://www.oracleinsight.xyz' || link.pathname !== '/telegram-link' || !link.searchParams.has('challenge')) {
    throw new Error('TELEGRAM_ACCOUNT_LINK_INVALID')
  }
  return link.toString()
}

async function unlinkTelegramAccount(env: Env, telegramUserId: number): Promise<boolean> {
  const endpoint = new URL('/api/telegram/link/remove', insightBase(env))
  const response = await signedInsightJson(env, endpoint.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ telegramUserId: String(telegramUserId) }),
  }, 16 * 1024)
  return isRecord(response) && response.success === true && response.unlinked === true
}

async function assessLinkedPolymarket(
  env: Env,
  telegramUserId: number,
  updateId: number,
  slug: string,
  action: 'buy_up' | 'buy_down',
): Promise<{ decision: unknown; chargedCredits: number }> {
  const endpoint = new URL('/api/telegram/assessment', insightBase(env))
  const response = await signedInsightJson(env, endpoint.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      telegramUserId: String(telegramUserId),
      updateId,
      input: { protocolId: PROTOCOL_ID, marketSlug: slug, action },
    }),
  })
  if (!isRecord(response) || response.success !== true || !('data' in response)) {
    const code = isRecord(response) && typeof response.code === 'string' ? response.code : 'TELEGRAM_ASSESSMENT_UNAVAILABLE'
    throw new Error(code)
  }
  const chargedCredits = isRecord(response.billing) && typeof response.billing.chargedCredits === 'number'
    ? response.billing.chargedCredits
    : 0
  if (!Number.isSafeInteger(chargedCredits) || chargedCredits <= 0) throw new Error('TELEGRAM_ASSESSMENT_BILLING_INVALID')
  return { decision: response.data, chargedCredits }
}

async function assessLinkedPolymarketMarket(
  env: Env,
  telegramUserId: number,
  updateId: number,
  marketId: string,
  outcome: string,
): Promise<{ decision: unknown; chargedCredits: number }> {
  const endpoint = new URL('/api/telegram/assessment', insightBase(env))
  const response = await signedInsightJson(env, endpoint.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ telegramUserId: String(telegramUserId), updateId, input: { marketId, outcome } }),
  })
  if (!isRecord(response) || response.success !== true || !('data' in response)) {
    const code = isRecord(response) && typeof response.code === 'string' ? response.code : 'TELEGRAM_ASSESSMENT_UNAVAILABLE'
    throw new Error(code)
  }
  const chargedCredits = isRecord(response.billing) && typeof response.billing.chargedCredits === 'number'
    ? response.billing.chargedCredits
    : 0
  return { decision: response.data, chargedCredits }
}

async function assessLinkedKalshi(
  env: Env,
  telegramUserId: number,
  updateId: number,
  ticker: string,
  action: 'buy_yes' | 'buy_no',
): Promise<{ decision: unknown; chargedCredits: number }> {
  const endpoint = new URL('/api/telegram/assessment', insightBase(env))
  const response = await signedInsightJson(env, endpoint.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      telegramUserId: String(telegramUserId),
      updateId,
      input: { protocolId: 'kalshi-prediction-mainnet', marketTicker: ticker, action },
    }),
  })
  if (!isRecord(response) || response.success !== true || !('data' in response)) {
    const code = isRecord(response) && typeof response.code === 'string' ? response.code : 'TELEGRAM_ASSESSMENT_UNAVAILABLE'
    throw new Error(code)
  }
  const chargedCredits = isRecord(response.billing) && typeof response.billing.chargedCredits === 'number'
    ? response.billing.chargedCredits
    : 0
  return { decision: response.data, chargedCredits }
}

async function checkKalshiGuard(
  env: Env,
  ticker: string,
  side: 'yes' | 'no',
  linked: { telegramUserId: number; updateId: number } | undefined,
  reference: MarketReference | undefined,
  locale: 'en' | 'zh',
): Promise<string> {
  if (!linked && !env.INSIGHT_API_KEY) throw new Error('BOT_CONFIGURATION_INCOMPLETE')
  const base = insightBase(env)
  const registryUrl = new URL(env.INSIGHT_KEY_REGISTRY_URL ?? '', base)
  if (registryUrl.origin !== base.origin || registryUrl.pathname !== '/.well-known/oracle-keys.json') throw new Error('BOT_UPSTREAM_URL_INVALID')
  const action = side === 'yes' ? 'buy_yes' : 'buy_no'
  const endpoint = new URL('/api/v1/safety/prediction-guard/kalshi-attestation', base)
  endpoint.search = new URLSearchParams({ protocolId: 'kalshi-prediction-mainnet', action, marketTicker: ticker }).toString()
  const [response, registry] = await Promise.all([
    linked
      ? assessLinkedKalshi(env, linked.telegramUserId, linked.updateId, ticker, action)
      : fetchJson(env, endpoint.toString(), { headers: { 'X-API-Key': env.INSIGHT_API_KEY ?? '', accept: 'application/json' } }),
    fetchJson(env, registryUrl.toString(), { headers: { accept: 'application/json' } }),
  ])
  if (!isRecord(registry)) throw new Error('KEY_REGISTRY_INVALID')
  const decision = isRecord(response) && 'decision' in response ? response.decision : response
  const verified = await verifyInsightKalshiGuardDecision(decision, { marketTicker: ticker, action }, registry as KeyRegistry)
  const guard = verified.guard as typeof verified.guard & { evidenceContract?: unknown }
  if (!isVerifiedScenarioEvidenceContract(guard.evidenceContract, {
    scenario: 'kalshi',
    input: { protocolId: 'kalshi-prediction-mainnet', marketTicker: ticker, action },
  })) throw new Error('SCENARIO_EVIDENCE_INVALID')
  const quotes = isRecord(guard.quotes) ? guard.quotes : {}
  const market = isRecord(guard.market) ? guard.market : {}
  const fees = isRecord(guard.fees) ? guard.fees : {}
  const checks = Array.isArray(guard.checks) ? guard.checks.filter(isRecord) : []
  const counts = checks.reduce<{ pass: number; caution: number; block: number }>((result, check) => {
    if (check.status === 'pass') result.pass++
    else if (check.status === 'caution') result.caution++
    else if (check.status === 'block') result.block++
    return result
  }, { pass: 0, caution: 0, block: 0 })
  const price = typeof quotes.chosenSidePrice === 'number' && Number.isFinite(quotes.chosenSidePrice)
    ? Math.round(quotes.chosenSidePrice * 100) + '¢'
    : 'n/a'
  if (reference && typeof quotes.chosenSidePrice === 'number' && exceedsOnePriceTick(reference.price, quotes.chosenSidePrice, reference.tickSize)) {
    throw new Error('KALSHI_PRICE_MOVED')
  }
  const verdict = ['ALLOW', 'CAUTION', 'BLOCK'].includes(String(guard.verdict)) ? String(guard.verdict) : 'UNKNOWN'
  const reasons = Array.isArray(guard.reasons) ? guard.reasons.filter((item): item is string => typeof item === 'string').slice(0, 3).map((item) => safeField(item, 180)) : []
  const close = typeof market.closeTime === 'string' ? market.closeTime : (locale === 'zh' ? '未提供' : 'not provided')
  const feeText = typeof fees.feeType === 'string' ? fees.feeType : (locale === 'zh' ? '未提供' : 'not provided')
  const rulesPresent = market.rulesPresent === true
  const evaluatedAt = typeof guard.evaluatedAt === 'string' && Number.isFinite(Date.parse(guard.evaluatedAt))
    ? new Date(guard.evaluatedAt).toISOString()
    : 'n/a'
  const evidenceLine = scenarioEvidenceSummary(guard.evidenceContract, locale)
  const report = locale === 'zh'
    ? [
      'Kalshi 只读市场评估',
      '问题：' + safeField(market.title, 220),
      'Ticker：' + safeField(market.ticker, 256) + ' · 选项：' + side.toUpperCase(),
      '风险判定：' + verdict + ' · 场所报价：' + price,
      'YES 买/卖：' + (typeof quotes.yesBid === 'number' ? Math.round(quotes.yesBid * 100) + '¢' : '未知') + ' / ' + (typeof quotes.yesAsk === 'number' ? Math.round(quotes.yesAsk * 100) + '¢' : '未知'),
      'NO 买/卖：' + (typeof quotes.noBid === 'number' ? Math.round(quotes.noBid * 100) + '¢' : '未知') + ' / ' + (typeof quotes.noAsk === 'number' ? Math.round(quotes.noAsk * 100) + '¢' : '未知'),
      '市场状态：' + safeField(market.status) + ' · 收盘：' + close,
      '规则说明：' + (rulesPresent ? '可用' : '缺失') + ' · 费用类型：' + safeField(feeText),
      '检查：' + counts.pass + ' 通过，' + counts.caution + ' 提示，' + counts.block + ' 阻止 · 评估时间：' + evaluatedAt,
      ...(evidenceLine ? [evidenceLine] : []),
      ...(reasons.length ? ['注意：' + reasons.join('；')] : []),
      'Insight 签名和可信密钥已验证 · 交易权限：无',
      '报价来自 Kalshi。结算信息由其 API 声明，未独立核算；这不是预测或交易建议，也不会下单。',
    ].join('\n')
    : [
      'Kalshi read-only market assessment',
      'Question: ' + safeField(market.title, 220),
      'Ticker: ' + safeField(market.ticker, 256) + ' · Side: ' + side.toUpperCase(),
      'Risk verdict: ' + verdict + ' · venue quote: ' + price,
      'YES bid/ask: ' + (typeof quotes.yesBid === 'number' ? Math.round(quotes.yesBid * 100) + '¢' : 'n/a') + ' / ' + (typeof quotes.yesAsk === 'number' ? Math.round(quotes.yesAsk * 100) + '¢' : 'n/a'),
      'NO bid/ask: ' + (typeof quotes.noBid === 'number' ? Math.round(quotes.noBid * 100) + '¢' : 'n/a') + ' / ' + (typeof quotes.noAsk === 'number' ? Math.round(quotes.noAsk * 100) + '¢' : 'n/a'),
      'Market: ' + safeField(market.status) + ' · close: ' + close,
      'Rules: ' + (rulesPresent ? 'available' : 'missing') + ' · fee type: ' + safeField(feeText),
      'Checks: ' + counts.pass + ' pass, ' + counts.caution + ' caution, ' + counts.block + ' block · assessed: ' + evaluatedAt,
      ...(evidenceLine ? [evidenceLine] : []),
      ...(reasons.length ? ['Notes: ' + reasons.join('; ')] : []),
      'Insight signature and trusted key verified · transaction authority: none',
      'Kalshi supplies the quote and API-declared settlement metadata; settlement is not independently verified. No forecast, recommendation, or order is produced.',
    ].join('\n')
  const chargedCredits = isRecord(response) && typeof response.chargedCredits === 'number'
    ? response.chargedCredits
    : isRecord(response) && isRecord(response.billing) && typeof response.billing.chargedCredits === 'number'
      ? response.billing.chargedCredits
      : 0
  return chargedCredits > 0 ? report + (locale === 'zh' ? '\n扣除积分：' : '\nCredits charged: ') + chargedCredits : report
}

async function refundUndeliveredAssessment(env: Env, telegramUserId: number, updateId: number, product: 'assessment' | 'source_evidence' = 'assessment'): Promise<void> {
  const endpoint = new URL('/api/telegram/assessment/refund', insightBase(env))
  const response = await signedInsightJson(env, endpoint.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ telegramUserId: String(telegramUserId), updateId, product }),
  }, 16 * 1024)
  if (!isRecord(response) || response.success !== true) throw new Error('TELEGRAM_ASSESSMENT_REFUND_UNCONFIRMED')
}

function safeField(value: unknown, maxLength = 180): string {
  return typeof value === 'string' ? value.replace(/[\r\n\u0000-\u001f\u007f]/g, ' ').slice(0, maxLength) : 'n/a'
}

function guardFromResponse(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null
  const data = value.success === true && isRecord(value.data) ? value.data : value
  return isRecord(data) && isRecord(data.guard) ? data.guard : null
}

function safeOperationalErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  return /^(?:INSIGHT|TELEGRAM|KEY_REGISTRY|SCENARIO|ATTESTATION|POLYMARKET|KALSHI|MARKET|CREDIT|BOT)_[A-Z0-9_]{1,72}$/.test(message)
    ? message
    : 'UNCLASSIFIED'
}

function buildSummary(slug: string, action: 'buy_up' | 'buy_down', guard: Record<string, unknown>, locale: 'en' | 'zh' = 'en'): string {
  const market = isRecord(guard.market) ? guard.market : {}
  const quotes = isRecord(guard.quotes) ? guard.quotes : {}
  const timing = isRecord(guard.timing) ? guard.timing : {}
  const verdict = guard.verdict as GuardVerdict
  const status = verdict === 'ALLOW' || verdict === 'CAUTION' || verdict === 'BLOCK' ? verdict : 'UNKNOWN'
  const displayAction = action === 'buy_up' ? 'UP' : 'DOWN'
  const checks = Array.isArray(guard.checks) ? guard.checks.filter(isRecord) : []
  const checkSummary = checks.reduce<{ pass: number; caution: number; block: number }>((counts, item) => {
    if (item.status === 'pass') counts.pass++
    else if (item.status === 'caution') counts.caution++
    else if (item.status === 'block') counts.block++
    return counts
  }, { pass: 0, caution: 0, block: 0 })
  const quotedPrice = typeof quotes.chosenSidePrice === 'number' && Number.isFinite(quotes.chosenSidePrice)
    ? quotes.chosenSidePrice.toFixed(3)
    : 'n/a'
  const evaluatedAt = Number.isSafeInteger(timing.evaluatedAtMs) && (timing.evaluatedAtMs as number) >= 0 &&
      (timing.evaluatedAtMs as number) <= 8_640_000_000_000_000
    ? new Date(timing.evaluatedAtMs as number).toISOString()
    : 'n/a'
  if (locale === 'zh') return [
    `Polymarket 风险评估：${slug}`,
    `方向：${displayAction === 'UP' ? '上涨' : '下跌'} · 风险判定：${status}`,
    `场所报价：${quotedPrice}`,
    `市场有效：${typeof market.active === 'boolean' ? String(market.active) : '未知'}`,
    `检查结果：${checkSummary.pass} 通过、${checkSummary.caution} 提示、${checkSummary.block} 阻止`,
    `结算方：${safeField(market.settlementVenue)} · 来源：${safeField(market.resolutionSourceUrl)}`,
    `评估时间：${evaluatedAt}`,
    '交易权限：无',
    'PriorSeal：Insight 签名与可信密钥已验证',
    '这是只读风险评估，不是结果预测或交易建议。',
  ].join('\n')
  return [
    `Polymarket check: ${slug}`,
    `Side: ${displayAction} | Guard: ${status}`,
    `Venue quoted price: ${quotedPrice}`,
    `Market active: ${typeof market.active === 'boolean' ? String(market.active) : 'n/a'}`,
    `Checks: ${checkSummary.pass} pass, ${checkSummary.caution} caution, ${checkSummary.block} block`,
    `Settlement: ${safeField(market.settlementVenue)} | Source: ${safeField(market.resolutionSourceUrl)}`,
    `Assessed: ${evaluatedAt}`,
    'Transaction authority: none',
    'PriorSeal: Insight signature and trusted key verified',
    'Read-only metadata; not an outcome forecast or trade recommendation.',
  ].join('\n')
}

async function checkMarket(
  env: Env,
  slug: string,
  action: 'buy_up' | 'buy_down',
  linked?: { telegramUserId: number; updateId: number },
  locale: 'en' | 'zh' = 'en',
  reference?: MarketReference,
): Promise<string> {
  const apiKey = env.INSIGHT_API_KEY
  const base = env.INSIGHT_BASE_URL
  const registryAddress = env.INSIGHT_KEY_REGISTRY_URL
  if (!apiKey || !base || !registryAddress) throw new Error('BOT_CONFIGURATION_INCOMPLETE')
  let baseUrl: URL
  let registryUrl: URL
  try {
    baseUrl = new URL(base)
    registryUrl = new URL(registryAddress)
  } catch { throw new Error('BOT_UPSTREAM_URL_INVALID') }
  if (baseUrl.protocol !== 'https:' || registryUrl.protocol !== 'https:' ||
      baseUrl.origin !== 'https://www.oracleinsight.xyz' || registryUrl.origin !== baseUrl.origin ||
      registryUrl.pathname !== '/.well-known/oracle-keys.json') throw new Error('BOT_UPSTREAM_URL_INVALID')

  const endpoint = new URL('/api/v1/safety/prediction-guard/attestation', baseUrl)
  endpoint.search = new URLSearchParams({ protocolId: PROTOCOL_ID, action, marketSlug: slug }).toString()
  const [response, registryDocument] = await Promise.all([
    linked
      ? assessLinkedPolymarket(env, linked.telegramUserId, linked.updateId, slug, action)
      : fetchJson(env, endpoint.toString(), { headers: { 'X-API-Key': apiKey, accept: 'application/json' } }),
    fetchJson(env, registryUrl.toString(), { headers: { accept: 'application/json' } }),
  ])
  const decision = isRecord(response) && 'decision' in response ? response.decision : response
  if (!isRecord(registryDocument)) throw new Error('KEY_REGISTRY_INVALID')
  const unwrapped = isRecord(decision) && decision.success === true && isRecord(decision.data) ? decision.data : decision
  const verification = await verifyInsightPolymarketGuardDecision(unwrapped, { keyRegistry: registryDocument as KeyRegistry })
  if (!verification.valid) throw new Error(`ATTESTATION_${verification.reason}`)
  const guard = guardFromResponse(unwrapped)
  if (!guard || guard.market === null || !isRecord(guard.market) || guard.market.marketSlug !== slug || guard.action !== action) {
    throw new Error('ATTESTED_RESULT_MISMATCH')
  }
  if (!isVerifiedScenarioEvidenceContract(guard.evidenceContract, {
    scenario: 'polymarket_binary',
    input: { protocolId: PROTOCOL_ID, action, marketSlug: slug },
  })) throw new Error('SCENARIO_EVIDENCE_INVALID')
  if (reference) {
    const quotes = isRecord(guard.quotes) ? guard.quotes : null
    const assessedPrice = quotes && typeof quotes.chosenSidePrice === 'number' ? quotes.chosenSidePrice : Number.NaN
    if (exceedsOnePriceTick(reference.price, assessedPrice, reference.tickSize)) throw new Error('POLYMARKET_PRICE_MOVED')
  }
  const billingText = isRecord(response) && typeof response.chargedCredits === 'number'
    ? locale === 'zh' ? `\n本次扣除 Insight 积分：${response.chargedCredits}` : `\nInsight credits charged: ${response.chargedCredits}`
    : ''
  const sourceLine = scenarioEvidenceSummary(guard.evidenceContract, locale)
  return `${buildSummary(slug, action, guard, locale)}${sourceLine ? `\n${sourceLine}` : ''}${billingText}`
}

async function checkPolymarketOutcome(
  env: Env,
  marketId: string,
  outcome: string,
  linked?: { telegramUserId: number; updateId: number },
  locale: 'en' | 'zh' = 'en',
  reference?: MarketReference,
): Promise<string> {
  const apiKey = env.INSIGHT_API_KEY
  const base = insightBase(env)
  const registryAddress = env.INSIGHT_KEY_REGISTRY_URL
  if (!apiKey || !registryAddress) throw new Error('BOT_CONFIGURATION_INCOMPLETE')
  const registryUrl = new URL(registryAddress)
  if (registryUrl.protocol !== 'https:' || registryUrl.origin !== base.origin || registryUrl.pathname !== '/.well-known/oracle-keys.json') {
    throw new Error('BOT_UPSTREAM_URL_INVALID')
  }
  const assessmentUrl = new URL('/api/v1/safety/prediction-guard', base)
  const [response, registryDocument] = await Promise.all([
    linked
      ? assessLinkedPolymarketMarket(env, linked.telegramUserId, linked.updateId, marketId, outcome)
      : fetchJson(env, assessmentUrl.toString(), {
          method: 'POST',
          headers: { 'X-API-Key': apiKey, 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ marketId, outcome }),
        }),
    fetchJson(env, registryUrl.toString(), { headers: { accept: 'application/json' } }),
  ])
  if (!isRecord(registryDocument)) throw new Error('KEY_REGISTRY_INVALID')
  const decision = isRecord(response) && 'decision' in response ? response.decision : response
  const verified = await verifyInsightPolymarketMarketAssessmentAttestation(decision, { keyRegistry: registryDocument as KeyRegistry })
  if (!verified.valid || !verified.trusted || verified.expired) throw new Error(`ATTESTATION_${verified.reason}`)
  const root = isRecord(decision) && decision.success === true && isRecord(decision.data) ? decision.data : decision
  const assessment = isRecord(root) && isRecord(root.assessment) ? root.assessment : null
  const market = assessment && isRecord(assessment.market) ? assessment.market : null
  const selectedOutcome = assessment && isRecord(assessment.outcome) ? assessment.outcome : null
  if (!assessment || !market || !selectedOutcome || market.id !== marketId || selectedOutcome.name !== outcome) {
    throw new Error('ATTESTED_RESULT_MISMATCH')
  }
  if (!isVerifiedScenarioEvidenceContract(assessment.evidenceContract, {
    scenario: 'polymarket_market',
    input: { marketId, outcome },
  })) throw new Error('SCENARIO_EVIDENCE_INVALID')
  const probability = typeof selectedOutcome.probability === 'number' && Number.isFinite(selectedOutcome.probability)
    ? selectedOutcome.probability
    : Number.NaN
  if (reference && exceedsOnePriceTick(reference.price, probability, reference.tickSize)) throw new Error('POLYMARKET_PRICE_MOVED')
  const checks = Array.isArray(assessment.checks) ? assessment.checks.filter(isRecord) : []
  const counts = checks.reduce<{ pass: number; caution: number; block: number }>((total, item) => {
    if (item.status === 'pass') total.pass++
    else if (item.status === 'caution') total.caution++
    else if (item.status === 'block') total.block++
    return total
  }, { pass: 0, caution: 0, block: 0 })
  const verdict = ['ALLOW', 'CAUTION', 'BLOCK'].includes(String(assessment.verdict)) ? String(assessment.verdict) : 'UNKNOWN'
  const price = Number.isFinite(probability) ? `${(probability * 100).toFixed(1)}%` : 'unavailable'
  const question = safeField(market.question, 240)
  const sourceLine = scenarioEvidenceSummary(assessment.evidenceContract, locale)
  const details = locale === 'zh'
    ? [`Polymarket 市场评估`, `问题：${question}`, `市场 ID：${marketId}`, `选择：${outcome}`, `风险判定：${verdict} · 场所报价：${price}`, `检查：${counts.pass} 通过 · ${counts.caution} 提示 · ${counts.block} 阻止`, `读取时市场状态：${market.active === true && market.closed === false ? '开放' : '未开放或状态未知'}；未核验最终结果或结算`, ...(sourceLine ? [sourceLine] : []), `有效期至：${String(verified.validUntil ?? '未知')}`, '可信签名已验证。此结果不是预测、交易建议或交易授权。']
    : [`Polymarket market assessment`, `Question: ${question}`, `Market ID: ${marketId}`, `Outcome: ${outcome}`, `Risk verdict: ${verdict} · venue quote: ${price}`, `Checks: ${counts.pass} pass · ${counts.caution} caution · ${counts.block} block`, `Read-time market status: ${market.active === true && market.closed === false ? 'open' : 'not open or unknown'}; final outcome and settlement not verified`, ...(sourceLine ? [sourceLine] : []), `Valid until: ${String(verified.validUntil ?? 'unknown')}`, 'Trusted signature verified. This is not a forecast, trade recommendation, or transaction authorization.']
  const billingText = isRecord(response) && typeof response.chargedCredits === 'number'
    ? locale === 'zh' ? `本次扣除 Insight 积分：${response.chargedCredits}` : `Insight credits charged: ${response.chargedCredits}`
    : ''
  return [...details, ...(billingText ? [billingText] : [])].join('\n')
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/health') return new Response('ok')
    if (url.pathname === '/telegram/lending/assess' || url.pathname === '/telegram/swap/settle') {
      return new Response('This assessment flow is not open for user testing.', {
        status: 410,
        headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' },
      })
    }
    if (request.method === 'POST' && url.pathname === '/admin/register-webhook') {
      if (!env.WEBHOOK_SETUP_SECRET) return new Response('not found', { status: 404 })
      const authorization = request.headers.get('Authorization')
      const setupToken = authorization?.match(/^Bearer\s+(.+)$/i)?.[1] ?? null
      if (!await secretMatches(env.WEBHOOK_SETUP_SECRET, setupToken)) return new Response('unauthorized', { status: 401 })
      if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_WEBHOOK_SECRET) return new Response('service unavailable', { status: 503 })

      try {
        const telegramResponse = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/setWebhook`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            url: new URL('/telegram/webhook', url.origin).toString(),
            secret_token: env.TELEGRAM_WEBHOOK_SECRET,
            allowed_updates: ['message', 'callback_query'],
          }),
          signal: AbortSignal.timeout(10_000),
        })
        const telegramText = await readBoundedStream(telegramResponse.body, 8 * 1024)
        if (!telegramResponse.ok || telegramText === null) return new Response('webhook registration failed', { status: 502 })
        const telegramResult: unknown = JSON.parse(telegramText)
        if (!isRecord(telegramResult) || telegramResult.ok !== true || telegramResult.result !== true) {
          return new Response('webhook registration failed', { status: 502 })
        }
        const commandLists = {
          en: [
            { command: 'start', description: 'Open the assessment menu' },
            { command: 'menu', description: 'Choose an assessment scenario' },
            { command: 'check', description: 'Assess a Polymarket market or event' },
            { command: 'kalshi', description: 'Assess a Kalshi market' },
            { command: 'link', description: 'Link your Insight account' },
            { command: 'account', description: 'View credits and account' },
            { command: 'usage', description: 'View recent assessments' },
            { command: 'privacy', description: 'Read the privacy notice' },
            { command: 'language', description: 'Change display language' },
            { command: 'help', description: 'How to use this bot' },
            { command: 'cancel', description: 'Cancel the current step' },
            { command: 'unlink', description: 'Unlink your Insight account' },
            { command: 'lending', description: 'Assess a lending scenario' },
            { command: 'perp', description: 'Assess a supported perpetual market' },
            { command: 'swap', description: 'Assess a reviewed DEX route' },
          ],
        }
        const commandsResponse = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/setMyCommands`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ commands: commandLists.en }),
          signal: AbortSignal.timeout(10_000),
        })
        const commandsText = await readBoundedStream(commandsResponse.body, 8 * 1024)
        if (!commandsResponse.ok || commandsText === null) return new Response('bot command registration failed', { status: 502 })
        const commandsResult: unknown = JSON.parse(commandsText)
        if (!isRecord(commandsResult) || commandsResult.ok !== true || commandsResult.result !== true) {
          return new Response('bot command registration failed', { status: 502 })
        }
        const localizedCommandsResponse = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/deleteMyCommands`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ language_code: 'zh' }),
          signal: AbortSignal.timeout(10_000),
        })
        const localizedCommandsText = await readBoundedStream(localizedCommandsResponse.body, 8 * 1024)
        if (!localizedCommandsResponse.ok || localizedCommandsText === null) return new Response('localized bot command registration failed', { status: 502 })
        const localizedCommandsResult: unknown = JSON.parse(localizedCommandsText)
        if (!isRecord(localizedCommandsResult) || localizedCommandsResult.ok !== true || localizedCommandsResult.result !== true) {
          return new Response('localized bot command registration failed', { status: 502 })
        }
        return new Response('webhook registered')
      } catch {
        return new Response('webhook registration failed', { status: 502 })
      }
    }
    if (request.method !== 'POST' || url.pathname !== '/telegram/webhook') return new Response('not found', { status: 404 })
    if (!env.TELEGRAM_WEBHOOK_SECRET || !env.TELEGRAM_BOT_TOKEN || !env.INSIGHT_API_KEY) {
      return new Response('service unavailable', { status: 503 })
    }
    if (!await secretMatches(env.TELEGRAM_WEBHOOK_SECRET, request.headers.get('X-Telegram-Bot-Api-Secret-Token'))) {
      return new Response('unauthorized', { status: 401 })
    }

    const text = await readBoundedText(request, MAX_BODY_BYTES)
    if (text === null) return new Response('payload too large', { status: 413 })
    let raw: unknown
    try { raw = JSON.parse(text) as unknown } catch { return new Response('invalid json', { status: 400 }) }
    const update = parseUpdate(raw)
    if (!update) return new Response('invalid update', { status: 400 })
    const callback = update.callback_query
    const message = update.message ?? callback?.message
    if (!message) return new Response('ok')
    const messageText = message.text ?? ''
    const miniAppPayload = message.web_app_data ? parseScenarioMiniAppData(message.web_app_data.data) : null
    const accountAddressPayload = message.web_app_data ? parseScenarioAccountAddressData(message.web_app_data.data) : null
    let command = accountAddressPayload
      ? { command: 'scenario-run' as const, args: '' }
      : miniAppPayload
      ? { command: miniAppPayload.scenario === 'base_lending' ? 'lending' as const : miniAppPayload.scenario === 'hyperliquid_perps' ? 'perp' as const : 'swap' as const, args: 'mini-app' }
      : commandOf(messageText) ?? directPolymarketLinkCommand(messageText) ?? directKalshiLinkCommand(messageText)
    let confirmedAssessment: {
      slug: string; side: string; cost: number; referencePrice: number; tickSize: number; expiresAt: number
    } | null = null
    let confirmedReference: MarketReference | null = null
    let confirmedScenario: { scenario: string; request: Record<string, unknown>; cost: number } | null = null
    let confirmedEvidence: { marketId: string; cost: number } | null = null
    let confirmedKalshi: { ticker: string; side: 'yes' | 'no'; cost: number; referencePrice: number; tickSize: number } | null = null
    let confirmationReceivedAtMs: number | null = null
    const locale = await localeOf(env, update)
    if (message.web_app_data && !miniAppPayload && !accountAddressPayload) {
      if (message.chat.id > 0 && allowedChat(message.chat.id, env.ALLOWED_CHAT_IDS)) {
        await sendTelegramMessage(env, message.chat.id,
          locale === 'zh' ? '表单数据无效或已过期。请重新打开场景表单再试；没有发起评估。' : 'The form data is invalid or expired. Reopen the scenario form and try again. No assessment was started.',
          localizedMenu(locale, env))
      }
      return new Response('ok')
    }
    if (accountAddressPayload) {
      if (message.chat.id <= 0 || !allowedChat(message.chat.id, env.ALLOWED_CHAT_IDS)) return new Response('ok')
      const state = env.STATE.getByName(String(message.chat.id))
      const pending = await state.consumeScenarioAccountAddress(accountAddressPayload.token, message.chat.id, Math.floor(Date.now() / 1000))
      const input = pending && isRecord(pending.request.input) ? pending.request.input : null
      if (!pending || !input) {
        await sendTelegramMessage(env, message.chat.id,
          locale === 'zh' ? '地址确认已过期或已使用。请重新选择场景并确认；没有发起评估。' : 'This address confirmation expired or was used. Start a fresh assessment; no assessment was started.',
          localizedMenu(locale, env))
        return new Response('ok')
      }
      input.accountAddress = accountAddressPayload.accountAddress
      confirmedScenario = pending
      command = { command: 'scenario-run', args: '' }
    }
    if (callback) {
      const callbackData = callback.data ?? ''
      if (message.chat.id <= 0 || callback.from.id !== message.chat.id) {
        await answerTelegramCallback(env, callback.id, 'Open this assessment in your private chat with the bot.')
        return new Response('ok')
      }
      if (!allowedChat(message.chat.id, env.ALLOWED_CHAT_IDS)) {
        await answerTelegramCallback(env, callback.id, 'This private beta is not enabled for this chat yet.')
        return new Response('ok')
      }
      if (callbackData === 'language:en' || callbackData === 'language:zh') {
        const selectedLocale = callbackData === 'language:zh' ? 'zh' : 'en'
        await env.STATE.getByName(String(message.chat.id)).setLocale(message.chat.id, selectedLocale)
        await answerTelegramCallback(env, callback.id)
        await sendTelegramMessage(env, message.chat.id,
          selectedLocale === 'zh' ? '语言已切换为简体中文。' : 'Language set to English.',
          localizedMenu(selectedLocale, env))
        return new Response('ok')
      }
      if (callbackData === 'market:generic:menu') {
        await answerTelegramCallback(env, callback.id)
        await sendTelegramMessage(env, message.chat.id, locale === 'zh'
          ? '直接发送 Polymarket event 或 market 链接；也可用 /check <链接|slug|ID>。Event 会先列出开放的子市场，再选择 Yes/No。报价、费用和余额会先展示，只有你确认后才评估。'
          : 'Send a Polymarket event or market link directly, or use /check <link|slug|ID>. For an event, choose an open market and then Yes/No. The quote, cost, and balance appear before assessment; nothing runs until you confirm.')
        return new Response('ok')
      }
      if (callbackData === 'market:kalshi:menu') {
        await answerTelegramCallback(env, callback.id)
        await sendTelegramMessage(env, message.chat.id, locale === 'zh'
          ? '发送 Kalshi 市场链接或 /kalshi <ticker>。机器人只评估 Kalshi 的二元市场；你会先选择 YES/NO，再审核实时报价、费用和余额。确认前不会运行评估。'
          : 'Send a Kalshi market link or use /kalshi <ticker>. The bot assesses binary markets only. Choose YES/NO, review the live quote, price, and balance, then confirm. No assessment runs before confirmation.')
        return new Response('ok')
      }
      const kalshiSelectMatch = /^kalshi-select:([a-f0-9]{24}):(yes|no)$/.exec(callbackData)
      if (kalshiSelectMatch) {
        const selection = await env.STATE.getByName(String(message.chat.id)).consumeKalshiMarketSelection(
          kalshiSelectMatch[1]!, message.chat.id, kalshiSelectMatch[2] as 'yes' | 'no', Math.floor(Date.now() / 1_000),
        )
        if (!selection) {
          await answerTelegramCallback(env, callback.id, locale === 'zh' ? '市场选项已过期，请重新发送链接。' : 'The market choice expired. Send the link again.')
          return new Response('ok')
        }
        await answerTelegramCallback(env, callback.id, locale === 'zh' ? '正在读取报价和账户信息。' : 'Checking the quote and account.')
        command = { command: 'kalshi', args: selection.ticker + ' ' + selection.side }
      }
      const eventPageMatch = /^market:event:([a-f0-9]{24}):page:([0-9]{1,2})$/.exec(callbackData)
      const eventMarketMatch = /^market:event:([a-f0-9]{24}):select:([0-9]{1,2}):([0-7])$/.exec(callbackData)
      if (eventPageMatch || eventMarketMatch) {
        const token = (eventPageMatch ?? eventMarketMatch)![1]!
        const state = env.STATE.getByName(String(message.chat.id))
        const now = Math.floor(Date.now() / 1_000)
        if (eventMarketMatch) {
          const market = await state.consumeEventMarketSelection(token, message.chat.id, Number(eventMarketMatch[2]), Number(eventMarketMatch[3]), now)
          if (!market) {
            await answerTelegramCallback(env, callback.id, locale === 'zh' ? '候选项已过期，请重新发送 event 链接。' : 'These market choices expired. Send the event link again.')
            return new Response('ok')
          }
          await answerTelegramCallback(env, callback.id, locale === 'zh' ? '已选择市场，正在读取 Yes/No 选项。' : 'Market selected. Loading its Yes/No outcomes.')
          command = { command: 'check', args: market.id }
        } else {
          const page = await state.getEventMarketSelectionPage(token, message.chat.id, Number(eventPageMatch![2]), now)
          if (!page) {
            await answerTelegramCallback(env, callback.id, locale === 'zh' ? '候选项已过期，请重新发送 event 链接。' : 'These market choices expired. Send the event link again.')
            return new Response('ok')
          }
          await answerTelegramCallback(env, callback.id)
          await sendTelegramMessage(env, message.chat.id, locale === 'zh'
            ? `${safeField(page.eventTitle, 220)}\n选择一个开放的子市场（第 ${page.page + 1}/${page.pageCount} 页），然后选择 Yes 或 No。`
            : `${safeField(page.eventTitle, 220)}\nChoose an open market (page ${page.page + 1} of ${page.pageCount}), then choose Yes or No.`,
          eventMarketSelectionKeyboard(token, page.page, page.pageCount, page.markets, locale))
          return new Response('ok')
        }
      }
      if (callbackData.startsWith('market:select:')) {
        const match = /^market:select:([a-f0-9]{24}):([01])$/.exec(callbackData)
        const selection = match
          ? await env.STATE.getByName(String(message.chat.id)).consumeMarketSelection(match[1]!, message.chat.id, Number(match[2]), Math.floor(Date.now() / 1_000))
          : null
        if (!selection) {
          await answerTelegramCallback(env, callback.id, locale === 'zh' ? '市场选项已过期，请重新选择。' : 'The market options expired. Please choose again.')
          return new Response('ok')
        }
        await answerTelegramCallback(env, callback.id, locale === 'zh' ? '正在读取当前报价和账户信息。' : 'Checking the current quote and account.')
        command = { command: 'check', args: `${selection.marketId} ${JSON.stringify(selection.outcome)}` }
      } else if (callbackData === 'market:btc:menu') {
        await answerTelegramCallback(env, callback.id)
        await sendTelegramMessage(env, message.chat.id, locale === 'zh'
          ? '选择要评估的方向。点击后会生成新报价；在确认前不会发起评估或扣除积分。'
          : 'Choose a side to assess. This creates a fresh quote; no assessment or credit charge happens until you confirm.', localizedMarketSideKeyboard(locale))
        return new Response('ok')
      }
      if (callbackData === 'menu:cancel') {
        await answerTelegramCallback(env, callback.id, 'Cancelled.')
        await sendTelegramMessage(env, message.chat.id, locale === 'zh' ? '已取消，没有发起评估。准备好后使用 /menu。' : 'Cancelled. No assessment was requested. Use /menu whenever you are ready.', localizedMenu(locale, env))
        return new Response('ok')
      }
      if (callbackData === 'account:link' || callbackData === 'account:status') {
        await answerTelegramCallback(env, callback.id)
        command = { command: callbackData.endsWith(':link') ? 'link' : 'account', args: '' }
      } else if (callbackData.startsWith('scene:')) {
        const target: TelegramScenario | null = callbackData === 'scene:base_lending' || callbackData === 'scene:lending' ? 'base_lending' : callbackData === 'scene:hyperliquid_perps' || callbackData === 'scene:perp' ? 'hyperliquid_perps' : callbackData === 'scene:dex_swap' || callbackData === 'scene:swap' ? 'dex_swap' : null
        if (!target) { await answerTelegramCallback(env, callback.id, 'Unknown scenario.'); return new Response('ok') }
        await answerTelegramCallback(env, callback.id)
        const url = scenarioMiniAppUrl(env, target)
        if (!url) {
          await sendTelegramMessage(env, message.chat.id, locale === 'zh' ? '场景表单暂不可用，请稍后重试。' : 'The scenario form is temporarily unavailable. Please try again later.')
          return new Response('ok')
        }
        const sceneName = target === 'base_lending' ? (locale === 'zh' ? '借贷' : 'lending') : target === 'hyperliquid_perps' ? (locale === 'zh' ? '永续合约' : 'perpetuals') : 'DEX Swap'
        await sendTelegramMessage(env, message.chat.id,
          locale === 'zh' ? `填写${sceneName}场景参数。机器人会先展示积分价格和余额，只有你确认后才读取实时数据。` : `Enter your ${sceneName} scenario. The bot shows the credit price and balance first; live data is read only after you confirm.`,
          { inline_keyboard: [[{ text: locale === 'zh' ? `打开${sceneName}表单` : `Open ${sceneName} form`, web_app: { url } }], [{ text: locale === 'zh' ? '取消' : 'Cancel', callback_data: 'menu:cancel' }]] })
        return new Response('ok')
      } else if (callbackData.startsWith('scenario-confirm:')) {
        const token = callbackData.slice('scenario-confirm:'.length)
        if (!/^[a-f0-9]{24}$/.test(token)) { await answerTelegramCallback(env, callback.id, locale === 'zh' ? '确认无效。' : 'Invalid confirmation.'); return new Response('ok') }
        const state = env.STATE.getByName(String(message.chat.id))
        const defaultScenarioUrl = scenarioMiniAppUrl(env, 'base_lending')
        const addressStep = await state.confirmScenarioAccountRead(token, message.chat.id, Math.floor(Date.now() / 1000))
        if (addressStep) {
          if (!defaultScenarioUrl) {
            state.releaseScenarioAccountRead(token, message.chat.id, Math.floor(Date.now() / 1000))
            await answerTelegramCallback(env, callback.id, locale === 'zh' ? '场景表单暂不可用。' : 'The scenario form is temporarily unavailable.')
            await sendTelegramMessage(env, message.chat.id, locale === 'zh' ? '暂时无法安全打开地址表单。未发起评估；请稍后重试。' : 'The address form could not be opened safely. No assessment was started; please retry later.')
            return new Response('ok')
          }
            const url = new URL(defaultScenarioUrl)
            url.searchParams.set('scenario', addressStep.scenario)
            url.searchParams.set('accountReadToken', token)
            await answerTelegramCallback(env, callback.id, locale === 'zh' ? '已确认，请输入本次读取的公开地址。' : 'Confirmed. Enter a public address for this one-time read.')
            await sendTelegramMessage(env, message.chat.id,
              locale === 'zh'
                ? '已确认评估。请在 Mini App 中重新输入公开地址；Bot 不会在确认报价中保存地址。地址只用于本次读取。'
                : 'Assessment confirmed. Re-enter the public address in the Mini App. The bot does not store it in the confirmation quote; it is used only for this read.',
              { inline_keyboard: [[{ text: locale === 'zh' ? '输入公开地址' : 'Enter public address', web_app: { url: url.toString() } }], [{ text: locale === 'zh' ? '取消' : 'Cancel', callback_data: 'menu:cancel' }]] })
            return new Response('ok')
        }
        confirmedScenario = await state.consumeScenarioQuote(token, message.chat.id, Math.floor(Date.now() / 1000))
        if (!confirmedScenario) {
          await answerTelegramCallback(env, callback.id)
          await sendTelegramMessage(env, message.chat.id,
            locale === 'zh' ? '此确认已过期或已使用。请重新打开场景表单并核对新价格。' : 'This confirmation expired or was used. Reopen the scenario form to review a fresh price.',
            localizedMenu(locale, env))
          return new Response('ok')
        }
        await answerTelegramCallback(env, callback.id, locale === 'zh' ? '已确认，正在读取当前数据并评估。' : 'Confirmed. Reading current data and assessing.')
        command = { command: 'scenario-run', args: '' }
      } else if (callbackData.startsWith('evidence-confirm:')) {
        const token = callbackData.slice('evidence-confirm:'.length)
        if (!/^[a-f0-9]{24}$/.test(token)) { await answerTelegramCallback(env, callback.id, locale === 'zh' ? '确认无效。' : 'Invalid confirmation.'); return new Response('ok') }
        const state = env.STATE.getByName(String(message.chat.id))
        confirmedEvidence = await state.consumeEvidenceQuote(token, message.chat.id, Math.floor(Date.now() / 1000))
        if (!confirmedEvidence) { await answerTelegramCallback(env, callback.id, locale === 'zh' ? '此确认已过期或已使用，请重新准备。' : 'This confirmation expired or was used. Please prepare it again.'); return new Response('ok') }
        await answerTelegramCallback(env, callback.id, locale === 'zh' ? '已确认，正在获取并验证 BLS 来源证据。' : 'Confirmed. Collecting and verifying BLS source evidence.')
        command = { command: 'evidence', args: confirmedEvidence.marketId }
      } else if (callbackData.startsWith('confirm:')) {
        const token = callbackData.slice('confirm:'.length)
        if (!/^[a-f0-9]{24}$/.test(token)) {
          await answerTelegramCallback(env, callback.id, locale === 'zh' ? '确认按钮无效，请重新开始。' : 'This confirmation is invalid. Please start again.')
          return new Response('ok')
        }
        const state = env.STATE.getByName(String(message.chat.id))
        confirmedAssessment = await state.consumeAssessmentQuote(token, message.chat.id, Math.floor(Date.now() / 1000))
        if (!confirmedAssessment) {
          await answerTelegramCallback(env, callback.id, locale === 'zh' ? '此确认已使用或已过期，请重新报价。' : 'This confirmation was used or expired. Please request a fresh quote.')
          return new Response('ok')
        }
        confirmationReceivedAtMs = Date.now()
        await answerTelegramCallback(env, callback.id, locale === 'zh' ? '已确认，正在评估。' : 'Confirmed. Assessment is starting.')
        command = { command: 'check', args: `${confirmedAssessment.slug} ${confirmedAssessment.side}` }
      } else if (callbackData.startsWith('kalshi-confirm:')) {
        const token = callbackData.slice('kalshi-confirm:'.length)
        if (!/^[a-f0-9]{24}$/.test(token)) {
          await answerTelegramCallback(env, callback.id, locale === 'zh' ? '确认按钮无效，请重新开始。' : 'This confirmation is invalid. Please start again.')
          return new Response('ok')
        }
        const quote = await env.STATE.getByName(String(message.chat.id)).consumeAssessmentQuote(token, message.chat.id, Math.floor(Date.now() / 1_000))
        if (!quote || !['yes', 'no'].includes(quote.side)) {
          await answerTelegramCallback(env, callback.id, locale === 'zh' ? '此确认已使用或过期，请重新报价。' : 'This confirmation was used or expired. Request a fresh quote.')
          return new Response('ok')
        }
        confirmedKalshi = { ticker: quote.slug, side: quote.side as 'yes' | 'no', cost: quote.cost, referencePrice: quote.referencePrice, tickSize: quote.tickSize }
        confirmationReceivedAtMs = Date.now()
        await answerTelegramCallback(env, callback.id, locale === 'zh' ? '已确认，正在评估。' : 'Confirmed. Assessment is starting.')
        command = { command: 'kalshi', args: quote.slug + ' ' + quote.side }
      } else if (callbackData === 'market:btc:up' || callbackData === 'market:btc:down') {
        const side = callbackData.endsWith(':up') ? 'up' : 'down'
        await answerTelegramCallback(env, callback.id, locale === 'zh' ? '正在获取当前价格和账户信息。' : 'Checking the current price and account.')
        command = { command: 'check', args: `btc ${side}` }
      } else if (kalshiSelectMatch) {
        // The selected Kalshi side has already been validated above.
      } else {
        await answerTelegramCallback(env, callback.id, 'This button has expired. Use /start for a fresh menu.')
        return new Response('ok')
      }
    }
    if (!command) return new Response('ok')
    if (!allowedChat(message.chat.id, env.ALLOWED_CHAT_IDS)) {
      if (!env.ALLOWED_CHAT_IDS && message.chat.id > 0 && command.command === 'start') {
        await sendTelegramMessage(env, message.chat.id, `Private beta is not enabled for this chat yet. Your chat ID is ${message.chat.id}.`)
      }
      return new Response('ok')
    }
    if ((command.command === 'start' || command.command === 'help' || command.command === 'menu' || command.command === 'usage' || command.command === 'privacy' || command.command === 'cancel' || command.command === 'language') && message.chat.id <= 0) {
      await sendTelegramMessage(env, message.chat.id, 'Open a private chat with this bot to view your account and request assessments.')
      return new Response('ok')
    }
    if ((command.command === 'link' || command.command === 'unlink' || command.command === 'account' || command.command === 'lending' || command.command === 'perp' || command.command === 'swap' || command.command === 'kalshi') && message.chat.id <= 0) {
      await sendTelegramMessage(env, message.chat.id, 'Account linking, credits, and scenario assessments are available in a private chat with the bot.')
      return new Response('ok')
    }
    if ((command.command === 'check' || command.command === 'kalshi' || command.command === 'evidence' || command.command === 'evidence-record') && message.chat.id <= 0) {
      await sendTelegramMessage(env, message.chat.id, 'Prediction-market assessments and evidence are available in a private chat with the bot.')
      return new Response('ok')
    }

    const checkArgs = command.command === 'check' ? parseCheckArgs(command.args) : { market: null, outcome: null }
    const requestedMarket = checkArgs.market
    const requestedSide = checkArgs.outcome
    const normalizedMarket = requestedMarket ? polymarketReference(requestedMarket) : null
    const requestedReference = requestedMarket && /^(btc|bitcoin)$/i.test(requestedMarket)
      ? { kind: 'market' as const, value: assessableBtcPriceContractSlug(), allowEventFallback: false }
      : normalizedMarket
    const requestedSlug = requestedReference?.value ?? null
    const kalshiArgs = command.command === 'kalshi' ? command.args.split(/\s+/).filter(Boolean) : []
    const kalshiTicker = kalshiArgs.length >= 1 && kalshiArgs.length <= 2
      ? (() => { try { return kalshiTickerFromReference(kalshiArgs[0]!) } catch { return null } })()
      : null
    const kalshiSide = kalshiArgs.length === 2 && ['yes', 'no'].includes(kalshiArgs[1]!.toLowerCase())
      ? kalshiArgs[1]!.toLowerCase() as 'yes' | 'no'
      : null
    const validKalshiInput = command.command === 'kalshi' && Boolean(kalshiTicker) && (kalshiArgs.length === 1 || kalshiSide !== null)
    const validMarketLookup = command.command === 'check' && Boolean(requestedReference && !requestedSide)
    const validCheck = command.command === 'check' && requestedReference?.kind === 'market' && Boolean(requestedSlug && requestedSide && requestedSide.trim().length <= 100 &&
      !/[\u0000-\u001f\u007f]/.test(requestedSide) && requestedSide.trim())
    const evidenceArgs = command.command === 'evidence' ? command.args.split(/\s+/).filter(Boolean) : []
    const [requestedMarketId, ...extraEvidenceArgs] = evidenceArgs
    const validEvidence = command.command === 'evidence' && Boolean(requestedMarketId && !extraEvidenceArgs.length &&
      requestedMarketId.length <= 100 && /^[a-z0-9][a-z0-9_-]*$/i.test(requestedMarketId))
    const evidenceRecordArgs = command.command === 'evidence-record' ? command.args.split(/\s+/).filter(Boolean) : []
    const [requestedEvidenceRecordId, ...extraEvidenceRecordArgs] = evidenceRecordArgs
    const validEvidenceRecord = command.command === 'evidence-record' && Boolean(requestedEvidenceRecordId && !extraEvidenceRecordArgs.length &&
      /^\d{1,16}$/.test(requestedEvidenceRecordId) && Number.isSafeInteger(Number(requestedEvidenceRecordId)))
    const scenarioCommand = miniAppPayload ?? (command.command === 'lending' || command.command === 'perp' || command.command === 'swap'
      ? parseScenarioCommand(command.command, command.args)
      : null
    )
    const object = env.STATE.getByName(String(message.chat.id))
    const reservation = await object.reserveUpdate(
      update.update_id,
      Math.floor(Date.now() / 1000),
      validCheck || validMarketLookup || validEvidence || validKalshiInput || command.command === 'scenario-run' || Boolean(scenarioCommand) ? 'check' : 'other',
    )
    if (reservation === 'duplicate') return new Response('ok')
    if (reservation === 'in_progress') return new Response('update is still being processed', { status: 503 })
    let reply: string | null = null
    let replyMarkup: Record<string, unknown> | undefined
    let evidenceDocument: { recordId: number; value: unknown } | undefined
    let reservedFreeTrial = false
    let reservedSponsoredBudget = false
    let successfulPolymarketAssessment = false
    let linkedAssessmentForRefund: { telegramUserId: number; updateId: number; product?: 'source_evidence' } | null = null
    if (reservation === 'rate_limited') {
      reply = `Request limit reached: up to ${MAX_SCENARIO_REQUESTS_PER_HOUR} scenario/source assessment requests per rolling hour and ${MAX_SCENARIO_REQUESTS_PER_DAY} per rolling day per chat.`
    } else if (command.command === 'scenario-run' && confirmedScenario) {
      try {
        const account = await telegramAccountStatus(env, message.chat.id)
        const currentCost = account.scenarioAssessmentCostCredits
        const available = Math.max(0, (account.balance ?? 0) - (account.frozen ?? 0))
        if (!account.linked) throw new Error('TELEGRAM_ACCOUNT_NOT_LINKED')
        if (!Number.isSafeInteger(currentCost) || currentCost !== confirmedScenario.cost) throw new Error('SCENARIO_PRICE_CHANGED')
        if (available < currentCost) throw new Error('CREDIT_EXHAUSTED')
        linkedAssessmentForRefund = { telegramUserId: message.chat.id, updateId: update.update_id }
        const assessed = await assessLinkedScenario(env, message.chat.id, update.update_id, confirmedScenario.request, locale)
        reply = `${assessed.text}\nThe market data in this report is a snapshot at the assessment time, not a live quote.`
        evidenceDocument = { recordId: update.update_id, value: assessed.evidence }
        successfulPolymarketAssessment = true
      } catch (error) {
        const code = safeOperationalErrorCode(error)
        console.error(JSON.stringify({ event: 'telegram_scenario_assessment_failed', code, scenario: confirmedScenario.scenario }))
        const duplicateUpdate = code === 'INSIGHT_HTTP_409' || code === 'TELEGRAM_UPDATE_ALREADY_CHARGED'
        let refundConfirmed = false
        if (duplicateUpdate) {
          // A conflict means this idempotency key may already belong to a prior
          // successful assessment. Never refund it as compensation for a replay.
          linkedAssessmentForRefund = null
        } else {
          try { await refundUndeliveredAssessment(env, message.chat.id, update.update_id); refundConfirmed = true }
          catch (refundError) {
            const refundCode = safeOperationalErrorCode(refundError)
            console.error(JSON.stringify({ event: 'telegram_scenario_refund_failed', code: refundCode }))
          }
        }
        if (refundConfirmed) linkedAssessmentForRefund = null
        reply = duplicateUpdate
          ? (locale === 'zh'
            ? '这个 Telegram 更新编号已处理过，本次没有重复评估或冲正原扣费。请重新打开场景表单并生成新的确认。'
            : 'This Telegram update was already handled. No duplicate assessment was run and the earlier charge was not reversed. Reopen the scenario form to create a fresh confirmation.')
          : refundConfirmed
          ? (code === 'SCENARIO_PRICE_CHANGED'
            ? (locale === 'zh' ? '评估价格已变化，本次没有扣费。请重新打开场景表单并确认新价格。' : 'The assessment price changed. Nothing was charged. Reopen the scenario form to review and confirm the new price.')
            : code === 'CREDIT_EXHAUSTED'
              ? (locale === 'zh' ? '当前可用积分不足，本次没有扣费。使用 /account 查看余额后再试。' : 'Available credits are insufficient. Nothing was charged; check /account and try again after topping up.')
              : code === 'TELEGRAM_ACCOUNT_NOT_LINKED'
                ? (locale === 'zh' ? 'Insight 账户绑定已失效，本次没有扣费。使用 /link 重新绑定后再试。' : 'The Insight account link is no longer active. Nothing was charged; use /link and try again.')
                : (locale === 'zh' ? '无法生成或验证可信评估。系统已确认本次没有扣费或已完成冲正；请稍后重试。' : 'A trusted assessment could not be produced or verified. The system confirmed that no charge remains for this attempt; please retry later.'))
          : (locale === 'zh' ? '无法生成或验证可信评估，系统暂时无法确认冲正。请先用 /account 查看余额，再联系支持；不要重复提交。' : 'A trusted assessment could not be produced or verified, and the system could not confirm the reversal. Check /account and contact support before retrying.')
      }
      replyMarkup = localizedMenu(locale, env)
    } else if (command.command === 'kalshi') {
      if (!validKalshiInput || !kalshiTicker) {
        reply = locale === 'zh'
          ? '用法：/kalshi <Kalshi 市场链接或 ticker> [yes|no]。也可以直接发送 Kalshi 市场链接。'
          : 'Usage: /kalshi <Kalshi market link or ticker> [yes|no]. You can also send a Kalshi market link directly.'
        replyMarkup = localizedMenu(locale, env)
      } else {
        const selectedSide = confirmedKalshi?.side ?? kalshiSide
        try {
          const quoteReference = await fetchKalshiMarketReference(kalshiTicker, selectedSide ?? 'yes')
          if (!selectedSide) {
            const token = Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('')
            const now = Math.floor(Date.now() / 1_000)
            await object.createKalshiMarketSelection(token, message.chat.id, quoteReference.ticker, quoteReference.title, now + 300, now)
            const yesBid = quoteReference.yesBid === null ? 'n/a' : String(Math.round(quoteReference.yesBid * 100)) + '¢'
            const yesAsk = quoteReference.yesAsk === null ? 'n/a' : String(Math.round(quoteReference.yesAsk * 100)) + '¢'
            const noBid = quoteReference.noBid === null ? 'n/a' : String(Math.round(quoteReference.noBid * 100)) + '¢'
            const noAsk = quoteReference.noAsk === null ? 'n/a' : String(Math.round(quoteReference.noAsk * 100)) + '¢'
            reply = locale === 'zh'
              ? 'Kalshi 二元市场\n' + safeField(quoteReference.title, 220) + '\nTicker：' + quoteReference.ticker + '\nYES 买/卖：' + yesBid + ' / ' + yesAsk + ' · NO 买/卖：' + noBid + ' / ' + noAsk + '\n\n请选择要评估的市场一侧。接下来会先显示评估费用并等待你确认。'
              : 'Kalshi binary market\n' + safeField(quoteReference.title, 220) + '\nTicker: ' + quoteReference.ticker + '\nYES bid/ask: ' + yesBid + ' / ' + yesAsk + ' · NO bid/ask: ' + noBid + ' / ' + noAsk + '\n\nChoose a side to assess. The bot will show the assessment price and wait for your confirmation.'
            replyMarkup = kalshiSideKeyboard(token, locale)
          } else {
            const account = await telegramAccountStatus(env, message.chat.id)
            const cost = account.assessmentCostCredits
            const available = Math.max(0, (account.balance ?? 0) - (account.frozen ?? 0))
            if (!Number.isSafeInteger(cost) || !cost) {
              reply = locale === 'zh' ? '暂时无法核实评估价格；没有发起评估，请稍后重试。' : 'The assessment price could not be verified. No assessment ran; please retry later.'
            } else if (!account.linked && env.ALLOWED_CHAT_IDS?.trim() === '*') {
              reply = locale === 'zh' ? '赞助试用仅在封闭白名单试点中开放。请绑定 Insight 账户后使用自己的积分。' : 'Sponsored assessments are limited to the closed allowlisted pilot. Link your Insight account to use your credits.'
            } else if (account.linked && available < cost) {
              reply = locale === 'zh' ? '可用积分不足。本次需要 ' + cost + '，当前可用 ' + available + '。使用 /account 查看余额。' : 'Not enough available credits. This assessment needs ' + cost + '; available: ' + available + '. Use /account to review your balance.'
            } else if (!confirmedKalshi) {
              const quote = await issueKalshiQuote(object, message.chat.id, quoteReference, selectedSide, cost, account.linked, available, locale)
              reply = quote.text
              replyMarkup = quote.keyboard
            } else if (confirmedKalshi.ticker !== quoteReference.ticker || confirmedKalshi.cost !== cost) {
              const quote = await issueKalshiQuote(object, message.chat.id, quoteReference, selectedSide, cost, account.linked, available, locale)
              reply = locale === 'zh' ? '市场或评估费用已变化，旧确认已作废。请核对新报价：\n\n' + quote.text : 'The market or assessment price changed; the old confirmation is void. Review this updated quote:\n\n' + quote.text
              replyMarkup = quote.keyboard
            } else if (exceedsOnePriceTick(confirmedKalshi.referencePrice, quoteReference.chosenSidePrice, Math.min(confirmedKalshi.tickSize, quoteReference.tickSize))) {
              const quote = await issueKalshiQuote(object, message.chat.id, quoteReference, selectedSide, cost, account.linked, available, locale)
              reply = locale === 'zh' ? 'Kalshi 报价变化超过 1¢，旧确认已作废。请审核新报价：\n\n' + quote.text : 'The Kalshi quote moved by more than 1¢; the old confirmation is void. Review the new quote:\n\n' + quote.text
              replyMarkup = quote.keyboard
            } else if (account.linked) {
              linkedAssessmentForRefund = { telegramUserId: message.chat.id, updateId: update.update_id }
              reply = await checkKalshiGuard(env, quoteReference.ticker, selectedSide, { telegramUserId: message.chat.id, updateId: update.update_id }, {
                price: confirmedKalshi.referencePrice, tickSize: confirmedKalshi.tickSize,
              }, locale)
              successfulPolymarketAssessment = true
            } else {
              const globalBudget = env.STATE.getByName('sponsored-trial-global-v1')
              if (!globalBudget.reserveSponsoredTrialBudget(update.update_id, cost, Math.floor(Date.now() / 1000))) {
                reply = locale === 'zh' ? '本月赞助试点额度已用完或暂不可用。没有发起评估；请绑定 Insight 账户使用自己的积分。' : 'The monthly sponsored pilot budget is exhausted or unavailable. No assessment ran; link your Insight account to use your credits.'
              } else {
                reservedSponsoredBudget = true
                const trial = await object.reservePolymarketTrial(message.chat.id, update.update_id, Math.floor(Date.now() / 1000))
                if (trial === 'used') reply = locale === 'zh' ? '你的赞助评估已使用。使用 /link 绑定 Insight 账户后，可使用自己的积分继续。' : 'Your sponsored assessment has been used. Link your Insight account with /link to continue using your credits.'
                else if (trial === 'in_progress') reply = locale === 'zh' ? '赞助评估仍在处理中，请等待结果后重试。' : 'A sponsored assessment is already processing. Wait for its result before trying again.'
                else {
                  reservedFreeTrial = true
                  reply = await checkKalshiGuard(env, quoteReference.ticker, selectedSide, undefined, {
                    price: confirmedKalshi.referencePrice, tickSize: confirmedKalshi.tickSize,
                  }, locale)
                  successfulPolymarketAssessment = true
                  reply += locale === 'zh' ? '\n赞助试点：未扣除你的积分。' : '\nSponsored pilot: no user credits were charged.'
                }
              }
            }
          }
        } catch (error) {
          const code = safeOperationalErrorCode(error)
          console.error(JSON.stringify({ event: 'telegram_kalshi_assessment_failed', code }))
          if (linkedAssessmentForRefund) {
            try {
              await refundUndeliveredAssessment(env, message.chat.id, update.update_id)
              linkedAssessmentForRefund = null
            } catch (refundError) {
              console.error(JSON.stringify({ event: 'telegram_kalshi_refund_failed', code: safeOperationalErrorCode(refundError) }))
            }
          }
          if (reservedSponsoredBudget) env.STATE.getByName('sponsored-trial-global-v1').releaseSponsoredTrialBudget(update.update_id, Math.floor(Date.now() / 1000))
          if (reservedFreeTrial) {
            object.releasePolymarketTrial(message.chat.id, update.update_id)
            reservedFreeTrial = false
          }
          reply = code === 'KALSHI_PRICE_MOVED' && confirmedKalshi
            ? (locale === 'zh' ? '评估期间 Kalshi 报价发生变化，本次没有扣费。请重新发送 /kalshi 查看当前报价并再次确认。' : 'The Kalshi quote moved during assessment. Nothing was charged; send /kalshi again to review and confirm the current quote.')
            : (locale === 'zh' ? '无法生成或验证可信的 Kalshi 评估；没有接受订单或发起交易。若积分冲正未确认，请先使用 /account 查看余额。' : 'A trusted Kalshi assessment could not be produced or verified. No order or transaction was submitted. If a credit reversal is unconfirmed, check /account before retrying.')
        }
        if (!replyMarkup) replyMarkup = localizedMenu(locale, env)
      }
    } else if (command.command === 'lending' || command.command === 'perp' || command.command === 'swap') {
      if (!command.args) {
        reply = locale === 'zh' ? '请按上方场景提示发送参数。报价和余额会先展示；点击确认后才读取实时数据并评估。' : 'Send the values shown in the scenario instructions. The cost and balance are shown first; live data is read only after you confirm.'
      } else if (!scenarioCommand) {
        reply = locale === 'zh' ? '参数格式或数值无效。请使用 /menu 查看该场景的格式示例；未发起评估。' : 'The values or format are invalid. Use /menu to see the example for this scenario. No assessment was started.'
      } else {
        try {
          const account = await telegramAccountStatus(env, message.chat.id)
          const cost = account.scenarioAssessmentCostCredits
          if (!account.linked) reply = locale === 'zh' ? '此场景需要绑定 Insight 账户并使用自己的积分。使用 /link 绑定后再试。' : 'This scene requires a linked Insight account and your own credits. Use /link, then try again.'
          else if (!Number.isSafeInteger(cost) || !cost || !Number.isSafeInteger(account.balance) || !Number.isSafeInteger(account.frozen)) reply = locale === 'zh' ? '暂时无法核实价格或余额；没有评估，请稍后重试。' : 'The price or balance could not be verified. No assessment was requested; retry later.'
          else if ((account.balance! - account.frozen!) < cost) reply = locale === 'zh' ? `可用积分不足。本次需要 ${cost}，当前可用 ${Math.max(0, account.balance! - account.frozen!)}。` : `Not enough available credits. This assessment needs ${cost}; available: ${Math.max(0, account.balance! - account.frozen!)}.`
          else {
            const tokenBytes = crypto.getRandomValues(new Uint8Array(12))
            const token = Array.from(tokenBytes, byte => byte.toString(16).padStart(2, '0')).join('')
            const now = Math.floor(Date.now() / 1000)
            const accountReadRequested = 'accountReadRequested' in scenarioCommand && scenarioCommand.accountReadRequested === true
            const quoteTtl = accountReadRequested || scenarioCommand.scenario === 'dex_swap' ? 10 * 60 : 7 * 86_400
            const storedRequest = {
              ...scenarioCommand.request,
              ...(accountReadRequested ? { accountReadRequested: true } : {}),
            }
            await object.createScenarioQuote(token, message.chat.id, scenarioCommand.scenario, JSON.stringify(storedRequest), cost, now + quoteTtl, now)
            const scenarioName = scenarioCommand.scenario === 'base_lending' ? (locale === 'zh' ? '多链借贷' : 'Multichain lending') : scenarioCommand.scenario === 'hyperliquid_perps' ? (locale === 'zh' ? '永续合约' : 'Perpetuals') : 'DEX swap'
            const inputSummary = scenarioInputSummary(scenarioCommand.scenario, scenarioCommand.request, locale, accountReadRequested)
            reply = locale === 'zh'
              ? `请核对你的参数：\n${inputSummary}\n\n确认进行 ${scenarioName} 只读评估？费用 ${cost} 积分；当前可用余额 ${account.balance! - account.frozen!}。仅在成功生成可信结果后扣费。点击确认后才读取最新数据；${accountReadRequested ? '确认后会在 Mini App 中再次请你输入公开地址，确认报价不保存地址；' : ''}${scenarioCommand.scenario === 'dex_swap' ? '此参数确认 10 分钟后过期；' : accountReadRequested ? '本次确认 10 分钟后过期；' : '确认按钮 7 天后过期；'}机器人不会连接钱包、签名、创建授权或提交交易。`
              : `Review your inputs:\n${inputSummary}\n\nConfirm the ${scenarioName} read-only assessment? Cost: ${cost} credits; available: ${account.balance! - account.frozen!}. Credits are charged only after a trusted result is produced. Current data is fetched after confirmation; ${accountReadRequested ? 'after confirming, the Mini App asks you to enter the public address again; it is not saved in the quote. ' : ''}${scenarioCommand.scenario === 'dex_swap' ? 'These bound parameters expire in 10 minutes. ' : accountReadRequested ? 'This confirmation expires in 10 minutes. ' : 'This button expires in 7 days. '}The bot will not connect to a wallet, sign, authorize, or submit transactions.`
            replyMarkup = { inline_keyboard: [[{ text: locale === 'zh' ? '确认并评估' : 'Confirm assessment', callback_data: `scenario-confirm:${token}` }], [{ text: locale === 'zh' ? '取消' : 'Cancel', callback_data: 'menu:cancel' }]] }
          }
        } catch { reply = locale === 'zh' ? '账户、价格或余额暂时无法核验；没有评估，请稍后重试。' : 'Account, price, or balance could not be verified. No assessment was requested; retry later.' }
      }
      if (!replyMarkup) replyMarkup = localizedMenu(locale, env)
    } else if (command.command === 'check' && validMarketLookup && requestedSlug) {
      try {
        let choice: Awaited<ReturnType<typeof fetchPolymarketMarketChoice>> | null = null
        let eventChoice: PolymarketEventChoice | null = null
        if (requestedReference?.kind === 'event') {
          eventChoice = await fetchPolymarketEventChoice(requestedSlug)
        } else {
          try {
            choice = await fetchPolymarketMarketChoice(requestedSlug)
          } catch (error) {
            if (!requestedReference?.allowEventFallback || safeOperationalErrorCode(error) !== 'POLYMARKET_MARKET_UNAVAILABLE') throw error
            eventChoice = await fetchPolymarketEventChoice(requestedSlug)
          }
        }
        if (eventChoice && eventChoice.markets.length === 1) {
          if (!eventChoice.singleMarketChoice) throw new Error('POLYMARKET_EVENT_INVALID')
          choice = eventChoice.singleMarketChoice
          eventChoice = null
        }
        if (eventChoice) {
          const token = Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('')
          const now = Math.floor(Date.now() / 1_000)
          object.createEventMarketSelection(token, message.chat.id, eventChoice.slug, eventChoice.title, eventChoice.markets, now + 600, now)
          reply = locale === 'zh'
            ? `Polymarket event\n${safeField(eventChoice.title, 220)}\n${eventChoice.markets.length} 个开放子市场。请选择具体市场，再选 Yes 或 No。确认前会显示该市场报价和账户费用；不会把各子市场概率相加。`
            : `Polymarket event\n${safeField(eventChoice.title, 220)}\n${eventChoice.markets.length} open markets. Choose a specific market, then Yes or No. Its quote and account cost appear before confirmation; probabilities across markets are not combined.`
          replyMarkup = eventMarketSelectionKeyboard(token, 0, Math.ceil(eventChoice.markets.length / 8), eventChoice.markets.slice(0, 8), locale)
        } else if (choice) {
          const token = Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('')
          const now = Math.floor(Date.now() / 1_000)
          object.createMarketSelection(token, message.chat.id, choice.id, choice.slug, choice.question, choice.outcomes, now + 300, now)
          const title = safeField(choice.question, 240)
          reply = locale === 'zh'
            ? `Polymarket 市场\n${title}\n市场 ID：${choice.id}\n\n选择要评估的结果。下一步会显示当前报价、评估费用和可用余额；只有确认后才读取评估数据。`
            : `Polymarket market\n${title}\nMarket ID: ${choice.id}\n\nChoose an outcome to assess. The next step shows the current quote, assessment cost, and available balance. Assessment data is read only after confirmation.`
          replyMarkup = marketSelectionKeyboard(token, choice.outcomes, locale)
        } else {
          throw new Error('POLYMARKET_MARKET_UNAVAILABLE')
        }
      } catch (error) {
        const reason = safeOperationalErrorCode(error)
        console.error(JSON.stringify({ event: 'polymarket_input_lookup_failed', code: reason }))
        reply = locale === 'zh'
          ? '无法读取该 Polymarket event 或市场。请确认链接对应开放 event/market；若 event 有很多选项，也可直接发送其中一个具体 market 链接。'
          : 'Could not load that Polymarket event or market. Check that it is open; for a very large event, send a specific market link instead.'
      }
    } else if (command.command === 'check' && validCheck && requestedSlug && requestedSide && !confirmedAssessment) {
      try {
        const priceMarket = isSupportedPriceContractSlug(requestedSlug) && ['up', 'down'].includes(requestedSide.toLowerCase())
        const marketChoice = priceMarket ? null : await fetchPolymarketMarketChoice(requestedSlug)
        const selectedOutcome = priceMarket
          ? requestedSide.toLowerCase()
          : marketChoice?.outcomes.find((name) => name.toLowerCase() === requestedSide.toLowerCase())
        if (!selectedOutcome) throw new Error('POLYMARKET_OUTCOME_INVALID')
        const account = env.TELEGRAM_INTEGRATION_PRIVATE_KEY ? await telegramAccountStatus(env, message.chat.id) : null
        const cost = account?.assessmentCostCredits
        if (typeof cost !== 'number' || !Number.isSafeInteger(cost) || cost <= 0) {
          reply = locale === 'zh'
            ? '暂时无法确认当前评估价格，因此没有发起评估。请稍后重试。'
            : 'The current assessment price could not be verified, so no assessment was started. Please retry later.'
        } else if (!account?.linked && env.ALLOWED_CHAT_IDS?.trim() === '*') {
          reply = locale === 'zh'
            ? '匿名赞助试用仅在封闭白名单试点中开放。本聊天暂不可用；请绑定 Insight 账户以使用自己的积分。'
            : 'The anonymous sponsored sample is limited to the closed allowlisted pilot and is unavailable in this chat. Link an Insight account to use your own credits.'
        } else if (account?.linked && Math.max(0, (account.balance ?? 0) - (account.frozen ?? 0)) < cost) {
          const available = Math.max(0, (account.balance ?? 0) - (account.frozen ?? 0))
          reply = locale === 'zh'
            ? `当前可用余额 ${available} 积分，低于本次费用 ${cost} 积分，因此无法继续评估。可在 Insight 充值后再试。`
            : `Your available balance is ${available} credits, below the ${cost}-credit assessment price. No assessment can run until you add credits in Insight.`
          replyMarkup = localizedMenu(locale, env)
        } else {
          const available = account?.linked ? Math.max(0, (account.balance ?? 0) - (account.frozen ?? 0)) : 0
          const reserve = priceMarket
            ? await marketLatencyObject(env).getPolymarketLatencyReserve(Math.floor(Date.now() / 1_000))
            : null
          const quoteReference = priceMarket
            ? /^(btc|bitcoin)$/i.test(requestedMarket ?? '')
              ? assessableBtcPriceContractSlug(Date.now(), reserve?.reserveMs ?? COLD_START_MARKET_RESERVE_MS)
              : requestedSlug
            : marketChoice!.id
          const quote = priceMarket && !reserve
            ? null
            : await issueAssessmentQuote(
                env, object, message.chat.id, quoteReference, selectedOutcome, cost,
                account?.linked === true, available, locale, marketChoice, reserve,
              )
          if (!quote) {
            reply = localizedQuoteUnavailable(locale)
            replyMarkup = localizedMenu(locale, env)
          } else {
            reply = quote.text
            replyMarkup = quote.keyboard
          }
        }
      } catch {
        reply = locale === 'zh'
          ? '无法核验该市场或所选结果；没有发起评估或扣除积分。请检查市场和 outcome 名称后重试。'
          : 'The market or selected outcome could not be verified. No assessment ran and no credits were charged; check the market and outcome label, then retry.'
        replyMarkup = localizedMenu(locale, env)
      }
    } else if (command.command === 'language') {
      reply = locale === 'zh' ? '选择界面语言：' : 'Choose your display language:'
      replyMarkup = languageKeyboard()
    } else if (command.command === 'start' || command.command === 'help' || command.command === 'menu' || command.command === 'cancel') {
      let linkedAccount: TelegramAccountStatus | null = null
      if (env.TELEGRAM_INTEGRATION_PRIVATE_KEY && message.chat.id > 0) {
        try { linkedAccount = await telegramAccountStatus(env, message.chat.id) } catch (error) {
          const code = safeOperationalErrorCode(error)
          console.error(JSON.stringify({ event: 'telegram_account_status_failed', code }))
        }
      }
      if (command.command === 'help') {
        reply = locale === 'zh'
          ? '使用 /menu 选择场景。Polymarket 可直接发送 event/market 链接；Kalshi 可发送市场链接或用 /kalshi <ticker>，再选择 YES/NO。两者都会先显示场所报价和账户费用，确认后才评估。/account 查看余额，/usage 查看记录，/link 或 /unlink 管理账户绑定，/privacy 查看隐私说明，/cancel 取消。只读评估不会预测结果、推荐交易或下单。'
          : 'Use /menu to choose a scene. Send Polymarket event/market links; for Kalshi, send a market link or use /kalshi <ticker>, then choose YES/NO. Both show venue quotes and account cost before confirmation. /account shows your balance; /usage shows recent assessments; /link and /unlink manage account linking; /privacy explains data use; /cancel exits. Read-only assessments do not forecast outcomes, recommend trades, or place orders.'
        replyMarkup = localizedMenu(locale, env)
      } else {
        const cost = linkedAccount?.assessmentCostCredits
        const paymentCopy = linkedAccount?.linked
          ? (typeof cost === 'number' && cost > 0 ? (locale === 'zh' ? `每次成功评估 ${cost} Insight 积分。评估前会显示报价和可用余额，并要求你再次确认。` : `Each successful assessment costs ${cost} Insight credits. You will review the quote and available balance, then confirm before it runs.`) : (locale === 'zh' ? '暂时无法读取价格；价格恢复后才能评估。' : 'Pricing is temporarily unavailable; assessments stay disabled until it can be verified.'))
          : linkedAccount && !linkedAccount.linked
            ? (locale === 'zh' ? `可体验一次试点赞助评估；每个账户一次，试点每月上限 ${SPONSORED_TRIAL_MONTHLY_CREDIT_CAP} 积分。` : `You can try one sponsored pilot assessment per Telegram account, within a global monthly ceiling of ${SPONSORED_TRIAL_MONTHLY_CREDIT_CAP} credits.`)
            : (locale === 'zh' ? '暂时无法确认账户状态和评估价格，评估功能暂不可用；请稍后重试。' : 'Account status and assessment pricing are temporarily unavailable. Assessments stay disabled; please retry later.')
        reply = locale === 'zh'
          ? `欢迎使用 Insight × PriorSeal。选择下方只读评估场景。\nPolymarket：发送开放 event/market 链接，查看具体市场状态、场所报价和证据边界；Kalshi：发送市场链接或用 /kalshi <ticker>，选择 YES/NO 后查看场所报价及其 API 结算声明边界。均先显示费用并要求确认，不预测结果。\n借贷：填写支持协议的假设仓位，可选在确认后临时读取 Aave、Compound 或 Morpho 公开仓位。永续：选择已接入场所和市场；Hyperliquid、Aster 可选临时读取公开账户状态。DEX：查看已审核路线的报价，并绑定输入数量、最大滑点与 10 分钟有效期；暂不绑定收款地址或构造交易。\n仅在确认后读取评估数据。机器人不会连接钱包、预测结果、推荐交易、签名、授权、下单或提交交易。`
          : `Welcome to Insight × PriorSeal. Choose a read-only assessment scene.\nPolymarket: send an open event/market link to review its market state, venue quote, and evidence limits. Kalshi: send a market link or use /kalshi <ticker>, then select YES/NO to review venue quotes and API-declared settlement limits. Both show the cost and require confirmation; neither forecasts outcomes.\nLending: enter a what-if position for a supported protocol; optionally read a public Aave, Compound, or Morpho position once after confirmation. Perps: choose a connected venue and market; Hyperliquid and Aster optionally support a one-time public account-state read. DEX: review a quoted route bound to input amount, maximum slippage, and a 10-minute expiry; no recipient or wallet call is included.\nAssessment data is read only after confirmation. The bot never connects a wallet, forecasts outcomes, recommends trades, signs, authorizes, places orders, or submits transactions.`
        replyMarkup = localizedMenu(locale, env)
      }
    } else if (command.command === 'privacy') {
      reply = locale === 'zh'
        ? '隐私说明：https://www.oracleinsight.xyz/privacy\n机器人只处理完成账户绑定、请求只读评估和提供服务所需的数据。不会用你的 Telegram 账户代表你签名、下单或提交交易。'
        : 'Privacy: https://www.oracleinsight.xyz/privacy\nThe bot processes only the data needed to link your account, request read-only assessments, and provide the service. It never uses your Telegram account to sign, place orders, or submit transactions.'
    } else if (command.command === 'usage') {
      try {
        const usage = await telegramUsage(env, message.chat.id)
        reply = usage.length
          ? `${locale === 'zh' ? '最近的评估：' : 'Recent assessments:'}\n${usage.map((item) => `${new Date(item.assessedAt).toISOString()} · ${item.verdict ?? (locale === 'zh' ? '未知' : 'unknown')} · ${item.chargedCredits} ${locale === 'zh' ? '积分' : 'credits'}`).join('\n')}`
          : (locale === 'zh' ? '暂无已计费的评估记录。' : 'No billed assessments yet.')
      } catch {
        reply = locale === 'zh' ? '暂时无法读取用量记录，请稍后重试。' : 'Usage history is temporarily unavailable. Please retry later.'
      }
      replyMarkup = localizedMenu(locale, env)
    } else if (command.command === 'link') {
      try {
        object.clearScenarioQuotes(message.chat.id)
        const link = await telegramAccountLink(env, message.chat.id)
          reply = locale === 'zh'
            ? `请登录 Insight 官方网站并确认账户绑定。链接仅可使用一次，15 分钟后过期：\n${link}\n\n绑定仅关联账户，不会授权或提交交易。`
            : `Open this secure Insight page and confirm the link while signed in. It expires in 15 minutes and can be used once:\n${link}\n\nLinking only connects your accounts; it does not authorize or submit transactions.`
      } catch {
          reply = locale === 'zh' ? 'Insight 账户绑定暂时不可用。没有完成绑定，请稍后重试 /link。' : 'Insight account linking is temporarily unavailable. No account was linked; please retry /link later.'
      }
    } else if (command.command === 'account') {
      try {
        const account = await telegramAccountStatus(env, message.chat.id)
        if (!account.linked) {
          reply = locale === 'zh' ? '尚未绑定 Insight 账户。使用 /link 后登录 Insight 官方网站并确认一次性绑定。' : 'No Insight account is linked yet. Use /link, sign in on the official Insight website, and confirm the one-time link.'
        } else {
          const balance = account.balance ?? 0
          const available = Math.max(0, balance - (account.frozen ?? 0))
          const cost = account.assessmentCostCredits
          const scenarioCost = account.scenarioAssessmentCostCredits
          reply = typeof cost === 'number' && Number.isSafeInteger(cost) && cost > 0
            ? (locale === 'zh'
              ? `已绑定 Insight 账户。总积分：${balance}；冻结：${account.frozen ?? 0}；可用：${available}。Polymarket 和 Kalshi 市场评估每次 ${cost} 积分${typeof scenarioCost === 'number' ? `；借贷、永续和 DEX 场景每次 ${scenarioCost} 积分` : ''}。只有成功生成可信评估后才扣费。`
              : `Insight account linked. Credits: ${balance}; frozen: ${account.frozen ?? 0}; available: ${available}. Polymarket and Kalshi market assessments cost ${cost} credits${typeof scenarioCost === 'number' ? `; other scene assessments cost ${scenarioCost}` : ''}. Credits are charged only after a trusted assessment is produced.`)
            : (locale === 'zh' ? '已绑定 Insight 账户，但暂时无法确认当前价格；评估暂不可用。' : 'Insight account linked, but current pricing is unavailable; assessments are temporarily disabled.')
        }
      } catch {
        reply = locale === 'zh' ? '暂时无法读取 Insight 账户。没有发起评估或更改账户，请稍后重试。' : 'Could not read the linked Insight account right now. No assessment or account change was made; please retry.'
      }
      replyMarkup = localizedMenu(locale, env)
    } else if (command.command === 'unlink') {
      try {
        const unlinked = await unlinkTelegramAccount(env, message.chat.id)
        if (unlinked) object.clearScenarioQuotes(message.chat.id)
        reply = unlinked
          ? (locale === 'zh' ? 'Telegram 账户已解除与 Insight 的绑定。之后在此聊天中评估不会使用你的 Insight 积分。' : 'Your Telegram account is unlinked from Insight. Future assessments in this chat will not use your Insight credits.')
          : (locale === 'zh' ? '此 Telegram 聊天没有绑定 Insight 账户。' : 'No linked Insight account was found for this Telegram chat.')
      } catch {
        reply = locale === 'zh' ? '暂时无法解除绑定，没有确认账户变更，请稍后重试。' : 'Could not unlink the account right now. No account change was confirmed; please retry.'
      }
    } else {
      if (command.command === 'check' && (!validCheck || !requestedSlug || !requestedSide)) {
        const hasSupportedShape = Boolean(requestedSlug && isSupportedPriceContractSlug(requestedSlug))
        if (!requestedSlug) reply = locale === 'zh'
          ? '用法：/check <Polymarket event/market 链接|slug|ID> [结果名称]。Event 链接会先列出开放子市场；也可直接发送链接。'
          : 'Usage: /check <Polymarket event/market link|slug|ID> [outcome]. Event links list open markets first; you can also send a link directly.'
        else if (hasSupportedShape) reply = locale === 'zh'
          ? '请在 /check 后提供市场链接、slug 或 ID；如知道结果名称，可一并提供。'
          : 'Provide a market link, slug, or ID after /check; add the exact outcome name if you already know it.'
        else reply = locale === 'zh'
          ? '无法识别市场、event 或结果名称。请使用 Polymarket event/market 链接、slug 或 ID；event 需要先选具体开放市场。'
          : 'Market, event, or outcome not recognized. Use a Polymarket event/market link, slug, or ID; events require selecting a specific open market first.'
      } else if (command.command === 'evidence' && (!validEvidence || !requestedMarketId)) {
        reply = locale === 'zh' ? '用法：/evidence <Polymarket market ID>。仅支持已审核绑定的 BLS 宏观市场。' : 'Usage: /evidence <Polymarket market ID>. Only reviewed BLS macro-market bindings are supported.'
      } else if (command.command === 'evidence-record' && !validEvidenceRecord) {
        reply = 'Usage: /evidence-record <record-id>'
      } else if (command.command === 'evidence-record' && requestedEvidenceRecordId) {
        try {
          const recordId = Number(requestedEvidenceRecordId)
          const stored = await object.getSourceEvidence(recordId, Math.floor(Date.now() / 1000))
          if (!stored) {
            reply = 'That evidence record is unavailable in this chat or its 30-day retention period has ended.'
          } else {
            const payload = readStoredMarketEvidence(stored)
            reply = `Original signed source evidence record ${recordId}. Collected ${stored.collectedAt}. The signature is archived as issued and may have expired; this is not a fresh assessment.`
            evidenceDocument = { recordId, value: payload }
          }
        } catch (error) {
          const reason = safeOperationalErrorCode(error)
          console.error(JSON.stringify({ event: 'polymarket_evidence_record_read_failed', code: reason }))
          reply = 'Could not read that stored evidence record safely.'
        }
      } else if (command.command === 'evidence' && requestedMarketId) {
        try {
          const account = await telegramAccountStatus(env, message.chat.id)
          const cost = account.sourceEvidenceCostCredits
          if (!account.linked) {
            reply = locale === 'zh'
              ? 'BLS 来源证据需要绑定 Insight 账户并使用自己的积分。使用 /link 绑定后再试。'
              : 'BLS source evidence requires a linked Insight account and your own credits. Use /link, then try again.'
          } else if (!Number.isSafeInteger(cost) || !cost || !Number.isSafeInteger(account.balance) || !Number.isSafeInteger(account.frozen)) {
            reply = locale === 'zh' ? '暂时无法确认来源证据价格或余额；没有发起请求，请稍后重试。' : 'The source-evidence price or balance could not be verified. No request was made; retry later.'
          } else if (account.balance! - account.frozen! < cost) {
            reply = locale === 'zh'
              ? `可用积分不足。本次来源证据需要 ${cost} 积分，当前可用 ${Math.max(0, account.balance! - account.frozen!)}。`
              : `Not enough available credits. This source-evidence request needs ${cost}; available: ${Math.max(0, account.balance! - account.frozen!)}.`
          } else if (!confirmedEvidence) {
            const token = Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('')
            const now = Math.floor(Date.now() / 1_000)
            object.createEvidenceQuote(token, message.chat.id, requestedMarketId, cost, now + 7 * 86_400, now)
            const available = account.balance! - account.frozen!
            reply = locale === 'zh'
              ? `请求已审核绑定的 BLS 宏观来源证据？成功生成并验证后扣除 ${cost} Insight 积分；当前可用 ${available}。最新市场规则和 BLS 数据只会在确认后读取。此确认保留 7 天。不会判断市场结果、比较阈值或给出预测。`
              : `Request reviewed BLS macro-source evidence? ${cost} Insight credits are charged only after a signed record is produced and verified; available: ${available}. Current market rules and BLS data are read only after confirmation. This confirmation lasts 7 days. No outcome, threshold comparison, or forecast is produced.`
            replyMarkup = { inline_keyboard: [[{ text: locale === 'zh' ? '确认并获取证据' : 'Confirm and collect evidence', callback_data: `evidence-confirm:${token}` }], [{ text: locale === 'zh' ? '取消' : 'Cancel', callback_data: 'menu:cancel' }]] }
          } else if (confirmedEvidence.marketId !== requestedMarketId || confirmedEvidence.cost !== cost) {
            reply = locale === 'zh' ? '证据价格或市场已变化，没有发起请求。请重新发送 /evidence 查看当前费用。' : 'The evidence price or market changed. No request was made; send /evidence again to review the current cost.'
          } else {
            linkedAssessmentForRefund = { telegramUserId: message.chat.id, updateId: update.update_id, product: 'source_evidence' }
            const verified = await collectMarketEvidence(env, requestedMarketId, { telegramUserId: message.chat.id, updateId: update.update_id })
            const payload = JSON.parse(verified.payloadJson) as unknown
            await object.storeSourceEvidence(update.update_id, verified.marketId, verified.collectedAt, verified.evidenceHash, verified.payloadJson, Math.floor(Date.now() / 1000))
            reply = `${verified.summary}\n${locale === 'zh' ? `本次扣除 ${verified.chargedCredits} Insight 积分；剩余 ${verified.balanceAfter}。` : `Charged ${verified.chargedCredits} Insight credits; remaining ${verified.balanceAfter}.`}`
            evidenceDocument = { recordId: update.update_id, value: payload }
            successfulPolymarketAssessment = true
          }
        } catch (error) {
          const code = safeOperationalErrorCode(error)
          console.error(JSON.stringify({ event: 'telegram_polymarket_source_evidence_failed', code }))
          const duplicateUpdate = code === 'INSIGHT_HTTP_409' || code === 'TELEGRAM_UPDATE_ALREADY_CHARGED'
          let refundConfirmed = false
          if (duplicateUpdate) {
            linkedAssessmentForRefund = null
          } else if (linkedAssessmentForRefund) {
            try { await refundUndeliveredAssessment(env, message.chat.id, update.update_id, 'source_evidence'); refundConfirmed = true }
            catch (refundError) { console.error(JSON.stringify({ event: 'telegram_source_evidence_refund_failed', code: safeOperationalErrorCode(refundError) })) }
          }
          if (refundConfirmed) linkedAssessmentForRefund = null
          reply = duplicateUpdate
            ? (locale === 'zh' ? '这个 Telegram 更新编号已处理过。没有重复获取证据，也没有冲正原扣费；请重新发起一个新的证据请求。' : 'This Telegram update was already handled. Evidence was not collected again and the earlier charge was not reversed. Start a new evidence request.')
            : refundConfirmed
            ? (locale === 'zh' ? '无法生成或验证 BLS 来源证据；系统已确认没有扣费或已冲正。请检查市场是否仍开放且存在已审核 BLS 绑定，然后重试。' : 'BLS source evidence could not be produced or verified. The system confirmed that no charge remains. Check that the market is open and has a reviewed BLS binding, then retry.')
            : (locale === 'zh' ? '无法确认来源证据请求的扣费冲正。请先用 /account 查看余额并联系支持；不要重复提交。' : 'The source-evidence charge reversal is unconfirmed. Check /account and contact support before retrying; do not resubmit yet.')
        }
      } else {
        let linkedAccount: TelegramAccountStatus | null = null
        if (env.TELEGRAM_INTEGRATION_PRIVATE_KEY) {
          try {
            linkedAccount = await telegramAccountStatus(env, message.chat.id)
          } catch {
            reply = 'Insight account status is temporarily unavailable. No assessment was requested or charged; please retry.'
          }
        }
        if (!reply && confirmedAssessment && requestedSlug && requestedSide) {
          try {
            const nowMs = Date.now()
            const nowSeconds = Math.floor(nowMs / 1_000)
            const priceMarket = isSupportedPriceContractSlug(requestedSlug) && ['up', 'down'].includes(requestedSide.toLowerCase())
            const reserve = priceMarket
              ? await marketLatencyObject(env).getPolymarketLatencyReserve(nowSeconds)
              : null
            if (priceMarket && !reserve) {
              reply = localizedQuoteUnavailable(locale)
            } else {
              const currentSlug = priceMarket ? assessableBtcPriceContractSlug(nowMs, reserve!.reserveMs) : requestedSlug
              const marketStillUsable = !priceMarket || (currentSlug === requestedSlug &&
                hasUsableMarketWindow(priceContractEndTimeMs(requestedSlug) ?? Number.NaN, nowMs, reserve!.reserveMs))
              const freshCost = linkedAccount?.assessmentCostCredits
              const available = linkedAccount?.linked ? Math.max(0, (linkedAccount.balance ?? 0) - (linkedAccount.frozen ?? 0)) : 0
              if (typeof freshCost !== 'number' || !Number.isSafeInteger(freshCost) || freshCost <= 0) {
                reply = localizedQuoteUnavailable(locale)
              } else if (!marketStillUsable || freshCost !== confirmedAssessment.cost ||
                  (linkedAccount?.linked === true && available < freshCost)) {
                const quote = await issueAssessmentQuote(
                  env, object, message.chat.id, currentSlug, confirmedAssessment.side, freshCost,
                  linkedAccount?.linked === true, available, locale, null, reserve,
                )
                reply = quote?.text ?? localizedQuoteUnavailable(locale)
                if (quote) replyMarkup = quote.keyboard
              } else {
                const freshReference = await fetchMarketReference(requestedSlug, confirmedAssessment.side)
                if (exceedsOnePriceTick(confirmedAssessment.referencePrice, freshReference.price,
                    Math.min(confirmedAssessment.tickSize, freshReference.tickSize))) {
                  const quote = await issueAssessmentQuote(
                    env, object, message.chat.id, requestedSlug, confirmedAssessment.side, freshCost,
                    linkedAccount?.linked === true, available, locale, null, reserve,
                  )
                  reply = quote?.text ?? localizedQuoteUnavailable(locale)
                  if (quote) replyMarkup = quote.keyboard
                } else {
                  confirmedReference = freshReference
                }
              }
            }
          } catch {
            reply = localizedQuoteUnavailable(locale)
          }
        }
        if (!reply && linkedAccount?.linked && requestedSlug && requestedSide && confirmedAssessment) {
          // If the Insight response is interrupted after its billing commit, ask
          // its idempotent compensation route to refund this update key. When
          // nothing was charged the refund endpoint safely reports NOT_CHARGED.
          linkedAssessmentForRefund = { telegramUserId: message.chat.id, updateId: update.update_id }
          try {
            const priceMarket = isSupportedPriceContractSlug(requestedSlug) && ['up', 'down'].includes(requestedSide.toLowerCase())
            const linked = { telegramUserId: message.chat.id, updateId: update.update_id }
            reply = priceMarket
              ? await checkMarket(env, requestedSlug, requestedSide.toLowerCase() === 'up' ? 'buy_up' : 'buy_down', linked, locale, confirmedReference ?? undefined)
              : await checkPolymarketOutcome(env, requestedSlug, requestedSide, linked, locale, confirmedReference ?? undefined)
            if (priceMarket && (priceContractEndTimeMs(requestedSlug) ?? 0) <= Date.now()) throw new Error('MARKET_CLOSED_DURING_ASSESSMENT')
            successfulPolymarketAssessment = true
          } catch (error) {
            const reason = error instanceof Error ? error.message : 'UNKNOWN'
            const failureCode = safeOperationalErrorCode(reason)
            const duplicateUpdate = failureCode === 'INSIGHT_HTTP_409' || failureCode === 'TELEGRAM_UPDATE_ALREADY_CHARGED'
            console.error(JSON.stringify({ event: 'telegram_linked_polymarket_assessment_failed', code: failureCode }))
            if (duplicateUpdate) {
              linkedAssessmentForRefund = null
            } else {
              try {
                await refundUndeliveredAssessment(env, message.chat.id, update.update_id)
              } catch (refundError) {
                const refundReason = safeOperationalErrorCode(refundError)
                console.error(JSON.stringify({ event: 'telegram_assessment_interrupted_refund_failed', code: refundReason }))
              }
            }
            reply = duplicateUpdate
              ? (locale === 'zh' ? '这个 Telegram 更新编号已处理过。请重新提交并确认一个新的评估；原有扣费不会因重复请求而冲正。' : 'This Telegram update was already handled. Submit and confirm a fresh assessment; the original charge is not reversed for a replay.')
              : reason === 'CREDIT_EXHAUSTED' || reason === 'INSIGHT_HTTP_402'
              ? (locale === 'zh'
                ? 'Insight 可用积分不足。使用 /account 查看余额，并前往 Insight 账单充值。本次没有完成评估或扣费。'
                : 'Your Insight credit balance cannot cover this assessment. Use /account to check your balance and open Insight Billing to add credits. No assessment was delivered.')
              : reason === 'TELEGRAM_ACCOUNT_NOT_LINKED'
                  ? (locale === 'zh' ? '账户尚未完成绑定。使用 /link 并在 Insight 官方网站确认。' : 'Your account link is not available yet. Use /link and confirm it on the official Insight website.')
              : reason === 'POLYMARKET_PRICE_MOVED' && confirmedAssessment
                ? await (async () => {
                    const cost = linkedAccount?.assessmentCostCredits
                    if (typeof cost !== 'number' || !Number.isSafeInteger(cost) || cost <= 0) return localizedQuoteUnavailable(locale)
                    try {
                      const priceMarket = isSupportedPriceContractSlug(requestedSlug) && ['up', 'down'].includes((requestedSide ?? '').toLowerCase())
                      const reserve = priceMarket
                        ? await marketLatencyObject(env).getPolymarketLatencyReserve(Math.floor(Date.now() / 1_000))
                        : null
                      const currentSlug = priceMarket
                        ? assessableBtcPriceContractSlug(Date.now(), reserve?.reserveMs ?? COLD_START_MARKET_RESERVE_MS)
                        : requestedSlug
                      const available = linkedAccount?.linked ? Math.max(0, (linkedAccount.balance ?? 0) - (linkedAccount.frozen ?? 0)) : 0
                      const quote = await issueAssessmentQuote(env, object, message.chat.id, currentSlug,
                        confirmedAssessment.side, cost, linkedAccount?.linked === true, available, locale, null, reserve)
                      if (quote) {
                        replyMarkup = quote.keyboard
                        return `${locale === 'zh' ? '评估期间参考价格变化，旧报价已作废。请审核新报价：\n\n' : 'The reference price moved during assessment, so the old quote was discarded. Review this new quote:\n\n'}${quote.text}`
                      }
                    } catch { /* fail closed and tell the user no current quote is available */ }
                    return localizedQuoteUnavailable(locale)
                  })()
                : polymarketAssessmentFailure(error, locale)
          }
        } else if (!reply && linkedAccount && !linkedAccount.linked) {
          const cost = linkedAccount.assessmentCostCredits
          if (!confirmedAssessment || typeof cost !== 'number' || cost !== confirmedAssessment.cost ||
              env.ALLOWED_CHAT_IDS?.trim() === '*' || !env.TELEGRAM_INTEGRATION_PRIVATE_KEY ||
              !confirmedReference) {
            reply = locale === 'zh'
              ? '当前试用条件无法确认或不在封闭试点范围内，没有运行评估。请绑定账户后使用自己的积分，或稍后重试。'
              : 'The sponsored trial cannot be verified or is outside the closed pilot, so no assessment ran. Link your account to use your credits, or retry later.'
          }
          const globalBudget = env.STATE.getByName('sponsored-trial-global-v1')
          if (!reply && !globalBudget.reserveSponsoredTrialBudget(update.update_id, cost as number, Math.floor(Date.now() / 1000))) {
            reply = locale === 'zh'
              ? '本月赞助试用额度已用完或暂不可用。没有发起评估；请绑定 Insight 账户使用自己的积分。'
              : 'The monthly sponsored trial budget is exhausted or unavailable. No assessment was started; link an Insight account to use your credits.'
          } else if (!reply) reservedSponsoredBudget = true
          const trial = !reply ? await object.reservePolymarketTrial(message.chat.id, update.update_id, Math.floor(Date.now() / 1000)) : 'in_progress'
          if (!reply && trial === 'used') {
            reply = locale === 'zh'
              ? '你的赞助试用已使用。使用 /link 绑定 Insight 账户后，可使用自己的积分继续；使用 /account 查看账户。'
              : 'Your sponsored assessment has been used. Link an Insight account with /link to continue using your own credits; use /account to review your account.'
          } else if (!reply && trial === 'in_progress') {
            reply = locale === 'zh' ? '你的赞助评估仍在处理中。请等待结果后再开始下一次。' : 'Your sponsored assessment is still processing. Please wait for its result before starting another.'
          } else if (!reply) {
            reservedFreeTrial = true
          }
        }

        if (!reply && reservedFreeTrial && requestedSlug && requestedSide) {
          try {
            const priceMarket = isSupportedPriceContractSlug(requestedSlug) && ['up', 'down'].includes(requestedSide.toLowerCase())
            reply = priceMarket
              ? await checkMarket(env, requestedSlug, requestedSide.toLowerCase() === 'up' ? 'buy_up' : 'buy_down', undefined, locale, confirmedReference ?? undefined)
              : await checkPolymarketOutcome(env, requestedSlug, requestedSide, undefined, locale, confirmedReference ?? undefined)
            if (priceMarket && (priceContractEndTimeMs(requestedSlug) ?? 0) <= Date.now()) throw new Error('MARKET_CLOSED_DURING_ASSESSMENT')
            successfulPolymarketAssessment = true
            reply += locale === 'zh'
              ? '\n赞助试用：未扣除你的积分。试用后请使用 /link 绑定 Insight 账户以继续。'
              : '\nSponsored trial: no user credits were charged. Link your Insight account with /link to continue after this sample.'
          } catch (error) {
            const reason = safeOperationalErrorCode(error)
            console.error(JSON.stringify({ event: 'polymarket_trial_assessment_failed', code: reason }))
            reply = polymarketAssessmentFailure(error, locale)
            if (reservedSponsoredBudget) env.STATE.getByName('sponsored-trial-global-v1').releaseSponsoredTrialBudget(update.update_id, Math.floor(Date.now() / 1000))
            if (reason === 'POLYMARKET_PRICE_MOVED' && confirmedAssessment && linkedAccount) {
              try {
                const priceMarket = isSupportedPriceContractSlug(requestedSlug) && ['up', 'down'].includes((requestedSide ?? '').toLowerCase())
                const reserve = priceMarket
                  ? await marketLatencyObject(env).getPolymarketLatencyReserve(Math.floor(Date.now() / 1_000))
                  : null
                const currentSlug = priceMarket
                  ? assessableBtcPriceContractSlug(Date.now(), reserve?.reserveMs ?? COLD_START_MARKET_RESERVE_MS)
                  : requestedSlug
                const freshCost = linkedAccount.assessmentCostCredits
                if (typeof freshCost !== 'number' || !Number.isSafeInteger(freshCost) || freshCost <= 0) throw new Error('PRICE_UNAVAILABLE')
                const quote = await issueAssessmentQuote(env, object, message.chat.id, currentSlug,
                  confirmedAssessment.side, freshCost, false, 0, locale, null, reserve)
                if (quote) {
                  reply = `${locale === 'zh' ? '评估期间参考价格变化，旧报价已作废。请审核新报价：\n\n' : 'The reference price moved during assessment, so the old quote was discarded. Review this new quote:\n\n'}${quote.text}`
                  replyMarkup = quote.keyboard
                }
              } catch { /* fail closed and keep the no-assessment response */ }
            }
          }
        }
      }
    }

    if (command.command === 'check' && !replyMarkup) replyMarkup = localizedMenu(locale, env)
    let delivered: boolean
    if (evidenceDocument) {
      const reportDelivered = await sendTelegramEvidenceRecord(env, message.chat.id, reply ?? '', evidenceDocument.recordId, evidenceDocument.value)
      if (!reportDelivered) {
        successfulPolymarketAssessment = false
        if (linkedAssessmentForRefund) {
          try { await refundUndeliveredAssessment(env, linkedAssessmentForRefund.telegramUserId, linkedAssessmentForRefund.updateId, linkedAssessmentForRefund.product ?? 'assessment'); linkedAssessmentForRefund = null }
          catch (error) {
            const reason = safeOperationalErrorCode(error)
            console.error(JSON.stringify({ event: 'telegram_scenario_report_refund_failed', code: reason }))
          }
        }
      }
      delivered = reportDelivered || await sendTelegramMessage(env, message.chat.id, linkedAssessmentForRefund
        ? (locale === 'zh' ? '评估报告文件发送失败，冲正暂未确认。请先用 /account 查看余额并联系支持，不要重复提交。' : 'The report file could not be delivered and reversal is not confirmed. Check /account and contact support before retrying.')
        : (locale === 'zh' ? '评估报告文件发送失败；系统已确认本次没有扣费或已完成冲正。请稍后重新请求。' : 'The report file could not be delivered; the system confirmed no charge remains for this attempt. Please retry later.'), replyMarkup)
    } else delivered = await sendTelegramMessage(env, message.chat.id, reply, replyMarkup)
    if (delivered && linkedAssessmentForRefund && !successfulPolymarketAssessment) {
      try {
        await refundUndeliveredAssessment(env, linkedAssessmentForRefund.telegramUserId, linkedAssessmentForRefund.updateId, linkedAssessmentForRefund.product ?? 'assessment')
      } catch (error) {
        const reason = safeOperationalErrorCode(error)
        console.error(JSON.stringify({ event: 'telegram_assessment_interrupted_refund_retry_failed', code: reason }))
      }
    }
    if (!delivered) {
      if (reservedFreeTrial) object.releasePolymarketTrial(message.chat.id, update.update_id)
      if (reservedSponsoredBudget) env.STATE.getByName('sponsored-trial-global-v1').releaseSponsoredTrialBudget(update.update_id, Math.floor(Date.now() / 1000))
      if (linkedAssessmentForRefund) {
        try {
          await refundUndeliveredAssessment(env, linkedAssessmentForRefund.telegramUserId, linkedAssessmentForRefund.updateId, linkedAssessmentForRefund.product ?? 'assessment')
        } catch (error) {
          const reason = safeOperationalErrorCode(error)
          console.error(JSON.stringify({ event: 'telegram_assessment_delivery_refund_failed', code: reason }))
        }
      }
      await object.releaseUpdate(update.update_id)
      return new Response('telegram delivery failed', { status: 502 })
    }
    if (reservedFreeTrial) {
      if (successfulPolymarketAssessment) {
        object.completePolymarketTrial(message.chat.id, update.update_id)
        if (reservedSponsoredBudget) env.STATE.getByName('sponsored-trial-global-v1').completeSponsoredTrialBudget(update.update_id, Math.floor(Date.now() / 1000))
      }
      else object.releasePolymarketTrial(message.chat.id, update.update_id)
    }
    if (reservedSponsoredBudget && !successfulPolymarketAssessment) env.STATE.getByName('sponsored-trial-global-v1').releaseSponsoredTrialBudget(update.update_id, Math.floor(Date.now() / 1000))
    if (successfulPolymarketAssessment && confirmationReceivedAtMs !== null) {
      const durationMs = Date.now() - confirmationReceivedAtMs
      try {
        await marketLatencyObject(env).recordPolymarketLatency(durationMs, Math.floor(Date.now() / 1_000))
        console.log(JSON.stringify({ event: 'polymarket_confirmation_to_delivery_ms', durationMs }))
      } catch {
        console.error(JSON.stringify({ event: 'polymarket_latency_sample_record_failed' }))
      }
    }
    await object.completeUpdate(update.update_id)
    return new Response('ok')
  },
} satisfies ExportedHandler<Env>
