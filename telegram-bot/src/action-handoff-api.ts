import { hashJson } from '../../src/domain/hashing.mjs'
import {
  ActionHandoffError,
  hasTelegramActionFeeCommitment,
  parseTelegramActionChainAllowlist,
  parseTelegramActionRequest,
  parseTelegramActionServiceFeeQuote,
  telegramActionFeeCommitment,
  validateAcceptedAuthorization,
  validatePinnedPriorSealReceipt,
  validateSubmittedAuthorization,
  type PinnedPriorSealKey,
  type TelegramActionRequest,
  type TelegramActionServiceFeeQuote,
} from './action-handoff.ts'

const MAX_ACTION_BODY_BYTES = 512 * 1024
const MAX_PRIORSEAL_RESPONSE_BYTES = 2 * 1024 * 1024
const PORTAL_PATH = '/app/actions/exact-call'
const VERIFY_PATH = '/app/verify'

type ActionEnv = Cloudflare.Env & {
  TELEGRAM_BOT_TOKEN?: string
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
}

type HandoffState = Pick<
  ReturnType<ActionEnv['STATE']['getByName']>,
  | 'createActionHandoff'
  | 'getActionHandoffByToken'
  | 'getActionHandoffByRequestId'
  | 'setActionHandoffAuthorized'
  | 'cancelActionHandoff'
  | 'updateActionHandoffObservation'
  | 'markActionReceiptDelivered'
  | 'markActionRequestDelivered'
  | 'getLocale'
>

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function readBoundedText(request: Pick<Request, 'headers' | 'body'>, limit: number): Promise<string | null> {
  const length = Number(request.headers.get('content-length'))
  if (Number.isFinite(length) && length > limit) return null
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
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
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

async function secretMatches(expected: string, actual: string | null): Promise<boolean> {
  if (!expected || !actual) return false
  const digest = async (value: string) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
  const [left, right] = await Promise.all([digest(expected), digest(actual)])
  let difference = 0
  for (let i = 0; i < left.length; i++) difference |= left[i]! ^ right[i]!
  return difference === 0
}

function json(body: unknown, status = 200, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, private',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
  })
}

function secureOrigin(raw: string | undefined): string | null {
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
      return null
    return url.origin
  } catch {
    return null
  }
}

function priorSealOrigin(raw: string | undefined): string | null {
  const origin = secureOrigin(raw)
  if (!origin) return null
  const hostname = new URL(origin).hostname
  return hostname === 'priorseal.xyz' || hostname.endsWith('.priorseal.xyz') ? origin : null
}

function portalOrigin(env: ActionEnv): string | null {
  return priorSealOrigin(env.TELEGRAM_ACTION_PORTAL_ORIGIN?.trim() || 'https://priorseal.xyz')
}

function apiOrigin(env: ActionEnv): string | null {
  return priorSealOrigin(env.TELEGRAM_ACTION_PUBLIC_ORIGIN)
}

function priorSealBase(env: ActionEnv): URL | null {
  if (!env.PRIORSEAL_API_BASE_URL) return null
  try {
    const url = new URL(env.PRIORSEAL_API_BASE_URL)
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      !priorSealOrigin(url.origin)
    )
      return null
    return url
  } catch {
    return null
  }
}

function pinnedKey(env: ActionEnv): PinnedPriorSealKey | null {
  const issuer = env.PRIORSEAL_RECEIPT_ISSUER?.trim()
  const keyId = env.PRIORSEAL_RECEIPT_KEY_ID?.trim()
  const publicKeyPem = env.PRIORSEAL_RECEIPT_PUBLIC_KEY_PEM?.trim()
  if (
    !issuer ||
    issuer.length > 240 ||
    !keyId ||
    keyId.length > 128 ||
    !publicKeyPem ||
    publicKeyPem.length > 8_192 ||
    !publicKeyPem.includes('BEGIN PUBLIC KEY')
  )
    return null
  return { issuer, keyId, publicKeyPem }
}

function integrationAuthorized(request: Request, env: ActionEnv): Promise<boolean> {
  const supplied = request.headers.get('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1] ?? null
  return secretMatches(env.TELEGRAM_ACTION_INTEGRATION_SECRET ?? '', supplied)
}

function allowedTelegramUser(userId: number, raw: string | undefined): boolean {
  if (!Number.isSafeInteger(userId) || userId <= 0 || !raw?.trim()) return false
  const entries = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  if (!entries.length || entries.includes('*')) return false
  return entries.includes(String(userId))
}

function actionPath(request: Request): {
  kind: 'request' | 'status' | 'execution' | 'portal-read' | 'portal-accept' | 'portal-execution'
  id: string
} | null {
  const path = new URL(request.url).pathname
  let match = path.match(/^\/integration\/v1\/action-requests$/)
  if (match) return { kind: 'request', id: '' }
  match = path.match(/^\/integration\/v1\/action-requests\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/)
  if (match) return { kind: 'status', id: match[1]! }
  match = path.match(/^\/integration\/v1\/action-requests\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})\/execution$/)
  if (match) return { kind: 'execution', id: match[1]! }
  if (path === '/telegram/action-handoffs') return { kind: 'portal-read', id: '' }
  if (path === '/telegram/action-handoffs/authorization') return { kind: 'portal-accept', id: '' }
  match = path.match(/^\/telegram\/action-handoffs\/([^/]+)\/execution$/)
  if (match) {
    let id: string
    try {
      id = decodeURIComponent(match[1]!)
    } catch {
      return null
    }
    if (/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) return { kind: 'portal-execution', id }
  }
  return null
}

function portalHandoffToken(request: Request): string | null {
  const token = request.headers.get('X-Telegram-Action-Handoff')
  return token && /^[a-f0-9]{32}$/.test(token) ? token : null
}

function portalCors(request: Request, env: ActionEnv): Response | null {
  const allowedOrigin = portalOrigin(env)
  const origin = request.headers.get('Origin')
  if (!allowedOrigin || origin !== allowedOrigin) return json({ error: 'origin_not_allowed' }, 403)
  const headers = {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Idempotency-Key, X-Telegram-Action-Handoff',
    'Access-Control-Max-Age': '300',
    Vary: 'Origin',
  }
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  return null
}

function formatActionRequest(
  request: TelegramActionRequest & {
    serviceFee: TelegramActionServiceFeeQuote
  },
  locale: 'en' | 'zh',
): string {
  const transaction = request.transaction
  const bytes = (transaction.data.length - 2) / 2
  const amountLine =
    locale === 'zh'
      ? `说明性资产 / 数量：${request.asset} / ${request.amount}`
      : `Descriptive asset / amount: ${request.asset} / ${request.amount}`
  const contextLine = request.contextCommitments.length
    ? locale === 'zh'
      ? `上下文摘要：${request.contextCommitments.map((entry) => `${entry.namespace} ${entry.digest}`).join('; ')}`
      : `Context commitments: ${request.contextCommitments.map((entry) => `${entry.namespace} ${entry.digest}`).join('; ')}`
    : ''
  const feeLines =
    locale === 'zh'
      ? [
          `PriorSeal 服务费：$${request.serviceFee.totalUsd} USD（授权接受 ${request.serviceFee.components.find((entry) => entry.routeId === 'authorization-acceptance')?.priceUsd ?? '—'} + 执行观察 ${request.serviceFee.components.find((entry) => entry.routeId === 'execution-observation')?.priceUsd ?? '—'}），由集成方 Agent Credits 账户支付。`,
          '钱包网络 Gas 费另计，由你在钱包中支付；此 Telegram Bot 不接受 x402 付款。',
        ]
      : [
          `PriorSeal service fee: $${request.serviceFee.totalUsd} USD (authorization acceptance ${request.serviceFee.components.find((entry) => entry.routeId === 'authorization-acceptance')?.priceUsd ?? '—'} + execution observation ${request.serviceFee.components.find((entry) => entry.routeId === 'execution-observation')?.priceUsd ?? '—'}), paid from the integrator's Agent Credits account.`,
          'Wallet network gas is separate and paid by you; this Telegram bot does not accept x402 payments.',
        ]
  return [
    locale === 'zh' ? 'PriorSeal 单次授权请求' : 'PriorSeal one-time authorization request',
    `${locale === 'zh' ? '链' : 'Chain'}: ${transaction.chainId}`,
    `${locale === 'zh' ? '执行地址' : 'Executor'}: ${transaction.from}`,
    `${locale === 'zh' ? '目标' : 'Target'}: ${transaction.to}`,
    `${locale === 'zh' ? 'Nonce / 原生币 value' : 'Nonce / native value'}: ${transaction.nonce} / ${transaction.value}`,
    `${locale === 'zh' ? 'Calldata 长度' : 'Calldata bytes'}: ${bytes}`,
    amountLine,
    `${locale === 'zh' ? '至少确认数' : 'Minimum confirmations'}: ${request.constraints.minConfirmations}`,
    `${locale === 'zh' ? '授权截止 (UTC)' : 'Authorization expiry (UTC)'}: ${new Date(request.expiresAt * 1000).toISOString()}`,
    ...feeLines,
    ...(contextLine ? [contextLine] : []),
    locale === 'zh'
      ? '点击打开 PriorSeal Web 检查完整签名范围。只有你在钱包中确认后才会签署；Bot 不持有密钥，也不提交交易。'
      : 'Open PriorSeal Web to inspect the full signed scope. Nothing is signed until you confirm in your wallet. The bot never holds keys or submits transactions.',
  ].join('\n')
}

async function storeAndDeliverActionRequest(
  action: TelegramActionRequest & { serviceFee: TelegramActionServiceFeeQuote },
  env: ActionEnv,
): Promise<Response> {
  const state = stateFor(env, action.telegramUserId)
  const now = Math.floor(Date.now() / 1000)
  const linkExpiresAt = Math.min(action.expiresAt, now + 10 * 60)
  const tokenBytes = crypto.getRandomValues(new Uint8Array(16))
  const token = [...tokenBytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  const requestHash = await hashJson(action)
  let stored: Awaited<ReturnType<HandoffState['createActionHandoff']>>
  try {
    stored = await state.createActionHandoff({
      requestId: action.requestId,
      telegramUserId: action.telegramUserId,
      chainId: action.transaction.chainId,
      token,
      requestJson: JSON.stringify(action),
      requestHash,
      intentHash: action.expectedIntentHash,
      expiresAt: action.expiresAt,
      linkExpiresAt,
      now,
    })
  } catch {
    return integrationResponse({ error: 'action_request_persistence_failed' }, 503)
  }
  if (stored.kind === 'conflict') return integrationResponse({ error: 'request_id_conflict' }, 409)
  if (stored.kind === 'rate_limited') return integrationResponse({ error: 'user_action_rate_limited' }, 429)
  if (!stored.token)
    return integrationResponse(
      {
        requestId: action.requestId,
        status: stored.status ?? 'EXPIRED',
        intentHash: action.expectedIntentHash,
        expiresAt: action.expiresAt,
      },
      200,
    )
  const latest = await state.getActionHandoffByRequestId(action.requestId)
  if (!latest?.notificationDelivered) {
    const api = apiOrigin(env)!
    const portalUrl = new URL(PORTAL_PATH, portalOrigin(env)!)
    portalUrl.hash = new URLSearchParams({
      telegram_handoff: stored.token,
      telegram_api: api,
      telegram_user_id: String(action.telegramUserId),
    }).toString()
    const locale = await state.getLocale(action.telegramUserId)
    const sent = await telegramJson(env, 'sendMessage', {
      chat_id: action.telegramUserId,
      text: formatActionRequest(action, locale),
      disable_web_page_preview: true,
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: locale === 'zh' ? '在 PriorSeal Web 审查并授权' : 'Review & authorize in PriorSeal Web',
              url: portalUrl.toString(),
            },
          ],
          [
            {
              text: locale === 'zh' ? '取消授权请求' : 'Cancel request',
              callback_data: `action-cancel:${stored.token}`,
            },
          ],
        ],
      },
    })
    if (!sent)
      return integrationResponse(
        {
          error: 'telegram_delivery_failed',
          requestId: action.requestId,
          status: 'PENDING',
        },
        502,
      )
    await state.markActionRequestDelivered(action.requestId, Math.floor(Date.now() / 1000))
  }
  return integrationResponse(
    {
      requestId: action.requestId,
      status: 'PENDING',
      intentHash: action.expectedIntentHash,
      expiresAt: action.expiresAt,
      reviewUrl: new URL(PORTAL_PATH, portalOrigin(env)!).toString(),
    },
    stored.kind === 'created' ? 201 : 200,
  )
}

export async function createTelegramUserActionRequest(
  value: unknown,
  telegramUserId: number,
  envValue: Cloudflare.Env,
): Promise<Response> {
  const env = envValue as ActionEnv
  if (!configuredPortalEnv(env)) return integrationResponse({ error: 'action_handoff_not_configured' }, 503)
  if (!allowedTelegramUser(telegramUserId, env.ALLOWED_CHAT_IDS))
    return integrationResponse({ error: 'user_not_allowed' }, 403)
  const allowedChainIds = parseTelegramActionChainAllowlist(env.TELEGRAM_ACTION_ALLOWED_CHAIN_IDS)
  if (!allowedChainIds) return integrationResponse({ error: 'action_chain_allowlist_not_configured' }, 503)
  if (!isRecord(value)) return integrationResponse({ error: 'invalid_action_request' }, 400)
  let action: TelegramActionRequest
  try {
    action = await parseTelegramActionRequest({ ...value, telegramUserId }, Math.floor(Date.now() / 1000))
  } catch (error) {
    return integrationResponse(
      {
        error: error instanceof ActionHandoffError ? error.code : 'invalid_action_request',
      },
      400,
    )
  }
  if (!allowedChainIds.includes(action.transaction.chainId))
    return integrationResponse({ error: 'action_chain_not_enabled' }, 422)
  if (action.contextCommitments.length >= 16)
    return integrationResponse({ error: 'action_context_limit_reserved_for_service_fee' }, 400)
  let serviceFee: TelegramActionServiceFeeQuote
  try {
    serviceFee = await resolveActionServiceFee(env)
  } catch (error) {
    const code = error instanceof ActionHandoffError ? error.code : 'ACTION_SERVICE_PREFLIGHT_FAILED'
    const status = code === 'AGENT_CREDITS_INSUFFICIENT' ? 402 : 503
    return integrationResponse({ error: code.toLowerCase() }, status)
  }
  const commitment = await telegramActionFeeCommitment(serviceFee)
  let pricedAction: TelegramActionRequest
  try {
    pricedAction = await parseTelegramActionRequest(
      {
        ...value,
        telegramUserId,
        contextCommitments: [...action.contextCommitments, commitment],
      },
      Math.floor(Date.now() / 1000),
      { allowServiceFeeCommitment: true },
    )
  } catch {
    return integrationResponse({ error: 'action_service_fee_binding_failed' }, 503)
  }
  return storeAndDeliverActionRequest({ ...pricedAction, serviceFee }, env)
}

async function telegramJson(
  env: ActionEnv,
  method: string,
  fields: Record<string, unknown>,
  document?: { bytes: Uint8Array; filename: string },
): Promise<boolean> {
  if (!env.TELEGRAM_BOT_TOKEN) return false
  try {
    const form = new FormData()
    for (const [key, value] of Object.entries(fields))
      form.set(key, typeof value === 'string' ? value : JSON.stringify(value))
    if (document) {
      const buffer = new ArrayBuffer(document.bytes.byteLength)
      new Uint8Array(buffer).set(document.bytes)
      form.set('document', new Blob([buffer], { type: 'application/json' }), document.filename)
    }
    const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: 'POST',
      ...(document
        ? { body: form }
        : {
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(fields),
          }),
      signal: AbortSignal.timeout(10_000),
    })
    const text = await readBoundedText(response, 8 * 1024)
    if (!response.ok || text === null) return false
    const result: unknown = JSON.parse(text)
    return isRecord(result) && result.ok === true
  } catch {
    return false
  }
}

function configuredActionEnv(env: ActionEnv): boolean {
  return Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_ACTION_INTEGRATION_SECRET && configuredPortalEnv(env))
}

function configuredPortalEnv(env: ActionEnv): boolean {
  return Boolean(env.TELEGRAM_BOT_TOKEN && apiOrigin(env) && portalOrigin(env) && priorSealBase(env) && pinnedKey(env))
}

function withPortalCors(response: Response, origin: string): Response {
  const headers = new Headers(response.headers)
  headers.set('Access-Control-Allow-Origin', origin)
  headers.set('Vary', 'Origin')
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

async function priorSealFetch(
  env: ActionEnv,
  path: string,
  init: RequestInit = {},
  idempotencyKey?: string,
): Promise<unknown> {
  const base = priorSealBase(env)
  if (!base) throw new ActionHandoffError('PRIORSEAL_API_NOT_CONFIGURED')
  const url = new URL(path, base)
  if (url.origin !== base.origin) throw new ActionHandoffError('PRIORSEAL_API_ORIGIN_INVALID')
  const headers = new Headers(init.headers)
  headers.set('Accept', 'application/json')
  if (init.body) headers.set('Content-Type', 'application/json')
  if (env.PRIORSEAL_AGENT_API_KEY) headers.set('x-priorseal-agent-key', env.PRIORSEAL_AGENT_API_KEY)
  if (idempotencyKey) headers.set('idempotency-key', idempotencyKey)
  const response = await fetch(url, {
    ...init,
    headers,
    signal: init.signal ?? AbortSignal.timeout(20_000),
  })
  const text = await readBoundedText(response, MAX_PRIORSEAL_RESPONSE_BYTES)
  if (text === null) throw new ActionHandoffError('PRIORSEAL_RESPONSE_TOO_LARGE')
  let value: unknown
  try {
    value = text ? (JSON.parse(text) as unknown) : null
  } catch {
    throw new ActionHandoffError('PRIORSEAL_RESPONSE_INVALID')
  }
  if (!response.ok) throw new ActionHandoffError(`PRIORSEAL_HTTP_${response.status}`)
  return value
}

function sumUsd(values: string[]): string | null {
  if (!values.length || values.some((value) => !/^(?:0|[1-9][0-9]*)\.[0-9]{1,8}$/.test(value))) return null
  const scale = Math.max(...values.map((value) => value.split('.')[1]!.length))
  const units = values.reduce((sum, value) => {
    const [whole, fraction] = value.split('.') as [string, string]
    return sum + BigInt(`${whole}${fraction.padEnd(scale, '0')}`)
  }, 0n)
  return `${units / 10n ** BigInt(scale)}.${(units % 10n ** BigInt(scale)).toString().padStart(scale, '0')}`
}

async function resolveActionServiceFee(env: ActionEnv): Promise<TelegramActionServiceFeeQuote> {
  if (!env.PRIORSEAL_AGENT_API_KEY?.trim()) throw new ActionHandoffError('AGENT_CREDENTIAL_NOT_CONFIGURED')
  const capabilitiesValue = await priorSealFetch(env, '/v1/capabilities')
  const payments =
    isRecord(capabilitiesValue) && isRecord(capabilitiesValue.payments) ? capabilitiesValue.payments : null
  const agentCredits = payments && isRecord(payments.agentCredits) ? payments.agentCredits : null
  if (agentCredits?.configured !== true || !Array.isArray(agentCredits.products))
    throw new ActionHandoffError('ACTION_SERVICE_PRODUCT_UNAVAILABLE')
  const product = agentCredits.products.find((entry) => isRecord(entry) && entry.productId === 'verified_action')
  if (
    !isRecord(product) ||
    product.priceMechanism !== 'AGENT_CREDITS' ||
    !Array.isArray(product.components) ||
    !Array.isArray(product.included) ||
    !product.included.includes('first_portable_evidence_bundle')
  )
    throw new ActionHandoffError('ACTION_SERVICE_PRODUCT_UNAVAILABLE')
  const components = product.components.map((entry) => (isRecord(entry) ? entry : null))
  if (components.some((entry) => !entry) || components.length !== 2)
    throw new ActionHandoffError('ACTION_SERVICE_PRODUCT_INVALID')
  const byRoute = new Map(components.map((entry) => [entry!.routeId, entry!]))
  const acceptance = byRoute.get('authorization-acceptance')
  const observation = byRoute.get('execution-observation')
  if (
    !acceptance ||
    !observation ||
    acceptance.method !== 'POST' ||
    acceptance.path !== '/v1/authorizations' ||
    observation.method !== 'POST' ||
    observation.path !== '/v1/executions/observe' ||
    typeof acceptance.credits !== 'string' ||
    !/^[1-9][0-9]*$/.test(acceptance.credits) ||
    typeof acceptance.priceUsd !== 'string' ||
    typeof observation.credits !== 'string' ||
    !/^[1-9][0-9]*$/.test(observation.credits) ||
    typeof observation.priceUsd !== 'string'
  ) {
    throw new ActionHandoffError('ACTION_SERVICE_PRODUCT_INVALID')
  }
  const totalCredits = (BigInt(acceptance.credits) + BigInt(observation.credits)).toString()
  const totalUsd = sumUsd([acceptance.priceUsd, observation.priceUsd])
  if (!totalUsd || product.credits !== totalCredits || product.priceUsd !== totalUsd)
    throw new ActionHandoffError('ACTION_SERVICE_PRODUCT_INVALID')
  const serviceFee = parseTelegramActionServiceFeeQuote({
    schema: 'priorseal.telegram-action-service-fee.v1',
    productId: 'verified_action',
    totalCredits,
    totalUsd,
    components: [
      {
        routeId: 'authorization-acceptance',
        credits: acceptance.credits,
        priceUsd: acceptance.priceUsd,
      },
      {
        routeId: 'execution-observation',
        credits: observation.credits,
        priceUsd: observation.priceUsd,
      },
    ],
    paymentMethod: 'AGENT_CREDITS',
    payer: 'integrated_agent_account',
    gasPayer: 'user_wallet',
    includesFirstEvidenceBundle: true,
    x402Accepted: false,
  })
  if (!serviceFee) throw new ActionHandoffError('ACTION_SERVICE_PRODUCT_INVALID')
  let accountValue: unknown
  try {
    accountValue = await priorSealFetch(env, '/v1/agent-accounts/self')
  } catch (error) {
    if (error instanceof ActionHandoffError && error.code === 'PRIORSEAL_HTTP_401')
      throw new ActionHandoffError('AGENT_CREDENTIAL_INVALID')
    throw error
  }
  const account = isRecord(accountValue) && isRecord(accountValue.account) ? accountValue.account : null
  if (
    !account ||
    account.status !== 'active' ||
    typeof account.remainingCredits !== 'string' ||
    !/^(?:0|[1-9][0-9]*)$/.test(account.remainingCredits)
  ) {
    throw new ActionHandoffError('AGENT_CREDENTIAL_INVALID')
  }
  if (BigInt(account.remainingCredits) < BigInt(serviceFee.totalCredits))
    throw new ActionHandoffError('AGENT_CREDITS_INSUFFICIENT')
  return serviceFee
}

function integrationResponse(body: unknown, status = 200, origin?: string): Response {
  return json(body, status, origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {})
}

function stateFor(env: ActionEnv, userId: number): HandoffState {
  return env.STATE.getByName(String(userId))
}

function receiptSummary(
  receipt: unknown,
  verificationScope: string,
): { outcome: string; status: string; verificationScope: string } {
  const record = isRecord(receipt) ? receipt : {}
  const compliance = isRecord(record.compliance) ? record.compliance.status : null
  return {
    outcome: typeof record.outcome === 'string' ? record.outcome.slice(0, 40) : 'UNKNOWN',
    status: typeof compliance === 'string' ? compliance.slice(0, 40) : 'NOT_ASSESSABLE',
    verificationScope,
  }
}

async function deliverReceipt(
  env: ActionEnv,
  state: HandoffState,
  requestId: string,
  row: NonNullable<Awaited<ReturnType<HandoffState['getActionHandoffByRequestId']>>>,
  receiptValue: unknown,
): Promise<boolean> {
  const pinned = pinnedKey(env)
  if (!pinned || !row.authorizationId || !row.txHash || !row.chainId) return false
  let validated: Awaited<ReturnType<typeof validatePinnedPriorSealReceipt>>
  try {
    validated = await validatePinnedPriorSealReceipt(
      receiptValue,
      {
        authorizationId: row.authorizationId,
        intentHash: row.intentHash,
        txHash: row.txHash,
        chainId: row.chainId,
      },
      pinned,
    )
  } catch {
    return false
  }
  const receipt = receiptValue as Record<string, unknown>
  const serialized = JSON.stringify(receipt)
  const bytes = new TextEncoder().encode(serialized)
  if (bytes.byteLength > 1_000_000) return false
  const locale = await state.getLocale(row.telegramUserId)
  const summary = receiptSummary(receipt, validated.verification.verificationScope)
  const caption =
    locale === 'zh'
      ? `PriorSeal 收据已使用 Bot 固定的签发公钥在本地核验。\n结果：${summary.outcome} · 合规：${summary.status}\n核验范围：${summary.verificationScope}。签名核验不代表操作合规或成功；请在独立验证器复核附件。`
      : `PriorSeal receipt verified locally against the bot's pinned issuer key.\nOutcome: ${summary.outcome} · compliance: ${summary.status}\nVerification scope: ${summary.verificationScope}. Signature verification alone does not mean the action was compliant or successful; review the attachment in the independent verifier.`
  const delivered = await telegramJson(
    env,
    'sendDocument',
    {
      chat_id: row.telegramUserId,
      caption,
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: locale === 'zh' ? '在 PriorSeal 独立验证器中复核' : 'Review in PriorSeal verifier',
              url: new URL(VERIFY_PATH, portalOrigin(env)!).toString(),
            },
          ],
        ],
      },
    },
    { bytes, filename: `${validated.receiptId}.json` },
  )
  if (!delivered) return false
  await state.markActionReceiptDelivered(requestId, validated.receiptId, Math.floor(Date.now() / 1000))
  return true
}

async function handleExecution(request: Request, env: ActionEnv, requestId: string): Promise<Response> {
  const text = await readBoundedText(request, 8 * 1024)
  if (text === null) return integrationResponse({ error: 'payload_too_large' }, 413)
  let input: unknown
  try {
    input = text ? (JSON.parse(text) as unknown) : null
  } catch {
    return integrationResponse({ error: 'invalid_json' }, 400)
  }
  if (
    !isRecord(input) ||
    Object.keys(input).some((key) => !['telegramUserId', 'chainId', 'txHash'].includes(key)) ||
    !Number.isSafeInteger(input.telegramUserId) ||
    Number(input.telegramUserId) <= 0 ||
    !Number.isSafeInteger(input.chainId) ||
    Number(input.chainId) <= 0 ||
    typeof input.txHash !== 'string' ||
    !/^0x[0-9a-fA-F]{64}$/.test(input.txHash)
  )
    return integrationResponse({ error: 'invalid_execution' }, 400)
  const userId = Number(input.telegramUserId)
  if (!allowedTelegramUser(userId, env.ALLOWED_CHAT_IDS)) return integrationResponse({ error: 'user_not_allowed' }, 403)
  const state = stateFor(env, userId)
  const row = await state.getActionHandoffByRequestId(requestId)
  if (!row || row.telegramUserId !== userId) return integrationResponse({ error: 'action_request_not_found' }, 404)
  if (!row.authorizationId || !['AUTHORIZED', 'OBSERVING', 'RECEIPT_VERIFIED', 'FAILED'].includes(row.status))
    return integrationResponse({ error: 'authorization_not_accepted' }, 409)
  if (Number(input.chainId) !== row.chainId) return integrationResponse({ error: 'chain_mismatch' }, 409)
  if (row.txHash && row.txHash.toLowerCase() !== input.txHash.toLowerCase())
    return integrationResponse({ error: 'execution_already_bound' }, 409)
  if (!row.txHash && row.expiresAt <= Math.floor(Date.now() / 1000))
    return integrationResponse({ error: 'authorization_expired' }, 410)
  if (row.receiptId && row.status === 'RECEIPT_VERIFIED') {
    if (!row.receiptDelivered) {
      try {
        const receipt = await priorSealFetch(env, `/v1/receipts/${encodeURIComponent(row.receiptId)}`)
        await deliverReceipt(env, state, requestId, row, receipt)
      } catch {
        /* status response remains authoritative */
      }
    }
    const latest = await state.getActionHandoffByRequestId(requestId)
    return integrationResponse({
      requestId,
      status: row.status,
      receiptId: row.receiptId,
      receiptDelivered: latest?.receiptDelivered ?? row.receiptDelivered,
    })
  }

  let observation: unknown
  let observationJobId = row.observationJobId
  try {
    if (observationJobId) {
      const job = await priorSealFetch(env, `/v1/observation-jobs/${encodeURIComponent(observationJobId)}`)
      if (isRecord(job) && isRecord(job.result)) observation = job.result
      else if (isRecord(job) && ['FAILED', 'UNDETERMINED'].includes(String(job.state))) {
        await state.updateActionHandoffObservation({
          requestId,
          txHash: input.txHash,
          chainId: Number(input.chainId),
          observationStatus: 'UNDETERMINED',
          observationJobId,
          now: Math.floor(Date.now() / 1000),
        })
        return integrationResponse({
          requestId,
          status: 'FAILED',
          observationStatus: 'UNDETERMINED',
          receiptId: null,
        })
      } else
        return integrationResponse({
          requestId,
          status: 'OBSERVING',
          observationJobId,
        })
    } else {
      const idem = `telegram-action:${await hashJson({ requestId, txHash: input.txHash.toLowerCase(), chainId: input.chainId })}`
      observation = await priorSealFetch(
        env,
        '/v1/executions/observe',
        {
          method: 'POST',
          body: JSON.stringify({
            authorizationId: row.authorizationId,
            chainId: Number(input.chainId),
            txHash: input.txHash,
          }),
        },
        idem,
      )
    }
  } catch {
    return integrationResponse(
      {
        requestId,
        status: 'OBSERVATION_UNAVAILABLE',
        message: 'PriorSeal observation is temporarily unavailable; retry this same execution.',
      },
      502,
    )
  }

  if (!isRecord(observation)) return integrationResponse({ error: 'priorseal_observation_invalid' }, 502)
  const root = isRecord(observation.result) ? observation.result : observation
  const receiptValue = root.receipt
  const observationRecord = isRecord(root.observation) ? root.observation : null
  const observationStatus = typeof observationRecord?.status === 'string' ? observationRecord.status : 'UNKNOWN'
  if (!observationJobId && isRecord(observation.observationJob) && typeof observation.observationJob.jobId === 'string')
    observationJobId = observation.observationJob.jobId

  if (isRecord(receiptValue)) {
    const pinned = pinnedKey(env)
    if (!pinned) return integrationResponse({ error: 'issuer_key_not_configured' }, 503)
    try {
      const verified = await validatePinnedPriorSealReceipt(
        receiptValue,
        {
          authorizationId: row.authorizationId,
          intentHash: row.intentHash,
          txHash: input.txHash,
          chainId: Number(input.chainId),
        },
        pinned,
      )
      const summary = receiptSummary(receiptValue, verified.verification.verificationScope)
      await state.updateActionHandoffObservation({
        requestId,
        txHash: input.txHash,
        chainId: Number(input.chainId),
        observationStatus,
        observationJobId,
        receiptId: verified.receiptId,
        receiptOutcome: summary.outcome,
        verificationScope: summary.verificationScope,
        verificationCode: verified.verification.code,
        now: Math.floor(Date.now() / 1000),
      })
      const latest = await state.getActionHandoffByRequestId(requestId)
      const delivered = latest ? await deliverReceipt(env, state, requestId, latest, receiptValue) : false
      return integrationResponse({
        requestId,
        status: 'RECEIPT_VERIFIED',
        observationStatus,
        receiptId: verified.receiptId,
        outcome: summary.outcome,
        compliance: summary.status,
        verificationScope: summary.verificationScope,
        receiptDelivered: delivered,
      })
    } catch {
      await state.updateActionHandoffObservation({
        requestId,
        txHash: input.txHash,
        chainId: Number(input.chainId),
        observationStatus: 'REJECTED',
        observationJobId,
        verificationCode: 'RECEIPT_VERIFICATION_FAILED',
        now: Math.floor(Date.now() / 1000),
      })
      return integrationResponse(
        {
          requestId,
          status: 'RECEIPT_REJECTED',
          message: 'The PriorSeal receipt did not pass pinned-key or request-binding verification.',
        },
        422,
      )
    }
  }

  await state.updateActionHandoffObservation({
    requestId,
    txHash: input.txHash,
    chainId: Number(input.chainId),
    observationStatus,
    observationJobId,
    now: Math.floor(Date.now() / 1000),
  })
  const latest = await state.getActionHandoffByRequestId(requestId)
  if (latest?.status === 'FAILED') {
    const locale = await state.getLocale(userId)
    await telegramJson(env, 'sendMessage', {
      chat_id: userId,
      text:
        locale === 'zh'
          ? 'PriorSeal 未为本次执行签发回执；没有发送已验证的动作凭证。'
          : 'PriorSeal did not issue a receipt for this execution. No verified action credential was delivered.',
    })
    return integrationResponse({
      requestId,
      status: 'FAILED',
      observationStatus,
      receiptId: null,
    })
  }
  if (!observationJobId) {
    await state.updateActionHandoffObservation({
      requestId,
      txHash: input.txHash,
      chainId: Number(input.chainId),
      observationStatus,
      verificationCode: 'OBSERVATION_JOB_MISSING',
      now: Math.floor(Date.now() / 1000),
    })
    const locale = await state.getLocale(userId)
    await telegramJson(env, 'sendMessage', {
      chat_id: userId,
      text:
        locale === 'zh'
          ? 'PriorSeal 未返回可追踪的观察任务编号，无法安全等待最终收据。请勿重新提交交易；此请求需要 PriorSeal 服务方检查观察任务配置。'
          : 'PriorSeal did not return a trackable observation job ID, so the bot cannot safely wait for a final receipt. Do not resubmit the transaction; the PriorSeal operator must check observation job configuration.',
    })
    return integrationResponse(
      {
        requestId,
        status: 'OBSERVATION_UNAVAILABLE',
        error: 'observation_job_missing',
        message:
          'PriorSeal did not provide a trackable observation job. Operator attention is required; do not resubmit the transaction.',
      },
      503,
    )
  }
  return integrationResponse(
    {
      requestId,
      status: 'OBSERVING',
      observationStatus,
      observationJobId,
      receiptId: null,
    },
    202,
  )
}

export async function handleTelegramActionHandoffApi(
  request: Request,
  envValue: Cloudflare.Env,
): Promise<Response | null> {
  const env = envValue as ActionEnv
  const route = actionPath(request)
  if (!route) return null
  const integration = route.kind === 'request' || route.kind === 'status' || route.kind === 'execution'
  if (integration) {
    if (!env.TELEGRAM_ACTION_INTEGRATION_SECRET) return integrationResponse({ error: 'not_found' }, 404)
    if (!(await integrationAuthorized(request, env))) return integrationResponse({ error: 'unauthorized' }, 401)
    if (!configuredActionEnv(env)) return integrationResponse({ error: 'action_handoff_not_configured' }, 503)
    if (route.kind === 'request') {
      if (request.method !== 'POST') return integrationResponse({ error: 'method_not_allowed' }, 405)
      const text = await readBoundedText(request, MAX_ACTION_BODY_BYTES)
      if (text === null) return integrationResponse({ error: 'payload_too_large' }, 413)
      let body: unknown
      try {
        body = text ? (JSON.parse(text) as unknown) : null
      } catch {
        return integrationResponse({ error: 'invalid_json' }, 400)
      }
      const userId = isRecord(body) ? body.telegramUserId : undefined
      if (!Number.isSafeInteger(userId) || Number(userId) <= 0)
        return integrationResponse({ error: 'telegram_user_required' }, 400)
      return createTelegramUserActionRequest(body, Number(userId), env)
    }

    if (route.kind === 'status') {
      if (request.method !== 'GET') return integrationResponse({ error: 'method_not_allowed' }, 405)
      const userId = Number(new URL(request.url).searchParams.get('telegramUserId'))
      if (!Number.isSafeInteger(userId) || userId <= 0)
        return integrationResponse({ error: 'telegram_user_required' }, 400)
      if (!allowedTelegramUser(userId, env.ALLOWED_CHAT_IDS))
        return integrationResponse({ error: 'user_not_allowed' }, 403)
      const state = stateFor(env, userId)
      const row = await state.getActionHandoffByRequestId(route.id)
      if (!row || row.telegramUserId !== userId) return integrationResponse({ error: 'action_request_not_found' }, 404)
      return integrationResponse({
        requestId: row.requestId,
        status: row.status,
        intentHash: row.intentHash,
        authorizationId: row.authorizationId,
        txHash: row.txHash,
        chainId: row.chainId,
        observationStatus: row.observationStatus,
        observationJobId: row.observationJobId,
        receiptId: row.receiptId,
        receiptOutcome: row.receiptOutcome,
        verificationScope: row.verificationScope,
        verificationCode: row.verificationCode,
        receiptDelivered: row.receiptDelivered,
        expiresAt: row.expiresAt,
        updatedAt: row.updatedAt,
      })
    }

    if (route.kind === 'execution') {
      if (request.method !== 'POST') return integrationResponse({ error: 'method_not_allowed' }, 405)
      return handleExecution(request, env, route.id)
    }
  }

  const corsResponse = portalCors(request, env)
  if (corsResponse) return corsResponse
  const origin = portalOrigin(env)!
  if (!configuredPortalEnv(env)) return integrationResponse({ error: 'action_handoff_not_configured' }, 503, origin)
  if (route.kind === 'portal-execution') {
    if (request.method !== 'POST') return integrationResponse({ error: 'method_not_allowed' }, 405, origin)
    const token = portalHandoffToken(request)
    if (!token) return integrationResponse({ error: 'invalid_handoff_reference' }, 400, origin)
    const text = await readBoundedText(request.clone(), 8 * 1024)
    if (text === null) return integrationResponse({ error: 'payload_too_large' }, 413, origin)
    let input: unknown
    try {
      input = text ? (JSON.parse(text) as unknown) : null
    } catch {
      return integrationResponse({ error: 'invalid_json' }, 400, origin)
    }
    if (!isRecord(input) || !Number.isSafeInteger(input.telegramUserId) || Number(input.telegramUserId) <= 0) {
      return integrationResponse({ error: 'invalid_execution' }, 400, origin)
    }
    const userId = Number(input.telegramUserId)
    const state = stateFor(env, userId)
    const row = await state.getActionHandoffByToken(token, Math.floor(Date.now() / 1000))
    if (!row || row.telegramUserId !== userId || row.requestId !== route.id)
      return integrationResponse({ error: 'action_request_expired_or_mismatched' }, 404, origin)
    if (!['AUTHORIZED', 'OBSERVING', 'RECEIPT_VERIFIED', 'FAILED'].includes(row.status))
      return integrationResponse({ error: 'authorization_not_accepted' }, 409, origin)
    return withPortalCors(await handleExecution(request, env, route.id), origin)
  }
  if (route.kind === 'portal-read') {
    if (request.method !== 'GET') return integrationResponse({ error: 'method_not_allowed' }, 405, origin)
    const userId = Number(new URL(request.url).searchParams.get('telegramUserId'))
    const token = portalHandoffToken(request)
    if (!token || !Number.isSafeInteger(userId) || userId <= 0)
      return integrationResponse({ error: 'invalid_handoff_reference' }, 400, origin)
    const row = await stateFor(env, userId).getActionHandoffByToken(token, Math.floor(Date.now() / 1000))
    if (!row || row.status !== 'PENDING')
      return integrationResponse({ error: 'action_request_expired_or_used' }, 404, origin)
    let action: unknown
    try {
      action = JSON.parse(row.requestJson) as unknown
    } catch {
      return integrationResponse({ error: 'action_request_invalid' }, 500, origin)
    }
    if (!isRecord(action)) return integrationResponse({ error: 'action_request_invalid' }, 500, origin)
    const { serviceFee: feeValue, expectedIntentHash: storedIntentHash, ...requestValue } = action
    const serviceFee = parseTelegramActionServiceFeeQuote(feeValue)
    let parsedAction: TelegramActionRequest
    try {
      parsedAction = await parseTelegramActionRequest(requestValue, Math.floor(Date.now() / 1000), {
        allowServiceFeeCommitment: true,
      })
    } catch {
      return integrationResponse({ error: 'action_request_invalid' }, 500, origin)
    }
    if (
      storedIntentHash !== parsedAction.expectedIntentHash ||
      !serviceFee ||
      !(await hasTelegramActionFeeCommitment(serviceFee, parsedAction.contextCommitments))
    )
      return integrationResponse({ error: 'action_service_fee_commitment_invalid' }, 500, origin)
    const { telegramUserId: _telegramUserId, ...publicRequest } = parsedAction
    const publicAction = { ...publicRequest, serviceFee }
    return integrationResponse(publicAction, 200, origin)
  }

  if (route.kind === 'portal-accept') {
    if (request.method !== 'POST') return integrationResponse({ error: 'method_not_allowed' }, 405, origin)
    const token = portalHandoffToken(request)
    if (!token) return integrationResponse({ error: 'invalid_handoff_reference' }, 400, origin)
    const text = await readBoundedText(request, 64 * 1024)
    if (text === null) return integrationResponse({ error: 'payload_too_large' }, 413, origin)
    let input: unknown
    try {
      input = text ? (JSON.parse(text) as unknown) : null
    } catch {
      return integrationResponse({ error: 'invalid_json' }, 400, origin)
    }
    const isAcceptanceProxy = isRecord(input) && Object.hasOwn(input, 'authorization')
    if (
      !isRecord(input) ||
      Object.keys(input).some(
        (key) => !['authorization', 'authorizationId', 'intentHash', 'telegramUserId'].includes(key),
      ) ||
      !Number.isSafeInteger(input.telegramUserId) ||
      Number(input.telegramUserId) <= 0 ||
      (isAcceptanceProxy && !isRecord(input.authorization)) ||
      (!isAcceptanceProxy &&
        (typeof input.authorizationId !== 'string' ||
          !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.authorizationId) ||
          typeof input.intentHash !== 'string' ||
          !/^(?:0x)?[0-9a-f]{64}$/i.test(input.intentHash)))
    )
      return integrationResponse({ error: 'invalid_authorization_reference' }, 400, origin)
    const userId = Number(input.telegramUserId)
    const state = stateFor(env, userId)
    const now = Math.floor(Date.now() / 1000)
    const row = await state.getActionHandoffByToken(token, now)
    const submittedIntentHash =
      isAcceptanceProxy && isRecord(input.authorization) && typeof input.authorization.intentHash === 'string'
        ? input.authorization.intentHash
        : input.intentHash
    if (
      typeof submittedIntentHash !== 'string' ||
      !row ||
      row.telegramUserId !== userId ||
      row.intentHash !== submittedIntentHash.replace(/^0x/i, '').toLowerCase()
    )
      return integrationResponse({ error: 'action_request_expired_or_mismatched' }, 404, origin)
    if (row.status !== 'PENDING') {
      const repeatedAuthorizationId =
        isAcceptanceProxy && isRecord(input.authorization) && typeof input.authorization.authorizationId === 'string'
          ? input.authorization.authorizationId
          : input.authorizationId
      if (
        row.authorizationId === repeatedAuthorizationId &&
        ['AUTHORIZED', 'OBSERVING', 'RECEIPT_VERIFIED', 'FAILED'].includes(row.status)
      ) {
        if (!isAcceptanceProxy)
          return integrationResponse(
            {
              requestId: row.requestId,
              status: row.status,
              authorizationId: row.authorizationId,
              intentHash: row.intentHash,
            },
            200,
            origin,
          )
      } else {
        return integrationResponse({ error: 'action_request_already_used' }, 409, origin)
      }
    }
    let actionRecord: unknown
    try {
      actionRecord = JSON.parse(row.requestJson) as unknown
    } catch {
      return integrationResponse({ error: 'action_request_invalid' }, 500, origin)
    }
    if (!isRecord(actionRecord)) return integrationResponse({ error: 'action_request_invalid' }, 500, origin)
    const { serviceFee: feeValue, expectedIntentHash: storedIntentHash, ...requestValue } = actionRecord
    const serviceFee = parseTelegramActionServiceFeeQuote(feeValue)
    let action: TelegramActionRequest
    try {
      action = await parseTelegramActionRequest(requestValue, Math.floor(Date.now() / 1000), {
        allowServiceFeeCommitment: true,
      })
    } catch {
      return integrationResponse({ error: 'action_request_invalid' }, 500, origin)
    }
    if (
      storedIntentHash !== action.expectedIntentHash ||
      !serviceFee ||
      !(await hasTelegramActionFeeCommitment(serviceFee, action.contextCommitments))
    )
      return integrationResponse({ error: 'action_service_fee_commitment_invalid' }, 500, origin)
    if (isAcceptanceProxy) {
      const idempotencyKey = request.headers.get('Idempotency-Key')
      if (!idempotencyKey || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(idempotencyKey))
        return integrationResponse({ error: 'idempotency_key_required' }, 400, origin)
      const pinned = pinnedKey(env)
      if (!pinned || !env.PRIORSEAL_AGENT_API_KEY)
        return integrationResponse({ error: 'action_service_unavailable' }, 503, origin)
      let submitted: { authorizationId: string; intentHash: string }
      try {
        submitted = await validateSubmittedAuthorization(input.authorization, action)
      } catch (error) {
        return integrationResponse(
          {
            error: error instanceof ActionHandoffError ? error.code.toLowerCase() : 'invalid_wallet_authorization',
          },
          422,
          origin,
        )
      }
      if (row.status !== 'PENDING' && row.authorizationId !== submitted.authorizationId)
        return integrationResponse({ error: 'action_request_already_used' }, 409, origin)
      if (row.status === 'PENDING') {
        let currentFee: TelegramActionServiceFeeQuote
        try {
          currentFee = await resolveActionServiceFee(env)
        } catch (error) {
          const code =
            error instanceof ActionHandoffError ? error.code.toLowerCase() : 'action_service_preflight_failed'
          return integrationResponse({ error: code }, code === 'agent_credits_insufficient' ? 402 : 503, origin)
        }
        if (!(await hasTelegramActionFeeCommitment(currentFee, action.contextCommitments)))
          return integrationResponse({ error: 'action_service_fee_quote_changed_request_fresh_quote' }, 409, origin)
      }
      try {
        const accepted = await priorSealFetch(
          env,
          '/v1/authorizations',
          {
            method: 'POST',
            body: JSON.stringify(input.authorization),
          },
          idempotencyKey,
        )
        const validated = await validateAcceptedAuthorization(accepted, action, pinned)
        if (validated.authorizationId !== submitted.authorizationId || validated.intentHash !== row.intentHash)
          return integrationResponse({ error: 'authorization_scope_mismatch' }, 422, origin)
        if (
          row.status === 'PENDING' &&
          !(await state.setActionHandoffAuthorized(row.requestId, validated.authorizationId, validated.intentHash, now))
        ) {
          const latest = await state.getActionHandoffByToken(token, now)
          if (latest?.authorizationId !== validated.authorizationId)
            return integrationResponse({ error: 'action_request_already_used' }, 409, origin)
        }
        if (row.status === 'PENDING') {
          const locale = await state.getLocale(userId)
          await telegramJson(env, 'sendMessage', {
            chat_id: userId,
            text:
              locale === 'zh'
                ? 'PriorSeal 已接受这次钱包授权。请返回审查页面，使用同一个 EIP-1193 钱包明确确认并提交完全匹配的交易；提交后页面会把交易哈希交给 Bot 观察。机器人和 PriorSeal 不会替你签名或广播。'
                : 'PriorSeal accepted this wallet authorization. Return to the review page and explicitly submit the exact matching transaction with the same EIP-1193 wallet. The page will report its hash to the bot for observation. Neither the bot nor PriorSeal signs or broadcasts for you.',
          })
        }
        return integrationResponse(accepted, 200, origin)
      } catch (error) {
        return integrationResponse(
          {
            error: error instanceof ActionHandoffError ? error.code.toLowerCase() : 'authorization_acceptance_failed',
          },
          422,
          origin,
        )
      }
    }
    try {
      const authorization = await priorSealFetch(env, `/v1/authorizations/${encodeURIComponent(input.authorizationId)}`)
      const pinned = pinnedKey(env)
      if (!pinned) return integrationResponse({ error: 'issuer_key_not_configured' }, 503, origin)
      const validated = await validateAcceptedAuthorization(authorization, action, pinned)
      if (
        validated.authorizationId !== input.authorizationId ||
        validated.intentHash !== input.intentHash.replace(/^0x/i, '').toLowerCase()
      ) {
        return integrationResponse({ error: 'authorization_scope_mismatch' }, 422, origin)
      }
      if (
        !(await state.setActionHandoffAuthorized(row.requestId, validated.authorizationId, validated.intentHash, now))
      ) {
        return integrationResponse({ error: 'action_request_already_used' }, 409, origin)
      }
      const locale = await state.getLocale(userId)
      await telegramJson(env, 'sendMessage', {
        chat_id: userId,
        text:
          locale === 'zh'
            ? 'PriorSeal 已接受这次钱包授权。请返回审查页面，使用同一个 EIP-1193 钱包明确确认并提交完全匹配的交易；提交后页面会把交易哈希交给 Bot 观察。机器人和 PriorSeal 不会替你签名或广播。'
            : 'PriorSeal accepted this wallet authorization. Return to the review page and explicitly submit the exact matching transaction with the same EIP-1193 wallet. The page will report its hash to the bot for observation. Neither the bot nor PriorSeal signs or broadcasts for you.',
      })
      return integrationResponse(
        {
          requestId: row.requestId,
          status: 'AUTHORIZED',
          authorizationId: validated.authorizationId,
          intentHash: validated.intentHash,
        },
        200,
        origin,
      )
    } catch (error) {
      return integrationResponse(
        {
          error: error instanceof ActionHandoffError ? error.code : 'authorization_verification_failed',
        },
        422,
        origin,
      )
    }
  }
  return integrationResponse({ error: 'not_found' }, 404, origin)
}
