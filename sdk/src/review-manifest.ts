import type { KeyEntry, VerificationBundle } from './types.js'
import { hashJson } from './verifier-core.js'
import { verifyVerificationBundleLocally, type LocalVerifierOptions, type LocalVerificationResult } from './verifier.js'

export type TrustProfile = {
  schema: 'priorseal.trust-profile.v1'
  id?: string
  name?: string
  issuer: string
  audience: string
  keys: KeyEntry[]
  source: string
  confirmedAt: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Parsing never confers trust: the caller must confirm the source independently. */
export function parseTrustProfile(input: unknown): TrustProfile {
  const allowed = new Set(['schema', 'id', 'name', 'issuer', 'audience', 'keys', 'source', 'confirmedAt'])
  if (!isRecord(input) || Object.keys(input).some(key => !allowed.has(key)) ||
    input.schema !== 'priorseal.trust-profile.v1' ||
    typeof input.issuer !== 'string' || !input.issuer.trim() ||
    typeof input.audience !== 'string' || !input.audience.trim() ||
    typeof input.source !== 'string' || !input.source.trim() ||
    !Number.isSafeInteger(input.confirmedAt) || Number(input.confirmedAt) < 0 ||
    !Array.isArray(input.keys) || !input.keys.length || input.keys.length > 100 ||
    (input.name !== undefined && typeof input.name !== 'string') ||
    (input.id !== undefined && typeof input.id !== 'string')) throw new TypeError('Invalid trust profile')
  const profile = input as TrustProfile
  const ids = new Set<string>()
  for (const key of profile.keys) {
    if (!isRecord(key) || key.issuer !== profile.issuer ||
      typeof key.keyId !== 'string' || !key.keyId || ids.has(key.keyId) ||
      key.algorithm !== 'Ed25519' ||
      typeof key.publicKey !== 'string' || !key.publicKey.includes('BEGIN PUBLIC KEY') ||
      typeof key.status !== 'string' || !['active', 'retired', 'revoked'].includes(key.status)) throw new TypeError('Invalid or ambiguous trust key')
    ids.add(key.keyId)
    for (const time of [key.validFrom, key.validUntil]) {
      if (time !== null && (!Number.isSafeInteger(time) || Number(time) < 0)) throw new TypeError('Invalid key time window')
    }
    if (key.validFrom !== null && key.validUntil !== null && key.validFrom > key.validUntil) throw new TypeError('Invalid key time window')
  }
  return structuredClone(profile)
}

export type ReviewAttachmentInput = { id: string; role: string; profile: string; rawJson: string }
export type ReviewAttachment = ReviewAttachmentInput & { sha256: string }
export type ReviewManifest = {
  schema: 'priorseal.review-manifest.v1'
  bundle: VerificationBundle
  attachments: ReviewAttachment[]
  expectedTxHash: string | null
  assembledAt: number
  manifestHash: string
}
export type ReviewArtifactResult = {
  id: string
  role: string
  profile: string
  integrityValid: boolean
  signatureValid: null
  trusted: null
  code: string
}
export type ReviewResult = {
  valid: boolean
  code: string
  verificationOrigin: 'local'
  priorSeal: LocalVerificationResult
  artifacts: ReviewArtifactResult[]
  relations: { transaction: boolean | null }
  requiredExternalChecks: LocalVerificationResult['requiredExternalChecks']
  unverified: string[]
}

const txHashPattern = /^0x[0-9a-fA-F]{64}$/
const MAX_ATTACHMENT_BYTES = 512 * 1024

function validateAttachments(attachments: ReviewAttachmentInput[]) {
  if (!Array.isArray(attachments) || attachments.length > 32) throw new TypeError('At most 32 evidence attachments are allowed')
  const ids = new Set<string>()
  for (const attachment of attachments) {
    if (!attachment || !/^[A-Za-z0-9._:-]{1,128}$/.test(attachment.id) || ids.has(attachment.id) ||
      typeof attachment.profile !== 'string' || !attachment.profile || attachment.profile.length > 128 ||
      typeof attachment.role !== 'string' || !attachment.role || attachment.role.length > 128 ||
      typeof attachment.rawJson !== 'string' || new TextEncoder().encode(attachment.rawJson).length > MAX_ATTACHMENT_BYTES) throw new TypeError('Invalid evidence attachment')
    ids.add(attachment.id)
    JSON.parse(attachment.rawJson)
  }
}

async function hashBytes(raw: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Preserves external evidence bytes without interpreting its domain-specific claims. */
export async function buildReviewManifest(input: { bundle: VerificationBundle; attachments?: ReviewAttachmentInput[]; expectedTxHash?: string; assembledAt?: number }): Promise<ReviewManifest> {
  if (!isRecord(input.bundle) || input.bundle.schema !== 'priorseal.verification-bundle.v1' ||
    !isRecord(input.bundle.receipt) || !isRecord(input.bundle.receipt.execution)) throw new TypeError('A native verification bundle is required')
  const attachments = input.attachments ?? []
  validateAttachments(attachments)
  const receiptTxHash = input.bundle.receipt.execution.txHash
  const expectedTxHash = input.expectedTxHash ?? (typeof receiptTxHash === 'string' ? receiptTxHash : null)
  if (expectedTxHash !== null && (typeof expectedTxHash !== 'string' || !txHashPattern.test(expectedTxHash))) throw new TypeError('Invalid expected transaction hash')
  const assembledAt = input.assembledAt ?? Math.floor(Date.now() / 1000)
  if (!Number.isSafeInteger(assembledAt) || assembledAt < 0) throw new TypeError('Invalid assembly time')
  const content = {
    schema: 'priorseal.review-manifest.v1' as const,
    bundle: structuredClone(input.bundle),
    attachments: await Promise.all(attachments.map(async item => ({ ...item, sha256: await hashBytes(item.rawJson) }))),
    expectedTxHash,
    assembledAt,
  }
  return { ...content, manifestHash: await hashJson(content) }
}

/** Verifies PriorSeal evidence and attachment integrity; external claims remain unverified. */
export async function verifyReviewManifestLocally(manifest: ReviewManifest, options: LocalVerifierOptions = {}): Promise<ReviewResult> {
  const empty: LocalVerificationResult = { valid: false, code: 'INVALID_REVIEW_MANIFEST', verificationScope: 'LOCAL_COMPLETE', requiredExternalChecks: [] }
  const result: ReviewResult = {
    valid: false,
    code: 'INVALID_REVIEW_MANIFEST',
    verificationOrigin: 'local',
    priorSeal: empty,
    artifacts: [],
    relations: { transaction: null },
    requiredExternalChecks: [],
    unverified: [],
  }
  try {
    if (!isRecord(manifest) || manifest.schema !== 'priorseal.review-manifest.v1' ||
      !Number.isSafeInteger(manifest.assembledAt) || manifest.assembledAt < 0 ||
      typeof manifest.manifestHash !== 'string' || !/^[0-9a-f]{64}$/.test(manifest.manifestHash) ||
      (manifest.expectedTxHash !== null && (typeof manifest.expectedTxHash !== 'string' || !txHashPattern.test(manifest.expectedTxHash)))) return result
    validateAttachments(manifest.attachments)
    const { manifestHash, ...content } = manifest
    if (await hashJson(content) !== manifestHash) return { ...result, code: 'MANIFEST_HASH_MISMATCH' }

    result.priorSeal = await verifyVerificationBundleLocally(manifest.bundle, options)
    result.requiredExternalChecks = result.priorSeal.requiredExternalChecks
    const receiptTxHash = manifest.bundle.receipt.execution.txHash
    result.relations.transaction = manifest.expectedTxHash === null ? null :
      typeof receiptTxHash === 'string' && manifest.expectedTxHash.toLowerCase() === receiptTxHash.toLowerCase()

    for (const attachment of manifest.attachments) {
      const integrityValid = await hashBytes(attachment.rawJson) === attachment.sha256
      result.artifacts.push({
        id: attachment.id,
        role: attachment.role,
        profile: attachment.profile,
        integrityValid,
        signatureValid: null,
        trusted: null,
        code: integrityValid ? 'PRESERVED_EXTERNAL_EVIDENCE_NOT_INTERPRETED' : 'ARTIFACT_HASH_MISMATCH',
      })
    }
    result.unverified = result.artifacts.filter(artifact => !artifact.integrityValid).map(artifact => artifact.id)
    result.valid = result.priorSeal.valid && result.relations.transaction !== false && result.unverified.length === 0
    result.code = !result.priorSeal.valid ? result.priorSeal.code :
      result.relations.transaction === false ? 'EVIDENCE_RELATION_MISMATCH' :
      result.unverified.length ? 'ARTIFACT_HASH_MISMATCH' : 'OK'
    return result
  } catch {
    return result
  }
}
