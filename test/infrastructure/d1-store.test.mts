import test from 'node:test';
import assert from 'node:assert/strict';
import { createD1Store, pruneExpiredIdempotencyRecords } from '../../src/infrastructure/persistence/d1-store.mjs';
import { createMemoryStore } from '../../src/infrastructure/persistence/memory-store.mjs';
import type { ObservationJob } from '../../src/application/observations/observation-worker.mjs';
import { buildX402PaymentLedgerEvent } from '../../src/domain/x402-payment-ledger.mjs';
import { authorizeIntent, authorizationTypedData, buildAuthorization } from '../../src/index.mjs';
import { testD1 } from '../support/d1.mjs';
import { generateKeyPairSync } from 'node:crypto';
import { privateKeyToAccount } from 'viem/accounts';

const txHash = `0x${'a'.repeat(64)}`;
const sender = `0x${'b'.repeat(40)}`;
const recipient = `0x${'c'.repeat(40)}`;
const x402LedgerContext = {
  payload: { x402Version: 2 as const, accepted: { scheme: 'exact' as const, network: 'eip155:8453', amount: '10000', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', payTo: `0x${'b'.repeat(40)}`, maxTimeoutSeconds: 300, extra: { name: 'USD Coin', version: '2' } }, payload: { opaque: 'payment' } },
  requirement: { scheme: 'exact' as const, network: 'eip155:8453', amount: '10000', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', payTo: `0x${'b'.repeat(40)}`, maxTimeoutSeconds: 300, extra: { name: 'USD Coin', version: '2' } },
};

async function acceptTestAuthorization(store: ReturnType<typeof createD1Store>, authorizationNonce: string) {
  const account = privateKeyToAccount(`0x${'1'.repeat(64)}`);
  const draft = buildAuthorization({ intent: { intentId: 'execution-binding', chainId: 8453, action: 'TRANSFER', asset: 'eip155:8453/native', amount: '10', sender, recipient, validUntil: 2_000, nonce: '7' }, principal: { type: 'user', id: 'user-1', account: account.address }, authorizer: { type: 'eip712', address: account.address }, delegate: { agentId: 'agent-1', executor: sender }, issuedAt: 1_000, expiresAt: 2_000, authorizationNonce, maxUses: '1', audience: 'priorseal', policyHash: `0x${'0'.repeat(64)}` });
  const authorization = buildAuthorization({ ...draft, signature: await account.signTypedData(authorizationTypedData(draft)) });
  const keys = generateKeyPairSync('ed25519');
  await authorizeIntent({ input: authorization, store, privateKeyPem: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), issuer: 'test', keyId: 'key-1', now: () => 1_001_000 });
  return authorization;
}

test('D1 prunes a bounded batch of expired idempotency responses and retains live ones', async () => {
  const fixture = testD1();
  try {
    const insert = fixture.sqlite.prepare('INSERT INTO idempotency_records (scope,idempotency_key,request_hash,response_json,expires_at) VALUES (?,?,?,?,?)');
    insert.run('scope', 'expired-1', 'hash-1', '{"ok":1}', 999);
    insert.run('scope', 'expired-2', 'hash-2', '{"ok":2}', 999);
    insert.run('scope', 'expired-3', 'hash-3', '{"ok":3}', 999);
    insert.run('scope', 'live', 'hash-4', '{"ok":4}', 1001);

    assert.equal(await pruneExpiredIdempotencyRecords(fixture.database, 1000, 2), 2);
    assert.deepEqual(
      fixture.sqlite.prepare('SELECT idempotency_key FROM idempotency_records ORDER BY idempotency_key').all().map((row) => String(row.idempotency_key)),
      ['expired-3', 'live'],
    );
  } finally { fixture.sqlite.close(); }
});

test('D1 persists privacy-minimised x402 delivery events idempotently', async () => {
  const fixture = testD1();
  try {
    const store = createD1Store(fixture.database);
    const event = buildX402PaymentLedgerEvent({
      type: 'DELIVERED', context: x402LedgerContext, resourceUrl: 'https://api.example.test/v1/receipts/psr_1/bundle', occurredAt: 1_800_000_000,
      responseStatus: 200, responseBody: { bundleHash: 'a'.repeat(64) }, settlement: { success: true, network: 'eip155:8453', transaction: `0x${'1'.repeat(64)}`, amount: '10000' }, settlementAttempts: 1,
    });
    assert.deepEqual(await store.appendX402PaymentLedgerEvent(event), event);
    assert.deepEqual(await store.appendX402PaymentLedgerEvent(event), event);
    assert.deepEqual(await store.listX402PaymentLedgerEvents(event.ledgerId), [event]);
    assert.equal(String(fixture.sqlite.prepare('SELECT event_json FROM x402_payment_ledger_events').get()?.event_json).includes('"opaque"'), false);
  } finally { fixture.sqlite.close(); }
});

test('D1 atomically reserves and settles prepaid Agent credits without duplicate debits', async () => {
  const fixture = testD1();
  try {
    const store = createD1Store(fixture.database);
    assert.equal(await store.createAgentMeterAccount({ accountId: 'agent:alpha', credentialHash: 'a'.repeat(64), provisionedCredits: '2', status: 'active' }), true);
    assert.equal(await store.createAgentMeterAccount({ accountId: 'agent:alpha', credentialHash: 'b'.repeat(64), provisionedCredits: '2', status: 'active' }), false);
    const credit = { operationId: 'aco_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', accountId: 'agent:alpha', requestKey: 'credit-1', credits: '3', reference: 'invoice:1', creditedAt: 999 };
    const credited = await store.creditAgentMeterAccount(credit);
    assert.equal(credited?.replay, false);
    assert.equal(credited?.account.remainingCredits, '5');
    const replayedCredit = await store.creditAgentMeterAccount(credit);
    assert.equal(replayedCredit?.replay, true);
    assert.equal(replayedCredit?.account.remainingCredits, '5');
    await assert.rejects(store.creditAgentMeterAccount({ ...credit, credits: '4' }), { code: 'IDEMPOTENCY_CONFLICT' });
    const input = { accountId: 'agent:alpha', routeId: 'prepare', requestKey: 'agent-call-1', credits: '1', reservedAt: 1000 };
    const reserved = await store.reserveAgentUsage(input);
    assert.equal(reserved.kind, 'reserved');
    const replay = await store.reserveAgentUsage(input);
    assert.equal(replay.kind, 'replayed');
    if (reserved.kind !== 'reserved' || replay.kind !== 'replayed') throw new Error('Expected reserved Agent credit usage');
    assert.equal(replay.reservation.usageId, reserved.reservation.usageId);
    await store.settleAgentUsage(reserved.reservation.usageId, 'RELEASED');
    const afterRelease = await store.reserveAgentUsage({ ...input, requestKey: 'agent-call-2' });
    assert.equal(afterRelease.kind, 'reserved');
    if (afterRelease.kind !== 'reserved') throw new Error('Expected released credit to be reusable');
    await store.settleAgentUsage(afterRelease.reservation.usageId, 'CONSUMED');
    const finalCredit = await store.reserveAgentUsage({ ...input, requestKey: 'agent-call-3' });
    assert.equal(finalCredit.kind, 'reserved');
    if (finalCredit.kind !== 'reserved') throw new Error('Expected final credit reservation');
    await store.settleAgentUsage(finalCredit.reservation.usageId, 'CONSUMED');
    assert.equal((await store.reserveAgentUsage({ ...input, requestKey: 'agent-call-4' })).kind, 'reserved');
  } finally { fixture.sqlite.close(); }
});

test('D1 preserves receipt identity across direct and atomic observation writes', async () => {
  const fixture = testD1();
  try {
    const store = createD1Store(fixture.database);
    const receipt = { receiptId: 'psr_same', intentHash: 'intent', execution: { txHash }, schema: 'v1', issuer: 'test', keyId: 'k1', outcome: 'COMPLETED', signature: 'original' };
    const conflict = { ...receipt, signature: 'different' };
    assert.deepEqual(await store.saveReceipt(receipt), receipt);
    assert.deepEqual(await store.saveReceipt(structuredClone(receipt)), receipt);
    await assert.rejects(() => store.saveReceipt(conflict), { code: 'RECEIPT_ID_CONFLICT' });
    await assert.rejects(() => store.saveObservationReceipt({
      claimAuthorization: false,
      observation: { chainId: 8453, txHash, status: 'CONFIRMED', observedAt: 1, finalityState: 'CONFIRMED' },
      receipt: conflict,
    }), { code: 'RECEIPT_ID_CONFLICT' });
    assert.equal(fixture.sqlite.prepare('SELECT COUNT(*) AS total FROM execution_observations').get()?.total, 0);
  } finally { fixture.sqlite.close(); }
});

test('D1 enforces execution-keyed authorization conflicts and returns the original result on replay', async () => {
  const fixture = testD1();
  try {
    const store = createD1Store(fixture.database);
    const winner = await acceptTestAuthorization(store, `0x${'1'.repeat(64)}`);
    const contender = await acceptTestAuthorization(store, `0x${'2'.repeat(64)}`);
    const observation = { intentHash: winner.intentHash, chainId: 8453, txHash, status: 'CONFIRMED', blockNumber: 10, observedAt: 1_100, finalityState: 'CONFIRMED' };
    const receipt = { receiptId: 'psr_execution_binding', intentHash: winner.intentHash, execution: { txHash }, schema: 'v2', issuer: 'test', keyId: 'key-1', outcome: 'COMPLETED', signature: 'sig' };
    const input = { executionKey: `evm:8453:${txHash}`, observation, receipt };
    const first = await store.saveObservationReceipt({ authorizationId: winner.authorizationId, claimAuthorization: true, ...input });
    assert.equal(first.ok && first.replay, false);
    const replay = await store.saveObservationReceipt({ authorizationId: winner.authorizationId, claimAuthorization: true, ...input });
    assert.equal(replay.ok && replay.replay, true);
    if (!replay.ok) throw new Error('Expected the first authorization to replay');
    assert.deepEqual(replay.observation, observation);
    assert.deepEqual(replay.receipt, receipt);
    const conflict = await store.saveObservationReceipt({ authorizationId: contender.authorizationId, claimAuthorization: true, executionKey: input.executionKey, observation: { ...observation, intentHash: contender.intentHash }, receipt: { ...receipt, receiptId: 'psr_execution_contender', intentHash: contender.intentHash } });
    assert.deepEqual(conflict, { ok: false, code: 'EXECUTION_ALREADY_BOUND', winnerAuthorizationId: winner.authorizationId });
    assert.equal(Number(fixture.sqlite.prepare('SELECT COUNT(*) AS count FROM execution_binding_conflicts').get()?.count), 1);
  } finally { fixture.sqlite.close(); }
});

test('D1 batches Merkle reads without changing current or historical proofs and fails closed on corruption', async () => {
  const fixture = testD1();
  try {
    const store = createD1Store(fixture.database);
    const memory = createMemoryStore();
    const entries: Awaited<ReturnType<typeof memory.appendAuthorizationLog>>[] = [];
    for (let sequence = 1; sequence <= 65; sequence++) {
      const input = { authorizationHash: sequence.toString(16).padStart(64, '0'), acceptedAt: sequence };
      const expected = await memory.appendAuthorizationLog(input);
      assert.deepEqual(await store.appendAuthorizationLog(input), expected);
      entries.push(expected);
    }
    for (const size of [1, 16, 33, 64, 65]) {
      for (const sequence of new Set([1, Math.ceil(size / 2), size])) {
        const acceptance = entries[sequence - 1];
        fixture.batches.length = 0;
        const actual = await store.getAuthorizationMerkleSnapshot(acceptance, size);
        assert.deepEqual(actual, await memory.getAuthorizationMerkleSnapshot(acceptance, size));
        assert.ok(fixture.batches.length <= 1, 'proof node retrieval takes at most one D1 batch');
      }
    }
    await assert.rejects(() => store.getAuthorizationMerkleSnapshot({ ...entries[0], entryHash: 'f'.repeat(64) }), /does not match/);
    fixture.sqlite.exec('DELETE FROM authorization_log_merkle_nodes WHERE start_sequence=33 AND level=5');
    await assert.rejects(() => store.getAuthorizationMerkleSnapshot(entries[0], 64), /incomplete/);
  } finally { fixture.sqlite.close(); }
});

test('D1 targeted claims keep retry times, recover expired leases and reject stale or duplicate owners', async () => {
  const fixture = testD1();
  try {
    const store = createD1Store(fixture.database);
    const job: ObservationJob = { jobId: 'target', idempotencyKey: 'target-key', input: { chainId: 8453, txHash }, state: 'QUEUED', attempts: 0, nextAttemptAt: 1000, createdAt: 0, observation: null, result: null, error: null };
    await store.enqueueJob(job);
    await store.enqueueJob({ ...job, jobId: 'other', idempotencyKey: 'other-key' });
    assert.equal(await store.claimJob(job.jobId, 999, 100), undefined);
    assert.equal(await store.claimJob('missing', 1000), undefined);
    const claims = await Promise.all([store.claimJob(job.jobId, 1000, 100), store.claimJob(job.jobId, 1000, 100)]);
    assert.equal(claims.filter(Boolean).length, 1);
    const original = claims.find((claim) => claim !== undefined)!;
    assert.equal(original.attempts, 1);
    assert.equal((await store.getJob('other'))?.state, 'QUEUED');
    assert.equal(await store.claimJob(job.jobId, 1099, 100), undefined);
    const recovered = await store.claimJob(job.jobId, 1100, 100);
    assert.ok(recovered);
    assert.equal(recovered.attempts, 2);
    assert.notEqual(recovered.leaseToken, original.leaseToken);
    assert.equal(await store.saveJob({ ...original, state: 'COMPLETED' }), undefined);
    await store.saveJob({ ...recovered, state: 'RETRY_WAIT', nextAttemptAt: 2000 });
    assert.equal(await store.claimJob(job.jobId, 1999), undefined);
    const retry = await store.claimJob(job.jobId, 2000);
    assert.ok(retry);
    await store.saveJob({ ...retry, state: 'COMPLETED' });
    assert.equal(await store.claimJob(job.jobId, 3000), undefined);
  } finally { fixture.sqlite.close(); }
});

test('D1 coalesces only active duplicate observation jobs', async () => {
  const fixture = testD1();
  try {
    const store = createD1Store(fixture.database);
    const first: ObservationJob = { jobId: 'first', idempotencyKey: 'request-a', coalesceKey: 'observation-fingerprint', input: { chainId: 143, txHash }, state: 'QUEUED', attempts: 0, nextAttemptAt: 0, createdAt: 0, observation: null, result: null, error: null };
    assert.equal((await store.enqueueJob(first)).jobId, 'first');
    const coalesced = await store.enqueueJob({ ...first, jobId: 'duplicate', idempotencyKey: 'request-b' });
    assert.equal(coalesced.jobId, 'first');
    const claimed = await store.claimJob('first', 0);
    assert.ok(claimed);
    await store.saveJob({ ...claimed, state: 'COMPLETED' });
    const fresh = await store.enqueueJob({ ...first, jobId: 'fresh', idempotencyKey: 'request-d' });
    assert.equal(fresh.jobId, 'fresh');
  } finally { fixture.sqlite.close(); }
});
