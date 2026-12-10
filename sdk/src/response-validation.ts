const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor'])

function invalid(path: string): never {
  throw new TypeError(`PriorSeal API returned an invalid response for ${path}`)
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasString(value: Record<string, unknown>, key: string): boolean {
  return typeof value[key] === 'string' && value[key] !== ''
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(entry => typeof entry === 'string' && entry !== '')
}

function safeJson(value: unknown, path: string, depth = 0): void {
  if (depth > 64) invalid(path)
  if (Array.isArray(value)) { for (const entry of value) safeJson(entry, path, depth + 1); return }
  if (!record(value)) { if (typeof value === 'number' && !Number.isFinite(value)) invalid(path); return }
  for (const [key, entry] of Object.entries(value)) {
    if (forbiddenKeys.has(key)) invalid(path)
    safeJson(entry, path, depth + 1)
  }
}

function observation(value: unknown): boolean {
  return record(value) && hasString(value, 'status') && hasString(value, 'txHash')
}

function receipt(value: unknown): boolean {
  return record(value) && hasString(value, 'receiptId') && record(value.execution)
}

function job(value: unknown): boolean {
  return record(value) && hasString(value, 'jobId') && hasString(value, 'state') && (value.input === undefined || record(value.input))
}

function agentUsage(value: unknown): boolean {
  return record(value) && hasString(value, 'usageId') && hasString(value, 'accountId') && hasString(value, 'routeId') && hasString(value, 'requestKey') && hasString(value, 'credits') && Number.isSafeInteger(value.reservedAt) && (value.state === 'RESERVED' || value.state === 'CONSUMED' || value.state === 'RELEASED')
}

function stageCoverage(value: unknown): boolean {
  if (!Array.isArray(value)) return false
  return value.every((entry) => {
    if (!record(entry) || !Number.isSafeInteger(entry.chainId) || Number(entry.chainId) < 0 || !hasString(entry, 'network') || (entry.family !== 'evm' && entry.family !== 'svm') || !record(entry.stages)) return false
    const { seal, witness, match, review } = entry.stages
    return record(seal) && (seal.status === 'configured' || seal.status === 'unavailable') && strings(seal.authorizers) && hasString(seal, 'proofMode')
      && record(witness) && ['configured', 'unavailable', 'unknown'].includes(String(witness.status)) && (witness.profile === 'evm_transaction_observation' || witness.profile === 'solana_transaction_observation')
      && record(match) && ['configured', 'unavailable', 'unknown'].includes(String(match.status)) && match.profile === 'authorization_execution_field_match.v1'
      && record(review) && (review.status === 'configured' || review.status === 'unavailable') && (review.profile === 'priorseal.evidence-profile.evm.v1' || review.profile === 'priorseal.evidence-profile.solana-transaction.v1')
  })
}

function capabilities(value: Record<string, unknown>): boolean {
  return value.schema === 'priorseal.capabilities.v1' && hasString(value, 'issuer') && hasString(value, 'audience')
    && strings(value.executionProfiles) && Array.isArray(value.chains) && value.chains.every(entry => Number.isSafeInteger(entry) && entry >= 0)
    && strings(value.authorizers) && typeof value.workflowReady === 'boolean' && hasString(value, 'workflowReadinessScope')
    && Number.isSafeInteger(value.checkedAt) && stageCoverage(value.stageCoverage)
    && record(value.review) && value.review.path === '/v1/receipts/{receiptId}/evidence' && value.review.format === 'priorseal.verification-bundle.v1' && hasString(value.review, 'verification')
}

/** Validate untrusted wire data before a typed client or console consumes it. */
export function validatePriorSealResponse(path: string, value: unknown): void {
  safeJson(value, path)
  const route = path.split('?')[0]
  if (!record(value)) invalid(path)
  if (route === '/health/live' || route === '/health/ready') {
    if (!hasString(value, 'status')) invalid(path)
  } else if (route === '/v1/version') {
    if (!hasString(value, 'service') || !hasString(value, 'version') || !strings(value.protocol)) invalid(path)
  } else if (route === '/v1/capabilities') {
    if (!capabilities(value)) invalid(path)
  } else if (route === '/v1/agent-accounts/self/usage') {
    if (!Array.isArray(value.items) || !value.items.every(agentUsage)) invalid(path)
  } else if (route === '/v1/agent-accounts/self') {
    if (!record(value.account) || !hasString(value.account, 'accountId') || !hasString(value.account, 'provisionedCredits') || !hasString(value.account, 'remainingCredits') || (value.account.status !== 'active' && value.account.status !== 'revoked')) invalid(path)
  } else if (route === '/v1/authorizations/prepare') {
    if (!record(value.authorization) || !hasString(value.authorization, 'authorizationId') || !record(value.typedData)) invalid(path)
  } else if (route === '/v1/authorizations') {
    if (!record(value.authorization) || !record(value.acceptance) || value.acceptance.status !== 'ACCEPTED') invalid(path)
  } else if (route.startsWith('/v1/authorizations/')) {
    if (route.endsWith('/transparency')) {
      if (!record(value.checkpoint)) invalid(path)
    } else if (!record(value.authorization) || !record(value.acceptance)) invalid(path)
  } else if (route === '/v1/executions/observe') {
    if (!observation(value.observation) || (value.receipt != null && !receipt(value.receipt)) || (value.observationJob != null && !job(value.observationJob))) invalid(path)
  } else if (route.startsWith('/v1/observation-jobs/') && route.endsWith('/status')) {
    if (!hasString(value, 'jobId') || !hasString(value, 'state') || !Number.isSafeInteger(value.attempts) || !Number.isSafeInteger(value.nextAttemptAt) || !record(value.input) || !hasString(value.input, 'txHash') || (value.input.authorizationId !== undefined && typeof value.input.authorizationId !== 'string')) invalid(path)
  } else if (route.startsWith('/v1/observation-jobs/')) {
    if (!job(value)) invalid(path)
  } else if (route === '/v1/receipts/verify') {
    if (!record(value.result) || typeof value.result.valid !== 'boolean' || !hasString(value.result, 'code')) invalid(path)
  } else if (route === '/v1/verified-action') {
    const query = new URLSearchParams(path.includes('?') ? path.slice(path.indexOf('?') + 1) : '')
    const operation = query.get('operation')
    if (operation !== 'standard-action' || !record(value.purchase) || !hasString(value.purchase, 'purchaseId') || !hasString(value.purchase, 'packId') || !hasString(value.purchase, 'credits')) invalid(path)
  } else if (route.startsWith('/v1/receipts/') && route.endsWith('/evidence')) {
    if (value.schema !== 'priorseal.verification-bundle.v1' || !receipt(value.receipt) || !record(value.keyRegistry) || !hasString(value, 'bundleHash')) invalid(path)
  } else if (route.startsWith('/v1/receipts/')) {
    if (!receipt(value)) invalid(path)
  } else if (route === '/.well-known/priorseal-keys.json') {
    if (!Array.isArray(value.keys)) invalid(path)
  } else {
    invalid(path)
  }
}
