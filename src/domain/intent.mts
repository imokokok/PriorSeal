import { hashJson } from './hashing.mjs';
import { PriorSealError } from './errors.mjs';
import { assertOnlyFields, assertSafeJson } from '../shared/safe-json.mjs';
import { chainId, evmAddress, protocolId, uintString, unixSeconds } from './values.mjs';
import { normalizeSolanaTransactionMessage, SOLANA_MAINNET_CAIP2, SOLANA_TRANSACTION_PROFILE } from './solana.mjs';
import type { SolanaTransactionMessage } from './solana.mjs';
import { HYPERLIQUID_MAINNET_CHAIN_REF, HYPERLIQUID_MAX_SPOT_IOC_LIFETIME_MS, HYPERLIQUID_SPOT_IOC_ACTION, HYPERLIQUID_SPOT_IOC_PROFILE, HYPERLIQUID_PERP_IOC_ACTION, HYPERLIQUID_PERP_IOC_PROFILE, hyperliquidSpotAssetId, normalizeHyperliquidAccount, normalizeHyperliquidNonce, normalizeHyperliquidSpotIocOrder, normalizeHyperliquidIocOrder } from './hyperliquid.mjs';
import type { HyperliquidIocOrder } from './hyperliquid.mjs';

export const INTENT_SCHEMA = 'priorseal.intent.v1';
export const EXACT_CALL_INTENT_SCHEMA = 'priorseal.intent.v2';
export const EXACT_CALL_PROFILE = 'priorseal.execution-profile.exact-call.v1';
export const ERC4337_USER_OPERATION_PROFILE = 'priorseal.execution-profile.erc4337-user-operation.v1';
export const SOLANA_TRANSACTION_INTENT_PROFILE = SOLANA_TRANSACTION_PROFILE;
export const HYPERLIQUID_SPOT_IOC_INTENT_PROFILE = HYPERLIQUID_SPOT_IOC_PROFILE;
const required = ['intentId', 'chainId', 'action', 'asset', 'amount', 'sender', 'recipient', 'validUntil'];

type ContextCommitment = { namespace: string; algorithm: string; digest: string };
export type BuiltIntent = {
  schema: string;
  executionProfile?: string;
  intentId: string;
  intentHash: string;
  chainId: number;
  chainRef?: string;
  chainIds?: number[];
  action: string;
  asset: string;
  amount: string;
  sender: string;
  recipient: string;
  validUntil: number;
  nonce: string;
  callTarget?: string;
  calldataHash?: string;
  transactionValue?: string;
  entryPoint?: string;
  entryPointCodeHash?: string;
  entryPointVersion?: string;
  userOperationHash?: string;
  accountCallProfile?: string;
  accountCallTarget?: string;
  accountCallValue?: string;
  accountCallDataHash?: string;
  eip7702?: { delegateAddress: string; delegateCodeHash: string; authorizationTupleHash?: string };
  solanaTransaction?: SolanaTransactionMessage;
  hyperliquidOrder?: HyperliquidIocOrder;
  contextCommitments?: ContextCommitment[];
  constraints?: { minConfirmations?: number | string; maxGasUsed?: string; maxToleratedReorgDepth?: number; finalityRequirement?: 'CONFIRMATIONS' | 'RPC_FINALIZED' };
};

/**
 * New authorization flows accept one execution chain and typed constraint
 * values. Historical receipt verification remains tolerant of representations
 * accepted by older releases.
 */
export function assertIssuableIntentInput<T>(input: T): T {
  const candidate = input as { schema?: unknown; executionProfile?: unknown; action?: unknown; chainId?: unknown; chainRef?: unknown; chainIds?: unknown; nonce?: unknown; entryPoint?: unknown; eip7702?: unknown; accountCallProfile?: unknown; hyperliquidOrder?: unknown; constraints?: { minConfirmations?: unknown; maxToleratedReorgDepth?: unknown; finalityRequirement?: unknown } | null } | null | undefined;
  if (!candidate || typeof candidate !== 'object') throw new PriorSealError('INVALID_INTENT', 'intent must be an object');
  if (candidate.chainIds !== undefined) throw new PriorSealError('INVALID_INTENT', 'chainIds is not supported for new intents; use chainId');
  if (candidate.nonce == null) throw new PriorSealError('INVALID_INTENT', 'nonce is required for new intents');
  const profile = candidate.executionProfile;
  const action = String(candidate.action ?? '');
  const supported = profile == null && action === 'TRANSFER'
    || profile === EXACT_CALL_PROFILE && action === 'CONTRACT_CALL'
    || profile === SOLANA_TRANSACTION_INTENT_PROFILE && action === 'SOLANA_TRANSACTION';
  if (!supported) throw new PriorSealError('UNSUPPORTED_EXECUTION_PROFILE', 'New authorizations support EVM transfers, exact EVM calls, and compiled Solana transactions');
  if (profile === SOLANA_TRANSACTION_INTENT_PROFILE) {
    if (candidate.chainId !== 0 || candidate.chainRef !== SOLANA_MAINNET_CAIP2) throw new PriorSealError('INVALID_CHAIN_ID', 'Solana intents must identify the Solana mainnet-beta cluster');
  } else {
    const evmChainId = chainId(candidate.chainId);
    if (candidate.chainRef != null && candidate.chainRef !== `eip155:${evmChainId}`) throw new PriorSealError('INVALID_CHAIN_ID', 'EVM intent chainRef must match its EIP-155 chainId');
  }
  if (candidate.entryPoint != null || candidate.eip7702 != null || candidate.accountCallProfile != null || candidate.hyperliquidOrder != null) {
    throw new PriorSealError('UNSUPPORTED_EXECUTION_PROFILE', 'This execution profile is not available for new authorizations');
  }
  if (profile === SOLANA_TRANSACTION_INTENT_PROFILE) {
    if (Number(candidate.constraints?.minConfirmations ?? 0) > 1
      || Number(candidate.constraints?.maxToleratedReorgDepth ?? 0) > 0
      || candidate.constraints?.finalityRequirement === 'RPC_FINALIZED') {
      throw new PriorSealError('UNSUPPORTED_FINALITY_PROFILE', 'Solana authorizations support confirmed commitment only; finalized-block polling and reorg buffers are not enabled');
    }
  }
  if (candidate.constraints?.minConfirmations != null && typeof candidate.constraints.minConfirmations !== 'number') throw new PriorSealError('INVALID_CONSTRAINT', 'minConfirmations must be a JSON number');
  if (candidate.constraints?.maxToleratedReorgDepth != null && typeof candidate.constraints.maxToleratedReorgDepth !== 'number') throw new PriorSealError('INVALID_CONSTRAINT', 'maxToleratedReorgDepth must be a JSON number');
  return input;
}

export function buildIntent(inputValue: unknown): BuiltIntent {
  assertIssuableIntentInput(inputValue);
  return buildIntentData(inputValue);
}

/** Parse legacy receipt intents for verification only; this is not exported from the package root. */
export function buildHistoricalIntent(inputValue: unknown): BuiltIntent {
  return buildIntentData(inputValue);
}

function buildIntentData(inputValue: unknown): BuiltIntent {
  assertSafeJson(inputValue);
  const input = assertOnlyFields(inputValue, ['schema', 'executionProfile', 'intentId', 'chainId', 'chainRef', 'chainIds', 'action', 'asset', 'amount', 'sender', 'recipient', 'validUntil', 'nonce', 'callTarget', 'calldataHash', 'transactionValue', 'entryPoint', 'entryPointCodeHash', 'entryPointVersion', 'userOperationHash', 'accountCallProfile', 'accountCallTarget', 'accountCallValue', 'accountCallDataHash', 'eip7702', 'solanaTransaction', 'hyperliquidOrder', 'contextCommitments', 'constraints'], 'intent');
  if (required.some((key) => input[key] === undefined || input[key] === null)) throw new PriorSealError('INVALID_INTENT', `Missing intent field: ${required.find((key) => input[key] == null)}`);
  const schema = input.schema ?? (input.executionProfile ? EXACT_CALL_INTENT_SCHEMA : INTENT_SCHEMA);
  if (schema !== INTENT_SCHEMA && schema !== EXACT_CALL_INTENT_SCHEMA) throw new PriorSealError('INVALID_INTENT', 'intent schema is not supported');
  const exactCall = schema === EXACT_CALL_INTENT_SCHEMA;
  const executionProfile = input.executionProfile;
  const erc4337 = executionProfile === ERC4337_USER_OPERATION_PROFILE;
  const solanaTransaction = executionProfile === SOLANA_TRANSACTION_INTENT_PROFILE;
  const hyperliquidSpotIoc = executionProfile === HYPERLIQUID_SPOT_IOC_INTENT_PROFILE;
  const hyperliquidPerpIoc = executionProfile === HYPERLIQUID_PERP_IOC_PROFILE;
  if (exactCall && ![EXACT_CALL_PROFILE, ERC4337_USER_OPERATION_PROFILE, SOLANA_TRANSACTION_INTENT_PROFILE, HYPERLIQUID_SPOT_IOC_INTENT_PROFILE, HYPERLIQUID_PERP_IOC_PROFILE].includes(String(executionProfile))) throw new PriorSealError('INVALID_INTENT', 'intent v2 requires a supported executionProfile');
  if (!exactCall && executionProfile != null) throw new PriorSealError('INVALID_INTENT', 'executionProfile requires priorseal.intent.v2');
  if (executionProfile === EXACT_CALL_PROFILE && input.action !== 'CONTRACT_CALL') throw new PriorSealError('INVALID_INTENT', 'exact-call intents require action CONTRACT_CALL');
  if (erc4337 && input.action !== 'ERC4337_USER_OPERATION') throw new PriorSealError('INVALID_INTENT', 'ERC-4337 intents require action ERC4337_USER_OPERATION');
  if (solanaTransaction && input.action !== 'SOLANA_TRANSACTION') throw new PriorSealError('INVALID_INTENT', 'Solana transaction intents require action SOLANA_TRANSACTION');
  if (hyperliquidSpotIoc && input.action !== HYPERLIQUID_SPOT_IOC_ACTION) throw new PriorSealError('INVALID_INTENT', 'Hyperliquid IOC intents require action HYPERLIQUID_SPOT_IOC_ORDER');
  if (hyperliquidPerpIoc && input.action !== HYPERLIQUID_PERP_IOC_ACTION) throw new PriorSealError('INVALID_INTENT', 'Hyperliquid perp intents require action HYPERLIQUID_PERP_IOC_ORDER');
  if (solanaTransaction) return buildSolanaIntent(input);
  if (hyperliquidSpotIoc) return buildHyperliquidSpotIocIntent(input);
  if (hyperliquidPerpIoc) return buildHyperliquidPerpIocIntent(input);
  if (exactCall && (typeof input.chainId !== 'number' || !Number.isSafeInteger(input.chainId) || input.chainId < 1)) throw new PriorSealError('INVALID_CHAIN_ID', 'exact-call intent chainId must be a positive JSON integer');
  if (erc4337 && (typeof input.chainId !== 'number' || !Number.isSafeInteger(input.chainId) || input.chainId < 1)) throw new PriorSealError('INVALID_CHAIN_ID', 'ERC-4337 intent chainId must be a positive JSON integer');
  if (executionProfile === EXACT_CALL_PROFILE && input.nonce == null) throw new PriorSealError('INVALID_INTENT', 'exact-call intents require an explicit transaction nonce');
  if (executionProfile === EXACT_CALL_PROFILE && (input.callTarget == null || input.calldataHash == null || input.transactionValue == null)) throw new PriorSealError('INVALID_INTENT', 'exact-call intents require callTarget, calldataHash, and transactionValue');
  if (erc4337 && (input.nonce == null || input.entryPoint == null || input.entryPointCodeHash == null || input.entryPointVersion == null || input.userOperationHash == null)) throw new PriorSealError('INVALID_INTENT', 'ERC-4337 intents require nonce, entryPoint, entryPointCodeHash, entryPointVersion, and userOperationHash');
  if (erc4337 && !['0.6', '0.7', '0.8', '0.9'].includes(String(input.entryPointVersion))) throw new PriorSealError('INVALID_INTENT', 'ERC-4337 entryPointVersion is not supported');
  if (erc4337 && (typeof input.userOperationHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(input.userOperationHash))) throw new PriorSealError('INVALID_INTENT', 'ERC-4337 userOperationHash must be a 32-byte hash');
  if (erc4337 && (typeof input.entryPointCodeHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(input.entryPointCodeHash))) throw new PriorSealError('INVALID_INTENT', 'ERC-4337 entryPointCodeHash must be a 32-byte hash');
  const safe4337Call = input.accountCallProfile === 'safe-4337.v1';
  const eip7702 = input.eip7702 == null ? undefined : assertOnlyFields(input.eip7702, ['delegateAddress', 'delegateCodeHash', 'authorizationTupleHash'], 'intent.eip7702');
  if (eip7702 !== undefined) {
    if (!erc4337 || !['0.7', '0.8', '0.9'].includes(String(input.entryPointVersion))) throw new PriorSealError('INVALID_INTENT', 'EIP-7702 delegation metadata requires EntryPoint v0.7, v0.8 or v0.9');
    if (safe4337Call) throw new PriorSealError('INVALID_INTENT', 'EIP-7702 delegation and Safe account profiles cannot be combined');
    if (evmAddress(String(eip7702.delegateAddress), 'intent.eip7702.delegateAddress') === `0x${'0'.repeat(40)}`) throw new PriorSealError('INVALID_INTENT', 'EIP-7702 delegateAddress must not be the zero address');
    if (typeof eip7702.delegateCodeHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(eip7702.delegateCodeHash)) throw new PriorSealError('INVALID_INTENT', 'EIP-7702 delegateCodeHash must be a 32-byte hash');
    if (eip7702.authorizationTupleHash != null && (typeof eip7702.authorizationTupleHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(eip7702.authorizationTupleHash))) throw new PriorSealError('INVALID_INTENT', 'EIP-7702 authorizationTupleHash must be a 32-byte hash');
    if (String(input.entryPointVersion) === '0.7' && eip7702.authorizationTupleHash != null) throw new PriorSealError('INVALID_INTENT', 'EntryPoint v0.7 EIP-7702 observations support predelegated accounts without a fresh authorization tuple');
  }
  if (input.accountCallProfile != null && !safe4337Call) throw new PriorSealError('INVALID_INTENT', 'accountCallProfile is not supported');
  if (!safe4337Call && ['accountCallTarget', 'accountCallValue', 'accountCallDataHash'].some((field) => input[field] != null)) throw new PriorSealError('INVALID_INTENT', 'Safe account call fields require accountCallProfile safe-4337.v1');
  if (safe4337Call && (!erc4337 || input.accountCallTarget == null || input.accountCallValue == null || input.accountCallDataHash == null)) throw new PriorSealError('INVALID_INTENT', 'Safe ERC-4337 profile requires accountCallTarget, accountCallValue and accountCallDataHash');
  if (safe4337Call && (typeof input.accountCallDataHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(input.accountCallDataHash))) throw new PriorSealError('INVALID_INTENT', 'accountCallDataHash must be a 32-byte hash');
  const chainIds = input.chainIds;
  if (chainIds != null && !Array.isArray(chainIds)) throw new PriorSealError('INVALID_INTENT', 'chainIds must be an array when provided');
  const contextCommitments = normalizeContextCommitments(input.contextCommitments, exactCall);
  const constraints = input.constraints == null ? undefined : assertOnlyFields(input.constraints, ['minConfirmations', 'maxGasUsed', 'maxToleratedReorgDepth', 'finalityRequirement'], 'intent.constraints');
  if (constraints !== undefined) {
    if (constraints.minConfirmations != null && (!Number.isSafeInteger(Number(constraints.minConfirmations)) || Number(constraints.minConfirmations) < 0 || Number(constraints.minConfirmations) > 10_000)) throw new PriorSealError('INVALID_CONSTRAINT', 'minConfirmations must be an integer between 0 and 10000');
    if (constraints.maxToleratedReorgDepth != null && (typeof constraints.maxToleratedReorgDepth !== 'number' || !Number.isSafeInteger(constraints.maxToleratedReorgDepth) || constraints.maxToleratedReorgDepth < 0 || constraints.maxToleratedReorgDepth > 9_999)) throw new PriorSealError('INVALID_CONSTRAINT', 'maxToleratedReorgDepth must be an integer between 0 and 9999');
    if (constraints.finalityRequirement != null && !['CONFIRMATIONS', 'RPC_FINALIZED'].includes(String(constraints.finalityRequirement))) throw new PriorSealError('INVALID_CONSTRAINT', 'finalityRequirement must be CONFIRMATIONS or RPC_FINALIZED');
    if (constraints.maxGasUsed != null) uintString(constraints.maxGasUsed, 'maxGasUsed');
  }
  const normalizedConstraints = constraints === undefined ? undefined : {
    ...(constraints.minConfirmations != null ? { minConfirmations: constraints.minConfirmations as number | string } : {}),
    ...(constraints.maxGasUsed != null ? { maxGasUsed: String(constraints.maxGasUsed) } : {}),
    ...(constraints.maxToleratedReorgDepth != null ? { maxToleratedReorgDepth: constraints.maxToleratedReorgDepth as number } : {}),
    ...(constraints.finalityRequirement != null ? { finalityRequirement: constraints.finalityRequirement as 'CONFIRMATIONS' | 'RPC_FINALIZED' } : {}),
  };
  if (input.calldataHash != null && !/^0x[0-9a-fA-F]{64}$/.test(input.calldataHash as string)) throw new PriorSealError('INVALID_INTENT', 'calldataHash must be a 32-byte hex value');
  const intent = { schema, ...(exactCall ? { executionProfile: String(executionProfile) } : {}), intentId: protocolId(input.intentId, 'intentId'), chainId: chainId(input.chainId), ...(chainIds ? { chainIds: chainIds.map(chainId) } : {}), action: protocolId(input.action, 'action'), asset: String(input.asset), amount: uintString(input.amount, 'amount'), sender: evmAddress(input.sender, 'sender'), recipient: evmAddress(input.recipient, 'recipient'), validUntil: unixSeconds(input.validUntil, 'validUntil'), nonce: uintString(input.nonce ?? '0', 'nonce'), ...(input.callTarget != null ? { callTarget: evmAddress(input.callTarget, 'callTarget') } : {}), ...(input.calldataHash != null ? { calldataHash: (input.calldataHash as string).toLowerCase() } : {}), ...(input.transactionValue != null ? { transactionValue: uintString(input.transactionValue, 'transactionValue') } : {}), ...(erc4337 ? { entryPoint: evmAddress(String(input.entryPoint), 'entryPoint'), entryPointCodeHash: String(input.entryPointCodeHash).toLowerCase(), entryPointVersion: String(input.entryPointVersion), userOperationHash: String(input.userOperationHash).toLowerCase(), ...(safe4337Call ? { accountCallProfile: 'safe-4337.v1', accountCallTarget: evmAddress(String(input.accountCallTarget), 'accountCallTarget'), accountCallValue: uintString(input.accountCallValue, 'accountCallValue'), accountCallDataHash: String(input.accountCallDataHash).toLowerCase() } : {}), ...(eip7702 ? { eip7702: { delegateAddress: evmAddress(String(eip7702.delegateAddress), 'intent.eip7702.delegateAddress'), delegateCodeHash: (eip7702.delegateCodeHash as string).toLowerCase(), ...(eip7702.authorizationTupleHash != null ? { authorizationTupleHash: (eip7702.authorizationTupleHash as string).toLowerCase() } : {}) } } : {}) } : {}), ...(contextCommitments ? { contextCommitments } : {}), ...(normalizedConstraints ? { constraints: normalizedConstraints } : {}) };
  const assetMatch = /^eip155:([1-9][0-9]*)\/(native|erc20:0x[0-9a-fA-F]{40})$/.exec(intent.asset);
  if (!assetMatch) throw new PriorSealError('INVALID_ASSET', 'asset must be eip155:<chain>/native or eip155:<chain>/erc20:<address>');
  if (Number(assetMatch[1]) !== intent.chainId) throw new PriorSealError('INVALID_ASSET', 'asset chain must match intent.chainId');
  return { ...intent, intentHash: hashJson(intent) } as BuiltIntent;
}

function buildHyperliquidSpotIocIntent(input: Record<string, unknown>) {
  if (input.chainId !== 0 || input.chainRef !== HYPERLIQUID_MAINNET_CHAIN_REF) throw new PriorSealError('INVALID_CHAIN_ID', 'Hyperliquid Core intents must identify hyperliquid:mainnet');
  if (input.hyperliquidOrder == null) throw new PriorSealError('INVALID_HYPERLIQUID_ORDER', 'Hyperliquid IOC intents require hyperliquidOrder');
  const order = normalizeHyperliquidSpotIocOrder(input.hyperliquidOrder);
  const sender = normalizeHyperliquidAccount(input.sender, 'sender');
  const recipient = normalizeHyperliquidAccount(input.recipient, 'recipient');
  if (sender !== recipient) throw new PriorSealError('INVALID_HYPERLIQUID_ORDER', 'Hyperliquid IOC sender and recipient must identify the same account');
  const nonce = normalizeHyperliquidNonce(input.nonce);
  if (BigInt(nonce) >= BigInt(order.expiresAfter)) throw new PriorSealError('INVALID_HYPERLIQUID_ORDER', 'Hyperliquid order expiry must be later than its nonce');
  if (BigInt(order.expiresAfter) - BigInt(nonce) > BigInt(HYPERLIQUID_MAX_SPOT_IOC_LIFETIME_MS)) throw new PriorSealError('INVALID_HYPERLIQUID_ORDER', `Hyperliquid IOC expiry must be within ${HYPERLIQUID_MAX_SPOT_IOC_LIFETIME_MS}ms of its nonce`);
  const validUntil = unixSeconds(input.validUntil, 'validUntil');
  if (validUntil > Math.floor(order.expiresAfter / 1000)) throw new PriorSealError('INVALID_HYPERLIQUID_ORDER', 'PriorSeal validity must not outlive Hyperliquid order expiry');
  if (hyperliquidSpotAssetId(String(input.asset ?? '')) !== order.assetId) throw new PriorSealError('INVALID_ASSET', 'Hyperliquid asset must match hyperliquidOrder.assetId');
  if (input.chainIds != null || input.callTarget != null || input.calldataHash != null || input.transactionValue != null || input.entryPoint != null || input.entryPointCodeHash != null || input.entryPointVersion != null || input.userOperationHash != null || input.accountCallProfile != null || input.accountCallTarget != null || input.accountCallValue != null || input.accountCallDataHash != null || input.eip7702 != null || input.solanaTransaction != null) throw new PriorSealError('INVALID_INTENT', 'EVM, ERC-4337, and Solana fields are not valid in a Hyperliquid IOC intent');
  const constraints = input.constraints == null ? undefined : assertOnlyFields(input.constraints, ['minConfirmations', 'maxGasUsed', 'maxToleratedReorgDepth', 'finalityRequirement'], 'intent.constraints');
  if (constraints?.maxGasUsed != null) throw new PriorSealError('INVALID_CONSTRAINT', 'Hyperliquid IOC intents do not support maxGasUsed');
  if (constraints?.finalityRequirement === 'RPC_FINALIZED') throw new PriorSealError('INVALID_CONSTRAINT', 'Hyperliquid IOC intents support confirmed observation only');
  if (constraints?.minConfirmations != null && (!Number.isSafeInteger(Number(constraints.minConfirmations)) || Number(constraints.minConfirmations) < 0 || Number(constraints.minConfirmations) > 1)) throw new PriorSealError('INVALID_CONSTRAINT', 'Hyperliquid IOC minConfirmations must be 0 or 1');
  if (constraints?.maxToleratedReorgDepth != null && (typeof constraints.maxToleratedReorgDepth !== 'number' || constraints.maxToleratedReorgDepth !== 0)) throw new PriorSealError('INVALID_CONSTRAINT', 'Hyperliquid IOC maxToleratedReorgDepth must be 0');
  const normalizedConstraints = constraints === undefined ? undefined : {
    ...(constraints.minConfirmations != null ? { minConfirmations: constraints.minConfirmations as number | string } : {}),
    ...(constraints.maxToleratedReorgDepth != null ? { maxToleratedReorgDepth: 0 } : {}),
    ...(constraints.finalityRequirement != null ? { finalityRequirement: 'CONFIRMATIONS' as const } : {}),
  };
  const intent = {
    schema: EXACT_CALL_INTENT_SCHEMA,
    executionProfile: HYPERLIQUID_SPOT_IOC_INTENT_PROFILE,
    intentId: protocolId(input.intentId, 'intentId'),
    chainId: 0,
    chainRef: HYPERLIQUID_MAINNET_CHAIN_REF,
    action: HYPERLIQUID_SPOT_IOC_ACTION,
    asset: String(input.asset),
    amount: uintString(input.amount, 'amount'),
    sender,
    recipient,
    validUntil,
    nonce,
    hyperliquidOrder: order,
    ...(input.contextCommitments ? { contextCommitments: normalizeContextCommitments(input.contextCommitments, true) } : {}),
    ...(normalizedConstraints ? { constraints: normalizedConstraints } : {}),
  };
  return { ...intent, intentHash: hashJson(intent) } as BuiltIntent;
}

function buildHyperliquidPerpIocIntent(input: Record<string, unknown>): BuiltIntent {
  const profile = HYPERLIQUID_PERP_IOC_PROFILE;
  const expectedChainRef = HYPERLIQUID_MAINNET_CHAIN_REF;
  if (input.chainId !== 0 || (input.chainRef != null && input.chainRef !== expectedChainRef)) {
    throw new PriorSealError('INVALID_CHAIN_ID', 'Hyperliquid perp intents require hyperliquid:mainnet');
  }
  if (input.hyperliquidOrder == null) throw new PriorSealError('INVALID_HYPERLIQUID_ORDER', 'Hyperliquid IOC intents require hyperliquidOrder');
  const order = normalizeHyperliquidIocOrder(input.hyperliquidOrder, profile);
  const sender = normalizeHyperliquidAccount(input.sender, 'sender');
  const recipient = normalizeHyperliquidAccount(input.recipient, 'recipient');
  if (sender !== recipient) throw new PriorSealError('INVALID_HYPERLIQUID_ORDER', 'Hyperliquid IOC sender and recipient must identify the same account');
  const nonce = normalizeHyperliquidNonce(input.nonce);
  if (BigInt(nonce) >= BigInt(order.expiresAfter) || BigInt(order.expiresAfter) - BigInt(nonce) > BigInt(HYPERLIQUID_MAX_SPOT_IOC_LIFETIME_MS)) throw new PriorSealError('INVALID_HYPERLIQUID_ORDER', 'Hyperliquid IOC expiry must be later than its nonce and within five minutes');
  const validUntil = unixSeconds(input.validUntil, 'validUntil');
  if (validUntil > Math.floor(order.expiresAfter / 1000)) throw new PriorSealError('INVALID_HYPERLIQUID_ORDER', 'PriorSeal validity must not outlive Hyperliquid order expiry');
  const expectedAsset = `hyperliquid:mainnet/perp:${order.assetId}`;
  if (input.asset !== expectedAsset) throw new PriorSealError('INVALID_ASSET', 'Hyperliquid asset must match the selected execution profile and order assetId');
  if (input.chainIds != null || input.callTarget != null || input.calldataHash != null || input.transactionValue != null || input.entryPoint != null || input.entryPointCodeHash != null || input.entryPointVersion != null || input.userOperationHash != null || input.accountCallProfile != null || input.accountCallTarget != null || input.accountCallValue != null || input.accountCallDataHash != null || input.eip7702 != null || input.solanaTransaction != null) throw new PriorSealError('INVALID_INTENT', 'EVM, ERC-4337, and Solana fields are not valid in a Hyperliquid IOC intent');
  const constraints = input.constraints == null ? undefined : assertOnlyFields(input.constraints, ['minConfirmations', 'maxGasUsed', 'maxToleratedReorgDepth', 'finalityRequirement'], 'intent.constraints');
  if (constraints?.maxGasUsed != null) throw new PriorSealError('INVALID_CONSTRAINT', 'Hyperliquid IOC intents do not support maxGasUsed');
  if (constraints?.finalityRequirement === 'RPC_FINALIZED') throw new PriorSealError('INVALID_CONSTRAINT', 'Hyperliquid IOC intents support confirmed observation only');
  if (constraints?.minConfirmations != null && (!Number.isSafeInteger(Number(constraints.minConfirmations)) || Number(constraints.minConfirmations) < 0 || Number(constraints.minConfirmations) > 1)) throw new PriorSealError('INVALID_CONSTRAINT', 'Hyperliquid IOC minConfirmations must be 0 or 1');
  if (constraints?.maxToleratedReorgDepth != null && (typeof constraints.maxToleratedReorgDepth !== 'number' || constraints.maxToleratedReorgDepth !== 0)) throw new PriorSealError('INVALID_CONSTRAINT', 'Hyperliquid IOC maxToleratedReorgDepth must be 0');
  const normalizedConstraints = constraints === undefined ? undefined : {
    ...(constraints.minConfirmations != null ? { minConfirmations: constraints.minConfirmations as number | string } : {}),
    ...(constraints.maxToleratedReorgDepth != null ? { maxToleratedReorgDepth: 0 } : {}),
    ...(constraints.finalityRequirement != null ? { finalityRequirement: 'CONFIRMATIONS' as const } : {}),
  };
  const intent = {
    schema: EXACT_CALL_INTENT_SCHEMA, executionProfile: profile,
    intentId: protocolId(input.intentId, 'intentId'), chainId: 0, chainRef: expectedChainRef,
    action: HYPERLIQUID_PERP_IOC_ACTION,
    asset: expectedAsset, amount: uintString(input.amount, 'amount'), sender, recipient, validUntil, nonce,
    hyperliquidOrder: order,
    ...(input.contextCommitments ? { contextCommitments: normalizeContextCommitments(input.contextCommitments, true) } : {}),
    ...(normalizedConstraints ? { constraints: normalizedConstraints } : {}),
  };
  return { ...intent, intentHash: hashJson(intent) } as BuiltIntent;
}

function buildSolanaIntent(input: Record<string, unknown>) {
  if (input.chainId !== 0 || input.chainRef !== 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp') throw new PriorSealError('INVALID_CHAIN_ID', 'Solana intents must identify the Solana mainnet-beta cluster');
  if (input.solanaTransaction == null) throw new PriorSealError('INVALID_INTENT', 'Solana transaction profile requires solanaTransaction');
  const message = normalizeSolanaTransactionMessage(input.solanaTransaction);
  if (input.sender !== message.feePayer || input.recipient !== message.feePayer) throw new PriorSealError('INVALID_INTENT', 'sender and recipient must equal the transaction fee payer');
  if (input.nonce !== message.recentBlockhash) throw new PriorSealError('INVALID_INTENT', 'nonce must equal the transaction recentBlockhash');
  if (input.callTarget != null || input.calldataHash != null || input.transactionValue != null || input.entryPoint != null || input.userOperationHash != null || input.eip7702 != null) throw new PriorSealError('INVALID_INTENT', 'EVM transaction fields are not valid in a Solana transaction profile');
  const asset = String(input.asset ?? '');
  if (!/^solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp\/(?:slip44:501|spl:[1-9A-HJ-NP-Za-km-z]{32,44})$/.test(asset)) throw new PriorSealError('INVALID_ASSET', 'asset must identify a Solana mainnet SOL or SPL mint');
  const validUntil = unixSeconds(input.validUntil, 'validUntil');
  const constraints = input.constraints == null ? undefined : assertOnlyFields(input.constraints, ['minConfirmations', 'maxGasUsed', 'maxToleratedReorgDepth', 'finalityRequirement'], 'intent.constraints');
  if (constraints?.finalityRequirement === 'RPC_FINALIZED') throw new PriorSealError('INVALID_CONSTRAINT', 'Solana transaction profile currently supports confirmed commitment only');
  if (constraints?.maxGasUsed != null) uintString(constraints.maxGasUsed, 'maxGasUsed');
  if (constraints?.minConfirmations != null && (!Number.isSafeInteger(constraints.minConfirmations) || Number(constraints.minConfirmations) < 0 || Number(constraints.minConfirmations) > 1)) throw new PriorSealError('INVALID_CONSTRAINT', 'Solana confirmed commitment supports minConfirmations 0 or 1');
  if (constraints?.maxToleratedReorgDepth != null && (!Number.isSafeInteger(constraints.maxToleratedReorgDepth) || Number(constraints.maxToleratedReorgDepth) !== 0)) throw new PriorSealError('INVALID_CONSTRAINT', 'Solana confirmed commitment does not support numeric reorg-depth constraints');
  const normalizedConstraints = constraints === undefined ? undefined : {
    ...(constraints.minConfirmations != null ? { minConfirmations: constraints.minConfirmations as number } : {}),
    ...(constraints.maxGasUsed != null ? { maxGasUsed: String(constraints.maxGasUsed) } : {}),
    ...(constraints.maxToleratedReorgDepth != null ? { maxToleratedReorgDepth: constraints.maxToleratedReorgDepth as number } : {}),
    ...(constraints.finalityRequirement != null ? { finalityRequirement: constraints.finalityRequirement as 'CONFIRMATIONS' } : {}),
  };
  const intent = {
    schema: EXACT_CALL_INTENT_SCHEMA,
    executionProfile: SOLANA_TRANSACTION_INTENT_PROFILE,
    intentId: protocolId(input.intentId, 'intentId'),
    chainId: 0,
    chainRef: String(input.chainRef),
    action: 'SOLANA_TRANSACTION',
    asset,
    amount: uintString(input.amount, 'amount'),
    sender: message.feePayer,
    recipient: message.feePayer,
    validUntil,
    nonce: message.recentBlockhash,
    solanaTransaction: message,
    ...(input.contextCommitments ? { contextCommitments: normalizeContextCommitments(input.contextCommitments, true) } : {}),
    ...(normalizedConstraints ? { constraints: normalizedConstraints } : {}),
  };
  return { ...intent, intentHash: hashJson(intent) } as BuiltIntent;
}

function normalizeContextCommitments(value: unknown, exactCall: boolean): ContextCommitment[] | undefined {
  if (value == null) return undefined;
  if (!exactCall) throw new PriorSealError('INVALID_INTENT', 'contextCommitments require priorseal.intent.v2');
  if (!Array.isArray(value) || value.length < 1 || value.length > 16) throw new PriorSealError('INVALID_INTENT', 'contextCommitments must contain between 1 and 16 entries');
  const normalized = value.map((entry, index) => {
    const item = assertOnlyFields(entry, ['namespace', 'algorithm', 'digest'], `intent.contextCommitments[${index}]`);
    const namespace = protocolId(item.namespace, `contextCommitments[${index}].namespace`);
    const algorithm = String(item.algorithm ?? '').toLowerCase();
    if (!['keccak256', 'sha256'].includes(algorithm)) throw new PriorSealError('INVALID_INTENT', `contextCommitments[${index}].algorithm must be keccak256 or sha256`);
    const digest = String(item.digest ?? '').toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(digest)) throw new PriorSealError('INVALID_INTENT', `contextCommitments[${index}].digest must be a 32-byte hex value`);
    return { namespace, algorithm, digest };
  }).sort((left, right) => compareCommitmentKeys(left, right));
  if (new Set(normalized.map((entry) => `${entry.namespace}:${entry.algorithm}:${entry.digest}`)).size !== normalized.length) throw new PriorSealError('INVALID_INTENT', 'contextCommitments must not contain duplicates');
  return normalized;
}

function compareCommitmentKeys(left: ContextCommitment, right: ContextCommitment): number {
  const leftKey = `${left.namespace}:${left.algorithm}:${left.digest}`;
  const rightKey = `${right.namespace}:${right.algorithm}:${right.digest}`;
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
}
