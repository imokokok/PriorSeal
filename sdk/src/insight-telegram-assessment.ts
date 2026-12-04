import { hashTypedData, keccak256, toBytes, verifyTypedData } from 'viem'
import type { KeyRegistry as InsightKeyRegistry } from 'verify-insight-receipt'
import { verifyInsightPolymarketGuardDecision } from './insight-polymarket-guard.js'
import { verifyInsightPolymarketMarketAssessmentAttestation } from './insight-polymarket-market-assessment.js'

export const INSIGHT_TELEGRAM_ASSESSMENT_ROLE = 'insight.telegram-assessment'
export const INSIGHT_TELEGRAM_ASSESSMENT_PROFILE = 'insight.telegram-assessment.v1'
export const INSIGHT_TELEGRAM_ASSESSMENT_NAMESPACE = 'insight.telegram-assessment.v1'

const DOMAIN = { name: 'Insight Telegram Read-only Assessment', version: '1' } as const
const TYPES = {
  TelegramScenarioAssessment: [
    { name: 'assessmentHash', type: 'bytes32' },
    { name: 'scenario', type: 'string' },
    { name: 'verdict', type: 'uint8' },
    { name: 'issuedAt', type: 'uint256' },
    { name: 'validUntil', type: 'uint256' },
    { name: 'schemaVersion', type: 'uint256' },
  ],
} as const
const SCENARIO_SCHEMAS: Record<string, string> = {
  base_lending: 'insight.telegram-lending-readonly-assessment.v1',
  hyperliquid_perps: 'insight.telegram-perps-readonly-assessment.v2',
  dex_swap: 'insight.telegram-dex-readonly-assessment.v1',
}
const MAX_VALIDITY_SECONDS = 30 * 86_400
const KALSHI_MAX_VALIDITY_SECONDS = 60
const HASH = /^0x[\da-f]{64}$/i
const ADDRESS = /^0x[\da-f]{40}$/i
const SIGNATURE = /^0x[\da-f]{130}$/i

export type InsightTelegramAssessment = { request: unknown; decision: unknown }
export type InsightTelegramAssessmentVerification = {
  valid: boolean
  signatureValid: boolean
  trusted: boolean
  code: string
  scenario: string | null
  verdict: string | null
  assessmentHash: string | null
  issuedAt: number | null
  validUntil: number | null
  attester: string | null
  keyId: string | null
}
export type InsightTelegramAssessmentOptions = {
  keyRegistry?: unknown
  now?: number
  allowHistorical?: boolean
}

type JsonRecord = Record<string, unknown>
function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function canonicalJson(value: unknown, depth = 0): string {
  if (depth > 64) throw new TypeError('Telegram assessment exceeds canonical JSON depth')
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry, depth + 1)).join(',')}]`
  if (!isRecord(value)) throw new TypeError('Telegram assessment is not canonical JSON')
  const keys = Object.keys(value).sort()
  if (keys.some((key) => ['__proto__', 'prototype', 'constructor'].includes(key))) throw new TypeError('Unsafe Telegram assessment JSON')
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key], depth + 1)}`).join(',')}}`
}

export function normalizeInsightTelegramAssessment(value: InsightTelegramAssessment): InsightTelegramAssessment {
  if (!isRecord(value.request)) return { request: value.request, decision: value.decision }
  const request = { ...value.request }
  if (isRecord(request.input) && typeof request.input.accountAddress === 'string') {
    const input: JsonRecord = { ...request.input, accountAddressHash: keccak256(toBytes(request.input.accountAddress.toLowerCase())) }
    delete input.accountAddress
    return { request: { ...request, input }, decision: value.decision }
  }
  return { request, decision: value.decision }
}

function trustedAttester(registry: unknown, address: string, issuedAt: number): { keyId: string; valid: boolean } | null {
  if (!isRecord(registry)) return null
  if (registry.public_keys !== undefined && registry.keys !== undefined &&
      (!Array.isArray(registry.public_keys) || !Array.isArray(registry.keys) || canonicalJson(registry.public_keys) !== canonicalJson(registry.keys))) return null
  if (registry.revoked_keys !== undefined && registry.revoked !== undefined &&
      (!Array.isArray(registry.revoked_keys) || !Array.isArray(registry.revoked) || canonicalJson(registry.revoked_keys) !== canonicalJson(registry.revoked))) return null
  const keys = registry.public_keys ?? registry.keys
  if (!Array.isArray(keys) || keys.length < 1 || keys.length > 100) return null
  const addresses = new Set<string>()
  const ids = new Set<string>()
  for (const entry of keys) {
    if (!isRecord(entry) || typeof entry.public_key !== 'string' || !ADDRESS.test(entry.public_key) ||
        typeof entry.key_id !== 'string' || !entry.key_id || ids.has(entry.key_id) ||
        addresses.has(entry.public_key.toLowerCase()) || typeof entry.revoked !== 'boolean' ||
        (entry.algorithm !== undefined && entry.algorithm !== 'EIP-712/secp256k1') ||
        (entry.role !== undefined && !['attester', 'sample', 'trail-signer'].includes(String(entry.role))) ||
        typeof entry.validFrom !== 'string' || !Number.isFinite(Date.parse(entry.validFrom)) ||
        (entry.validUntil !== null && (typeof entry.validUntil !== 'string' || !Number.isFinite(Date.parse(entry.validUntil)) ||
          Date.parse(entry.validUntil) < Date.parse(entry.validFrom)))) return null
    addresses.add(entry.public_key.toLowerCase())
    ids.add(entry.key_id)
  }
  const matches = keys.filter((entry) => isRecord(entry) && typeof entry.public_key === 'string' &&
    entry.public_key.toLowerCase() === address.toLowerCase())
  if (matches.length !== 1) return null
  const key = matches[0]
  if (!isRecord(key) || typeof key.key_id !== 'string' || !key.key_id || key.revoked !== false ||
      (key.role !== undefined && key.role !== 'attester') || typeof key.validFrom !== 'string' || !Number.isFinite(Date.parse(key.validFrom)) ||
      (key.validUntil !== null && (typeof key.validUntil !== 'string' || !Number.isFinite(Date.parse(key.validUntil))))) return null
  if (issuedAt < Date.parse(key.validFrom) / 1_000 || (key.validUntil !== null && issuedAt >= Date.parse(key.validUntil) / 1_000)) return null
  const revoked = registry.revoked_keys ?? registry.revoked ?? []
  if (!Array.isArray(revoked) || revoked.some((entry) => !isRecord(entry) || typeof entry.key_id !== 'string' || !entry.key_id) ||
      revoked.some((entry) => isRecord(entry) && entry.key_id === key.key_id)) return null
  return { keyId: key.key_id, valid: true }
}

function result(code: string, values: Partial<InsightTelegramAssessmentVerification> = {}): InsightTelegramAssessmentVerification {
  return {
    valid: false,
    signatureValid: false,
    trusted: false,
    code,
    scenario: null,
    verdict: null,
    assessmentHash: null,
    issuedAt: null,
    validUntil: null,
    attester: null,
    keyId: null,
    ...values,
  }
}

async function verifyScenarioAssessment(
  requestValue: unknown,
  decisionValue: unknown,
  options: InsightTelegramAssessmentOptions,
): Promise<InsightTelegramAssessmentVerification> {
  const normalized = normalizeInsightTelegramAssessment({ request: requestValue, decision: decisionValue })
  requestValue = normalized.request
  if (!isRecord(requestValue) || !isRecord(decisionValue) || !isRecord(decisionValue.assessment) || !isRecord(decisionValue.attestation)) return result('MALFORMED')
  const scenario = decisionValue.scenario
  const assessment = decisionValue.assessment
  const attestation = decisionValue.attestation
  const data = isRecord(attestation.data) ? attestation.data : null
  if (typeof scenario !== 'string' || !SCENARIO_SCHEMAS[scenario] || decisionValue.schema !== 'insight.telegram-scenario-assessment.v2' ||
      assessment.schema !== SCENARIO_SCHEMAS[scenario] || !isRecord(assessment.scope) || assessment.scope.transactionAuthority !== 'none' ||
      canonicalJson(assessment.request) !== canonicalJson(requestValue) || attestation.type !== 'TelegramScenarioAssessment' || !data ||
      data.scenario !== scenario || data.schemaVersion !== 2 || !HASH.test(String(data.assessmentHash)) ||
      !Number.isSafeInteger(data.issuedAt) || !Number.isSafeInteger(data.validUntil) || Number(data.validUntil) <= Number(data.issuedAt) ||
      Number(data.validUntil) - Number(data.issuedAt) > MAX_VALIDITY_SECONDS || !Number.isSafeInteger(data.verdict) ||
      !ADDRESS.test(String(attestation.attester)) || !SIGNATURE.test(String(attestation.signature)) || !HASH.test(String(attestation.uid)) ||
      attestation.signedAt !== new Date(Number(data.issuedAt) * 1_000).toISOString() ||
      attestation.validForSeconds !== Number(data.validUntil) - Number(data.issuedAt) ||
      canonicalJson(attestation.eip712) !== canonicalJson({ domain: DOMAIN, types: TYPES, primaryType: 'TelegramScenarioAssessment' })) return result('MALFORMED')
  const expectedHash = keccak256(toBytes(canonicalJson({ scenario, assessment })))
  const assessmentHash = String(data.assessmentHash).toLowerCase()
  const verdict = assessment.verdict === 'ALLOW' ? 0 : assessment.verdict === 'CAUTION' ? 1 : assessment.verdict === 'BLOCK' ? 2 : -1
  if (expectedHash.toLowerCase() !== assessmentHash || verdict < 0 || data.verdict !== verdict) return result('ASSESSMENT_HASH_MISMATCH')
  const issuedAt = Number(data.issuedAt)
  const validUntil = Number(data.validUntil)
  const now = options.now ?? Math.floor(Date.now() / 1_000)
  if (issuedAt > now + 30) return result('ISSUED_IN_FUTURE')
  const key = trustedAttester(options.keyRegistry, String(attestation.attester), issuedAt)
  const typedData = {
    domain: DOMAIN,
    types: TYPES,
    primaryType: 'TelegramScenarioAssessment' as const,
    message: { assessmentHash: assessmentHash as `0x${string}`, scenario, verdict: verdict as 0 | 1 | 2, issuedAt: BigInt(issuedAt), validUntil: BigInt(validUntil), schemaVersion: 2n },
  }
  if (hashTypedData(typedData).toLowerCase() !== String(attestation.uid).toLowerCase() ||
      !(await verifyTypedData({ ...typedData, address: attestation.attester as `0x${string}`, signature: attestation.signature as `0x${string}` }))) return result('SIGNATURE_INVALID')
  if (!key) return result('SIGNER_UNTRUSTED', { signatureValid: true, scenario, verdict: String(assessment.verdict), assessmentHash, issuedAt, validUntil, attester: String(attestation.attester) })
  const expired = validUntil <= now
  if (expired && !options.allowHistorical) return result('ASSESSMENT_EXPIRED', { signatureValid: true, trusted: true, scenario, verdict: String(assessment.verdict), assessmentHash, issuedAt, validUntil, attester: String(attestation.attester), keyId: key.keyId })
  return result(expired ? 'HISTORICAL_SIGNATURE_VALID' : 'OK', {
    valid: true, signatureValid: true, trusted: true, scenario, verdict: String(assessment.verdict), assessmentHash, issuedAt, validUntil, attester: String(attestation.attester), keyId: key.keyId,
  })
}

/** Verifies signed Telegram assessment attachments without merging Insight and PriorSeal trust roots. */
export async function verifyInsightTelegramAssessment(
  value: unknown,
  options: InsightTelegramAssessmentOptions = {},
): Promise<InsightTelegramAssessmentVerification> {
  if (!isRecord(value) || !Object.hasOwn(value, 'request') || !Object.hasOwn(value, 'decision')) return result('MALFORMED')
  const decision = value.decision
  if (isRecord(decision) && decision.schema === 'insight.telegram-scenario-assessment.v2') {
    return verifyScenarioAssessment(value.request, decision, options)
  }
  if (!isRecord(decision) || !isRecord(decision.attestation) || !isRecord(decision.attestation.data)) return result('UNSUPPORTED_INSIGHT_ASSESSMENT')
  const data = decision.attestation.data
  const actualNow = options.now ?? Math.floor(Date.now() / 1_000)
  if (!Number.isSafeInteger(data.issuedAt) || Number(data.issuedAt) > actualNow + 30) return result('ISSUED_IN_FUTURE')
  const verifierNow = options.allowHistorical ? Number(data.issuedAt) : actualNow
  if (decision.schema === 'insight.polymarket-guard-decision.v1') {
    const guard = isRecord(decision.guard) ? decision.guard : null
    const request = isRecord(value.request) ? value.request : null
    const market = guard && isRecord(guard.market) ? guard.market : null
    if (!guard || !request || !market || typeof request.marketSlug !== 'string' || typeof request.action !== 'string' ||
        request.marketSlug !== market.marketSlug || request.action !== guard.action) return result('REQUEST_BINDING_MISMATCH')
    const verification = await verifyInsightPolymarketGuardDecision(decision, { keyRegistry: options.keyRegistry as InsightKeyRegistry | undefined, now: verifierNow })
    return result(verification.reason, {
      valid: verification.signatureValid && verification.trusted && (options.allowHistorical || verification.valid),
      signatureValid: verification.signatureValid, trusted: verification.trusted, scenario: 'polymarket',
      verdict: isRecord(decision.guard) && typeof decision.guard.verdict === 'string' ? decision.guard.verdict : null,
      assessmentHash: verification.decisionHash, issuedAt: verification.issuedAt, validUntil: verification.validUntil, attester: verification.attester,
    })
  }
  if (decision.schema === 'insight.polymarket-market-assessment-attestation.v1') {
    const assessment = isRecord(decision.assessment) ? decision.assessment : null
    const request = isRecord(value.request) ? value.request : null
    const market = assessment && isRecord(assessment.market) ? assessment.market : null
    const outcome = assessment && isRecord(assessment.outcome) ? assessment.outcome : null
    if (!assessment || !request || !market || !outcome || typeof request.marketId !== 'string' || typeof request.outcome !== 'string' ||
        request.marketId !== market.id || request.outcome !== outcome.name) return result('REQUEST_BINDING_MISMATCH')
    const verification = await verifyInsightPolymarketMarketAssessmentAttestation(decision, { keyRegistry: options.keyRegistry as InsightKeyRegistry | undefined, now: verifierNow })
    return result(verification.reason, {
      valid: verification.signatureValid && verification.trusted && (options.allowHistorical || verification.valid),
      signatureValid: verification.signatureValid, trusted: verification.trusted, scenario: 'polymarket',
      verdict: isRecord(decision.assessment) && typeof decision.assessment.verdict === 'string' ? decision.assessment.verdict : null,
      assessmentHash: verification.assessmentHash, issuedAt: verification.issuedAt, validUntil: verification.validUntil, attester: verification.attester,
    })
  }
  if (decision.schema === 'insight.kalshi-guard-decision.v1') {
    const guard = isRecord(decision.guard) ? decision.guard : null
    const attestation = isRecord(decision.attestation) ? decision.attestation : null
    const data = attestation && isRecord(attestation.data) ? attestation.data : null
    const request = isRecord(value.request) ? value.request : null
    const market = guard && isRecord(guard.market) ? guard.market : null
    const marketTicker = request?.marketTicker
    const action = request?.action
    const timing = guard && isRecord(guard.timing) ? guard.timing : null
    if (!guard || !attestation || !data || typeof marketTicker !== 'string' || !marketTicker ||
        (action !== 'buy_yes' && action !== 'buy_no') || guard.schema !== 'insight.kalshi-guard.v2' ||
        guard.protocolId !== 'kalshi-prediction-mainnet' || !market || market.ticker !== marketTicker || guard.action !== action ||
        !isRecord(guard.scope) || guard.scope.venue !== 'kalshi' || guard.scope.transactionAuthority !== 'none' ||
        !HASH.test(String(decision.decisionHash)) || attestation.type !== 'KalshiGuardDecision' || attestation.schemaVersion !== 1 ||
        !ADDRESS.test(String(attestation.attester)) || !SIGNATURE.test(String(attestation.signature)) || !HASH.test(String(attestation.uid)) ||
        !HASH.test(String(data.assessmentHash)) || data.marketTicker !== marketTicker || data.action !== action ||
        !Number.isSafeInteger(data.issuedAt) || !Number.isSafeInteger(data.validUntil)) return result('MALFORMED')
    const issuedAt = Number(data.issuedAt)
    const validUntil = Number(data.validUntil)
    const verdict = guard.verdict === 'ALLOW' ? 0 : guard.verdict === 'CAUTION' ? 1 : guard.verdict === 'BLOCK' ? 2 : -1
    const guardHash = keccak256(toBytes(canonicalJson(guard)))
    if (verdict < 0 || data.verdict !== verdict || data.schemaVersion !== 1 || guardHash.toLowerCase() !== String(decision.decisionHash).toLowerCase() ||
        guardHash.toLowerCase() !== String(data.assessmentHash).toLowerCase() || validUntil <= issuedAt || validUntil - issuedAt > KALSHI_MAX_VALIDITY_SECONDS ||
        attestation.signedAt !== new Date(issuedAt * 1_000).toISOString() ||
        !timing || !Number.isSafeInteger(timing.evaluatedAtMs) || Number(timing.evaluatedAtMs) < 0 ||
        issuedAt < Math.floor(Number(timing.evaluatedAtMs) / 1_000) ||
        validUntil > Math.floor(Number(timing.evaluatedAtMs) / 1_000) + KALSHI_MAX_VALIDITY_SECONDS) return result('ASSESSMENT_HASH_MISMATCH')
    const key = trustedAttester(options.keyRegistry, String(attestation.attester), issuedAt)
    const kalshiDomain = { name: 'Insight Kalshi Guard', version: '1', chainId: 1 } as const
    const kalshiTypes = { KalshiGuardDecision: [
      { name: 'assessmentHash', type: 'bytes32' }, { name: 'protocolId', type: 'string' }, { name: 'marketTicker', type: 'string' },
      { name: 'action', type: 'string' }, { name: 'verdict', type: 'uint8' }, { name: 'issuedAt', type: 'uint256' },
      { name: 'validUntil', type: 'uint256' }, { name: 'schemaVersion', type: 'uint256' },
    ] } as const
    if (canonicalJson(attestation.eip712) !== canonicalJson({ domain: kalshiDomain, types: kalshiTypes, primaryType: 'KalshiGuardDecision' })) return result('MALFORMED')
    const typedData = { domain: kalshiDomain, types: kalshiTypes, primaryType: 'KalshiGuardDecision' as const,
      message: { assessmentHash: String(data.assessmentHash) as `0x${string}`, protocolId: 'kalshi-prediction-mainnet', marketTicker,
        action, verdict: verdict as 0 | 1 | 2, issuedAt: BigInt(issuedAt), validUntil: BigInt(validUntil), schemaVersion: 1n } }
    if (hashTypedData(typedData).toLowerCase() !== String(attestation.uid).toLowerCase() ||
        !(await verifyTypedData({ ...typedData, address: String(attestation.attester) as `0x${string}`, signature: String(attestation.signature) as `0x${string}` }))) return result('SIGNATURE_INVALID')
    const actualNow = options.now ?? Math.floor(Date.now() / 1_000)
    if (issuedAt > actualNow + 5 || (validUntil <= actualNow && !options.allowHistorical)) return result('ASSESSMENT_EXPIRED', { signatureValid: true, trusted: Boolean(key), scenario: 'kalshi', verdict: String(guard.verdict), assessmentHash: guardHash, issuedAt, validUntil, attester: String(attestation.attester), keyId: key?.keyId ?? null })
    if (!key) return result('SIGNER_UNTRUSTED', { signatureValid: true, scenario: 'kalshi', verdict: String(guard.verdict), assessmentHash: guardHash, issuedAt, validUntil, attester: String(attestation.attester) })
    return result(validUntil <= actualNow ? 'HISTORICAL_SIGNATURE_VALID' : 'OK', { valid: true, signatureValid: true, trusted: true, scenario: 'kalshi', verdict: String(guard.verdict), assessmentHash: guardHash, issuedAt, validUntil, attester: String(attestation.attester), keyId: key.keyId })
  }
  return result('UNSUPPORTED_INSIGHT_ASSESSMENT')
}
