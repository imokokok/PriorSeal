import { canonicalize } from './hashing.mjs';
import type { SolanaTransactionMessage } from './solana.mjs';
import { HYPERLIQUID_MAINNET_CHAIN_REF, HYPERLIQUID_TESTNET_CHAIN_REF, HYPERLIQUID_SPOT_IOC_PROFILE, HYPERLIQUID_PERP_IOC_PROFILE, HYPERLIQUID_OUTCOME_IOC_PROFILE, HYPERLIQUID_PERP_IOC_ACTION, HYPERLIQUID_OUTCOME_IOC_ACTION, normalizeHyperliquidInfoObservationEvidence, normalizeHyperliquidIocExecution, sameHyperliquidIocOrder } from './hyperliquid.mjs';
import type { HyperliquidInfoObservationEvidence, HyperliquidIocExecution, HyperliquidIocOrder } from './hyperliquid.mjs';

export const BINDING_CODES = Object.freeze({
  CHAIN_MISMATCH: 'CHAIN_MISMATCH', SENDER_MISMATCH: 'SENDER_MISMATCH', RECIPIENT_MISMATCH: 'RECIPIENT_MISMATCH',
  ASSET_MISMATCH: 'ASSET_MISMATCH', AMOUNT_MISMATCH: 'AMOUNT_MISMATCH', ACTION_MISMATCH: 'ACTION_MISMATCH',
  NONCE_MISMATCH: 'NONCE_MISMATCH', OUTSIDE_TIME_WINDOW: 'OUTSIDE_TIME_WINDOW', INSUFFICIENT_FINALITY: 'INSUFFICIENT_FINALITY',
  GAS_LIMIT_EXCEEDED: 'GAS_LIMIT_EXCEEDED', AMBIGUOUS_TRANSFER: 'AMBIGUOUS_TRANSFER', EXECUTION_UNAVAILABLE: 'EXECUTION_UNAVAILABLE',
  EXECUTOR_MISMATCH: 'EXECUTOR_MISMATCH',
  USER_OPERATION_HASH_MISMATCH: 'USER_OPERATION_HASH_MISMATCH', ENTRY_POINT_MISMATCH: 'ENTRY_POINT_MISMATCH', ENTRY_POINT_VERSION_MISMATCH: 'ENTRY_POINT_VERSION_MISMATCH', ENTRY_POINT_CODE_HASH_MISMATCH: 'ENTRY_POINT_CODE_HASH_MISMATCH',
  EIP7702_DELEGATION_MISMATCH: 'EIP7702_DELEGATION_MISMATCH',
  CALL_TARGET_MISMATCH: 'CALL_TARGET_MISMATCH', CALLDATA_MISMATCH: 'CALLDATA_MISMATCH', TRANSACTION_VALUE_MISMATCH: 'TRANSACTION_VALUE_MISMATCH',
  AUTHORIZATION_AFTER_EXECUTION: 'AUTHORIZATION_AFTER_EXECUTION',
  OUTSIDE_AUTHORIZATION_WINDOW: 'OUTSIDE_AUTHORIZATION_WINDOW',
  CHAINREF_MISMATCH: 'CHAINREF_MISMATCH',
  SOLANA_MESSAGE_MISMATCH: 'SOLANA_MESSAGE_MISMATCH',
  HYPERLIQUID_ORDER_MISMATCH: 'HYPERLIQUID_ORDER_MISMATCH',
} as const);

export type BindingCode = (typeof BINDING_CODES)[keyof typeof BINDING_CODES];

export type BindingIntent = {
  chainId: number | string;
  chainRef?: string | null;
  action: string;
  sender: string;
  recipient: string;
  asset: string;
  amount: string;
  validUntil: number;
  nonce?: string | null;
  executionProfile?: string | null;
  callTarget?: string | null;
  calldataHash?: string | null;
  transactionValue?: string | null;
  entryPoint?: string | null;
  entryPointCodeHash?: string | null;
  entryPointVersion?: string | null;
  userOperationHash?: string | null;
  accountCallProfile?: string | null;
  accountCallTarget?: string | null;
  accountCallValue?: string | null;
  accountCallDataHash?: string | null;
  eip7702?: { delegateAddress: string; delegateCodeHash: string; authorizationTupleHash?: string } | null;
  constraints?: { minConfirmations?: number | string | null; maxGasUsed?: number | string | null; maxToleratedReorgDepth?: number | null; finalityRequirement?: string | null } | null;
  solanaTransaction?: SolanaTransactionMessage | null;
  hyperliquidOrder?: HyperliquidIocOrder | null;
};

export type BindingExecution = {
  chainId?: number | string | null;
  chainRef?: string | null;
  status?: string | null;
  finalityState?: string | null;
  action?: string | null;
  sender?: string | null;
  recipient?: string | null;
  asset?: string | null;
  amount?: string | null;
  nonce?: string | null;
  target?: string | null;
  calldataHash?: string | null;
  nativeValue?: string | null;
  executedAt?: number | null;
  observedAt?: number | null;
  confirmations?: number | string | null;
  gasUsed?: number | string | null;
  executionDataAvailable?: boolean;
  entryPoint?: string | null;
  entryPointCodeHash?: string | null;
  entryPointVersion?: string | null;
  userOperationHash?: string | null;
  accountCallProfile?: string | null;
  accountCallTarget?: string | null;
  accountCallValue?: string | null;
  accountCallDataHash?: string | null;
  eip7702Delegation?: {
    delegateAddress: string;
    delegateCodeHash: string;
    authorizationTupleHash: string | null;
    authorizationIncluded: boolean;
    operationIncluded: true;
    operationSuccess: boolean | null;
    outerTransactionStatus: 'SUCCESS' | 'REVERTED';
    stateAtTransactionEnd: 'ACTIVE' | 'UNDELEGATED' | 'OTHER_DELEGATE' | 'NON_DELEGATED_CODE';
    delegateAfter: string | null;
  } | null;
  transfers?: unknown[] | null;
  transferMatchUnique?: boolean;
  solanaTransaction?: SolanaTransactionMessage | null;
  hyperliquidOrder?: HyperliquidIocExecution | null;
  hyperliquidInfoObservation?: HyperliquidInfoObservationEvidence | null;
};

export type BindingResult = { bound: boolean; reasonCodes: BindingCode[] };

const same = (a: unknown, b: unknown): boolean => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

export function bindIntentExecution(intent: BindingIntent, execution: BindingExecution, now = execution.observedAt ?? Math.floor(Date.now() / 1000)): BindingResult {
  const reasons: BindingCode[] = [];
  const exactCall = intent.executionProfile === 'priorseal.execution-profile.exact-call.v1';
  const erc4337 = intent.executionProfile === 'priorseal.execution-profile.erc4337-user-operation.v1';
  const solanaTransaction = intent.executionProfile === 'priorseal.execution-profile.solana-transaction.v2';
  const hyperliquidSpotIoc = intent.executionProfile === HYPERLIQUID_SPOT_IOC_PROFILE;
  const hyperliquidPerpIoc = intent.executionProfile === HYPERLIQUID_PERP_IOC_PROFILE;
  const hyperliquidOutcomeIoc = intent.executionProfile === HYPERLIQUID_OUTCOME_IOC_PROFILE;
  const hyperliquidIoc = hyperliquidSpotIoc || hyperliquidPerpIoc || hyperliquidOutcomeIoc;
  const exactProfile = exactCall || solanaTransaction || hyperliquidIoc;
  if (execution?.executionDataAvailable === false) reasons.push(BINDING_CODES.EXECUTION_UNAVAILABLE);
  if (execution.chainId !== intent.chainId) reasons.push(BINDING_CODES.CHAIN_MISMATCH);
  if ((execution.chainRef ?? null) !== (intent.chainRef ?? null)) reasons.push(BINDING_CODES.CHAINREF_MISMATCH);
  if (!same(execution.action, intent.action)) reasons.push(BINDING_CODES.ACTION_MISMATCH);
  if (!sameAddress(execution.sender, intent.sender, solanaTransaction)) reasons.push(BINDING_CODES.SENDER_MISMATCH);
  if (!exactProfile && !sameAddress(execution.recipient, intent.recipient, solanaTransaction)) reasons.push(BINDING_CODES.RECIPIENT_MISMATCH);
  if (!exactProfile && !same(execution.asset, intent.asset)) reasons.push(BINDING_CODES.ASSET_MISMATCH);
  if (!exactProfile && String(execution.amount ?? '') !== String(intent.amount)) reasons.push(BINDING_CODES.AMOUNT_MISMATCH);
  if (String(execution.nonce ?? '') !== String(intent.nonce ?? '0')) reasons.push(BINDING_CODES.NONCE_MISMATCH);
  if (intent.callTarget != null && !same(execution.target, intent.callTarget)) reasons.push(BINDING_CODES.CALL_TARGET_MISMATCH);
  if (intent.calldataHash != null && !same(execution.calldataHash, intent.calldataHash)) reasons.push(BINDING_CODES.CALLDATA_MISMATCH);
  if (intent.transactionValue != null && String(execution.nativeValue ?? '') !== String(intent.transactionValue)) reasons.push(BINDING_CODES.TRANSACTION_VALUE_MISMATCH);
  if (solanaTransaction && (!intent.solanaTransaction || !execution.solanaTransaction || canonicalize(intent.solanaTransaction) !== canonicalize(execution.solanaTransaction))) reasons.push(BINDING_CODES.SOLANA_MESSAGE_MISMATCH);
  let hyperliquidOrderMatches = false;
  if (hyperliquidIoc) {
    const profile = String(intent.executionProfile);
    const validOutcomeNetwork = intent.chainRef === HYPERLIQUID_MAINNET_CHAIN_REF || intent.chainRef === HYPERLIQUID_TESTNET_CHAIN_REF;
    const expectedChainRef = hyperliquidOutcomeIoc ? intent.chainRef : HYPERLIQUID_MAINNET_CHAIN_REF;
    const expectedAction = hyperliquidPerpIoc ? HYPERLIQUID_PERP_IOC_ACTION : hyperliquidOutcomeIoc ? HYPERLIQUID_OUTCOME_IOC_ACTION : 'HYPERLIQUID_SPOT_IOC_ORDER';
    try { hyperliquidOrderMatches = sameHyperliquidIocOrder(intent.hyperliquidOrder, normalizeHyperliquidIocExecution(execution.hyperliquidOrder, profile)); } catch { hyperliquidOrderMatches = false; }
    if ((hyperliquidOutcomeIoc && !validOutcomeNetwork) || intent.chainRef !== expectedChainRef || intent.action !== expectedAction || !hyperliquidOrderMatches) reasons.push(BINDING_CODES.HYPERLIQUID_ORDER_MISMATCH);
    try {
      const evidence = normalizeHyperliquidInfoObservationEvidence(execution.hyperliquidInfoObservation);
      if (!evidence.fillsComplete) reasons.push(BINDING_CODES.EXECUTION_UNAVAILABLE);
    } catch { reasons.push(BINDING_CODES.EXECUTION_UNAVAILABLE); }
  }
  if (erc4337 && !same(execution.userOperationHash, intent.userOperationHash)) reasons.push(BINDING_CODES.USER_OPERATION_HASH_MISMATCH);
  if (erc4337 && !same(execution.entryPoint, intent.entryPoint)) reasons.push(BINDING_CODES.ENTRY_POINT_MISMATCH);
  if (erc4337 && !same(execution.entryPointVersion, intent.entryPointVersion)) reasons.push(BINDING_CODES.ENTRY_POINT_VERSION_MISMATCH);
  if (erc4337 && !same(execution.entryPointCodeHash, intent.entryPointCodeHash)) reasons.push(BINDING_CODES.ENTRY_POINT_CODE_HASH_MISMATCH);
  if (intent.accountCallProfile != null && (!same(execution.accountCallProfile, intent.accountCallProfile) || !same(execution.accountCallTarget, intent.accountCallTarget) || String(execution.accountCallValue ?? '') !== String(intent.accountCallValue ?? '') || !same(execution.accountCallDataHash, intent.accountCallDataHash))) reasons.push(BINDING_CODES.CALLDATA_MISMATCH);
  if (erc4337 && intent.eip7702 != null && !matchesEip7702(intent.eip7702, execution.eip7702Delegation)) reasons.push(BINDING_CODES.EIP7702_DELEGATION_MISMATCH);
  // New observations carry the block timestamp. The fallback preserves
  // compatibility with already-issued v1 receipts that only had observedAt.
  const executedAt = execution.executedAt ?? execution.observedAt;
  if (executedAt != null && executedAt > intent.validUntil) reasons.push(BINDING_CODES.OUTSIDE_TIME_WINDOW);
  const constraints = intent.constraints ?? {};
  if (constraints.minConfirmations != null && Number(execution.confirmations ?? 0) < Number(constraints.minConfirmations)) reasons.push(BINDING_CODES.INSUFFICIENT_FINALITY);
  if (constraints.maxToleratedReorgDepth != null && Number(execution.confirmations ?? 0) <= constraints.maxToleratedReorgDepth) reasons.push(BINDING_CODES.INSUFFICIENT_FINALITY);
  if (constraints.finalityRequirement === 'RPC_FINALIZED' && execution.finalityState !== 'FINALIZED') reasons.push(BINDING_CODES.INSUFFICIENT_FINALITY);
  if (constraints.maxGasUsed != null) {
    if (execution.gasUsed == null) reasons.push(BINDING_CODES.EXECUTION_UNAVAILABLE);
    else if (BigInt(execution.gasUsed) > BigInt(constraints.maxGasUsed)) reasons.push(BINDING_CODES.GAS_LIMIT_EXCEEDED);
  }
  if (!exactCall && Array.isArray(execution.transfers) && execution.transfers.length > 1 && !execution.transferMatchUnique) reasons.push(BINDING_CODES.AMBIGUOUS_TRANSFER);
  return { bound: reasons.length === 0, reasonCodes: [...new Set(reasons)] };
}

function sameAddress(a: unknown, b: unknown, caseSensitive: boolean): boolean {
  return caseSensitive ? String(a ?? '') === String(b ?? '') : same(a, b);
}

function matchesEip7702(expected: NonNullable<BindingIntent['eip7702']>, evidence: BindingExecution['eip7702Delegation']): boolean {
  if (!evidence || !same(evidence.delegateAddress, expected.delegateAddress) || !same(evidence.delegateCodeHash, expected.delegateCodeHash)
    || !same(evidence.authorizationTupleHash, expected.authorizationTupleHash) || evidence.authorizationIncluded !== (expected.authorizationTupleHash != null)
    || evidence.operationIncluded !== true) return false;
  if (evidence.outerTransactionStatus === 'REVERTED' && evidence.operationSuccess === null) {
    return evidence.stateAtTransactionEnd === 'ACTIVE' && same(evidence.delegateAfter, expected.delegateAddress);
  }
  return evidence.outerTransactionStatus === 'SUCCESS';
}
