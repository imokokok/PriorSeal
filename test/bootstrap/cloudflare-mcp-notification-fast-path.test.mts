import test from 'node:test';
import assert from 'node:assert/strict';
import {
  handleMcpInitializedNotificationFastPath,
  isMcpInitializedNotificationCandidate,
} from '../../src/bootstrap/cloudflare-mcp-notification-fast-path.mjs';
import { MCP_STATELESS_PROTOCOL_VERSION } from '../../src/interfaces/mcp/priorseal-mcp.mjs';

const corsOrigins = ['https://priorseal.xyz'];
const requestBody = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' });

function request({
  body = requestBody,
  headers = {},
  method = 'POST',
  url = 'https://priorseal.xyz/mcp',
}: {
  body?: string;
  headers?: Record<string, string>;
  method?: string;
  url?: string;
} = {}) {
  return new Request(url, {
    method,
    headers: {
      'content-type': 'application/json',
      'content-length': String(new TextEncoder().encode(body).byteLength),
      'mcp-protocol-version': MCP_STATELESS_PROTOCOL_VERSION,
      'mcp-method': 'notifications/initialized',
      accept: 'application/json, text/event-stream',
      'cf-connecting-ip': '203.0.113.8',
      'x-request-id': 'request-test-1',
      ...headers,
    },
    body,
  });
}

function options(overrides: Record<string, unknown> = {}) {
  const keys: string[] = [];
  return {
    keys,
    value: {
      version: 'worker-test',
      corsOrigins,
      trustProxy: true,
      rateLimiter: { async allow(key: string) { keys.push(key); return true; } },
      now: () => 1_000,
      ...overrides,
    },
  };
}

test('modern initialized notifications bypass app runtime and retain MCP response headers', async () => {
  const configured = options();
  const req = request();
  assert.equal(isMcpInitializedNotificationCandidate(req), true);
  const response = await handleMcpInitializedNotificationFastPath(req, configured.value);
  assert.equal(response?.status, 202);
  assert.deepEqual(await response?.json(), {});
  assert.equal(response?.headers.get('mcp-protocol-version'), MCP_STATELESS_PROTOCOL_VERSION);
  assert.equal(response?.headers.get('x-request-id'), 'request-test-1');
  assert.equal(response?.headers.get('cache-control'), 'no-store');
  assert.deepEqual(configured.keys, ['203.0.113.8']);
});

test('legacy or non-notification MCP requests fall through without consuming the limiter', async () => {
  const configured = options();
  const legacy = request({ headers: { 'mcp-protocol-version': '2025-11-25', 'mcp-method': '' } });
  assert.equal(isMcpInitializedNotificationCandidate(legacy), false);
  assert.equal(await handleMcpInitializedNotificationFastPath(legacy, configured.value), null);
  assert.equal(await handleMcpInitializedNotificationFastPath(request({ headers: { 'mcp-method': 'tools/call' } }), configured.value), null);
  assert.equal(configured.keys.length, 0);
});

test('disallowed MCP origins are rejected before rate limiting', async () => {
  const configured = options();
  const response = await handleMcpInitializedNotificationFastPath(
    request({ headers: { origin: 'https://example.invalid' } }),
    configured.value,
  );
  assert.equal(response?.status, 403);
  assert.equal((await response?.json() as { error: { code: string } }).error.code, 'ORIGIN_FORBIDDEN');
  assert.equal(configured.keys.length, 0);
});

test('untrusted proxy settings fall through to the existing HTTP adapter', async () => {
  const configured = options({ trustProxy: false });
  assert.equal(await handleMcpInitializedNotificationFastPath(request(), configured.value), null);
  assert.equal(configured.keys.length, 0);
});

test('rate-limited and unavailable bindings preserve the standard error responses', async () => {
  const denied = await handleMcpInitializedNotificationFastPath(
    request(), options({ rateLimiter: { async allow() { return false; } } }).value,
  );
  assert.equal(denied?.status, 429);
  assert.equal(denied?.headers.get('retry-after'), '60');
  assert.equal((await denied?.json() as { error: { code: string } }).error.code, 'RATE_LIMITED');

  const unavailable = await handleMcpInitializedNotificationFastPath(
    request(), options({ rateLimiter: { async allow() { throw new Error('binding failed'); } } }).value,
  );
  assert.equal(unavailable?.status, 503);
  assert.equal((await unavailable?.json() as { error: { code: string } }).error.code, 'RATE_LIMITER_UNAVAILABLE');
});

test('oversized or malformed bodies fall through without consuming the limiter', async () => {
  const configured = options();
  const oversized = request({ body: ' '.repeat(9 * 1024) });
  const malformed = request({ body: '{' });
  assert.equal(await handleMcpInitializedNotificationFastPath(oversized, configured.value), null);
  assert.equal(await handleMcpInitializedNotificationFastPath(malformed, configured.value), null);
  assert.equal(configured.keys.length, 0);
});

test('modern header and JSON method mismatches return the MCP protocol error without tool execution', async () => {
  const configured = options();
  const response = await handleMcpInitializedNotificationFastPath(
    request({ body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'x', arguments: {} } }) }),
    configured.value,
  );
  assert.equal(response?.status, 200);
  assert.equal((await response?.json() as { error: { code: number } }).error.code, -32600);
  assert.equal(configured.keys.length, 1);
});
