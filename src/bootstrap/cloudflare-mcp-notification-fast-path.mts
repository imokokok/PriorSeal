import { corsHeaders } from '../interfaces/http/cors-headers.mjs';
import { errorBody } from '../interfaces/http/response-writer.mjs';
import { handlePriorSealMcpRequest, MCP_STATELESS_PROTOCOL_VERSION } from '../interfaces/mcp/priorseal-mcp.mjs';
import { assertSafeJson } from '../shared/safe-json.mjs';

const MAX_CANDIDATE_BODY_BYTES = 8 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;

type RateLimiter = { allow: (key: string, now?: number) => boolean | Promise<boolean> };

export type McpNotificationFastPathOptions = {
  version: string;
  corsOrigins: readonly string[];
  trustProxy: boolean;
  rateLimiter: RateLimiter;
  now?: () => number;
};

/** Only modern MCP clients identify this protocol-only message in the headers. */
export function isMcpInitializedNotificationCandidate(request: Request) {
  return request.method === 'POST'
    && new URL(request.url).pathname === '/mcp'
    && request.headers.get('mcp-protocol-version') === MCP_STATELESS_PROTOCOL_VERSION
    && request.headers.get('mcp-method') === 'notifications/initialized';
}

/**
 * Handles a bounded, modern MCP initialization notification without building
 * the D1-backed application runtime. Any request that cannot be proven to be
 * protocol-only falls through to the normal HTTP handler.
 */
export async function handleMcpInitializedNotificationFastPath(
  request: Request,
  { version, corsOrigins, trustProxy, rateLimiter, now = Date.now }: McpNotificationFastPathOptions,
): Promise<Response | null> {
  if (!isMcpInitializedNotificationCandidate(request)) return null;

  const origin = request.headers.get('origin') ?? undefined;
  if (origin && !mcpOriginAllowed(origin, corsOrigins)) {
    const id = requestId(request);
    return jsonResponse(request, 403, errorBody('ORIGIN_FORBIDDEN', 'MCP browser origin is not allowed', id), origin, corsOrigins, {}, id);
  }

  // Cloudflare's HTTP adapter uses the same trusted proxy headers in production.
  // If they are absent, fall through so the normal adapter can use its socket address.
  if (!trustProxy) return null;
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  const requester = request.headers.get('cf-connecting-ip')?.trim() || forwarded;
  if (!requester) return null;

  const body = await readCandidateJson(request);
  if (!body) return null;

  const id = requestId(request);
  let allowed: boolean;
  try {
    allowed = await rateLimiter.allow(requester, now());
  } catch {
    return jsonResponse(request, 503, errorBody('RATE_LIMITER_UNAVAILABLE', 'Rate limiting is temporarily unavailable', id), origin, corsOrigins, {}, id);
  }
  if (!allowed) {
    return jsonResponse(request, 429, errorBody('RATE_LIMITED', 'Too many requests', id), origin, corsOrigins, { 'retry-after': '60' }, id);
  }

  const response = await handlePriorSealMcpRequest(body, {
    version,
    execute: async () => { throw new TypeError('Protocol-only MCP request cannot execute a tool'); },
    requestHeaders: {
      protocolVersion: request.headers.get('mcp-protocol-version') ?? undefined,
      method: request.headers.get('mcp-method') ?? undefined,
      name: request.headers.get('mcp-name') ?? undefined,
      accept: request.headers.get('accept') ?? undefined,
    },
  });
  return jsonResponse(request, response.status, response.body, origin, corsOrigins, response.headers);
}

async function readCandidateJson(request: Request): Promise<Record<string, unknown> | null> {
  const mediaType = (request.headers.get('content-type') ?? '').split(';', 1)[0].trim().toLowerCase();
  if (mediaType !== 'application/json') return null;
  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_CANDIDATE_BODY_BYTES) return null;
  if (!request.body) return null;

  const reader = request.clone().body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('MCP request body read timed out')), REQUEST_TIMEOUT_MS);
    });
    for (;;) {
      const part = await Promise.race([reader.read(), deadline]);
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_CANDIDATE_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    assertSafeJson(body);
    return isRecord(body) ? body : null;
  } catch {
    await reader.cancel().catch(() => {});
    return null;
  } finally {
    if (timeout) clearTimeout(timeout);
    reader.releaseLock();
  }
}

function jsonResponse(
  request: Request,
  status: number,
  body: unknown,
  origin: string | undefined,
  corsOrigins: readonly string[],
  extraHeaders: Record<string, string> = {},
  id = requestId(request),
) {
  const headers = new Headers({
    ...corsHeaders(origin, corsOrigins),
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    'x-request-id': id,
    ...extraHeaders,
  });
  return new Response(JSON.stringify(body), { status, headers });
}

function requestId(request: Request) {
  const supplied = request.headers.get('x-request-id');
  return supplied && /^[A-Za-z0-9._-]{1,128}$/.test(supplied) ? supplied : crypto.randomUUID();
}

function mcpOriginAllowed(origin: string, corsOrigins: readonly string[]) {
  return corsOrigins.includes(origin) || origin === 'https://priorseal.xyz' || origin === 'https://www.priorseal.xyz';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
