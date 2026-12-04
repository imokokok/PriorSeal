import { parseContextCommitments } from './exact-call.js'
import { executionCommerceCommitment, type ExecutionCommerceTerms } from './execution-commerce.js'
import type { ContextCommitment, HyperliquidSpotIocOrder, HyperliquidPerpIocOrder, HyperliquidOutcomeIocOrder, Intent } from './types.js'

export const HYPERLIQUID_MAINNET_CHAIN_REF = 'hyperliquid:mainnet'
export const HYPERLIQUID_SPOT_IOC_PROFILE = 'priorseal.execution-profile.hyperliquid-spot-ioc.v1'
export const HYPERLIQUID_SPOT_IOC_ACTION = 'HYPERLIQUID_SPOT_IOC_ORDER'
export const HYPERLIQUID_PERP_IOC_PROFILE = 'priorseal.execution-profile.hyperliquid-perp-ioc.v1'
export const HYPERLIQUID_PERP_IOC_ACTION = 'HYPERLIQUID_PERP_IOC_ORDER'
export const HYPERLIQUID_OUTCOME_IOC_PROFILE = 'priorseal.execution-profile.hyperliquid-outcome-ioc.v1'
export const HYPERLIQUID_OUTCOME_IOC_ACTION = 'HYPERLIQUID_OUTCOME_IOC_ORDER'
export const HYPERLIQUID_TESTNET_CHAIN_REF = 'hyperliquid:testnet'
export const HYPERLIQUID_MAX_SPOT_IOC_LIFETIME_MS = 5 * 60_000
export const HYPERLIQUID_OUTCOME_ASSET_ID_MIN = 100_000_000
/** Hyperliquid documents a 1% builder-fee ceiling for spot quote/collateral sides. */
export const HYPERLIQUID_MAX_SPOT_BUILDER_FEE_TENTHS_BPS = 1_000

export type HyperliquidInsightAssessmentKind = 'hip3' | 'hip4'
export type HyperliquidInsightAssessmentDigest = Pick<ContextCommitment, 'algorithm' | 'digest'>

/** Bind the digest of a canonical Insight HIP-3/HIP-4 assessment into an intent. */
export function hyperliquidInsightAssessmentCommitment(
  kind: HyperliquidInsightAssessmentKind,
  assessment: HyperliquidInsightAssessmentDigest
): ContextCommitment {
  if (kind !== 'hip3' && kind !== 'hip4') throw new TypeError('Hyperliquid assessment kind is invalid')
  const commitment = {
    namespace: `insight.hyperliquid.${kind}-assessment.v1`,
    algorithm: assessment.algorithm,
    digest: assessment.digest,
  }
  return parseContextCommitments([commitment])[0]!
}

/** Bind a HIP-4 settlement-check digest into an intent; this commits bytes, not their truth or provenance. */
export function hyperliquidInsightOutcomeSettlementCommitment(
  settlement: HyperliquidInsightAssessmentDigest
): ContextCommitment {
  const commitment = {
    namespace: 'insight.hyperliquid.hip4-settlement.v1',
    algorithm: settlement.algorithm,
    digest: settlement.digest,
  }
  return parseContextCommitments([commitment])[0]!
}

function assessmentContextCommitments(
  kind: HyperliquidInsightAssessmentKind,
  existing: ContextCommitment[] | undefined,
  assessment: HyperliquidInsightAssessmentDigest | undefined,
  outcomeSettlement?: HyperliquidInsightAssessmentDigest
): ContextCommitment[] | undefined {
  if (!existing && !assessment && !outcomeSettlement) return undefined
  return parseContextCommitments([
    ...(existing ?? []),
    ...(assessment ? [hyperliquidInsightAssessmentCommitment(kind, assessment)] : []),
    ...(outcomeSettlement ? [hyperliquidInsightOutcomeSettlementCommitment(outcomeSettlement)] : []),
  ])
}

export type HyperliquidSpotBuilderFeePolicy = {
  builder: string
  feeTenthsOfBasisPoint: number
  maximumFeeTenthsOfBasisPoint?: number
}

export type HyperliquidBuilderFeeApproval = {
  schema: 'priorseal.hyperliquid-builder-fee-approval.v1'
  venue: 'hyperliquid'
  network: 'hyperliquid:mainnet'
  builder: string
  maximumFeeTenthsOfBasisPoint: number
  maximumFeeRate: string
  unsignedExchangeAction: { type: 'approveBuilderFee'; builder: string; maxFeeRate: string }
  caveats: string[]
}

export type HyperliquidSpotIocIntentInput = {
  intentId: string
  /** Hyperliquid main account. This first profile requires it to be the delegate executor too. */
  account: string
  /** PriorSeal policy counter in unsigned atomic units; the exact base size is committed separately. */
  amount: bigint | number | string
  assetId: number
  isBuy: boolean
  limitPrice: string
  size: string
  clientOrderId: string
  /** Hyperliquid action nonce in epoch milliseconds. */
  nonce: bigint | number | string
  /** Hyperliquid action expiry in epoch milliseconds. */
  expiresAfter: number
  /** PriorSeal validity in Unix seconds; it cannot outlive `expiresAfter`. */
  validUntil: number
  contextCommitments?: ContextCommitment[]
  constraints?: Intent['constraints']
}

/**
 * Build a non-custodial, observation-only HyperCore spot IOC authorization
 * intent. This helper never produces an exchange action signature or submits
 * an order to Hyperliquid.
 */
export function buildHyperliquidSpotIocIntent(input: HyperliquidSpotIocIntentInput): Intent {
  identifier(input.intentId, 'intentId')
  const account = address(input.account, 'account')
  const order: HyperliquidSpotIocOrder = {
    assetId: assetId(input.assetId),
    isBuy: boolean(input.isBuy, 'isBuy'),
    limitPrice: decimal(input.limitPrice, 'limitPrice', false),
    size: decimal(input.size, 'size', true),
    timeInForce: 'Ioc',
    clientOrderId: cloid(input.clientOrderId),
    expiresAfter: milliseconds(input.expiresAfter, 'expiresAfter'),
  }
  const nonce = milliseconds(input.nonce, 'nonce').toString(10)
  if (BigInt(nonce) >= BigInt(order.expiresAfter)) throw new TypeError('expiresAfter must be later than nonce')
  if (BigInt(order.expiresAfter) - BigInt(nonce) > BigInt(HYPERLIQUID_MAX_SPOT_IOC_LIFETIME_MS)) throw new TypeError(`expiresAfter must be within ${HYPERLIQUID_MAX_SPOT_IOC_LIFETIME_MS}ms of nonce`)
  if (!Number.isSafeInteger(input.validUntil) || input.validUntil <= 0 || input.validUntil > Math.floor(order.expiresAfter / 1000)) throw new TypeError('validUntil must be positive Unix seconds no later than expiresAfter')
  validateConstraints(input.constraints)
  return {
    schema: 'priorseal.intent.v2',
    executionProfile: HYPERLIQUID_SPOT_IOC_PROFILE,
    intentId: input.intentId,
    chainId: 0,
    chainRef: HYPERLIQUID_MAINNET_CHAIN_REF,
    action: HYPERLIQUID_SPOT_IOC_ACTION,
    asset: `hyperliquid:mainnet/spot:${order.assetId}`,
    amount: uintString(input.amount, 'amount'),
    sender: account,
    recipient: account,
    validUntil: input.validUntil,
    nonce,
    hyperliquidOrder: order,
    ...(input.contextCommitments ? { contextCommitments: parseContextCommitments(input.contextCommitments) } : {}),
    ...(input.constraints ? { constraints: input.constraints } : {}),
  }
}

export type HyperliquidPerpIocIntentInput = HyperliquidSpotIocIntentInput & {
  coin: string
  /** Optional digest of the canonical Insight HIP-3 assessment used by the caller. */
  insightAssessment?: HyperliquidInsightAssessmentDigest
  /** Required with `dexIndex` and `marketIndex` for a HIP-3 asset id. */
  dex?: string
  /** Index in the `perpDexs` Info response; omitted for the first perp DEX. */
  dexIndex?: number
  /** Index in that DEX's `meta.universe`; omitted for the first perp DEX. */
  marketIndex?: number
}

/** Build a mainnet perps intent, including HIP-3 DEX identity when applicable. */
export function buildHyperliquidPerpIocIntent(input: HyperliquidPerpIocIntentInput): Intent {
  identifier(input.intentId, 'intentId')
  const account = address(input.account, 'account')
  const coin = boundedCoin(input.coin, 'coin')
  const assetId = positiveInteger(input.assetId, 'assetId', 0, HYPERLIQUID_OUTCOME_ASSET_ID_MIN - 1)
  const dex = input.dex === undefined ? undefined : boundedDex(input.dex)
  const hasDexIndexes = input.dexIndex !== undefined || input.marketIndex !== undefined
  let dexIndex: number | undefined
  let marketIndex: number | undefined
  if (dex) {
    if (input.dexIndex === undefined || input.marketIndex === undefined) throw new TypeError('HIP-3 intent requires dexIndex and marketIndex from reviewed market metadata')
    dexIndex = positiveInteger(input.dexIndex, 'dexIndex', 1, 10_000)
    marketIndex = positiveInteger(input.marketIndex, 'marketIndex', 0, 10_000)
    if (assetId !== 100_000 + dexIndex * 10_000 + marketIndex) throw new TypeError('HIP-3 assetId must match its DEX and market indexes')
  } else if (hasDexIndexes) {
    throw new TypeError('dexIndex and marketIndex require a HIP-3 dex')
  }
  if (assetId >= 100_000 && !dex) throw new TypeError('HIP-3 assetId requires an explicit dex')
  if (dex && assetId < 100_000) throw new TypeError('HIP-3 assetId must be in the builder-deployed perp range')
  if (dex && !coin.startsWith(`${dex}:`)) throw new TypeError('HIP-3 coin must include its matching DEX prefix')
  if (!dex && coin.includes(':')) throw new TypeError('A DEX-qualified coin requires dex')
  const order: HyperliquidPerpIocOrder = {
    assetId,
    isBuy: boolean(input.isBuy, 'isBuy'),
    limitPrice: decimal(input.limitPrice, 'limitPrice', false),
    size: decimal(input.size, 'size', true),
    timeInForce: 'Ioc',
    clientOrderId: cloid(input.clientOrderId),
    expiresAfter: milliseconds(input.expiresAfter, 'expiresAfter'),
    marketKind: 'perp',
    coin,
    ...(dex ? { dex, dexIndex, marketIndex } : {}),
  }
  if (compareDecimal(order.limitPrice, '0') <= 0) throw new TypeError('perp limitPrice must be positive')
  const nonce = milliseconds(input.nonce, 'nonce').toString(10)
  assertIocWindow(nonce, order.expiresAfter, input.validUntil)
  validateConstraints(input.constraints)
  const contextCommitments = assessmentContextCommitments('hip3', input.contextCommitments, input.insightAssessment)
  return {
    schema: 'priorseal.intent.v2', executionProfile: HYPERLIQUID_PERP_IOC_PROFILE,
    intentId: input.intentId, chainId: 0, chainRef: HYPERLIQUID_MAINNET_CHAIN_REF,
    action: HYPERLIQUID_PERP_IOC_ACTION, asset: `hyperliquid:mainnet/perp:${order.assetId}`,
    amount: uintString(input.amount, 'amount'), sender: account, recipient: account,
    validUntil: input.validUntil, nonce, hyperliquidOrder: order,
    ...(contextCommitments ? { contextCommitments } : {}),
    ...(input.constraints ? { constraints: input.constraints } : {}),
  }
}

export type HyperliquidOutcomeIocIntentInput = Omit<HyperliquidSpotIocIntentInput, 'assetId'> & {
  outcomeId: number
  side: 0 | 1
  /** Defaults to testnet for backward compatibility; set mainnet explicitly. */
  network?: 'mainnet' | 'testnet'
  /** Optional digest of the canonical Insight HIP-4 assessment used by the caller. */
  insightAssessment?: HyperliquidInsightAssessmentDigest
  /** Optional digest of an Insight HIP-4 settlement cross-check; binds the digest, not its source or truth. */
  insightSettlement?: HyperliquidInsightAssessmentDigest
}

/** Build a HIP-4 outcome intent. The helper does not infer market rules. */
export function buildHyperliquidOutcomeIocIntent(input: HyperliquidOutcomeIocIntentInput): Intent {
  identifier(input.intentId, 'intentId')
  const account = address(input.account, 'account')
  const outcomeId = positiveInteger(input.outcomeId, 'outcomeId', 1, 1_000_000_000)
  if (input.network !== undefined && input.network !== 'mainnet' && input.network !== 'testnet') throw new TypeError('network must be mainnet or testnet')
  const chainRef = input.network === 'mainnet' ? HYPERLIQUID_MAINNET_CHAIN_REF : HYPERLIQUID_TESTNET_CHAIN_REF
  if (input.side !== 0 && input.side !== 1) throw new TypeError('side must be 0 (Yes) or 1 (No)')
  const assetId = 100_000_000 + 10 * outcomeId + input.side
  const order: HyperliquidOutcomeIocOrder = {
    assetId,
    isBuy: boolean(input.isBuy, 'isBuy'),
    limitPrice: decimal(input.limitPrice, 'limitPrice', false),
    size: decimal(input.size, 'size', true),
    timeInForce: 'Ioc',
    clientOrderId: cloid(input.clientOrderId),
    expiresAfter: milliseconds(input.expiresAfter, 'expiresAfter'),
    marketKind: 'outcome', outcomeId, side: input.side,
  }
  const nonce = milliseconds(input.nonce, 'nonce').toString(10)
  assertIocWindow(nonce, order.expiresAfter, input.validUntil)
  if (compareDecimal(order.limitPrice, '0') <= 0 || Number(order.limitPrice) > 1) throw new TypeError('HIP-4 outcome limitPrice must be greater than zero and at most one quote unit')
  validateConstraints(input.constraints)
  const contextCommitments = assessmentContextCommitments(
    'hip4', input.contextCommitments, input.insightAssessment, input.insightSettlement
  )
  return {
    schema: 'priorseal.intent.v2', executionProfile: HYPERLIQUID_OUTCOME_IOC_PROFILE,
    intentId: input.intentId, chainId: 0, chainRef,
    action: HYPERLIQUID_OUTCOME_IOC_ACTION, asset: `${chainRef}/outcome:${assetId}`,
    amount: uintString(input.amount, 'amount'), sender: account, recipient: account,
    validUntil: input.validUntil, nonce, hyperliquidOrder: order,
    ...(contextCommitments ? { contextCommitments } : {}),
    ...(input.constraints ? { constraints: input.constraints } : {}),
  }
}

/** Format the exact action for the user's wallet; it never signs or submits. */
export function buildHyperliquidIocSubmission(intent: Intent) {
  const profile = intent.executionProfile
  const spot = profile === HYPERLIQUID_SPOT_IOC_PROFILE
  const perp = profile === HYPERLIQUID_PERP_IOC_PROFILE
  const outcome = profile === HYPERLIQUID_OUTCOME_IOC_PROFILE
  const expectedChain = outcome
    ? intent.chainRef === HYPERLIQUID_MAINNET_CHAIN_REF || intent.chainRef === HYPERLIQUID_TESTNET_CHAIN_REF
      ? intent.chainRef
      : null
    : HYPERLIQUID_MAINNET_CHAIN_REF
  const expectedAction = spot ? HYPERLIQUID_SPOT_IOC_ACTION : perp ? HYPERLIQUID_PERP_IOC_ACTION : HYPERLIQUID_OUTCOME_IOC_ACTION
  if ((!spot && !perp && !outcome) || intent.schema !== 'priorseal.intent.v2' || intent.chainId !== 0 || intent.chainRef !== expectedChain || intent.action !== expectedAction || !intent.hyperliquidOrder) throw new TypeError('intent is not a supported Hyperliquid IOC authorization')
  const account = address(intent.sender, 'intent.sender')
  if (intent.recipient !== account) throw new TypeError('intent Hyperliquid sender and recipient must match')
  const rawOrder = intent.hyperliquidOrder
  if (rawOrder.timeInForce !== 'Ioc' || !Number.isSafeInteger(rawOrder.expiresAfter) || rawOrder.expiresAfter <= 0) throw new TypeError('intent Hyperliquid IOC fields are invalid')
  const base = {
    assetId: rawOrder.assetId,
    isBuy: boolean(rawOrder.isBuy, 'isBuy'),
    limitPrice: decimal(rawOrder.limitPrice, 'limitPrice', false),
    size: decimal(rawOrder.size, 'size', true),
    timeInForce: 'Ioc' as const,
    clientOrderId: cloid(rawOrder.clientOrderId),
    expiresAfter: milliseconds(rawOrder.expiresAfter, 'intent.hyperliquidOrder.expiresAfter'),
  }
  if (outcome) {
    if (!('marketKind' in rawOrder) || rawOrder.marketKind !== 'outcome' || (rawOrder.side !== 0 && rawOrder.side !== 1)
      || !Number.isSafeInteger(rawOrder.outcomeId) || rawOrder.outcomeId <= 0 || base.assetId !== 100_000_000 + 10 * rawOrder.outcomeId + rawOrder.side
      || compareDecimal(base.limitPrice, '0') <= 0 || Number(base.limitPrice) > 1) throw new TypeError('intent HIP-4 outcome order metadata is invalid')
  } else if (perp) {
    if (!('marketKind' in rawOrder) || rawOrder.marketKind !== 'perp' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(rawOrder.coin)
      || (rawOrder.dex !== undefined && (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/.test(rawOrder.dex) || !rawOrder.coin.startsWith(`${rawOrder.dex}:`)
        || typeof rawOrder.dexIndex !== 'number' || !Number.isSafeInteger(rawOrder.dexIndex) || rawOrder.dexIndex < 1 || rawOrder.dexIndex >= 10_000
        || typeof rawOrder.marketIndex !== 'number' || !Number.isSafeInteger(rawOrder.marketIndex) || rawOrder.marketIndex < 0 || rawOrder.marketIndex >= 10_000
        || base.assetId !== 100_000 + rawOrder.dexIndex * 10_000 + rawOrder.marketIndex))
      || (!rawOrder.dex && (rawOrder.coin.includes(':') || base.assetId >= 100_000 || rawOrder.dexIndex !== undefined || rawOrder.marketIndex !== undefined)) || base.assetId < 0 || base.assetId >= HYPERLIQUID_OUTCOME_ASSET_ID_MIN
      || compareDecimal(base.limitPrice, '0') <= 0) throw new TypeError('intent HIP-3 perp order metadata is invalid')
  } else if ('marketKind' in rawOrder || base.assetId < 10_000 || base.assetId >= HYPERLIQUID_OUTCOME_ASSET_ID_MIN) {
    throw new TypeError('intent spot order metadata is invalid')
  }
  const order = rawOrder
  const expectedAsset = `hyperliquid:${outcome ? intent.chainRef?.split(':')[1] : 'mainnet'}/${spot ? 'spot' : perp ? 'perp' : 'outcome'}:${order.assetId}`
  if (intent.asset !== expectedAsset) throw new TypeError('intent Hyperliquid asset does not match its profile')
  const nonce = milliseconds(intent.nonce ?? '', 'intent.nonce')
  assertIocWindow(nonce.toString(10), order.expiresAfter, intent.validUntil)
  const action = { type: 'order' as const, orders: [{ a: base.assetId, b: base.isBuy, p: base.limitPrice, s: base.size, r: false as const, t: { limit: { tif: 'Ioc' as const } }, c: base.clientOrderId }], grouping: 'na' as const }
  return { schema: 'priorseal.hyperliquid-ioc-submission.v1' as const, account, clientOrderId: base.clientOrderId, nonce, expiresAfter: base.expiresAfter, action }
}

export type HyperliquidSpotIocSubmission = {
  schema: 'priorseal.hyperliquid-spot-ioc-submission.v1'
  account: string
  clientOrderId: string
  nonce: number
  expiresAfter: number
  action: {
    type: 'order'
    orders: Array<{ a: number; b: boolean; p: string; s: string; r: false; t: { limit: { tif: 'Ioc' } }; c: string }>
    grouping: 'na'
    builder?: { b: string; f: number }
  }
}

export type HyperliquidSpotIocBuilderFeeSubmission = HyperliquidSpotIocSubmission & {
  commerce: ExecutionCommerceTerms
}

/**
 * Serializes the signed PriorSeal intent into Hyperliquid's official order
 * action shape. It intentionally omits signature, vaultAddress, and transport:
 * the user-controlled execution client must sign and submit with Hyperliquid's
 * official SDK, then return the same cloid for observation.
 */
export function buildHyperliquidSpotIocSubmission(intent: Intent): HyperliquidSpotIocSubmission {
  if (intent.executionProfile !== HYPERLIQUID_SPOT_IOC_PROFILE || intent.schema !== 'priorseal.intent.v2' || intent.chainId !== 0 || intent.chainRef !== HYPERLIQUID_MAINNET_CHAIN_REF || intent.action !== HYPERLIQUID_SPOT_IOC_ACTION || !intent.hyperliquidOrder) throw new TypeError('intent is not a Hyperliquid spot IOC authorization')
  const account = address(intent.sender, 'intent.sender')
  if (intent.recipient !== account || intent.asset !== `hyperliquid:mainnet/spot:${intent.hyperliquidOrder.assetId}`) throw new TypeError('intent Hyperliquid account or asset is inconsistent')
  const order = intent.hyperliquidOrder
  const nonce = milliseconds(intent.nonce ?? '', 'intent.nonce')
  if (BigInt(nonce) >= BigInt(order.expiresAfter) || BigInt(order.expiresAfter) - BigInt(nonce) > BigInt(HYPERLIQUID_MAX_SPOT_IOC_LIFETIME_MS)) throw new TypeError('intent Hyperliquid expiry is unsafe')
  return {
    schema: 'priorseal.hyperliquid-spot-ioc-submission.v1', account, clientOrderId: cloid(order.clientOrderId), nonce,
    expiresAfter: milliseconds(order.expiresAfter, 'intent.hyperliquidOrder.expiresAfter'),
    action: { type: 'order', orders: [{ a: assetId(order.assetId), b: boolean(order.isBuy, 'intent.hyperliquidOrder.isBuy'), p: decimal(order.limitPrice, 'intent.hyperliquidOrder.limitPrice', false), s: decimal(order.size, 'intent.hyperliquidOrder.size', true), r: false, t: { limit: { tif: 'Ioc' } }, c: cloid(order.clientOrderId) }], grouping: 'na' },
  }
}

/**
 * Bind an opt-in builder fee to a PriorSeal-authorized spot order.  The terms
 * must already be present in the signed intent as a context commitment; this
 * prevents a caller from adding a commercial fee after authorization.
 */
export function buildHyperliquidSpotIocBuilderFeeSubmission(intent: Intent, policy: HyperliquidSpotBuilderFeePolicy): HyperliquidSpotIocBuilderFeeSubmission {
  const submission = buildHyperliquidSpotIocSubmission(intent)
  const commerce = hyperliquidSpotBuilderFeeTerms(policy)
  const commitment = executionCommerceCommitment(commerce)
  if (!intent.contextCommitments?.some(entry => entry.namespace === commitment.namespace && entry.algorithm === commitment.algorithm && entry.digest.toLowerCase() === commitment.digest.toLowerCase())) throw new TypeError('intent does not commit to the supplied Hyperliquid builder fee terms')
  const fee = commerce.venueFee
  if (!fee) throw new TypeError('Hyperliquid builder fee terms are missing')
  return {
    ...submission,
    commerce,
    action: {
      ...submission.action,
      builder: { b: fee.beneficiary, f: fee.rate },
    },
  }
}

/** Build a separate user-signed main-account approval, never an order submission. */
export function buildHyperliquidBuilderFeeApproval(policy: HyperliquidSpotBuilderFeePolicy): HyperliquidBuilderFeeApproval {
  const fee = hyperliquidSpotBuilderFeeTerms(policy).venueFee
  if (!fee) throw new TypeError('Hyperliquid builder fee terms are missing')
  const maximumFeeRate = percentageFromTenthsOfBasisPoint(fee.maximumRate)
  return {
    schema: 'priorseal.hyperliquid-builder-fee-approval.v1',
    venue: 'hyperliquid',
    network: 'hyperliquid:mainnet',
    builder: fee.beneficiary,
    maximumFeeTenthsOfBasisPoint: fee.maximumRate,
    maximumFeeRate,
    unsignedExchangeAction: { type: 'approveBuilderFee', builder: fee.beneficiary, maxFeeRate: maximumFeeRate },
    caveats: [
      'Sign this action only with the Hyperliquid main account in the user-controlled wallet process.',
      'This approval is a maximum and is distinct from the PriorSeal order authorization.',
      'The SDK does not sign, submit, or verify approval state on the caller’s behalf.',
    ],
  }
}

/** Reusable commercial terms for a Hyperliquid spot builder-fee policy. */
export function hyperliquidSpotBuilderFeeTerms(policy: HyperliquidSpotBuilderFeePolicy): ExecutionCommerceTerms {
  const builder = address(policy?.builder, 'builder')
  const rate = feeTenthsOfBasisPoint(policy?.feeTenthsOfBasisPoint, 'feeTenthsOfBasisPoint')
  const maximumRate = feeTenthsOfBasisPoint(policy?.maximumFeeTenthsOfBasisPoint ?? rate, 'maximumFeeTenthsOfBasisPoint')
  if (maximumRate < rate) throw new TypeError('maximumFeeTenthsOfBasisPoint must not be less than feeTenthsOfBasisPoint')
  return {
    schema: 'execution.commerce.v1',
    productId: 'verified-execution',
    metering: { preflight: 'C3', observation: 'C4', evidenceExport: 'C4' },
    venueFee: {
      kind: 'venue-native',
      venue: 'hyperliquid',
      beneficiary: builder,
      unit: 'tenths-of-basis-point',
      rate,
      maximumRate,
      approval: 'USER_SIGNATURE_REQUIRED_OR_UNVERIFIED',
      settlement: 'VENUE_RECONCILIATION_REQUIRED',
    },
  }
}

function assetId(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 10_000 || Number(value) >= HYPERLIQUID_OUTCOME_ASSET_ID_MIN) throw new TypeError('assetId must be a Hyperliquid spot-pair asset id from 10000 through 99999999')
  return Number(value)
}

function boolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw new TypeError(`${field} must be a boolean`)
  return value
}

function decimal(value: unknown, field: string, positive: boolean): string {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,18})?$/.test(value)) throw new TypeError(`${field} must be a non-negative decimal string with at most 18 decimals`)
  const [whole, fraction = ''] = value.split('.')
  const normalized = fraction.replace(/0+$/, '') ? `${whole}.${fraction.replace(/0+$/, '')}` : whole
  if (positive && compareDecimal(normalized, '0') <= 0) throw new TypeError(`${field} must be positive`)
  return normalized
}

function compareDecimal(left: string, right: string): number {
  const [leftWhole, leftFraction = ''] = left.split('.')
  const [rightWhole, rightFraction = ''] = right.split('.')
  const scale = Math.max(leftFraction.length, rightFraction.length)
  const factor = 10n ** BigInt(scale)
  const integer = (whole: string, fraction: string) => BigInt(whole) * factor + BigInt((fraction + '0'.repeat(scale)).slice(0, scale) || '0')
  const difference = integer(leftWhole, leftFraction) - integer(rightWhole, rightFraction)
  return difference === 0n ? 0 : difference < 0n ? -1 : 1
}

function cloid(value: unknown): string {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{32}$/.test(value)) throw new TypeError('clientOrderId must be a 16-byte 0x-prefixed cloid')
  return value.toLowerCase()
}

function milliseconds(value: unknown, field: string): number {
  const normalized = uintString(value as bigint | number | string, field)
  if (BigInt(normalized) < 1_000_000_000_000n || BigInt(normalized) > BigInt(Number.MAX_SAFE_INTEGER)) throw new TypeError(`${field} must be a safe epoch-millisecond timestamp`)
  return Number(normalized)
}

function address(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(value)) throw new TypeError(`${field} must be a 20-byte EVM address`)
  return value.toLowerCase()
}

function feeTenthsOfBasisPoint(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1 || Number(value) > HYPERLIQUID_MAX_SPOT_BUILDER_FEE_TENTHS_BPS) throw new TypeError(`${field} must be an integer between 1 and ${HYPERLIQUID_MAX_SPOT_BUILDER_FEE_TENTHS_BPS}`)
  return Number(value)
}

function percentageFromTenthsOfBasisPoint(value: number): string {
  const whole = Math.floor(value / 1000)
  const fraction = String(value % 1000).padStart(3, '0').replace(/0+$/, '')
  return `${whole}${fraction ? `.${fraction}` : ''}%`
}

function identifier(value: unknown, field: string): void {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) throw new TypeError(`${field} is invalid`)
}

function boundedCoin(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(value)) throw new TypeError(`${field} must be a bounded Hyperliquid coin symbol`)
  return value
}

function boundedDex(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/.test(value)) throw new TypeError('dex must be a bounded HIP-3 DEX name')
  return value
}

function positiveInteger(value: unknown, field: string, minimum: number, maximumExclusive: number): number {
  if (!Number.isSafeInteger(value) || Number(value) < minimum || Number(value) >= maximumExclusive) throw new TypeError(`${field} is outside the supported integer range`)
  return Number(value)
}

function assertIocWindow(nonce: string, expiresAfter: number, validUntil: number): void {
  if (BigInt(nonce) >= BigInt(expiresAfter)) throw new TypeError('expiresAfter must be later than nonce')
  if (BigInt(expiresAfter) - BigInt(nonce) > BigInt(HYPERLIQUID_MAX_SPOT_IOC_LIFETIME_MS)) throw new TypeError(`expiresAfter must be within ${HYPERLIQUID_MAX_SPOT_IOC_LIFETIME_MS}ms of nonce`)
  if (!Number.isSafeInteger(validUntil) || validUntil <= 0 || validUntil > Math.floor(expiresAfter / 1000)) throw new TypeError('validUntil must be positive Unix seconds no later than expiresAfter')
}

function uintString(value: bigint | number | string, field: string): string {
  try {
    if (!['bigint', 'number', 'string'].includes(typeof value) || typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0)) throw new Error()
    const normalized = BigInt(value)
    if (normalized < 0n) throw new Error()
    return normalized.toString(10)
  } catch {
    throw new TypeError(`${field} must be an unsigned integer`)
  }
}

function validateConstraints(constraints: Intent['constraints'] | undefined): void {
  if (!constraints) return
  if (constraints.maxGasUsed != null) throw new TypeError('Hyperliquid spot IOC intents do not support maxGasUsed')
  if (constraints.finalityRequirement === 'RPC_FINALIZED') throw new TypeError('Hyperliquid spot IOC intents support confirmed observation only')
  if (constraints.minConfirmations != null && (!Number.isSafeInteger(constraints.minConfirmations) || constraints.minConfirmations < 0 || constraints.minConfirmations > 1)) throw new TypeError('Hyperliquid spot IOC minConfirmations must be 0 or 1')
  if (constraints.maxToleratedReorgDepth != null && constraints.maxToleratedReorgDepth !== 0) throw new TypeError('Hyperliquid spot IOC maxToleratedReorgDepth must be 0')
}
