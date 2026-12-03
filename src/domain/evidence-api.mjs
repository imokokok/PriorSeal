// Generated from evidence-api.mts by npm run core:build. Do not edit directly.
import { hashJson } from "./hashing.mjs";
import { SOLANA_MAINNET_CAIP2 } from "./solana.mjs";
import { HYPERLIQUID_MAINNET_CHAIN_REF, HYPERLIQUID_TESTNET_CHAIN_REF, HYPERLIQUID_PERP_IOC_ACTION, HYPERLIQUID_OUTCOME_IOC_ACTION } from "./hyperliquid.mjs";
import { VERIFICATION_BUNDLE_SCHEMA } from "./verification-bundle.mjs";
const EVIDENCE_API_SCHEMA = "priorseal.evidence.v1";
const EVIDENCE_PROFILE_SCHEMA = "priorseal.evidence-profile.v1";
function buildEvidenceEnvelope(bundleValue) {
  const bundle = evidenceBundle(bundleValue);
  const receipt = bundle.receipt;
  const execution = record(receipt.execution);
  const authorizationEvidence = record(receipt.authorizationEvidence);
  const authorization = record(authorizationEvidence?.authorization);
  const profile = evidenceProfileForExecution(execution);
  const receiptId = stringOrNull(receipt.receiptId);
  const subject = {
    receiptId,
    authorizationId: stringOrNull(authorization?.authorizationId),
    executionHash: stringOrNull(receipt.executionHash),
    txHash: stringOrNull(execution?.txHash)
  };
  const unsigned = {
    schema: EVIDENCE_API_SCHEMA,
    evidenceId: `pse_${hashJson({ receiptId, bundleHash: bundle.bundleHash }).slice(0, 32)}`,
    kind: authorization ? "AUTHORIZATION_BOUND_EXECUTION" : "EXECUTION",
    subject,
    profile,
    claims: {
      authorizationBinding: authorization ? { status: "ASSERTED_BY_RECEIPT", authorizationHash: stringOrNull(receipt.authorizationHash) } : { status: "NOT_INCLUDED_IN_RECEIPT", authorizationHash: null },
      execution: {
        status: stringOrNull(receipt.executionStatus) ?? stringOrNull(execution?.status),
        finalityState: stringOrNull(execution?.finalityState),
        confirmations: safeIntegerOrNull(execution?.confirmations),
        observationSource: stringOrNull(execution?.observationSource)
      },
      receiptSignature: {
        status: typeof receipt.signature === "string" && receipt.signature.length > 0 ? "PRESENT_NOT_VERIFIED" : "MISSING",
        issuer: stringOrNull(receipt.issuer),
        keyId: stringOrNull(receipt.keyId)
      }
    },
    verification: {
      method: "verification_bundle",
      bundleHash: bundle.bundleHash,
      trust: "PIN_ISSUER_KEY_OUT_OF_BAND",
      required: "VERIFY_LOCALLY_WITH_INDEPENDENT_ISSUER_KEY_TRUST"
    },
    bundle
  };
  return { ...unsigned, evidenceHash: hashJson(unsigned) };
}
function evidenceProfilesForChains(chainIds, nonEvmNetworks = []) {
  const evmAndSolana = [...new Set(chainIds.map(Number).filter(Number.isSafeInteger))].sort((left, right) => left - right).map((chainId) => evidenceProfileForChain(chainId, chainId === 0 ? SOLANA_MAINNET_CAIP2 : `eip155:${chainId}`));
  const nonEvm = [...new Set(nonEvmNetworks)].map((network) => evidenceProfileForChain(0, network));
  return [...evmAndSolana, ...nonEvm.filter((profile) => profile.id !== "priorseal.evidence-profile.unsupported.v1")];
}
function evidenceProfileForExecution(execution) {
  const chainId = safeIntegerOrNull(execution?.chainId);
  return evidenceProfileForChain(chainId, stringOrNull(execution?.chainRef) ?? (chainId != null && chainId > 0 ? `eip155:${chainId}` : null), stringOrNull(execution?.action));
}
function evidenceProfileForChain(chainId, chainRef, action) {
  const common = {
    schema: EVIDENCE_PROFILE_SCHEMA,
    capabilities: ["authorization_binding", "execution_observation", "finality_metadata", "signed_receipt", "portable_verification_bundle"],
    limitations: ["PriorSeal does not submit transactions or custody keys.", "Signature validity is not asserted by this envelope; verify the embedded bundle locally with independent issuer-key trust."]
  };
  if (chainId === 0 && chainRef === SOLANA_MAINNET_CAIP2) {
    return { ...common, id: "priorseal.evidence-profile.solana-transaction.v1", family: "svm", network: SOLANA_MAINNET_CAIP2, chainId };
  }
  if (chainId === 0 && (chainRef === HYPERLIQUID_MAINNET_CHAIN_REF || chainRef === HYPERLIQUID_TESTNET_CHAIN_REF)) {
    const outcome = action === HYPERLIQUID_OUTCOME_IOC_ACTION || action == null && chainRef === HYPERLIQUID_TESTNET_CHAIN_REF;
    const perp = action === HYPERLIQUID_PERP_IOC_ACTION;
    return {
      ...common,
      id: outcome ? "priorseal.evidence-profile.hyperliquid-outcome-ioc.v1" : perp ? "priorseal.evidence-profile.hyperliquid-perp-ioc.v1" : "priorseal.evidence-profile.hyperliquid-spot-ioc.v1",
      family: "hypercore",
      network: chainRef,
      chainId,
      capabilities: [...common.capabilities, "cloid_order_status", "fill_aggregation"],
      limitations: [...common.limitations, "The execution reference is a Hyperliquid client order id (cloid), not an EVM transaction hash.", ...outcome ? ["HIP-4 observations bind to the selected mainnet or testnet network but do not verify event semantics or settlement."] : perp ? ["HIP-3 oracle and contract semantics require DEX-specific review."] : ["Only HyperCore spot IOC limit orders are profile-bound."]]
    };
  }
  if (chainId != null && chainId > 0) {
    return { ...common, id: "priorseal.evidence-profile.evm.v1", family: "evm", network: chainRef ?? `eip155:${chainId}`, chainId };
  }
  return {
    schema: EVIDENCE_PROFILE_SCHEMA,
    id: "priorseal.evidence-profile.unsupported.v1",
    family: "unsupported",
    network: chainRef,
    chainId,
    capabilities: [],
    limitations: ["No chain-specific evidence profile is available for this execution.", "Verify the embedded receipt and bundle before relying on any claim."]
  };
}
function evidenceBundle(value) {
  const candidate = record(value);
  if (!candidate || candidate.schema !== VERIFICATION_BUNDLE_SCHEMA || !record(candidate.receipt) || typeof candidate.bundleHash !== "string" || !/^[0-9a-f]{64}$/.test(candidate.bundleHash)) {
    throw new TypeError("bundle must be a PriorSeal verification bundle");
  }
  return candidate;
}
function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}
function stringOrNull(value) {
  return typeof value === "string" ? value : null;
}
function safeIntegerOrNull(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}
export {
  EVIDENCE_API_SCHEMA,
  EVIDENCE_PROFILE_SCHEMA,
  buildEvidenceEnvelope,
  evidenceProfileForExecution,
  evidenceProfilesForChains
};
