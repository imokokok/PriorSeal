// Generated from cors-headers.mts by npm run core:build. Do not edit directly.
const CORS_ALLOWED_HEADERS = "content-type,idempotency-key,x-request-id,authorization,payment-signature,x-priorseal-agent-key,x-priorseal-operator-key,x-priorseal-entry-source";
const CORS_ALLOWED_METHODS = "GET,POST,OPTIONS";
const CORS_EXPOSED_HEADERS = "payment-required,payment-response,x-priorseal-usage-id";
function corsHeaders(origin, allowedOrigins) {
  if (!origin || !allowedOrigins.includes(origin)) return {};
  return {
    "access-control-allow-origin": origin,
    vary: "Origin",
    "access-control-allow-headers": CORS_ALLOWED_HEADERS,
    "access-control-allow-methods": CORS_ALLOWED_METHODS,
    "access-control-expose-headers": CORS_EXPOSED_HEADERS
  };
}
export {
  corsHeaders
};
