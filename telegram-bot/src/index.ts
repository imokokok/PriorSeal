import { verifyInsightPolymarketGuardDecision } from '../../sdk/src/insight-polymarket-guard.js'
import { verifyInsightPolymarketMarketAssessmentAttestation } from '../../sdk/src/insight-polymarket-market-assessment.js'
import { createTelegramUserActionRequest, handleTelegramActionHandoffApi, isTelegramActionHandoffAvailable } from './action-handoff-api.js'
import { commandOf, type BotCommand } from './command-parser.ts'
import { keccak256, toBytes } from 'viem'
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
import { privateBetaStartMessage } from './start-access.ts'
import { accountReadMatchesEvidence } from './scenario-evidence.js'
import { INSIGHT_DEX_PROFILE_IDS, isValidInsightScenarioEvidenceContract, verifyInsightScenarioContext } from '../../src/domain/insight-scenario-context.mjs'
import {
  MAX_SCENARIO_REQUESTS_PER_DAY,
  MAX_SCENARIO_REQUESTS_PER_HOUR,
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
  TELEGRAM_ACTION_INTEGRATION_SECRET?: string
  TELEGRAM_ACTION_PUBLIC_ORIGIN?: string
  TELEGRAM_ACTION_PORTAL_ORIGIN?: string
  TELEGRAM_ACTION_ALLOWED_CHAIN_IDS?: string
  PRIORSEAL_API_BASE_URL?: string
  PRIORSEAL_AGENT_API_KEY?: string
  PRIORSEAL_RECEIPT_ISSUER?: string
  PRIORSEAL_RECEIPT_KEY_ID?: string
  PRIORSEAL_RECEIPT_PUBLIC_KEY_PEM?: string
  LENDING_MINI_APP_ORIGIN?: string
  LENDING_MINI_APP_URL?: string
}

type TelegramBotStateStub = ReturnType<Env['STATE']['getByName']>

type TelegramMessage = { chat: { id: number }; from?: { id: number; language_code?: string }; text?: string; web_app_data?: { data: string; button_text?: string } }
type TelegramCallbackQuery = { id: string; from: { id: number; language_code?: string }; message?: TelegramMessage; data?: string }
type TelegramUpdate = { update_id: number; message?: TelegramMessage; callback_query?: TelegramCallbackQuery }
type GuardVerdict = 'ALLOW' | 'CAUTION' | 'BLOCK'
type PolymarketReference = { kind: 'event' | 'market'; value: string; allowEventFallback: boolean }
type TelegramScenario = 'base_lending' | 'hyperliquid_perps' | 'dex_swap'

const MAX_BODY_BYTES = 32 * 1024
const MAX_RESPONSE_BYTES = 512 * 1024
const PROTOCOL_ID = 'polymarket-prediction-mainnet'
const INSIGHT_POLYMARKET_EVENTS_URL = 'https://www.oracleinsight.xyz/polymarket/markets'
const INSIGHT_POLYMARKET_POSITIONS_URL = 'https://www.oracleinsight.xyz/polymarket'
const PRIORSEAL_VERIFY_URL = 'https://priorseal.xyz/verify'
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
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

function isSupportedPriceContractSlug(slug: string): boolean {
  return priceContractEndTimeMs(slug) !== undefined
}

async function sendTelegramMessage(
  env: Env,
  chatId: number,
  text: string,
  replyMarkup?: Record<string, unknown>,
  parseMode?: 'HTML',
): Promise<boolean> {
  if (!env.TELEGRAM_BOT_TOKEN) {
    console.error(JSON.stringify({ event: 'telegram_send_failed', reason: 'bot_token_missing' }))
    return false
  }
  try {
    const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
        ...(parseMode ? { parse_mode: parseMode } : {}),
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    })
    const resultText = await readBoundedStream(response.body, 8 * 1024)
    if (resultText === null) {
      console.error(JSON.stringify({ event: 'telegram_send_failed', reason: 'response_body_unavailable', httpStatus: response.status }))
      return false
    }
    let result: unknown
    try { result = JSON.parse(resultText) as unknown } catch {
      console.error(JSON.stringify({ event: 'telegram_send_failed', reason: 'response_body_invalid_json', httpStatus: response.status }))
      return false
    }
    if (!response.ok || !isRecord(result) || result.ok !== true) {
      const telegramErrorCode = isRecord(result) && Number.isSafeInteger(result.error_code) && typeof result.error_code === 'number'
        ? result.error_code
        : undefined
      console.error(JSON.stringify({
        event: 'telegram_send_failed',
        reason: response.ok ? 'telegram_api_rejected' : 'http_error',
        httpStatus: response.status,
        ...(telegramErrorCode !== undefined ? { telegramErrorCode } : {}),
      }))
      return false
    }
    return true
  } catch (error) {
    const errorName = error instanceof Error ? error.name : 'unknown'
    console.error(JSON.stringify({ event: 'telegram_send_failed', reason: errorName === 'TimeoutError' ? 'timeout' : 'fetch_error' }))
    return false
  }
}

function escapeTelegramHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function assessmentResultPresentation(text: string, locale: 'en' | 'zh'): { caption: string; expandableText: string; hasDetails: boolean } {
  const reportIdLines: string[] = []
  const billingLines: string[] = []
  const lines = text.split('\n').filter((line) => {
    if (/^(?:Report ID:|报告 ID：)/.test(line)) {
      reportIdLines.push(line)
      return false
    }
    if (/^(?:Sponsored trial:|Sponsored pilot:|赞助试用：|赞助试点：|Insight credits charged:|Charged \d+ Insight credits\b|本次扣除 Insight 积分：|本次扣除 \d+ Insight 积分)/.test(line)) {
      billingLines.push(line)
      return false
    }
    return true
  })
  const sourceIndex = lines.findIndex((line, index) => index > 0 && /(?:evidence sources?|source evidence|证据来源|来源证据)/i.test(line))
  const detailMarkerIndex = lines.findIndex((line, index) => index > 0 && /^(?:Insight signature|Insight 签名|Signed report verification|签名报告核验|PriorSeal Verified Action|交易权限|Transaction authority)/i.test(line))
  const fallbackIndex = Math.min(lines.length, Math.max(3, lines.length - 3))
  const detailStart = sourceIndex >= 0
    ? sourceIndex + 1
    : detailMarkerIndex >= 0 ? detailMarkerIndex : fallbackIndex
  const visibleLines = [...lines.slice(0, detailStart), ...reportIdLines, ...billingLines].filter((line) => line.trim().length > 0)
  const detailLines = lines.slice(detailStart).filter((line) => line.trim().length > 0)
  const summary = visibleLines.join('\n')
  if (!detailLines.length) return { caption: text, expandableText: text, hasDetails: false }

  const detailLabel = locale === 'zh' ? '展开查看完整来源与核验细节' : 'Expand for full sources and verification details'
  const attachmentNote = locale === 'zh' ? '完整证据 JSON 文件已附上。' : 'The complete evidence JSON is attached.'
  const maxSummaryLength = 1_024 - attachmentNote.length - 2
  let boundedSummary = summary
  if (boundedSummary.length > maxSummaryLength) {
    boundedSummary = boundedSummary.slice(0, maxSummaryLength - 1).trimEnd()
    if (/[\uD800-\uDBFF]$/.test(boundedSummary)) boundedSummary = boundedSummary.slice(0, -1)
    boundedSummary += '…'
  }
  const caption = `${boundedSummary}\n\n${attachmentNote}`
  const expandableText = `${escapeTelegramHtml(summary)}\n\n<b>${detailLabel}</b>\n<blockquote expandable>${escapeTelegramHtml(detailLines.join('\n'))}</blockquote>`
  return { caption, expandableText, hasDetails: true }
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
  const available = scenarioMiniAppUrl(env, scenario) !== null
  return { text, callback_data: `${available ? 'scene' : 'scene-unavailable'}:${scenario}` }
}

function assessmentMenu(env: Env): Record<string, unknown> {
  const keyboard: Record<string, unknown>[][] = [
    [{ text: 'Assess Polymarket', callback_data: 'market:generic:menu' }, scenarioButton(env, 'base_lending', 'Assess lending')],
    [{ text: 'Assess Kalshi', callback_data: 'market:kalshi:menu' }],
    [{ text: 'Explore Polymarket events', url: INSIGHT_POLYMARKET_EVENTS_URL }, { text: 'View positions', url: INSIGHT_POLYMARKET_POSITIONS_URL }],
    [scenarioButton(env, 'hyperliquid_perps', 'Assess perps'), scenarioButton(env, 'dex_swap', 'Assess swap')],
    [{ text: 'Link Insight account', callback_data: 'account:link' }, { text: 'Credits & account', callback_data: 'account:status' }],
  ]
  if (isTelegramActionHandoffAvailable(env)) keyboard.push([{ text: 'Protect one Agent action', callback_data: 'action:help' }])
  keyboard.push([{ text: 'Verify an action receipt', url: PRIORSEAL_VERIFY_URL }], [{ text: '🌐 中文', callback_data: 'language:zh' }])
  return { inline_keyboard: keyboard }
}

function localizedMenu(locale: 'en' | 'zh', env: Env): Record<string, unknown> {
  if (locale === 'en') return assessmentMenu(env)
  const keyboard: Record<string, unknown>[][] = [
    [{ text: '评估 Polymarket', callback_data: 'market:generic:menu' }, scenarioButton(env, 'base_lending', '评估借贷')],
    [{ text: '评估 Kalshi', callback_data: 'market:kalshi:menu' }],
    [{ text: '浏览 Polymarket 事件', url: INSIGHT_POLYMARKET_EVENTS_URL }, { text: '查看持仓', url: INSIGHT_POLYMARKET_POSITIONS_URL }],
    [scenarioButton(env, 'hyperliquid_perps', '评估永续'), scenarioButton(env, 'dex_swap', '评估 Swap')],
    [{ text: '绑定 Insight 账户', callback_data: 'account:link' }, { text: '积分与账户', callback_data: 'account:status' }],
  ]
  if (isTelegramActionHandoffAvailable(env)) keyboard.push([{ text: '保护一次 Agent 操作', callback_data: 'action:help' }])
  keyboard.push([{ text: '验证行动凭证', url: PRIORSEAL_VERIFY_URL }], [{ text: '🌐 English', callback_data: 'language:en' }])
  return { inline_keyboard: keyboard }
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
    const chains: Record<string, string> = { '56': 'BNB Chain', '137': 'Polygon', '999': 'HyperEVM', '42161': 'Arbitrum', '8453': 'Base' }
    const protocols: Record<string, string> = {
      'aave-v3-base': 'Aave V3', 'morpho-blue-base': 'Morpho Blue', 'compound-v3-base': 'Compound V3', 'moonwell-base': 'Moonwell',
      'aave-v3-polygon': 'Aave V3', 'morpho-blue-polygon': 'Morpho Blue', 'aave-v3-arbitrum': 'Aave V3', 'compound-v3-arbitrum': 'Compound V3',
      'morpho-blue-arbitrum': 'Morpho Blue', 'euler-v2-arbitrum': 'Euler V2', 'dolomite-arbitrum': 'Dolomite', 'fluid-vault-t1-arbitrum': 'Fluid T1',
      'aave-v3-bnb': 'Aave V3', 'venus-core-bnb': 'Venus Core', 'lista-moolah-bnb': 'Lista Moolah', 'euler-v2-base': 'Euler V2',
      'fluid-vault-t1-base': 'Fluid T1', 'morpho-blue-hyperevm': 'Morpho Blue', 'euler-v2-hyperevm': 'Euler V2',
      'hyperlend-core-hyperevm': 'HyperLend Core',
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
      ? `网络：${chain}；协议：${protocol}；操作：${input.action === 'supply' ? '存入' : '借款'}；抵押：${String(input.collateralSymbol)}；借款资产：${String(input.loanSymbol)}；操作后抵押估值（由你填写）：$${String(input.collateralValueUsd)}；总债务（由你填写）：$${String(input.debtValueUsd)}${accountReadRequested ? '；确认后进行一次公开仓位读取' : ''}${referenceZh}`
      : `Network: ${chain}; protocol: ${protocol}; action: ${String(input.action)}; collateral: ${String(input.collateralSymbol)}; borrow asset: ${String(input.loanSymbol)}; post-action collateral estimate (you entered): $${String(input.collateralValueUsd)}; total debt estimate (you entered): $${String(input.debtValueUsd)}${accountReadRequested ? '; one-time public position read after confirmation' : ''}${reference}`
  }
  if (scenario === 'hyperliquid_perps') {
    const leverage = typeof input.sizeUsd === 'number' && typeof input.marginValueUsd === 'number' && input.marginValueUsd > 0 ? (input.sizeUsd / input.marginValueUsd).toFixed(2) : '—'
    return locale === 'zh'
      ? `交易场所：${String(input.protocolId)}；市场：${String(input.assetSymbol)} 永续；方向：${input.action === 'open_short' ? '做空' : '做多'}；名义仓位（由你填写）：$${String(input.sizeUsd)}；保证金（由你填写）：$${String(input.marginValueUsd)}；估算杠杆：${leverage}×${accountReadRequested ? '；确认后读取该场所公开账户状态' : ''}`
      : `Venue: ${String(input.protocolId)}; market: ${String(input.assetSymbol)} perpetual; direction: ${input.action === 'open_short' ? 'short' : 'long'}; notional (you entered): $${String(input.sizeUsd)}; margin (you entered): $${String(input.marginValueUsd)}; estimated leverage: ${leverage}×${accountReadRequested ? '; read this venue public account state after confirmation' : ''}`
  }
  const routeNames: Record<string, string> = {
    'base-aerodrome-slipstream-weth-usdc-cl100': 'Base · Aerodrome · WETH / USDC',
    'base-aerodrome-slipstream-usdc-usdt-cl1': 'Base · Aerodrome · USDC / USDT',
    'base-weth-usdc': 'Base · Uniswap · WETH / USDC',
    'base-uniswap-v3-weth-usdc-500': 'Base · Uniswap · WETH / USDC · 0.05%',
    'base-pancakeswap-v3-usdc-usdt': 'Base · PancakeSwap · USDC / USDT',
    'bnb-pancakeswap-v3-usdt-usdc': 'BNB Chain · PancakeSwap · USDT / USDC',
    'bnb-pancakeswap-v3-usdt-wbnb': 'BNB Chain · PancakeSwap · USDT / WBNB',
    'hyperevm-hyperswap-v3-whype-usdc-500': 'HyperEVM · HyperSwap · WHYPE / USDC · 0.05%',
    'solana-jupiter-sol-usdc': 'Solana · Jupiter · SOL / USDC',
  }
  const routeName = typeof input.profileId === 'string' ? routeNames[input.profileId] ?? 'Reviewed DEX route' : 'Reviewed DEX route'
  return locale === 'zh'
    ? `兑换路线：${routeName}；方向：${input.direction === 'token1-to-token0' ? '第二种资产换第一种' : '第一种资产换第二种'}；输入数量（由你填写）：${String(input.amountIn)}；最大滑点约束：${String(input.maxSlippageBps)} 基点；参数截止时间：${new Date(Number(input.deadlineUnixSeconds) * 1000).toISOString()}；未绑定收款地址`
    : `Route: ${routeName}; direction: ${input.direction === 'token1-to-token0' ? 'second asset to first' : 'first asset to second'}; input amount (you entered): ${String(input.amountIn)}; maximum slippage constraint: ${String(input.maxSlippageBps)} bps; parameter deadline: ${new Date(Number(input.deadlineUnixSeconds) * 1000).toISOString()}; recipient is not bound`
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

function marketLatencyObject(env: Env): TelegramBotStateStub {
  return env.STATE.getByName('polymarket-latency-global-v1')
}

function localizedQuoteUnavailable(locale: 'en' | 'zh'): string {
  return locale === 'zh'
    ? '当前市场报价或评估服务状态无法验证，没有发起评估或扣费。请稍后重试。'
    : 'The market quote or assessment service could not be verified. No assessment ran and no credits were charged; please retry later.'
}

async function issueAssessmentQuote(
  env: Env,
  state: TelegramBotStateStub,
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
  const retrievedAt = new Date(nowMs).toISOString()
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
  const expiryCopy = locale === 'zh'
    ? `报价预览读取时间（UTC）：${retrievedAt}；参考中间价 ${price}，最小价格跳动 ${reference.tickSize}。预览复核截止（UTC）：${new Date(expiresAt * 1_000).toISOString()}。确认后会重新读取报价和评估数据。`
    : `Quote preview retrieved (UTC): ${retrievedAt}; reference midpoint ${price}, tick size ${reference.tickSize}. Review by (UTC): ${new Date(expiresAt * 1_000).toISOString()}. The quote and assessment data are fetched again after confirmation.`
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
  state: TelegramBotStateStub,
  telegramUserId: number,
  reference: KalshiMarketReference,
  side: 'yes' | 'no',
  cost: number,
  linked: boolean,
  available: number,
  locale: 'en' | 'zh',
  retrievedAt: string,
): Promise<{ text: string; keyboard: Record<string, unknown> }> {
  const now = Math.floor(Date.now() / 1_000)
  const expiresAt = now + 120
  const reviewBy = new Date(expiresAt * 1_000).toISOString()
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
      ? [
          'Kalshi 评估报价', safeField(reference.title, 220), `Ticker：${reference.ticker} · 选项：${side.toUpperCase()} · 场所参考价：${quote}`,
          `YES 买/卖：${yesBid} / ${yesAsk} · NO 买/卖：${noBid} / ${noAsk}`, `市场收盘时间（UTC）：${close}`,
          `报价预览读取时间（UTC）：${retrievedAt}`, `费用：${cost} Insight 积分 · 可用余额：${available}`,
          `预览复核截止（UTC）：${reviewBy}`, '确认后会重新读取报价和评估数据；若报价变化超过 1¢，需要再次确认。',
        ].join('\n')
      : [
          'Kalshi assessment quote', safeField(reference.title, 220), `Ticker: ${reference.ticker} · side: ${side.toUpperCase()} · venue reference: ${quote}`,
          `YES bid/ask: ${yesBid} / ${yesAsk} · NO bid/ask: ${noBid} / ${noAsk}`, `Market close (UTC): ${close}`,
          `Quote preview retrieved (UTC): ${retrievedAt}`, `Cost: ${cost} Insight credits · available: ${available}`,
          `Review by (UTC): ${reviewBy}`, 'The quote and assessment data are fetched again after confirmation. A move greater than 1¢ requires fresh confirmation.',
        ].join('\n')
    : locale === 'zh'
      ? [
          'Kalshi 赞助试点评估报价', safeField(reference.title, 220), `Ticker：${reference.ticker} · 选项：${side.toUpperCase()} · 场所参考价：${quote}`,
          `YES 买/卖：${yesBid} / ${yesAsk} · NO 买/卖：${noBid} / ${noAsk}`, `市场收盘时间（UTC）：${close}`,
          `报价预览读取时间（UTC）：${retrievedAt}`, '个人费用：0（试点赞助）', `预览复核截止（UTC）：${reviewBy}`,
          '每个 Telegram 账户仅一次；确认后会重新读取报价和评估数据。',
        ].join('\n')
      : [
          'Kalshi sponsored pilot assessment quote', safeField(reference.title, 220), `Ticker: ${reference.ticker} · side: ${side.toUpperCase()} · venue reference: ${quote}`,
          `YES bid/ask: ${yesBid} / ${yesAsk} · NO bid/ask: ${noBid} / ${noAsk}`, `Market close (UTC): ${close}`,
          `Quote preview retrieved (UTC): ${retrievedAt}`, 'Your cost: 0 (sponsored pilot)', `Review by (UTC): ${reviewBy}`,
          'One per Telegram account; the quote and assessment data are fetched again after confirmation.',
        ].join('\n')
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
  const keyBuffer = new ArrayBuffer(keyBytes.byteLength)
  new Uint8Array(keyBuffer).set(keyBytes)
  const key = await crypto.subtle.importKey('pkcs8', keyBuffer, { name: 'Ed25519' }, false, ['sign'])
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
  const message = error instanceof Error ? error.message : ''
  const code = safeOperationalErrorCode(error)
  const failure = locale === 'zh'
    ? '当前无法生成或验证可信评估。没有发起交易，评估失败不会扣除用户积分；请稍后重试。'
    : message === 'INSIGHT_INVALID_JSON'
      ? 'Insight returned an unreadable assessment response. No assessment was accepted.'
      : message === 'KEY_REGISTRY_INVALID_JSON' || message === 'KEY_REGISTRY_INVALID'
        ? 'The trusted key registry returned invalid data. No assessment was accepted.'
        : message === 'INSIGHT_RESPONSE_TOO_LARGE' || message === 'KEY_REGISTRY_RESPONSE_TOO_LARGE'
          ? 'An upstream verification response exceeded the bot safety limit. No assessment was accepted.'
          : message.startsWith('ATTESTATION_')
            ? 'Insight returned a decision that failed trusted signature verification. No assessment was accepted.'
            : message === 'ATTESTED_RESULT_MISMATCH'
              ? 'Insight returned a signed assessment for a different market or side. No assessment was accepted.'
              : upstreamAssessmentFailure(error, 'Could not return a trusted assessment right now. Please try again later.')
  return `${failure}\n${locale === 'zh' ? '失败代码' : 'Failure code'}: ${code}`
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

function evidenceTimestamp(value: unknown): string | null {
  const milliseconds = typeof value === 'number'
    ? (value < 1_000_000_000_000 ? value * 1_000 : value)
    : typeof value === 'string' ? Date.parse(value) : Number.NaN
  return Number.isFinite(milliseconds) && milliseconds >= 0 && milliseconds <= 8_640_000_000_000_000
    ? new Date(milliseconds).toISOString()
    : null
}

function assessmentConclusion(verdict: unknown, locale: 'en' | 'zh'): string {
  if (verdict === 'ALLOW') return locale === 'zh'
    ? '本次检查未发现已配置规则的阻断项；这不代表资产安全、适合交易或能够盈利。'
    : 'This check found no configured rule blocks. It does not establish asset safety, suitability, or profit.'
  if (verdict === 'CAUTION') return locale === 'zh'
    ? '本次检查发现需要人工复核的事项；请查看下方原因和范围。'
    : 'This check found items that need human review. Read the reasons and scope below.'
  if (verdict === 'BLOCK') return locale === 'zh'
    ? '本次输入未满足已配置的检查门槛；请停止或修改输入后重新检查。'
    : 'This input did not meet the configured checks. Stop or revise it before checking again.'
  return locale === 'zh'
    ? '信息不足，无法形成可用结论；本次检查未获准继续。'
    : 'There is not enough information for a usable conclusion. This check does not authorize proceeding.'
}

function assessmentReasons(reasons: unknown, checks: unknown): string[] {
  const supplied = Array.isArray(reasons)
    ? reasons.filter((item): item is string => typeof item === 'string').slice(0, 3)
    : []
  if (supplied.length) return supplied.map((item) => safeField(item, 180))
  if (!Array.isArray(checks)) return []
  return checks.filter(isRecord).filter((item) => item.status === 'caution' || item.status === 'block')
    .map((item) => {
      for (const key of ['reason', 'message', 'detail', 'name']) {
        if (typeof item[key] === 'string') return safeField(item[key], 180)
      }
      return null
    }).filter((item): item is string => item !== null).slice(0, 3)
}

function scenarioEvidenceSummary(value: unknown, locale: 'en' | 'zh'): string | null {
  if (!isRecord(value) || !Array.isArray(value.observations)) return null
  const rows = value.observations.filter(isRecord).slice(0, 6).map((source) => {
    const provider = typeof source.provider === 'string' ? safeField(source.provider, 48) : 'unknown'
    const status = source.status === 'unavailable' ? (locale === 'zh' ? '不可用' : 'unavailable') : (locale === 'zh' ? '已读取' : 'observed')
    const observedAt = evidenceTimestamp(source.observedAt)
    const retrievedAt = evidenceTimestamp(source.retrievedAt)
    const age = typeof source.freshnessSeconds === 'number' && Number.isFinite(source.freshnessSeconds)
      ? `${Math.ceil(source.freshnessSeconds)}s`
      : null
    return `${provider} (${status}; ${locale === 'zh' ? '源数据时间' : 'source time'}: ${observedAt ?? (locale === 'zh' ? '未提供' : 'not reported')}; ${locale === 'zh' ? '读取时间' : 'retrieved'}: ${retrievedAt ?? (locale === 'zh' ? '未提供' : 'not reported')}${age ? `; ${locale === 'zh' ? '时效' : 'age'}: ${age}` : ''})`
  })
  if (!rows.length) return null
  const evaluatedAt = evidenceTimestamp(value.evaluatedAt)
  return `${locale === 'zh' ? '证据来源与时间（UTC）' : 'Evidence sources and times (UTC)'}${evaluatedAt ? ` · ${locale === 'zh' ? '评估采集' : 'assessment collected'}: ${evaluatedAt}` : ''}: ${rows.join('; ')}`
}

async function assessLinkedScenario(env: Env, telegramUserId: number, updateId: number, request: Record<string, unknown>, locale: 'en' | 'zh'): Promise<{ text: string; evidence: Record<string, unknown>; marketContext: import('../../src/domain/insight-scenario-context.mjs').VerifiedReadOnlyMarketContext | null }> {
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
      typeof response.billing.chargedCredits !== 'number' || !Number.isSafeInteger(response.billing.chargedCredits) || response.billing.chargedCredits <= 0 ||
      !isRecord(response.data) || !isRecord(response.data.assessment) || !isRecord(response.data.attestation) || !isRecord(registry)) throw new Error('SCENARIO_RESPONSE_INVALID')
  const verified = await verifyInsightScenarioContext({ request, decision: response.data, keyRegistry: registry })
  const decision = verified.decision
  const scenario = decision.scenario === 'base_lending' || decision.scenario === 'hyperliquid_perps' || decision.scenario === 'dex_swap'
    ? decision.scenario
    : null
  const assessment = isRecord(decision.assessment) ? decision.assessment : null
  if (!scenario || !assessment) throw new Error('SCENARIO_RESPONSE_INVALID')
  const attestation = decision.attestation as Record<string, unknown>
  const data = attestation.data as Record<string, unknown>
  const committed = verified.assessmentHash
  const riskVerdict = assessment.verdict
  const scenarioLabel = scenario === 'base_lending'
    ? (locale === 'zh' ? '多链借贷' : 'Multichain lending')
    : scenario === 'hyperliquid_perps'
      ? (locale === 'zh' ? '永续合约风险评估' : 'Perpetual market risk check')
      : (locale === 'zh' ? 'DEX 报价评估' : 'DEX quote assessment')
  const detail = (value: unknown, limit: number) => Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string').slice(0, limit).map(item => safeField(item, 220))
    : []
  const notes = detail(assessment.reasons, 3)
  const limitations = detail(assessment.limitations, 3)
  const requestInput = isRecord(request.input) ? request.input : null
  const scope = isRecord(assessment.scope) ? assessment.scope : null
  const market = isRecord(assessment.market) ? assessment.market : null
  const projected = isRecord(assessment.projected) ? assessment.projected : null
  const evidenceContract = isRecord(assessment.evidenceContract) ? assessment.evidenceContract : null
  const quote = isRecord(assessment.quote) ? assessment.quote : null
  const accountRead = isRecord(assessment.accountRead) ? assessment.accountRead : null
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
      const rows: Array<Record<string, unknown>> = Array.isArray(accountRead[key])
        ? accountRead[key].filter(isRecord).slice(0, 3)
        : []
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
  const sourceSummary = scenarioEvidenceSummary(evidenceContract, locale)
  const inputSummary = scenarioInputSummary(scenario, request, locale, request.accountReadRequested === true)
  const reasonLines = notes.length
    ? notes.map((note) => `• ${note}`)
    : [locale === 'zh' ? '服务未返回单独的判断理由。' : 'The service did not return separate reason details.']
  const exactInput = market && isRecord(market.exactInput) ? market.exactInput : null
  const routeLabel = market && typeof market.market === 'string' ? market.market : null
  const assetPair = market && typeof market.sourceAsset === 'string' && typeof market.destinationAsset === 'string'
    ? `${market.sourceAsset} → ${market.destinationAsset}`
    : null
  const summary = [
    assessmentConclusion(riskVerdict, locale),
    `${locale === 'zh' ? '主要原因' : 'Main reasons'}:\n${reasonLines.join('\n')}`,
    `${locale === 'zh' ? '本次检查' : 'This check'}: ${scenarioLabel}`,
    `${locale === 'zh' ? '输入摘要' : 'Input summary'}: ${inputSummary}`,
    ...(sourceSummary ? [sourceSummary] : [locale === 'zh' ? '证据来源和采集时间：服务未提供。' : 'Evidence source and collection time were not provided.']),
    `${locale === 'zh' ? '评估完成时间（UTC）' : 'Assessment completed (UTC)'}: ${evidenceTimestamp(assessment.evaluatedAt) ?? 'n/a'}`,
    ...(typeof scope?.protocolId === 'string' ? [`${locale === 'zh' ? '协议' : 'Protocol'}: ${safeField(scope.protocolId, 100)}`] : []),
    ...(routeLabel ? [`${locale === 'zh' ? '兑换路线' : 'Route'}: ${safeField(routeLabel, 120)}${assetPair ? ` · ${assetPair}` : ''}`] : []),
    ...(scenario === 'dex_swap' && requestInput
      ? [
          `${locale === 'zh' ? '输入数量' : 'Input amount'}: ${safeField(requestInput.amountIn, 48)}`,
          ...(typeof quote?.estimatedAmountOut === 'string' && /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(quote.estimatedAmountOut) && Number.isFinite(Number(quote.estimatedAmountOut)) && Number(quote.estimatedAmountOut) > 0
            ? [`${locale === 'zh' ? '预估输出' : 'Estimated output'}: ${safeField(quote.estimatedAmountOut, 48)}${typeof market?.market === 'string' && market.market.includes('/') ? ` ${market.market.split('/')[requestInput.direction === 'token1-to-token0' ? 0 : 1]}` : ''}`]
            : []),
          ...(typeof quote?.minimumAmountOut === 'string' && typeof market?.market === 'string' && market.market.includes('/')
            ? [`${locale === 'zh' ? '报价最小输出参考' : 'Quoted minimum output reference'}: ${safeField(quote.minimumAmountOut, 48)} ${market.market.split('/')[1]}`]
            : []),
          ...(typeof quote?.priceImpactPct === 'number' && Number.isFinite(quote.priceImpactPct)
            ? [`${locale === 'zh' ? '路线价格影响' : 'Route price impact'}: ${quote.priceImpactPct.toFixed(4)}%`] : []),
          `${locale === 'zh' ? '最大滑点约束' : 'Maximum slippage constraint'}: ${safeField(requestInput.maxSlippageBps, 16)} bps`,
          `${locale === 'zh' ? '参数截止时间（UTC）' : 'Parameter deadline (UTC)'}: ${evidenceTimestamp(new Date(Number(requestInput.deadlineUnixSeconds) * 1000).toISOString()) ?? 'n/a'}`,
          locale === 'zh' ? '这是路线报价检查；未核验任何具体交易的实际滑点或成交结果。' : 'This is a route quote check; it does not verify the actual slippage or fill of any specific transaction.',
          locale === 'zh' ? '收款地址未绑定；此滑点约束没有转化为可执行交易参数。' : 'Recipient is not bound; this slippage constraint is not encoded into an executable transaction.',
          ...(verified.marketContext ? [
            `${locale === 'zh' ? '只读市场上下文' : 'Read-only market context'}: ${verified.marketContext.contextHash}`,
            `${locale === 'zh' ? '报价证据可用至（UTC）' : 'Quote evidence available through (UTC)'}: ${verified.marketContext.assessment.validUntil}`,
          ] : []),
        ]
      : []),
    ...(typeof projected?.effectiveLeverage === 'number' && Number.isFinite(projected.effectiveLeverage)
      ? [`${locale === 'zh' ? '估算杠杆' : 'Estimated leverage'}: ${projected.effectiveLeverage.toFixed(2)}×`] : []),
    ...(typeof exactInput?.priceImpactBps === 'number' && Number.isFinite(exactInput.priceImpactBps)
      ? [`${locale === 'zh' ? '价格影响' : 'Price impact'}: ${(exactInput.priceImpactBps / 100).toFixed(2)}%`] : []),
    ...(typeof exactInput?.effectiveDestinationPerSource === 'number' && Number.isFinite(exactInput.effectiveDestinationPerSource) && assetPair
      ? [`${locale === 'zh' ? '报价比例' : 'Quote rate'}: 1 ${assetPair.split(' → ')[0]} ≈ ${exactInput.effectiveDestinationPerSource.toPrecision(6)} ${assetPair.split(' → ')[1]}`] : []),
    ...accountLines,
    ...(evidenceContract?.accountState === 'not_read'
      ? [locale === 'zh' ? '账户仓位：未读取；本次评估按你填写的数值处理。' : 'Account positions: not read; this assessment uses the values you entered.']
      : evidenceContract?.accountState === 'unavailable'
        ? [locale === 'zh' ? '账户仓位：本次读取不可用；评估仍按你填写的数值处理。' : 'Account positions: the one-time read was unavailable; the assessment still uses your inputs.']
        : evidenceContract?.accountState === 'public_read'
          ? [locale === 'zh' ? '账户仓位：通过公开接口本次读取，Bot 不会在评估后保存该地址。' : 'Account positions: read once from a public source; the bot does not retain the address after this assessment.']
          : []),
    ...(limitations.length ? [`${locale === 'zh' ? '范围限制' : 'Scope limits'}: ${limitations.join('; ')}`] : []),
    `${locale === 'zh' ? '签名报告核验窗口截止（UTC）' : 'Signed report verification window ends (UTC)'}: ${new Date(Number(data.validUntil) * 1000).toISOString()} · ${locale === 'zh' ? '这不表示数据持续新鲜' : 'this is not a data freshness guarantee'}`,
    `${locale === 'zh' ? '签名评估摘要' : 'Signed assessment'}: ${committed}`,
    `${locale === 'zh' ? 'Insight 签名与可信密钥验证' : 'Insight signature and trusted key verification'}: ${locale === 'zh' ? '通过' : 'passed'}`,
    `${locale === 'zh' ? 'PriorSeal Verified Action' : 'PriorSeal Verified Action'}: ${locale === 'zh' ? '未签发；本流程没有用户行动授权、执行前证明或执行观察。' : 'not issued; this flow has no user action authorization, pre-execution proof, or execution observation.'}`,
    `${locale === 'zh' ? '交易权限' : 'Transaction authority'}: none`,
    `${locale === 'zh' ? 'Insight 扣除积分' : 'Insight credits charged'}: ${String(isRecord(response.billing) ? response.billing.chargedCredits : 'confirmed')}`,
    locale === 'zh' ? '这是只读风险评估，不是交易指令或结果保证；机器人不代签、不广播。' : 'This is a read-only risk assessment, not a trade instruction or guarantee. The bot does not sign or broadcast.',
  ].join('\n')
  return { text: summary, evidence: decision, marketContext: verified.marketContext }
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
    Number.isFinite(Date.parse(row.assessedAt)) && typeof row.chargedCredits === 'number' && Number.isSafeInteger(row.chargedCredits) && row.chargedCredits > 0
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
  if (!Number.isSafeInteger(chargedCredits) || chargedCredits <= 0) throw new Error('TELEGRAM_ASSESSMENT_BILLING_INVALID')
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
  if (!Number.isSafeInteger(chargedCredits) || chargedCredits <= 0) throw new Error('TELEGRAM_ASSESSMENT_BILLING_INVALID')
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
  if (!isValidInsightScenarioEvidenceContract(guard.evidenceContract, {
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
  const reasons = assessmentReasons(guard.reasons, checks)
  const close = typeof market.closeTime === 'string' ? market.closeTime : (locale === 'zh' ? '未提供' : 'not provided')
  const feeText = typeof fees.feeType === 'string' ? fees.feeType : (locale === 'zh' ? '未提供' : 'not provided')
  const rulesPresent = market.rulesPresent === true
  const evaluatedAt = typeof guard.evaluatedAt === 'string' && Number.isFinite(Date.parse(guard.evaluatedAt))
    ? new Date(guard.evaluatedAt).toISOString()
    : 'n/a'
  const evidenceLine = scenarioEvidenceSummary(guard.evidenceContract, locale)
  const reasonText = reasons.length
    ? `${locale === 'zh' ? '主要原因' : 'Main reasons'}: ${reasons.join(locale === 'zh' ? '；' : '; ')}`
    : (locale === 'zh' ? '主要原因：服务未返回单独的理由详情。' : 'Main reasons: the service returned no separate reason details.')
  const report = locale === 'zh'
    ? [
      assessmentConclusion(verdict, locale),
      '本次检查：Kalshi · ' + safeField(market.title, 220) + ' · ' + side.toUpperCase() + ' · ' + safeField(market.ticker, 256),
      reasonText,
      '场所参考价：' + price + ' · YES 买/卖：' + (typeof quotes.yesBid === 'number' ? Math.round(quotes.yesBid * 100) + '¢' : '未知') + ' / ' + (typeof quotes.yesAsk === 'number' ? Math.round(quotes.yesAsk * 100) + '¢' : '未知') + ' · NO 买/卖：' + (typeof quotes.noBid === 'number' ? Math.round(quotes.noBid * 100) + '¢' : '未知') + ' / ' + (typeof quotes.noAsk === 'number' ? Math.round(quotes.noAsk * 100) + '¢' : '未知'),
      '市场状态：' + safeField(market.status) + ' · 收盘：' + close + ' · 规则说明：' + (rulesPresent ? '可用' : '缺失') + ' · 费用类型：' + safeField(feeText),
      '检查统计：' + counts.pass + ' 项满足，' + counts.caution + ' 项提示，' + counts.block + ' 项阻断 · 评估完成时间（UTC）：' + evaluatedAt,
      ...(evidenceLine ? [evidenceLine] : ['证据来源和采集时间：服务未提供。']),
      'Insight 签名与可信密钥验证：通过',
      'PriorSeal Verified Action：未签发；本只读流程没有用户行动授权或执行观察。',
      '报价和结算元数据由 Kalshi API 提供，未独立核验最终结算。这不是预测或交易建议；机器人不下单。',
    ].join('\n')
    : [
      assessmentConclusion(verdict, locale),
      'This check: Kalshi · ' + safeField(market.title, 220) + ' · ' + side.toUpperCase() + ' · ' + safeField(market.ticker, 256),
      reasonText,
      'Venue reference: ' + price + ' · YES bid/ask: ' + (typeof quotes.yesBid === 'number' ? Math.round(quotes.yesBid * 100) + '¢' : 'n/a') + ' / ' + (typeof quotes.yesAsk === 'number' ? Math.round(quotes.yesAsk * 100) + '¢' : 'n/a') + ' · NO bid/ask: ' + (typeof quotes.noBid === 'number' ? Math.round(quotes.noBid * 100) + '¢' : 'n/a') + ' / ' + (typeof quotes.noAsk === 'number' ? Math.round(quotes.noAsk * 100) + '¢' : 'n/a'),
      'Market status: ' + safeField(market.status) + ' · close: ' + close + ' · rules: ' + (rulesPresent ? 'available' : 'missing') + ' · fee type: ' + safeField(feeText),
      'Checks: ' + counts.pass + ' met, ' + counts.caution + ' caution, ' + counts.block + ' blocked · assessment completed (UTC): ' + evaluatedAt,
      ...(evidenceLine ? [evidenceLine] : ['Evidence sources and collection times were not provided.']),
      'Insight signature and trusted key verification: passed',
      'PriorSeal Verified Action: not issued; this read-only flow has no user action authorization or execution observation.',
      'Kalshi supplies quotes and API-declared settlement metadata; settlement is not independently verified. No forecast, trade recommendation, or order is produced.',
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
  const displayAction = action === 'buy_up' ? (locale === 'zh' ? '上涨方向' : 'up') : (locale === 'zh' ? '下跌方向' : 'down')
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
  const marketName = safeField(market.question ?? market.title ?? market.marketSlug ?? slug, 220)
  const reasons = assessmentReasons(guard.reasons, checks)
  const reasonText = reasons.length
    ? `${locale === 'zh' ? '主要原因' : 'Main reasons'}: ${reasons.join(locale === 'zh' ? '；' : '; ')}`
    : (locale === 'zh' ? '主要原因：服务未返回单独的理由详情。' : 'Main reasons: the service returned no separate reason details.')
  const sourceLine = scenarioEvidenceSummary(guard.evidenceContract, locale)
  const marketActive = typeof market.active === 'boolean' ? String(market.active) : (locale === 'zh' ? '未知' : 'unknown')
  const settlement = `${safeField(market.settlementVenue)} · ${safeField(market.resolutionSourceUrl)}`
  if (locale === 'zh') return [
    assessmentConclusion(status, locale),
    `本次检查：Polymarket · ${marketName} · ${displayAction}`,
    reasonText,
    `场所参考价：${quotedPrice} · 读取时市场开放：${marketActive}`,
    `检查统计：${checkSummary.pass} 项满足、${checkSummary.caution} 项提示、${checkSummary.block} 项阻断`,
    `结算方 / 声明来源：${settlement}（未独立核验结算结果）`,
    `评估完成时间（UTC）：${evaluatedAt}`,
    ...(sourceLine ? [sourceLine] : ['证据来源和采集时间：服务未提供。']),
    'Insight 签名与可信密钥验证：通过',
    'PriorSeal Verified Action：未签发；本只读流程没有用户行动授权或执行观察。',
    '交易权限：无。此评估不预测市场结果、不构成交易建议，也不下单。',
  ].join('\n')
  return [
    assessmentConclusion(status, locale),
    `This check: Polymarket · ${marketName} · ${displayAction}`,
    reasonText,
    `Venue reference: ${quotedPrice} · market open when read: ${marketActive}`,
    `Checks: ${checkSummary.pass} met, ${checkSummary.caution} caution, ${checkSummary.block} blocked`,
    `Settlement venue / declared source: ${settlement} (settlement is not independently verified)`,
    `Assessment completed (UTC): ${evaluatedAt}`,
    ...(sourceLine ? [sourceLine] : ['Evidence sources and collection times were not provided.']),
    'Insight signature and trusted key verification: passed',
    'PriorSeal Verified Action: not issued; this read-only flow has no user action authorization or execution observation.',
    'Transaction authority: none. This assessment does not forecast an outcome, recommend a trade, or place an order.',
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
  if (!isValidInsightScenarioEvidenceContract(guard.evidenceContract, {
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
  if (!isValidInsightScenarioEvidenceContract(assessment.evidenceContract, {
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
  const quote = isRecord(assessment.quotes) ? assessment.quotes : {}
  const sourceLine = scenarioEvidenceSummary(assessment.evidenceContract, locale)
  const reasons = assessmentReasons(assessment.reasons, checks)
  const reasonText = reasons.length
    ? `${locale === 'zh' ? '主要原因' : 'Main reasons'}: ${reasons.join(locale === 'zh' ? '；' : '; ')}`
    : (locale === 'zh' ? '主要原因：服务未返回单独的理由详情。' : 'Main reasons: the service returned no separate reason details.')
  const evidenceContract = isRecord(assessment.evidenceContract) ? assessment.evidenceContract : null
  const evaluatedAt = evidenceTimestamp(evidenceContract?.evaluatedAt)
  const endDate = evidenceTimestamp(market.endDate)
  const bid = typeof quote.bestBid === 'number' && Number.isFinite(quote.bestBid) ? `${(quote.bestBid * 100).toFixed(1)}%` : 'n/a'
  const ask = typeof quote.bestAsk === 'number' && Number.isFinite(quote.bestAsk) ? `${(quote.bestAsk * 100).toFixed(1)}%` : 'n/a'
  const spread = typeof quote.spread === 'number' && Number.isFinite(quote.spread) ? `${(quote.spread * 100).toFixed(2)}%` : 'n/a'
  const quoteObservedAt = evidenceTimestamp(quote.timestamp)
  const resolutionSource = safeField(market.resolutionSource, 220)
  const rulesDigest = typeof market.rulesDigest === 'string' ? safeField(market.rulesDigest, 20) : (locale === 'zh' ? '未提供' : 'not provided')
  const details = locale === 'zh'
    ? [assessmentConclusion(verdict, locale), `本次检查：Polymarket · ${question} · 结果：${safeField(selectedOutcome.name, 120)}`, reasonText, `所选结果的场所参考价：${price} · 买/卖：${bid} / ${ask} · 价差：${spread}`, `市场 ID：${marketId} · 规则摘要：${rulesDigest}`, `读取时市场状态：${market.active === true && market.closed === false ? '开放' : '未开放或状态未知'}${endDate ? ` · 结束时间（UTC）：${endDate}` : ''}`, `结算来源声明：${resolutionSource}（未独立核验最终结算）${quoteObservedAt ? ` · 报价源时间（UTC）：${quoteObservedAt}` : ''}`, `检查统计：${counts.pass} 项满足 · ${counts.caution} 项提示 · ${counts.block} 项阻断`, ...(sourceLine ? [sourceLine] : ['证据来源和采集时间：服务未提供。']), ...(evaluatedAt ? [`评估完成时间（UTC）：${evaluatedAt}`] : []), `签名报告核验窗口截止（UTC）：${evidenceTimestamp(verified.validUntil) ?? '未提供'}；这不表示市场数据在该时刻前持续新鲜。`, 'Insight 签名与可信密钥验证：通过', 'PriorSeal Verified Action：未签发；本只读流程没有用户行动授权或执行观察。', '此结果不是事件预测、交易建议或交易授权。']
    : [assessmentConclusion(verdict, locale), `This check: Polymarket · ${question} · selected outcome: ${safeField(selectedOutcome.name, 120)}`, reasonText, `Venue reference for selected outcome: ${price} · bid/ask: ${bid} / ${ask} · spread: ${spread}`, `Market ID: ${marketId} · rules digest: ${rulesDigest}`, `Market status when read: ${market.active === true && market.closed === false ? 'open' : 'not open or unknown'}${endDate ? ` · end date (UTC): ${endDate}` : ''}`, `Declared resolution source: ${resolutionSource} (final settlement is not independently verified)${quoteObservedAt ? ` · quote source time (UTC): ${quoteObservedAt}` : ''}`, `Checks: ${counts.pass} met · ${counts.caution} caution · ${counts.block} blocked`, ...(sourceLine ? [sourceLine] : ['Evidence sources and collection times were not provided.']), ...(evaluatedAt ? [`Assessment completed (UTC): ${evaluatedAt}`] : []), `Signed report verification window ends (UTC): ${evidenceTimestamp(verified.validUntil) ?? 'not provided'}; this does not mean the market data stay fresh until then.`, 'Insight signature and trusted key verification: passed', 'PriorSeal Verified Action: not issued; this read-only flow has no user action authorization or execution observation.', 'This is not an event forecast, trade recommendation, or transaction authorization.']
  const billingText = isRecord(response) && typeof response.chargedCredits === 'number'
    ? locale === 'zh' ? `本次扣除 Insight 积分：${response.chargedCredits}` : `Insight credits charged: ${response.chargedCredits}`
    : ''
  return [...details, ...(billingText ? [billingText] : [])].join('\n')
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const actionHandoffResponse = await handleTelegramActionHandoffApi(request, env)
    if (actionHandoffResponse) return actionHandoffResponse
    if (request.method === 'GET' && url.pathname === '/health') {
      const ready = Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_WEBHOOK_SECRET && env.INSIGHT_API_KEY)
      return new Response(ready ? 'ok' : 'service unavailable', { status: ready ? 200 : 503 })
    }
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
            { command: 'authorize', description: 'Create a one-time wallet action request' },
            { command: 'unlink', description: 'Unlink your Insight account' },
            { command: 'lending', description: 'Assess a lending scenario' },
            { command: 'perp', description: 'Assess a supported perpetual market' },
            { command: 'swap', description: 'Assess a reviewed DEX route' },
          ],
          zh: [
            { command: 'start', description: '打开评估菜单' },
            { command: 'menu', description: '选择评估场景' },
            { command: 'check', description: '评估 Polymarket 市场或事件' },
            { command: 'kalshi', description: '评估 Kalshi 市场' },
            { command: 'link', description: '绑定 Insight 账户' },
            { command: 'account', description: '查看积分和账户' },
            { command: 'usage', description: '查看近期评估记录' },
            { command: 'privacy', description: '查看隐私说明' },
            { command: 'language', description: '切换界面语言' },
            { command: 'help', description: '查看 Bot 使用方法' },
            { command: 'cancel', description: '取消当前步骤' },
            { command: 'authorize', description: '创建一次性钱包动作请求' },
            { command: 'unlink', description: '解除 Insight 账户绑定' },
            { command: 'lending', description: '评估借贷场景' },
            { command: 'perp', description: '评估支持的永续场景' },
            { command: 'swap', description: '评估已审核的 DEX 路线' },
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
        const localizedCommandsResponse = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/setMyCommands`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ language_code: 'zh', commands: commandLists.zh }),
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
    if (message.web_app_data && (message.chat.id <= 0 || message.from?.id !== message.chat.id)) return new Response('ok')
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
      const actionCancel = /^action-cancel:([a-f0-9]{32})$/.exec(callbackData)
      if (actionCancel) {
        const cancelled = await env.STATE.getByName(String(message.chat.id)).cancelActionHandoff(actionCancel[1]!, message.chat.id, Math.floor(Date.now() / 1000))
        await answerTelegramCallback(env, callback.id, cancelled ? (locale === 'zh' ? '已取消。' : 'Request cancelled.') : (locale === 'zh' ? '此授权请求已过期或已使用。' : 'This authorization request expired or was already used.'))
        if (cancelled) await sendTelegramMessage(env, message.chat.id, locale === 'zh' ? '授权请求已取消；钱包未签署，交易未提交。' : 'Authorization request cancelled. No wallet signature or transaction was submitted.')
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
      if (callbackData === 'action:help') {
        await answerTelegramCallback(env, callback.id)
        const reply = isTelegramActionHandoffAvailable(env)
          ? locale === 'zh'
            ? 'PriorSeal Verify Action 用于审核一笔已由 Agent 或钱包准备好的具体操作。优先从已集成的 Agent 发起请求；只有熟悉完整交易范围时，才在私聊中使用 /authorize <交易 JSON>。随后在 PriorSeal Web 核对操作，再由你自己的钱包签署一次性授权并单独确认提交同一笔交易。Bot 不签名、不广播。该流程生成可核验证据；集成 Agent 是否执行自己的策略仍由集成方负责。Insight Pre-Trade 报告可以作为可选附件；它不会自动批准或授权交易。'
            : 'PriorSeal Verify Action reviews one specific action already prepared by an Agent or wallet. Start from an integrated Agent when available; use /authorize <transaction JSON> only if you already know the exact transaction scope. Review the action in PriorSeal Web, sign the one-time authorization in your own wallet, then separately confirm the same transaction. The bot never signs or broadcasts. This flow creates verifiable evidence; the integrator remains responsible for enforcing its own policy. An Insight Pre-Trade report can be attached optionally; it never approves or authorizes the action.'
          : locale === 'zh'
            ? 'PriorSeal 行动交接当前未在此 Bot 配置完成。没有创建请求或发起交易。你仍可使用 PriorSeal Web 的凭证验证器查看已有行动凭证。'
            : 'PriorSeal action handoff is not configured for this bot. No request or transaction was created. You can still use the PriorSeal Web verifier to review an existing action receipt.'
        await sendTelegramMessage(env, message.chat.id, reply, {
          inline_keyboard: [[{ text: locale === 'zh' ? '验证行动凭证' : 'Verify an action receipt', url: PRIORSEAL_VERIFY_URL }]],
        })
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
      } else if (callbackData.startsWith('scene-unavailable:')) {
        await answerTelegramCallback(env, callback.id)
        await sendTelegramMessage(env, message.chat.id,
          locale === 'zh' ? '此场景的安全表单当前未配置；没有读取实时数据。请使用 /menu 查看可用入口。' : 'The secure form for this scene is not configured. No live data was read. Use /menu for available entry points.',
          localizedMenu(locale, env))
        return new Response('ok')
      } else if (callbackData.startsWith('scene:')) {
        const target: TelegramScenario | null = callbackData === 'scene:base_lending' ? 'base_lending' : callbackData === 'scene:hyperliquid_perps' ? 'hyperliquid_perps' : callbackData === 'scene:dex_swap' ? 'dex_swap' : null
        if (!target) { await answerTelegramCallback(env, callback.id, 'Unknown scenario.'); return new Response('ok') }
        const url = scenarioMiniAppUrl(env, target)
        if (!url) {
          await answerTelegramCallback(env, callback.id)
          await sendTelegramMessage(env, message.chat.id, locale === 'zh' ? '此场景的安全表单当前未配置；没有读取实时数据。' : 'The secure form for this scene is not configured. No live data was read.')
          return new Response('ok')
        }
        await answerTelegramCallback(env, callback.id, locale === 'zh' ? '正在核对账户和本次积分费用。' : 'Checking account access and the current credit price.')
        let account: Awaited<ReturnType<typeof telegramAccountStatus>>
        try {
          account = await telegramAccountStatus(env, message.chat.id)
        } catch {
          await sendTelegramMessage(env, message.chat.id,
            locale === 'zh' ? '暂时无法核对账户或场景价格，没有打开表单或读取场景数据。请稍后重试。' : 'The account or scene price could not be checked. The form was not opened and no scene data was read; please retry later.',
            localizedMenu(locale, env))
          return new Response('ok')
        }
        const cost = account.scenarioAssessmentCostCredits
        const sceneName = target === 'base_lending' ? (locale === 'zh' ? '借贷' : 'lending') : target === 'hyperliquid_perps' ? (locale === 'zh' ? '永续合约' : 'perpetuals') : (locale === 'zh' ? 'DEX Swap' : 'DEX swap')
        if (!Number.isSafeInteger(cost) || !cost || cost < 1) {
          await sendTelegramMessage(env, message.chat.id,
            locale === 'zh' ? `已选择 ${sceneName} 评估，但无法确认当前价格；未打开表单或读取数据。请稍后重试。` : `You selected ${sceneName}, but its current price could not be verified. The form was not opened and no data was read; please retry later.`,
            localizedMenu(locale, env))
          return new Response('ok')
        }
        if (!account.linked) {
          await sendTelegramMessage(env, message.chat.id,
            locale === 'zh' ? `本次 Insight ${sceneName} 检查需要绑定账户并使用自己的积分。价格：${cost} 积分/次。先绑定后再填写参数；确认前仍会重新核对价格和余额。` : `This Insight ${sceneName} check requires a linked account and your own credits. Price: ${cost} credits per assessment. Link first, then enter the inputs; price and balance will be checked again before final confirmation.`,
            { inline_keyboard: [[{ text: locale === 'zh' ? '绑定 Insight 账户' : 'Link Insight account', callback_data: 'account:link' }], [{ text: locale === 'zh' ? '取消' : 'Cancel', callback_data: 'menu:cancel' }]] })
          return new Response('ok')
        }
        if (!Number.isSafeInteger(account.balance) || !Number.isSafeInteger(account.frozen)) {
          await sendTelegramMessage(env, message.chat.id,
            locale === 'zh' ? '账户余额暂时无法核对；没有打开表单或读取场景数据。请稍后重试。' : 'The account balance could not be verified. The form was not opened and no scene data was read; please retry later.',
            localizedMenu(locale, env))
          return new Response('ok')
        }
        const available = Math.max(0, account.balance! - account.frozen!)
        if (available < cost) {
          await sendTelegramMessage(env, message.chat.id,
            locale === 'zh' ? `本次 Insight ${sceneName} 检查需要 ${cost} 积分，当前可用 ${available}。暂不打开表单；使用 /account 查看账户和充值入口。` : `This Insight ${sceneName} check needs ${cost} credits; ${available} are available. The form was not opened. Use /account to review your account and billing options.`,
            { inline_keyboard: [[{ text: locale === 'zh' ? '查看账户' : 'View account', callback_data: 'account:status' }], [{ text: locale === 'zh' ? '取消' : 'Cancel', callback_data: 'menu:cancel' }]] })
          return new Response('ok')
        }
        await sendTelegramMessage(env, message.chat.id,
          locale === 'zh'
            ? `服务：Insight ${sceneName} 只读检查\n本次价格：${cost} 积分 · 当前可用：${available}\n\n先填写必要参数。提交后，Bot 会再次核对费用和余额并展示确认卡；只有你再次确认后才读取本次评估所需的最新数据。不会连接钱包、授权、签名或提交交易。`
            : `Service: Insight ${sceneName} read-only check\nCurrent price: ${cost} credits · available: ${available}\n\nEnter only the required inputs. After submission, the bot checks price and balance again and shows a confirmation card. Fresh assessment data is read only after that final confirmation. No wallet connection, authorization, signing, or transaction submission.`,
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
    if (!command) {
      const candidate = messageText.trim()
      if (message.chat.id > 0 && allowedChat(message.chat.id, env.ALLOWED_CHAT_IDS) && candidate.length <= 2_000 && /^https?:\/\//i.test(candidate)) {
        let host = ''
        try { host = new URL(candidate).hostname.toLowerCase() } catch { /* respond with the safe supported-entry guidance below */ }
        const supportedHost = ['polymarket.com', 'www.polymarket.com', 'kalshi.com', 'www.kalshi.com'].includes(host)
        await sendTelegramMessage(env, message.chat.id,
          supportedHost
            ? (locale === 'zh' ? '这个链接路径不在已审核范围内。请发送 Polymarket event/market 或 Kalshi markets 链接，或使用 /menu 选择场景；未读取链接内容。' : 'This link path is outside the reviewed routes. Send a Polymarket event/market or Kalshi markets link, or use /menu. The link was not fetched.')
            : (locale === 'zh' ? '为保护账户，Bot 只解析已审核的 Polymarket 和 Kalshi 市场链接。请使用 /menu 选择其他场景；此链接未被访问。' : 'For account safety, the bot only parses reviewed Polymarket and Kalshi market links. Use /menu for other scenarios. This link was not visited.'),
          localizedMenu(locale, env))
      }
      return new Response('ok')
    }
    if (!allowedChat(message.chat.id, env.ALLOWED_CHAT_IDS)) {
      if (message.chat.id > 0 && command.command === 'start') {
        console.warn(JSON.stringify({ event: 'telegram_chat_not_allowlisted', command: 'start' }))
        await sendTelegramMessage(env, message.chat.id, privateBetaStartMessage(locale, message.chat.id))
      }
      return new Response('ok')
    }
    if ((command.command === 'start' || command.command === 'help' || command.command === 'menu' || command.command === 'usage' || command.command === 'privacy' || command.command === 'cancel' || command.command === 'language' || command.command === 'authorize') && message.chat.id <= 0) {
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
    let expandableAssessmentResult = false
    let linkedScenarioReportRecordId: number | null = null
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
        if (typeof currentCost !== 'number' || !Number.isSafeInteger(currentCost) || currentCost !== confirmedScenario.cost) throw new Error('SCENARIO_PRICE_CHANGED')
        if (available < currentCost) throw new Error('CREDIT_EXHAUSTED')
        linkedAssessmentForRefund = { telegramUserId: message.chat.id, updateId: update.update_id }
        const assessed = await assessLinkedScenario(env, message.chat.id, update.update_id, confirmedScenario.request, locale)
        const decision = isRecord(assessed.evidence) ? assessed.evidence : null
        const assessment = decision && isRecord(decision.assessment) ? decision.assessment : null
        const reportRequest = assessment && isRecord(assessment.request) ? assessment.request : null
        const reportInput = reportRequest && isRecord(reportRequest.input) ? reportRequest.input : null
        const attestation = decision && isRecord(decision.attestation) ? decision.attestation : null
        const attestationData = attestation && isRecord(attestation.data) ? attestation.data : null
        if (!reportRequest || !reportInput || Object.hasOwn(reportInput, 'accountAddress') || !attestationData || !Number.isSafeInteger(attestationData.validUntil)) throw new Error('SCENARIO_REPORT_BINDING_INVALID')
        const report = { request: reportRequest, decision: assessed.evidence }
        const stored = object.storeScenarioAssessment(
          update.update_id,
          message.chat.id,
          confirmedScenario.scenario,
          JSON.stringify(report.request),
          JSON.stringify(report.decision),
          Number(attestationData.validUntil),
          Math.floor(Date.now() / 1000),
        )
        if (!stored) throw new Error('SCENARIO_REPORT_PERSISTENCE_FAILED')
        linkedScenarioReportRecordId = update.update_id
        reply = `${locale === 'zh'
          ? `报告 ID：${update.update_id}。如需把此报告绑定到下一次钱包授权，请在 /authorize JSON 中加入 "insightAssessmentRecordId": ${update.update_id}。`
          : `Report ID: ${update.update_id}. To bind this report to your next wallet authorization, include "insightAssessmentRecordId": ${update.update_id} in the /authorize JSON.`}\n${assessed.text}\n${locale === 'zh' ? '本报告中的市场数据是评估时的快照，不是实时报价。' : 'The market data in this report is a snapshot at the assessment time, not a live quote.'}`
        evidenceDocument = { recordId: update.update_id, value: report }
        successfulPolymarketAssessment = true
        expandableAssessmentResult = true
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
                : (locale === 'zh' ? `无法生成或验证可信评估（${code}）。系统已确认本次没有扣费或已完成冲正；请稍后重试。` : `A trusted assessment could not be produced or verified (${code}). The system confirmed that no charge remains for this attempt; please retry later.`))
          : (locale === 'zh' ? `无法生成或验证可信评估（${code}），系统暂时无法确认冲正。请先用 /account 查看余额，再联系支持；不要重复提交。` : `A trusted assessment could not be produced or verified (${code}), and the system could not confirm the reversal. Check /account and contact support before retrying.`)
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
          const quoteRetrievedAt = new Date().toISOString()
          if (!selectedSide) {
            const token = Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('')
            const now = Math.floor(Date.now() / 1_000)
            await object.createKalshiMarketSelection(token, message.chat.id, quoteReference.ticker, quoteReference.title, now + 300, now)
            const yesBid = quoteReference.yesBid === null ? 'n/a' : String(Math.round(quoteReference.yesBid * 100)) + '¢'
            const yesAsk = quoteReference.yesAsk === null ? 'n/a' : String(Math.round(quoteReference.yesAsk * 100)) + '¢'
            const noBid = quoteReference.noBid === null ? 'n/a' : String(Math.round(quoteReference.noBid * 100)) + '¢'
            const noAsk = quoteReference.noAsk === null ? 'n/a' : String(Math.round(quoteReference.noAsk * 100)) + '¢'
            reply = locale === 'zh'
              ? `Kalshi 二元市场只读预览\n${safeField(quoteReference.title, 220)}\nTicker：${quoteReference.ticker}\nYES 买/卖：${yesBid} / ${yesAsk} · NO 买/卖：${noBid} / ${noAsk}\n预览读取时间（UTC）：${quoteRetrievedAt}\n\n请选择要评估的市场一侧。报价和费用确认前会再次核对；此预览不是评估结果。`
              : `Kalshi binary market read-only preview\n${safeField(quoteReference.title, 220)}\nTicker: ${quoteReference.ticker}\nYES bid/ask: ${yesBid} / ${yesAsk} · NO bid/ask: ${noBid} / ${noAsk}\nPreview retrieved (UTC): ${quoteRetrievedAt}\n\nChoose a side. The quote and cost will be checked again before confirmation; this preview is not an assessment.`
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
              const quote = await issueKalshiQuote(object, message.chat.id, quoteReference, selectedSide, cost, account.linked, available, locale, quoteRetrievedAt)
              reply = quote.text
              replyMarkup = quote.keyboard
            } else if (confirmedKalshi.ticker !== quoteReference.ticker || confirmedKalshi.cost !== cost) {
              const quote = await issueKalshiQuote(object, message.chat.id, quoteReference, selectedSide, cost, account.linked, available, locale, quoteRetrievedAt)
              reply = locale === 'zh' ? '市场或评估费用已变化，旧确认已作废。请核对新报价：\n\n' + quote.text : 'The market or assessment price changed; the old confirmation is void. Review this updated quote:\n\n' + quote.text
              replyMarkup = quote.keyboard
            } else if (exceedsOnePriceTick(confirmedKalshi.referencePrice, quoteReference.chosenSidePrice, Math.min(confirmedKalshi.tickSize, quoteReference.tickSize))) {
              const quote = await issueKalshiQuote(object, message.chat.id, quoteReference, selectedSide, cost, account.linked, available, locale, quoteRetrievedAt)
              reply = locale === 'zh' ? 'Kalshi 报价变化超过 1¢，旧确认已作废。请审核新报价：\n\n' + quote.text : 'The Kalshi quote moved by more than 1¢; the old confirmation is void. Review the new quote:\n\n' + quote.text
              replyMarkup = quote.keyboard
            } else if (account.linked) {
              linkedAssessmentForRefund = { telegramUserId: message.chat.id, updateId: update.update_id }
              reply = await checkKalshiGuard(env, quoteReference.ticker, selectedSide, { telegramUserId: message.chat.id, updateId: update.update_id }, {
                price: confirmedKalshi.referencePrice, tickSize: confirmedKalshi.tickSize,
              }, locale)
              successfulPolymarketAssessment = true
              expandableAssessmentResult = true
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
                  expandableAssessmentResult = true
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
              ? `请核对你的参数：\n${inputSummary}\n\n确认进行 ${scenarioName} 只读评估？费用 ${cost} 积分；当前可用余额 ${account.balance! - account.frozen!}。仅在成功生成可信结果后扣费。点击确认后才读取最新数据；${accountReadRequested ? '确认后会在 Mini App 中再次请你输入公开地址，确认报价不保存地址；' : ''}${scenarioCommand.scenario === 'dex_swap' ? 'DEX 参数截止时间为确认后 10 分钟；这不是评估数据持续新鲜的承诺；' : accountReadRequested ? '本次确认 10 分钟后过期；' : '确认按钮 7 天后过期；'}机器人不会连接钱包、签名、创建授权或提交交易。`
              : `Review your inputs:\n${inputSummary}\n\nConfirm the ${scenarioName} read-only assessment? Cost: ${cost} credits; available: ${account.balance! - account.frozen!}. Credits are charged only after a trusted result is produced. Current data is fetched after confirmation; ${accountReadRequested ? 'after confirming, the Mini App asks you to enter the public address again; it is not saved in the quote. ' : ''}${scenarioCommand.scenario === 'dex_swap' ? 'DEX parameter deadline is 10 minutes after confirmation; this does not promise that assessment data stay fresh. ' : accountReadRequested ? 'This confirmation expires in 10 minutes. ' : 'This button expires in 7 days. '}The bot will not connect to a wallet, sign, authorize, or submit transactions.`
            replyMarkup = { inline_keyboard: [[{ text: locale === 'zh' ? '确认并评估' : 'Confirm assessment', callback_data: `scenario-confirm:${token}` }], [{ text: locale === 'zh' ? '取消' : 'Cancel', callback_data: 'menu:cancel' }]] }
          }
        } catch { reply = locale === 'zh' ? '账户、价格或余额暂时无法核验；没有评估，请稍后重试。' : 'Account, price, or balance could not be verified. No assessment was requested; retry later.' }
      }
      if (!replyMarkup) replyMarkup = localizedMenu(locale, env)
    } else if (command.command === 'check' && validMarketLookup && requestedSlug) {
      try {
        let choice: Awaited<ReturnType<typeof fetchPolymarketMarketChoice>> | null = null
        let eventChoice: PolymarketEventChoice | null = null
        let previewRetrievedAt: string | null = null
        if (requestedReference?.kind === 'event') {
          eventChoice = await fetchPolymarketEventChoice(requestedSlug)
          previewRetrievedAt = new Date().toISOString()
        } else {
          try {
            choice = await fetchPolymarketMarketChoice(requestedSlug)
            previewRetrievedAt = new Date().toISOString()
          } catch (error) {
            if (!requestedReference?.allowEventFallback || safeOperationalErrorCode(error) !== 'POLYMARKET_MARKET_UNAVAILABLE') throw error
            eventChoice = await fetchPolymarketEventChoice(requestedSlug)
            previewRetrievedAt = new Date().toISOString()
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
            ? `Polymarket event 只读预览\n${safeField(eventChoice.title, 220)}\n${eventChoice.markets.length} 个开放子市场。预览读取时间（UTC）：${previewRetrievedAt ?? '未提供'}。请选择具体市场，再选 Yes 或 No；确认前会展示报价和费用，确认后重新读取最新评估数据。不会合并各子市场概率。`
            : `Polymarket event read-only preview\n${safeField(eventChoice.title, 220)}\n${eventChoice.markets.length} open markets. Preview retrieved (UTC): ${previewRetrievedAt ?? 'not provided'}. Choose a specific market, then Yes or No. The quote and cost appear before confirmation; fresh assessment data are fetched after confirmation. Probabilities across markets are not combined.`
          replyMarkup = eventMarketSelectionKeyboard(token, 0, Math.ceil(eventChoice.markets.length / 8), eventChoice.markets.slice(0, 8), locale)
        } else if (choice) {
          const token = Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('')
          const now = Math.floor(Date.now() / 1_000)
          object.createMarketSelection(token, message.chat.id, choice.id, choice.slug, choice.question, choice.outcomes, now + 300, now)
          const title = safeField(choice.question, 240)
          reply = locale === 'zh'
            ? `Polymarket 市场信息预览\n${title}\n市场 ID：${choice.id}\n元数据读取时间（UTC）：${previewRetrievedAt ?? '未提供'}。\n\n选择要评估的结果。下一步展示报价、费用和余额；确认后重新读取评估数据。`
            : `Polymarket market metadata preview\n${title}\nMarket ID: ${choice.id}\nMetadata retrieved (UTC): ${previewRetrievedAt ?? 'not provided'}.\n\nChoose an outcome to assess. The next step shows the quote, cost, and balance; fresh assessment data are read after confirmation.`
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
    } else if (command.command === 'authorize') {
      if (message.from?.id !== message.chat.id) {
        await sendTelegramMessage(env, message.chat.id, locale === 'zh' ? '请在你本人和 Bot 的私聊中创建动作请求。' : 'Create action requests in your own private chat with the bot.')
        return new Response('ok')
      }
      if (!command.args.trim()) {
        reply = locale === 'zh'
          ? '用法：/authorize {"transaction":{"chainId":8453,"from":"0x…","to":"0x…","nonce":"0","value":"0","data":"0x…"},"constraints":{"minConfirmations":12},"insightAssessmentRecordId":123456}\ninsightAssessmentRecordId 可选：填入本 Bot 最近一次可信 Insight 场景报告的 ID，可将签名报告摘要绑定到钱包授权。默认授权 1 小时后过期。钱包授权与交易提交都必须由你本人明确确认。'
          : 'Usage: /authorize {"transaction":{"chainId":8453,"from":"0x…","to":"0x…","nonce":"0","value":"0","data":"0x…"},"constraints":{"minConfirmations":12},"insightAssessmentRecordId":123456}\ninsightAssessmentRecordId is optional: use the ID of your latest trusted Insight scenario report to bind its signed report summary to the wallet authorization. Authorization expires in one hour by default. You must explicitly confirm both wallet authorization and transaction submission.'
        await sendTelegramMessage(env, message.chat.id, reply)
        return new Response('ok')
      }
      let supplied: unknown
      try { supplied = JSON.parse(command.args) as unknown } catch {
        await sendTelegramMessage(env, message.chat.id, locale === 'zh' ? '请求未创建：请在 /authorize 后发送有效 JSON。没有签署授权或提交交易。' : 'Request not created: send valid JSON after /authorize. No authorization was signed or transaction submitted.')
        return new Response('ok')
      }
      if (!isRecord(supplied) || Object.keys(supplied).some((key) => !['transaction', 'asset', 'amount', 'expiresAt', 'constraints', 'contextCommitments', 'insightAssessmentRecordId'].includes(key)) || !isRecord(supplied.transaction)) {
        await sendTelegramMessage(env, message.chat.id, locale === 'zh' ? '请求未创建：JSON 必须只包含 transaction，以及可选的 asset、amount、expiresAt、constraints、contextCommitments、insightAssessmentRecordId。没有签署授权或提交交易。' : 'Request not created: the JSON must contain transaction and may contain asset, amount, expiresAt, constraints, contextCommitments or insightAssessmentRecordId. No authorization was signed or transaction submitted.')
        return new Response('ok')
      }
      const now = Math.floor(Date.now() / 1000)
      const reportId = supplied.insightAssessmentRecordId
      if (reportId !== undefined && (!Number.isSafeInteger(reportId) || Number(reportId) <= 0)) {
        await sendTelegramMessage(env, message.chat.id, locale === 'zh'
          ? '动作请求未创建：insightAssessmentRecordId 必须是正整数报告 ID。没有签署授权或提交交易。'
          : 'Action request not created: insightAssessmentRecordId must be a positive report ID. No authorization was signed or transaction submitted.')
        return new Response('ok')
      }
      const storedAssessment = reportId === undefined
        ? null
        : object.getScenarioAssessment(Number(reportId), message.chat.id, now)
      if (reportId !== undefined && !storedAssessment) {
        await sendTelegramMessage(env, message.chat.id, locale === 'zh'
          ? '动作请求未创建：该 Insight 报告不存在、属于其他 Telegram 用户或已过有效期。没有签署授权或提交交易。'
          : 'Action request not created: that Insight report is missing, belongs to another Telegram user, or has expired. No authorization was signed or transaction submitted.')
        return new Response('ok')
      }
      const { insightAssessmentRecordId: _insightAssessmentRecordId, ...suppliedAction } = supplied
      const requestId = `tg-${message.chat.id}-${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`
      const intentId = `tg-${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}`
      const payload = {
        ...suppliedAction,
        requestId,
        telegramUserId: message.chat.id,
        intentId,
        asset: typeof supplied.asset === 'string' ? supplied.asset : `eip155:${String(supplied.transaction.chainId)}/native`,
        amount: typeof supplied.amount === 'string' ? supplied.amount : '0',
        expiresAt: supplied.expiresAt ?? now + 3_600,
        constraints: supplied.constraints ?? { minConfirmations: 12 },
        contextCommitments: supplied.contextCommitments ?? [],
        ...(storedAssessment ? {
          insightAssessment: {
            request: JSON.parse(storedAssessment.requestJson) as unknown,
            decision: JSON.parse(storedAssessment.decisionJson) as unknown,
          },
        } : {}),
      }
      const response = await createTelegramUserActionRequest(payload, message.chat.id, env)
      let responseBody: unknown
      try { responseBody = await response.json() as unknown } catch { responseBody = null }
      if (!response.ok) {
        const code = isRecord(responseBody) && typeof responseBody.error === 'string' ? responseBody.error : `request_failed_${response.status}`
        await sendTelegramMessage(env, message.chat.id, locale === 'zh'
          ? `动作请求未创建（${code}）。请检查请求参数或联系部署方；没有签署授权或提交交易。`
          : `Action request not created (${code}). Check the request fields or contact the deployment operator; no authorization was signed or transaction submitted.`)
        return new Response('ok')
      }
      await sendTelegramMessage(env, message.chat.id, locale === 'zh'
        ? '动作请求已创建。请查看刚发送的独立审查消息，在 PriorSeal Web 核对完整范围。Bot 不会签署或提交交易。'
        : 'Action request created. Review the separate message just sent and inspect the full scope in PriorSeal Web. The bot will not sign or submit a transaction.')
      return new Response('ok')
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
          ? '这是一个入口，对应两套可独立使用的产品体系，并支持一条可选组合流程。Insight Pre-Trade 在行动前只读检查决策依据；PriorSeal Verify Action 关联一笔具体操作的用户授权与执行后凭证。两者组合时，Insight 报告只是可选附件，不会自动授权交易。使用 /menu 查看检查风险场景；市场评估会先展示报价和费用，等你确认后才读取最新评估数据。优先从已集成的 Agent 发起行动核验；只有熟悉完整交易范围时，才用 /authorize <交易 JSON> 直接创建请求。收到审查消息后，在 PriorSeal Web 核对范围，再由你自己的 EIP-1193 钱包签署一次性授权并单独确认提交同一笔交易。Bot 不持有密钥、不签名或广播；它观察执行并核验回执。/account 查看余额，/usage 查看记录，/link 或 /unlink 管理 Insight 账户，/privacy 查看留存说明，/cancel 取消待处理请求。'
          : 'One Telegram entry serves two independent product systems and an optional combined flow. Insight Pre-Trade checks decision evidence before an action; PriorSeal Verify Action binds one specific action to the user’s authorization and post-execution evidence. An Insight report may be attached, but never authorizes a transaction. Use /menu for read-only assessment scenes; market assessments show the quote and cost and wait for your confirmation before fetching fresh assessment data. Start action verification from an integrated Agent when available. Use /authorize <transaction JSON> only if you already know the exact transaction scope. Review it in PriorSeal Web, sign a one-time authorization in your own EIP-1193 wallet, then separately confirm the same transaction. The bot never holds keys, signs, or broadcasts; it observes execution and verifies the receipt. /account shows credits; /usage shows assessments; /link and /unlink manage the Insight account; /privacy explains retention; /cancel cancels pending requests.'
        replyMarkup = localizedMenu(locale, env)
      } else {
        const cost = linkedAccount?.assessmentCostCredits
        const paymentCopy = linkedAccount?.linked
          ? (typeof cost === 'number' && cost > 0 ? (locale === 'zh' ? `每次成功评估 ${cost} Insight 积分。评估前会显示报价和可用余额，并要求你再次确认。` : `Each successful assessment costs ${cost} Insight credits. You will review the quote and available balance, then confirm before it runs.`) : (locale === 'zh' ? '暂时无法读取价格；价格恢复后才能评估。' : 'Pricing is temporarily unavailable; assessments stay disabled until it can be verified.'))
          : linkedAccount && !linkedAccount.linked
            ? (locale === 'zh' ? `可体验一次试点赞助评估；每个账户一次，试点每月上限 ${SPONSORED_TRIAL_MONTHLY_CREDIT_CAP} 积分。` : `You can try one sponsored pilot assessment per Telegram account, within a global monthly ceiling of ${SPONSORED_TRIAL_MONTHLY_CREDIT_CAP} credits.`)
            : (locale === 'zh' ? '暂时无法确认账户状态和评估价格，评估功能暂不可用；请稍后重试。' : 'Account status and assessment pricing are temporarily unavailable. Assessments stay disabled; please retry later.')
        reply = locale === 'zh'
          ? `这里有两套可独立使用的产品体系，以及一条可选组合流程。\nInsight Pre-Trade：在行动前只读检查决策依据；下方 Polymarket、Kalshi、借贷、永续和 DEX 入口属于此产品。\nPriorSeal Verify Action：把一笔具体操作的用户授权与执行后证据关联起来；只有集成和配置可用时，才显示行动入口。用户在 PriorSeal Web 审查，并在自己的钱包签名和确认交易。\n组合使用：可把 Insight 签名报告附加到 PriorSeal 行动请求；两个产品分别验证各自的证据，Insight 结果不会自动批准交易。\nPolymarket：发送开放 event/market 链接，查看市场状态、场所报价和证据边界；Kalshi：发送市场链接或用 /kalshi <ticker>，选择 YES/NO 后查看报价和 API 结算声明边界。两者先显示费用并要求确认，不预测结果。\n借贷：填写支持协议的假设仓位，可选在确认后临时读取 Aave、Compound 或 Morpho 公开仓位。永续：选择已接入场所和市场；Hyperliquid、Aster 可选临时读取公开账户状态。DEX：查看已审核路线的报价，并绑定输入数量和最大滑点参数；不绑定收款地址或构造交易。\n市场/路由预览会标注读取时间；评估数据在确认后重新获取。只读评估不预测结果或推荐交易。Bot 不保管密钥、不代签或广播，只观察交易并核验回执。`
          : `Two independent product systems share this Telegram entry, with one optional combined flow.\nInsight Pre-Trade: read-only checks of decision evidence before an action; the Polymarket, Kalshi, lending, perps, and DEX assessment entries below belong to this product.\nPriorSeal Verify Action: binds a user’s authorization for one specific action to post-execution evidence. The action entry appears only when its integration and configuration are ready. The user reviews the action in PriorSeal Web and signs and confirms it in their own wallet.\nCombined flow: attach a signed Insight report to a PriorSeal action request when useful. Each product verifies its own evidence; an Insight result never approves a transaction.\nPolymarket: send an open event/market link to review market state, venue quotes, and evidence limits. Kalshi: send a market link or use /kalshi <ticker>, then choose YES/NO to review venue quotes and API-declared settlement limits. Both show the cost and require confirmation; neither forecasts outcomes.\nLending: enter a what-if position for a supported protocol; optionally read a public Aave, Compound, or Morpho position once after confirmation. Perps: choose a connected venue and market; Hyperliquid and Aster optionally support a one-time public account-state read. DEX: review a quoted route bound to input amount and maximum slippage; no recipient or wallet call is included.\nMarket/route previews are timestamped; assessment data are fetched again after confirmation. Read-only assessments do not forecast outcomes or recommend trades. The bot does not hold keys, sign, or broadcast; it observes execution and verifies receipts.`
        replyMarkup = localizedMenu(locale, env)
      }
    } else if (command.command === 'privacy') {
      reply = locale === 'zh'
          ? '隐私说明：https://www.oracleinsight.xyz/privacy\n只读评估的市场/路线预览可能在确认前读取并标注时间；评估数据在确认后重新获取。Bot 不连接钱包、不接收私钥、助记词或交易所密钥。未附加到动作的可信签名场景报告会在签名有效期结束时删除（最长 30 天），且仅原 Telegram 用户可引用。附加到已接受动作后，签名报告副本将单独保留至请求授权到期后 30 天，以支持延迟最终性验证和生成证据护照。未接受动作的完整交易范围会在未使用的审查链接到期时清除；授权接受后，交易范围在授权到期时清除。请求状态和回执元数据最多保留至授权到期后 30 天。/cancel 或 /unlink 会清除待处理请求，但不会删除已接受的授权或已完成账单。已发送到 Telegram 的回执文件及 PriorSeal 保存的签名回执各自遵循对应服务的保留策略。已验证 BLS 来源证据最多保存 30 天；完整处理方、留存与删除边界见隐私政策。'
          : 'Privacy: https://www.oracleinsight.xyz/privacy\nRead-only market and route previews may be fetched before confirmation and are timestamped; assessment data are fetched again after confirmation. The bot never connects to a wallet or collects private keys, seed phrases, or exchange credentials. Un-attached trusted signed scenario reports are deleted at signed expiry (at most 30 days), and only the same Telegram user can reference them. Once attached to an accepted action, a separate signed-report copy is retained until 30 days after the requested authorization expires to support delayed finality verification and evidence passport delivery. For an unaccepted action, the full transaction scope is cleared when its unused review link expires; after authorization is accepted, the transaction scope is cleared when the authorization expires. Action status and receipt metadata are retained until 30 days after authorization expiry. /cancel and /unlink clear pending requests but do not erase accepted authorizations or completed billing records. Receipt files delivered to Telegram and signed receipts stored by PriorSeal follow those services’ own retention policies. Verified BLS source evidence is kept for up to 30 days. The privacy policy describes processors, retention, and deletion limits.'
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
        let pendingStateCleared = false
        try {
          await object.clearPendingAssessmentState(message.chat.id)
          pendingStateCleared = true
        } catch (error) {
          console.error(JSON.stringify({ event: 'telegram_pending_state_cleanup_failed', code: safeOperationalErrorCode(error) }))
        }
        if (!pendingStateCleared) {
          reply = unlinked
            ? (locale === 'zh' ? 'Insight 账户绑定已解除，但待处理评估状态清理未能确认。请勿使用旧确认按钮；联系支持后再继续。' : 'Your Insight account was unlinked, but cleanup of pending assessment state could not be confirmed. Do not use old confirmation buttons; contact support before continuing.')
            : (locale === 'zh' ? '未找到 Insight 账户绑定，但待处理评估状态清理未能确认。请勿使用旧确认按钮；联系支持后再继续。' : 'No Insight account link was found, but pending assessment cleanup could not be confirmed. Do not use old confirmation buttons; contact support before continuing.')
        } else if (unlinked) {
          reply = locale === 'zh'
            ? 'Telegram 与 Insight 账户已解绑，所有待处理的市场、场景和来源证据确认均已清除。已完成的用量/账单和已保存证据不会由解绑删除；请使用 /privacy 查看保留与删除说明。'
            : 'Telegram is unlinked from Insight, and all pending market, scenario, and source-evidence confirmations were cleared. Unlinking does not delete completed usage/billing records or saved evidence; use /privacy for retention and deletion details.'
        } else {
          reply = locale === 'zh'
            ? '此 Telegram 聊天没有绑定 Insight 账户；所有待处理的评估确认已清除。'
            : 'No Insight account was linked to this Telegram chat; all pending assessment confirmations were cleared.'
        }
      } catch {
        reply = locale === 'zh' ? '暂时无法解除绑定，没有确认账户变更。请稍后重试；不要使用旧确认按钮。' : 'Could not confirm the unlink operation. Please retry later and do not use old confirmation buttons.'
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
            expandableAssessmentResult = true
          } catch (error) {
            const reason = error instanceof Error ? error.message : 'UNKNOWN'
            const failureCode = safeOperationalErrorCode(reason)
            const duplicateUpdate = failureCode === 'INSIGHT_HTTP_409' || failureCode === 'TELEGRAM_UPDATE_ALREADY_CHARGED'
            console.error(JSON.stringify({ event: 'telegram_linked_polymarket_assessment_failed', code: failureCode }))
            let refundConfirmed = false
            if (duplicateUpdate) {
              linkedAssessmentForRefund = null
            } else {
              try {
                await refundUndeliveredAssessment(env, message.chat.id, update.update_id)
                refundConfirmed = true
                linkedAssessmentForRefund = null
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
              : !refundConfirmed
                ? (locale === 'zh' ? `评估失败（${failureCode}），当前无法确认扣费冲正。请先用 /account 查看余额并联系支持；不要重新提交。` : `Assessment failed (${failureCode}) and the charge reversal is unconfirmed. Check /account and contact support before retrying; do not resubmit.`)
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
            expandableAssessmentResult = true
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
    const assessmentPresentation = expandableAssessmentResult && reply !== null
      ? assessmentResultPresentation(reply, locale)
      : null
    let delivered: boolean
    if (evidenceDocument) {
      const reportDelivered = await sendTelegramEvidenceRecord(env, message.chat.id, assessmentPresentation?.caption ?? reply ?? '', evidenceDocument.recordId, evidenceDocument.value)
      if (!reportDelivered) {
        if (linkedScenarioReportRecordId !== null)
          object.deleteScenarioAssessment(linkedScenarioReportRecordId, message.chat.id)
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
    } else delivered = await sendTelegramMessage(env, message.chat.id,
      assessmentPresentation?.expandableText ?? reply ?? (locale === 'zh' ? '请求未完成，没有交付评估结果；请从 /menu 重新开始。' : 'The request did not complete and no assessment result was delivered. Restart from /menu.'),
      replyMarkup,
      assessmentPresentation?.hasDetails ? 'HTML' : undefined)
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
