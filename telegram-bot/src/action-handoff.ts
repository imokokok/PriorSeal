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

export type TelegramActionRequest = {
  requestId: string
  telegramUserId: number
  intentId: string
  transaction: { chainId: number; from: string; to: string; nonce: string; value: string; data: string }
  asset: string
  amount: string
  expiresAt: number
  constraints: TelegramActionConstraints
  contextCommitments: Array<{ namespace: string; algorithm: 'sha256' | 'keccak256'; digest: string }>
  expectedIntentHash: string
}

export type PinnedPriorSealKey = { issuer: string; keyId: string; publicKeyPem: string }

export class ActionHandoffError extends Error {
  readonly code: string

  constructor(code: string) {
    super(code)
    this.code = code
    this.name = 'ActionHandoffError'
  }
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
  if (chainIds.some((chainId) => !Number.isSafeInteger(chainId)) || new Set(chainIds).size !== chainIds.length) return null
  return chainIds
}

export async function parseTelegramActionRequest(value: unknown, now: number): Promise<TelegramActionRequest> {
  if (!isRecord(value) || !exactFields(value,
    ['requestId', 'telegramUserId', 'intentId', 'transaction', 'asset', 'amount', 'expiresAt', 'constraints', 'contextCommitments'],
    ['requestId', 'telegramUserId', 'intentId', 'transaction', 'asset', 'amount', 'expiresAt', 'constraints'])) {
    throw new ActionHandoffError('INVALID_ACTION_REQUEST')
  }
  if (!boundedString(value.requestId, /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, 128) ||
      !Number.isSafeInteger(value.telegramUserId) || Number(value.telegramUserId) <= 0 ||
      !boundedString(value.intentId, /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, 128) ||
      typeof value.expiresAt !== 'number' || !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= now + 60 || value.expiresAt > now + 86_400 ||
      typeof value.asset !== 'string' || value.asset.trim().length < 1 || value.asset.length > 120 || /[\r\n\u0000-\u001f]/.test(value.asset) ||
      !uint(value.amount)) throw new ActionHandoffError('INVALID_ACTION_REQUEST')

  if (!isRecord(value.transaction) || !exactFields(value.transaction,
      ['chainId', 'from', 'to', 'nonce', 'value', 'data'], ['chainId', 'from', 'to', 'nonce', 'data'])) {
    throw new ActionHandoffError('INVALID_ACTION_TRANSACTION')
  }
  const rawTransaction = value.transaction
  const transactionValue = rawTransaction.value === undefined ? '0' : rawTransaction.value
  if (!Number.isSafeInteger(rawTransaction.chainId) || Number(rawTransaction.chainId) <= 0 ||
      typeof rawTransaction.from !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(rawTransaction.from) ||
      typeof rawTransaction.to !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(rawTransaction.to) ||
      !uint(rawTransaction.nonce) || !uint(transactionValue) ||
      typeof rawTransaction.data !== 'string' || !/^0x(?:[0-9a-fA-F]{2})*$/.test(rawTransaction.data) || rawTransaction.data.length > 256_002) {
    throw new ActionHandoffError('INVALID_ACTION_TRANSACTION')
  }

  if (!isRecord(value.constraints) || !exactFields(value.constraints,
      ['minConfirmations', 'finalityRequirement', 'maxToleratedReorgDepth', 'maxGasUsed'], ['minConfirmations'])) {
    throw new ActionHandoffError('INVALID_ACTION_CONSTRAINTS')
  }
  const rawConstraints = value.constraints
  const minConfirmations = rawConstraints.minConfirmations
  const finalityRequirement = rawConstraints.finalityRequirement ?? 'CONFIRMATIONS'
  const maxToleratedReorgDepth = rawConstraints.maxToleratedReorgDepth ?? null
  const maxGasUsed = rawConstraints.maxGasUsed ?? null
  if (!Number.isSafeInteger(minConfirmations) || Number(minConfirmations) < 0 || Number(minConfirmations) > 10_000 ||
      (finalityRequirement !== 'CONFIRMATIONS' && finalityRequirement !== 'RPC_FINALIZED') ||
      (maxToleratedReorgDepth !== null && (!Number.isSafeInteger(maxToleratedReorgDepth) || Number(maxToleratedReorgDepth) < 0 || Number(maxToleratedReorgDepth) > 9_999)) ||
      (maxGasUsed !== null && !uint(maxGasUsed))) throw new ActionHandoffError('INVALID_ACTION_CONSTRAINTS')

  const contextCommitments: TelegramActionRequest['contextCommitments'] = []
  if (value.contextCommitments !== undefined) {
    if (!Array.isArray(value.contextCommitments) || value.contextCommitments.length > 16) throw new ActionHandoffError('INVALID_ACTION_CONTEXT')
    for (const entry of value.contextCommitments) {
      if (!isRecord(entry) || !exactFields(entry, ['namespace', 'algorithm', 'digest'], ['namespace', 'algorithm', 'digest']) ||
          !boundedString(entry.namespace, /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, 128) ||
          (entry.algorithm !== 'sha256' && entry.algorithm !== 'keccak256') ||
          typeof entry.digest !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(entry.digest)) {
        throw new ActionHandoffError('INVALID_ACTION_CONTEXT')
      }
      contextCommitments.push({ namespace: entry.namespace, algorithm: entry.algorithm, digest: entry.digest.toLowerCase() })
    }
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
    const intent = buildIntent(buildExactCallIntent({
      transaction,
      intentId: value.intentId,
      asset: value.asset.trim(),
      amount: value.amount,
      validUntil: value.expiresAt,
      constraints: {
        minConfirmations: constraints.minConfirmations,
        ...(constraints.finalityRequirement === 'RPC_FINALIZED' ? { finalityRequirement: constraints.finalityRequirement } : {}),
        ...(constraints.maxToleratedReorgDepth === null ? {} : { maxToleratedReorgDepth: constraints.maxToleratedReorgDepth }),
        ...(constraints.maxGasUsed === null ? {} : { maxGasUsed: constraints.maxGasUsed }),
      },
      ...(contextCommitments.length ? { contextCommitments } : {}),
    }))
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
  }
}

export async function validateAcceptedAuthorization(
  value: unknown,
  request: TelegramActionRequest,
  pinned: PinnedPriorSealKey,
): Promise<{ authorizationId: string; intentHash: string }> {
  if (!isRecord(value) || !isRecord(value.authorization) || !isRecord(value.acceptance)) throw new ActionHandoffError('PRIORSEAL_AUTHORIZATION_INVALID')
  const authorization = value.authorization
  const acceptance = value.acceptance
  if (authorization.authorizationId !== acceptance.authorizationId ||
      authorization.intentHash !== request.expectedIntentHash ||
      authorization.intentHash !== acceptance.intentHash ||
      acceptance.status !== 'ACCEPTED' || acceptance.issuer !== pinned.issuer || acceptance.keyId !== pinned.keyId ||
      acceptance.authorizationHash !== hashDomainJson(authorization) ||
      !verifyAuthorizationReceipt(acceptance, pinned.publicKeyPem)) {
    throw new ActionHandoffError('PRIORSEAL_AUTHORIZATION_INVALID')
  }
  const authorizer = isRecord(authorization.authorizer) ? authorization.authorizer : null
  const intent = isRecord(authorization.intent) ? authorization.intent : null
  try {
    const signingData = await authorizationSigningData(authorization as Parameters<typeof authorizationSigningData>[0])
    if (!('types' in signingData) || typeof authorization.signature !== 'string') throw new Error('unsupported authorization signer')
    const signer = await recoverTypedDataAddress({ ...signingData, signature: authorization.signature as `0x${string}` })
    if (authorizer?.type !== 'eip712' || signer.toLowerCase() !== String(authorizer.address).toLowerCase()) throw new Error('authorization signer mismatch')
  } catch {
    throw new ActionHandoffError('PRIORSEAL_AUTHORIZATION_INVALID')
  }
  if (!intent) throw new ActionHandoffError('PRIORSEAL_AUTHORIZATION_SCOPE_MISMATCH')
  const expectedIntent = buildIntent(buildExactCallIntent({
    transaction: parseExactCallTransaction(request.transaction),
    intentId: request.intentId,
    asset: request.asset,
    amount: request.amount,
    validUntil: request.expiresAt,
    constraints: {
      minConfirmations: request.constraints.minConfirmations,
      ...(request.constraints.finalityRequirement === 'RPC_FINALIZED' ? { finalityRequirement: request.constraints.finalityRequirement } : {}),
      ...(request.constraints.maxToleratedReorgDepth === null ? {} : { maxToleratedReorgDepth: request.constraints.maxToleratedReorgDepth }),
      ...(request.constraints.maxGasUsed === null ? {} : { maxGasUsed: request.constraints.maxGasUsed }),
    },
    ...(request.contextCommitments.length ? { contextCommitments: request.contextCommitments } : {}),
  }))
  if (hashDomainJson(intent) !== hashDomainJson(expectedIntent)) {
    throw new ActionHandoffError('PRIORSEAL_AUTHORIZATION_SCOPE_MISMATCH')
  }
  return { authorizationId: String(authorization.authorizationId), intentHash: request.expectedIntentHash }
}

export async function validatePinnedPriorSealReceipt(
  value: unknown,
  expected: { authorizationId: string; intentHash: string; txHash: string; chainId: number },
  pinned: PinnedPriorSealKey,
) {
  if (!isRecord(value) || value.issuer !== pinned.issuer || value.keyId !== pinned.keyId ||
      value.intentHash !== expected.intentHash || typeof value.receiptId !== 'string' ||
      !isRecord(value.execution) || String(value.execution.txHash).toLowerCase() !== expected.txHash.toLowerCase() ||
      Number(value.execution.chainId) !== expected.chainId || !isRecord(value.authorizationEvidence) ||
      !isRecord(value.authorizationEvidence.authorization) || value.authorizationEvidence.authorization.authorizationId !== expected.authorizationId) {
    throw new ActionHandoffError('PRIORSEAL_RECEIPT_BINDING_INVALID')
  }
  const verified = await verifyReceiptLocally(value, {
    trustedKeys: { issuer: pinned.issuer, keyId: pinned.keyId, algorithm: 'Ed25519', publicKey: pinned.publicKeyPem, status: 'active', validFrom: null, validUntil: null },
    expectedAudience: 'priorseal',
  })
  if (!verified.valid) throw new ActionHandoffError(`PRIORSEAL_RECEIPT_${verified.code}`)
  return { receiptId: String(value.receiptId), verification: verified }
}
