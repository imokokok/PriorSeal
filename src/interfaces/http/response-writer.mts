import type { OutgoingHttpHeaders, ServerResponse } from 'node:http';

export function sendJson(res: ServerResponse, status: number, body: unknown, requestId: string, headers: OutgoingHttpHeaders = {}) {
  if (res.writableEnded || res.destroyed) return;
  const responseBody = compactX402ChallengeBody(status, body, headers);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'x-request-id': requestId, ...headers });
  res.end(JSON.stringify(responseBody));
}

/** x402 v2 carries its complete challenge in PAYMENT-REQUIRED; do not duplicate it in the 402 body. */
function compactX402ChallengeBody(status: number, body: unknown, headers: OutgoingHttpHeaders) {
  if (status !== 402 || !isRecord(body) || body.x402Version !== 2 || typeof body.error !== 'string') return body;
  const hasPaymentRequiredHeader = Object.entries(headers).some(([name, value]) => name.toLowerCase() === 'payment-required' && typeof value === 'string' && value.length > 0);
  return hasPaymentRequiredHeader ? { x402Version: 2, error: body.error } : body;
}

function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }

export function errorBody(code: string, message: string, requestId: string, details?: Record<string, unknown>) { return { error: { code, message, ...(details && Object.keys(details).length ? { details } : {}), requestId } }; }
