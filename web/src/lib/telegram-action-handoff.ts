export type TelegramActionHandoff = {
  requestId: string
  intentId: string
  transaction: {
    chainId: number
    from: string
    to: string
    nonce: string
    value: string
    data: string
  }
  asset: string
  amount: string
  expiresAt: number
  constraints: {
    minConfirmations: number
    finalityRequirement: 'CONFIRMATIONS' | 'RPC_FINALIZED'
    maxToleratedReorgDepth: number | null
    maxGasUsed: string | null
  }
  contextCommitments: Array<{
    namespace: string
    algorithm: 'sha256' | 'keccak256'
    digest: string
  }>
  expectedIntentHash: string
  serviceFee: {
    schema: 'priorseal.telegram-action-service-fee.v1'
    productId: 'verified_action'
    totalCredits: string
    totalUsd: string
    components: Array<{
      routeId: 'authorization-acceptance' | 'execution-observation'
      credits: string
      priceUsd: string
    }>
    paymentMethod: 'AGENT_CREDITS'
    payer: 'integrated_agent_account'
    gasPayer: 'user_wallet'
    includesFirstEvidenceBundle: true
    x402Accepted: false
  }
  insightAssessmentSummary?: {
    schema: 'insight.telegram-assessment-summary.v1'
    scenario: string
    verdict: string
    assessmentHash: string
    issuedAt: number
    validUntil: number
    attester: string | null
    keyId: string | null
    signatureValid: true
    trusted: true
    authorizationBinding: true
    integratorPolicyEnforced: false
  }
}

export type TelegramActionHandoffReference = {
  token: string
  apiOrigin: string
  telegramUserId: number
}
export type TelegramActionExecutionStatus = {
  requestId: string
  status: 'OBSERVING' | 'RECEIPT_VERIFIED' | 'FAILED' | 'RECEIPT_REJECTED' | 'OBSERVATION_UNAVAILABLE'
  observationJobId?: string
  receiptId?: string
  receiptDelivered?: boolean
  message?: string
}
export type TelegramActionWalletTransaction = {
  from: string
  to: string
  data: string
  value: string
  nonce: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function safeBotOrigin(value: string): string | null {
  try {
    const url = new URL(value)
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      (url.hostname !== 'priorseal.xyz' && !url.hostname.endsWith('.priorseal.xyz'))
    )
      return null
    return url.origin
  } catch {
    return null
  }
}

export function readTelegramActionHandoffReference(hash: string): TelegramActionHandoffReference | null {
  const values = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash)
  const token = values.get('telegram_handoff')
  const apiOrigin = values.get('telegram_api')
  const telegramUserId = Number(values.get('telegram_user_id'))
  if (
    !token ||
    !/^[a-f0-9]{32}$/.test(token) ||
    !apiOrigin ||
    !Number.isSafeInteger(telegramUserId) ||
    telegramUserId <= 0
  )
    return null
  const safeOrigin = safeBotOrigin(apiOrigin)
  if (!safeOrigin) return null
  return { token, apiOrigin: safeOrigin, telegramUserId }
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object')
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`)
      .join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

function parseServiceFee(value: unknown): TelegramActionHandoff['serviceFee'] | null {
  if (
    !isRecord(value) ||
    Object.keys(value).sort().join(',') !==
      'components,gasPayer,includesFirstEvidenceBundle,payer,paymentMethod,productId,schema,totalCredits,totalUsd,x402Accepted' ||
    value.schema !== 'priorseal.telegram-action-service-fee.v1' ||
    value.productId !== 'verified_action' ||
    typeof value.totalCredits !== 'string' ||
    !/^[1-9][0-9]*$/.test(value.totalCredits) ||
    typeof value.totalUsd !== 'string' ||
    !/^(?:0|[1-9][0-9]*)\.[0-9]{1,8}$/.test(value.totalUsd) ||
    value.paymentMethod !== 'AGENT_CREDITS' ||
    value.payer !== 'integrated_agent_account' ||
    value.gasPayer !== 'user_wallet' ||
    value.includesFirstEvidenceBundle !== true ||
    value.x402Accepted !== false ||
    !Array.isArray(value.components) ||
    value.components.length !== 2
  )
    return null
  const components: TelegramActionHandoff['serviceFee']['components'] = []
  for (const entry of value.components) {
    if (
      !isRecord(entry) ||
      Object.keys(entry).sort().join(',') !== 'credits,priceUsd,routeId' ||
      (entry.routeId !== 'authorization-acceptance' && entry.routeId !== 'execution-observation') ||
      typeof entry.credits !== 'string' ||
      !/^[1-9][0-9]*$/.test(entry.credits) ||
      typeof entry.priceUsd !== 'string' ||
      !/^(?:0|[1-9][0-9]*)\.[0-9]{1,8}$/.test(entry.priceUsd)
    )
      return null
    components.push({
      routeId: entry.routeId,
      credits: entry.credits,
      priceUsd: entry.priceUsd,
    })
  }
  components.sort((left, right) => left.routeId.localeCompare(right.routeId))
  if (
    new Set(components.map((entry) => entry.routeId)).size !== 2 ||
    BigInt(components[0]!.credits) + BigInt(components[1]!.credits) !== BigInt(value.totalCredits)
  )
    return null
  const scale = Math.max(...components.map((entry) => entry.priceUsd.split('.')[1]!.length))
  const units = components.reduce((sum, entry) => {
    const [whole, fraction] = entry.priceUsd.split('.') as [string, string]
    return sum + BigInt(`${whole}${fraction.padEnd(scale, '0')}`)
  }, 0n)
  const [whole, fraction] = value.totalUsd.split('.') as [string, string]
  const normalizedTotal = `${whole}.${fraction.padEnd(scale, '0')}`
  if (
    `${units / 10n ** BigInt(scale)}.${(units % 10n ** BigInt(scale)).toString().padStart(scale, '0')}` !==
    normalizedTotal
  )
    return null
  return {
    schema: 'priorseal.telegram-action-service-fee.v1',
    productId: 'verified_action',
    totalCredits: value.totalCredits,
    totalUsd: normalizedTotal,
    components,
    paymentMethod: 'AGENT_CREDITS',
    payer: 'integrated_agent_account',
    gasPayer: 'user_wallet',
    includesFirstEvidenceBundle: true,
    x402Accepted: false,
  }
}

function parseInsightAssessmentSummary(
  value: unknown,
): TelegramActionHandoff['insightAssessmentSummary'] | null {
  if (
    !isRecord(value) ||
    value.schema !== 'insight.telegram-assessment-summary.v1' ||
    typeof value.scenario !== 'string' ||
    !/^[a-z0-9_-]{1,64}$/.test(value.scenario) ||
    typeof value.verdict !== 'string' ||
    !/^[A-Z_]{1,32}$/.test(value.verdict) ||
    typeof value.assessmentHash !== 'string' ||
    !/^0x[0-9a-f]{64}$/.test(value.assessmentHash) ||
    !Number.isSafeInteger(value.issuedAt) ||
    !Number.isSafeInteger(value.validUntil) ||
    Number(value.issuedAt) < 0 ||
    Number(value.validUntil) <= Number(value.issuedAt) ||
    (value.attester !== null && (typeof value.attester !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(value.attester))) ||
    (value.keyId !== null && (typeof value.keyId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(value.keyId))) ||
    value.signatureValid !== true ||
    value.trusted !== true ||
    value.authorizationBinding !== true ||
    value.integratorPolicyEnforced !== false
  )
    return null
  return {
    schema: 'insight.telegram-assessment-summary.v1',
    scenario: value.scenario,
    verdict: value.verdict,
    assessmentHash: value.assessmentHash,
    issuedAt: Number(value.issuedAt),
    validUntil: Number(value.validUntil),
    attester: value.attester,
    keyId: value.keyId,
    signatureValid: true,
    trusted: true,
    authorizationBinding: true,
    integratorPolicyEnforced: false,
  }
}

async function parseHandoff(value: unknown): Promise<TelegramActionHandoff> {
  if (
    !isRecord(value) ||
    !isRecord(value.transaction) ||
    !isRecord(value.constraints) ||
    !Array.isArray(value.contextCommitments) ||
    typeof value.requestId !== 'string' ||
    typeof value.intentId !== 'string' ||
    typeof value.asset !== 'string' ||
    typeof value.amount !== 'string' ||
    typeof value.expiresAt !== 'number' ||
    !Number.isSafeInteger(value.expiresAt) ||
    typeof value.expectedIntentHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.expectedIntentHash)
  ) {
    throw new Error('The Telegram authorization request is invalid.')
  }
  const serviceFee = parseServiceFee(value.serviceFee)
  if (!serviceFee)
    throw new Error('The Telegram action has no valid PriorSeal service-fee quote. Request a fresh action in the bot.')
  const tx = value.transaction
  const constraints = value.constraints
  if (
    !Number.isSafeInteger(tx.chainId) ||
    Number(tx.chainId) <= 0 ||
    typeof tx.from !== 'string' ||
    !/^0x[0-9a-fA-F]{40}$/.test(tx.from) ||
    typeof tx.to !== 'string' ||
    !/^0x[0-9a-fA-F]{40}$/.test(tx.to) ||
    typeof tx.nonce !== 'string' ||
    !/^(?:0|[1-9][0-9]*)$/.test(tx.nonce) ||
    typeof tx.value !== 'string' ||
    !/^(?:0|[1-9][0-9]*)$/.test(tx.value) ||
    typeof tx.data !== 'string' ||
    !/^0x(?:[0-9a-fA-F]{2})*$/.test(tx.data) ||
    !Number.isSafeInteger(constraints.minConfirmations) ||
    Number(constraints.minConfirmations) < 0 ||
    !['CONFIRMATIONS', 'RPC_FINALIZED'].includes(String(constraints.finalityRequirement)) ||
    (constraints.maxToleratedReorgDepth !== null &&
      (!Number.isSafeInteger(constraints.maxToleratedReorgDepth) || Number(constraints.maxToleratedReorgDepth) < 0)) ||
    (constraints.maxGasUsed !== null &&
      (typeof constraints.maxGasUsed !== 'string' || !/^(?:0|[1-9][0-9]*)$/.test(constraints.maxGasUsed)))
  ) {
    throw new Error('The Telegram authorization request has invalid transaction bounds.')
  }
  const contextCommitments: TelegramActionHandoff['contextCommitments'] = []
  if (value.contextCommitments.length > 16)
    throw new Error('The Telegram authorization request has too many context commitments.')
  for (const entry of value.contextCommitments) {
    if (
      !isRecord(entry) ||
      typeof entry.namespace !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(entry.namespace) ||
      (entry.algorithm !== 'sha256' && entry.algorithm !== 'keccak256') ||
      typeof entry.digest !== 'string' ||
      !/^0x[0-9a-fA-F]{64}$/.test(entry.digest)
    ) {
      throw new Error('The Telegram authorization request has an invalid context commitment.')
    }
    contextCommitments.push({
      namespace: entry.namespace,
      algorithm: entry.algorithm,
      digest: entry.digest.toLowerCase(),
    })
  }
  const normalizedCommitments = contextCommitments
  const insightCommitments = normalizedCommitments.filter(
    (entry) => entry.namespace === 'insight.telegram-assessment.v1',
  )
  const insightAssessmentSummary = parseInsightAssessmentSummary(value.insightAssessmentSummary)
  if (
    insightCommitments.length > 1 ||
    (insightCommitments.length === 1 && insightCommitments[0]?.algorithm !== 'sha256') ||
    (insightCommitments.length === 1 && !insightAssessmentSummary) ||
    (insightCommitments.length === 0 && value.insightAssessmentSummary !== undefined)
  ) {
    throw new Error('The Insight assessment is not bound to this signed action request.')
  }
  const feeCommitments = normalizedCommitments.filter((entry) => entry.namespace === 'priorseal.agent-credits.quote.v1')
  const bytes = new TextEncoder().encode(stableJson(serviceFee))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const feeDigest = `0x${[...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`
  if (
    feeCommitments.length !== 1 ||
    feeCommitments[0]!.algorithm !== 'sha256' ||
    feeCommitments[0]!.digest !== feeDigest
  ) {
    throw new Error(
      'The PriorSeal service-fee quote does not match the signed action commitment. Request a fresh action in the bot.',
    )
  }
  return {
    requestId: value.requestId,
    intentId: value.intentId,
    transaction: {
      chainId: Number(tx.chainId),
      from: tx.from,
      to: tx.to,
      nonce: tx.nonce,
      value: tx.value,
      data: tx.data,
    },
    asset: value.asset,
    amount: value.amount,
    expiresAt: value.expiresAt,
    constraints: {
      minConfirmations: Number(constraints.minConfirmations),
      finalityRequirement: constraints.finalityRequirement as 'CONFIRMATIONS' | 'RPC_FINALIZED',
      maxToleratedReorgDepth:
        constraints.maxToleratedReorgDepth === null ? null : Number(constraints.maxToleratedReorgDepth),
      maxGasUsed: typeof constraints.maxGasUsed === 'string' ? constraints.maxGasUsed : null,
    },
    contextCommitments: normalizedCommitments,
    expectedIntentHash: value.expectedIntentHash,
    serviceFee,
    ...(insightAssessmentSummary ? { insightAssessmentSummary } : {}),
  }
}

async function requestJson(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, {
    ...init,
    mode: 'cors',
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal: init?.signal ?? AbortSignal.timeout(15_000),
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })
  let body: unknown
  try {
    body = (await response.json()) as unknown
  } catch {
    throw new Error('The Telegram bot returned an unreadable response.')
  }
  if (!response.ok) {
    const code = isRecord(body) && typeof body.error === 'string' ? body.error : 'request_failed'
    throw new Error(`Telegram handoff ${code.replaceAll('_', ' ')}.`)
  }
  return body
}

export async function loadTelegramActionHandoff(
  reference: TelegramActionHandoffReference,
): Promise<TelegramActionHandoff> {
  const url = new URL('/telegram/action-handoffs', reference.apiOrigin)
  url.searchParams.set('telegramUserId', String(reference.telegramUserId))
  const value = await requestJson(url.toString(), {
    headers: { 'X-Telegram-Action-Handoff': reference.token },
  })
  return parseHandoff(value)
}

/** Routes only the signed acceptance POST through the bot service; preparation stays on the public PriorSeal API. */
export function createTelegramAuthorizationFetch(
  reference: TelegramActionHandoffReference,
  baseUrl: string,
): typeof fetch {
  return async (input, init) => {
    const originalUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const baseOrigin = baseUrl ? new URL(baseUrl).origin : globalThis.location?.origin
    const url = new URL(originalUrl, baseOrigin ?? 'https://priorseal.xyz')
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    if (url.pathname !== '/v1/authorizations' || method !== 'POST' || (baseOrigin && url.origin !== baseOrigin))
      return fetch(input, init)
    let authorization: unknown
    try {
      const body =
        typeof init?.body === 'string' ? init.body : input instanceof Request ? await input.clone().text() : ''
      authorization = JSON.parse(body) as unknown
    } catch {
      return Response.json(
        {
          error: {
            code: 'INVALID_AUTHORIZATION',
            message: 'Signed authorization JSON is unreadable.',
          },
        },
        { status: 400 },
      )
    }
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    const idempotencyKey = headers.get('Idempotency-Key')
    if (!idempotencyKey)
      return Response.json(
        {
          error: {
            code: 'IDEMPOTENCY_KEY_REQUIRED',
            message: 'Authorization acceptance requires its stable operation key.',
          },
        },
        { status: 400 },
      )
    return fetch(new URL('/telegram/action-handoffs/authorization', reference.apiOrigin), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Action-Handoff': reference.token,
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        authorization,
        telegramUserId: reference.telegramUserId,
      }),
      signal: init?.signal,
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    })
  }
}

export async function confirmTelegramActionAuthorization(
  reference: TelegramActionHandoffReference,
  input: { authorizationId: string; intentHash: string },
): Promise<void> {
  const url = new URL('/telegram/action-handoffs/authorization', reference.apiOrigin)
  const result = await requestJson(url.toString(), {
    method: 'POST',
    headers: { 'X-Telegram-Action-Handoff': reference.token },
    body: JSON.stringify({
      ...input,
      telegramUserId: reference.telegramUserId,
    }),
  })
  if (
    !isRecord(result) ||
    (result.status !== 'AUTHORIZED' &&
      result.status !== 'OBSERVING' &&
      result.status !== 'VERIFIED' &&
      result.status !== 'FAILED')
  ) {
    throw new Error('Telegram did not confirm the PriorSeal authorization.')
  }
}

export async function reportTelegramActionExecution(
  reference: TelegramActionHandoffReference,
  input: { requestId: string; chainId: number; txHash: string },
): Promise<TelegramActionExecutionStatus> {
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.requestId) ||
    !Number.isSafeInteger(input.chainId) ||
    input.chainId <= 0 ||
    !/^0x[0-9a-fA-F]{64}$/.test(input.txHash)
  ) {
    throw new Error('The submitted transaction reference is invalid.')
  }
  const url = new URL(`/telegram/action-handoffs/${encodeURIComponent(input.requestId)}/execution`, reference.apiOrigin)
  const result = await requestJson(url.toString(), {
    method: 'POST',
    headers: { 'X-Telegram-Action-Handoff': reference.token },
    body: JSON.stringify({
      telegramUserId: reference.telegramUserId,
      chainId: input.chainId,
      txHash: input.txHash,
    }),
  })
  if (
    !isRecord(result) ||
    result.requestId !== input.requestId ||
    !['OBSERVING', 'RECEIPT_VERIFIED', 'FAILED', 'RECEIPT_REJECTED', 'OBSERVATION_UNAVAILABLE'].includes(
      String(result.status),
    )
  ) {
    throw new Error('Telegram returned an invalid execution status.')
  }
  return {
    requestId: input.requestId,
    status: result.status as TelegramActionExecutionStatus['status'],
    ...(typeof result.observationJobId === 'string' ? { observationJobId: result.observationJobId } : {}),
    ...(typeof result.receiptId === 'string' ? { receiptId: result.receiptId } : {}),
    ...(typeof result.receiptDelivered === 'boolean' ? { receiptDelivered: result.receiptDelivered } : {}),
    ...(typeof result.message === 'string' ? { message: result.message } : {}),
  }
}

export function buildTelegramActionWalletTransaction(
  action: TelegramActionHandoff,
  account: string,
  chainId: number,
  now = Math.floor(Date.now() / 1000),
): TelegramActionWalletTransaction {
  const tx = action.transaction
  if (!/^0x[0-9a-fA-F]{40}$/.test(account) || account.toLowerCase() !== tx.from.toLowerCase()) {
    throw new Error('Connect the transaction sender shown in this Telegram request.')
  }
  if (!Number.isSafeInteger(chainId) || chainId !== tx.chainId) {
    throw new Error(
      `Switch your wallet to chain ${tx.chainId} before submitting. The page will not switch networks for you.`,
    )
  }
  if (!Number.isSafeInteger(now) || action.expiresAt <= now)
    throw new Error('This authorization has expired. Request a fresh authorization before submitting.')
  try {
    return {
      from: account.toLowerCase(),
      to: tx.to,
      data: tx.data,
      value: `0x${BigInt(tx.value).toString(16)}`,
      nonce: `0x${BigInt(tx.nonce).toString(16)}`,
    }
  } catch {
    throw new Error('The authorized transaction contains an invalid value or nonce.')
  }
}
