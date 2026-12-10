import test from 'node:test';
import assert from 'node:assert/strict';
import { deploymentCapabilities } from '../../src/application/capabilities.mjs';

const base = {
  issuer: 'test', audience: 'test', keyConfigured: true, proofMode: 'issuer', timestampConfigured: false,
  witnessConfigured: false, anchorConfigured: false, rpcChainIds: [8453], store: {}, now: 1_700_000_000_000,
};

test('EVM capability discovery advertises only transfer and exact-call authorization profiles', async () => {
  const capabilities = await deploymentCapabilities({
    ...base,
    policy: { allowedChainIds: [8453], allowedActions: ['TRANSFER', 'CONTRACT_CALL'] },
  });
  assert.deepEqual(capabilities.chains, [8453]);
  assert.deepEqual(capabilities.executionProfiles, ['priorseal.intent.v1', 'priorseal.execution-profile.exact-call.v1']);
  assert.deepEqual(capabilities.authorizers, ['eip712']);
  assert.equal(capabilities.workflowReady, true);
  assert.deepEqual(capabilities.stageCoverage[0]?.stages, {
    seal: { status: 'configured', authorizers: ['eip712'], proofMode: 'issuer' },
    witness: { status: 'configured', profile: 'evm_transaction_observation' },
    match: { status: 'configured', profile: 'authorization_execution_field_match.v1' },
    review: { status: 'configured', profile: 'priorseal.evidence-profile.evm.v1' },
  });
  assert.equal('erc4337EntryPoints' in capabilities, false);
  assert.equal('safe4337Trust' in capabilities, false);
  assert.equal('eip7702Delegates' in capabilities, false);
  assert.equal(JSON.stringify(capabilities).toLowerCase().includes('hyperliquid'), false);
});

test('EIP-1271 appears only when an EVM contract verifier and that chain RPC are configured', async () => {
  const absent = await deploymentCapabilities({
    ...base,
    contractSignatureConfigured: true,
    rpcChainIds: [],
    policy: { allowedChainIds: [8453], allowedActions: ['TRANSFER'] },
  });
  assert.deepEqual(absent.authorizers, ['eip712']);

  const present = await deploymentCapabilities({
    ...base,
    contractSignatureConfigured: true,
    policy: { allowedChainIds: [8453], allowedActions: ['TRANSFER'] },
  });
  assert.deepEqual(present.authorizers, ['eip712', 'eip1271']);
});

test('Witness reports execution observation configuration independently of ordering proof mode', async () => {
  const capabilities = await deploymentCapabilities({
    ...base,
    proofMode: 'witness-quorum',
    witnessConfigured: false,
    policy: { allowedChainIds: [8453], allowedActions: ['TRANSFER'] },
  });
  assert.equal(capabilities.stageCoverage[0]?.stages.witness.status, 'configured');
  assert.equal(capabilities.stageCoverage[0]?.stages.match.status, 'configured');
  assert.equal(capabilities.stageCoverage[0]?.stages.seal.proofMode, 'unavailable');
  assert.equal(capabilities.workflowReady, false);
});

test('Solana capability describes the complete compiled transaction profile only', async () => {
  const capabilities = await deploymentCapabilities({
    ...base,
    rpcChainIds: [0],
    policy: { allowedChainIds: [0], allowedActions: ['SOLANA_TRANSACTION'], minConfirmations: 1, maxToleratedReorgDepth: 0 },
  });
  assert.deepEqual(capabilities.chains, [0]);
  assert.deepEqual(capabilities.networks, ['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp']);
  assert.deepEqual(capabilities.executionProfiles, ['priorseal.execution-profile.solana-transaction.v2']);
  assert.deepEqual(capabilities.authorizers, ['solana-ed25519']);
  assert.equal(capabilities.workflowReady, true);
  assert.equal(capabilities.stageCoverage[0]?.stages.witness.profile, 'solana_transaction_observation');
  assert.equal(capabilities.stageCoverage[0]?.stages.match.profile, 'authorization_execution_field_match.v1');
});

test('Solana capability stays unavailable when configured finality exceeds the supported observer', async () => {
  const capabilities = await deploymentCapabilities({
    ...base,
    rpcChainIds: [0],
    policy: { allowedChainIds: [0], allowedActions: ['SOLANA_TRANSACTION'], finalityRequirement: 'RPC_FINALIZED' },
  });
  assert.deepEqual(capabilities.executionProfiles, []);
  assert.equal(capabilities.workflowReady, false);
});
