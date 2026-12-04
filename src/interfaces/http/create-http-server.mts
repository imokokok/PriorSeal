import { errorCode, errorMessage } from '../../shared/error-code.mjs';
import { createServer, type IncomingMessage, type OutgoingHttpHeaders } from 'node:http';
import { randomUUID } from 'node:crypto';
import { verifyReceipt } from '../../domain/receipt-verifier.mjs';
import { SOLANA_MAINNET_CAIP2, solanaAuthorizationMessage } from '../../domain/solana.mjs';
import { isHyperliquidIocProfile } from '../../domain/hyperliquid.mjs';
import { observeEvm } from '../../infrastructure/blockchain/evm/observer.mjs';
import { createMemoryStore } from '../../infrastructure/persistence/memory-store.mjs';
import type { createPostgresStore } from '../../infrastructure/persistence/postgres-store.mjs';
import type { createD1Store } from '../../infrastructure/persistence/d1-store.mjs';
import { createKeyRegistry } from '../../domain/key-registry.mjs';
import { PriorSealError } from '../../domain/errors.mjs';
import { assertOnlyFields } from '../../shared/safe-json.mjs';
import { createIntent } from '../../application/intents/create-intent.mjs';
import { authorizeIntent } from '../../application/authorizations/authorize-intent.mjs';
import { AUTHORIZATION_SCHEMA, assertIssuableAuthorization, authorizationTypedData, buildAuthorization, verifyAuthorizedReceipt } from '../../domain/authorization.mjs';
import { observeExecution, type ExecutionObserver } from '../../application/observations/observe-execution.mjs';
import { createMemoryRateLimiter } from './rate-limiter.mjs';
import { readJsonBody, requestPath } from './request-parser.mjs';
import { errorBody, sendJson } from './response-writer.mjs';
import { hashJson } from '../../domain/hashing.mjs';
import { buildX402PaymentEvidence, signX402PaymentEvidence } from '../../domain/x402-payment-evidence.mjs';
import { buildX402PaymentLedgerEvent, x402PaymentLedgerId } from '../../domain/x402-payment-ledger.mjs';
import { createStaticAssetHandler } from './static-assets.mjs';
import { buildVerificationBundle } from '../../domain/verification-bundle.mjs';
import { buildEvidenceEnvelope } from '../../domain/evidence-api.mjs';
import { buildFreshEvidenceCheck, signFreshEvidenceCheck } from '../../domain/fresh-evidence-check.mjs';
import { buildIntegrationReadiness, INTEGRATION_READINESS_PATH, INTEGRATION_READINESS_SMOKE_PATH, VERIFIED_ACTION_PATH, VERIFIED_ACTION_READINESS_PATH, signIntegrationReadiness, type IntegrationReadinessInspection } from '../../domain/integration-readiness.mjs';
import { assertIssuableIntentInput } from '../../domain/intent.mjs';
import { evaluateAuthorizationPolicy, evaluateNewIntentPolicyCompatibility } from '../../domain/intent-policy.mjs';
import { assertEd25519KeyPair } from '../../domain/ed25519.mjs';
import { createArchiveAccess, archiveEntry, archiveQuery } from '../../application/archive/evidence-archive.mjs';
import { deploymentCapabilities } from '../../application/capabilities.mjs';
import { createRequestDeadline } from './request-deadline.mjs';
import type { createDigiCertTimestampProvider } from '../../infrastructure/timestamp/digicert-rfc3161-client.mjs';
import type { createHttpWitnessProvider } from '../../infrastructure/witness/http-witness-client.mjs';
import type { createObservationWorker } from '../../application/observations/observation-worker.mjs';
import type { AuthorizationAcceptance } from '../../domain/authorization.mjs';
import type { parsePolicyDocument } from '../../infrastructure/policy/file-policy-provider.mjs';
import { createX402PaymentService, discoverX402AvailableNetworks, matchX402Route, type X402Config, type X402PaymentContext } from '../../infrastructure/payments/x402-exact-evm.mjs';
import type { AgentMeter, AgentUsageReservation } from '../../application/commerce/agent-meter.mjs';
import type { SelfserveClaim } from '../../application/commerce/selfserve-claim.mjs';
import { x402CreditPurchaseId, type X402CreditPacks } from '../../application/commerce/x402-credit-packs.mjs';
import { handlePriorSealMcpRequest } from '../mcp/priorseal-mcp.mjs';
import { getAddress } from 'viem';
import { verifyInsightReadOnlyMarketContext } from '../../application/market-context/verify-insight-market-context.mjs';
import { corsHeaders } from './cors-headers.mjs';
import { versionPayload } from './http-metadata.mjs';

const ERROR_STATUS = Object.freeze({ ARCHIVE_UNAUTHORIZED: 401, ARCHIVE_FORBIDDEN: 403, ARCHIVE_CONFLICT: 409, ARCHIVE_HASH_MISMATCH: 409, ARCHIVE_OBJECT_VERSION_UNSUPPORTED: 409, ARCHIVE_INDEX_MISSING: 404, ARCHIVE_INTEGRITY_FAILURE: 500, ARCHIVE_OBJECT_MISSING: 503, ARCHIVE_STORAGE_NOT_CONFIGURED: 503, ARCHIVE_STORAGE_UNAVAILABLE: 503, ARCHIVE_WRITE_UNVERIFIED: 503, AGENT_CREDENTIAL_REQUIRED: 401, AGENT_CREDENTIAL_INVALID: 403, AGENT_CREDITS_EXHAUSTED: 402, INVALID_JSON: 400, INVALID_REQUEST: 400, UNKNOWN_FIELD: 400, DANGEROUS_JSON_KEY: 400, JSON_TOO_DEEP: 400, INVALID_INTENT: 400, INVALID_AUTHORIZATION: 400, MISSING_AUTHORIZATION_SIGNATURE: 400, INVALID_AUTHORIZATION_SIGNATURE: 400, AUTHORIZATION_AUDIENCE_MISMATCH: 400, AUTHORIZATION_NOT_YET_VALID: 400, AUTHORIZATION_ISSUED_IN_FUTURE: 400, AUTHORIZATION_POLICY_MISMATCH: 409, AUTHORIZATION_EXPIRED: 410, AUTHORIZATION_ALREADY_USED: 409, AUTHORIZATION_NONCE_REUSED: 409, INVALID_TIMESTAMP_EVIDENCE: 400, INVALID_TIMESTAMP_PROFILE: 400, TIMESTAMP_POLICY_MISMATCH: 409, TIMESTAMP_AUTHORIZATION_MISMATCH: 409, TIMESTAMP_RESPONSE_HASH_MISMATCH: 409, TIMESTAMP_METADATA_MISMATCH: 409, INVALID_TIMESTAMP_POLICY: 400, TIMESTAMP_CLOCK_SKEW: 409, TIMESTAMP_AFTER_EXECUTION: 409, INVALID_TIMESTAMP_SIGNATURE: 409, INVALID_TIMESTAMP_CERTIFICATE_USAGE: 409, UNTRUSTED_TIMESTAMP_ROOT: 409, TIMESTAMP_SERVICE_UNAVAILABLE: 503, TIMESTAMP_NOT_CONFIGURED: 503, INVALID_TIMESTAMP_RESPONSE: 502, INVALID_WITNESS_POLICY: 400, INVALID_WITNESS_EVIDENCE: 400, WITNESS_POLICY_MISMATCH: 409, WITNESS_AUTHORIZATION_MISMATCH: 409, WITNESS_ACCEPTANCE_MISMATCH: 409, WITNESS_QUORUM_NOT_MET: 409, WITNESS_QUORUM_UNAVAILABLE: 503, WITNESS_NOT_CONFIGURED: 503, TRANSPARENCY_ANCHOR_REQUIRED: 409, TRANSPARENCY_AFTER_EXECUTION: 409, INVALID_CHAIN_ID: 400, INVALID_TX_HASH: 400, INVALID_ADDRESS: 400, INVALID_ASSET: 400, INVALID_UINT: 400, INVALID_TIME: 400, INVALID_IDENTIFIER: 400, INVALID_CONSTRAINT: 400, ERC4337_ENTRY_POINT_NOT_TRUSTED: 403, ERC4337_ENTRY_POINT_MISMATCH: 409, ERC4337_CODE_HASH_MISMATCH: 409, ERC4337_ACCOUNT_CALL_UNSUPPORTED: 409, ERC4337_ACCOUNT_CALL_MISMATCH: 409, ERC4337_SAFE_ACCOUNT_UNTRUSTED: 409, ERC4337_EVENT_MISMATCH: 409, ERC4337_EIP7702_UNTRUSTED: 403, ERC4337_EIP7702_AUTH_MISMATCH: 409, ERC4337_EIP7702_OPERATION_MISMATCH: 409, ERC4337_EIP7702_TRACE_UNAVAILABLE: 503, UNSUPPORTED_EXECUTION_ADAPTER: 400, INVALID_IDEMPOTENCY_KEY: 400, UNSUPPORTED_MEDIA_TYPE: 415, REQUEST_TOO_LARGE: 413, IDEMPOTENCY_CONFLICT: 409, POLICY_REJECTED: 403, INTENT_NOT_FOUND: 404, AUTHORIZATION_NOT_FOUND: 404, RECEIPT_NOT_FOUND: 404, FRESH_CHECK_UNSUPPORTED: 409, NOT_FOUND: 404, REQUEST_TIMEOUT: 504, ISSUER_NOT_CONFIGURED: 503, AUTHORIZATION_VERIFIER_UNAVAILABLE: 503, RATE_LIMITER_UNAVAILABLE: 503, RPC_NOT_CONFIGURED: 503, RPC_TIMEOUT: 503, RPC_FAILURE: 503, RPC_UNAVAILABLE: 503, RPC_HTTP_ERROR: 502, RPC_CALL_FAILED: 502, RPC_INVALID_RESPONSE: 502, SOLANA_CLUSTER_MISMATCH: 502 });
const AGENT_ACCOUNT_ERROR_STATUS = Object.freeze({ AGENT_OPERATOR_CREDENTIAL_INVALID: 403, AGENT_ACCOUNT_INVALID: 400, AGENT_ACCOUNT_NOT_FOUND: 404, AGENT_ACCOUNT_EXISTS: 409, AGENT_IDEMPOTENCY_REQUIRED: 400 });
const HYPERLIQUID_ERROR_STATUS = Object.freeze({ INVALID_HYPERLIQUID_ORDER: 400, INVALID_HYPERLIQUID_EXECUTION: 400, INVALID_HYPERLIQUID_CLOID: 400 });
const CLAIM_ERROR_STATUS = Object.freeze({ CLAIM_INVALID_REQUEST: 400, CLAIM_SIGNATURE_INVALID: 400, CLAIM_TX_NOT_FOUND: 404, CLAIM_TX_NOT_ACCEPTED: 400, CLAIM_TX_SENDER_MISMATCH: 403, CLAIM_TX_FAILED: 400, CLAIM_BELOW_MINIMUM: 400, CLAIM_ACCOUNT_PREEXISTING: 409, CLAIM_ACCOUNT_REVOKED: 403, CLAIM_CHAIN_UNAVAILABLE: 503 });

function requester(req: IncomingMessage, trustProxy: boolean) { return trustProxy ? String(req.headers['cf-connecting-ip'] ?? '').trim() || String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.socket.remoteAddress || 'unknown' : req.socket.remoteAddress || 'unknown'; }

type X402EntrySource = 'direct' | 'docs' | 'bazaar' | 'mcp' | 'sdk' | 'unknown';
const X402_ENTRY_SOURCES = new Set<X402EntrySource>(['direct', 'docs', 'bazaar', 'mcp', 'sdk', 'unknown']);
const EXPERIENCE_EVENTS = new Set(['choose_path', 'flagship_workflow', 'new_verified_action', 'verification_completed']);

/**
 * Attribution is intentionally bounded and optional. It is never used for
 * access control, pricing, or payment settlement, and avoids collecting an
 * address, IP, user agent, or arbitrary campaign string in operational logs.
 */
function x402EntrySource(req: IncomingMessage): X402EntrySource {
  const header = req.headers['x-priorseal-entry-source'];
  const value = (Array.isArray(header) ? header[0] : header)?.trim().toLowerCase();
  return value && X402_ENTRY_SOURCES.has(value as X402EntrySource) ? value as X402EntrySource : 'unknown';
}

/** A bounded product stage for commercial-funnel aggregates; never an identity. */
function x402JourneyStage(path: string, requestUrl: string | undefined) {
  if (path !== VERIFIED_ACTION_PATH) return 'PAID_RESOURCE';
  try {
    return new URL(requestUrl ?? path, 'http://priorseal.local').searchParams.get('operation') === 'readiness' ? 'TARGET_INSPECTED' : 'PAID_RESOURCE';
  } catch { return 'TARGET_INSPECTED'; }
}

type HttpStore = ReturnType<typeof createMemoryStore> | ReturnType<typeof createPostgresStore> | ReturnType<typeof createD1Store>;
type HttpServerOptions = { archiveCredentials?: unknown; rpcChainIds?: number[]; erc4337EntryPoints?: { chainId: number; version: '0.6' | '0.7' | '0.8' | '0.9'; address: string; codeHash: string }[]; safe4337Trust?: { chainId: number; version: '0.6' | '0.7' | '0.8' | '0.9'; entryPointAddress: string; moduleAddress: string; moduleCodeHash: string; safeProxyCodeHash: string; safeSingletonCodeHash: string }[]; eip7702Delegates?: { chainId: number; address: string; codeHash: string }[]; hyperliquidSpotIocConfigured?: boolean; proofMode?: string; store?: HttpStore; agentMeter?: AgentMeter | null; selfserveClaim?: SelfserveClaim | null; x402CreditPacks?: X402CreditPacks; issuer?: string; privateKeyPem?: string; publicKeyPem?: string; keyId?: string; keyRegistry?: ReturnType<typeof createKeyRegistry>; policy?: ReturnType<typeof parsePolicyDocument>; authorizationAudience?: string; verifyContractSignature?: (input: { authorization: ReturnType<typeof buildAuthorization>; digest: `0x${string}`; signature: string }) => Promise<boolean> | boolean; timestampProvider?: ReturnType<typeof createDigiCertTimestampProvider> | null; requireTimestamp?: boolean; witnessProvider?: ReturnType<typeof createHttpWitnessProvider> | null; requireWitnessQuorum?: boolean; transparencyProvider?: ((acceptance: AuthorizationAcceptance, options?: { before?: number }) => Promise<{ checkpoint?: { anchor?: { anchoredAt: number } | null } | null }>) | null; observationWorker?: ReturnType<typeof createObservationWorker> | null; maxBodyBytes?: number; rateLimit?: number; rateLimiter?: { allow: (key: string, now: number) => boolean | Promise<boolean> }; requestTimeoutMs?: number; observer?: ExecutionObserver; integrationReadinessInspector?: (input: { chainId: number; subjectAddress: string; signal?: AbortSignal }) => Promise<IntegrationReadinessInspection>; corsOrigins?: string[]; trustProxy?: boolean; publicPaidCommerceEnabled?: boolean; x402?: X402Config; version?: string; staticDir?: string; logger?: { error?: (entry: Record<string, unknown>) => void; info?: (entry: Record<string, unknown>) => void } | null; now?: () => number; marketContextKeyRegistryFetcher?: typeof fetch };

export function createHttpServer({ archiveCredentials = null, rpcChainIds, erc4337EntryPoints = [], safe4337Trust = [], eip7702Delegates = [], hyperliquidSpotIocConfigured = false, proofMode, store = createMemoryStore(), agentMeter = null, selfserveClaim = null, x402CreditPacks, issuer = 'priorseal-local', privateKeyPem, publicKeyPem, keyId = 'default', keyRegistry = createKeyRegistry(publicKeyPem ? [{ issuer, keyId, algorithm: 'Ed25519', publicKey: publicKeyPem, status: 'active', validFrom: null, validUntil: null }] : []), policy = null, authorizationAudience = 'priorseal', verifyContractSignature, timestampProvider = null, requireTimestamp = false, witnessProvider = null, requireWitnessQuorum = false, transparencyProvider = null, observationWorker = null, maxBodyBytes = 64 * 1024, rateLimit = 60, rateLimiter = createMemoryRateLimiter({ limit: rateLimit }), requestTimeoutMs = 15_000, observer = async (request) => { if (request.kind !== 'evm-transaction') throw new PriorSealError('UNSUPPORTED_EXECUTION_ADAPTER', `No default HTTP observer for ${request.kind}`); return observeEvm(request); }, integrationReadinessInspector, corsOrigins = [], trustProxy = false, publicPaidCommerceEnabled = true, x402, version = process.env.PRIORSEAL_BUILD_VERSION ?? 'dev', staticDir, logger = null, now = () => Date.now(), marketContextKeyRegistryFetcher }: HttpServerOptions = {}) {
  if (privateKeyPem || publicKeyPem) {
    if (!privateKeyPem || !publicKeyPem) throw new TypeError('Issuer private and public keys must be configured together');
    assertEd25519KeyPair(privateKeyPem, publicKeyPem);
  }
  const archiveAccess = createArchiveAccess(archiveCredentials);
  const serveStaticAsset = staticDir ? createStaticAssetHandler(staticDir) : null;
  const x402Payments = x402 ? createX402PaymentService(x402) : null;
  const readDeploymentCapabilities = async () => {
    // A facilitator outage must not turn a discovery request into a false
    // payment claim. The payment route remains fail-closed and discovery
    // reports no currently available rail until facilitator discovery recovers.
    const x402AvailableNetworks = x402 ? await discoverX402AvailableNetworks(x402).catch(() => []) : undefined;
    return deploymentCapabilities({ issuer, audience: authorizationAudience, keyConfigured: Boolean(privateKeyPem && publicKeyPem), policy, proofMode: proofMode ?? (requireTimestamp ? 'rfc3161' : requireWitnessQuorum ? 'witness-quorum' : 'issuer'), timestampConfigured: Boolean(timestampProvider), witnessConfigured: Boolean(witnessProvider), anchorConfigured: Boolean(transparencyProvider), rpcChainIds, erc4337EntryPoints, safe4337Trust, eip7702Delegates, hyperliquidSpotIocConfigured, store, archiveEnabled: Boolean(archiveAccess), contractSignatureConfigured: typeof verifyContractSignature === 'function', publicPaidCommerceEnabled, x402, x402AvailableNetworks, agentMeter, selfserveClaim, x402CreditPacks, now: now() });
  };
  return createServer({ requestTimeout: requestTimeoutMs }, async (req, res) => {
    const requestId = typeof req.headers['x-request-id'] === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(req.headers['x-request-id']) ? req.headers['x-request-id'] : randomUUID();
    const path = requestPath(req);
    const deadline = createRequestDeadline(req, requestTimeoutMs); const cleanup = () => deadline.cleanup();
    res.once('close', cleanup); res.once('finish', cleanup);
    const paidRoute = matchPaidRoute(x402, req.method, path, req.url); const cors = corsHeaders(req.headers.origin, corsOrigins);
    let captureResponse = false;
    let capturedResponse: { status: number; body: unknown; headers: OutgoingHttpHeaders } | undefined;
    let meterReservation: AgentUsageReservation | undefined;
    let meterResponseStatus: number | undefined;
    let meterOutcome: boolean | undefined;
    const respond = (status: number, body: unknown, headers: OutgoingHttpHeaders = {}) => {
      meterResponseStatus = status;
      const responseHeaders = { ...cors, ...(meterReservation ? { 'x-priorseal-usage-id': meterReservation.usageId } : {}), ...(path.startsWith('/v1/archive') ? { 'cache-control': 'private, no-store', vary: 'Authorization, Origin' } : {}), ...headers };
      if (captureResponse) { capturedResponse = { status, body, headers: responseHeaders }; return; }
      return sendJson(res, status, body, requestId, responseHeaders);
    };
    const dispatch = async () => {
      if (path === '/mcp' && typeof req.headers.origin === 'string' && !mcpOriginAllowed(req.headers.origin, corsOrigins)) return respond(403, errorBody('ORIGIN_FORBIDDEN', 'MCP browser origin is not allowed', requestId));
      if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
      if (!['GET', 'POST', 'HEAD'].includes(req.method ?? '')) return respond(405, errorBody('METHOD_NOT_ALLOWED', 'Method not allowed', requestId), { allow: 'GET, POST, OPTIONS, HEAD' });
      if (path === '/mcp' && req.method !== 'POST') return respond(405, errorBody('METHOD_NOT_ALLOWED', 'PriorSeal MCP accepts POST requests', requestId), { allow: 'POST, OPTIONS' });
      if (['GET', 'HEAD'].includes(req.method ?? '') && path === '/i') {
        logger?.info?.({ event: 'experience.measurement', name: 'flagship_workflow' });
        return res.writeHead(302, { location: 'https://www.oracleinsight.xyz/', 'cache-control': 'no-store' }).end();
      }
      if (['GET', 'HEAD'].includes(req.method ?? '') && path === '/health/live') return respond(200, { status: 'ok', requestId });
      if (['GET', 'HEAD'].includes(req.method ?? '') && path === '/health/ready') return respond(200, { status: 'ready', storage: 'health' in store ? await store.health() : 'unknown', requestId });
      if (!paidRoute && req.method === 'GET' && serveStaticAsset && await serveStaticAsset({ pathname: path, req, res })) return;
      if (!paidRoute && !await rateLimiter.allow(requester(req, trustProxy), now())) return respond(429, errorBody('RATE_LIMITED', 'Too many requests', requestId), { 'retry-after': '60' });
      const body = req.method === 'POST' ? await readJsonBody(req, path === '/v1/archive' ? Math.max(maxBodyBytes, 1024 * 1024) : maxBodyBytes, deadline.signal) : {};
      if (req.method === 'POST' && path === '/v1/market-context/verify') {
        assertOnlyFields(body, ['request', 'decision'], 'market context verification');
        if (!body.request || typeof body.request !== 'object' || Array.isArray(body.request) || !body.decision || typeof body.decision !== 'object' || Array.isArray(body.decision)) {
          throw new PriorSealError('INVALID_REQUEST', 'request and decision must be objects');
        }
        try {
          const context = await verifyInsightReadOnlyMarketContext({ request: body.request, decision: body.decision, now: now(), ...(marketContextKeyRegistryFetcher ? { fetcher: marketContextKeyRegistryFetcher } : {}) });
          return respond(200, { context, requestId }, { 'cache-control': 'no-store' });
        } catch (error) {
          if (error instanceof PriorSealError && error.code.startsWith('INSIGHT_KEY_REGISTRY_')) {
            const status = error.code === 'INSIGHT_KEY_REGISTRY_UNAVAILABLE' ? 503 : 502;
            return respond(status, errorBody(error.code, error.message, requestId), { 'cache-control': 'no-store' });
          }
          if (error instanceof PriorSealError && error.code === 'MARKET_CONTEXT_INVALID') {
            return respond(400, errorBody(error.code, error.message, requestId), { 'cache-control': 'no-store' });
          }
          throw error;
        }
      }
      if (req.method === 'POST' && path === '/v1/experience-events') {
        assertOnlyFields(body, ['event'], 'Experience event');
        if (typeof body.event !== 'string' || !EXPERIENCE_EVENTS.has(body.event)) throw new PriorSealError('INVALID_REQUEST', 'Experience event is not supported');
        logger?.info?.({ event: 'experience.measurement', name: body.event });
        return res.writeHead(204, { ...cors, 'cache-control': 'no-store' }).end();
      }
      if (req.method === 'POST' && path === '/mcp') {
        const response = await handlePriorSealMcpRequest(body, {
          version,
          requestHeaders: {
            protocolVersion: typeof req.headers['mcp-protocol-version'] === 'string' ? req.headers['mcp-protocol-version'] : undefined,
            method: typeof req.headers['mcp-method'] === 'string' ? req.headers['mcp-method'] : undefined,
            name: typeof req.headers['mcp-name'] === 'string' ? req.headers['mcp-name'] : undefined,
            accept: typeof req.headers.accept === 'string' ? req.headers.accept : undefined,
          },
          execute: async ({ name, arguments: toolArguments }) => {
            const metered = async <T,>(meteredPath: string, operation: () => Promise<T>) => {
              if (agentMeter) {
                const credential = typeof req.headers['x-priorseal-agent-key'] === 'string' ? req.headers['x-priorseal-agent-key'] : undefined;
                const requestKey = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined;
                const authorized = await agentMeter.authorize({ method: 'POST', pathname: meteredPath, credential, requestKey, now: now() });
                meterReservation = authorized?.reservation;
                meterOutcome = false;
              }
              const result = await operation();
              meterOutcome = true;
              return result;
            };
            if (name === 'priorseal_get_capabilities') {
              assertOnlyFields(toolArguments, [], 'PriorSeal MCP capabilities arguments');
              return readDeploymentCapabilities();
            }
            if (name === 'priorseal_prepare_authorization' || name === 'priorseal_prepare_controlled_execution') {
              const input = mcpInput(toolArguments, name === 'priorseal_prepare_controlled_execution' ? 'controlled-execution preparation' : 'authorization preparation');
              assertIssuableIntentInput(input.intent);
              const preparedAt = Math.floor(now() / 1000);
              const authorization = assertIssuableAuthorization(buildAuthorization({ ...input, audience: authorizationAudience, policyHash: policy ? `0x${hashJson(policy)}` : `0x${'0'.repeat(64)}` }));
              if (authorization.schema !== AUTHORIZATION_SCHEMA) throw new PriorSealError('INVALID_AUTHORIZATION', 'Legacy authorization schemas are verification-only');
              if (authorization.issuedAt > preparedAt) throw new PriorSealError('AUTHORIZATION_ISSUED_IN_FUTURE', 'Authorization issuedAt cannot be in the future');
              if (preparedAt > authorization.expiresAt) throw new PriorSealError('AUTHORIZATION_EXPIRED', 'Authorization has already expired');
              const compatibility = evaluateNewIntentPolicyCompatibility(authorization.intent, policy ?? {});
              if (!compatibility.allowed) throw new PriorSealError('POLICY_REJECTED', 'Authorization policy cannot enforce descriptive exact-call semantics', compatibility);
              const policyResult = policy ? evaluateAuthorizationPolicy(authorization, policy, preparedAt) : { allowed: true, reasonCodes: [], policyId: null, evaluatedAt: preparedAt };
              if (!policyResult.allowed) throw new PriorSealError('POLICY_REJECTED', 'Authorization rejected by policy before signing', policyResult);
              const typedData = jsonSafe(authorization.authorizer.type === 'solana-ed25519' ? { profile: 'solana-ed25519', message: solanaAuthorizationMessage(authorization) } : authorizationTypedData(authorization));
              if (name === 'priorseal_prepare_controlled_execution') {
                const capabilities = await readDeploymentCapabilities();
                return { authorization, typedData, capabilities, controlledExecution: controlledExecutionWorkflow() };
              }
              return { authorization, typedData };
            }
            if (name === 'priorseal_accept_authorization') {
              const input = mcpInput(toolArguments, 'authorization acceptance');
              return metered('/v1/authorizations', async () => {
                const result = await authorizeIntent({ input, idempotencyKey: typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined, store, privateKeyPem, issuer, keyId, policy, audience: authorizationAudience, verifyContractSignature, timestampProvider, requireTimestamp, witnessProvider, requireWitnessQuorum, now });
                return result.response;
              });
            }
            if (name === 'priorseal_get_authorization') {
              const authorizationId = mcpIdentifier(toolArguments, 'authorizationId', 'authorization');
              const record = await store.getAuthorization?.(authorizationId);
              if (!record) throw new PriorSealError('AUTHORIZATION_NOT_FOUND', 'Authorization not found');
              return record;
            }
            if (name === 'priorseal_observe_execution') {
              const input = mcpInput(toolArguments, 'execution observation');
              return metered('/v1/executions/observe', async () => {
                const result = await observeExecution({ input, store, observer, signal: deadline.signal, privateKeyPem, issuer, keyId, publicKeyPem, idempotencyKey: typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined, transparencyProvider, authorizationAudience, verifyContractSignature, now });
                const response = result.response as { observation: { status: string } } & Record<string, unknown>;
                let observationJob = null;
                if (observationWorker && ['PENDING', 'NOT_FOUND', 'RPC_ERROR', 'RPC_TIMEOUT'].includes(response.observation.status)) {
                  if (typeof input.txHash !== 'string') throw new PriorSealError('INVALID_REQUEST', 'Observation transaction hash is required');
                  const observationCycle = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : requestId;
                  const observationFingerprint = hashJson(input);
                  observationJob = await observationWorker.enqueuePersistent({ ...input, txHash: input.txHash, idempotencyKey: `observation:${observationFingerprint}:${observationCycle}`, coalesceKey: `observation:${observationFingerprint}` });
                }
                return includeEvidenceBundleForMeteredObservation({ ...response, ...(observationJob ? { observationJob } : {}) }, meterReservation, issuer, keyRegistry, Math.floor(now() / 1000));
              });
            }
            if (name === 'priorseal_get_observation_job') {
              const jobId = mcpIdentifier(toolArguments, 'jobId', 'observation job');
              if (!observationWorker) throw new PriorSealError('NOT_FOUND', 'Observation jobs are not enabled');
              const job = await observationWorker.get(jobId);
              if (!job) throw new PriorSealError('NOT_FOUND', 'Observation job not found');
              return job;
            }
            if (name === 'priorseal_get_receipt' || name === 'priorseal_get_evidence_bundle' || name === 'priorseal_get_evidence' || name === 'priorseal_get_fresh_evidence_check') {
              const receiptId = mcpIdentifier(toolArguments, 'receiptId', 'receipt');
              const receipt = await store.getReceipt(receiptId);
              if (!receipt) throw new PriorSealError('RECEIPT_NOT_FOUND', 'Receipt not found');
              if (name === 'priorseal_get_receipt') return receipt;
              // MCP remains a free discovery surface.  It never materializes a
              // paid export; instead an agent receives the exact x402 resource
              // URL and can decide whether to pay through its own wallet rail.
              return paidEvidenceHandoff({ receiptId, kind: name === 'priorseal_get_evidence_bundle' ? 'bundle' : name === 'priorseal_get_evidence' ? 'envelope' : 'fresh-check', x402, publicPaidCommerceEnabled });
            }
            if (name === 'priorseal_verify_receipt') {
              assertOnlyFields(toolArguments, ['receipt'], 'PriorSeal MCP receipt verification arguments');
              const receipt = isRecord(toolArguments.receipt) ? toolArguments.receipt : null;
              if (!receipt) throw new PriorSealError('INVALID_REQUEST', 'Receipt verification requires a receipt object');
              const entry = keyRegistry.get(typeof receipt.keyId === 'string' ? receipt.keyId : '');
              const verificationOptions = { key: entry, now: Math.floor(now() / 1000) };
              const result = !entry ? { valid: false, code: 'UNKNOWN_KEY' }
                : ['priorseal.execution-receipt.v2', 'priorseal.execution-receipt.v3'].includes(String(receipt.schema))
                  ? await verifyAuthorizedReceipt(receipt, entry.publicKey, { ...verificationOptions, audience: authorizationAudience, verifyContractSignature })
                  : verifyReceipt(receipt, entry.publicKey, { ...verificationOptions, keyId: entry.keyId });
              return { convenienceEndpoint: true, independentVerification: 'Use the local verifier; do not trust this API response alone.', result };
            }
            throw new PriorSealError('INVALID_REQUEST', 'Unknown PriorSeal MCP tool');
          },
        });
        return respond(response.status, response.body, response.headers);
      }
      if (req.method === 'GET' && path === '/v1/capabilities') return respond(200, await readDeploymentCapabilities(), { 'cache-control': 'no-store' });
      if (req.method === 'GET' && path === VERIFIED_ACTION_PATH) {
        const url = new URL(req.url ?? path, 'http://priorseal.local');
        const operation = paidRoute?.operation;
        if (!operation) throw new PriorSealError('INVALID_REQUEST', 'Select one supported Verified Action operation');
        assertVerifiedActionQuery(url, operation);
        if (operation === 'readiness') {
        if (!privateKeyPem || !publicKeyPem) throw new PriorSealError('ISSUER_NOT_CONFIGURED', 'Integration readiness requires a configured issuer key');
        if (!integrationReadinessInspector || !x402) throw new PriorSealError('RPC_UNAVAILABLE', 'Integration readiness inspection is not configured');
        const input = integrationReadinessInput(url);
        const inspected = await integrationReadinessInspector({ ...input, signal: deadline.signal });
        const registry = keyRegistryDocument(issuer, keyRegistry);
        const report = buildIntegrationReadiness({
          ...input,
          inspection: inspected,
          issuer,
          keyId,
          issuedAt: Math.floor(now() / 1000),
          keyRegistry: { schema: registry.schema, hash: hashJson(registry), url: new URL('/.well-known/priorseal-keys.json', x402.resourceOrigin).toString() },
          payment: { protocol: 'x402', method: 'GET', path: VERIFIED_ACTION_READINESS_PATH, price: paidRoute.price },
        });
        return respond(200, signIntegrationReadiness(report, privateKeyPem));
        }
        if (operation === 'evidence-bundle' || operation === 'evidence' || operation === 'fresh-check') {
          const receiptId = verifiedActionReceiptId(url);
          const receipt = await store.getReceipt(receiptId);
          if (!receipt) throw new PriorSealError('RECEIPT_NOT_FOUND', 'Receipt not found');
          if (operation === 'evidence-bundle') return respond(200, buildVerificationBundle({ receipt, keyRegistry: keyRegistryDocument(issuer, keyRegistry), assembledAt: Math.floor(now() / 1000) }));
          if (operation === 'evidence') {
            const bundle = buildVerificationBundle({ receipt, keyRegistry: keyRegistryDocument(issuer, keyRegistry), assembledAt: Math.floor(now() / 1000) });
            return respond(200, buildEvidenceEnvelope(bundle));
          }
          if (!privateKeyPem || !publicKeyPem) throw new PriorSealError('ISSUER_NOT_CONFIGURED', 'Fresh evidence checks require a configured issuer key');
          const checked = await createFreshEvidenceCheck({ receipt, keyRegistry, publicKeyPem, authorizationAudience, verifyContractSignature, observer, issuer, keyId, privateKeyPem, now: Math.floor(now() / 1000), signal: deadline.signal });
          return respond(200, checked);
        }
      }
      if (agentMeter && req.method === 'GET' && path === '/v1/agent-accounts/self/usage') {
        const limit = agentUsageLimit(new URL(req.url ?? '/', 'http://priorseal.local').searchParams.get('limit'));
        return respond(200, { items: await agentMeter.usage(typeof req.headers['x-priorseal-agent-key'] === 'string' ? req.headers['x-priorseal-agent-key'] : undefined, limit), requestId }, { 'cache-control': 'private, no-store' });
      }
      if (agentMeter && req.method === 'GET' && path === '/v1/agent-accounts/self') return respond(200, { account: await agentMeter.inspect(typeof req.headers['x-priorseal-agent-key'] === 'string' ? req.headers['x-priorseal-agent-key'] : undefined), requestId }, { 'cache-control': 'private, no-store' });
      if (agentMeter && req.method === 'POST' && path === '/v1/agent-accounts') {
        assertOnlyFields(body, ['accountId', 'provisionedCredits'], 'agent account create');
        const result = await agentMeter.operator.issue({ operatorCredential: typeof req.headers['x-priorseal-operator-key'] === 'string' ? req.headers['x-priorseal-operator-key'] : undefined, accountId: String(body.accountId ?? ''), provisionedCredits: String(body.provisionedCredits ?? '') });
        return respond(201, { ...result, requestId }, { 'cache-control': 'no-store' });
      }
      const creditAccountMatch = agentMeter && req.method === 'POST' && path.match(/^\/v1\/agent-accounts\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})\/credits$/);
      if (creditAccountMatch) {
        assertOnlyFields(body, ['credits', 'reference'], 'agent account credit');
        if (body.reference !== undefined && body.reference !== null && typeof body.reference !== 'string') throw new PriorSealError('INVALID_REQUEST', 'Agent credit reference must be a string or null');
        const result = await agentMeter.operator.credit({ operatorCredential: typeof req.headers['x-priorseal-operator-key'] === 'string' ? req.headers['x-priorseal-operator-key'] : undefined, accountId: creditAccountMatch[1], credits: String(body.credits ?? ''), requestKey: typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined, reference: typeof body.reference === 'string' ? body.reference : null, now: now() });
        return respond(result.replay ? 200 : 201, { account: result.account, operation: result.operation, requestId }, { 'cache-control': 'no-store', ...(result.replay ? { 'idempotency-replayed': 'true' } : {}) });
      }
      const revokeAccountMatch = agentMeter && req.method === 'POST' && path.match(/^\/v1\/agent-accounts\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})\/revoke$/);
      if (revokeAccountMatch) {
        assertOnlyFields(body, [], 'agent account revoke');
        const account = await agentMeter.operator.revoke({ operatorCredential: typeof req.headers['x-priorseal-operator-key'] === 'string' ? req.headers['x-priorseal-operator-key'] : undefined, accountId: revokeAccountMatch[1] });
        return respond(200, { account, requestId }, { 'cache-control': 'no-store' });
      }
      if (selfserveClaim && req.method === 'POST' && path === '/v1/selfserve/claim') {
        assertOnlyFields(body, ['signature', 'txHash'], 'selfserve claim');
        const result = await selfserveClaim.claim({ txHash: String(body.txHash ?? ''), signature: String(body.signature ?? '') });
        return respond(result.replay ? 200 : 201, { account: result.account, credential: result.credential, credits: result.credits, txHash: result.txHash, requestId }, { 'cache-control': 'no-store' });
      }
      const creditPurchaseMatch = agentMeter && req.method === 'GET' && path.match(/^\/v1\/agent-credit-packs\/purchases\/(xcp_[0-9a-f]{32})$/);
      if (creditPurchaseMatch) {
        const purchase = await agentMeter.commerce.getX402CreditPackPurchase({ credential: typeof req.headers['x-priorseal-agent-key'] === 'string' ? req.headers['x-priorseal-agent-key'] : undefined, purchaseId: creditPurchaseMatch[1] });
        return respond(200, { purchase, requestId }, { 'cache-control': 'private, no-store' });
      }
      const creditPack = req.method === 'GET' ? x402CreditPacks?.findByPath(req.url ?? path) : undefined;
      if (creditPack) {
        if (!agentMeter || !paymentContext || !paymentResourceUrl) throw new PriorSealError('NOT_FOUND', 'Credit-pack checkout is not configured');
        const paymentLedgerId = x402PaymentLedgerId(paymentContext, paymentResourceUrl);
        const purchase = await agentMeter.commerce.authorizeX402CreditPack({
          credential: typeof req.headers['x-priorseal-agent-key'] === 'string' ? req.headers['x-priorseal-agent-key'] : undefined,
          purchaseId: x402CreditPurchaseId(paymentLedgerId),
          paymentLedgerId,
          packId: creditPack.packId,
          credits: creditPack.credits,
          priceUsd: creditPack.priceUsd,
          resourceUrl: paymentResourceUrl,
          authorizedAt: now(),
        });
        return respond(200, {
          schema: 'priorseal.x402-credit-pack-checkout.v1',
          status: 'PAYMENT_SETTLEMENT_PENDING',
          purchase: { purchaseId: purchase.purchaseId, packId: purchase.packId, credits: purchase.credits, priceUsd: purchase.priceUsd },
          delivery: 'After successful x402 settlement, PriorSeal credits the authenticated Agent account exactly once. This checkout cannot authorize a subject-chain action.',
          requestId,
        }, { 'cache-control': 'no-store' });
      }
      if (path === '/v1/archive' || path.startsWith('/v1/archive/')) {
        if (!archiveAccess) throw new PriorSealError('NOT_FOUND', 'Project archive is not enabled');
        const access = archiveAccess.authenticate(typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined);
        if (req.method === 'GET' && path === '/v1/archive') return respond(200, await store.listArchiveEntries(archiveQuery(new URL(req.url ?? '/', 'http://priorseal.local'), access)));
        if (req.method === 'GET' && path === '/v1/archive/export') {
          const url = new URL(req.url ?? '/', 'http://priorseal.local');
          if (!url.searchParams.has('limit')) url.searchParams.set('limit', '10');
          const query = archiveQuery(url, access);
          if (query.limit > 25) throw new PriorSealError('INVALID_REQUEST', 'Archive exports contain at most 25 artifacts per page');
          return respond(200, await store.listArchiveEntries({ ...query, includeArtifacts: true }));
        }
        if (req.method === 'POST' && path === '/v1/archive') {
          if (access.role !== 'writer') throw new PriorSealError('ARCHIVE_FORBIDDEN', 'This project credential is read-only');
          assertOnlyFields(body, ['artifact', 'supersedesId'], 'archive upload');
          if (body.supersedesId !== undefined && body.supersedesId !== null && typeof body.supersedesId !== 'string') throw new PriorSealError('INVALID_REQUEST', 'Invalid superseded archive identifier');
          const entry = archiveEntry(body.artifact, access, { supersedesId: body.supersedesId, now: now() });
          if (entry.supersedesId && !await store.getArchiveEntry(access, entry.supersedesId)) throw new PriorSealError('NOT_FOUND', 'Superseded entry is not in this project');
          return respond(201, await store.saveArchiveEntry(entry));
        }
        const entryMatch = req.method === 'GET' && path.match(/^\/v1\/archive\/([0-9a-f]{64})$/);
        if (entryMatch) { const entry = await store.getArchiveEntry(access, entryMatch[1]); if (!entry) throw new PriorSealError('NOT_FOUND', 'Archive entry not found'); return respond(200, entry); }
        throw new PriorSealError('NOT_FOUND', 'Archive route not found');
      }
      if (req.method === 'GET' && path === '/v1/version') return respond(200, versionPayload(version, requestId));
      if (req.method === 'GET' && (path === '/openapi/v1.json' || path === '/openapi.json')) {
        return respond(200, openApiSpec(), { 'cache-control': 'public, max-age=300' });
      }
      if (req.method === 'POST' && path === '/v1/intents') {
        const result = await createIntent({ input: body, idempotencyKey: typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined, store, policy, now });
        return respond(result.replay ? 200 : 201, { ...(result.response as Record<string, unknown>), requestId }, result.replay ? { 'idempotency-replayed': 'true' } : {});
      }
      if (req.method === 'POST' && path === '/v1/authorizations/prepare') {
        assertIssuableIntentInput(body?.intent);
        const preparedAt = Math.floor(now() / 1000);
        const authorization = assertIssuableAuthorization(buildAuthorization({ ...body, audience: authorizationAudience, policyHash: policy ? `0x${hashJson(policy)}` : `0x${'0'.repeat(64)}` }));
        if (authorization.schema !== AUTHORIZATION_SCHEMA) throw new PriorSealError('INVALID_AUTHORIZATION', 'Legacy authorization schemas are verification-only');
        if (authorization.issuedAt > preparedAt) throw new PriorSealError('AUTHORIZATION_ISSUED_IN_FUTURE', 'Authorization issuedAt cannot be in the future');
        if (preparedAt > authorization.expiresAt) throw new PriorSealError('AUTHORIZATION_EXPIRED', 'Authorization has already expired');
        const compatibility = evaluateNewIntentPolicyCompatibility(authorization.intent, policy ?? {});
        if (!compatibility.allowed) throw new PriorSealError('POLICY_REJECTED', 'Authorization policy cannot enforce descriptive exact-call semantics', compatibility);
        const policyResult = policy ? evaluateAuthorizationPolicy(authorization, policy, preparedAt) : { allowed: true, reasonCodes: [], policyId: null, evaluatedAt: preparedAt };
        if (!policyResult.allowed) throw new PriorSealError('POLICY_REJECTED', 'Authorization rejected by policy before signing', policyResult);
        const typedData = jsonSafe(authorization.authorizer.type === 'solana-ed25519'
          ? { profile: 'solana-ed25519', message: solanaAuthorizationMessage(authorization) }
          : authorizationTypedData(authorization));
        return respond(200, { authorization, typedData, requestId });
      }
      if (req.method === 'POST' && path === '/v1/authorizations') {
        const result = await authorizeIntent({ input: body, idempotencyKey: typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined, store, privateKeyPem, issuer, keyId, policy, audience: authorizationAudience, verifyContractSignature, timestampProvider, requireTimestamp, witnessProvider, requireWitnessQuorum, now });
        return respond(result.replay ? 200 : 201, { ...(result.response as Record<string, unknown>), requestId }, result.replay ? { 'idempotency-replayed': 'true' } : {});
      }
      const authorizationMatch = req.method === 'GET' && path.match(/^\/v1\/authorizations\/([^/]+)$/);
      if (authorizationMatch) { const record = await store.getAuthorization?.(decodeURIComponent(authorizationMatch[1])); if (!record) throw new PriorSealError('AUTHORIZATION_NOT_FOUND', 'Authorization not found'); return respond(200, record); }
      if (req.method === 'POST' && path === '/v1/executions/observe') {
        const result = await observeExecution({ input: body, store, observer, signal: deadline.signal, privateKeyPem, issuer, keyId, publicKeyPem, idempotencyKey: typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined, transparencyProvider, authorizationAudience, verifyContractSignature, now });
        const observationCycle = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : requestId;
        const response = result.response as { observation: { status: string } } & Record<string, unknown>;
        let observationJob = null;
        if (observationWorker && ['PENDING', 'NOT_FOUND', 'RPC_ERROR', 'RPC_TIMEOUT'].includes(response.observation.status)) {
          if (typeof body.txHash !== 'string') throw new PriorSealError('INVALID_REQUEST', 'Observation transaction hash is required');
          const observationFingerprint = hashJson(body);
          observationJob = await observationWorker.enqueuePersistent({ ...body, txHash: body.txHash, idempotencyKey: `observation:${observationFingerprint}:${observationCycle}`, coalesceKey: `observation:${observationFingerprint}` });
        }
        return respond(200, { ...includeEvidenceBundleForMeteredObservation({ ...response, ...(observationJob ? { observationJob } : {}) }, meterReservation, issuer, keyRegistry, Math.floor(now() / 1000)), requestId }, result.replay ? { 'idempotency-replayed': 'true' } : {});
      }
      const transparencyMatch = req.method === 'GET' && path.match(/^\/v1\/authorizations\/([^/]+)\/transparency$/);
      if (transparencyMatch) { const record = await store.getAuthorization?.(decodeURIComponent(transparencyMatch[1])); if (!record) throw new PriorSealError('AUTHORIZATION_NOT_FOUND', 'Authorization not found'); if (!transparencyProvider) throw new PriorSealError('ISSUER_NOT_CONFIGURED', 'Transparency checkpoint signing is unavailable'); return respond(200, await transparencyProvider(record.acceptance)); }
      const jobStatusMatch = req.method === 'GET' && path.match(/^\/v1\/observation-jobs\/([^/]+)\/status$/);
      if (jobStatusMatch && observationWorker) { const status = await observationWorker.getStatus(decodeURIComponent(jobStatusMatch[1])); if (!status) throw new PriorSealError('NOT_FOUND', 'Observation job not found'); return respond(200, { ...status, requestId }); }
      const jobMatch = req.method === 'GET' && path.match(/^\/v1\/observation-jobs\/([^/]+)$/);
      if (jobMatch && observationWorker) { const job = await observationWorker.get(decodeURIComponent(jobMatch[1])); if (!job) throw new PriorSealError('NOT_FOUND', 'Observation job not found'); return respond(200, job); }
      const match = req.method === 'GET' && path.match(/^\/v1\/receipts\/([^/]+)$/);
      if (match) { const receipt = await store.getReceipt(decodeURIComponent(match[1])); if (!receipt) throw new PriorSealError('RECEIPT_NOT_FOUND', 'Receipt not found'); return respond(200, receipt); }
      if (req.method === 'POST' && path === '/v1/receipts/verify') {
        assertOnlyFields(body, ['receipt'], 'verification request');
        const receipt = body.receipt && typeof body.receipt === 'object' && !Array.isArray(body.receipt)
          ? body.receipt as Record<string, unknown> : null;
        const entry = keyRegistry.get(typeof receipt?.keyId === 'string' ? receipt.keyId : '');
        const verificationOptions = { key: entry, now: Math.floor(now() / 1000) };
        const result = !entry ? { valid: false, code: 'UNKNOWN_KEY' }
          : ['priorseal.execution-receipt.v2', 'priorseal.execution-receipt.v3'].includes(String(receipt?.schema))
            ? await verifyAuthorizedReceipt(receipt, entry.publicKey, { ...verificationOptions, audience: authorizationAudience, verifyContractSignature })
            : verifyReceipt(receipt, entry.publicKey, { ...verificationOptions, keyId: entry.keyId });
        return respond(200, { convenienceEndpoint: true, independentVerification: 'Use the local verifier; do not trust this API response alone.', result, requestId });
      }
      if (req.method === 'GET' && path === '/.well-known/priorseal-keys.json') return respond(200, { ...keyRegistryDocument(issuer, keyRegistry), requestId }, { 'cache-control': 'public, max-age=300' });
      if (req.method === 'GET' && path === '/.well-known/agent8004.json') return respond(200, AGENT8004_REGISTRATION, { 'cache-control': 'public, max-age=300' });
      if (req.method === 'GET' && path === '/.well-known/priorseal-agent.json') {
        return respond(200, agentIntegrationManifest({ version, x402 }), { 'cache-control': 'public, max-age=300' });
      }
      if ((req.method === 'GET' && (path === '/.well-known/x402.json' || path === '/.well-known/x402'))) {
        if (!x402 || !x402Payments) throw new PriorSealError('NOT_FOUND', 'Route not found');
        const entries: Record<string, unknown>[] = [];
        for (const route of x402.routes) {
          const resourceUrl = new URL(route.path.replace(/:[A-Za-z][A-Za-z0-9_]*/g, 'example'), x402.resourceOrigin).toString();
          const prepared = await x402Payments.prepare(route, resourceUrl, undefined, deadline.signal);
          if (prepared.kind !== 'required') continue;
          const response = prepared.response as Record<string, unknown>;
          const resource = response.resource as Record<string, unknown> | undefined;
          if (!Array.isArray(response.accepts) || !resource) continue;
          entries.push({
            resource: resourceUrl,
            method: route.method,
            description: route.description,
            mimeType: 'application/json',
            serviceName: resource.serviceName,
            tags: resource.tags,
            iconUrl: resource.iconUrl,
            accepts: response.accepts,
            // Keep the discovery shape byte-stable for facilitator indexers:
            // the `trust` extension exists only on live 402 quotes, not here.
            extensions: { bazaar: (response.extensions as Record<string, unknown>)?.bazaar },
          });
        }
        return respond(200, { x402Version: 2, resources: entries }, { 'cache-control': 'public, max-age=300' });
      }
      throw new PriorSealError('NOT_FOUND', 'Route not found');
    };
    let paymentContext: X402PaymentContext | undefined;
    let paymentResourceUrl: string | undefined;
    const runDispatch = async () => {
      try {
        await deadline.run(dispatch);
      } catch (error) {
        const code = error instanceof PriorSealError ? error.code : errorCode(error) || 'INTERNAL_ERROR'; const status: number = ERROR_STATUS[code as keyof typeof ERROR_STATUS] ?? HYPERLIQUID_ERROR_STATUS[code as keyof typeof HYPERLIQUID_ERROR_STATUS] ?? AGENT_ACCOUNT_ERROR_STATUS[code as keyof typeof AGENT_ACCOUNT_ERROR_STATUS] ?? CLAIM_ERROR_STATUS[code as keyof typeof CLAIM_ERROR_STATUS] ?? 500;
        const safeUpstreamDiagnostic = code === 'UPSTREAM_INVALID_JSON';
        const responseStatus = safeUpstreamDiagnostic ? 502 : status;
        if (code === 'REQUEST_TIMEOUT') deadline.closeAfterResponse(res);
        logger?.error?.({ event: 'http.request_failed', requestId, method: req.method, path, code, status: responseStatus });
        respond(responseStatus, errorBody(code, safeUpstreamDiagnostic || responseStatus < 500 ? errorMessage(error) : 'Internal server error', requestId, responseStatus < 500 ? (error instanceof PriorSealError ? error.details : undefined) : undefined));
      }
    };
    try {
      if (['GET', 'HEAD'].includes(req.method ?? '') && isRetiredX402Resource(path)) {
        respond(410, { schema: 'priorseal.error.v1', code: 'X402_RESOURCE_RETIRED', message: 'This x402 resource has been retired. Use the single PriorSeal Verified Action resource and select its operation.', replacement: VERIFIED_ACTION_PATH, requestId }, { link: `<${VERIFIED_ACTION_PATH}>; rel="successor-version"`, 'cache-control': 'no-store' });
        return;
      }
      // A Credit-pack checkout is x402-funded capacity acquisition, never a
      // metered API call itself. Exclude it even if an operator accidentally
      // includes the checkout path in the Agent Meter route list.
      if (agentMeter && path !== '/mcp' && path !== VERIFIED_ACTION_PATH && !x402CreditPacks?.findByPath(req.url ?? path)) {
        try {
          const credential = typeof req.headers['x-priorseal-agent-key'] === 'string' ? req.headers['x-priorseal-agent-key'] : undefined;
          const requestKey = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined;
          const metered = await agentMeter.authorize({ method: req.method, pathname: path, credential, requestKey, now: now() });
          meterReservation = metered?.reservation;
        } catch (error) {
          const code = errorCode(error) || 'INTERNAL_ERROR'; const status: number = ERROR_STATUS[code as keyof typeof ERROR_STATUS] ?? HYPERLIQUID_ERROR_STATUS[code as keyof typeof HYPERLIQUID_ERROR_STATUS] ?? AGENT_ACCOUNT_ERROR_STATUS[code as keyof typeof AGENT_ACCOUNT_ERROR_STATUS] ?? CLAIM_ERROR_STATUS[code as keyof typeof CLAIM_ERROR_STATUS] ?? 500;
          logger?.error?.({ event: 'agent_meter.authorization_failed', requestId, method: req.method, path, code, status });
          respond(status, errorBody(code, status === 500 ? 'Internal server error' : errorMessage(error), requestId));
          return;
        }
      }
      if (paidRoute && x402Payments && x402) {
        const entrySource = x402EntrySource(req);
        const journeyStage = x402JourneyStage(path, req.url);
        let allowed: boolean;
        try { allowed = await rateLimiter.allow(requester(req, trustProxy), now()); }
        catch {
          respond(503, errorBody('RATE_LIMITER_UNAVAILABLE', 'Rate limiting is temporarily unavailable', requestId));
          return;
        }
        if (!allowed) {
          respond(429, errorBody('RATE_LIMITED', 'Too many requests', requestId), { 'retry-after': '60' });
          return;
        }
        if (req.method === 'HEAD') {
          // Discovery catalog workers (PayAI sends HEAD before GET; x402dash
          // rejects a route on a non-402 probe) refuse routes that answer 405.
          // HEAD cannot carry a body, so a paid HEAD is meaningless: always
          // issue the bare 402 quote — never verify or settle — and let the
          // HTTP layer suppress the body (ServerResponse._hasBody is false
          // for HEAD, including under the Workers nodejs compat handler).
          let quote: Awaited<ReturnType<typeof x402Payments.prepare>>;
          try {
            const requestUrl = new URL(req.url ?? path, x402.resourceOrigin);
            const resourceUrl = new URL(requestUrl.pathname, x402.resourceOrigin).toString();
            quote = await x402Payments.prepare(paidRoute, resourceUrl, undefined, deadline.signal);
          } catch (error) {
            logger?.error?.({ event: 'x402.facilitator_unavailable', requestId, method: req.method, path, code: errorCode(error) || 'INTERNAL_ERROR', message: errorMessage(error) });
            respond(503, errorBody('PAYMENT_UNAVAILABLE', 'Payment verification is temporarily unavailable', requestId));
            return;
          }
          if (quote.kind !== 'required') {
            respond(503, errorBody('PAYMENT_UNAVAILABLE', 'Payment verification is temporarily unavailable', requestId));
            return;
          }
          logger?.info?.({ event: 'x402.head_probe', route: paidRoute.path, price: paidRoute.price, entrySource, journeyStage, availableNetworks: Array.isArray(quote.response.accepts) ? quote.response.accepts.length : 0 });
          respond(402, quote.response, { 'payment-required': quote.header, 'cache-control': 'no-store' });
          return;
        }
        let prepared: Awaited<ReturnType<typeof x402Payments.prepare>>;
        try {
          const requestUrl = new URL(req.url ?? path, x402.resourceOrigin);
          // Canonical resource: per-payer query strings (chainId/subjectAddress)
          // would make every settlement record a unique URL, which CDP Bazaar
          // cannot index. Query parameters stay on the HTTP request; only the
          // payment resource identifier is canonicalized.
          const resourceUrl = new URL(requestUrl.pathname, x402.resourceOrigin).toString();
          paymentResourceUrl = resourceUrl;
          const rawPaymentHeader = req.headers['payment-signature'];
          prepared = await x402Payments.prepare(paidRoute, resourceUrl, typeof rawPaymentHeader === 'string' ? rawPaymentHeader : rawPaymentHeader ? 'invalid' : undefined, deadline.signal);
        } catch (error) {
          logger?.error?.({ event: 'x402.facilitator_unavailable', requestId, method: req.method, path, code: errorCode(error) || 'INTERNAL_ERROR', message: errorMessage(error) });
          respond(503, errorBody('PAYMENT_UNAVAILABLE', 'Payment verification is temporarily unavailable', requestId));
          return;
        }
        if (prepared.kind !== 'authorized') {
          const accepts = Array.isArray(prepared.response.accepts) ? prepared.response.accepts : [];
          logger?.info?.({ event: 'x402.challenge_issued', route: paidRoute.path, price: paidRoute.price, outcome: prepared.kind === 'invalid' ? 'invalid_payment' : 'payment_required', entrySource, journeyStage, availableNetworks: accepts.length });
          if (prepared.kind === 'invalid' && prepared.status === 400) {
            respond(400, errorBody('INVALID_PAYMENT', 'The payment payload is malformed or does not match the advertised requirements', requestId));
            return;
          }
          respond(402, prepared.response, { 'payment-required': prepared.header, 'cache-control': 'no-store' });
          return;
        }
        paymentContext = prepared.context;
        logger?.info?.({ event: 'x402.payment_authorized', route: paidRoute.path, price: paidRoute.price, network: paymentContext.requirement.network, entrySource, journeyStage });
        try {
          await store.appendX402PaymentLedgerEvent(buildX402PaymentLedgerEvent({ type: 'PAYMENT_AUTHORIZED', context: paymentContext, resourceUrl: paymentResourceUrl!, occurredAt: now() }));
        } catch (error) {
          logger?.error?.({ event: 'x402.payment_ledger_unavailable', requestId, method: req.method, path, network: paymentContext.requirement.network, code: errorCode(error) || 'INTERNAL_ERROR' });
          respond(503, errorBody('PAYMENT_UNAVAILABLE', 'Payment delivery records are temporarily unavailable', requestId));
          return;
        }
        captureResponse = true;
        await runDispatch();
        captureResponse = false;
        const completedResponse = capturedResponse;
        if (!completedResponse) {
          respond(500, errorBody('INTERNAL_ERROR', 'Internal server error', requestId));
          return;
        }
        if (completedResponse.status < 200 || completedResponse.status >= 300) {
          logger?.info?.({ event: 'x402.resource_withheld', route: paidRoute.path, responseStatus: completedResponse.status, network: paymentContext.requirement.network, entrySource, journeyStage });
          try {
            await store.appendX402PaymentLedgerEvent(buildX402PaymentLedgerEvent({ type: 'RESOURCE_WITHHELD', context: paymentContext, resourceUrl: paymentResourceUrl!, occurredAt: now(), responseStatus: completedResponse.status, responseBody: completedResponse.body }));
          } catch (error) {
            logger?.error?.({ event: 'x402.payment_ledger_write_failed', requestId, method: req.method, path, network: paymentContext.requirement.network, code: errorCode(error) || 'INTERNAL_ERROR' });
          }
          sendJson(res, completedResponse.status, completedResponse.body, requestId, completedResponse.headers);
          return;
        }
        try {
          const settlement = await x402Payments.settle(paymentContext, deadline.signal);
          if (!settlement.success) {
            logger?.info?.({ event: 'x402.settlement_failed', route: paidRoute.path, network: paymentContext.requirement.network, reason: settlement.settlement.errorReason ?? 'unknown', entrySource, journeyStage });
            try {
              await store.appendX402PaymentLedgerEvent(buildX402PaymentLedgerEvent({ type: 'SETTLEMENT_FAILED', context: paymentContext, resourceUrl: paymentResourceUrl!, occurredAt: now(), responseStatus: completedResponse.status, responseBody: completedResponse.body, settlement: settlement.settlement, settlementAttempts: settlement.attempts }));
            } catch (error) {
              logger?.error?.({ event: 'x402.payment_ledger_write_failed', requestId, method: req.method, path, network: paymentContext.requirement.network, code: errorCode(error) || 'INTERNAL_ERROR' });
            }
            respond(402, errorBody('PAYMENT_FAILED', 'Payment settlement failed', requestId), { 'payment-response': settlement.header, 'cache-control': 'no-store' });
            return;
          }
          let paymentBoundBody = completedResponse.body;
          logger?.info?.({ event: 'x402.settlement_succeeded', route: paidRoute.path, price: paidRoute.price, network: paymentContext.requirement.network, attempts: settlement.attempts, entrySource, journeyStage });
          const creditPack = x402CreditPacks?.findByPath(req.url ?? path);
          if (creditPack) {
            let pendingPurchaseId: string | undefined;
            try {
              const checkout = x402CreditPackCheckout(completedResponse.body);
              pendingPurchaseId = checkout.purchase.purchaseId;
              const credited = await agentMeter?.commerce.settleX402CreditPack({ purchaseId: checkout.purchase.purchaseId, settledAt: now(), settlementNetwork: settlement.settlement.network, settlementTransaction: settlement.settlement.transaction });
              if (!credited) throw new PriorSealError('AGENT_ACCOUNT_NOT_FOUND', 'The Agent service account is unavailable for this settled credit purchase');
              paymentBoundBody = {
                ...checkout.body,
                status: 'CREDITS_GRANTED',
                purchase: { ...checkout.purchase, state: credited.purchase.state, settlement: { network: credited.purchase.settlementNetwork, transaction: credited.purchase.settlementTransaction } },
                account: credited.account,
                delivery: 'Credits were granted to the authenticated Agent account. They meter PriorSeal service work and do not grant authority to sign or broadcast a subject-chain action.',
              };
            } catch (error) {
              // The external payment is already final. Keep the durable
              // authorized purchase for operator reconciliation instead of
              // falsely claiming the payment failed or issuing a duplicate.
              const code = errorCode(error) || 'CREDIT_PURCHASE_PENDING';
              logger?.error?.({ event: 'x402.credit_purchase_pending', requestId, method: req.method, path, code });
              respond(503, { ...errorBody('CREDIT_PURCHASE_PENDING', 'Payment settled, but credit delivery is pending reconciliation', requestId), ...(pendingPurchaseId ? { purchaseId: pendingPurchaseId } : {}) }, { 'payment-response': settlement.header, 'cache-control': 'no-store' });
              return;
            }
          }
          if (privateKeyPem && paymentResourceUrl) {
            try {
              // A credit-pack checkout replaces the captured checkout body
              // with its durable delivery state above.  Evidence binding is a
              // no-op for that JSON shape, so bind the current body rather
              // than accidentally restoring the pre-settlement response.
              paymentBoundBody = bindX402PaymentEvidenceToBundle({ body: paymentBoundBody, resourceUrl: paymentResourceUrl, status: completedResponse.status, context: paymentContext, settlement: settlement.settlement, issuer, keyId, privateKeyPem, issuedAt: Math.floor(now() / 1000) });
            } catch (error) {
              // Settlement has already succeeded; preserve delivery rather than turn it into a false 503.
              logger?.error?.({ event: 'x402.payment_evidence_write_failed', requestId, method: req.method, path, network: paymentContext.requirement.network, code: errorCode(error) || 'INTERNAL_ERROR' });
            }
          }
          try {
            await store.appendX402PaymentLedgerEvent(buildX402PaymentLedgerEvent({ type: 'DELIVERED', context: paymentContext, resourceUrl: paymentResourceUrl!, occurredAt: now(), responseStatus: completedResponse.status, responseBody: paymentBoundBody, settlement: settlement.settlement, settlementAttempts: settlement.attempts, paymentEvidenceId: paymentEvidenceId(paymentBoundBody) }));
          } catch (error) {
            // Settlement has already succeeded: preserve delivery and its signed bundle evidence.
            logger?.error?.({ event: 'x402.payment_ledger_write_failed', requestId, method: req.method, path, network: paymentContext.requirement.network, code: errorCode(error) || 'INTERNAL_ERROR' });
          }
          logger?.info?.({ event: 'x402.delivery_completed', route: paidRoute.path, responseStatus: completedResponse.status, network: paymentContext.requirement.network, entrySource, journeyStage });
          sendJson(res, completedResponse.status, paymentBoundBody, requestId, {
            ...completedResponse.headers,
            'payment-response': settlement.header,
            'cache-control': 'private, no-store',
          });
        } catch (error) {
          logger?.info?.({ event: 'x402.settlement_unknown', route: paidRoute.path, network: paymentContext.requirement.network, entrySource, journeyStage });
          try {
            await store.appendX402PaymentLedgerEvent(buildX402PaymentLedgerEvent({ type: 'SETTLEMENT_UNKNOWN', context: paymentContext, resourceUrl: paymentResourceUrl!, occurredAt: now(), responseStatus: completedResponse.status, responseBody: completedResponse.body }));
          } catch (ledgerError) {
            logger?.error?.({ event: 'x402.payment_ledger_write_failed', requestId, method: req.method, path, network: paymentContext.requirement.network, code: errorCode(ledgerError) || 'INTERNAL_ERROR' });
          }
          logger?.error?.({ event: 'x402.settlement_unavailable', requestId, method: req.method, path, network: paymentContext.requirement.network, code: errorCode(error) || 'INTERNAL_ERROR' });
          respond(503, errorBody('PAYMENT_UNAVAILABLE', 'Payment settlement is temporarily unavailable', requestId));
        }
        return;
      }
      await runDispatch();
    } finally {
      if (meterReservation) {
        try { await agentMeter?.settle(meterReservation, (meterOutcome ?? Boolean(meterResponseStatus && meterResponseStatus >= 200 && meterResponseStatus < 300)) ? 'CONSUMED' : 'RELEASED'); }
        catch (error) { logger?.error?.({ event: 'agent_meter.settlement_failed', requestId, method: req.method, path, usageId: meterReservation.usageId, code: errorCode(error) || 'INTERNAL_ERROR' }); }
      }
      captureResponse = false;
      cleanup();
    }
  });
}

function jsonSafe(value: unknown) { return JSON.parse(JSON.stringify(value, (_, item: unknown) => typeof item === 'bigint' ? item.toString() : item)); }

function x402CreditPackCheckout(value: unknown) {
  if (!isRecord(value) || value.schema !== 'priorseal.x402-credit-pack-checkout.v1' || !isRecord(value.purchase)
    || typeof value.purchase.purchaseId !== 'string' || !/^xcp_[0-9a-f]{32}$/.test(value.purchase.purchaseId)
    || typeof value.purchase.packId !== 'string' || typeof value.purchase.credits !== 'string' || typeof value.purchase.priceUsd !== 'string') {
    throw new TypeError('x402 credit-pack checkout response is invalid');
  }
  return {
    body: value,
    purchase: {
      purchaseId: value.purchase.purchaseId,
      packId: value.purchase.packId,
      credits: value.purchase.credits,
      priceUsd: value.purchase.priceUsd,
    },
  };
}

/**
 * A completed, metered observation includes its first portable evidence bundle
 * in the paid workflow response. A later independent export stays an x402
 * product, so callers are never charged twice for the same delivery while
 * reviewers can still obtain a standalone bundle when needed.
 */
function includeEvidenceBundleForMeteredObservation(response: Record<string, unknown>, reservation: AgentUsageReservation | undefined, issuer: string, keyRegistry: ReturnType<typeof createKeyRegistry>, assembledAt: number) {
  if (!reservation || !isRecord(response.receipt)) return response;
  const bundle = buildVerificationBundle({ receipt: response.receipt, keyRegistry: keyRegistryDocument(issuer, keyRegistry), assembledAt });
  return {
    ...response,
    includedEvidenceBundle: bundle,
    evidenceDelivery: {
      model: 'INCLUDED_WITH_METERED_EXECUTION_OBSERVATION',
      usageId: reservation.usageId,
      recovery: 'Repeat the same observation request with its idempotency key to recover this included delivery. Independent or later standalone exports remain available through x402.',
      boundaries: 'The included bundle is evidence only. It does not grant transaction, custody, or signing authority.',
    },
  };
}

function agentUsageLimit(value: string | null) {
  if (value === null) return 25;
  if (!/^[1-9][0-9]{0,2}$/.test(value) || Number(value) > 100) throw new PriorSealError('INVALID_REQUEST', 'Agent usage limit must be an integer from 1 through 100');
  return Number(value);
}

async function createFreshEvidenceCheck({ receipt: receiptValue, keyRegistry, publicKeyPem, authorizationAudience, verifyContractSignature, observer, issuer, keyId, privateKeyPem, now, signal }: { receipt: unknown; keyRegistry: ReturnType<typeof createKeyRegistry>; publicKeyPem: string; authorizationAudience: string; verifyContractSignature?: HttpServerOptions['verifyContractSignature']; observer: ExecutionObserver; issuer: string; keyId: string; privateKeyPem: string; now: number; signal: AbortSignal }) {
  if (!isRecord(receiptValue) || !['priorseal.execution-receipt.v2', 'priorseal.execution-receipt.v3'].includes(String(receiptValue.schema))) {
    throw new PriorSealError('FRESH_CHECK_UNSUPPORTED', 'Fresh evidence checks require an authorization-bound v2 or v3 receipt');
  }
  const entry = keyRegistry.get(typeof receiptValue.keyId === 'string' ? receiptValue.keyId : '');
  if (!entry) throw new PriorSealError('FRESH_CHECK_UNSUPPORTED', 'The receipt issuer key is not available for a fresh check');
  const verification = await verifyAuthorizedReceipt(receiptValue, entry.publicKey, { key: entry, now, audience: authorizationAudience, verifyContractSignature });
  if (!verification.valid) throw new PriorSealError('FRESH_CHECK_UNSUPPORTED', 'The stored receipt does not pass authorization-bound verification', { verification: verification.code });
  const authorizationEvidence = isRecord(receiptValue.authorizationEvidence) ? receiptValue.authorizationEvidence : null;
  const execution = isRecord(receiptValue.execution) ? receiptValue.execution : null;
  if (!authorizationEvidence || !execution || typeof execution.txHash !== 'string') throw new PriorSealError('FRESH_CHECK_UNSUPPORTED', 'The stored receipt lacks the information needed for a fresh chain observation');
  const authorization = buildAuthorization(authorizationEvidence.authorization);
  const constraints = authorization.intent.constraints as { minConfirmations?: number; maxToleratedReorgDepth?: number; finalityRequirement?: 'CONFIRMATIONS' | 'RPC_FINALIZED' } | undefined;
  const solana = authorization.intent.executionProfile === 'priorseal.execution-profile.solana-transaction.v2';
  const hyperliquid = isHyperliquidIocProfile(authorization.intent.executionProfile);
  const maxToleratedReorgDepth = constraints?.maxToleratedReorgDepth ?? null;
  const finalityRequirement = constraints?.finalityRequirement ?? 'CONFIRMATIONS';
  const minConfirmations = Number(constraints?.minConfirmations ?? 0);
  const confirmations = solana || hyperliquid ? minConfirmations : Math.max(minConfirmations, maxToleratedReorgDepth == null ? 0 : maxToleratedReorgDepth + 1);
  const erc4337 = authorization.intent.executionProfile === 'priorseal.execution-profile.erc4337-user-operation.v1'
    ? { entryPoint: String(authorization.intent.entryPoint), entryPointCodeHash: String(authorization.intent.entryPointCodeHash), entryPointVersion: authorization.intent.entryPointVersion as '0.6' | '0.7' | '0.8' | '0.9', userOperationHash: String(authorization.intent.userOperationHash), ...(authorization.intent.accountCallProfile ? { accountCallProfile: authorization.intent.accountCallProfile as 'safe-4337.v1', accountCallTarget: String(authorization.intent.accountCallTarget), accountCallValue: String(authorization.intent.accountCallValue), accountCallDataHash: String(authorization.intent.accountCallDataHash) } : {}), ...(authorization.intent.eip7702 ? { eip7702: authorization.intent.eip7702 } : {}) }
    : undefined;
  const currentExecution = await observer(solana
    ? { kind: 'solana-signature', reference: { kind: 'solana-signature', chainRef: SOLANA_MAINNET_CAIP2, signature: execution.txHash }, workflow: 'fresh_evidence_check', chainId: authorization.intent.chainId, txHash: execution.txHash, confirmations, finalityRequirement, maxToleratedReorgDepth, solanaTransaction: authorization.intent.solanaTransaction!, signal }
    : hyperliquid
      ? { kind: 'venue-order', reference: { kind: 'venue-order', venue: 'hyperliquid', account: authorization.intent.sender, clientOrderId: execution.txHash }, workflow: 'fresh_evidence_check', chainId: authorization.intent.chainId, txHash: execution.txHash, confirmations, finalityRequirement, maxToleratedReorgDepth, hyperliquidOrder: authorization.intent.hyperliquidOrder!, hyperliquidProfile: authorization.intent.executionProfile!, hyperliquidChainRef: authorization.intent.chainRef!, hyperliquidNonce: authorization.intent.nonce, hyperliquidUser: authorization.intent.sender, signal }
      : { kind: 'evm-transaction', reference: { kind: 'evm-transaction', chainId: authorization.intent.chainId, txHash: execution.txHash }, workflow: 'fresh_evidence_check', chainId: authorization.intent.chainId, txHash: execution.txHash, confirmations, finalityRequirement, maxToleratedReorgDepth, ...(erc4337 ? { erc4337 } : {}), signal });
  const normalizedExpected = solana || hyperliquid ? execution.txHash : execution.txHash.toLowerCase();
  const normalizedObserved = typeof currentExecution.txHash === 'string' ? (solana || hyperliquid ? currentExecution.txHash : currentExecution.txHash.toLowerCase()) : null;
  if (normalizedObserved !== normalizedExpected || String(currentExecution.chainId) !== String(authorization.intent.chainId)) {
    throw new PriorSealError('FRESH_CHECK_UNSUPPORTED', 'Fresh observation does not identify the receipt transaction');
  }
  const check = buildFreshEvidenceCheck({
    receipt: { receiptId: String(receiptValue.receiptId), issuer: String(receiptValue.issuer), keyId: String(receiptValue.keyId), executionHash: String(receiptValue.executionHash), authorizationHash: String(receiptValue.authorizationHash) },
    authorization,
    currentExecution,
    issuer,
    keyId,
    checkedAt: now,
  });
  return signFreshEvidenceCheck(check, privateKeyPem);
}

function paidEvidenceHandoff({ receiptId, kind, x402, publicPaidCommerceEnabled }: { receiptId: string; kind: 'bundle' | 'envelope' | 'fresh-check'; x402?: X402Config; publicPaidCommerceEnabled: boolean }) {
  const operation = kind === 'bundle' ? 'evidence-bundle' : kind === 'envelope' ? 'evidence' : 'fresh-check';
  const url = new URL(VERIFIED_ACTION_PATH, x402?.resourceOrigin ?? 'https://priorseal.xyz');
  url.searchParams.set('operation', operation);
  url.searchParams.set('receiptId', receiptId);
  const enabled = Boolean(x402 && publicPaidCommerceEnabled);
  return {
    schema: 'priorseal.paid-resource-handoff.v1',
    status: enabled ? 'PAYMENT_REQUIRED' : 'PAYMENT_NOT_CONFIGURED',
    product: 'verified_action',
    operation,
    receiptId,
    payment: enabled ? { protocol: 'x402', method: 'GET', url: url.toString(), expectedPrice: matchX402Route(x402, 'GET', url.pathname, `${url.pathname}${url.search}`)?.price ?? null, discovery: new URL('/v1/capabilities', x402!.resourceOrigin).toString() } : { protocol: 'x402', availability: 'not_configured', discovery: '/v1/capabilities' },
    boundary: 'This free MCP result is a purchase handoff. It does not include the paid evidence resource or give payment authority over a subject-chain action.',
  };
}

/**
 * Paid receipt-bundle exports receive a second, issuer-signed statement. It
 * commits to the x402 payment payload hash, settlement, URL, response status,
 * and the unsigned bundle hash that existed before the evidence was attached.
 * Other paid read-only routes keep their stable response schemas and expose
 * settlement only through the standard PAYMENT-RESPONSE header.
 */
function bindX402PaymentEvidenceToBundle({ body, resourceUrl, status, context, settlement, issuer, keyId, privateKeyPem, issuedAt }: { body: unknown; resourceUrl: string; status: number; context: X402PaymentContext; settlement: { success: boolean; transaction: string; network: string; errorReason?: string; payer?: string; amount?: string }; issuer: string; keyId: string; privateKeyPem: string; issuedAt: number }): unknown {
  if (isRecord(body) && body.schema === 'priorseal.evidence.v1' && isRecord(body.bundle)) {
    const paidBundle = bindX402PaymentEvidenceToBundle({ body: body.bundle, resourceUrl, status, context, settlement, issuer, keyId, privateKeyPem, issuedAt });
    return paidBundle === body.bundle ? body : buildEvidenceEnvelope(paidBundle);
  }
  if (!isRecord(body) || body.schema !== 'priorseal.verification-bundle.v1' || typeof body.bundleHash !== 'string' || !/^[0-9a-f]{64}$/.test(body.bundleHash) || !isRecord(body.receipt) || !isRecord(body.keyRegistry) || !Number.isSafeInteger(body.assembledAt)) return body;
  const evidence = signX402PaymentEvidence(buildX402PaymentEvidence({
    paymentPayload: context.payload,
    requirement: context.requirement,
    settlement,
    service: { resourceUrl, responseStatus: status, responseHash: body.bundleHash },
    issuer,
    keyId,
    issuedAt,
  }), privateKeyPem);
  return buildVerificationBundle({ receipt: body.receipt, keyRegistry: body.keyRegistry, assembledAt: body.assembledAt as number, paymentEvidence: evidence });
}

function paymentEvidenceId(body: unknown) {
  const value = isRecord(body) && isRecord(body.paymentEvidence) ? body.paymentEvidence.paymentEvidenceId
    : isRecord(body) && isRecord(body.bundle) && isRecord(body.bundle.paymentEvidence) ? body.bundle.paymentEvidence.paymentEvidenceId : undefined;
  return typeof value === 'string' && /^psp_[0-9a-f]{32}$/.test(value) ? value : undefined;
}

function matchPaidRoute(config: X402Config | undefined, method: string | undefined, path: string, requestUrl?: string) {
  return matchX402Route(config, method, path, requestUrl);
}

function isRetiredX402Resource(path: string) {
  return path === INTEGRATION_READINESS_PATH
    || path === INTEGRATION_READINESS_SMOKE_PATH
    || /^\/v1\/receipts\/[^/]+\/bundle$/.test(path)
    || /^\/v1\/evidence\/receipts\/[^/]+(?:\/check)?$/.test(path)
    || /^\/v1\/agent-credit-packs\/[^/]+\/checkout$/.test(path);
}

function assertVerifiedActionQuery(url: URL, operation: string) {
  const expected = operation === 'readiness' ? ['operation', 'chainId', 'subjectAddress']
    : operation === 'standard-action' ? ['operation'] : ['operation', 'receiptId'];
  const keys = [...url.searchParams.keys()];
  if (keys.some(key => !expected.includes(key)) || expected.some(key => url.searchParams.getAll(key).length > 1) || url.searchParams.get('operation') !== operation) {
    throw new PriorSealError('INVALID_REQUEST', 'Verified Action query parameters do not match the selected operation');
  }
  if (expected.includes('receiptId')) verifiedActionReceiptId(url);
}

function verifiedActionReceiptId(url: URL) {
  const value = url.searchParams.get('receiptId');
  if (!value || value.length > 128 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new PriorSealError('INVALID_REQUEST', 'A valid receiptId is required for this Verified Action operation');
  return value;
}

/**
 * ERC-8004 Trustless Agents registration record. The BNB Smart Chain Identity
 * Registry entry (agentURI) points at this exact document, so it must stay
 * byte-stable: no request-scoped fields, and any change here must be mirrored
 * in the on-chain registration story recorded in docs.
 */
export const AGENT8004_REGISTRATION = Object.freeze({
  type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
  name: 'PriorSeal',
  description: 'Verified Action links a principal\'s explicit bounded authorization to observed execution and a portable receipt for independent review. Pay-per-operation x402 v2 service access uses USDC; payment never authorizes or broadcasts a subject-chain transaction.',
  services: [
    { name: 'OpenAPI', endpoint: 'https://priorseal.xyz/openapi/v1.json', version: '2.0.0' },
  ],
  x402Support: true,
  x402: {
    paymentEndpoint: 'https://priorseal.xyz/v1/verified-action?operation={operation}',
    manifest: 'https://priorseal.xyz/openapi/v1.json',
    pricing: { readiness: '0.02', evidence: '0.02', 'evidence-bundle': '0.02', 'fresh-check': '0.02', 'standard-action': '0.12' },
    acceptedTokens: ['USDC'],
    networks: ['eip155:1', 'eip155:8453', 'eip155:56', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'],
    payTo: '0x5FBbbCbF2Ade44F5c604E5E55f11945E1ADdD231',
  },
  active: true,
  supportedTrust: [],
});

function keyRegistryDocument(issuer: string, keyRegistry: ReturnType<typeof createKeyRegistry>) { return { schema: 'priorseal.keys.v1', issuer, keys: keyRegistry.list(), verifierVersion: '3.0.0', schemaVersions: ['priorseal.intent.v1', 'priorseal.intent.v2', 'priorseal.execution-profile.exact-call.v1', 'priorseal.execution-profile.erc4337-user-operation.v1', 'priorseal.execution-profile.solana-transaction.v2', 'priorseal.context-commitment.v1', 'priorseal.authorization.v1', 'priorseal.authorization.v2', 'priorseal.rfc3161-evidence.v1', 'priorseal.execution-receipt.v1', 'priorseal.execution-receipt.v2', 'priorseal.execution-receipt.v3', 'priorseal.temporal-evidence.v1', 'priorseal.compliance-assessment.v1', 'priorseal.x402-payment-evidence.v1', 'priorseal.verification-bundle.v1', 'priorseal.evidence.v1', 'priorseal.evidence-profile.v1', 'priorseal.fresh-evidence-check.v1', 'priorseal.integration-readiness.v1'] }; }

/** Public, non-secret guidance for an agent host before it attempts a protected integration. */
export function agentIntegrationManifest({ version, x402 }: { version: string; x402?: X402Config }) {
  const verifiedActionRoute = x402?.routes.find(route => route.path === VERIFIED_ACTION_PATH);
  return {
    schema: 'priorseal.agent-integration.v1',
    service: 'PriorSeal',
    version,
    discovery: { capabilities: '/v1/capabilities', openapi: '/openapi/v1.json', mcp: '/mcp', issuerKeys: '/.well-known/priorseal-keys.json', verifiedAction: VERIFIED_ACTION_PATH },
    commerce: { x402: { discovery: '/v1/capabilities', product: 'verified_action', paidResources: [VERIFIED_ACTION_PATH], operationParam: 'operation', operations: verifiedActionRoute?.pricesByOperation ?? {}, mcpBehavior: 'FREE_DISCOVERY_AND_PURCHASE_HANDOFF_ONLY', standardAction: 'Funds service Credits for an existing authenticated Agent account after settlement; it does not authorize or execute a subject-chain transaction.' } },
    workflowGuidance: { integrationReadiness: `Call ${VERIFIED_ACTION_READINESS_PATH}&chainId={chainId}&subjectAddress={address} for a signed assessment of the public EOA or contract actually intended for integration, then follow its signed activation.nextActions.` },
    safety: {
      executionMode: 'PROPOSAL_AND_PRINCIPAL_CONFIRMATION',
      principalSignature: 'REQUIRED_FOR_EVERY_EXACT_ACTION',
      transactionSigningKey: 'NEVER_REQUESTED_BY_PRIORSEAL',
      automaticRetries: 'PROHIBITED_AFTER_SUBMISSION_OR_UNKNOWN_RESULT',
      servicePayment: 'NOT_EXECUTION_AUTHORITY',
    },
  };
}

const INTEGRATION_READINESS_OPENAPI = {
  summary: 'Issue a signed, read-only EVM integration-readiness report (x402 when enabled)',
  parameters: [
    {
      name: 'chainId',
      in: 'query',
      required: true,
      description: 'EVM chain ID to inspect. The deployment must have an independently configured RPC endpoint for this chain.',
      example: 8453,
      schema: { type: 'integer', minimum: 1, maximum: 4_294_967_295 },
    },
    {
      name: 'subjectAddress',
      in: 'query',
      required: true,
      description: 'Public EVM address whose bytecode presence is checked. This does not prove control, safety, ownership, or authorization.',
      example: `0x${'0'.repeat(40)}`,
      schema: { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$' },
    },
  ],
  responses: {
    '200': {
      description: 'A short-lived Ed25519-signed, read-only integration-readiness report.',
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['schema', 'domain', 'readinessId', 'issuedAt', 'expiresAt', 'input', 'inspection', 'issuer', 'keyId', 'algorithm', 'keyRegistry', 'payment', 'workflow', 'signature'],
            properties: {
              schema: { type: 'string', const: 'priorseal.integration-readiness.v1' },
              domain: { type: 'string', const: 'priorseal/integration-readiness/v1' },
              readinessId: { type: 'string', pattern: '^pir_[0-9a-f]{32}$' },
              issuedAt: { type: 'integer', minimum: 1 },
              expiresAt: { type: 'integer', minimum: 1 },
              input: {
                type: 'object',
                required: ['chainId', 'subjectAddress', 'inputHash'],
                properties: {
                  chainId: { type: 'integer', minimum: 1 },
                  subjectAddress: { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$' },
                  inputHash: { type: 'string', pattern: '^[0-9a-f]{64}$' },
                },
              },
              inspection: { type: 'object', description: 'Point-in-time RPC and bytecode observation.' },
              issuer: { type: 'string' },
              keyId: { type: 'string' },
              algorithm: { type: 'string', const: 'Ed25519' },
              keyRegistry: { type: 'object', description: 'Published issuer key-registry digest and URL.' },
              payment: { type: 'object', description: 'The x402 route and configured price used for this report.' },
              workflow: { type: 'object', description: 'Signed, read-only next-step links. A SMOKE_TEST result requires a public real-target follow-up before workflow selection.' },
              signature: { type: 'string' },
            },
          },
        },
      },
    },
    '400': { description: 'Invalid or missing chainId or subjectAddress.' },
    '402': {
      description: 'Payment Required. The PAYMENT-REQUIRED header carries the live x402 v2 quote when this route is enabled.',
      headers: { 'PAYMENT-REQUIRED': { schema: { type: 'string' }, description: 'Base64-encoded x402 v2 payment requirements.' } },
    },
    '503': { description: 'Issuer key, x402 payment service, or integration-readiness inspection is not configured.' },
  },
};

const OPENAPI = { openapi: '3.1.0', info: { title: 'PriorSeal API', version: '2.0.0', description: 'Explicit, pre-execution authorization linked to observed EVM or Solana execution through independently verifiable receipts.' }, paths: { '/v1/capabilities': { get: { summary: 'Deployment configuration and workflow capabilities' } }, '/v1/verified-action': { get: { summary: 'Single dynamically priced PriorSeal Verified Action resource; payment buys service capacity, not transaction authority', parameters: [{ name: 'operation', in: 'query', required: true, schema: { type: 'string', enum: ['readiness', 'evidence', 'evidence-bundle', 'fresh-check', 'standard-action'] } }, { name: 'chainId', in: 'query', required: false, schema: { type: 'integer', minimum: 1 } }, { name: 'subjectAddress', in: 'query', required: false, schema: { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$' } }, { name: 'receiptId', in: 'query', required: false, schema: { type: 'string', minLength: 1, maxLength: 128 } }], responses: { '200': { description: 'Operation-specific Verified Action output. Readiness returns a signed report; evidence operations return portable evidence; standard-action returns an authenticated Credit purchase.' }, '400': { description: 'Unsupported operation or invalid operation inputs.' }, '402': { description: 'Payment Required. The PAYMENT-REQUIRED header carries the live x402 v2 quote.' } }, 'x-operation-responses': { readiness: INTEGRATION_READINESS_OPENAPI.responses['200'] } } }, '/v1/integration-readiness': { get: { summary: 'Retired x402 resource. Returns HTTP 410; use /v1/verified-action?operation=readiness.', deprecated: true, responses: { '410': { description: 'Retired. Use the Verified Action resource.' } } } }, '/v1/agent-credit-packs/{packId}/checkout': { get: { summary: 'Retired x402 resource. Returns HTTP 410; use /v1/verified-action?operation=standard-action.', deprecated: true, responses: { '410': { description: 'Retired. Use the Verified Action resource.' } } } }, '/v1/agent-credit-packs/purchases/{purchaseId}': { get: { summary: 'Read the authenticated account’s x402 Credit-pack delivery status' } }, '/v1/archive': { get: { summary: 'List private uploaded evidence with a project bearer credential' }, post: { summary: 'Archive immutable evidence with a writer credential' } }, '/v1/archive/export': { get: { summary: 'Export a private snapshot page including raw artifacts' } }, '/v1/archive/{entryId}': { get: { summary: 'Read private project evidence' } }, '/v1/intents': { post: { summary: 'Create a legacy unsigned intent draft', deprecated: true, responses: { '201': { description: 'Created' } } } }, '/v1/authorizations/prepare': { post: { summary: 'Canonicalize an authorization and return EIP-712 typed data or a Solana message' } }, '/v1/authorizations': { post: { summary: 'Verify and accept a signed authorization' } }, '/v1/authorizations/{authorizationId}': { get: { summary: 'Read authorization state' } }, '/v1/authorizations/{authorizationId}/transparency': { get: { summary: 'Read signed transparency evidence and any verified external anchor' } }, '/v1/executions/observe': { post: { summary: 'Observe EVM or Solana execution against an authorization; metered success includes its first portable evidence bundle' } }, '/v1/observation-jobs/{jobId}': { get: { summary: 'Read automatic finality observation job' } }, '/v1/observation-jobs/{jobId}/status': { get: { summary: 'Read lightweight observation job status for polling' } }, '/v1/receipts/{receiptId}': { get: { summary: 'Read receipt' } }, '/v1/receipts/{receiptId}/bundle': { get: { summary: 'Retired x402 resource. Returns HTTP 410; use /v1/verified-action?operation=evidence-bundle&receiptId={receiptId}.', deprecated: true, responses: { '410': { description: 'Retired. Use the Verified Action resource.' } } } }, '/v1/evidence/receipts/{receiptId}': { get: { summary: 'Retired x402 resource. Returns HTTP 410; use /v1/verified-action?operation=evidence&receiptId={receiptId}.', deprecated: true, responses: { '410': { description: 'Retired. Use the Verified Action resource.' } } } }, '/v1/evidence/receipts/{receiptId}/check': { get: { summary: 'Retired x402 resource. Returns HTTP 410; use /v1/verified-action?operation=fresh-check&receiptId={receiptId}.', deprecated: true, responses: { '410': { description: 'Retired. Use the Verified Action resource.' } } } }, '/v1/receipts/verify': { post: { summary: 'Convenience verification, not authority' } }, '/.well-known/priorseal-keys.json': { get: { summary: 'Read the issuer public-key registry' } }, '/.well-known/agent8004.json': { get: { summary: 'Read the ERC-8004 agent registration record' } }, '/.well-known/priorseal-agent.json': { get: { summary: 'Read safe Agent integration discovery' } }, '/v1/version': { get: { summary: 'Read service and protocol versions' } }, '/health/live': { get: { summary: 'Liveness' } }, '/health/ready': { get: { summary: 'Readiness' } } } };

const RETIRED_X402_OPENAPI_PATHS = new Set([
  '/v1/integration-readiness',
  '/v1/integration-readiness/smoke',
  '/v1/agent-credit-packs/{packId}/checkout',
  '/v1/receipts/{receiptId}/bundle',
  '/v1/evidence/receipts/{receiptId}',
  '/v1/evidence/receipts/{receiptId}/check',
]);

export function openApiSpec() {
  const paths = Object.fromEntries(Object.entries(OPENAPI.paths).filter(([path]) => !RETIRED_X402_OPENAPI_PATHS.has(path)));
  return {
    ...OPENAPI,
    paths: {
      ...paths,
      '/v1/agent-credit-packs/purchases/{purchaseId}': { get: { summary: 'Read delivery status for an existing authenticated service-credit purchase' } },
      '/v1/market-context/verify': { post: { summary: 'Verify a fresh signed Insight DEX quote as read-only market context' } },
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }

function mcpInput(argumentsValue: Record<string, unknown>, context: string) {
  assertOnlyFields(argumentsValue, ['input'], `PriorSeal MCP ${context} arguments`);
  if (!isRecord(argumentsValue.input)) throw new PriorSealError('INVALID_REQUEST', `PriorSeal MCP ${context} requires an input object`);
  return argumentsValue.input;
}

function mcpIdentifier(argumentsValue: Record<string, unknown>, field: string, context: string) {
  assertOnlyFields(argumentsValue, [field], `PriorSeal MCP ${context} arguments`);
  const value = argumentsValue[field];
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) throw new PriorSealError('INVALID_REQUEST', `PriorSeal MCP ${context} requires a valid ${field}`);
  return value;
}

function integrationReadinessInput(url: URL) {
  const allowed = new Set(['operation', 'chainId', 'subjectAddress']);
  const values = [...url.searchParams.entries()];
  if (values.length !== 3 || values.some(([name]) => !allowed.has(name)) || new Set(values.map(([name]) => name)).size !== 3 || url.searchParams.get('operation') !== 'readiness') throw new PriorSealError('INVALID_REQUEST', 'Integration readiness requires operation=readiness, exactly one chainId, and exactly one subjectAddress query parameter');
  const chainIdRaw = url.searchParams.get('chainId') ?? '';
  if (!/^[1-9][0-9]{0,9}$/.test(chainIdRaw)) throw new PriorSealError('INVALID_REQUEST', 'Integration readiness chainId must be a positive EVM chain ID');
  const chainId = Number(chainIdRaw);
  if (!Number.isSafeInteger(chainId)) throw new PriorSealError('INVALID_REQUEST', 'Integration readiness chainId must be a safe integer');
  const subjectAddressRaw = url.searchParams.get('subjectAddress') ?? '';
  try { return { chainId, subjectAddress: getAddress(subjectAddressRaw).toLowerCase() }; }
  catch { throw new PriorSealError('INVALID_REQUEST', 'Integration readiness subjectAddress must be a valid EVM address'); }
}

function controlledExecutionWorkflow() {
  return {
    schema: 'priorseal.controlled-execution-workflow.v1',
    state: 'AWAITING_PRINCIPAL_SIGNATURE',
    mayBroadcastTransaction: false,
    steps: [
      { order: 1, action: 'review_prepared_authorization', status: 'COMPLETE', requiredActor: 'agent_or_principal', safeguard: 'Review the exact bounded intent, expiry, principal and executor before requesting a signature.' },
      { order: 2, action: 'request_principal_signature', status: 'REQUIRED', requiredActor: 'human_controlled_principal', safeguard: 'Only the principal-controlled signer may produce the EIP-712 or Solana signature.' },
      { order: 3, tool: 'priorseal_accept_authorization', status: 'REQUIRED', requiredActor: 'agent', requiredHeaders: ['idempotency-key'], conditionalHeaders: { 'x-priorseal-agent-key': 'Required only when the deployment meters this route.' }, safeguard: 'Acceptance persists service evidence but never signs or broadcasts a transaction.' },
      { order: 4, action: 'submit_exact_authorized_action', status: 'EXTERNAL', requiredActor: 'separate_executor', safeguard: 'Only submit the exact, still-valid action that matches the signed authorization. PriorSeal does not submit it.' },
      { order: 5, tool: 'priorseal_observe_execution', status: 'REQUIRED', requiredActor: 'agent', requiredHeaders: ['idempotency-key'], conditionalHeaders: { 'x-priorseal-agent-key': 'Required only when the deployment meters this route.' }, safeguard: 'Observation can persist a job or issue evidence, but never broadcasts a transaction.' },
      { order: 6, tool: 'priorseal_get_evidence_bundle', status: 'CONDITIONAL', requiredActor: 'agent_or_reviewer', safeguard: 'Use includedEvidenceBundle from a successful metered observation for the original workflow. Call this paid x402 export only for an independent or later standalone copy, then verify it using independently established issuer-key trust.' },
    ],
  };
}

function mcpOriginAllowed(origin: string, corsOrigins: string[]) {
  return corsOrigins.includes(origin) || origin === 'https://priorseal.xyz' || origin === 'https://www.priorseal.xyz';
}
