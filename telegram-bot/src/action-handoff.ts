import { recoverTypedDataAddress } from 'viem'
import { buildExactCallIntent, parseExactCallTransaction } from 'priorseal-sdk'
import { authorizationSigningData, verifyReceiptLocally } from 'priorseal-sdk/verifier'
import { hashJson as hashDomainJson } from '../../src/domain/hashing.mjs'
import { buildIntent } from '../../src/domain/intent.mjs'
import { verifyAuthorizationReceipt } from '../../src/domain/authorization.mjs'

export type TelegramActionConstraints = {
  minConfirmations: number
  finalityRequirement: 'CONFIRMATIONS' | 'RPC_FINALIZED'
  maxToleratedReorgDepth: number | null
  maxGasUsed: string | null
}

export type TelegramActionServiceFeeQuote = {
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

export type TelegramActionRequest = {
  requestId: string
  telegramUserId: number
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
  constraints: TelegramActionConstraints
  contextCommitments: Array<{
    namespace: string
    algorithm: 'sha256' | 'keccak256'
    digest: string
  }>
  expectedIntentHash: string
  insightAssessment?: { request: Record<string, unknown>; decision: Record<string, unknown> }
  serviceFee?: TelegramActionServiceFeeQuote
}

export type PinnedPriorSealKey = {
  issuer: string
  keyId: string
  publicKeyPem: string
}

export class ActionHandoffError extends Error {
  readonly code: string

  constructor(code: string) {
    super(code)
    this.code = code
    this.name = 'ActionHandoffError'
  }
}

const ACTION_FEE_COMMITMENT_NAMESPACE = 'priorseal.agent-credits.quote.v1'
export const TELEGRAM_INSIGHT_ASSESSMENT_COMMITMENT_NAMESPACE = 'insight.telegram-assessment.v1'

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object')
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`)
      .join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

export function serializeTelegramInsightAssessment(value: { request: Record<string, unknown>; decision: Record<string, unknown> }): string {
  return stableJson({ request: value.request, decision: value.decision })
}

export async function telegramInsightAssessmentCommitment(rawJson: string): Promise<TelegramActionRequest['contextCommitments'][number]> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawJson)))
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return { namespace: TELEGRAM_INSIGHT_ASSESSMENT_COMMITMENT_NAMESPACE, algorithm: 'sha256', digest: `0x${hex}` }
}

export async function hasTelegramInsightAssessmentCommitment(
  rawJson: string,
  commitments: TelegramActionRequest['contextCommitments'],
): Promise<boolean> {
  const matching = commitments.filter((entry) => entry.namespace === TELEGRAM_INSIGHT_ASSESSMENT_COMMITMENT_NAMESPACE)
  if (matching.length !== 1 || matching[0]?.algorithm !== 'sha256') return false
  const expected = await telegramInsightAssessmentCommitment(rawJson)
  return matching[0]?.digest === expected.digest
}

export function parseTelegramActionServiceFeeQuote(value: unknown): TelegramActionServiceFeeQuote | null {
  if (
    !isRecord(value) ||
    !exactFields(
      value,
      [
        'schema',
        'productId',
        'totalCredits',
        'totalUsd',
        'components',
        'paymentMethod',
        'payer',
        'gasPayer',
        'includesFirstEvidenceBundle',
        'x402Accepted',
      ],
      [
        'schema',
        'productId',
        'totalCredits',
        'totalUsd',
        'components',
        'paymentMethod',
        'payer',
        'gasPayer',
        'includesFirstEvidenceBundle',
        'x402Accepted',
      ],
    ) ||
    value.schema !== 'priorseal.telegram-action-service-fee.v1' ||
    value.productId !== 'verified_action' ||
    !uint(value.totalCredits) ||
    value.totalCredits === '0' ||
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
  const components: TelegramActionServiceFeeQuote['components'] = []
  for (const entry of value.components) {
    if (
      !isRecord(entry) ||
      !exactFields(entry, ['routeId', 'credits', 'priceUsd'], ['routeId', 'credits', 'priceUsd']) ||
      (entry.routeId !== 'authorization-acceptance' && entry.routeId !== 'execution-observation') ||
      !uint(entry.credits) ||
      entry.credits === '0' ||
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
  const ids = new Set(components.map((entry) => entry.routeId))
  if (ids.size !== 2 || BigInt(components[0]!.credits) + BigInt(components[1]!.credits) !== BigInt(value.totalCredits))
    return null
  const priceScale = Math.max(...components.map((entry) => entry.priceUsd.split('.')[1]!.length))
  const toUnits = (raw: string) => {
    const [whole, fraction] = raw.split('.') as [string, string]
    return BigInt(`${whole}${fraction.padEnd(priceScale, '0')}`)
  }
  const totalUnits = toUnits(components[0]!.priceUsd) + toUnits(components[1]!.priceUsd)
  const expectedPrice = `${totalUnits / 10n ** BigInt(priceScale)}.${(totalUnits % 10n ** BigInt(priceScale)).toString().padStart(priceScale, '0')}`
  const [reportedWhole, reportedFraction] = value.totalUsd.split('.') as [string, string]
  const normalizedReportedPrice = `${reportedWhole}.${reportedFraction.padEnd(priceScale, '0')}`
  if (expectedPrice !== normalizedReportedPrice) return null
  return {
    schema: 'priorseal.telegram-action-service-fee.v1',
    productId: 'verified_action',
    totalCredits: value.totalCredits,
    totalUsd: normalizedReportedPrice,
    components: components.sort((left, right) => left.routeId.localeCompare(right.routeId)),
    paymentMethod: 'AGENT_CREDITS',
    payer: 'integrated_agent_account',
    gasPayer: 'user_wallet',
    includesFirstEvidenceBundle: true,
    x402Accepted: false,
  }
}

export async function telegramActionFeeCommitment(
  quote: TelegramActionServiceFeeQuote,
): Promise<{ namespace: string; algorithm: 'sha256'; digest: string }> {
  const bytes = new TextEncoder().encode(stableJson(quote))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return {
    namespace: ACTION_FEE_COMMITMENT_NAMESPACE,
    algorithm: 'sha256',
    digest: `0x${[...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`,
  }
}

export async function hasTelegramActionFeeCommitment(
  quote: TelegramActionServiceFeeQuote,
  commitments: TelegramActionRequest['contextCommitments'],
): Promise<boolean> {
  const expected = await telegramActionFeeCommitment(quote)
  return (
    commitments.filter((entry) => entry.namespace === ACTION_FEE_COMMITMENT_NAMESPACE).length === 1 &&
    commitments.some(
      (entry) =>
        entry.namespace === expected.namespace &&
        entry.algorithm === expected.algorithm &&
        entry.digest === expected.digest,
    )
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function exactFields(value: Record<string, unknown>, allowed: readonly string[], required: readonly string[]): boolean {
  const keys = Object.keys(value)
  return keys.every((key) => allowed.includes(key)) && required.every((key) => Object.hasOwn(value, key))
}

function boundedString(value: unknown, pattern: RegExp, maxLength: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength && pattern.test(value)
}

function uint(value: unknown, maxDigits = 80): value is string {
  return typeof value === 'string' && value.length <= maxDigits && /^(?:0|[1-9][0-9]*)$/.test(value)
}

export function parseTelegramActionChainAllowlist(value: string | undefined): number[] | null {
  if (!value || value.trim().length === 0) return null
  const entries = value.split(',').map((entry) => entry.trim())
  if (entries.length > 64 || entries.some((entry) => !/^[1-9][0-9]{0,15}$/.test(entry))) return null
  const chainIds = entries.map(Number)
  if (chainIds.some((chainId) => !Number.isSafeInteger(chainId)) || new Set(chainIds).size !== chainIds.length)
    return null
  return chainIds
}

export async function parseTelegramActionRequest(
  value: unknown,
  now: number,
  options: { allowServiceFeeCommitment?: boolean; allowInsightAssessmentCommitment?: boolean } = {},
): Promise<TelegramActionRequest> {
  if (
    !isRecord(value) ||
    !exactFields(
      value,
      [
        'requestId',
        'telegramUserId',
        'intentId',
        'transaction',
        'asset',
        'amount',
        'expiresAt',
        'constraints',
        'contextCommitments',
        'insightAssessment',
      ],
      ['requestId', 'telegramUserId', 'intentId', 'transaction', 'asset', 'amount', 'expiresAt', 'constraints'],
    )
  ) {
    throw new ActionHandoffError('INVALID_ACTION_REQUEST')
  }
  if (
    !boundedString(value.requestId, /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, 128) ||
    !Number.isSafeInteger(value.telegramUserId) ||
    Number(value.telegramUserId) <= 0 ||
    !boundedString(value.intentId, /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, 128) ||
    typeof value.expiresAt !== 'number' ||
    !Number.isSafeInteger(value.expiresAt) ||
    value.expiresAt <= now + 60 ||
    value.expiresAt > now + 86_400 ||
    typeof value.asset !== 'string' ||
    value.asset.trim().length < 1 ||
    value.asset.length > 120 ||
    /[\r\n\u0000-\u001f]/.test(value.asset) ||
    !uint(value.amount)
  )
    throw new ActionHandoffError('INVALID_ACTION_REQUEST')

  if (
    !isRecord(value.transaction) ||
    !exactFields(
      value.transaction,
      ['chainId', 'from', 'to', 'nonce', 'value', 'data'],
      ['chainId', 'from', 'to', 'nonce', 'data'],
    )
  ) {
    throw new ActionHandoffError('INVALID_ACTION_TRANSACTION')
  }
  const rawTransaction = value.transaction
  const transactionValue = rawTransaction.value === undefined ? '0' : rawTransaction.value
  if (
    !Number.isSafeInteger(rawTransaction.chainId) ||
    Number(rawTransaction.chainId) <= 0 ||
    typeof rawTransaction.from !== 'string' ||
    !/^0x[0-9a-fA-F]{40}$/.test(rawTransaction.from) ||
    typeof rawTransaction.to !== 'string' ||
    !/^0x[0-9a-fA-F]{40}$/.test(rawTransaction.to) ||
    !uint(rawTransaction.nonce) ||
    !uint(transactionValue) ||
    typeof rawTransaction.data !== 'string' ||
    !/^0x(?:[0-9a-fA-F]{2})*$/.test(rawTransaction.data) ||
    rawTransaction.data.length > 256_002
  ) {
    throw new ActionHandoffError('INVALID_ACTION_TRANSACTION')
  }

  if (
    !isRecord(value.constraints) ||
    !exactFields(
      value.constraints,
      ['minConfirmations', 'finalityRequirement', 'maxToleratedReorgDepth', 'maxGasUsed'],
      ['minConfirmations'],
    )
  ) {
    throw new ActionHandoffError('INVALID_ACTION_CONSTRAINTS')
  }
  const rawConstraints = value.constraints
  const minConfirmations = rawConstraints.minConfirmations
  const finalityRequirement = rawConstraints.finalityRequirement ?? 'CONFIRMATIONS'
  const maxToleratedReorgDepth = rawConstraints.maxToleratedReorgDepth ?? null
  const maxGasUsed = rawConstraints.maxGasUsed ?? null
  if (
    !Number.isSafeInteger(minConfirmations) ||
    Number(minConfirmations) < 0 ||
    Number(minConfirmations) > 10_000 ||
    (finalityRequirement !== 'CONFIRMATIONS' && finalityRequirement !== 'RPC_FINALIZED') ||
    (maxToleratedReorgDepth !== null &&
      (!Number.isSafeInteger(maxToleratedReorgDepth) ||
        Number(maxToleratedReorgDepth) < 0 ||
        Number(maxToleratedReorgDepth) > 9_999)) ||
    (maxGasUsed !== null && !uint(maxGasUsed))
  )
    throw new ActionHandoffError('INVALID_ACTION_CONSTRAINTS')

  const contextCommitments: TelegramActionRequest['contextCommitments'] = []
  if (value.contextCommitments !== undefined) {
    if (!Array.isArray(value.contextCommitments) || value.contextCommitments.length > 16)
      throw new ActionHandoffError('INVALID_ACTION_CONTEXT')
    for (const entry of value.contextCommitments) {
      if (
        !isRecord(entry) ||
        !exactFields(entry, ['namespace', 'algorithm', 'digest'], ['namespace', 'algorithm', 'digest']) ||
        !boundedString(entry.namespace, /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, 128) ||
        (entry.namespace === ACTION_FEE_COMMITMENT_NAMESPACE && options.allowServiceFeeCommitment !== true) ||
        (entry.namespace === TELEGRAM_INSIGHT_ASSESSMENT_COMMITMENT_NAMESPACE && options.allowInsightAssessmentCommitment !== true) ||
        (entry.algorithm !== 'sha256' && entry.algorithm !== 'keccak256') ||
        typeof entry.digest !== 'string' ||
        !/^0x[0-9a-fA-F]{64}$/.test(entry.digest)
      ) {
        throw new ActionHandoffError('INVALID_ACTION_CONTEXT')
      }
      contextCommitments.push({
        namespace: entry.namespace,
        algorithm: entry.algorithm,
        digest: entry.digest.toLowerCase(),
      })
    }
  }

  let insightAssessment: TelegramActionRequest['insightAssessment']
  if (value.insightAssessment !== undefined) {
    if (!isRecord(value.insightAssessment) ||
        !exactFields(value.insightAssessment, ['request', 'decision'], ['request', 'decision']) ||
        !isRecord(value.insightAssessment.request) || !isRecord(value.insightAssessment.decision)) {
      throw new ActionHandoffError('INVALID_INSIGHT_ASSESSMENT_ATTACHMENT')
    }
    if (new TextEncoder().encode(stableJson(value.insightAssessment)).byteLength > 200_000)
      throw new ActionHandoffError('INSIGHT_ASSESSMENT_ATTACHMENT_TOO_LARGE')
    insightAssessment = { request: value.insightAssessment.request, decision: value.insightAssessment.decision }
  }

  const transaction = parseExactCallTransaction({
    chainId: Number(rawTransaction.chainId),
    from: rawTransaction.from,
    to: rawTransaction.to,
    nonce: rawTransaction.nonce,
    value: transactionValue,
    data: rawTransaction.data,
  })
  const constraints: TelegramActionConstraints = {
    minConfirmations: Number(minConfirmations),
    finalityRequirement,
    maxToleratedReorgDepth: maxToleratedReorgDepth === null ? null : Number(maxToleratedReorgDepth),
    maxGasUsed: maxGasUsed === null ? null : String(maxGasUsed),
  }
  let expectedIntentHash: string
  try {
    const intent = buildIntent(
      buildExactCallIntent({
        transaction,
        intentId: value.intentId,
        asset: value.asset.trim(),
        amount: value.amount,
        validUntil: value.expiresAt,
        constraints: {
          minConfirmations: constraints.minConfirmations,
          ...(constraints.finalityRequirement === 'RPC_FINALIZED'
            ? { finalityRequirement: constraints.finalityRequirement }
            : {}),
          ...(constraints.maxToleratedReorgDepth === null
            ? {}
            : { maxToleratedReorgDepth: constraints.maxToleratedReorgDepth }),
          ...(constraints.maxGasUsed === null ? {} : { maxGasUsed: constraints.maxGasUsed }),
        },
        ...(contextCommitments.length ? { contextCommitments } : {}),
      }),
    )
    expectedIntentHash = intent.intentHash
  } catch {
    throw new ActionHandoffError('INVALID_ACTION_INTENT')
  }

  return {
    requestId: value.requestId,
    telegramUserId: Number(value.telegramUserId),
    intentId: value.intentId,
    transaction: {
      chainId: transaction.chainId,
      from: transaction.from.toLowerCase(),
      to: transaction.to.toLowerCase(),
      nonce: String(transaction.nonce),
      value: String(transaction.value ?? '0'),
      data: transaction.data.toLowerCase(),
    },
    asset: value.asset.trim(),
    amount: value.amount,
    expiresAt: value.expiresAt,
    constraints,
    contextCommitments,
    expectedIntentHash,
    ...(insightAssessment ? { insightAssessment } : {}),
  }
}

export async function validateAcceptedAuthorization(
  value: unknown,
  request: TelegramActionRequest,
  pinned: PinnedPriorSealKey,
): Promise<{ authorizationId: string; intentHash: string }> {
  if (!isRecord(value) || !isRecord(value.authorization) || !isRecord(value.acceptance))
    throw new ActionHandoffError('PRIORSEAL_AUTHORIZATION_INVALID')
  const authorization = value.authorization
  const acceptance = value.acceptance
  if (
    authorization.authorizationId !== acceptance.authorizationId ||
    authorization.intentHash !== request.expectedIntentHash ||
    authorization.intentHash !== acceptance.intentHash ||
    acceptance.status !== 'ACCEPTED' ||
    acceptance.issuer !== pinned.issuer ||
    acceptance.keyId !== pinned.keyId ||
    acceptance.authorizationHash !== hashDomainJson(authorization) ||
    !verifyAuthorizationReceipt(acceptance, pinned.publicKeyPem)
  ) {
    throw new ActionHandoffError('PRIORSEAL_AUTHORIZATION_INVALID')
  }
  return validateSubmittedAuthorization(authorization, request)
}

export async function validateSubmittedAuthorization(
  value: unknown,
  request: TelegramActionRequest,
): Promise<{ authorizationId: string; intentHash: string }> {
  if (
    !isRecord(value) ||
    value.schema !== 'priorseal.authorization.v2' ||
    typeof value.authorizationId !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value.authorizationId) ||
    value.intentHash !== request.expectedIntentHash ||
    typeof value.signature !== 'string' ||
    !/^0x[0-9a-fA-F]{130}$/.test(value.signature) ||
    !isRecord(value.authorizer) ||
    !isRecord(value.intent)
  )
    throw new ActionHandoffError('PRIORSEAL_AUTHORIZATION_INVALID')
  const authorization = value
  const authorizer = isRecord(authorization.authorizer) ? authorization.authorizer : null
  const intent = isRecord(authorization.intent) ? authorization.intent : null
  try {
    const signingData = await authorizationSigningData(authorization as Parameters<typeof authorizationSigningData>[0])
    if (!('types' in signingData) || typeof authorization.signature !== 'string')
      throw new Error('unsupported authorization signer')
    const signer = await recoverTypedDataAddress({
      ...signingData,
      signature: authorization.signature as `0x${string}`,
    })
    if (authorizer?.type !== 'eip712' || signer.toLowerCase() !== String(authorizer.address).toLowerCase())
      throw new Error('authorization signer mismatch')
  } catch {
    throw new ActionHandoffError('PRIORSEAL_AUTHORIZATION_INVALID')
  }
  if (!intent) throw new ActionHandoffError('PRIORSEAL_AUTHORIZATION_SCOPE_MISMATCH')
  const expectedIntent = buildIntent(
    buildExactCallIntent({
      transaction: parseExactCallTransaction(request.transaction),
      intentId: request.intentId,
      asset: request.asset,
      amount: request.amount,
      validUntil: request.expiresAt,
      constraints: {
        minConfirmations: request.constraints.minConfirmations,
        ...(request.constraints.finalityRequirement === 'RPC_FINALIZED'
          ? { finalityRequirement: request.constraints.finalityRequirement }
          : {}),
        ...(request.constraints.maxToleratedReorgDepth === null
          ? {}
          : {
              maxToleratedReorgDepth: request.constraints.maxToleratedReorgDepth,
            }),
        ...(request.constraints.maxGasUsed === null ? {} : { maxGasUsed: request.constraints.maxGasUsed }),
      },
      ...(request.contextCommitments.length ? { contextCommitments: request.contextCommitments } : {}),
    }),
  )
  if (hashDomainJson(intent) !== hashDomainJson(expectedIntent)) {
    throw new ActionHandoffError('PRIORSEAL_AUTHORIZATION_SCOPE_MISMATCH')
  }
  return {
    authorizationId: authorization.authorizationId,
    intentHash: request.expectedIntentHash,
  }
}

export async function validatePinnedPriorSealReceipt(
  value: unknown,
  expected: {
    authorizationId: string
    intentHash: string
    txHash: string
    chainId: number
  },
  pinned: PinnedPriorSealKey,
) {
  if (
    !isRecord(value) ||
    value.issuer !== pinned.issuer ||
    value.keyId !== pinned.keyId ||
    value.intentHash !== expected.intentHash ||
    typeof value.receiptId !== 'string' ||
    !isRecord(value.execution) ||
    String(value.execution.txHash).toLowerCase() !== expected.txHash.toLowerCase() ||
    Number(value.execution.chainId) !== expected.chainId ||
    !isRecord(value.authorizationEvidence) ||
    !isRecord(value.authorizationEvidence.authorization) ||
    value.authorizationEvidence.authorization.authorizationId !== expected.authorizationId
  ) {
    throw new ActionHandoffError('PRIORSEAL_RECEIPT_BINDING_INVALID')
  }
  const verified = await verifyReceiptLocally(value, {
    trustedKeys: {
      issuer: pinned.issuer,
      keyId: pinned.keyId,
      algorithm: 'Ed25519',
      publicKey: pinned.publicKeyPem,
      status: 'active',
      validFrom: null,
      validUntil: null,
    },
    expectedAudience: 'priorseal',
  })
  if (!verified.valid) throw new ActionHandoffError(`PRIORSEAL_RECEIPT_${verified.code}`)
  return { receiptId: String(value.receiptId), verification: verified }
}
