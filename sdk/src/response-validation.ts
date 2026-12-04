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

function evidence(value: unknown): boolean {
  if (!record(value) || value.schema !== 'priorseal.evidence.v1' || !hasString(value, 'evidenceId') || !hasString(value, 'evidenceHash') || (value.kind !== 'AUTHORIZATION_BOUND_EXECUTION' && value.kind !== 'EXECUTION')) return false
  if (!record(value.subject) || !record(value.profile) || !record(value.claims) || !record(value.verification) || !record(value.bundle)) return false
  if (!hasString(value.profile, 'schema') || !hasString(value.profile, 'id') || !hasString(value.profile, 'family') || !Array.isArray(value.profile.capabilities) || !strings(value.profile.capabilities) || !Array.isArray(value.profile.limitations) || !strings(value.profile.limitations)) return false
  if (!record(value.claims.authorizationBinding) || !record(value.claims.execution) || !record(value.claims.receiptSignature)) return false
  if (!hasString(value.verification, 'method') || !hasString(value.verification, 'bundleHash') || !hasString(value.verification, 'trust') || !hasString(value.verification, 'required')) return false
  return value.bundle.schema === 'priorseal.verification-bundle.v1' && receipt(value.bundle.receipt) && record(value.bundle.keyRegistry) && hasString(value.bundle, 'bundleHash')
}

function evidenceApiCapabilities(value: unknown): boolean {
  if (!record(value) || value.schema !== 'priorseal.evidence.v1' || value.receiptPath !== '/v1/verified-action?operation=evidence&receiptId={receiptId}' || !Array.isArray(value.profiles) || !value.profiles.every(profile => record(profile) && hasString(profile, 'id')) || !hasString(value, 'verification') || !strings(value.boundaries) || !record(value.commerce) || !record(value.commerce.x402) || typeof value.commerce.x402.enabled !== 'boolean') return false
  const x402 = value.commerce.x402
  if (!x402.enabled) return true
  if (x402.product !== 'verified_action' || x402.resource !== '/v1/verified-action' || x402.operationParam !== 'operation' || !Array.isArray(x402.operations)) return false
  return x402.operations.length === 3 && x402.operations.every(operation => record(operation) && ['evidence', 'evidence-bundle', 'fresh-check'].includes(String(operation.operation)) && hasString(operation, 'price'))
}

function job(value: unknown): boolean {
  return record(value) && hasString(value, 'jobId') && hasString(value, 'state') && (value.input === undefined || record(value.input))
}

function archiveItem(value: unknown): boolean {
  return record(value) && hasString(value, 'id') && hasString(value, 'kind') && hasString(value, 'artifactHash') && hasString(value, 'status') && Number.isSafeInteger(value.createdAt)
}

function agentUsage(value: unknown): boolean {
  return record(value) && hasString(value, 'usageId') && hasString(value, 'accountId') && hasString(value, 'routeId') && hasString(value, 'requestKey') && hasString(value, 'credits') && Number.isSafeInteger(value.reservedAt) && (value.state === 'RESERVED' || value.state === 'CONSUMED' || value.state === 'RELEASED')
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
    if (value.schema !== 'priorseal.capabilities.v1' || !hasString(value, 'issuer') || !hasString(value, 'audience') || !strings(value.executionProfiles) || !Array.isArray(value.chains) || !value.chains.every(entry => Number.isSafeInteger(entry) && entry >= 0) || !strings(value.authorizers) || typeof value.workflowReady !== 'boolean' || (value.evidenceApi !== undefined && !evidenceApiCapabilities(value.evidenceApi))) invalid(path)
  } else if (route === '/v1/agent-accounts/self/usage') {
    if (!Array.isArray(value.items) || !value.items.every(agentUsage)) invalid(path)
  } else if (route === '/v1/agent-accounts/self') {
    if (!record(value.account) || !hasString(value.account, 'accountId') || !hasString(value.account, 'provisionedCredits') || !hasString(value.account, 'remainingCredits') || (value.account.status !== 'active' && value.account.status !== 'revoked')) invalid(path)
  } else if (route === '/v1/selfserve/claim') {
    if (!record(value.account) || !hasString(value.account, 'accountId') || !hasString(value.account, 'provisionedCredits') || !hasString(value.account, 'remainingCredits') || (value.account.status !== 'active' && value.account.status !== 'revoked') || !hasString(value, 'credential') || !hasString(value, 'credits') || !hasString(value, 'txHash')) invalid(path)
  } else if (route === '/v1/intents') {
    if (!record(value.intent) || !hasString(value, 'intentHash') || !record(value.policy)) invalid(path)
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
    if (operation === 'evidence') {
      if (!evidence(value)) invalid(path)
    } else if (operation === 'evidence-bundle') {
      if (!record(value) || value.schema !== 'priorseal.verification-bundle.v1' || !receipt(value.receipt) || !record(value.keyRegistry) || !hasString(value, 'bundleHash')) invalid(path)
    } else invalid(path)
  } else if (route.startsWith('/v1/receipts/')) {
    if (!receipt(value)) invalid(path)
  } else if (route === '/.well-known/priorseal-keys.json') {
    if (!Array.isArray(value.keys)) invalid(path)
  } else if (route === '/v1/archive' || route === '/v1/archive/export') {
    if (Array.isArray(value.items)) {
      if (!value.items.every(archiveItem) || !hasString(value, 'projectId') || !hasString(value, 'environment')) invalid(path)
    } else if (!archiveItem(value)) invalid(path)
  } else if (route.startsWith('/v1/archive/')) {
    if (!archiveItem(value) || !('artifact' in value)) invalid(path)
  } else {
    invalid(path)
  }
}
