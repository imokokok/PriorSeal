import { hashTypedData, keccak256, toBytes, verifyTypedData } from 'viem';
import { canonicalize } from './canonical-json.mjs';

const DOMAIN = { name: 'Insight Telegram Read-only Assessment', version: '1' } as const;
const TYPES = {
  TelegramScenarioAssessment: [
    { name: 'assessmentHash', type: 'bytes32' },
    { name: 'scenario', type: 'string' },
    { name: 'verdict', type: 'uint8' },
    { name: 'issuedAt', type: 'uint256' },
    { name: 'validUntil', type: 'uint256' },
    { name: 'schemaVersion', type: 'uint256' },
  ],
} as const;
const MAX_ATTESTATION_SECONDS = 30 * 86_400;
const MAX_MARKET_AGE_SECONDS = 60;
const MAX_CLOCK_SKEW_SECONDS = 30;
export const INSIGHT_DEX_PROFILE_IDS = [
  'base-aerodrome-slipstream-weth-usdc-cl100',
  'base-aerodrome-slipstream-usdc-usdt-cl1',
  'base-weth-usdc',
  'base-uniswap-v3-weth-usdc-500',
  'base-pancakeswap-v3-usdc-usdt',
  'bnb-pancakeswap-v3-usdt-usdc',
  'bnb-pancakeswap-v3-usdt-wbnb',
  'monad-wmon-usdc',
  'hyperevm-hyperswap-v3-whype-usdc-500',
  'solana-jupiter-sol-usdc',
] as const;
const DEX_PROFILE_IDS: ReadonlySet<string> = new Set(INSIGHT_DEX_PROFILE_IDS);

type JsonRecord = Record<string, unknown>;
type KeyRegistry = JsonRecord;

export type VerifiedReadOnlyMarketContext = {
  schema: 'priorseal.read-only-market-context.v1';
  source: { product: 'insight'; attester: string; keyId: string; uid: string; assessmentHash: string };
  requestHash: string;
  scenario: 'dex_swap';
  request: { profileId: string; direction: string; amountIn: string; maxSlippageBps: number; deadlineUnixSeconds: number };
  route: { profileId: string; direction: string; chainId: number | null; network: string | null; venue: string; market: string };
  quote: { amountIn: string; estimatedAmountOut: string; observedAt: string; retrievedAt: string; ageSeconds: number; blockNumber: string | null; blockHash: string | null };
  assessment: { verdict: 'ALLOW' | 'CAUTION' | 'BLOCK'; evaluatedAt: string; validUntil: string; transactionAuthority: 'none' };
  verification: { signature: 'verified'; keyRegistry: 'trusted'; requestBinding: 'verified'; quoteFreshness: 'fresh' };
  contextHash: string;
};

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value: JsonRecord, allowed: readonly string[]) {
  return Object.keys(value).length === allowed.length && Object.keys(value).every((key) => allowed.includes(key));
}

function timestamp(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function normalizeInsightScenarioRequest(value: unknown): JsonRecord | null {
  if (!isRecord(value) || !isRecord(value.input) || typeof value.scenario !== 'string') return null;
  const input = { ...value.input };
  if (typeof input.accountAddress === 'string') {
    input.accountAddressHash = keccak256(toBytes(input.accountAddress.toLowerCase()));
    delete input.accountAddress;
  }
  return { ...value, input };
}

export function isValidInsightScenarioEvidenceContract(value: unknown, requestValue: unknown, nowMs = Date.now()) {
  const request = normalizeInsightScenarioRequest(requestValue);
  if (!request) return false;
  if (!isRecord(value) || !exactKeys(value, ['schema', 'version', 'requestHash', 'request', 'evaluatedAt', 'inputSources', 'observations', 'accountState', 'transactionAuthority']) ||
      value.schema !== 'insight.telegram-assessment-evidence.v2' || value.version !== 2 || value.transactionAuthority !== 'none' ||
      !['not_read', 'public_read', 'unavailable'].includes(String(value.accountState)) || typeof value.requestHash !== 'string' ||
      !/^0x[\da-f]{64}$/i.test(value.requestHash) || !isRecord(value.request) ||
      canonicalize(value.request) !== canonicalize(request) ||
      value.requestHash.toLowerCase() !== keccak256(toBytes(canonicalize(value.request))).toLowerCase()) return false;
  const evaluatedAt = timestamp(value.evaluatedAt);
  if (evaluatedAt === null || evaluatedAt > nowMs + MAX_CLOCK_SKEW_SECONDS * 1_000 || evaluatedAt < nowMs - MAX_ATTESTATION_SECONDS * 1_000) return false;
  if (!Array.isArray(value.inputSources) || value.inputSources.length < 1 || value.inputSources.length > 32 ||
      !Array.isArray(value.observations) || value.observations.length < 1 || value.observations.length > 24) return false;
  const inputKinds = new Set(['user_declared', 'user_selected', 'reviewed_configuration']);
  if (!value.inputSources.every((item) => isRecord(item) && exactKeys(item, ['path', 'kind']) && typeof item.path === 'string' && item.path.length > 0 && item.path.length <= 120 && inputKinds.has(String(item.kind)))) return false;
  const kinds = new Set(['protocol_parameters', 'oracle_assessment', 'venue_market', 'onchain_quote', 'account_state']);
  const observationsValid = value.observations.every((item) => {
    if (!isRecord(item) || !exactKeys(item, ['kind', 'provider', 'status', 'retrievedAt', 'observedAt', 'freshnessSeconds', 'chain', 'attestation']) ||
        !kinds.has(String(item.kind)) || typeof item.provider !== 'string' || item.provider.length < 1 || item.provider.length > 100 ||
        !['observed', 'unavailable'].includes(String(item.status))) return false;
    const retrieved = timestamp(item.retrievedAt);
    const observed = item.observedAt === null ? null : timestamp(item.observedAt);
    if (retrieved === null || retrieved > nowMs + MAX_CLOCK_SKEW_SECONDS * 1_000 ||
        !(item.observedAt === null || observed !== null) ||
        !(item.freshnessSeconds === null || (typeof item.freshnessSeconds === 'number' && Number.isFinite(item.freshnessSeconds) && item.freshnessSeconds >= 0))) return false;
    if (item.chain !== null && (!isRecord(item.chain) || !exactKeys(item.chain, ['chainId', 'blockNumber', 'blockHash', 'readWindow']) || !Number.isSafeInteger(item.chain.chainId) ||
        (item.chain.blockNumber !== null && (typeof item.chain.blockNumber !== 'string' || !/^(0|[1-9][0-9]*)$/.test(item.chain.blockNumber))) ||
        (item.chain.blockHash !== null && (typeof item.chain.blockHash !== 'string' || !/^0x[\da-f]{64}$/i.test(item.chain.blockHash))) ||
        !(item.chain.readWindow === null || (isRecord(item.chain.readWindow) && exactKeys(item.chain.readWindow, ['startBlock', 'endBlock']) &&
          (item.chain.readWindow.startBlock === null || (typeof item.chain.readWindow.startBlock === 'string' && /^(0|[1-9][0-9]*)$/.test(item.chain.readWindow.startBlock))) &&
          (item.chain.readWindow.endBlock === null || (typeof item.chain.readWindow.endBlock === 'string' && /^(0|[1-9][0-9]*)$/.test(item.chain.readWindow.endBlock))))))) return false;
    return item.attestation === null || (isRecord(item.attestation) && exactKeys(item.attestation, ['uid', 'attester']) && typeof item.attestation.uid === 'string' && typeof item.attestation.attester === 'string');
  });
  if (!observationsValid) return false;
  const accountRows = value.observations.filter((item) => isRecord(item) && item.kind === 'account_state');
  if (value.accountState === 'not_read') return accountRows.length === 0;
  return accountRows.length === 1 && isRecord(accountRows[0]) && accountRows[0].status === (value.accountState === 'public_read' ? 'observed' : 'unavailable');
}

function trustedKey(registry: KeyRegistry, attester: string, issuedAtMs: number): { keyId: string; valid: boolean } | null {
  const keys = Array.isArray(registry.public_keys) ? registry.public_keys : registry.keys;
  const revoked = Array.isArray(registry.revoked_keys) ? registry.revoked_keys : registry.revoked;
  if (!Array.isArray(keys) || !Array.isArray(revoked)) return null;
  const key = keys.find((item) => isRecord(item) && typeof item.public_key === 'string' && item.public_key.toLowerCase() === attester.toLowerCase());
  const validFrom = isRecord(key) && typeof key.validFrom === 'string' ? Date.parse(key.validFrom) : null;
  const validUntil = isRecord(key) && typeof key.validUntil === 'string' ? Date.parse(key.validUntil) : null;
  if (!isRecord(key) || typeof key.key_id !== 'string' || key.key_id.length < 1 || key.key_id.length > 128 || key.role === 'sample' || key.role === 'trail-signer' || key.revoked === true ||
      revoked.some((item) => isRecord(item) && item.key_id === key.key_id) ||
      (validFrom !== null && (!Number.isFinite(validFrom) || validFrom > issuedAtMs)) ||
      (validUntil !== null && (!Number.isFinite(validUntil) || validUntil < issuedAtMs))) return null;
  return { keyId: key.key_id, valid: true };
}

function chainForProfile(profileId: string): { chainId: number | null; network: string | null } | null {
  if (profileId.startsWith('base-')) return { chainId: 8453, network: null };
  if (profileId.startsWith('bnb-')) return { chainId: 56, network: null };
  if (profileId.startsWith('monad-')) return { chainId: 143, network: null };
  if (profileId.startsWith('hyperevm-')) return { chainId: 999, network: null };
  if (profileId === 'solana-jupiter-sol-usdc') return { chainId: null, network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' };
  return null;
}

function expectedMarketForProfile(profileId: string): string | null {
  if (profileId === 'base-aerodrome-slipstream-weth-usdc-cl100' || profileId === 'base-weth-usdc') return 'WETH/USDC';
  if (profileId === 'base-aerodrome-slipstream-usdc-usdt-cl1' || profileId === 'base-pancakeswap-v3-usdc-usdt') return 'USDC/USDT';
  if (profileId === 'bnb-pancakeswap-v3-usdt-usdc') return 'USDT/USDC';
  if (profileId === 'bnb-pancakeswap-v3-usdt-wbnb') return 'USDT/WBNB';
  if (profileId === 'monad-wmon-usdc') return 'WMON/USDC';
  if (profileId === 'hyperevm-hyperswap-v3-whype-usdc-500') return 'WHYPE/USDC';
  if (profileId === 'solana-jupiter-sol-usdc') return 'SOL/USDC';
  return null;
}

function buildMarketContext(decision: JsonRecord, attestation: JsonRecord, keyId: string, request: JsonRecord, assessmentHash: string, nowMs: number): VerifiedReadOnlyMarketContext | null {
  if (decision.scenario !== 'dex_swap' || !isRecord(decision.assessment)) return null;
  const assessment = decision.assessment;
  const routeRequest = isRecord(request.input) ? request.input : null;
  const scope = isRecord(assessment.scope) ? assessment.scope : null;
  const market = isRecord(assessment.market) ? assessment.market : null;
  const quote = isRecord(assessment.quote) ? assessment.quote : null;
  const evidence = isRecord(assessment.evidenceContract) ? assessment.evidenceContract : null;
  if (!routeRequest || !exactKeys(routeRequest, ['profileId', 'direction', 'amountIn', 'maxSlippageBps', 'deadlineUnixSeconds']) ||
      !scope || !market || !quote || !evidence || !DEX_PROFILE_IDS.has(String(routeRequest.profileId)) ||
      routeRequest.profileId !== market.profileId || routeRequest.direction !== market.direction ||
      !['token0-to-token1', 'token1-to-token0'].includes(String(routeRequest.direction)) ||
      typeof routeRequest.amountIn !== 'string' || !/^(?:0\.(?:0*[1-9][0-9]*)|[1-9][0-9]*(?:\.[0-9]+)?)$/.test(routeRequest.amountIn) ||
      !Number.isFinite(Number(routeRequest.amountIn)) || Number(routeRequest.amountIn) <= 0 || quote.amountIn !== routeRequest.amountIn ||
      !Number.isSafeInteger(routeRequest.maxSlippageBps) || Number(routeRequest.maxSlippageBps) < (routeRequest.profileId === 'solana-jupiter-sol-usdc' ? 1 : 0) || Number(routeRequest.maxSlippageBps) > 1_000 ||
      !Number.isSafeInteger(routeRequest.deadlineUnixSeconds) || Number(routeRequest.deadlineUnixSeconds) <= Math.floor(nowMs / 1_000) || Number(routeRequest.deadlineUnixSeconds) > Math.floor(nowMs / 1_000) + 30 * 60 ||
      typeof quote.estimatedAmountOut !== 'string' || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(quote.estimatedAmountOut) ||
      !Number.isFinite(Number(quote.estimatedAmountOut)) || Number(quote.estimatedAmountOut) <= 0 ||
      scope.transactionAuthority !== 'none' || !['ALLOW', 'CAUTION', 'BLOCK'].includes(String(assessment.verdict)) ||
      !isRecord(assessment.transactionIntent) || assessment.transactionIntent.execution !== 'not_performed' ||
      assessment.transactionIntent.recipientBinding !== 'not_collected') return null;
  const chain = chainForProfile(String(routeRequest.profileId));
  if (!chain || typeof scope.venue !== 'string' || scope.venue.length < 1 || scope.venue.length > 100 || typeof market.market !== 'string' || market.market.length < 1 || market.market.length > 80) return null;
  if (chain.chainId !== null && scope.chainId !== chain.chainId) return null;
  if (chain.network !== null && (scope.network !== chain.network || (scope.chainId !== undefined && scope.chainId !== null))) return null;
  if (market.market !== expectedMarketForProfile(String(routeRequest.profileId))) return null;
  const expectedVenue = String(routeRequest.profileId).includes('aerodrome') ? 'aerodrome-slipstream'
    : String(routeRequest.profileId).includes('uniswap') || routeRequest.profileId === 'base-weth-usdc' ? 'uniswap-v3'
      : String(routeRequest.profileId).includes('pancakeswap') ? 'pancakeswap-v3'
        : routeRequest.profileId === 'hyperevm-hyperswap-v3-whype-usdc-500' ? 'hyperswap-v3'
          : routeRequest.profileId === 'solana-jupiter-sol-usdc' ? 'jupiter' : null;
  if (expectedVenue && scope.venue !== expectedVenue) return null;
  const observations = Array.isArray(evidence.observations) ? evidence.observations : [];
  const quoteRows = observations.filter((item) => isRecord(item) && item.kind === 'onchain_quote');
  if (quoteRows.length !== 1 || !isRecord(quoteRows[0])) return null;
  const observation = quoteRows[0];
  const observedAtMs = timestamp(quote.observedAt);
  const evidenceObservedAtMs = timestamp(observation.observedAt);
  const retrievedAtMs = timestamp(observation.retrievedAt);
  const freshness = observation.freshnessSeconds;
  if (observation.status !== 'observed' || observation.provider !== scope.venue || observedAtMs === null || evidenceObservedAtMs !== observedAtMs || retrievedAtMs === null ||
      typeof freshness !== 'number' || !Number.isFinite(freshness) || freshness < 0 || freshness > MAX_MARKET_AGE_SECONDS ||
      observedAtMs > nowMs + MAX_CLOCK_SKEW_SECONDS * 1_000 || nowMs - observedAtMs > MAX_MARKET_AGE_SECONDS * 1_000 ||
      retrievedAtMs > nowMs + MAX_CLOCK_SKEW_SECONDS * 1_000 || retrievedAtMs < observedAtMs ||
      Math.abs((retrievedAtMs - observedAtMs) / 1_000 - freshness) > 2 ||
      typeof quote.sourceFreshnessSeconds !== 'number' || Math.abs(quote.sourceFreshnessSeconds - freshness) > 2) return null;
  const observedChain = observation.chain;
  const quoteBlock = isRecord(quote.block) ? quote.block : null;
  if (chain.chainId !== null && (!isRecord(observedChain) || observedChain.chainId !== chain.chainId || !quoteBlock ||
      typeof observedChain.blockNumber !== 'string' || quoteBlock.number !== observedChain.blockNumber ||
      (observedChain.blockHash !== null && quoteBlock.hash !== null && quoteBlock.hash !== undefined && String(quoteBlock.hash).toLowerCase() !== String(observedChain.blockHash).toLowerCase()))) return null;
  if (chain.chainId === null && observedChain !== null) return null;
  const data = isRecord(attestation.data) ? attestation.data : null;
  const evaluatedAt = timestamp(assessment.evaluatedAt);
  const validUntil = data && Number.isSafeInteger(data.validUntil) ? Number(data.validUntil) * 1_000 : 0;
  const contextValidUntil = Math.min(validUntil, observedAtMs + MAX_MARKET_AGE_SECONDS * 1_000, Number(routeRequest.deadlineUnixSeconds) * 1_000);
  if (!data || evaluatedAt === null || evaluatedAt < observedAtMs || evaluatedAt > nowMs + MAX_CLOCK_SKEW_SECONDS * 1_000 || contextValidUntil <= nowMs) return null;
  const input = {
    profileId: String(routeRequest.profileId), direction: String(routeRequest.direction), amountIn: String(routeRequest.amountIn),
    ...(Number.isSafeInteger(routeRequest.maxSlippageBps) ? { maxSlippageBps: routeRequest.maxSlippageBps as number } : {}),
    ...(Number.isSafeInteger(routeRequest.deadlineUnixSeconds) ? { deadlineUnixSeconds: routeRequest.deadlineUnixSeconds as number } : {}),
  };
  const context: Omit<VerifiedReadOnlyMarketContext, 'contextHash'> = {
    schema: 'priorseal.read-only-market-context.v1',
    source: { product: 'insight', attester: String(attestation.attester), keyId, uid: String(attestation.uid), assessmentHash },
    requestHash: String(evidence.requestHash).toLowerCase(),
    scenario: 'dex_swap',
    request: {
      profileId: String(routeRequest.profileId), direction: String(routeRequest.direction), amountIn: String(routeRequest.amountIn),
      maxSlippageBps: Number(routeRequest.maxSlippageBps), deadlineUnixSeconds: Number(routeRequest.deadlineUnixSeconds),
    },
    route: { profileId: input.profileId, direction: input.direction, chainId: chain.chainId, network: chain.network, venue: scope.venue, market: market.market },
    quote: {
      amountIn: input.amountIn,
      estimatedAmountOut: quote.estimatedAmountOut,
      observedAt: new Date(observedAtMs).toISOString(),
      retrievedAt: new Date(retrievedAtMs).toISOString(),
      ageSeconds: Math.max(0, Math.floor((nowMs - observedAtMs) / 1_000)),
      blockNumber: isRecord(observedChain) && typeof observedChain.blockNumber === 'string' ? observedChain.blockNumber : null,
      blockHash: isRecord(observedChain) && typeof observedChain.blockHash === 'string' ? observedChain.blockHash.toLowerCase() : null,
    },
    assessment: {
      verdict: assessment.verdict as 'ALLOW' | 'CAUTION' | 'BLOCK',
      evaluatedAt: new Date(evaluatedAt).toISOString(),
      validUntil: new Date(contextValidUntil).toISOString(),
      transactionAuthority: 'none',
    },
    verification: { signature: 'verified', keyRegistry: 'trusted', requestBinding: 'verified', quoteFreshness: 'fresh' },
  };
  return { ...context, contextHash: keccak256(toBytes(canonicalize(context))) };
}

export async function verifyInsightScenarioContext(input: {
  request: unknown;
  decision: unknown;
  keyRegistry: unknown;
  now?: number;
}): Promise<{ decision: JsonRecord; assessmentHash: string; attesterKeyId: string; marketContext: VerifiedReadOnlyMarketContext | null }> {
  const nowMs = input.now ?? Date.now();
  const request = normalizeInsightScenarioRequest(input.request);
  const decision = input.decision;
  if (!request || !isRecord(decision) || !isRecord(decision.assessment) || !isRecord(decision.attestation) || !isRecord(input.keyRegistry)) throw new TypeError('SCENARIO_RESPONSE_INVALID');
  const assessment = decision.assessment;
  const attestation = decision.attestation;
  const data = isRecord(attestation.data) ? attestation.data : null;
  const expectedAssessmentSchema = request.scenario === 'base_lending'
    ? 'insight.telegram-lending-readonly-assessment.v1'
    : request.scenario === 'hyperliquid_perps'
      ? 'insight.telegram-perps-readonly-assessment.v2'
      : request.scenario === 'dex_swap'
        ? 'insight.telegram-dex-readonly-assessment.v1'
        : null;
  if (!data || decision.schema !== 'insight.telegram-scenario-assessment.v2' || decision.scenario !== request.scenario ||
      !expectedAssessmentSchema || assessment.schema !== expectedAssessmentSchema || !isRecord(assessment.scope) || assessment.scope.transactionAuthority !== 'none' ||
      canonicalize(assessment.request) !== canonicalize(request) || attestation.type !== 'TelegramScenarioAssessment' || data.scenario !== decision.scenario ||
      data.schemaVersion !== 2 || !isValidInsightScenarioEvidenceContract(assessment.evidenceContract, request, nowMs) ||
      !Number.isSafeInteger(data.issuedAt) || !Number.isSafeInteger(data.validUntil) || Number(data.validUntil) <= Number(data.issuedAt) || Number(data.validUntil) - Number(data.issuedAt) > MAX_ATTESTATION_SECONDS ||
      nowMs < Number(data.issuedAt) * 1_000 - MAX_CLOCK_SKEW_SECONDS * 1_000 || nowMs >= Number(data.validUntil) * 1_000 ||
      !Number.isSafeInteger(data.verdict) || !/^0x[\da-f]{64}$/i.test(String(data.assessmentHash)) ||
      typeof attestation.attester !== 'string' || !/^0x[\da-f]{40}$/i.test(attestation.attester) ||
      typeof attestation.signature !== 'string' || !/^0x[\da-f]{130}$/i.test(attestation.signature) ||
      typeof attestation.uid !== 'string' || !/^0x[\da-f]{64}$/i.test(attestation.uid)) throw new TypeError('SCENARIO_ATTESTATION_INVALID');
  const assessmentHash = keccak256(toBytes(canonicalize({ scenario: decision.scenario, assessment })));
  if (assessmentHash.toLowerCase() !== String(data.assessmentHash).toLowerCase()) throw new TypeError('SCENARIO_HASH_MISMATCH');
  const expectedVerdict = assessment.verdict === 'ALLOW' ? 0 : assessment.verdict === 'CAUTION' ? 1 : assessment.verdict === 'BLOCK' ? 2 : -1;
  if (expectedVerdict < 0 || data.verdict !== expectedVerdict || attestation.signedAt !== new Date(Number(data.issuedAt) * 1_000).toISOString() ||
      attestation.validForSeconds !== Number(data.validUntil) - Number(data.issuedAt) ||
      canonicalize(attestation.eip712) !== canonicalize({ domain: DOMAIN, types: TYPES, primaryType: 'TelegramScenarioAssessment' })) throw new TypeError('SCENARIO_ATTESTATION_INVALID');
  const key = trustedKey(input.keyRegistry, attestation.attester, Number(data.issuedAt) * 1_000);
  if (!key) throw new TypeError('SCENARIO_ATTESTER_UNTRUSTED');
  const typedData = {
    domain: DOMAIN,
    types: TYPES,
    primaryType: 'TelegramScenarioAssessment' as const,
    message: {
      assessmentHash: String(data.assessmentHash) as `0x${string}`,
      scenario: String(data.scenario),
      verdict: Number(data.verdict),
      issuedAt: BigInt(Number(data.issuedAt)),
      validUntil: BigInt(Number(data.validUntil)),
      schemaVersion: 2n,
    },
  };
  if (hashTypedData(typedData).toLowerCase() !== attestation.uid.toLowerCase() ||
      !(await verifyTypedData({ ...typedData, address: attestation.attester as `0x${string}`, signature: attestation.signature as `0x${string}` }))) throw new TypeError('SCENARIO_SIGNATURE_INVALID');
  const marketContext = buildMarketContext(decision, attestation, key.keyId, request, assessmentHash, nowMs);
  if (request.scenario === 'dex_swap' && !marketContext) throw new TypeError('MARKET_CONTEXT_INVALID_OR_STALE');
  return { decision, assessmentHash, attesterKeyId: key.keyId, marketContext };
}
