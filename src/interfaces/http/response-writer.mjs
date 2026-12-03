// Generated from response-writer.mts by npm run core:build. Do not edit directly.
function sendJson(res, status, body, requestId, headers = {}) {
  if (res.writableEnded || res.destroyed) return;
  const responseBody = compactX402ChallengeBody(status, body, headers);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "DENY", "x-request-id": requestId, ...headers });
  res.end(JSON.stringify(responseBody));
}
function compactX402ChallengeBody(status, body, headers) {
  if (status !== 402 || !isRecord(body) || body.x402Version !== 2 || typeof body.error !== "string") return body;
  const hasPaymentRequiredHeader = Object.entries(headers).some(([name, value]) => name.toLowerCase() === "payment-required" && typeof value === "string" && value.length > 0);
  return hasPaymentRequiredHeader ? { x402Version: 2, error: body.error } : body;
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function errorBody(code, message, requestId, details) {
  return { error: { code, message, ...details && Object.keys(details).length ? { details } : {}, requestId } };
}
export {
  errorBody,
  sendJson
};
