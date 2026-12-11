import { readFileSync } from 'node:fs';
import { assertOnlyFields, assertSafeJson } from '../../shared/safe-json.mjs';
import { chainId, evmAddress, protocolId, uintString } from '../../domain/values.mjs';
import { buildWitnessPolicy } from '../../domain/witness.mjs';
import { buildTimestampPolicy } from '../../domain/rfc3161.mjs';
import { SOLANA_MAINNET_CAIP2 } from '../../domain/solana.mjs';

// Worker policy is write-only and survives code-only deploys. Strip known retired
// HyperEVM/Hyperliquid allowlist entries from mixed legacy policies; reject a
// list made only of retired entries so removing a restriction can never widen it.
const RETIRED_POLICY_CHAIN_REFERENCES = new Set<unknown>([999, '999', 'eip155:999', 'hyperliquid:mainnet']);
const RETIRED_POLICY_ACTIONS = new Set<unknown>(['HYPERLIQUID_SPOT_IOC_ORDER']);

export function readPolicyFile(file: string | null | undefined) {
  if (!file) return null;
  return parsePolicyDocument(JSON.parse(readFileSync(file, 'utf8')));
}

export function parsePolicyDocument(policy: unknown) {
  if (policy == null) return null;
  assertSafeJson(policy);
  policy = assertOnlyFields(policy, ['policyId', 'principals', 'allowedChainIds', 'allowedActions', 'allowedAssets', 'allowedSenders', 'allowedRecipients', 'maxAmount', 'maxValiditySeconds', 'minConfirmations', 'maxToleratedReorgDepth', 'finalityRequirement', 'requireDistinctAuthorizerAndExecutor', 'witnessQuorum', 'timestampPolicy'], 'policy');
  const document = policy as Record<string, unknown>;
  const policyId = document.policyId == null ? undefined : protocolId(document.policyId, 'policy.policyId');
  const allowedChainIds = normalizePolicyList(document.allowedChainIds, 'policy.allowedChainIds', policyChainReference, RETIRED_POLICY_CHAIN_REFERENCES);
  const allowedActions = normalizePolicyList(document.allowedActions, 'policy.allowedActions', policyAction, RETIRED_POLICY_ACTIONS);
  const allowedAssets = normalizeList(document.allowedAssets, 'policy.allowedAssets', assetId);
  const allowedSenders = normalizeList(document.allowedSenders, 'policy.allowedSenders', (value) => evmAddress(value, 'policy.allowedSenders entry'));
  const allowedRecipients = normalizeList(document.allowedRecipients, 'policy.allowedRecipients', (value) => evmAddress(value, 'policy.allowedRecipients entry'));
  const maxAmount = document.maxAmount == null ? undefined : uintString(document.maxAmount, 'policy.maxAmount');
  if (document.maxValiditySeconds != null && (typeof document.maxValiditySeconds !== 'number' || !Number.isSafeInteger(document.maxValiditySeconds) || document.maxValiditySeconds < 0)) throw new TypeError('policy.maxValiditySeconds must be a non-negative safe integer');
  if (document.minConfirmations != null && (typeof document.minConfirmations !== 'number' || !Number.isSafeInteger(document.minConfirmations) || document.minConfirmations < 1 || document.minConfirmations > 10_000)) throw new TypeError('policy.minConfirmations must be an integer between 1 and 10000');
  if (document.maxToleratedReorgDepth != null && (typeof document.maxToleratedReorgDepth !== 'number' || !Number.isSafeInteger(document.maxToleratedReorgDepth) || document.maxToleratedReorgDepth < 0 || document.maxToleratedReorgDepth > 9_999)) throw new TypeError('policy.maxToleratedReorgDepth must be an integer between 0 and 9999');
  if (document.finalityRequirement != null && !['CONFIRMATIONS', 'RPC_FINALIZED'].includes(String(document.finalityRequirement))) throw new TypeError('policy.finalityRequirement must be CONFIRMATIONS or RPC_FINALIZED');
  if (document.requireDistinctAuthorizerAndExecutor != null && typeof document.requireDistinctAuthorizerAndExecutor !== 'boolean') throw new TypeError('policy.requireDistinctAuthorizerAndExecutor must be a boolean');
  const witnessQuorum = document.witnessQuorum ? buildWitnessPolicy(document.witnessQuorum) : undefined;
  const timestampPolicy = document.timestampPolicy ? buildTimestampPolicy(document.timestampPolicy) : undefined;
  let principals;
  if (document.principals !== undefined) {
    if (!Array.isArray(document.principals)) throw new TypeError('policy.principals must be an array');
    principals = document.principals.map((entry: unknown, index: number) => {
      const principal = assertOnlyFields(entry, ['id', 'type', 'account', 'authorizerType'], `policy.principals[${index}]`);
      if (principal.type !== 'user' || !['eip712', 'eip1271'].includes(String(principal.authorizerType))) throw new TypeError(`policy.principals[${index}] must identify a user principal and a supported authorizer`);
      return { id: protocolId(principal.id, `policy.principals[${index}].id`), type: 'user' as const, account: evmAddress(principal.account, `policy.principals[${index}].account`), authorizerType: principal.authorizerType as 'eip712' | 'eip1271' };
    });
    if (new Set(principals.map((principal) => principal.id)).size !== principals.length) throw new TypeError('policy.principals contains duplicate ids');
  }
  return {
    ...(policyId ? { policyId } : {}),
    ...(principals ? { principals } : {}),
    ...(allowedChainIds ? { allowedChainIds } : {}),
    ...(allowedActions ? { allowedActions } : {}),
    ...(allowedAssets ? { allowedAssets } : {}),
    ...(allowedSenders ? { allowedSenders } : {}),
    ...(allowedRecipients ? { allowedRecipients } : {}),
    ...(maxAmount != null ? { maxAmount } : {}),
    ...(document.maxValiditySeconds != null ? { maxValiditySeconds: document.maxValiditySeconds as number } : {}),
    ...(document.minConfirmations != null ? { minConfirmations: document.minConfirmations as number } : {}),
    ...(document.maxToleratedReorgDepth != null ? { maxToleratedReorgDepth: document.maxToleratedReorgDepth as number } : {}),
    ...(document.finalityRequirement != null ? { finalityRequirement: document.finalityRequirement as 'CONFIRMATIONS' | 'RPC_FINALIZED' } : {}),
    ...(document.requireDistinctAuthorizerAndExecutor != null ? { requireDistinctAuthorizerAndExecutor: document.requireDistinctAuthorizerAndExecutor as boolean } : {}),
    ...(witnessQuorum ? { witnessQuorum } : {}),
    ...(timestampPolicy ? { timestampPolicy } : {}),
  };
}

function normalizeList<T>(value: unknown, field: string, normalize: (entry: unknown) => T): T[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new TypeError(`${field} must be an array`);
  const normalized = value.map(normalize);
  const identities = normalized.map((entry) => String(entry).toLowerCase());
  if (new Set(identities).size !== identities.length) throw new TypeError(`${field} contains duplicate entries`);
  return normalized;
}

function normalizePolicyList<T>(value: unknown, field: string, normalize: (entry: unknown) => T, retired: ReadonlySet<unknown>): T[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new TypeError(`${field} must be an array`);
  const active = value.filter((entry: unknown) => !retired.has(entry));
  if (value.length > 0 && active.length === 0) throw new TypeError(`${field} contains only retired entries`);
  const normalized = active.map(normalize);
  const identities = normalized.map((entry) => String(entry).toLowerCase());
  if (new Set(identities).size !== identities.length) throw new TypeError(`${field} contains duplicate entries`);
  return normalized;
}

function assetId(value: unknown) {
  if (typeof value !== 'string' || !/^eip155:[1-9][0-9]*\/(native|erc20:0x[0-9a-fA-F]{40})$/.test(value)) throw new TypeError('policy.allowedAssets entries must be canonical EIP-155 asset identifiers');
  return value.toLowerCase();
}

function policyChainReference(value: unknown): number | string {
  if (value === SOLANA_MAINNET_CAIP2) return value;
  return chainId(value);
}

function policyAction(value: unknown) {
  const action = protocolId(value, 'policy.allowedActions entry');
  if (!['TRANSFER', 'CONTRACT_CALL', 'SOLANA_TRANSACTION'].includes(action)) throw new TypeError('policy.allowedActions entries must use a supported EVM or Solana action');
  return action;
}
