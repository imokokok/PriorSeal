/**
 * Checks the public Agent-and-retail surface without credentials, a wallet,
 * payment signature, or any state-changing request. It is suitable for the
 * scheduled public-health workflow: a failed result is an alert, never an
 * instruction to retry a transaction or change a production setting.
 */
import { pathToFileURL } from 'node:url';
import { runMcpCompatibilityProof } from './mcp-compatibility-proof.mjs';

type JsonObject = Record<string, unknown>;
type ReadinessOptions = { env?: NodeJS.ProcessEnv; fetcher?: typeof fetch; log?: (message: string) => void };
type GetResult = { body: JsonObject; headers: Headers };

const MAX_RESPONSE_BYTES = 128 * 1024;
const TIMEOUT_MS = 20_000;
const MAX_REQUEST_ATTEMPTS = 3;
const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

function retryDelayMs(attempt: number): number {
  return 250 * 2 ** (attempt - 1);
}

async function waitBeforeRetry(attempt: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, retryDelayMs(attempt)));
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function record(value: unknown, label: string): JsonObject {
  assert(value !== null && typeof value === 'object' && !Array.isArray(value), `${label} must be a JSON object`);
  return value as JsonObject;
}

function string(value: unknown, label: string): string {
  assert(typeof value === 'string' && value.length > 0, `${label} must be a non-empty string`);
  return value;
}

function nested(value: JsonObject, path: string[], label: string): JsonObject {
  let current: unknown = value;
  for (const key of path) {
    assert(current !== null && typeof current === 'object' && !Array.isArray(current), `${label} is missing`);
    current = (current as JsonObject)[key];
  }
  return record(current, label);
}

function array(value: unknown, label: string): unknown[] {
  assert(Array.isArray(value), `${label} must be an array`);
  return value;
}

function canonicalOpenApiPath(resourcePath: string): string {
  return resourcePath;
}

async function readLimitedJson(response: Response, label: string): Promise<JsonObject> {
  const length = response.headers.get('content-length');
  assert(!length || (/^\d+$/.test(length) && Number(length) <= MAX_RESPONSE_BYTES), `${label} exceeds the response size limit`);
  const reader = response.body?.getReader();
  assert(reader, `${label} has no response body`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error(`${label} exceeds the response size limit`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
  return record(value, label);
}

/** Runs only public reads plus protocol discovery. It never sends PAYMENT-SIGNATURE. */
export async function runAgentRetailReadiness({ env = process.env, fetcher = fetch, log = console.log }: ReadinessOptions = {}) {
  const baseUrl = new URL(env.PRIORSEAL_BASE_URL ?? 'https://priorseal.xyz');
  const expectPublicPaidCommerce = env.PRIORSEAL_EXPECT_PUBLIC_PAID_COMMERCE === 'true';
  assert(!baseUrl.username && !baseUrl.password, 'Base URL must not contain credentials');
  assert(baseUrl.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(baseUrl.hostname), 'HTTPS is required outside local development');
  let getRequests = 0;

  async function get(path: string, expectedStatus = 200): Promise<GetResult> {
    const url = new URL(path, baseUrl);
    assert(url.origin === baseUrl.origin, 'Readiness check refuses to leave the configured origin');
    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_REQUEST_ATTEMPTS; attempt += 1) {
      getRequests += 1;
      let response: Response;
      try {
        response = await fetcher(url, {
          method: 'GET',
          headers: { accept: 'application/json' },
          redirect: 'error',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        lastError = error;
        if (attempt === MAX_REQUEST_ATTEMPTS) throw error;
        await waitBeforeRetry(attempt);
        continue;
      }

      if (RETRYABLE_STATUSES.has(response.status) && attempt < MAX_REQUEST_ATTEMPTS) {
        await response.body?.cancel();
        await waitBeforeRetry(attempt);
        continue;
      }
      assert(response.status === expectedStatus, `GET ${url.pathname} returned HTTP ${response.status}; expected ${expectedStatus}`);

      try {
        return { body: await readLimitedJson(response, `GET ${url.pathname}`), headers: response.headers };
      } catch (error) {
        lastError = error;
        if (attempt === MAX_REQUEST_ATTEMPTS) throw error;
        await waitBeforeRetry(attempt);
      }
    }
    throw lastError instanceof Error ? lastError : new Error(`GET ${url.pathname} failed after ${MAX_REQUEST_ATTEMPTS} attempts`);
  }

  const live = await get('/health/live');
  const ready = await get('/health/ready');
  const version = await get('/v1/version');
  const capabilities = await get('/v1/capabilities');
  const agent = await get('/.well-known/priorseal-agent.json');
  const openApi = await get('/openapi/v1.json');

  assert(live.body.status === 'ok', 'Liveness is not healthy');
  assert(ready.body.status === 'ready' && ready.body.storage === 'd1', 'Durable storage is not ready');
  const releaseVersion = string(version.body.version, 'Release version');
  assert(/^[0-9a-f]{40}$/.test(releaseVersion), `Release version ${JSON.stringify(releaseVersion)} is not an immutable Git SHA`);
  assert(version.body.service === 'priorseal', 'Version endpoint is not PriorSeal');
  assert(!version.headers.has('x-render-origin-server') && !version.headers.has('rndr-id'), 'Readiness request reached a retired origin');

  assert(capabilities.body.schema === 'priorseal.capabilities.v1', 'Capabilities schema is unavailable');
  assert(capabilities.body.workflowReady === true, 'PriorSeal workflow is not ready');
  const dependencies = nested(capabilities.body, ['dependencies'], 'Capabilities dependencies');
  assert(dependencies.issuer === 'configured' && dependencies.storage === 'available', 'Issuer or durable storage is unavailable');
  const agentCredits = nested(capabilities.body, ['payments', 'agentCredits'], 'Agent credits capability');
  assert(agentCredits.configured === true, 'Operator-issued Agent service credits are unavailable');
  const publicPaidCommerce = nested(capabilities.body, ['payments', 'publicPaidCommerce'], 'Public paid-commerce capability');
  assert(publicPaidCommerce.enabled === expectPublicPaidCommerce && publicPaidCommerce.mode === (expectPublicPaidCommerce ? 'PUBLIC_PAID' : 'PILOT_OPERATOR_MANAGED'), expectPublicPaidCommerce ? 'Public paid commerce is not enabled' : 'Public paid commerce is unexpectedly enabled during the pilot');
  const selfserveClaim = nested(capabilities.body, ['payments', 'selfserveClaim'], 'Self-serve claim capability');
  assert(selfserveClaim.configured === expectPublicPaidCommerce, expectPublicPaidCommerce ? 'Self-serve paid credit claims are not enabled' : 'Self-serve paid credit claims are unexpectedly enabled during the pilot');
  const x402 = nested(capabilities.body, ['payments', 'x402'], 'x402 capability');
  assert(expectPublicPaidCommerce
    ? x402.configured === true && Array.isArray(x402.routes) && x402.routes.length > 0
    : x402.configured === false && Array.isArray(x402.routes) && x402.routes.length === 0,
  expectPublicPaidCommerce ? 'Public x402 payment acceptance is not enabled' : 'x402 payment acceptance is unexpectedly enabled during the pilot');
  if (expectPublicPaidCommerce) {
    assert(Array.isArray(x402.routes) && x402.routes.length === 1, 'Public x402 must publish exactly one Verified Action resource');
    const route = record(x402.routes[0], 'Verified Action x402 route');
    assert(route.path === '/v1/verified-action' && route.method === 'GET' && route.operationParam === 'operation' && route.pricesByOperation !== null && typeof route.pricesByOperation === 'object' && !Array.isArray(route.pricesByOperation), 'Public x402 route is not the dynamically priced Verified Action resource');
  }

  assert(agent.body.schema === 'priorseal.agent-integration.v1' && agent.body.service === 'PriorSeal', 'Agent discovery document is unavailable');
  assert(agent.body.version === releaseVersion, 'Agent discovery document version differs from the deployed release');
  const safety = nested(agent.body, ['safety'], 'Agent discovery safety boundary');
  assert(safety.executionMode === 'PROPOSAL_AND_PRINCIPAL_CONFIRMATION', 'Agent discovery does not require principal confirmation');
  assert(safety.principalSignature === 'REQUIRED_FOR_EVERY_EXACT_ACTION' && safety.transactionSigningKey === 'NEVER_REQUESTED_BY_PRIORSEAL', 'Agent discovery weakens the signing boundary');

  assert(openApi.body.openapi === '3.1.0' && nested(openApi.body, ['info'], 'OpenAPI info').version === '2.0.0', 'Published OpenAPI document has an unexpected version');
  const openApiPaths = nested(openApi.body, ['paths'], 'OpenAPI paths');
  const openApiDiscovery = nested(agent.body, ['discovery'], 'Agent discovery links');
  assert(openApiDiscovery.openapi === '/openapi/v1.json' && openApiDiscovery.mcp === '/mcp', 'Agent discovery links do not point at the public protocol endpoints');

  let x402Summary: { resources: number; baseResources: number; paths: string[] } | null = null;
  if (expectPublicPaidCommerce) {
    const x402 = await get('/.well-known/x402.json');
    assert(x402.body.x402Version === 2, 'Published x402 manifest is not x402 v2');
    const resources = array(x402.body.resources, 'x402 manifest resources').map((value, index) => record(value, `x402 manifest resource ${index + 1}`));
    assert(resources.length === 1, 'Published x402 manifest must contain exactly one paid Verified Action resource');
    const paths: string[] = [];
    let baseResources = 0;
    for (const [index, resource] of resources.entries()) {
      const resourceUrl = new URL(string(resource.resource, `x402 manifest resource ${index + 1} URL`));
      assert(resourceUrl.origin === baseUrl.origin && !resourceUrl.search && !resourceUrl.hash, `x402 manifest resource ${index + 1} leaves the configured origin`);
      assert(resource.method === 'GET', `x402 manifest resource ${index + 1} is not a GET route`);
      const accepts = array(resource.accepts, `x402 manifest resource ${index + 1} accepts`);
      assert(accepts.length > 0, `x402 manifest resource ${index + 1} has no payment requirements`);
      if (accepts.some((value) => record(value, `x402 manifest resource ${index + 1} payment requirement`).network === 'eip155:8453')) baseResources += 1;
      const path = canonicalOpenApiPath(resourceUrl.pathname);
      const operation = openApiPaths[path];
      assert(record(operation, `OpenAPI path ${path}`).get, `x402 resource ${resourceUrl.pathname} is missing from OpenAPI`);
      paths.push(path);
    }
    assert(baseResources === resources.length, 'Every public x402 resource must advertise a Base mainnet payment requirement');
    x402Summary = { resources: resources.length, baseResources, paths };
  }

  const mcp = await runMcpCompatibilityProof({ env, fetcher, log: () => undefined });
  assert(mcp.baseUrl === baseUrl.origin && mcp.businessWritesPerformed === 0 && mcp.broadcastTransactions === 0, 'MCP compatibility proof crossed the safe read-only boundary');
  const result = {
    ok: true,
    schema: 'priorseal.agent-retail-readiness.v1',
    mode: 'PUBLIC_READ_ONLY_GET',
    baseUrl: baseUrl.origin,
    version: releaseVersion,
    agentCredits: 'CONFIGURED',
    selfserveClaim: expectPublicPaidCommerce ? 'PUBLIC_SELF_SERVE_ENABLED' : 'OPERATOR_MANAGED_ONLY',
    x402: expectPublicPaidCommerce ? 'PUBLIC_ENABLED' : 'DISABLED_FOR_PILOT',
    x402Manifest: x402Summary,
    openApi: { version: nested(openApi.body, ['info'], 'OpenAPI info').version, checkedPaths: x402Summary?.paths ?? [] },
    mcp: { statelessProtocol: mcp.statelessProtocol, legacyProtocol: mcp.legacyProtocol, toolCount: mcp.toolCount },
    getRequests,
    mcpRequests: mcp.requestCount,
    writesPerformed: 0,
    walletOrTransactionSignatures: 0,
  };
  log(JSON.stringify(result, null, 2));
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await runAgentRetailReadiness();
