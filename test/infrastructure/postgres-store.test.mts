import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizationTypedData, buildAuthorization, buildIntent, createPostgresStore } from '../../src/index.mjs';
import { testPostgresPool, type TestClient } from '../support/postgres.mjs';
import { pglitePool } from '../support/postgres.mjs';
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { buildX402PaymentLedgerEvent } from '../../src/domain/x402-payment-ledger.mjs';
import { hashJson } from '../../src/domain/hashing.mjs';
import { privateKeyToAccount } from 'viem/accounts';

const x402LedgerContext = {
  payload: { x402Version: 2 as const, accepted: { scheme: 'exact' as const, network: 'eip155:8453', amount: '10000', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', payTo: `0x${'b'.repeat(40)}`, maxTimeoutSeconds: 300, extra: { name: 'USD Coin', version: '2' } }, payload: { opaque: 'payment' } },
  requirement: { scheme: 'exact' as const, network: 'eip155:8453', amount: '10000', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', payTo: `0x${'b'.repeat(40)}`, maxTimeoutSeconds: 300, extra: { name: 'USD Coin', version: '2' } },
};
const hasCode = (error: unknown, code: string) => typeof error === 'object' && error !== null && 'code' in error && error.code === code;

test('Postgres store rejects a receipt ID collision but permits an identical replay', async () => {
  const original = { receiptId: 'psr_same', intentHash: 'intent', execution: { txHash: '0x1' }, schema: 'v1', issuer: 'test', keyId: 'k1', outcome: 'COMPLETED', signature: 'original' };
  const pool = testPostgresPool({ query: async (sql) => { if (sql.startsWith('INSERT INTO receipts')) return { rows: [] }; if (sql.startsWith('SELECT receipt_json FROM receipts')) return { rows: [{ receipt_json: original }] }; throw new Error(`Unexpected query: ${sql}`); } });
  const store = createPostgresStore(pool);
  await assert.rejects(() => store.saveReceipt({ receiptId: 'psr_same', intentHash: 'intent', execution: { txHash: '0x1' }, schema: 'v1', issuer: 'test', keyId: 'k1', outcome: 'COMPLETED', signature: 'new' }), (error) => hasCode(error, 'RECEIPT_ID_CONFLICT'));
  assert.equal(await store.saveReceipt(original), original);
});

test('Postgres idempotency rows can be read and expired rows can be replaced', async () => {
  const expiresAt = new Date(2_000);
  const calls: string[] = [];
  const pool = testPostgresPool({ query: async (sql) => { calls.push(sql); if (sql.startsWith('SELECT request_hash')) return { rows: [{ request_hash: 'hash', response_json: { ok: true }, expires_at: expiresAt }] }; if (sql.startsWith('INSERT INTO idempotency_records')) return { rows: [{ response_json: { ok: false } }] }; throw new Error(`Unexpected query: ${sql}`); } });
  const store = createPostgresStore(pool);
  assert.deepEqual(await store.getIdempotency('scope', 'key'), { requestHash: 'hash', response: { ok: true }, expiresAt: 2_000 });
  assert.deepEqual(await store.reserveIdempotency({ scope: 'scope', key: 'key', requestHash: 'new', response: { ok: false }, expiresAt: 3_000 }), { replay: false, response: { ok: false } });
  assert.match(calls[1], /expires_at <= now\(\)/);
});

test('Postgres persists a privacy-minimised x402 delivery ledger event idempotently', async () => {
  const database = new PGlite();
  try {
    for (const migration of ['001_init.sql', '012_x402_payment_ledger.sql']) await database.exec(await readFile(new URL(`../../migrations/${migration}`, import.meta.url), 'utf8'));
    const store = createPostgresStore(pglitePool(database));
    const event = buildX402PaymentLedgerEvent({
      type: 'DELIVERED', context: x402LedgerContext, resourceUrl: 'https://api.example.test/v1/receipts/psr_1/bundle', occurredAt: 1_800_000_000,
      responseStatus: 200, responseBody: { bundleHash: 'a'.repeat(64) }, settlement: { success: true, network: 'eip155:8453', transaction: `0x${'1'.repeat(64)}`, amount: '10000' }, settlementAttempts: 1,
    });
    assert.deepEqual(await store.appendX402PaymentLedgerEvent(event), event);
    assert.deepEqual(await store.appendX402PaymentLedgerEvent(event), event);
    assert.deepEqual(await store.listX402PaymentLedgerEvents(event.ledgerId), [event]);
    const row = await database.query('SELECT event_json::text AS event_json FROM x402_payment_ledger_events') as { rows: { event_json: string }[] };
    assert.equal(String(row.rows[0].event_json).includes('"opaque"'), false);
  } finally { await database.close(); }
});

test('Postgres observation persistence rolls back the authorization claim with evidence', async () => {
  const calls: string[] = []; let released = false;
  const client: TestClient = { async query(sql) { calls.push(sql); if (sql.startsWith('INSERT INTO execution_bindings')) return { rows: [{ execution_key: 'evm:8453:0x1' }] }; if (sql.startsWith('UPDATE authorizations')) return { rows: [{}] }; if (sql.startsWith('INSERT INTO receipts')) throw new Error('receipt insert failed'); return { rows: [] }; }, release() { released = true; } };
  const pool = testPostgresPool({ query: async () => ({ rows: [] }), connect: async () => client });
  const store = createPostgresStore(pool);
  await assert.rejects(() => store.saveObservationReceipt({ authorizationId: 'auth_1', claimAuthorization: true, observation: { intentHash: 'intent', chainId: 8453, txHash: '0x1', status: 'CONFIRMED', blockNumber: 1, observedAt: 1, finalityState: 'CONFIRMED' }, receipt: { receiptId: 'psr_1', intentHash: 'intent', execution: { txHash: '0x1' }, schema: 'v2', issuer: 'test', keyId: 'k1', outcome: 'COMPLETED', signature: 'sig' } }), /receipt insert failed/);
  assert.ok(calls.includes('BEGIN'));
  assert.ok(calls.includes('ROLLBACK'));
  assert.equal(calls.includes('COMMIT'), false);
  assert.equal(released, true);
});

test('Postgres enforces execution-keyed authorization conflicts and returns the original result on replay', async () => {
  const database = new PGlite();
  try {
    for (const migration of ['001_init.sql', '002_runtime_state.sql', '003_postgres_store_invariants.sql', '004_authorization_evidence.sql', '005_witness_quorum.sql', '006_rfc3161_timestamp.sql', '020_execution_bindings.sql']) {
      await database.exec(await readFile(new URL(`../../migrations/${migration}`, import.meta.url), 'utf8'));
    }
    const store = createPostgresStore(pglitePool(database));
    const account = privateKeyToAccount(`0x${'1'.repeat(64)}`);
    const intent = buildIntent({ intentId: 'execution-binding', chainId: 8453, action: 'TRANSFER', asset: 'eip155:8453/native', amount: '10', sender: `0x${'b'.repeat(40)}`, recipient: `0x${'c'.repeat(40)}`, validUntil: 2_000, nonce: '7' });
    const makeAuthorization = async (authorizationNonce: string, sequence: number) => {
      const draft = buildAuthorization({ intent, principal: { type: 'user', id: 'user-1', account: account.address }, authorizer: { type: 'eip712', address: account.address }, delegate: { agentId: 'agent-1', executor: intent.sender }, issuedAt: 1_000, expiresAt: 2_000, authorizationNonce, maxUses: '1', audience: 'priorseal', policyHash: `0x${'0'.repeat(64)}` });
      const authorization = buildAuthorization({ ...draft, signature: await account.signTypedData(authorizationTypedData(draft)) });
      await store.saveIntent(intent);
      const authorizationHash = hashJson(authorization);
      const entryHash = sequence.toString(16).padStart(64, '0');
      await database.query('INSERT INTO authorization_log (sequence,authorization_hash,accepted_at,previous_entry_hash,entry_hash) VALUES ($1,$2,$3,$4,$5)', [sequence, authorizationHash, 1_000, null, entryHash]);
      const acceptance = { schema: 'priorseal.authorization-acceptance.v1', domain: 'priorseal', authorizationId: authorization.authorizationId, authorizationHash, intentHash: authorization.intentHash, acceptedAt: 1_000, sequence, previousEntryHash: null, entryHash, status: 'ACCEPTED', issuer: 'test', algorithm: 'Ed25519', keyId: 'key-1' };
      const record = { authorization, acceptance, policy: {}, status: 'ACCEPTED' as const, boundTxHash: null, uses: 0 };
      await store.saveAuthorization(record);
      return authorization;
    };
    const winner = await makeAuthorization(`0x${'1'.repeat(64)}`, 1);
    const contender = await makeAuthorization(`0x${'2'.repeat(64)}`, 2);
    const txHash = `0x${'a'.repeat(64)}`;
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
    const conflicts = await database.query('SELECT COUNT(*)::int AS count FROM execution_binding_conflicts') as { rows: { count: number }[] };
    assert.equal(conflicts.rows[0]?.count, 1);
  } finally { await database.close(); }
});

test('Postgres observation claims recover expired leases and reject a stale owner update', async () => {
  const calls: Array<{ sql: string; parameters?: unknown[] }> = [];
  const claimedRow = { job_id: 'job-1', idempotency_key: 'same', input_json: { chainId: 8453, txHash: '0x1' }, state: 'RUNNING', attempts: 2, next_attempt_at: new Date(1_000), observation_json: null, result_json: null, error_json: null, created_at: new Date(0), lease_token: 'lease-token', lease_expires_at: new Date(901_000) };
  const client = {
    async query(sql: string, parameters?: unknown[]) {
      calls.push({ sql, parameters });
      if (sql.startsWith('WITH due AS')) return { rows: [claimedRow] };
      return { rows: [] };
    },
    release() {},
  };
  const pool = testPostgresPool({
    connect: async () => client,
    async query(sql: string, parameters?: unknown[]) {
      calls.push({ sql, parameters });
      if (sql.startsWith('UPDATE observation_jobs')) return { rows: [] };
      throw new Error(`Unexpected query: ${sql}`);
    },
  });
  const store = createPostgresStore(pool);
  const [claim] = await store.claimDueJobs(1_000, 10, 900_000);
  assert.ok(claim);
  assert.equal(claim.leaseToken, 'lease-token');
  const claimCall = calls.find((call) => call.sql.startsWith('WITH due AS'));
  assert.ok(claimCall);
  assert.match(claimCall.sql, /state='RUNNING' AND lease_expires_at <=/);
  assert.equal(await store.saveJob({ ...claim, state: 'COMPLETED' }), undefined);
  const save = calls.find((call) => call.sql.startsWith('UPDATE observation_jobs'));
  assert.ok(save?.parameters);
  assert.match(save.sql, /lease_token=\$8/);
  assert.equal(save.parameters[7], 'lease-token');
});

test('Postgres targeted claims respect backoff, lease ownership and terminal state', async () => {
  const database = new PGlite();
  try {
    for (const migration of ['001_init.sql', '002_runtime_state.sql', '007_observation_job_results.sql', '008_observation_job_leases.sql', '017_observation_job_coalescing.sql']) {
      await database.exec(await readFile(new URL(`../../migrations/${migration}`, import.meta.url), 'utf8'));
    }
    const store = createPostgresStore(pglitePool(database));
    const job = { jobId: 'targeted', idempotencyKey: 'targeted-key', input: { chainId: 8453, txHash: '0x1' }, state: 'QUEUED', attempts: 0, nextAttemptAt: 1000, createdAt: 0, observation: null, result: null, error: null };
    await store.enqueueJob(job);
    await store.enqueueJob({ ...job, jobId: 'other', idempotencyKey: 'other-key' });
    assert.equal(await store.claimJob(job.jobId, 999, 100), undefined);
    const first = await store.claimJob(job.jobId, 1000, 100);
    assert.ok(first);
    assert.equal(first.attempts, 1);
    assert.equal(await store.claimJob(job.jobId, 1099, 100), undefined);
    assert.equal((await store.getJob('other'))?.state, 'QUEUED');
    const recovered = await store.claimJob(job.jobId, 1100, 100);
    assert.ok(recovered);
    assert.equal(recovered.attempts, 2);
    assert.notEqual(recovered.leaseToken, first.leaseToken);
    assert.equal(await store.saveJob({ ...first, state: 'COMPLETED' }), undefined);
    await store.saveJob({ ...recovered, state: 'RETRY_WAIT', nextAttemptAt: 2000 });
    assert.equal(await store.claimJob(job.jobId, 1999), undefined);
    const retry = await store.claimJob(job.jobId, 2000);
    assert.ok(retry);
    await store.saveJob({ ...retry, state: 'COMPLETED' });
    assert.equal(await store.claimJob(job.jobId, 3000), undefined);
  } finally { await database.close(); }
});

test('Postgres coalesces active observation jobs and permits a fresh terminal follow-up', async () => {
  const database = new PGlite();
  try {
    for (const migration of ['001_init.sql', '002_runtime_state.sql', '007_observation_job_results.sql', '008_observation_job_leases.sql', '017_observation_job_coalescing.sql']) {
      await database.exec(await readFile(new URL(`../../migrations/${migration}`, import.meta.url), 'utf8'));
    }
    const store = createPostgresStore(pglitePool(database));
    const first = { jobId: 'first', idempotencyKey: 'request-a', coalesceKey: 'observation-fingerprint', input: { chainId: 143, txHash: '0x1' }, state: 'QUEUED', attempts: 0, nextAttemptAt: 0, createdAt: 0, observation: null, result: null, error: null } as const;
    assert.equal((await store.enqueueJob(first)).jobId, first.jobId);
    const coalesced = await store.enqueueJob({ ...first, jobId: 'duplicate', idempotencyKey: 'request-b' });
    assert.equal(coalesced.jobId, first.jobId);
    const claim = await store.claimJob(first.jobId, 0);
    assert.ok(claim);
    await store.saveJob({ ...claim, state: 'COMPLETED' });
    const fresh = await store.enqueueJob({ ...first, jobId: 'fresh', idempotencyKey: 'request-c' });
    assert.equal(fresh.jobId, 'fresh');
  } finally { await database.close(); }
});
