export type TelegramActionHandoff = {
  requestId: string
  intentId: string
  transaction: { chainId: number; from: string; to: string; nonce: string; value: string; data: string }
  asset: string
  amount: string
  expiresAt: number
  constraints: { minConfirmations: number; finalityRequirement: 'CONFIRMATIONS' | 'RPC_FINALIZED'; maxToleratedReorgDepth: number | null; maxGasUsed: string | null }
  contextCommitments: Array<{ namespace: string; algorithm: 'sha256' | 'keccak256'; digest: string }>
  expectedIntentHash: string
}

export type TelegramActionHandoffReference = { token: string; apiOrigin: string; telegramUserId: number }
export type TelegramActionExecutionStatus = {
  requestId: string
  status: 'OBSERVING' | 'RECEIPT_VERIFIED' | 'FAILED' | 'RECEIPT_REJECTED' | 'OBSERVATION_UNAVAILABLE'
  observationJobId?: string
  receiptId?: string
  receiptDelivered?: boolean
  message?: string
}
export type TelegramActionWalletTransaction = { from: string; to: string; data: string; value: string; nonce: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function safeBotOrigin(value: string): string | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
        (url.hostname !== 'priorseal.xyz' && !url.hostname.endsWith('.priorseal.xyz'))) return null
    return url.origin
  } catch { return null }
}

export function readTelegramActionHandoffReference(hash: string): TelegramActionHandoffReference | null {
  const values = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash)
  const token = values.get('telegram_handoff')
  const apiOrigin = values.get('telegram_api')
  const telegramUserId = Number(values.get('telegram_user_id'))
  if (!token || !/^[a-f0-9]{32}$/.test(token) || !apiOrigin || !Number.isSafeInteger(telegramUserId) || telegramUserId <= 0) return null
  const safeOrigin = safeBotOrigin(apiOrigin)
  if (!safeOrigin) return null
  return { token, apiOrigin: safeOrigin, telegramUserId }
}

function parseHandoff(value: unknown): TelegramActionHandoff {
  if (!isRecord(value) || !isRecord(value.transaction) || !isRecord(value.constraints) || !Array.isArray(value.contextCommitments) ||
      typeof value.requestId !== 'string' || typeof value.intentId !== 'string' || typeof value.asset !== 'string' || typeof value.amount !== 'string' ||
      typeof value.expiresAt !== 'number' || !Number.isSafeInteger(value.expiresAt) || typeof value.expectedIntentHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.expectedIntentHash)) {
    throw new Error('The Telegram authorization request is invalid.')
  }
  const tx = value.transaction
  const constraints = value.constraints
  if (!Number.isSafeInteger(tx.chainId) || Number(tx.chainId) <= 0 || typeof tx.from !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(tx.from) ||
      typeof tx.to !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(tx.to) || typeof tx.nonce !== 'string' || !/^(?:0|[1-9][0-9]*)$/.test(tx.nonce) ||
      typeof tx.value !== 'string' || !/^(?:0|[1-9][0-9]*)$/.test(tx.value) || typeof tx.data !== 'string' || !/^0x(?:[0-9a-fA-F]{2})*$/.test(tx.data) ||
      !Number.isSafeInteger(constraints.minConfirmations) || Number(constraints.minConfirmations) < 0 ||
      !['CONFIRMATIONS', 'RPC_FINALIZED'].includes(String(constraints.finalityRequirement)) ||
      (constraints.maxToleratedReorgDepth !== null && (!Number.isSafeInteger(constraints.maxToleratedReorgDepth) || Number(constraints.maxToleratedReorgDepth) < 0)) ||
      (constraints.maxGasUsed !== null && (typeof constraints.maxGasUsed !== 'string' || !/^(?:0|[1-9][0-9]*)$/.test(constraints.maxGasUsed)))) {
    throw new Error('The Telegram authorization request has invalid transaction bounds.')
  }
  const contextCommitments: TelegramActionHandoff['contextCommitments'] = []
  if (value.contextCommitments.length > 16) throw new Error('The Telegram authorization request has too many context commitments.')
  for (const entry of value.contextCommitments) {
    if (!isRecord(entry) || typeof entry.namespace !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(entry.namespace) ||
        (entry.algorithm !== 'sha256' && entry.algorithm !== 'keccak256') || typeof entry.digest !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(entry.digest)) {
      throw new Error('The Telegram authorization request has an invalid context commitment.')
    }
    contextCommitments.push({ namespace: entry.namespace, algorithm: entry.algorithm, digest: entry.digest.toLowerCase() })
  }
  return {
    requestId: value.requestId,
    intentId: value.intentId,
    transaction: { chainId: Number(tx.chainId), from: tx.from, to: tx.to, nonce: tx.nonce, value: tx.value, data: tx.data },
    asset: value.asset,
    amount: value.amount,
    expiresAt: value.expiresAt,
    constraints: {
      minConfirmations: Number(constraints.minConfirmations),
      finalityRequirement: constraints.finalityRequirement as 'CONFIRMATIONS' | 'RPC_FINALIZED',
      maxToleratedReorgDepth: constraints.maxToleratedReorgDepth === null ? null : Number(constraints.maxToleratedReorgDepth),
      maxGasUsed: typeof constraints.maxGasUsed === 'string' ? constraints.maxGasUsed : null,
    },
    contextCommitments,
    expectedIntentHash: value.expectedIntentHash,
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
    headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...init?.headers },
  })
  let body: unknown
  try { body = await response.json() as unknown } catch { throw new Error('The Telegram bot returned an unreadable response.') }
  if (!response.ok) {
    const code = isRecord(body) && typeof body.error === 'string' ? body.error : 'request_failed'
    throw new Error(`Telegram handoff ${code.replaceAll('_', ' ')}.`)
  }
  return body
}

export async function loadTelegramActionHandoff(reference: TelegramActionHandoffReference): Promise<TelegramActionHandoff> {
  const url = new URL('/telegram/action-handoffs', reference.apiOrigin)
  url.searchParams.set('telegramUserId', String(reference.telegramUserId))
  const value = await requestJson(url.toString(), { headers: { 'X-Telegram-Action-Handoff': reference.token } })
  return parseHandoff(value)
}

export async function confirmTelegramActionAuthorization(
  reference: TelegramActionHandoffReference,
  input: { authorizationId: string; intentHash: string },
): Promise<void> {
  const url = new URL('/telegram/action-handoffs/authorization', reference.apiOrigin)
  const result = await requestJson(url.toString(), {
    method: 'POST',
    headers: { 'X-Telegram-Action-Handoff': reference.token },
    body: JSON.stringify({ ...input, telegramUserId: reference.telegramUserId }),
  })
  if (!isRecord(result) || result.status !== 'AUTHORIZED' && result.status !== 'OBSERVING' && result.status !== 'VERIFIED' && result.status !== 'FAILED') {
    throw new Error('Telegram did not confirm the PriorSeal authorization.')
  }
}

export async function reportTelegramActionExecution(
  reference: TelegramActionHandoffReference,
  input: { requestId: string; chainId: number; txHash: string },
): Promise<TelegramActionExecutionStatus> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.requestId) || !Number.isSafeInteger(input.chainId) || input.chainId <= 0 || !/^0x[0-9a-fA-F]{64}$/.test(input.txHash)) {
    throw new Error('The submitted transaction reference is invalid.')
  }
  const url = new URL(`/telegram/action-handoffs/${encodeURIComponent(input.requestId)}/execution`, reference.apiOrigin)
  const result = await requestJson(url.toString(), {
    method: 'POST',
    headers: { 'X-Telegram-Action-Handoff': reference.token },
    body: JSON.stringify({ telegramUserId: reference.telegramUserId, chainId: input.chainId, txHash: input.txHash }),
  })
  if (!isRecord(result) || result.requestId !== input.requestId ||
      !['OBSERVING', 'RECEIPT_VERIFIED', 'FAILED', 'RECEIPT_REJECTED', 'OBSERVATION_UNAVAILABLE'].includes(String(result.status))) {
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
    throw new Error(`Switch your wallet to chain ${tx.chainId} before submitting. The page will not switch networks for you.`)
  }
  if (!Number.isSafeInteger(now) || action.expiresAt <= now) throw new Error('This authorization has expired. Request a fresh authorization before submitting.')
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
