import test from 'node:test';
import assert from 'node:assert/strict';
import { createRpcClient } from '../../src/infrastructure/blockchain/evm/rpc-client.mjs';

test('RPC client retries invalid envelopes and returns a valid JSON-RPC result', async () => {
  let calls = 0;
  const metrics = { errors: 0, ok: 0, increment() { this.errors += 1; }, timing() { this.ok += 1; } };
  const client = createRpcClient({ retries: 1, sleep: async () => {}, metrics, fetchImpl: async () => new Response(JSON.stringify(calls++ === 0 ? { jsonrpc: '2.0', id: 2, result: 'wrong-id' } : { jsonrpc: '2.0', id: 1, result: '0x2105' }), { headers: { 'content-type': 'application/json' } }) });
  assert.equal(await client.call('https://rpc.invalid/secret', 'eth_chainId', []), '0x2105');
  assert.equal(calls, 2);
  assert.equal(metrics.errors, 1);
  assert.equal(metrics.ok, 1);
});

test('RPC client emits latency and error telemetry without a duplicate request-count entry', async () => {
  let requestCounts = 0;
  const timings: Array<{ metric: string; tags: Record<string, string> }> = [];
  const errors: Array<{ metric: string; tags: Record<string, string> }> = [];
  let calls = 0;
  const client = createRpcClient({
    retries: 1,
    sleep: async () => {},
    metrics: {
      count: () => { requestCounts += 1; },
      timing: (metric, _duration, tags) => timings.push({ metric, tags }),
      increment: (metric, tags) => errors.push({ metric, tags }),
    },
    fetchImpl: async () => new Response(JSON.stringify(calls++ === 0 ? { jsonrpc: '2.0', id: 1, error: { code: -1, message: 'retry' } } : { jsonrpc: '2.0', id: 1, result: '0x8f' })),
  });
  await client.call('https://rpc.example.invalid/secret', 'eth_chainId', [], undefined, { chain: 'eip155:143', operation: 'execution_observation', workflow: 'execution_observation', endpoint: '1', ...({ ignored: 'https://rpc.example.invalid/secret' } as Record<string, string>) });
  assert.equal(requestCounts, 0);
  assert.deepEqual(timings, [
    { metric: 'priorseal_rpc_latency_ms', tags: { method: 'eth_chainId', outcome: 'ok', attempt: '2', chain: 'eip155:143', operation: 'execution_observation', workflow: 'execution_observation', endpoint: '1' } },
  ]);
  assert.deepEqual(errors, [
    { metric: 'priorseal_rpc_errors_total', tags: { method: 'eth_chainId', code: 'RPC_REMOTE_ERROR', attempt: '1', chain: 'eip155:143', operation: 'execution_observation', workflow: 'execution_observation', endpoint: '1' } },
  ]);
});

test('RPC client converts fetch failures to a stable non-sensitive error', async () => {
  const client = createRpcClient({ retries: 0, fetchImpl: async () => { throw new Error('https://rpc.invalid/private-token'); } });
  await assert.rejects(() => client.call('https://rpc.invalid/private-token', 'eth_chainId', []), (error: unknown) => error instanceof Error && 'code' in error && error.code === 'RPC_FAILURE' && !error.message.includes('private-token'));
});

test('RPC client rejects malformed result and contradictory JSON-RPC envelopes', async () => {
  for (const body of [
    { jsonrpc: '2.0', id: 1 },
    { jsonrpc: '2.0', id: 1, result: '0x2105', error: { code: -1, message: 'contradictory' } },
    { jsonrpc: '2.0', id: 1, result: { chainId: '0x2105' } },
    { jsonrpc: '2.0', id: 1, result: null },
  ]) {
    const client = createRpcClient({ retries: 0, fetchImpl: async () => Response.json(body) });
    await assert.rejects(() => client.call('https://rpc.invalid', 'eth_chainId', []), (error: unknown) => error instanceof Error && 'code' in error && error.code === 'RPC_INVALID_RESPONSE');
  }
});

test('RPC client validates the transaction and receipt shapes before returning typed data', async () => {
  for (const [method, result] of [
    ['eth_getTransactionByHash', { hash: `0x${'1'.repeat(64)}`, nonce: null }],
    ['eth_getTransactionReceipt', { status: '0x1', blockNumber: '0xa', gasUsed: '0x1', blockHash: null }],
    ['eth_getBlockByHash', { timestamp: { hex: '0x1' } }],
    ['eth_call', 'not-hex'],
    ['eth_getStorageAt', '0x1'],
    ['debug_traceTransaction', null],
    ['debug_traceTransaction', { '0x1234': { code: '0x6000' } }],
  ] as const) {
    const client = createRpcClient({ retries: 0, fetchImpl: async () => Response.json({ jsonrpc: '2.0', id: 1, result }) });
    await assert.rejects(() => client.call('https://rpc.invalid', method, []), (error: unknown) => error instanceof Error && 'code' in error && error.code === 'RPC_INVALID_RESPONSE');
  }
});

test('RPC client rejects invalid retry and timeout settings before network use', () => {
  for (const options of [{ retries: -1 }, { retries: 0.5 }, { timeoutMs: 0 }, { timeoutMs: Infinity }]) {
    assert.throws(() => createRpcClient(options), TypeError);
  }
});

test('RPC client does not send a pre-aborted request or retry after cancellation', async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const client = createRpcClient({ retries: 2, fetchImpl: async () => { calls += 1; return Response.json({ jsonrpc: '2.0', id: 1, result: '0x1' }); } });
  await assert.rejects(() => client.call('https://rpc.invalid', 'eth_chainId', [], controller.signal), (error: unknown) => error instanceof Error && 'code' in error && error.code === 'REQUEST_ABORTED');
  assert.equal(calls, 0);
});

test('RPC client reports malformed response JSON as invalid wire data', async () => {
  const client = createRpcClient({ retries: 0, fetchImpl: async () => new Response('{broken', { headers: { 'content-type': 'application/json' } }) });
  await assert.rejects(() => client.call('https://rpc.invalid', 'eth_chainId', []), (error: unknown) => error instanceof Error && 'code' in error && error.code === 'RPC_INVALID_RESPONSE');
});

test('RPC client interrupts retry backoff when its caller cancels', async () => {
  const controller = new AbortController();
  let calls = 0;
  const client = createRpcClient({
    retries: 2,
    fetchImpl: async () => { calls += 1; throw new Error('offline'); },
    sleep: () => new Promise(() => {}),
  });
  const pending = client.call('https://rpc.invalid', 'eth_chainId', [], controller.signal);
  setTimeout(() => controller.abort(), 0);
  await assert.rejects(pending, (error: unknown) => error instanceof Error && 'code' in error && error.code === 'REQUEST_ABORTED');
  assert.equal(calls, 1);
});
