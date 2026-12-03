import test from 'node:test';
import assert from 'node:assert/strict';
import { createD1Store, pruneExpiredIdempotencyRecords } from '../../src/infrastructure/persistence/d1-store.mjs';
import { createMemoryStore } from '../../src/infrastructure/persistence/memory-store.mjs';
import { archiveEntry, archiveQuery, type ArchiveAccess } from '../../src/application/archive/evidence-archive.mjs';
import type { ObservationJob } from '../../src/application/observations/observation-worker.mjs';
import { buildX402PaymentLedgerEvent } from '../../src/domain/x402-payment-ledger.mjs';
import { testD1 } from '../support/d1.mjs';
import { testR2 } from '../support/r2.mjs';

const txHash = `0x${'a'.repeat(64)}`;
const x402LedgerContext = {
  payload: { x402Version: 2 as const, accepted: { scheme: 'exact' as const, network: 'eip155:8453', amount: '10000', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', payTo: `0x${'b'.repeat(40)}`, maxTimeoutSeconds: 300, extra: { name: 'USD Coin', version: '2' } }, payload: { opaque: 'payment' } },
  requirement: { scheme: 'exact' as const, network: 'eip155:8453', amount: '10000', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', payTo: `0x${'b'.repeat(40)}`, maxTimeoutSeconds: 300, extra: { name: 'USD Coin', version: '2' } },
};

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
    assert.equal(await store.createAgentMeterAccount({ accountId: 'team:alpha', credentialHash: 'a'.repeat(64), provisionedCredits: '2', status: 'active' }), true);
    assert.equal(await store.createAgentMeterAccount({ accountId: 'team:alpha', credentialHash: 'b'.repeat(64), provisionedCredits: '2', status: 'active' }), false);
    const credit = { operationId: 'aco_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', accountId: 'team:alpha', requestKey: 'credit-1', credits: '3', reference: 'invoice:1', creditedAt: 999 };
    const credited = await store.creditAgentMeterAccount(credit);
    assert.equal(credited?.replay, false);
    assert.equal(credited?.account.remainingCredits, '5');
    const replayedCredit = await store.creditAgentMeterAccount(credit);
    assert.equal(replayedCredit?.replay, true);
    assert.equal(replayedCredit?.account.remainingCredits, '5');
    await assert.rejects(store.creditAgentMeterAccount({ ...credit, credits: '4' }), { code: 'IDEMPOTENCY_CONFLICT' });
    const input = { accountId: 'team:alpha', routeId: 'prepare', requestKey: 'agent-call-1', credits: '1', reservedAt: 1000 };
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

test('D1 archive filters use existing indexes and retain snapshot, tenancy and export semantics', async () => {
  const fixture = testD1();
  try {
    const r2 = testR2();
    const store = createD1Store(fixture.database, { evidenceBucket: r2.bucket });
    const access: ArchiveAccess = { projectId: 'project', environment: 'test', role: 'reviewer' };
    const entries: Parameters<typeof store.saveArchiveEntry>[0][] = [];
    for (let index = 0; index < 90; index++) {
      const entry = archiveEntry({
        authorization: { schema: 'priorseal.authorization.v2', authorizationId: index % 2 === 0 ? 'auth-1' : `auth-${index}` },
        acceptance: { accepted: true },
        status: index % 4 === 0 ? 'BOUND' : 'ACCEPTED',
        value: index,
        ...(index % 3 === 0 ? { boundTxHash: txHash } : {}),
      }, { projectId: index % 7 === 0 ? 'other-project' : access.projectId, environment: index % 11 === 0 ? 'other-environment' : access.environment, role: 'reviewer' }, { now: index * 1000 });
      await store.saveArchiveEntry(entry);
      entries.push(entry);
    }
    const cases = ['', `txHash=${txHash}`, 'authorizationId=auth-1', 'status=BOUND', 'from=0&to=40', `txHash=${txHash}&authorizationId=auth-1&status=BOUND&from=20&to=80`];
    for (const includeArtifacts of [false, true]) {
      for (const filters of cases) {
        const query = archiveQuery(new URL(`https://example.test/v1/archive?limit=3&${filters}`), access);
        query.includeArtifacts = includeArtifacts;
        const expected = entries.filter((entry) => entry.projectId === access.projectId && entry.environment === access.environment
          && (query.filters.txHash === null || entry.txHash === query.filters.txHash)
          && (query.filters.authorizationId === null || entry.authorizationId === query.filters.authorizationId)
          && (query.filters.status === null || entry.status === query.filters.status)
          && (query.filters.from === null || entry.createdAt >= query.filters.from)
          && (query.filters.to === null || entry.createdAt <= query.filters.to)).reverse();
        const actual = [];
        let cursor: string | null = null;
        let snapshot: number | undefined;
        do {
          const url = new URL(`https://example.test/v1/archive?limit=3&${filters}`);
          if (cursor) url.searchParams.set('cursor', cursor);
          const page = await store.listArchiveEntries({ ...archiveQuery(url, access), includeArtifacts });
          snapshot ??= page.snapshot;
          assert.equal(page.snapshot, snapshot);
          assert.equal(page.role, 'reviewer');
          assert.equal(page.retention, 'until_operator_deletion');
          actual.push(...page.items);
          cursor = page.nextCursor;
        } while (cursor);
        assert.deepEqual(actual.map((entry) => entry.id), expected.map((entry) => entry.id));
        assert.deepEqual(actual.map((entry) => entry.artifact), expected.map((entry) => includeArtifacts ? entry.artifact : undefined));
      }
    }
    for (const [filter, index] of [[`txHash=${txHash}`, 'project_archive_tx_idx'], ['authorizationId=auth-1', 'project_archive_authorization_idx']]) {
      await store.listArchiveEntries(archiveQuery(new URL(`https://example.test/v1/archive?${filter}`), access));
      const call = fixture.calls.at(-1)!;
      const plan = fixture.sqlite.prepare(`EXPLAIN QUERY PLAN ${call.sql}`).all(...call.values);
      assert.match(JSON.stringify(plan), new RegExp(index));
    }
    const first = await store.listArchiveEntries(archiveQuery(new URL('https://example.test/v1/archive?limit=3'), access));
    assert.ok(first.nextCursor);
    const newest = archiveEntry({ authorization: { schema: 'priorseal.authorization.v2', authorizationId: 'auth-newest' }, acceptance: { accepted: true }, status: 'ACCEPTED', value: 'newest' }, access, { now: 100_000 });
    await store.saveArchiveEntry(newest);
    const next = archiveQuery(new URL(`https://example.test/v1/archive?limit=3&cursor=${first.nextCursor}`), access);
    const remainder = await store.listArchiveEntries(next);
    assert.equal(remainder.snapshot, first.snapshot);
    assert.equal(remainder.items.some((item) => item.id === newest.id), false);
    // Bound values cannot turn a filter into SQL or cross tenant boundaries.
    const malicious = { ...next, cursor: null, filters: { ...next.filters, authorizationId: "auth-1' OR 1=1 --" } };
    assert.deepEqual((await store.listArchiveEntries(malicious)).items, []);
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
