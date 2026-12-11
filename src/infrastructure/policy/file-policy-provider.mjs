// Generated from file-policy-provider.mts by npm run core:build. Do not edit directly.
import { readFileSync } from "node:fs";
import { assertOnlyFields, assertSafeJson } from "../../shared/safe-json.mjs";
import { chainId, evmAddress, protocolId, uintString } from "../../domain/values.mjs";
import { buildWitnessPolicy } from "../../domain/witness.mjs";
import { buildTimestampPolicy } from "../../domain/rfc3161.mjs";
import { SOLANA_MAINNET_CAIP2 } from "../../domain/solana.mjs";
const RETIRED_POLICY_CHAIN_REFERENCES = /* @__PURE__ */ new Set([999, "999", "eip155:999", "hyperliquid:mainnet"]);
const RETIRED_POLICY_ACTIONS = /* @__PURE__ */ new Set(["HYPERLIQUID_SPOT_IOC_ORDER"]);
function readPolicyFile(file) {
  if (!file) return null;
  return parsePolicyDocument(JSON.parse(readFileSync(file, "utf8")));
}
function parsePolicyDocument(policy) {
  if (policy == null) return null;
  assertSafeJson(policy);
  policy = assertOnlyFields(policy, ["policyId", "principals", "allowedChainIds", "allowedActions", "allowedAssets", "allowedSenders", "allowedRecipients", "maxAmount", "maxValiditySeconds", "minConfirmations", "maxToleratedReorgDepth", "finalityRequirement", "requireDistinctAuthorizerAndExecutor", "witnessQuorum", "timestampPolicy"], "policy");
  const document = policy;
  const policyId = document.policyId == null ? void 0 : protocolId(document.policyId, "policy.policyId");
  const allowedChainIds = normalizePolicyList(document.allowedChainIds, "policy.allowedChainIds", policyChainReference, RETIRED_POLICY_CHAIN_REFERENCES);
  const allowedActions = normalizePolicyList(document.allowedActions, "policy.allowedActions", policyAction, RETIRED_POLICY_ACTIONS);
  const allowedAssets = normalizeList(document.allowedAssets, "policy.allowedAssets", assetId);
  const allowedSenders = normalizeList(document.allowedSenders, "policy.allowedSenders", (value) => evmAddress(value, "policy.allowedSenders entry"));
  const allowedRecipients = normalizeList(document.allowedRecipients, "policy.allowedRecipients", (value) => evmAddress(value, "policy.allowedRecipients entry"));
  const maxAmount = document.maxAmount == null ? void 0 : uintString(document.maxAmount, "policy.maxAmount");
  if (document.maxValiditySeconds != null && (typeof document.maxValiditySeconds !== "number" || !Number.isSafeInteger(document.maxValiditySeconds) || document.maxValiditySeconds < 0)) throw new TypeError("policy.maxValiditySeconds must be a non-negative safe integer");
  if (document.minConfirmations != null && (typeof document.minConfirmations !== "number" || !Number.isSafeInteger(document.minConfirmations) || document.minConfirmations < 1 || document.minConfirmations > 1e4)) throw new TypeError("policy.minConfirmations must be an integer between 1 and 10000");
  if (document.maxToleratedReorgDepth != null && (typeof document.maxToleratedReorgDepth !== "number" || !Number.isSafeInteger(document.maxToleratedReorgDepth) || document.maxToleratedReorgDepth < 0 || document.maxToleratedReorgDepth > 9999)) throw new TypeError("policy.maxToleratedReorgDepth must be an integer between 0 and 9999");
  if (document.finalityRequirement != null && !["CONFIRMATIONS", "RPC_FINALIZED"].includes(String(document.finalityRequirement))) throw new TypeError("policy.finalityRequirement must be CONFIRMATIONS or RPC_FINALIZED");
  if (document.requireDistinctAuthorizerAndExecutor != null && typeof document.requireDistinctAuthorizerAndExecutor !== "boolean") throw new TypeError("policy.requireDistinctAuthorizerAndExecutor must be a boolean");
  const witnessQuorum = document.witnessQuorum ? buildWitnessPolicy(document.witnessQuorum) : void 0;
  const timestampPolicy = document.timestampPolicy ? buildTimestampPolicy(document.timestampPolicy) : void 0;
  let principals;
  if (document.principals !== void 0) {
    if (!Array.isArray(document.principals)) throw new TypeError("policy.principals must be an array");
    principals = document.principals.map((entry, index) => {
      const principal = assertOnlyFields(entry, ["id", "type", "account", "authorizerType"], `policy.principals[${index}]`);
      if (principal.type !== "user" || !["eip712", "eip1271"].includes(String(principal.authorizerType))) throw new TypeError(`policy.principals[${index}] must identify a user principal and a supported authorizer`);
      return { id: protocolId(principal.id, `policy.principals[${index}].id`), type: "user", account: evmAddress(principal.account, `policy.principals[${index}].account`), authorizerType: principal.authorizerType };
    });
    if (new Set(principals.map((principal) => principal.id)).size !== principals.length) throw new TypeError("policy.principals contains duplicate ids");
  }
  return {
    ...policyId ? { policyId } : {},
    ...principals ? { principals } : {},
    ...allowedChainIds ? { allowedChainIds } : {},
    ...allowedActions ? { allowedActions } : {},
    ...allowedAssets ? { allowedAssets } : {},
    ...allowedSenders ? { allowedSenders } : {},
    ...allowedRecipients ? { allowedRecipients } : {},
    ...maxAmount != null ? { maxAmount } : {},
    ...document.maxValiditySeconds != null ? { maxValiditySeconds: document.maxValiditySeconds } : {},
    ...document.minConfirmations != null ? { minConfirmations: document.minConfirmations } : {},
    ...document.maxToleratedReorgDepth != null ? { maxToleratedReorgDepth: document.maxToleratedReorgDepth } : {},
    ...document.finalityRequirement != null ? { finalityRequirement: document.finalityRequirement } : {},
    ...document.requireDistinctAuthorizerAndExecutor != null ? { requireDistinctAuthorizerAndExecutor: document.requireDistinctAuthorizerAndExecutor } : {},
    ...witnessQuorum ? { witnessQuorum } : {},
    ...timestampPolicy ? { timestampPolicy } : {}
  };
}
function normalizeList(value, field, normalize) {
  if (value === void 0) return void 0;
  if (!Array.isArray(value)) throw new TypeError(`${field} must be an array`);
  const normalized = value.map(normalize);
  const identities = normalized.map((entry) => String(entry).toLowerCase());
  if (new Set(identities).size !== identities.length) throw new TypeError(`${field} contains duplicate entries`);
  return normalized;
}
function normalizePolicyList(value, field, normalize, retired) {
  if (value === void 0) return void 0;
  if (!Array.isArray(value)) throw new TypeError(`${field} must be an array`);
  const active = value.filter((entry) => !retired.has(entry));
  if (value.length > 0 && active.length === 0) throw new TypeError(`${field} contains only retired entries`);
  const normalized = active.map(normalize);
  const identities = normalized.map((entry) => String(entry).toLowerCase());
  if (new Set(identities).size !== identities.length) throw new TypeError(`${field} contains duplicate entries`);
  return normalized;
}
function assetId(value) {
  if (typeof value !== "string" || !/^eip155:[1-9][0-9]*\/(native|erc20:0x[0-9a-fA-F]{40})$/.test(value)) throw new TypeError("policy.allowedAssets entries must be canonical EIP-155 asset identifiers");
  return value.toLowerCase();
}
function policyChainReference(value) {
  if (value === SOLANA_MAINNET_CAIP2) return value;
  return chainId(value);
}
function policyAction(value) {
  const action = protocolId(value, "policy.allowedActions entry");
  if (!["TRANSFER", "CONTRACT_CALL", "SOLANA_TRANSACTION"].includes(action)) throw new TypeError("policy.allowedActions entries must use a supported EVM or Solana action");
  return action;
}
export {
  parsePolicyDocument,
  readPolicyFile
};
