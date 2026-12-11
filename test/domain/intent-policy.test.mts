import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIntent } from '../../src/domain/intent.mjs';
import { evaluateAuthorizationPolicy, evaluateIntentPolicy, evaluateNewIntentPolicyCompatibility } from '../../src/domain/intent-policy.mjs';
import { parsePolicyDocument } from '../../src/infrastructure/policy/file-policy-provider.mjs';
const intent = { chainId: 8453, action: 'TRANSFER', asset: 'native', amount: '100', sender: '0xaa', recipient: '0xbb', validUntil: 1100 };
test('policy permits an allowlisted intent', () => { const result = evaluateIntentPolicy(intent, { policyId: 'agent-action-v1', allowedChainIds: [8453], allowedActions: ['TRANSFER'], allowedAssets: ['native'], allowedRecipients: ['0xbb'], maxAmount: '1000', maxValiditySeconds: 200 }, 1000); assert.equal(result.allowed, true); assert.deepEqual(result.reasonCodes, []); });
test('policy rejects with stable reason codes', () => { const result = evaluateIntentPolicy(intent, { allowedChainIds: [1], allowedRecipients: ['0xcc'], maxAmount: '10' }, 1000); assert.equal(result.allowed, false); assert.deepEqual(result.reasonCodes, ['POLICY_CHAIN_NOT_ALLOWED', 'POLICY_RECIPIENT_NOT_ALLOWED', 'POLICY_AMOUNT_EXCEEDED']); });
test('policy can require a signed minimum confirmation threshold', () => {
  assert.deepEqual(evaluateIntentPolicy({ ...intent, constraints: { minConfirmations: 2 } }, { minConfirmations: 12 }, 1000).reasonCodes, ['POLICY_MIN_CONFIRMATIONS_REQUIRED']);
  assert.equal(evaluateIntentPolicy({ ...intent, constraints: { minConfirmations: 12 } }, { minConfirmations: 12 }, 1000).allowed, true);
});
test('policy can require finalized-block observation and a signed reorg buffer', () => {
  const policy = { finalityRequirement: 'RPC_FINALIZED', maxToleratedReorgDepth: 2 };
  assert.deepEqual(parsePolicyDocument(policy), policy);
  assert.throws(() => parsePolicyDocument({ ...policy, maxToleratedReorgDepth: 10_000 }));
  assert.deepEqual(evaluateIntentPolicy(intent, policy, 1000).reasonCodes, ['POLICY_FINALIZED_BLOCK_REQUIRED', 'POLICY_REORG_BUFFER_REQUIRED']);
  assert.equal(evaluateIntentPolicy({ ...intent, constraints: { finalityRequirement: 'RPC_FINALIZED', maxToleratedReorgDepth: 2 } }, policy, 1000).allowed, true);
});
test('authorization policy binds a user principal identity to its account type', () => {
  const account = `0x${'a'.repeat(40)}`;
  const authorization = { intent, principal: { id: 'user-1', type: 'user', account }, authorizer: { type: 'eip1271' } };
  const policy = { principals: [{ id: 'user-1', type: 'user', account, authorizerType: 'eip1271' }] };
  assert.equal(evaluateAuthorizationPolicy(authorization, policy, 1000).allowed, true);
  assert.deepEqual(evaluateAuthorizationPolicy({ ...authorization, principal: { ...authorization.principal, id: 'lookalike' } }, policy, 1000).reasonCodes, ['POLICY_PRINCIPAL_NOT_ALLOWED']);
});

test('new policy documents reject organization principal entries', () => {
  assert.throws(() => parsePolicyDocument({ principals: [{ id: 'legacy-org', type: 'organization', account: `0x${'a'.repeat(40)}`, authorizerType: 'eip1271' }] }), /must identify a user principal/);
});

test('authorization policy can require the authorizer and executor to be distinct', () => {
  const authorizer = `0x${'a'.repeat(40)}`;
  const executor = `0x${'b'.repeat(40)}`;
  const authorization = {
    intent,
    principal: { id: 'operator', type: 'user', account: authorizer },
    authorizer: { type: 'eip712', address: authorizer },
    delegate: { agentId: 'agent', executor },
  };
  const policy = { requireDistinctAuthorizerAndExecutor: true };
  assert.equal(evaluateAuthorizationPolicy(authorization, policy, 1000).allowed, true);
  assert.deepEqual(
    evaluateAuthorizationPolicy({ ...authorization, delegate: { agentId: 'agent', executor: authorizer } }, policy, 1000).reasonCodes,
    ['POLICY_AUTHORIZER_EXECUTOR_NOT_DISTINCT'],
  );
});

test('runtime policy evaluation fails closed on malformed restrictions', () => {
  assert.deepEqual(evaluateIntentPolicy(intent, { allowedRecipients: '0xcc' }, 1000).reasonCodes, ['POLICY_INVALID']);
  assert.deepEqual(evaluateAuthorizationPolicy({ intent, principal: { id: 'user', type: 'user', account: '0xaa' }, authorizer: { type: 'eip712' } }, { principals: 'everyone' }, 1000).reasonCodes, ['POLICY_INVALID']);
  assert.deepEqual(evaluateIntentPolicy(intent, { requireDistinctAuthorizerAndExecutor: 'yes' }, 1000).reasonCodes, ['POLICY_INVALID']);
});

test('new exact-call authorizations reject policies that imply unenforced transfer semantics', () => {
  const exact = { ...intent, executionProfile: 'priorseal.execution-profile.exact-call.v1' };
  assert.deepEqual(evaluateNewIntentPolicyCompatibility(exact, { allowedChainIds: [8453], minConfirmations: 12 }), { allowed: true, reasonCodes: [] });
  assert.deepEqual(evaluateNewIntentPolicyCompatibility(exact, { maxAmount: '100' }), { allowed: false, reasonCodes: ['POLICY_EXACT_CALL_SEMANTICS_UNSUPPORTED'] });
  assert.deepEqual(evaluateNewIntentPolicyCompatibility(exact, { allowedAssets: [] }), { allowed: false, reasonCodes: ['POLICY_EXACT_CALL_SEMANTICS_UNSUPPORTED'] });
  assert.deepEqual(evaluateNewIntentPolicyCompatibility(exact, { allowedRecipients: [] }), { allowed: false, reasonCodes: ['POLICY_EXACT_CALL_SEMANTICS_UNSUPPORTED'] });
});

test('new authorization flows reject execution chains outside the deployment registry', () => {
  assert.deepEqual(evaluateNewIntentPolicyCompatibility({ ...intent, chainId: 999 }, {}, [1, 8453]), { allowed: false, reasonCodes: ['POLICY_EXECUTION_CHAIN_UNSUPPORTED'] });
  assert.deepEqual(evaluateNewIntentPolicyCompatibility({ ...intent, chainId: 8453 }, {}, [1, 8453]), { allowed: true, reasonCodes: [] });
});

test('new EVM and Solana intent profiles cannot cross chain-family boundaries', () => {
  const evmIntent = { ...intent, intentId: 'chain-family-evm', nonce: '0' };
  assert.throws(() => buildIntent({ ...evmIntent, chainId: 0 }), /positive EIP-155 chain ID/);
  assert.throws(() => buildIntent({ ...evmIntent, chainRef: 'hyperliquid:mainnet' }), /chainRef must match its EIP-155 chainId/);
  assert.throws(() => buildIntent({ ...evmIntent, executionProfile: 'priorseal.execution-profile.solana-transaction.v2', action: 'SOLANA_TRANSACTION', chainRef: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' }), /Solana mainnet-beta cluster/);
});

test('solana transaction intents admit by CAIP-2 chain reference', () => {
  const solanaIntent = { ...intent, chainId: 0, chainRef: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', action: 'SOLANA_TRANSACTION', asset: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/spl:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' };
  const policy = { policyId: 'priorseal-public-beta-v2', allowedChainIds: ['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'], allowedActions: ['SOLANA_TRANSACTION'] };
  assert.deepEqual(parsePolicyDocument(policy), policy);
  assert.deepEqual(evaluateIntentPolicy(solanaIntent, policy, 1000).reasonCodes, []);
  assert.equal(evaluateIntentPolicy(solanaIntent, policy, 1000).allowed, true);
  assert.deepEqual(evaluateIntentPolicy({ ...solanaIntent, chainRef: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1' }, policy, 1000).reasonCodes, ['POLICY_CHAIN_NOT_ALLOWED']);
  assert.deepEqual(evaluateIntentPolicy({ ...solanaIntent, action: 'TRANSFER' }, policy, 1000).reasonCodes, ['POLICY_ACTION_NOT_ALLOWED']);
  assert.deepEqual(evaluateIntentPolicy({ ...solanaIntent, chainRef: undefined }, policy, 1000).reasonCodes, ['POLICY_CHAIN_NOT_ALLOWED']);
  assert.throws(() => parsePolicyDocument({ ...policy, allowedChainIds: [0] }));
});

test('legacy policy secrets discard retired HyperEVM and Hyperliquid entries while keeping supported restrictions', () => {
  const solana = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
  const policy = parsePolicyDocument({
    policyId: 'priorseal-public-beta-v4',
    allowedChainIds: [1, 56, 8453, 42161, 999, solana, 'hyperliquid:mainnet'],
    allowedActions: ['TRANSFER', 'CONTRACT_CALL', 'SOLANA_TRANSACTION', 'HYPERLIQUID_SPOT_IOC_ORDER'],
  });
  assert.deepEqual(policy, {
    policyId: 'priorseal-public-beta-v4',
    allowedChainIds: [1, 56, 8453, 42161, solana],
    allowedActions: ['TRANSFER', 'CONTRACT_CALL', 'SOLANA_TRANSACTION'],
  });
});

test('legacy policy secrets fail closed when an allowlist contains only retired entries', () => {
  assert.throws(() => parsePolicyDocument({ allowedChainIds: [999, 'hyperliquid:mainnet'] }), /contains only retired entries/);
  assert.throws(() => parsePolicyDocument({ allowedActions: ['HYPERLIQUID_SPOT_IOC_ORDER'] }), /contains only retired entries/);
});
