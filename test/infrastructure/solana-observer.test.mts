import test from 'node:test';
import assert from 'node:assert/strict';
import { observeSolana } from '../../src/infrastructure/blockchain/solana/observer.mjs';
import type { SolanaTransactionMessage } from '../../src/domain/solana.mjs';

const genesisHash = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const txHash = '1'.repeat(64);
const feePayer = '11111111111111111111111111111111';
const programId = '11111111111111111111111111111111';
const blockHash = '11111111111111111111111111111111';
const lookupTable = '11111111111111111111111111111111';
const loadedAddress = '11111111111111111111111111111111';

const expected: SolanaTransactionMessage = {
  network: 'mainnet-beta',
  messageVersion: 'legacy',
  feePayer,
  recentBlockhash: blockHash,
  header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
  accountKeys: [feePayer, programId],
  addressTableLookups: [],
  loadedAddresses: { writable: [], readonly: [] },
  instructions: [{ programIdIndex: 1, accountIndexes: [0], data: '' }],
};

function transaction(message: unknown = rpcMessage()) {
  return {
    slot: 42,
    blockTime: 1_700_000_000,
    version: 'legacy',
    transaction: { signatures: [txHash], message },
    meta: { err: null, fee: 5_000, computeUnitsConsumed: 25_000, loadedAddresses: { writable: [], readonly: [] } },
  };
}

function rpcMessage() {
  return {
    header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
    accountKeys: [feePayer, programId],
    recentBlockhash: blockHash,
    instructions: [{ programIdIndex: 1, accounts: [0], data: '' }],
    addressTableLookups: [],
  };
}

function createObserver({
  genesis = genesisHash,
  status = { slot: 42, confirmations: 1, err: null, confirmationStatus: 'confirmed' },
  observed = transaction(),
  block = { blockhash: blockHash },
}: {
  genesis?: string;
  status?: unknown;
  observed?: unknown;
  block?: unknown;
} = {}) {
  const calls: string[] = [];
  const fetcher: typeof fetch = async (_input, init) => {
    const request = JSON.parse(String(init?.body)) as { method: string };
    calls.push(request.method);
    const result = request.method === 'getGenesisHash' ? genesis
      : request.method === 'getSignatureStatuses' ? { value: [status] }
      : request.method === 'getTransaction' ? observed
      : request.method === 'getBlock' ? block
      : undefined;
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 'priorseal-solana-observer', result }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return {
    calls,
    observe: (overrides: { expectedTransaction?: SolanaTransactionMessage; confirmations?: number; finalityRequirement?: 'CONFIRMATIONS' | 'RPC_FINALIZED' } = {}) => observeSolana({
      chainId: 0,
      txHash,
      rpcUrls: ['https://solana-rpc.example.test'],
      expectedTransaction: overrides.expectedTransaction ?? expected,
      confirmations: overrides.confirmations ?? 1,
      finalityRequirement: overrides.finalityRequirement ?? 'CONFIRMATIONS',
      fetcher,
    }),
  };
}

const hasCode = (error: unknown, code: string) => typeof error === 'object' && error !== null && 'code' in error && error.code === code;

test('Solana observer matches the complete compiled message and reports confirmed execution separately', async () => {
  const fixture = createObserver();
  const observed = await fixture.observe();
  assert.equal(observed.status, 'CONFIRMED');
  assert.equal(observed.finalityState, 'CONFIRMED');
  assert.ok('solanaTransaction' in observed);
  if (!('solanaTransaction' in observed)) return;
  assert.deepEqual(observed.solanaTransaction, expected);
  assert.equal('complianceHint' in observed, false);
});

test('Solana observer reports a message mismatch without treating execution confirmation as authorization compliance', async () => {
  const fixture = createObserver({ observed: transaction({ ...rpcMessage(), instructions: [{ programIdIndex: 1, accounts: [0], data: '2' }] }) });
  const observed = await fixture.observe();
  assert.equal(observed.status, 'CONFIRMED');
  assert.ok('complianceHint' in observed);
  if (!('complianceHint' in observed)) return;
  assert.equal(observed.complianceHint, 'SOLANA_MESSAGE_MISMATCH');
  assert.equal('complianceStatus' in observed, false);
});

test('Solana v0 matching includes address-table lookups and resolved loaded addresses', async () => {
  const expectedV0: SolanaTransactionMessage = {
    ...expected,
    messageVersion: 'v0',
    addressTableLookups: [{ accountKey: lookupTable, writableIndexes: [1], readonlyIndexes: [] }],
    loadedAddresses: { writable: [loadedAddress], readonly: [] },
    instructions: [{ programIdIndex: 1, accountIndexes: [0, 2], data: '2' }],
  };
  const message = { ...rpcMessage(), addressTableLookups: [{ accountKey: lookupTable, writableIndexes: [1], readonlyIndexes: [] }], instructions: [{ programIdIndex: 1, accounts: [0, 2], data: '2' }] };
  const observedTx = { ...transaction(message), version: 0, meta: { err: null, fee: 5_000, computeUnitsConsumed: 25_000, loadedAddresses: { writable: [loadedAddress], readonly: [] } } };
  const fixture = createObserver({ observed: observedTx });
  const observed = await fixture.observe({ expectedTransaction: expectedV0 });
  assert.ok('solanaTransaction' in observed);
  if (!('solanaTransaction' in observed)) return;
  assert.deepEqual(observed.solanaTransaction, expectedV0);
  assert.equal('complianceHint' in observed, false);
});

test('processed Solana transactions remain pending until the requested confirmation state is reached', async () => {
  const fixture = createObserver({ status: { slot: 42, confirmations: 0, err: null, confirmationStatus: 'processed' } });
  const observed = await fixture.observe();
  assert.equal(observed.status, 'PENDING');
  assert.equal(observed.finalityState, 'INSUFFICIENT_FINALITY');
  assert.equal(observed.confirmations, 0);
});

test('confirmed Solana transaction errors are reported as reverted executions', async () => {
  const err = { InstructionError: [0, { Custom: 1 }] };
  const fixture = createObserver({
    status: { slot: 42, confirmations: 1, err, confirmationStatus: 'confirmed' },
    observed: { ...transaction(), meta: { err, fee: 5_000, computeUnitsConsumed: 25_000, loadedAddresses: { writable: [], readonly: [] } } },
  });
  const observed = await fixture.observe();
  assert.equal(observed.status, 'REVERTED');
  assert.equal(observed.finalityState, 'CONFIRMED');
});

test('Solana observer rejects conflicting transaction metadata and status results', async () => {
  const fixture = createObserver({
    status: { slot: 42, confirmations: 1, err: null, confirmationStatus: 'confirmed' },
    observed: { ...transaction(), meta: { err: { InstructionError: [0, 'Custom'] }, fee: 5_000, computeUnitsConsumed: 25_000, loadedAddresses: { writable: [], readonly: [] } } },
  });
  await assert.rejects(() => fixture.observe(), (error: unknown) => hasCode(error, 'RPC_INVALID_RESPONSE'));
});

test('Solana observer rejects a non-mainnet RPC and an RPC transaction with a different signature', async () => {
  const wrongCluster = createObserver({ genesis: 'wrong-genesis' });
  await assert.rejects(() => wrongCluster.observe(), (error: unknown) => hasCode(error, 'SOLANA_CLUSTER_MISMATCH'));

  const wrongSignature = createObserver({ observed: { ...transaction(), transaction: { signatures: ['2'.repeat(64)], message: rpcMessage() } } });
  await assert.rejects(() => wrongSignature.observe(), (error: unknown) => hasCode(error, 'RPC_INVALID_RESPONSE'));
});

test('Solana finalized RPC policy stays unavailable instead of claiming a final match', async () => {
  const fixture = createObserver();
  const observed = await fixture.observe({ finalityRequirement: 'RPC_FINALIZED' });
  assert.equal(observed.status, 'PENDING');
  assert.equal(observed.executionDataAvailable, false);
  assert.deepEqual(fixture.calls, []);
});
