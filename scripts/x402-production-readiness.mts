/**
 * Performs a no-payment verification of an already configured production x402
 * route. It deliberately issues only GET requests without PAYMENT-SIGNATURE:
 * facilitator capability discovery, public capabilities, and an HTTP 402
 * quote. It cannot authorize, settle, or broadcast a payment.
 */
import { loadRuntimeConfig } from '../src/bootstrap/runtime-config.mjs';
import { createX402PaymentService, matchX402Route, type X402Route } from '../src/infrastructure/payments/x402-exact-evm.mjs';
import { pathToFileURL } from 'node:url';

const MAX_RESPONSE_BYTES = 64 * 1024;
const TIMEOUT_MS = 15_000;

export async function runX402ProductionReadiness(environment: NodeJS.ProcessEnv = process.env, log: (message: string) => void = console.log) {
  if (environment.PRIORSEAL_ENVIRONMENT !== 'production') throw new TypeError('Set PRIORSEAL_ENVIRONMENT=production before running the x402 production readiness check');
  const config = loadRuntimeConfig(environment);
  if (!config.x402 || !config.x402.networksExplicitlyConfigured || !config.x402.networks.length) throw new TypeError('Production x402 readiness requires an explicitly configured payment allowlist');
  if (config.x402.testnetNetworksEnabled || config.x402.networks.some(network => network === 'eip155:84532')) throw new TypeError('Production x402 readiness rejects testnet payment rails');

  const x402 = config.x402;
  const paymentService = createX402PaymentService(x402);
  const probes: { route: X402Route; probeUrl: string; probeResourceUrl: string; localChallenge: { response: Record<string, unknown> } }[] = [];
  for (const route of x402.routes) {
    const probeUrl = new URL(route.path.replace(/:[A-Za-z][A-Za-z0-9_]*/g, 'x402-production-probe'), x402.resourceOrigin);
    if (route.operationParam && route.discoveryOperation) probeUrl.searchParams.set(route.operationParam, route.discoveryOperation);
    const resolvedRoute = matchX402Route(x402, route.method, probeUrl.pathname, `${probeUrl.pathname}${probeUrl.search}`);
    if (!resolvedRoute) throw new TypeError('Configured production x402 discovery operation cannot be resolved');
    const probeResourceUrl = new URL(probeUrl.pathname, x402.resourceOrigin).toString();
    const localChallenge = await paymentService.prepare(resolvedRoute, probeResourceUrl, undefined, AbortSignal.timeout(TIMEOUT_MS));
    if (localChallenge.kind !== 'required') throw new TypeError('Local production x402 probe did not produce a payment challenge');
    assertBazaarDiscovery(localChallenge.response, resolvedRoute, probeResourceUrl);
    probes.push({ route: resolvedRoute, probeUrl: probeUrl.toString(), probeResourceUrl, localChallenge });
  }

  const capabilities = await readJson(new URL('/v1/capabilities', x402.resourceOrigin).toString());
  const payments = nested(capabilities.body, ['payments', 'x402']);
  if (!payments || payments.configured !== true) throw new TypeError('Production API does not report x402 as configured');
  assertExactNetworks(networksFromCapabilities(payments), x402.networks, 'production API capabilities');
  assertRoutes(payments.routes, x402.routes);

  for (const probe of probes) {
    const remoteChallenge = await readJson(probe.probeUrl, { expectStatus: 402 });
    if (remoteChallenge.headers.has('payment-response')) throw new TypeError('Unpaid production x402 probe unexpectedly returned PAYMENT-RESPONSE');
    const encodedHeader = remoteChallenge.headers.get('payment-required');
    if (!encodedHeader) throw new TypeError('Production x402 payment challenge is missing PAYMENT-REQUIRED');
    const headerChallenge = decodeBase64Json(encodedHeader, 'PAYMENT-REQUIRED');
    assertEquivalentChallenges(probe.localChallenge.response, headerChallenge, probe.route, probe.probeResourceUrl);
    assertCompactChallengeBody(remoteChallenge.body, headerChallenge);
  }

  log(JSON.stringify({
    ready: true,
    environment: config.environment,
    resourceOrigin: new URL(x402.resourceOrigin).origin,
    routes: x402.routes.map(route => route.path),
    networks: [...x402.networks].sort(),
    checks: ['facilitator-supported', 'production-capabilities', 'production-402-challenge', 'payment-required-header-match', 'bazaar-discovery-metadata'],
    settlementAttempted: false,
  }));
}

async function readJson(url: string, { expectStatus = 200 }: { expectStatus?: number } = {}) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (response.status !== expectStatus) throw new TypeError(`Production x402 readiness probe received HTTP ${response.status}, expected ${expectStatus}`);
  const text = await readLimitedText(response);
  let body: unknown;
  try { body = JSON.parse(text) as unknown; } catch { throw new TypeError('Production x402 readiness probe returned invalid JSON'); }
  if (!isRecord(body)) throw new TypeError('Production x402 readiness probe returned a non-object JSON body');
  return { body, headers: response.headers };
}

async function readLimitedText(response: Response) {
  const length = response.headers.get('content-length');
  if (length && /^\d+$/.test(length) && Number(length) > MAX_RESPONSE_BYTES) throw new TypeError('Production x402 readiness response exceeds the size limit');
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) { await reader.cancel(); throw new TypeError('Production x402 readiness response exceeds the size limit'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function assertEquivalentChallenges(expected: Record<string, unknown>, actual: Record<string, unknown>, route: X402Route, resourceUrl: string) {
  if (expected.x402Version !== 2 || actual.x402Version !== 2 || expected.error !== 'Payment required' || actual.error !== 'Payment required') throw new TypeError('Production x402 challenge has an unexpected envelope');
  const expectedResource = requireRecord(expected.resource, 'Local payment resource is invalid');
  const actualResource = requireRecord(actual.resource, 'Production payment resource is invalid');
  if (expectedResource.url !== resourceUrl || actualResource.url !== resourceUrl || JSON.stringify(expectedResource) !== JSON.stringify(actualResource)) throw new TypeError('Production x402 challenge resource differs from the configured route');
  assertBazaarDiscovery(expected, route, resourceUrl);
  assertBazaarDiscovery(actual, route, resourceUrl);
  const expectedAccepts = normalizedRequirements(expected.accepts);
  const actualAccepts = normalizedRequirements(actual.accepts);
  if (JSON.stringify(expectedAccepts) !== JSON.stringify(actualAccepts)) throw new TypeError('Production x402 challenge requirements differ from the configured facilitator quote');
}

function assertCompactChallengeBody(body: Record<string, unknown>, challenge: Record<string, unknown>) {
  if (body.x402Version !== 2 || body.error !== challenge.error || Object.keys(body).length !== 2 || !Object.hasOwn(body, 'x402Version') || !Object.hasOwn(body, 'error')) {
    throw new TypeError('Production x402 response body duplicates or conflicts with the PAYMENT-REQUIRED challenge');
  }
}

function assertBazaarDiscovery(challenge: Record<string, unknown>, route: X402Route, resourceUrl: string) {
  const resource = requireRecord(challenge.resource, 'x402 Bazaar challenge resource is invalid');
  const resourceOrigin = new URL(resourceUrl).origin;
  if (resource.serviceName !== 'PriorSeal Verified Action' || JSON.stringify(resource.tags) !== JSON.stringify(['agent-safety', 'authorization', 'execution', 'verification', 'x402']) || resource.iconUrl !== new URL('/priorseal-mark.svg', resourceOrigin).toString()) throw new TypeError('x402 Bazaar service metadata is invalid');
  const extensions = requireRecord(challenge.extensions, 'x402 Bazaar challenge has no extensions');
  const bazaar = requireRecord(extensions.bazaar, 'x402 Bazaar challenge has no Bazaar extension');
  const info = requireRecord(bazaar.info, 'x402 Bazaar challenge has invalid discovery info');
  const input = requireRecord(info.input, 'x402 Bazaar challenge has invalid input metadata');
  const output = requireRecord(info.output, 'x402 Bazaar challenge has invalid output metadata');
  const schema = requireRecord(bazaar.schema, 'x402 Bazaar challenge has invalid schema metadata');
  const pathParams = routePathParams(route.path, resourceUrl);
  if (input.type !== 'http' || input.method !== route.method || JSON.stringify(input.pathParams ?? {}) !== JSON.stringify(pathParams)) throw new TypeError('x402 Bazaar challenge input metadata differs from the configured route');
  if (route.operationParam && (!isRecord(input.queryParams) || input.queryParams[route.operationParam] !== route.operation)) throw new TypeError('x402 Bazaar challenge does not identify the selected Verified Action operation');
  if (output.type !== 'json' || output.format !== outputFormat(route.path) || !isRecord(output.example)) throw new TypeError('x402 Bazaar challenge output metadata differs from the configured route');
  if (Object.keys(pathParams).length && bazaar.routeTemplate !== route.path) throw new TypeError('x402 Bazaar challenge route template differs from the configured route');
  if (!Object.keys(pathParams).length && bazaar.routeTemplate !== undefined) throw new TypeError('x402 Bazaar challenge unexpectedly declares a route template');
  if (schema.$schema !== 'https://json-schema.org/draft/2020-12/schema' || schema.type !== 'object' || !isRecord(schema.properties) || !Array.isArray(schema.required) || !schema.required.includes('input')) throw new TypeError('x402 Bazaar challenge schema is invalid');
  const inputSchema = requireRecord(schema.properties.input, 'x402 Bazaar challenge input schema is invalid');
  if (!Array.isArray(inputSchema.required) || !inputSchema.required.includes('type') || !inputSchema.required.includes('method') || Object.keys(pathParams).length && !inputSchema.required.includes('pathParams')) throw new TypeError('x402 Bazaar challenge input schema does not validate its declared input');
  if (route.operationParam && !inputSchema.required.includes('queryParams')) throw new TypeError('x402 Bazaar challenge schema does not declare Verified Action operation inputs');
}

function routePathParams(routePath: string, resourceUrl: string) {
  const template = routePath.replace(/\/+$/, '').split('/');
  const actual = new URL(resourceUrl).pathname.replace(/\/+$/, '').split('/');
  const result: Record<string, string> = {};
  for (let index = 0; index < template.length; index += 1) if (template[index].startsWith(':') && actual[index]) result[template[index].slice(1)] = decodeURIComponent(actual[index]);
  return result;
}

function outputFormat(path: string) {
  return path === '/v1/verified-action' ? 'priorseal.verified-action.v1' : 'application/json';
}

function normalizedRequirements(value: unknown) {
  if (!Array.isArray(value) || !value.length) throw new TypeError('x402 payment challenge has no accepted requirements');
  return value.map((entry) => {
    const requirement = requireRecord(entry, 'x402 payment challenge contains an invalid requirement');
    if (requirement.scheme !== 'exact' || typeof requirement.network !== 'string' || typeof requirement.amount !== 'string' || !/^\d+$/.test(requirement.amount) || typeof requirement.asset !== 'string' || typeof requirement.payTo !== 'string' || !Number.isSafeInteger(requirement.maxTimeoutSeconds) || !isRecord(requirement.extra) || !Object.values(requirement.extra).every(item => typeof item === 'string')) throw new TypeError('x402 payment challenge contains an invalid requirement');
    return { scheme: requirement.scheme, network: requirement.network, amount: requirement.amount, asset: requirement.asset, payTo: requirement.payTo, maxTimeoutSeconds: requirement.maxTimeoutSeconds, extra: Object.fromEntries(Object.entries(requirement.extra).sort(([left], [right]) => left.localeCompare(right))) };
  }).sort((left, right) => left.network.localeCompare(right.network));
}

function networksFromCapabilities(value: Record<string, unknown>) {
  const networks = value.networks;
  if (!Array.isArray(networks)) throw new TypeError('Production API x402 capabilities have no network list');
  return networks.map((entry) => {
    const network = requireRecord(entry, 'Production API x402 capabilities contain an invalid network');
    if (typeof network.network !== 'string') throw new TypeError('Production API x402 capabilities contain an invalid network');
    return network.network;
  });
}

function assertExactNetworks(actual: string[], expected: string[], source: string) {
  const normalizedActual = [...actual].sort();
  const normalizedExpected = [...expected].sort();
  if (new Set(normalizedActual).size !== normalizedActual.length || normalizedActual.length !== normalizedExpected.length || normalizedActual.some((network, index) => network !== normalizedExpected[index])) throw new TypeError(`${source} does not exactly match the configured x402 allowlist`);
}

function assertRoutes(value: unknown, expected: X402Route[]) {
  if (!Array.isArray(value) || value.length !== expected.length) throw new TypeError('Production API x402 capabilities have an unexpected paid-route schedule');
  for (let index = 0; index < expected.length; index += 1) {
    const route = requireRecord(value[index], 'Production API x402 capabilities contain an invalid paid route');
    const configured = expected[index];
    if (route.method !== configured.method || route.path !== configured.path || route.description !== configured.description || route.price !== configured.price || route.operationParam !== configured.operationParam || JSON.stringify(route.pricesByOperation ?? {}) !== JSON.stringify(configured.pricesByOperation ?? {})) throw new TypeError('Production API x402 capabilities paid-route schedule differs from configuration');
  }
}

function decodeBase64Json(header: string, name: string) {
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(header, 'base64').toString('utf8')) as unknown; }
  catch { throw new TypeError(`${name} header is not base64 JSON`); }
  return requireRecord(parsed, `${name} header is not a JSON object`);
}

function nested(value: Record<string, unknown>, path: string[]) {
  let current: unknown = value;
  for (const key of path) {
    if (!isRecord(current)) return null;
    current = current[key];
  }
  return isRecord(current) ? current : null;
}

function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function requireRecord(value: unknown, message: string): Record<string, unknown> { if (!isRecord(value)) throw new TypeError(message); return value; }

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await runX402ProductionReadiness();
