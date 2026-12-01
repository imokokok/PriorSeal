// Generated from http-metadata.mts by npm run core:build. Do not edit directly.
const SUPPORTED_PROTOCOLS = Object.freeze([
  "priorseal.intent.v1",
  "priorseal.intent.v2",
  "priorseal.execution-profile.exact-call.v1",
  "priorseal.execution-profile.erc4337-user-operation.v1",
  "priorseal.execution-profile.solana-transaction.v2",
  "priorseal.context-commitment.v1",
  "priorseal.authorization.v1",
  "priorseal.authorization.v2",
  "priorseal.rfc3161-evidence.v1",
  "priorseal.witness-attestation.v1",
  "priorseal.execution-receipt.v1",
  "priorseal.execution-receipt.v2",
  "priorseal.execution-receipt.v3",
  "priorseal.temporal-evidence.v1",
  "priorseal.compliance-assessment.v1",
  "priorseal.x402-payment-evidence.v1",
  "priorseal.verification-bundle.v1",
  "priorseal.evidence.v1",
  "priorseal.evidence-profile.v1",
  "priorseal.fresh-evidence-check.v1",
  "priorseal.integration-readiness.v1"
]);
function versionPayload(version, requestId) {
  return { service: "priorseal", version, protocol: SUPPORTED_PROTOCOLS, requestId };
}
export {
  versionPayload
};
