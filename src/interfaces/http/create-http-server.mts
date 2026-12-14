import { errorCode, errorMessage } from '../../shared/error-code.mjs';
import { createServer, type IncomingMessage, type OutgoingHttpHeaders } from 'node:http';
import { randomUUID } from 'node:crypto';
import { verifyReceipt } from '../../domain/receipt-verifier.mjs';
import { solanaAuthorizationMessage } from '../../domain/solana.mjs';
import { observeEvm } from '../../infrastructure/blockchain/evm/observer.mjs';
import { SUPPORTED_CHAINS } from '../../infrastructure/blockchain/evm/chains.mjs';
import { createMemoryStore } from '../../infrastructure/persistence/memory-store.mjs';
import type { createPostgresStore } from '../../infrastructure/persistence/postgres-store.mjs';
import type { createD1Store } from '../../infrastructure/persistence/d1-store.mjs';
import { createKeyRegistry } from '../../domain/key-registry.mjs';
import { PriorSealError } from '../../domain/errors.mjs';
import { assertOnlyFields } from '../../shared/safe-json.mjs';
import { authorizeIntent } from '../../application/authorizations/authorize-intent.mjs';
import { AUTHORIZATION_SCHEMA, assertIssuableAuthorization, authorizationTypedData, buildAuthorization, verifyAuthorizedReceipt, type Authorization } from '../../domain/authorization.mjs';
import { observeExecution, type ExecutionObserver } from '../../application/observations/observe-execution.mjs';
import { createMemoryRateLimiter } from './rate-limiter.mjs';
import { readFormBody, readJsonBody, requestPath } from './request-parser.mjs';
import { errorBody, sendJson } from './response-writer.mjs';
import { hashJson } from '../../domain/hashing.mjs';
import { buildX402PaymentLedgerEvent, x402PaymentLedgerId } from '../../domain/x402-payment-ledger.mjs';
import { createStaticAssetHandler } from './static-assets.mjs';
import { buildVerificationBundle } from '../../domain/verification-bundle.mjs';
const VERIFIED_ACTION_PATH = '/v1/verified-action';
const SUPPORTED_CHAIN_IDS = Object.keys(SUPPORTED_CHAINS).map(Number);
import { assertIssuableIntentInput } from '../../domain/intent.mjs';
import { evaluateAuthorizationPolicy, evaluateNewIntentPolicyCompatibility } from '../../domain/intent-policy.mjs';
import { assertEd25519KeyPair } from '../../domain/ed25519.mjs';
import { deploymentCapabilities } from '../../application/capabilities.mjs';
import { createRequestDeadline } from './request-deadline.mjs';
import type { createDigiCertTimestampProvider } from '../../infrastructure/timestamp/digicert-rfc3161-client.mjs';
import type { createHttpWitnessProvider } from '../../infrastructure/witness/http-witness-client.mjs';
import type { createObservationWorker } from '../../application/observations/observation-worker.mjs';
import type { AuthorizationAcceptance } from '../../domain/authorization.mjs';
import type { parsePolicyDocument } from '../../infrastructure/policy/file-policy-provider.mjs';
import { createX402PaymentService, discoverX402AvailableNetworks, matchX402Route, type X402Config, type X402PaymentContext } from '../../infrastructure/payments/x402-exact-evm.mjs';
import type { AgentMeter, AgentUsageReservation } from '../../application/commerce/agent-meter.mjs';
import { x402CreditPurchaseId, type X402CreditPacks } from '../../application/commerce/x402-credit-packs.mjs';
import { handlePriorSealMcpRequest } from '../mcp/priorseal-mcp.mjs';
import { corsHeaders } from './cors-headers.mjs';
import { versionPayload } from './http-metadata.mjs';
import { createMcpWalletOAuth, McpOAuthAccessError, PRIORSEAL_MCP_RESOURCE, PRIORSEAL_OAUTH_ISSUER, PRIORSEAL_OAUTH_SCOPES, WalletOAuthError } from '../../application/auth/mcp-wallet-oauth.mjs';
import type { createD1McpOAuthStore } from '../../infrastructure/persistence/d1-mcp-oauth-store.mjs';

const ERROR_STATUS = Object.freeze({ AGENT_CREDENTIAL_REQUIRED: 401, AGENT_CREDENTIAL_INVALID: 403, AGENT_CREDITS_EXHAUSTED: 402, INVALID_JSON: 400, INVALID_REQUEST: 400, UNKNOWN_FIELD: 400, DANGEROUS_JSON_KEY: 400, JSON_TOO_DEEP: 400, INVALID_INTENT: 400, UNSUPPORTED_ACTION_PROFILE: 400, INVALID_AUTHORIZATION: 400, MISSING_AUTHORIZATION_SIGNATURE: 400, INVALID_AUTHORIZATION_SIGNATURE: 400, AUTHORIZATION_AUDIENCE_MISMATCH: 400, AUTHORIZATION_NOT_YET_VALID: 400, AUTHORIZATION_ISSUED_IN_FUTURE: 400, AUTHORIZATION_POLICY_MISMATCH: 409, AUTHORIZATION_EXPIRED: 410, AUTHORIZATION_ALREADY_USED: 409, EXECUTION_ALREADY_BOUND: 409, AUTHORIZATION_NONCE_REUSED: 409, INVALID_TIMESTAMP_EVIDENCE: 400, INVALID_TIMESTAMP_PROFILE: 400, TIMESTAMP_POLICY_MISMATCH: 409, TIMESTAMP_AUTHORIZATION_MISMATCH: 409, TIMESTAMP_RESPONSE_HASH_MISMATCH: 409, TIMESTAMP_METADATA_MISMATCH: 409, INVALID_TIMESTAMP_POLICY: 400, TIMESTAMP_CLOCK_SKEW: 409, TIMESTAMP_AFTER_EXECUTION: 409, INVALID_TIMESTAMP_SIGNATURE: 409, INVALID_TIMESTAMP_CERTIFICATE_USAGE: 409, UNTRUSTED_TIMESTAMP_ROOT: 409, TIMESTAMP_SERVICE_UNAVAILABLE: 503, TIMESTAMP_NOT_CONFIGURED: 503, INVALID_TIMESTAMP_RESPONSE: 502, INVALID_WITNESS_POLICY: 400, INVALID_WITNESS_EVIDENCE: 400, WITNESS_POLICY_MISMATCH: 409, WITNESS_AUTHORIZATION_MISMATCH: 409, WITNESS_ACCEPTANCE_MISMATCH: 409, WITNESS_QUORUM_NOT_MET: 409, WITNESS_QUORUM_UNAVAILABLE: 503, WITNESS_NOT_CONFIGURED: 503, TRANSPARENCY_ANCHOR_REQUIRED: 409, TRANSPARENCY_AFTER_EXECUTION: 409, INVALID_CHAIN_ID: 400, INVALID_TX_HASH: 400, INVALID_ADDRESS: 400, INVALID_ASSET: 400, INVALID_UINT: 400, INVALID_TIME: 400, INVALID_IDENTIFIER: 400, INVALID_CONSTRAINT: 400, UNSUPPORTED_EXECUTION_ADAPTER: 400, INVALID_IDEMPOTENCY_KEY: 400, UNSUPPORTED_MEDIA_TYPE: 415, REQUEST_TOO_LARGE: 413, IDEMPOTENCY_CONFLICT: 409, POLICY_REJECTED: 403, INTENT_NOT_FOUND: 404, AUTHORIZATION_NOT_FOUND: 404, RECEIPT_NOT_FOUND: 404, NOT_FOUND: 404, REQUEST_TIMEOUT: 504, ISSUER_NOT_CONFIGURED: 503, AUTHORIZATION_VERIFIER_UNAVAILABLE: 503, RATE_LIMITER_UNAVAILABLE: 503, RPC_NOT_CONFIGURED: 503, RPC_TIMEOUT: 503, RPC_FAILURE: 503, RPC_UNAVAILABLE: 503, RPC_HTTP_ERROR: 502, RPC_CALL_FAILED: 502, RPC_INVALID_RESPONSE: 502, SOLANA_CLUSTER_MISMATCH: 502 });
const AGENT_ACCOUNT_ERROR_STATUS = Object.freeze({ AGENT_OPERATOR_CREDENTIAL_INVALID: 403, AGENT_ACCOUNT_INVALID: 400, AGENT_ACCOUNT_NOT_FOUND: 404, AGENT_ACCOUNT_EXISTS: 409, AGENT_IDEMPOTENCY_REQUIRED: 400 });

function requester(req: IncomingMessage, trustProxy: boolean) { return trustProxy ? String(req.headers['cf-connecting-ip'] ?? '').trim() || String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.socket.remoteAddress || 'unknown' : req.socket.remoteAddress || 'unknown'; }
function bearerToken(value: string | string[] | undefined) {
  if (typeof value !== 'string' || value.length > 520) return undefined;
  const match = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(value);
  return match?.[1];
}

type HttpStore = ReturnType<typeof createMemoryStore> | ReturnType<typeof createPostgresStore> | ReturnType<typeof createD1Store>;
type HttpServerOptions = { rpcChainIds?: number[]; proofMode?: string; store?: HttpStore; agentMeter?: AgentMeter | null; oauthStore?: ReturnType<typeof createD1McpOAuthStore>; x402CreditPacks?: X402CreditPacks; issuer?: string; privateKeyPem?: string; publicKeyPem?: string; keyId?: string; keyRegistry?: ReturnType<typeof createKeyRegistry>; policy?: ReturnType<typeof parsePolicyDocument>; authorizationAudience?: string; verifyContractSignature?: (input: { authorization: Authorization; digest: `0x${string}`; signature: string }) => Promise<boolean> | boolean; timestampProvider?: ReturnType<typeof createDigiCertTimestampProvider> | null; requireTimestamp?: boolean; witnessProvider?: ReturnType<typeof createHttpWitnessProvider> | null; requireWitnessQuorum?: boolean; transparencyProvider?: ((acceptance: AuthorizationAcceptance, options?: { before?: number }) => Promise<{ checkpoint?: { anchor?: { anchoredAt: number } | null } | null }>) | null; observationWorker?: ReturnType<typeof createObservationWorker> | null; maxBodyBytes?: number; rateLimit?: number; rateLimiter?: { allow: (key: string, now: number) => boolean | Promise<boolean> }; requestTimeoutMs?: number; observer?: ExecutionObserver; corsOrigins?: string[]; trustProxy?: boolean; publicPaidCommerceEnabled?: boolean; x402?: X402Config; version?: string; staticDir?: string; logger?: { error?: (entry: Record<string, unknown>) => void; info?: (entry: Record<string, unknown>) => void } | null; now?: () => number };

export function createHttpServer({ rpcChainIds, proofMode, store = createMemoryStore(), agentMeter = null, oauthStore, x402CreditPacks, issuer = 'priorseal-local', privateKeyPem, publicKeyPem, keyId = 'default', keyRegistry = createKeyRegistry(publicKeyPem ? [{ issuer, keyId, algorithm: 'Ed25519', publicKey: publicKeyPem, status: 'active', validFrom: null, validUntil: null }] : []), policy = null, authorizationAudience = 'priorseal', verifyContractSignature, timestampProvider = null, requireTimestamp = false, witnessProvider = null, requireWitnessQuorum = false, transparencyProvider = null, observationWorker = null, maxBodyBytes = 64 * 1024, rateLimit = 60, rateLimiter = createMemoryRateLimiter({ limit: rateLimit }), requestTimeoutMs = 15_000, observer = async (request) => { if (request.kind !== 'evm-transaction') throw new PriorSealError('UNSUPPORTED_EXECUTION_ADAPTER', `No default HTTP observer for ${request.kind}`); return observeEvm(request); }, corsOrigins = [], trustProxy = false, publicPaidCommerceEnabled = true, x402, version = process.env.PRIORSEAL_BUILD_VERSION ?? 'dev', staticDir, logger = null, now = () => Date.now() }: HttpServerOptions = {}) {
  if (privateKeyPem || publicKeyPem) {
    if (!privateKeyPem || !publicKeyPem) throw new TypeError('Issuer private and public keys must be configured together');
    assertEd25519KeyPair(privateKeyPem, publicKeyPem);
  }
  const serveStaticAsset = staticDir ? createStaticAssetHandler(staticDir) : null;
  const walletOAuth = oauthStore && agentMeter ? createMcpWalletOAuth({ store: oauthStore, createWalletAccount: (accountId) => agentMeter.onboarding.createWalletAccount(accountId), now }) : null;
  const x402Payments = x402 ? createX402PaymentService(x402) : null;
  const readDeploymentCapabilities = async () => {
    // A facilitator outage must not turn a discovery request into a false
    // payment claim. The payment route remains fail-closed and discovery
    // reports no currently available rail until facilitator discovery recovers.
    const x402AvailableNetworks = x402 ? await discoverX402AvailableNetworks(x402).catch(() => []) : undefined;
    return deploymentCapabilities({ issuer, audience: authorizationAudience, keyConfigured: Boolean(privateKeyPem && publicKeyPem), policy, proofMode: proofMode ?? (requireTimestamp ? 'rfc3161' : requireWitnessQuorum ? 'witness-quorum' : 'issuer'), timestampConfigured: Boolean(timestampProvider), witnessConfigured: Boolean(witnessProvider), anchorConfigured: Boolean(transparencyProvider), rpcChainIds, store, contractSignatureConfigured: typeof verifyContractSignature === 'function', publicPaidCommerceEnabled, x402, x402AvailableNetworks, agentMeter, x402CreditPacks, now: now() });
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
      const responseHeaders = { ...cors, ...(meterReservation ? { 'x-priorseal-usage-id': meterReservation.usageId } : {}), ...headers };
      if (captureResponse) { capturedResponse = { status, body, headers: responseHeaders }; return; }
      return sendJson(res, status, body, requestId, responseHeaders);
    };
    const dispatch = async () => {
      if (path === '/mcp' && typeof req.headers.origin === 'string' && !mcpOriginAllowed(req.headers.origin, corsOrigins)) return respond(403, errorBody('ORIGIN_FORBIDDEN', 'MCP browser origin is not allowed', requestId));
      if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
      if (!['GET', 'POST', 'HEAD'].includes(req.method ?? '')) return respond(405, errorBody('METHOD_NOT_ALLOWED', 'Method not allowed', requestId), { allow: 'GET, POST, OPTIONS, HEAD' });
      if (path === '/mcp' && req.method !== 'POST') return respond(405, errorBody('METHOD_NOT_ALLOWED', 'PriorSeal MCP accepts POST requests', requestId), { allow: 'POST, OPTIONS' });
      if (['GET', 'HEAD'].includes(req.method ?? '') && path === '/health/live') return respond(200, { status: 'ok', requestId });
      if (['GET', 'HEAD'].includes(req.method ?? '') && path === '/health/ready') return respond(200, { status: 'ready', storage: 'health' in store ? await store.health() : 'unknown', requestId });
      if (!paidRoute && req.method === 'GET' && serveStaticAsset && await serveStaticAsset({ pathname: path, req, res })) return;
      if (!paidRoute && !await rateLimiter.allow(requester(req, trustProxy), now())) return respond(429, errorBody('RATE_LIMITED', 'Too many requests', requestId), { 'retry-after': '60' });
      if (req.method === 'GET' && path === '/.well-known/oauth-protected-resource') return respond(200, {
        resource: PRIORSEAL_MCP_RESOURCE,
        authorization_servers: [PRIORSEAL_OAUTH_ISSUER],
        bearer_methods_supported: ['header'],
        scopes_supported: [...PRIORSEAL_OAUTH_SCOPES],
        resource_documentation: 'https://priorseal.xyz/integrations/mcp',
      }, { 'cache-control': 'public, max-age=300' });
      if (req.method === 'GET' && path === '/.well-known/oauth-authorization-server') return respond(200, {
        issuer: PRIORSEAL_OAUTH_ISSUER,
        authorization_endpoint: `${PRIORSEAL_OAUTH_ISSUER}/oauth/authorize`,
        token_endpoint: `${PRIORSEAL_OAUTH_ISSUER}/oauth/token`,
        registration_endpoint: `${PRIORSEAL_OAUTH_ISSUER}/oauth/register`,
        revocation_endpoint: `${PRIORSEAL_OAUTH_ISSUER}/oauth/revoke`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        scopes_supported: [...PRIORSEAL_OAUTH_SCOPES],
        authorization_response_iss_parameter_supported: true,
      }, { 'cache-control': 'public, max-age=300' });
      if (path.startsWith('/oauth/')) {
        if (!walletOAuth) return respond(404, { error: 'server_error', error_description: 'Wallet OAuth is not configured' });
        try {
          if (req.method === 'POST' && path === '/oauth/register') {
            const result = await walletOAuth.registerClient(await readJsonBody(req, maxBodyBytes, deadline.signal));
            return respond(201, result, { 'cache-control': 'no-store' });
          }
          if (req.method === 'POST' && path === '/oauth/authorize/challenge') {
            const result = await walletOAuth.createWalletChallenge(await readJsonBody(req, maxBodyBytes, deadline.signal));
            return respond(200, result, { 'cache-control': 'no-store' });
          }
          if (req.method === 'POST' && path === '/oauth/authorize/approve') {
            const result = await walletOAuth.approveWalletChallenge(await readJsonBody(req, maxBodyBytes, deadline.signal));
            return respond(200, result, { 'cache-control': 'no-store' });
          }
          if (req.method === 'POST' && path === '/oauth/token') {
            const result = await walletOAuth.exchangeToken(await readFormBody(req, maxBodyBytes, deadline.signal));
            return respond(200, result, { 'cache-control': 'no-store', pragma: 'no-cache' });
          }
          if (req.method === 'POST' && path === '/oauth/revoke') {
            await walletOAuth.revokeToken(await readFormBody(req, maxBodyBytes, deadline.signal));
            return respond(200, {}, { 'cache-control': 'no-store' });
          }
          return respond(405, { error: 'invalid_request', error_description: 'Unsupported OAuth endpoint or method' }, { allow: 'POST, OPTIONS' });
        } catch (error) {
          if (error instanceof WalletOAuthError) return respond(error.status, { error: error.oauthError, error_description: error.message }, { 'cache-control': 'no-store', pragma: 'no-cache' });
          throw error;
        }
      }
      const bearer = bearerToken(req.headers.authorization);
      const oauthPrincipal = walletOAuth ? await walletOAuth.authenticateAccessToken(bearer ?? '') : null;
      if (bearer && walletOAuth && !oauthPrincipal) return respond(401, { error: 'invalid_token', error_description: 'PriorSeal access token is invalid or expired' }, { 'www-authenticate': 'Bearer resource_metadata="https://priorseal.xyz/.well-known/oauth-protected-resource", error="invalid_token"' });
      const body = req.method === 'POST' ? await readJsonBody(req, maxBodyBytes, deadline.signal) : {};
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
            if (name === 'priorseal_get_service_credits') {
              const scopes = ['priorseal:read'];
              if (bearer && !oauthPrincipal) throw new McpOAuthAccessError('invalid_token', 'Reconnect PriorSeal with your wallet to view service credits.', scopes);
              if (!oauthPrincipal) throw new McpOAuthAccessError('invalid_token', 'Connect an EVM or Solana wallet to view your PriorSeal service credits.', scopes);
              if (!oauthPrincipal.scopes.includes('priorseal:read')) throw new McpOAuthAccessError('insufficient_scope', 'Reconnect PriorSeal and approve the read scope.', scopes);
            }
            if (name === 'priorseal_accept_authorization' || name === 'priorseal_observe_execution') {
              const scopes = ['priorseal:act'];
              if (bearer && !oauthPrincipal) throw new McpOAuthAccessError('invalid_token', 'Connect a wallet to authorize this PriorSeal service action.', scopes);
              if (oauthPrincipal && !oauthPrincipal.scopes.includes('priorseal:act')) throw new McpOAuthAccessError('insufficient_scope', 'Reconnect PriorSeal and approve the action scope.', scopes);
              const legacyCredential = typeof req.headers['x-priorseal-agent-key'] === 'string' ? req.headers['x-priorseal-agent-key'] : undefined;
              if (!oauthPrincipal && !legacyCredential) throw new McpOAuthAccessError('invalid_token', 'Connect an EVM or Solana wallet to authorize this PriorSeal service action.', scopes);
            }
            const metered = async <T,>(meteredPath: string, operation: () => Promise<T>, requestKeyOverride?: string) => {
              if (agentMeter) {
                const credential = typeof req.headers['x-priorseal-agent-key'] === 'string' ? req.headers['x-priorseal-agent-key'] : undefined;
                const requestKey = requestKeyOverride ?? (typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined);
                const authorized = await agentMeter.authorize({ method: 'POST', pathname: meteredPath, credential, accountId: oauthPrincipal?.accountId, requestKey, now: now() });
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
            if (name === 'priorseal_get_service_credits') {
              assertOnlyFields(toolArguments, [], 'PriorSeal service-credit arguments');
              if (!oauthPrincipal || !agentMeter) throw new PriorSealError('AGENT_CREDENTIAL_INVALID', 'PriorSeal service account is unavailable');
              const account = await agentMeter.inspectAccount(oauthPrincipal.accountId);
              const pack = x402CreditPacks?.packs.find((candidate) => candidate.packId === 'standard-action');
              return { schema: 'priorseal.agent-service-credits.v1', status: account.status, provisionedCredits: account.provisionedCredits, remainingCredits: account.remainingCredits, creditPack: pack ? { packId: pack.packId, credits: pack.credits, priceUsd: pack.priceUsd, checkoutUrl: 'https://priorseal.xyz/v1/verified-action?operation=standard-action', paymentRail: 'x402' } : null, note: 'Credits pay only for PriorSeal service work. This MCP tool does not start a payment or authorize a subject-chain action.' };
            }
            if (name === 'priorseal_prepare_authorization' || name === 'priorseal_prepare_controlled_execution') {
              const input = mcpInput(toolArguments, name === 'priorseal_prepare_controlled_execution' ? 'controlled-execution preparation' : 'authorization preparation');
              assertIssuableIntentInput(input.intent);
              const preparedAt = Math.floor(now() / 1000);
              const authorization = assertIssuableAuthorization(buildAuthorization({ ...input, audience: authorizationAudience, policyHash: policy ? `0x${hashJson(policy)}` : `0x${'0'.repeat(64)}` }));
              if (authorization.schema !== AUTHORIZATION_SCHEMA) throw new PriorSealError('INVALID_AUTHORIZATION', 'Legacy authorization schemas are verification-only');
              if (authorization.issuedAt > preparedAt) throw new PriorSealError('AUTHORIZATION_ISSUED_IN_FUTURE', 'Authorization issuedAt cannot be in the future');
              if (preparedAt > authorization.expiresAt) throw new PriorSealError('AUTHORIZATION_EXPIRED', 'Authorization has already expired');
              const compatibility = evaluateNewIntentPolicyCompatibility(authorization.intent, policy ?? {}, SUPPORTED_CHAIN_IDS);
              if (!compatibility.allowed) throw new PriorSealError('POLICY_REJECTED', 'Authorization profile or execution chain is not supported', compatibility);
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
              const { input, idempotencyKey } = mcpStatefulInput(toolArguments, 'authorization acceptance');
              const requestKey = idempotencyKey ?? (typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined);
              return metered('/v1/authorizations', async () => {
                const result = await authorizeIntent({ input, idempotencyKey: requestKey, store, privateKeyPem, issuer, keyId, policy, audience: authorizationAudience, verifyContractSignature, timestampProvider, requireTimestamp, witnessProvider, requireWitnessQuorum, now });
                return result.response;
              }, requestKey);
            }
            if (name === 'priorseal_get_authorization') {
              const authorizationId = mcpIdentifier(toolArguments, 'authorizationId', 'authorization');
              const record = await store.getAuthorization?.(authorizationId);
              if (!record) throw new PriorSealError('AUTHORIZATION_NOT_FOUND', 'Authorization not found');
              return record;
            }
            if (name === 'priorseal_observe_execution') {
              const { input, idempotencyKey } = mcpStatefulInput(toolArguments, 'execution observation');
              const requestKey = idempotencyKey ?? (typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined);
              return metered('/v1/executions/observe', async () => {
                const result = await observeExecution({ input, store, observer, signal: deadline.signal, privateKeyPem, issuer, keyId, publicKeyPem, idempotencyKey: requestKey, transparencyProvider, authorizationAudience, verifyContractSignature, now });
                const response = result.response as { observation: { status: string } } & Record<string, unknown>;
                let observationJob = null;
                if (observationWorker && ['PENDING', 'NOT_FOUND', 'RPC_ERROR', 'RPC_TIMEOUT'].includes(response.observation.status)) {
                  if (typeof input.txHash !== 'string') throw new PriorSealError('INVALID_REQUEST', 'Observation transaction hash is required');
                  const observationCycle = requestKey ?? requestId;
                  const observationFingerprint = hashJson(input);
                  observationJob = await observationWorker.enqueuePersistent({ ...input, txHash: input.txHash, idempotencyKey: `observation:${observationFingerprint}:${observationCycle}`, coalesceKey: `observation:${observationFingerprint}` });
                }
                return includeEvidenceBundleForMeteredObservation({ ...response, ...(observationJob ? { observationJob } : {}) }, meterReservation, issuer, keyRegistry, Math.floor(now() / 1000));
              }, requestKey);
            }
            if (name === 'priorseal_get_observation_job') {
              const jobId = mcpIdentifier(toolArguments, 'jobId', 'observation job');
              if (!observationWorker) throw new PriorSealError('NOT_FOUND', 'Observation jobs are not enabled');
              const job = await observationWorker.get(jobId);
              if (!job) throw new PriorSealError('NOT_FOUND', 'Observation job not found');
              return job;
            }
            if (name === 'priorseal_get_receipt' || name === 'priorseal_get_evidence_bundle') {
              const receiptId = mcpIdentifier(toolArguments, 'receiptId', 'receipt');
              const receipt = await store.getReceipt(receiptId);
              if (!receipt) throw new PriorSealError('RECEIPT_NOT_FOUND', 'Receipt not found');
              if (name === 'priorseal_get_receipt') return receipt;
              return buildVerificationBundle({ receipt, keyRegistry: keyRegistryDocument(issuer, keyRegistry), assembledAt: Math.floor(now() / 1000) });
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
        if (operation !== 'standard-action') throw new PriorSealError('INVALID_REQUEST', 'Select the Standard Action credit purchase');
        assertVerifiedActionQuery(url, operation);
      }
      if (agentMeter && req.method === 'GET' && path === '/v1/agent-accounts/self/usage') {
        const limit = agentUsageLimit(new URL(req.url ?? '/', 'http://priorseal.local').searchParams.get('limit'));
        return respond(200, { items: oauthPrincipal ? await agentMeter.usageAccount(oauthPrincipal.accountId, limit) : await agentMeter.usage(typeof req.headers['x-priorseal-agent-key'] === 'string' ? req.headers['x-priorseal-agent-key'] : undefined, limit), requestId }, { 'cache-control': 'private, no-store' });
      }
      if (agentMeter && req.method === 'GET' && path === '/v1/agent-accounts/self') return respond(200, { account: oauthPrincipal ? await agentMeter.inspectAccount(oauthPrincipal.accountId) : await agentMeter.inspect(typeof req.headers['x-priorseal-agent-key'] === 'string' ? req.headers['x-priorseal-agent-key'] : undefined), requestId }, { 'cache-control': 'private, no-store' });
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
      const creditPurchaseMatch = agentMeter && req.method === 'GET' && path.match(/^\/v1\/agent-credit-packs\/purchases\/(xcp_[0-9a-f]{32})$/);
      if (creditPurchaseMatch) {
        const purchase = await agentMeter.commerce.getX402CreditPackPurchase({ credential: typeof req.headers['x-priorseal-agent-key'] === 'string' ? req.headers['x-priorseal-agent-key'] : undefined, accountId: oauthPrincipal?.accountId, purchaseId: creditPurchaseMatch[1] });
        return respond(200, { purchase, requestId }, { 'cache-control': 'private, no-store' });
      }
      const creditPack = req.method === 'GET' ? x402CreditPacks?.findByPath(req.url ?? path) : undefined;
      if (creditPack) {
        if (!agentMeter || !paymentContext || !paymentResourceUrl) throw new PriorSealError('NOT_FOUND', 'Credit-pack checkout is not configured');
        const paymentLedgerId = x402PaymentLedgerId(paymentContext, paymentResourceUrl);
        const purchase = await agentMeter.commerce.authorizeX402CreditPack({
          credential: typeof req.headers['x-priorseal-agent-key'] === 'string' ? req.headers['x-priorseal-agent-key'] : undefined,
          accountId: oauthPrincipal?.accountId,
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
      if (req.method === 'GET' && path === '/v1/version') return respond(200, versionPayload(version, requestId));
      if (req.method === 'GET' && (path === '/openapi/v1.json' || path === '/openapi.json')) {
        return respond(200, openApiSpec(), { 'cache-control': 'public, max-age=300' });
      }
      if (req.method === 'POST' && path === '/v1/authorizations/prepare') {
        assertIssuableIntentInput(body?.intent);
        const preparedAt = Math.floor(now() / 1000);
        const authorization = assertIssuableAuthorization(buildAuthorization({ ...body, audience: authorizationAudience, policyHash: policy ? `0x${hashJson(policy)}` : `0x${'0'.repeat(64)}` }));
        if (authorization.schema !== AUTHORIZATION_SCHEMA) throw new PriorSealError('INVALID_AUTHORIZATION', 'Legacy authorization schemas are verification-only');
        if (authorization.issuedAt > preparedAt) throw new PriorSealError('AUTHORIZATION_ISSUED_IN_FUTURE', 'Authorization issuedAt cannot be in the future');
        if (preparedAt > authorization.expiresAt) throw new PriorSealError('AUTHORIZATION_EXPIRED', 'Authorization has already expired');
        const compatibility = evaluateNewIntentPolicyCompatibility(authorization.intent, policy ?? {}, SUPPORTED_CHAIN_IDS);
        if (!compatibility.allowed) throw new PriorSealError('POLICY_REJECTED', 'Authorization profile or execution chain is not supported', compatibility);
        const policyResult = policy ? evaluateAuthorizationPolicy(authorization, policy, preparedAt) : { allowed: true, reasonCodes: [], policyId: null, evaluatedAt: preparedAt };
        if (!policyResult.allowed) throw new PriorSealError('POLICY_REJECTED', 'Authorization rejected by policy before signing', policyResult);
        const typedData = jsonSafe(authorization.authorizer.type === 'solana-ed25519'
          ? { profile: 'solana-ed25519', message: solanaAuthorizationMessage(authorization) }
          : authorizationTypedData(authorization));
        return respond(200, { authorization, typedData, requestId });
      }
      if (req.method === 'POST' && path === '/v1/authorizations') {
        const result = await authorizeIntent({ input: body, idempotencyKey: typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined, store, privateKeyPem, issuer, keyId, policy, audience: authorizationAudience, supportedChainIds: SUPPORTED_CHAIN_IDS, verifyContractSignature, timestampProvider, requireTimestamp, witnessProvider, requireWitnessQuorum, now });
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
      const evidenceMatch = req.method === 'GET' && path.match(/^\/v1\/receipts\/([^/]+)\/evidence$/);
      if (evidenceMatch) {
        const receiptId = decodeURIComponent(evidenceMatch[1]);
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(receiptId)) throw new PriorSealError('INVALID_REQUEST', 'A valid receiptId is required');
        const receipt = await store.getReceipt(receiptId);
        if (!receipt) throw new PriorSealError('RECEIPT_NOT_FOUND', 'Receipt not found');
        return respond(200, buildVerificationBundle({ receipt, keyRegistry: keyRegistryDocument(issuer, keyRegistry), assembledAt: Math.floor(now() / 1000) }), { 'cache-control': 'no-store' });
      }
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
        const code = error instanceof PriorSealError ? error.code : errorCode(error) || 'INTERNAL_ERROR'; const status: number = ERROR_STATUS[code as keyof typeof ERROR_STATUS] ?? AGENT_ACCOUNT_ERROR_STATUS[code as keyof typeof AGENT_ACCOUNT_ERROR_STATUS] ?? 500;
        const safeUpstreamDiagnostic = code === 'UPSTREAM_INVALID_JSON';
        const responseStatus = safeUpstreamDiagnostic ? 502 : status;
        if (code === 'REQUEST_TIMEOUT') deadline.closeAfterResponse(res);
        logger?.error?.({ event: 'http.request_failed', requestId, method: req.method, path, code, status: responseStatus });
        respond(responseStatus, errorBody(code, safeUpstreamDiagnostic || responseStatus < 500 ? errorMessage(error) : 'Internal server error', requestId, responseStatus < 500 ? (error instanceof PriorSealError ? error.details : undefined) : undefined));
      }
    };
    try {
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
          const code = errorCode(error) || 'INTERNAL_ERROR'; const status: number = ERROR_STATUS[code as keyof typeof ERROR_STATUS] ?? AGENT_ACCOUNT_ERROR_STATUS[code as keyof typeof AGENT_ACCOUNT_ERROR_STATUS] ?? 500;
          logger?.error?.({ event: 'agent_meter.authorization_failed', requestId, method: req.method, path, code, status });
          respond(status, errorBody(code, status === 500 ? 'Internal server error' : errorMessage(error), requestId));
          return;
        }
      }
      if (paidRoute && x402Payments && x402) {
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
          logger?.info?.({ event: 'x402.head_probe', route: paidRoute.path, price: paidRoute.price, availableNetworks: Array.isArray(quote.response.accepts) ? quote.response.accepts.length : 0 });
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
          logger?.info?.({ event: 'x402.challenge_issued', route: paidRoute.path, price: paidRoute.price, outcome: prepared.kind === 'invalid' ? 'invalid_payment' : 'payment_required', availableNetworks: accepts.length });
          if (prepared.kind === 'invalid' && prepared.status === 400) {
            respond(400, errorBody('INVALID_PAYMENT', 'The payment payload is malformed or does not match the advertised requirements', requestId));
            return;
          }
          respond(402, prepared.response, { 'payment-required': prepared.header, 'cache-control': 'no-store' });
          return;
        }
        paymentContext = prepared.context;
        logger?.info?.({ event: 'x402.payment_authorized', route: paidRoute.path, price: paidRoute.price, network: paymentContext.requirement.network });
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
          logger?.info?.({ event: 'x402.resource_withheld', route: paidRoute.path, responseStatus: completedResponse.status, network: paymentContext.requirement.network });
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
            logger?.info?.({ event: 'x402.settlement_failed', route: paidRoute.path, network: paymentContext.requirement.network, reason: settlement.settlement.errorReason ?? 'unknown' });
            try {
              await store.appendX402PaymentLedgerEvent(buildX402PaymentLedgerEvent({ type: 'SETTLEMENT_FAILED', context: paymentContext, resourceUrl: paymentResourceUrl!, occurredAt: now(), responseStatus: completedResponse.status, responseBody: completedResponse.body, settlement: settlement.settlement, settlementAttempts: settlement.attempts }));
            } catch (error) {
              logger?.error?.({ event: 'x402.payment_ledger_write_failed', requestId, method: req.method, path, network: paymentContext.requirement.network, code: errorCode(error) || 'INTERNAL_ERROR' });
            }
            respond(402, errorBody('PAYMENT_FAILED', 'Payment settlement failed', requestId), { 'payment-response': settlement.header, 'cache-control': 'no-store' });
            return;
          }
          let paymentBoundBody = completedResponse.body;
          logger?.info?.({ event: 'x402.settlement_succeeded', route: paidRoute.path, price: paidRoute.price, network: paymentContext.requirement.network, attempts: settlement.attempts });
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
          try {
            await store.appendX402PaymentLedgerEvent(buildX402PaymentLedgerEvent({ type: 'DELIVERED', context: paymentContext, resourceUrl: paymentResourceUrl!, occurredAt: now(), responseStatus: completedResponse.status, responseBody: paymentBoundBody, settlement: settlement.settlement, settlementAttempts: settlement.attempts }));
          } catch (error) {
            // Settlement has already succeeded: preserve delivery and its durable purchase state.
            logger?.error?.({ event: 'x402.payment_ledger_write_failed', requestId, method: req.method, path, network: paymentContext.requirement.network, code: errorCode(error) || 'INTERNAL_ERROR' });
          }
          logger?.info?.({ event: 'x402.delivery_completed', route: paidRoute.path, responseStatus: completedResponse.status, network: paymentContext.requirement.network });
          sendJson(res, completedResponse.status, paymentBoundBody, requestId, {
            ...completedResponse.headers,
            'payment-response': settlement.header,
            'cache-control': 'private, no-store',
          });
        } catch (error) {
          logger?.info?.({ event: 'x402.settlement_unknown', route: paidRoute.path, network: paymentContext.requirement.network });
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
 * A completed metered observation includes the first portable evidence bundle.
 * Any later reviewer can read the same receipt's evidence through the read-only
 * receipt endpoint; payment never gates Review evidence.
 */
function includeEvidenceBundleForMeteredObservation(response: Record<string, unknown>, reservation: AgentUsageReservation | undefined, issuer: string, keyRegistry: ReturnType<typeof createKeyRegistry>, assembledAt: number) {
  if (!reservation || !isRecord(response.receipt)) return response;
  const bundle = buildVerificationBundle({ receipt: response.receipt, keyRegistry: keyRegistryDocument(issuer, keyRegistry), assembledAt });
  return {
    ...response,
    includedEvidenceBundle: bundle,
    evidenceDelivery: {
      model: 'INCLUDED_WITH_AGENT_METERED_OBSERVATION',
      usageId: reservation.usageId,
      recovery: 'Repeat the same observation request with its idempotency key, or read /v1/receipts/{receiptId}/evidence.',
      boundaries: 'The included bundle is evidence only. It does not grant transaction, custody, or signing authority.',
    },
  };
}

function agentUsageLimit(value: string | null) {
  if (value === null) return 25;
  if (!/^[1-9][0-9]{0,2}$/.test(value) || Number(value) > 100) throw new PriorSealError('INVALID_REQUEST', 'Agent usage limit must be an integer from 1 through 100');
  return Number(value);
}

function matchPaidRoute(config: X402Config | undefined, method: string | undefined, path: string, requestUrl?: string) {
  const route = matchX402Route(config, method, path, requestUrl);
  if (route?.path !== VERIFIED_ACTION_PATH || route.operation !== 'standard-action' || requestUrl === undefined) return undefined;
  let url: URL;
  try { url = new URL(requestUrl, 'http://priorseal.local'); } catch { return undefined; }
  const query = [...url.searchParams.entries()];
  const discoveryHead = method?.toUpperCase() === 'HEAD' && query.length === 0;
  if (!discoveryHead && (query.length !== 1 || query[0]?.[0] !== 'operation' || query[0]?.[1] !== 'standard-action')) return undefined;
  return route;
}

function assertVerifiedActionQuery(url: URL, operation: string) {
  const keys = [...url.searchParams.keys()];
  if (operation !== 'standard-action' || keys.length !== 1 || keys[0] !== 'operation' || url.searchParams.getAll('operation').length !== 1 || url.searchParams.get('operation') !== operation) {
    throw new PriorSealError('INVALID_REQUEST', 'Verified Action query parameters do not match the service-credit purchase');
  }
}

function keyRegistryDocument(issuer: string, keyRegistry: ReturnType<typeof createKeyRegistry>) { return { schema: 'priorseal.keys.v1', issuer, keys: keyRegistry.list(), verifierVersion: '3.0.0', schemaVersions: ['priorseal.intent.v1', 'priorseal.intent.v2', 'priorseal.execution-profile.exact-call.v1', 'priorseal.execution-profile.solana-transaction.v2', 'priorseal.context-commitment.v1', 'priorseal.authorization.v1', 'priorseal.authorization.v2', 'priorseal.rfc3161-evidence.v1', 'priorseal.execution-receipt.v1', 'priorseal.execution-receipt.v2', 'priorseal.execution-receipt.v3', 'priorseal.temporal-evidence.v1', 'priorseal.compliance-assessment.v1', 'priorseal.verification-bundle.v1', 'priorseal.evidence-profile.v1'] }; }

/** Public, non-secret guidance for an agent host before it attempts a protected integration. */
export function agentIntegrationManifest({ version, x402 }: { version: string; x402?: X402Config }) {
  const verifiedActionRoute = x402?.routes.find(route => route.path === VERIFIED_ACTION_PATH);
  return {
    schema: 'priorseal.agent-integration.v1',
    service: 'PriorSeal',
    version,
    discovery: { capabilities: '/v1/capabilities', openapi: '/openapi/v1.json', mcp: '/mcp', issuerKeys: '/.well-known/priorseal-keys.json', verifiedAction: VERIFIED_ACTION_PATH },
    commerce: { x402: { discovery: '/v1/capabilities', product: 'verified_action', paidResources: [VERIFIED_ACTION_PATH], operationParam: 'operation', operations: verifiedActionRoute?.pricesByOperation ?? {}, mcpBehavior: 'DISCOVERY_ONLY', standardAction: 'Funds service Credits for an existing authenticated Agent account after settlement; it does not authorize or execute a subject-chain transaction.' } },
    workflowGuidance: { sequence: ['prepare_bounded_authorization', 'principal_signs', 'agent_accepts_authorization', 'integrator_submits', 'agent_observes_execution', 'review_portable_receipt_evidence'], transactionSigner: 'human_controlled_principal', executor: 'separate_integrator' },
    safety: {
      executionMode: 'PROPOSAL_AND_PRINCIPAL_CONFIRMATION',
      principalSignature: 'REQUIRED_FOR_EVERY_EXACT_ACTION',
      transactionSigningKey: 'NEVER_REQUESTED_BY_PRIORSEAL',
      automaticRetries: 'PROHIBITED_AFTER_SUBMISSION_OR_UNKNOWN_RESULT',
      servicePayment: 'NOT_EXECUTION_AUTHORITY',
    },
  };
}

const OPENAPI = {
  openapi: '3.1.0',
  info: { title: 'PriorSeal API', version: '2.0.0', description: 'Explicit, pre-execution authorization linked to observed EVM or Solana execution through independently verifiable receipts.' },
  paths: {
    '/v1/capabilities': { get: { summary: 'Deployment configuration and Verified Action stage coverage' } },
    '/v1/verified-action': { get: { summary: 'Single x402 service-credit purchase resource; payment buys PriorSeal API capacity, not transaction authority', parameters: [{ name: 'operation', in: 'query', required: true, schema: { type: 'string', enum: ['standard-action'] } }], responses: { '200': { description: 'Authenticated Agent service-credit purchase status.' }, '400': { description: 'Unsupported operation or invalid operation inputs.' }, '402': { description: 'Payment Required. The PAYMENT-REQUIRED header carries the live x402 v2 quote.' } } } },
    '/v1/agent-credit-packs/purchases/{purchaseId}': { get: { summary: 'Read the authenticated account’s x402 Credit-pack delivery status' } },
    '/v1/authorizations/prepare': { post: { summary: 'Canonicalize an individual principal authorization and return EIP-712 typed data or a Solana message' } },
    '/v1/authorizations': { post: { summary: 'Verify and accept a signed individual-principal authorization' } },
    '/v1/authorizations/{authorizationId}': { get: { summary: 'Read authorization state' } },
    '/v1/authorizations/{authorizationId}/transparency': { get: { summary: 'Read signed transparency evidence and any verified external anchor' } },
    '/v1/executions/observe': { post: { summary: 'Observe an integrator-submitted EVM or Solana execution against an authorization' } },
    '/v1/observation-jobs/{jobId}': { get: { summary: 'Read automatic finality observation job' } },
    '/v1/observation-jobs/{jobId}/status': { get: { summary: 'Read lightweight observation job status for polling' } },
    '/v1/receipts/{receiptId}': { get: { summary: 'Read signed execution receipt' } },
    '/v1/receipts/{receiptId}/evidence': { get: { summary: 'Read the portable Review bundle for a receipt without a separate export payment' } },
    '/v1/receipts/verify': { post: { summary: 'Convenience verification, not authority' } },
    '/.well-known/priorseal-keys.json': { get: { summary: 'Read the issuer public-key registry' } },
    '/.well-known/priorseal-agent.json': { get: { summary: 'Read safe Agent integration discovery' } },
    '/v1/version': { get: { summary: 'Read service and protocol versions' } },
    '/health/live': { get: { summary: 'Liveness' } },
    '/health/ready': { get: { summary: 'Readiness' } },
  },
};

export function openApiSpec() {
  const paths = OPENAPI.paths;
  return {
    ...OPENAPI,
    paths: {
      ...paths,
      '/v1/agent-credit-packs/purchases/{purchaseId}': { get: { summary: 'Read delivery status for an existing authenticated service-credit purchase' } },
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }

function mcpInput(argumentsValue: Record<string, unknown>, context: string) {
  assertOnlyFields(argumentsValue, ['input'], `PriorSeal MCP ${context} arguments`);
  if (!isRecord(argumentsValue.input)) throw new PriorSealError('INVALID_REQUEST', `PriorSeal MCP ${context} requires an input object`);
  return argumentsValue.input;
}

function mcpStatefulInput(argumentsValue: Record<string, unknown>, context: string) {
  assertOnlyFields(argumentsValue, ['input', 'idempotencyKey'], `PriorSeal MCP ${context} arguments`);
  if (!isRecord(argumentsValue.input)) throw new PriorSealError('INVALID_REQUEST', `PriorSeal MCP ${context} requires an input object`);
  const idempotencyKey = argumentsValue.idempotencyKey;
  if (idempotencyKey !== undefined && (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(idempotencyKey))) {
    throw new PriorSealError('INVALID_REQUEST', `PriorSeal MCP ${context} requires a valid idempotencyKey`);
  }
  return { input: argumentsValue.input, idempotencyKey: idempotencyKey as string | undefined };
}

function mcpIdentifier(argumentsValue: Record<string, unknown>, field: string, context: string) {
  assertOnlyFields(argumentsValue, [field], `PriorSeal MCP ${context} arguments`);
  const value = argumentsValue[field];
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) throw new PriorSealError('INVALID_REQUEST', `PriorSeal MCP ${context} requires a valid ${field}`);
  return value;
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
      { order: 6, tool: 'priorseal_get_evidence_bundle', status: 'REQUIRED', requiredActor: 'agent_or_reviewer', safeguard: 'Read the portable receipt evidence bundle and verify it locally using issuer-key trust established through a separate source.' },
    ],
  };
}

function mcpOriginAllowed(origin: string, corsOrigins: string[]) {
  return corsOrigins.includes(origin) || origin === 'https://priorseal.xyz' || origin === 'https://www.priorseal.xyz';
}
