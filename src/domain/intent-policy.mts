export const POLICY_CODES = Object.freeze({
  CHAIN_NOT_ALLOWED: 'POLICY_CHAIN_NOT_ALLOWED',
  ACTION_NOT_ALLOWED: 'POLICY_ACTION_NOT_ALLOWED',
  ASSET_NOT_ALLOWED: 'POLICY_ASSET_NOT_ALLOWED',
  SENDER_NOT_ALLOWED: 'POLICY_SENDER_NOT_ALLOWED',
  RECIPIENT_NOT_ALLOWED: 'POLICY_RECIPIENT_NOT_ALLOWED',
  AMOUNT_EXCEEDED: 'POLICY_AMOUNT_EXCEEDED',
  EXPIRY_TOO_FAR: 'POLICY_EXPIRY_TOO_FAR',
  PRINCIPAL_NOT_ALLOWED: 'POLICY_PRINCIPAL_NOT_ALLOWED',
  AUTHORIZER_EXECUTOR_NOT_DISTINCT: 'POLICY_AUTHORIZER_EXECUTOR_NOT_DISTINCT',
  MIN_CONFIRMATIONS_REQUIRED: 'POLICY_MIN_CONFIRMATIONS_REQUIRED',
  FINALIZED_BLOCK_REQUIRED: 'POLICY_FINALIZED_BLOCK_REQUIRED',
  REORG_BUFFER_REQUIRED: 'POLICY_REORG_BUFFER_REQUIRED',
  INVALID_POLICY: 'POLICY_INVALID',
  EXACT_CALL_SEMANTICS_UNSUPPORTED: 'POLICY_EXACT_CALL_SEMANTICS_UNSUPPORTED',
  EXECUTION_CHAIN_UNSUPPORTED: 'POLICY_EXECUTION_CHAIN_UNSUPPORTED',
} as const);

export type PolicyCode = (typeof POLICY_CODES)[keyof typeof POLICY_CODES];

type IntentForPolicy = {
  chainId: number | string;
  chainRef?: string | null;
  action: string;
  asset: string;
  amount: string;
  sender: string;
  recipient: string;
  validUntil: number;
  constraints?: { minConfirmations?: unknown; maxGasUsed?: unknown; maxToleratedReorgDepth?: unknown; finalityRequirement?: unknown } | null;
  executionProfile?: string | null;
};

type AuthorizationForPolicy = {
  intent: IntentForPolicy;
  principal: { id: string; type: string; account: string };
  authorizer: { type: string; address?: string | null };
  delegate?: { agentId?: string | null; executor?: string | null };
};

type RuntimePolicy = Record<string, unknown>;

const listHas = (list: unknown, value: unknown, caseSensitive = false): boolean => Array.isArray(list) && !(caseSensitive ? list.map(String).includes(String(value)) : list.map(String).map((x) => x.toLowerCase()).includes(String(value).toLowerCase()));

export function evaluateIntentPolicy(intent: IntentForPolicy, policy: RuntimePolicy = {}, now = Math.floor(Date.now() / 1000)) {
  const reasonCodes: PolicyCode[] = [];
  const caseSensitiveChain = intent.chainRef?.startsWith('solana:') === true;
  if (!validRuntimePolicy(policy)) reasonCodes.push(POLICY_CODES.INVALID_POLICY);
  // Non-EVM intents (chainId 0) carry a CAIP-2 chainRef that cannot be
  // expressed as a positive EIP-155 id, so a policy may admit the chain by
  // its exact reference string.
  const chainAdmitted = Array.isArray(policy.allowedChainIds)
    && (policy.allowedChainIds.map(String).includes(String(intent.chainId))
      || (typeof intent.chainRef === 'string' && policy.allowedChainIds.includes(intent.chainRef)));
  if (Array.isArray(policy.allowedChainIds) && !chainAdmitted) reasonCodes.push(POLICY_CODES.CHAIN_NOT_ALLOWED);
  if (listHas(policy.allowedActions, intent.action)) reasonCodes.push(POLICY_CODES.ACTION_NOT_ALLOWED);
  if (listHas(policy.allowedAssets, intent.asset, caseSensitiveChain)) reasonCodes.push(POLICY_CODES.ASSET_NOT_ALLOWED);
  if (listHas(policy.allowedSenders, intent.sender, caseSensitiveChain)) reasonCodes.push(POLICY_CODES.SENDER_NOT_ALLOWED);
  if (listHas(policy.allowedRecipients, intent.recipient, caseSensitiveChain)) reasonCodes.push(POLICY_CODES.RECIPIENT_NOT_ALLOWED);
  try {
    if (policy.maxAmount != null && BigInt(intent.amount) > BigInt(policy.maxAmount as string)) reasonCodes.push(POLICY_CODES.AMOUNT_EXCEEDED);
    if (policy.maxValiditySeconds != null && Number(intent.validUntil) > now + Number(policy.maxValiditySeconds)) reasonCodes.push(POLICY_CODES.EXPIRY_TOO_FAR);
    if (policy.minConfirmations != null && Number(intent.constraints?.minConfirmations ?? 0) < Number(policy.minConfirmations)) reasonCodes.push(POLICY_CODES.MIN_CONFIRMATIONS_REQUIRED);
    if (policy.finalityRequirement === 'RPC_FINALIZED' && intent.constraints?.finalityRequirement !== 'RPC_FINALIZED') reasonCodes.push(POLICY_CODES.FINALIZED_BLOCK_REQUIRED);
    if (policy.maxToleratedReorgDepth != null && Number(intent.constraints?.maxToleratedReorgDepth ?? -1) < Number(policy.maxToleratedReorgDepth)) reasonCodes.push(POLICY_CODES.REORG_BUFFER_REQUIRED);
  } catch {
    reasonCodes.push(POLICY_CODES.INVALID_POLICY);
  }
  return { allowed: reasonCodes.length === 0, reasonCodes, policyId: policy.policyId ?? null, evaluatedAt: now };
}

export function evaluateAuthorizationPolicy(authorization: AuthorizationForPolicy, policy: RuntimePolicy = {}, now = Math.floor(Date.now() / 1000)) {
  const intentResult = evaluateIntentPolicy(authorization.intent, policy, now);
  const reasonCodes = [...intentResult.reasonCodes];
  if (policy.principals !== undefined && !Array.isArray(policy.principals)) reasonCodes.push(POLICY_CODES.INVALID_POLICY);
  if (Array.isArray(policy.principals)) {
    const matched = policy.principals.some((entry) => {
      const principal = entry as { id?: unknown; type?: unknown; account: string; authorizerType?: unknown };
      return principal.id === authorization.principal.id
        && principal.type === authorization.principal.type
        && (authorization.authorizer.type === 'solana-ed25519' ? principal.account === authorization.principal.account : principal.account.toLowerCase() === authorization.principal.account)
        && principal.authorizerType === authorization.authorizer.type;
    });
    if (!matched) reasonCodes.push(POLICY_CODES.PRINCIPAL_NOT_ALLOWED);
  }
  if (policy.requireDistinctAuthorizerAndExecutor === true
    && (authorization.authorizer?.type === 'solana-ed25519' ? authorization.authorizer.address === authorization.delegate?.executor : String(authorization.authorizer?.address ?? '').toLowerCase() === String(authorization.delegate?.executor ?? '').toLowerCase())) {
    reasonCodes.push(POLICY_CODES.AUTHORIZER_EXECUTOR_NOT_DISTINCT);
  }
  return { ...intentResult, allowed: reasonCodes.length === 0, reasonCodes: [...new Set(reasonCodes)] };
}

/**
 * Exact-call and Solana intents deliberately bind bytes/hashes without
 * interpreting token/recipient/amount business semantics. Reject new
 * authorizations whose policy would appear to enforce those descriptive fields.
 */
export function evaluateNewIntentPolicyCompatibility(intent: { chainId?: number | string; executionProfile?: string | null } | null | undefined, policy: RuntimePolicy = {}, supportedChainIds?: readonly number[]) {
  const exactCall = ['priorseal.execution-profile.exact-call.v1', 'priorseal.execution-profile.solana-transaction.v2'].includes(String(intent?.executionProfile ?? ''));
  const semanticRestrictionsConfigured = policy.allowedAssets !== undefined || policy.allowedRecipients !== undefined || policy.maxAmount !== undefined;
  const reasonCodes: PolicyCode[] = [];
  if (exactCall && semanticRestrictionsConfigured) reasonCodes.push(POLICY_CODES.EXACT_CALL_SEMANTICS_UNSUPPORTED);
  if (supportedChainIds && intent?.chainId !== undefined && !supportedChainIds.includes(Number(intent.chainId))) reasonCodes.push(POLICY_CODES.EXECUTION_CHAIN_UNSUPPORTED);
  return { allowed: reasonCodes.length === 0, reasonCodes };
}

function validRuntimePolicy(policy: unknown): boolean {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) return false;
  const fields = policy as RuntimePolicy;
  const listFields = ['allowedChainIds', 'allowedActions', 'allowedAssets', 'allowedSenders', 'allowedRecipients'];
  if (listFields.some((field) => fields[field] !== undefined && !Array.isArray(fields[field]))) return false;
  if (fields.maxAmount != null && !/^(0|[1-9][0-9]*)$/.test(String(fields.maxAmount))) return false;
  if (fields.maxValiditySeconds != null && (!Number.isSafeInteger(fields.maxValiditySeconds) || (fields.maxValiditySeconds as number) < 0)) return false;
  if (fields.minConfirmations != null && (!Number.isSafeInteger(fields.minConfirmations) || (fields.minConfirmations as number) < 1 || (fields.minConfirmations as number) > 10_000)) return false;
  if (fields.finalityRequirement != null && !['CONFIRMATIONS', 'RPC_FINALIZED'].includes(String(fields.finalityRequirement))) return false;
  if (fields.maxToleratedReorgDepth != null && (!Number.isSafeInteger(fields.maxToleratedReorgDepth) || (fields.maxToleratedReorgDepth as number) < 0 || (fields.maxToleratedReorgDepth as number) > 9_999)) return false;
  if (fields.requireDistinctAuthorizerAndExecutor != null && typeof fields.requireDistinctAuthorizerAndExecutor !== 'boolean') return false;
  return true;
}
