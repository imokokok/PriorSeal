import test from 'node:test';
import assert from 'node:assert/strict';
import { PriorSealApiError, buildExactCallIntent, createPriorSealClient, generateAuthorizationNonce, parseContextCommitments, parseExactCallTransaction } from '../../sdk/dist/index.js';
import { keccak256 } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { authorizationTypedData, buildAuthorization } from '../../src/index.mjs';
import type { Eip1193Provider, IssuableIntent } from '../../sdk/dist/index.js';

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseRequestBody(body: BodyInit | null | undefined): Record<string, unknown> {
  if (typeof body !== 'string') throw new TypeError('Expected a JSON string request body');
  const parsed: unknown = JSON.parse(body);
  if (!isRecord(parsed)) throw new TypeError('Expected a JSON object request body');
  return parsed;
}

test('SDK maps typed methods to the PriorSeal API and sends stable idempotency keys', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const client = createPriorSealClient({ baseUrl: 'https://priorseal.test/', idempotencyKey: () => 'idem-fixed', fetch: async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return response({ observation: { chainId: 8453, txHash: '0x1', status: 'PENDING' }, receipt: null });
  } });
  const result = await client.observeExecution({ authorizationId: 'auth_1', chainId: 8453, txHash: '0x1' });
  assert.equal(result.observation.status, 'PENDING');
  const call = calls[0];
  assert.ok(call);
  assert.equal(call.url, 'https://priorseal.test/v1/executions/observe');
  assert.equal(new Headers(call.init.headers).get('idempotency-key'), 'idem-fixed');
  assert.deepEqual(parseRequestBody(call.init.body), { authorizationId: 'auth_1', chainId: 8453, txHash: '0x1', confirmations: 0 });
});

test('SDK retrieves the free portable Review bundle from its receipt', async () => {
  const client = createPriorSealClient({ baseUrl: 'https://priorseal.test', fetch: async (url) => {
    assert.equal(String(url), 'https://priorseal.test/v1/receipts/psr_1/evidence');
    return response({
      schema: 'priorseal.verification-bundle.v1',
      receipt: { receiptId: 'psr_1', schema: 'priorseal.execution-receipt.v3', execution: {} },
      keyRegistry: { schema: 'priorseal.keys.v1', issuer: 'priorseal', keys: [] },
      assembledAt: 1,
      trust: { model: 'PIN_ISSUER_KEY_OUT_OF_BAND', notice: 'Fixture' },
      bundleHash: 'd'.repeat(64),
    });
  } });
  const bundle = await client.verificationBundle('psr_1');
  assert.equal(bundle.receipt.receiptId, 'psr_1');
  assert.equal(bundle.trust.model, 'PIN_ISSUER_KEY_OUT_OF_BAND');
});

test('SDK rejects malformed successful API responses before exposing typed values', async () => {
  const client = createPriorSealClient({ fetch: async () => response({ observation: { status: 1, txHash: '0x1' }, receipt: null }) });
  await assert.rejects(client.observeExecution({ chainId: 8453, txHash: '0x1' }), { code: 'INVALID_RESPONSE' });
  const health = createPriorSealClient({ fetch: async () => response({ status: 42 }) });
  await assert.rejects(health.health(), { code: 'INVALID_RESPONSE' });
});

test('SDK reads the Agent service account without turning it into execution authority', async () => {
  const calls: string[] = [];
  const client = createPriorSealClient({ headers: { 'x-priorseal-agent-key': 'service-credential' }, fetch: async (url, init) => {
    calls.push(String(url));
    assert.equal(new Headers(init?.headers).get('x-priorseal-agent-key'), 'service-credential');
    return response({ account: { accountId: 'agent:alpha', provisionedCredits: '10', remainingCredits: '7', status: 'active' } });
  } });
  assert.equal((await client.agentAccount()).account.remainingCredits, '7');
  assert.deepEqual(calls, ['/v1/agent-accounts/self']);
});

test('SDK reads only the service credential usage ledger and validates every entry', async () => {
  const client = createPriorSealClient({ fetch: async (url) => {
    assert.equal(String(url), '/v1/agent-accounts/self/usage?limit=1');
    return response({ items: [{ usageId: 'amu_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', accountId: 'agent:alpha', routeId: 'prepare', requestKey: 'request-1', credits: '3', reservedAt: 1000, state: 'CONSUMED' }] });
  } });
  assert.equal((await client.agentUsage(1)).items[0]?.state, 'CONSUMED');
  assert.throws(() => client.agentUsage(101), /1 through 100/);
  const malformed = createPriorSealClient({ fetch: async () => response({ items: [{ usageId: 'amu_1', accountId: 'agent:alpha', routeId: 'prepare', requestKey: 'request-1', credits: '3', reservedAt: 1000, state: 'BAD' }] }) });
  await assert.rejects(malformed.agentUsage(), { code: 'INVALID_RESPONSE' });
});

test('SDK rejects malformed capability claims instead of exposing them as typed deployment facts', async () => {
  const valid = {
    schema: 'priorseal.capabilities.v1', issuer: 'priorseal', audience: 'priorseal',
    executionProfiles: ['priorseal.intent.v1'], chains: [8453], authorizers: ['eip712'],
    proofMode: 'issuer', policyHash: `0x${'0'.repeat(64)}`, minConfirmations: 0,
    maxToleratedReorgDepth: null, finalityRequirement: 'CONFIRMATIONS',
    dependencies: { issuer: 'configured', timestamp: 'not_required', rpc: 'configured', storage: 'available' },
    workflowReady: true, chainReadiness: [{ chainId: 8453, rpc: 'configured' }],
    workflowReadinessScope: 'Configuration only', checkedAt: 1_800_000_000,
    stageCoverage: [{ chainId: 8453, network: 'eip155:8453', family: 'evm', stages: {
      seal: { status: 'configured', authorizers: ['eip712'], proofMode: 'issuer' },
      witness: { status: 'configured', profile: 'evm_transaction_observation' },
      match: { status: 'configured', profile: 'authorization_execution_field_match.v1' },
      review: { status: 'configured', profile: 'priorseal.evidence-profile.evm.v1' },
    } }],
    review: { path: '/v1/receipts/{receiptId}/evidence', format: 'priorseal.verification-bundle.v1', verification: 'Pin issuer-key trust independently and verify locally.' },
  };
  const client = createPriorSealClient({ fetch: async () => response(valid) });
  assert.deepEqual(await client.capabilities(), valid);
  const solana = {
    ...valid,
    chains: [0], authorizers: ['solana-ed25519'],
    stageCoverage: [{ chainId: 0, network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', family: 'svm', stages: {
      seal: { status: 'configured', authorizers: ['solana-ed25519'], proofMode: 'issuer' },
      witness: { status: 'configured', profile: 'solana_transaction_observation' },
      match: { status: 'configured', profile: 'authorization_execution_field_match.v1' },
      review: { status: 'configured', profile: 'priorseal.evidence-profile.solana-transaction.v1' },
    } }],
  };
  const solanaClient = createPriorSealClient({ fetch: async () => response(solana) });
  assert.deepEqual(await solanaClient.capabilities(), solana);
  for (const malformed of [
    { ...valid, executionProfiles: [42] },
    { ...valid, chains: ['8453'] },
    { ...valid, chains: [-1] },
    { ...valid, authorizers: [null] },
    { ...valid, stageCoverage: [{ ...valid.stageCoverage[0], stages: { ...valid.stageCoverage[0].stages, witness: { status: 'configured', proofMode: 'issuer' } } }] },
    { ...valid, stageCoverage: [{ ...valid.stageCoverage[0], stages: { ...valid.stageCoverage[0].stages, match: { status: 'configured', profile: 'evm_transaction_receipt' } } }] },
    { ...valid, review: { ...valid.review, path: '/v1/receipts/{receiptId}/evidence-paid' } },
  ]) {
    const badClient = createPriorSealClient({ fetch: async () => response(malformed) });
    await assert.rejects(badClient.capabilities(), { code: 'INVALID_RESPONSE' });
  }
});

test('SDK binds the browser global fetch implementation', async () => {
  const originalFetch = globalThis.fetch;
  let receiver;
  globalThis.fetch = async function () {
    receiver = this;
    return response({ status: 'ok' });
  };
  try {
    const client = createPriorSealClient();
    assert.equal((await client.health()).status, 'ok');
    assert.equal(receiver, globalThis);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('SDK retrieves transparency evidence and observation jobs from encoded paths', async () => {
  const paths: string[] = [];
  const client = createPriorSealClient({ fetch: async (url) => {
    paths.push(String(url));
    return paths.length === 1
      ? response({ checkpoint: { size: 1 }, chain: [] })
      : response({ jobId: 'job/1', state: 'QUEUED', attempts: 0, input: {}, observation: null, error: null });
  } });
  await client.getTransparencyEvidence('auth/1');
  const job = await client.getObservationJob('job/1');
  assert.equal(job.state, 'QUEUED');
  assert.deepEqual(paths, ['/v1/authorizations/auth%2F1/transparency', '/v1/observation-jobs/job%2F1']);
});

test('SDK exposes structured API errors without losing server codes', async () => {
  const client = createPriorSealClient({ fetch: async () => response({ error: { code: 'AUTHORIZATION_EXPIRED', message: 'Expired', details: { at: 10 } } }, 410) });
  await assert.rejects(() => client.getAuthorization('auth_expired'), (error) => error instanceof PriorSealApiError && error.code === 'AUTHORIZATION_EXPIRED' && error.status === 410 && isRecord(error.details) && error.details.at === 10);
});

test('SDK wallet helper prepares, signs and accepts an authorization', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_500_000 });
  const signer = privateKeyToAccount(generatePrivateKey());
  const account = signer.address.toLowerCase();
  const authorization = buildAuthorization({ schema: 'priorseal.authorization.v2', domain: 'priorseal/authorization/v2', intent: { intentId: 'intent_1', chainId: 8453, action: 'TRANSFER', asset: 'eip155:8453/native', amount: '1', sender: account, recipient: `0x${'b'.repeat(40)}`, validUntil: 2_000, nonce: '1' }, principal: { type: 'user', id: 'user:1', account }, authorizer: { type: 'eip712', address: account }, delegate: { agentId: 'agent:1', executor: account }, issuedAt: 1_000, notBefore: 1_000, expiresAt: 2_000, authorizationNonce: `0x${'1'.repeat(64)}`, maxUses: '1', audience: 'priorseal', policyHash: `0x${'0'.repeat(64)}` });
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const client = createPriorSealClient({ fetch: async (url, init) => {
    requests.push({ url: String(url), body: parseRequestBody(init?.body) });
    if (String(url).endsWith('/prepare')) return response({ authorization, typedData: JSON.parse(JSON.stringify(authorizationTypedData(authorization), (_key, value) => typeof value === 'bigint' ? value.toString() : value)) });
    return response({ authorization: parseRequestBody(init?.body), acceptance: { authorizationId: authorization.authorizationId, status: 'ACCEPTED' }, policy: { allowed: true, reasonCodes: [], policyId: null } }, 201);
  } });
  const provider: Eip1193Provider = { async request({ method, params }) {
    if (method === 'eth_requestAccounts') return [account];
    if (typeof params?.[1] !== 'string') throw new TypeError('Expected serialized typed data');
    return signer.signTypedData(JSON.parse(params[1]));
  } };
  const flow = await client.authorizeWithWallet({ intent: authorization.intent as IssuableIntent, principal: { type: 'user', id: 'user:1' }, delegate: authorization.delegate, issuedAt: 1_000, authorizationNonce: authorization.authorizationNonce }, provider);
  assert.equal(flow.account, account);
  assert.match(flow.signature, /^0x[0-9a-f]{130}$/);
  assert.equal(requests.length, 2);
  assert.equal(requests[1]?.body.signature, flow.signature);
  assert.match(generateAuthorizationNonce(), /^0x[0-9a-f]{64}$/);
});

test('SDK lets a headless agent use a principal-controlled EIP-712 signer and observes one submitted action', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_500_000 });
  const signer = privateKeyToAccount(generatePrivateKey());
  const account = signer.address.toLowerCase();
  const txHash = `0x${'9'.repeat(64)}`;
  const authorization = buildAuthorization({ schema: 'priorseal.authorization.v2', domain: 'priorseal/authorization/v2', intent: { intentId: 'agent-action-1', chainId: 8453, action: 'TRANSFER', asset: 'eip155:8453/native', amount: '1', sender: account, recipient: `0x${'b'.repeat(40)}`, validUntil: 2_000, nonce: '1' }, principal: { type: 'user', id: 'user:agent', account }, authorizer: { type: 'eip712', address: account }, delegate: { agentId: 'agent:1', executor: account }, issuedAt: 1_000, notBefore: 1_000, expiresAt: 2_000, authorizationNonce: `0x${'3'.repeat(64)}`, maxUses: '1', audience: 'priorseal', policyHash: `0x${'0'.repeat(64)}` });
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  let submissions = 0;
  const client = createPriorSealClient({ fetch: async (url, init) => {
    const body = parseRequestBody(init?.body);
    calls.push({ url: String(url), body });
    if (String(url).endsWith('/prepare')) return response({ authorization, typedData: JSON.parse(JSON.stringify(authorizationTypedData(authorization), (_key, value) => typeof value === 'bigint' ? value.toString() : value)) });
    if (String(url).endsWith('/authorizations')) return response({ authorization: body, acceptance: { authorizationId: authorization.authorizationId, status: 'ACCEPTED' }, policy: { allowed: true, reasonCodes: [], policyId: null } }, 201);
    return response({ observation: { chainId: 8453, txHash, status: 'CONFIRMED' }, receipt: null });
  } });
  const result = await client.runAgentAction({
    authorization: { intent: authorization.intent as IssuableIntent, principal: { type: 'user', id: 'user:agent' }, delegate: authorization.delegate, issuedAt: 1_000, authorizationNonce: authorization.authorizationNonce },
    signer: { account, signTypedData: typedData => signer.signTypedData(typedData as Parameters<typeof signer.signTypedData>[0]) },
    async submit({ authorization: accepted }) {
      submissions += 1;
      assert.equal(accepted.authorizationId, authorization.authorizationId);
      assert.match(accepted.signature ?? '', /^0x[0-9a-f]{130}$/);
      return { txHash };
    },
    confirmations: 12,
  });
  assert.equal(submissions, 1);
  assert.equal(result.authorization.accepted.authorization.authorizationId, authorization.authorizationId);
  assert.equal(result.execution.observation.txHash, txHash);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2]?.body, { authorizationId: authorization.authorizationId, chainId: 8453, txHash, confirmations: 12 });
});

test('SDK does not let an agent substitute a signer account for the requested principal', async () => {
  const signer = privateKeyToAccount(generatePrivateKey());
  const client = createPriorSealClient({ fetch: async () => { throw new Error('No HTTP request should be made'); } });
  await assert.rejects(client.authorizeWithEip712Signer({ intent: { intentId: 'mismatch', chainId: 8453, action: 'TRANSFER', asset: 'eip155:8453/native', amount: '1', sender: signer.address, recipient: `0x${'b'.repeat(40)}`, validUntil: 2_000, nonce: '1' }, principal: { type: 'user', id: 'user:agent' }, delegate: { agentId: 'agent:1', executor: signer.address }, account: `0x${'c'.repeat(40)}` }, { account: signer.address, signTypedData: async () => '0x' }), { code: 'WALLET_ACCOUNT_MISMATCH' });
});

test('SDK builds canonical exact-call intents with external context commitments', () => {
  const data = '0x1234';
  const intent = buildExactCallIntent({
    transaction: { chainId: 8453, from: `0x${'a'.repeat(40)}`, to: `0x${'b'.repeat(40)}`, data, value: 0n, nonce: 7n },
    intentId: 'exact-sdk-1',
    asset: `eip155:8453/erc20:0x${'c'.repeat(40)}`,
    amount: 1_000_000n,
    validUntil: 2_000_000_000,
    contextCommitments: [
      { namespace: 'agent.policy-approval.v1', algorithm: 'sha256', digest: `0x${'2'.repeat(64)}` },
      { namespace: 'external.quote.v1', algorithm: 'keccak256', digest: `0x${'1'.repeat(64)}` },
    ],
  });
  assert.equal(intent.calldataHash, keccak256(data));
  assert.equal(intent.transactionValue, '0');
  assert.equal(intent.nonce, '7');
  assert.deepEqual(intent.contextCommitments?.map((entry) => entry.namespace), ['agent.policy-approval.v1', 'external.quote.v1']);
});

test('imported exact-call JSON is checked before entering the typed intent builder', () => {
  const transaction = { chainId: 8453, from: `0x${'a'.repeat(40)}`, to: `0x${'b'.repeat(40)}`, nonce: '7', data: '0x1234' };
  assert.equal(parseExactCallTransaction(transaction).nonce, '7');
  for (const malformed of [null, [], { ...transaction, from: 7 }, { ...transaction, nonce: false }, { ...transaction, data: '0x1' }]) assert.throws(() => parseExactCallTransaction(malformed));
  assert.throws(() => parseContextCommitments([{ namespace: 7, algorithm: 'sha256', digest: `0x${'1'.repeat(64)}` }]));
});

test('SDK waits for a durable observation job and returns its final receipt', async () => {
  let polls = 0;
  const receipt = { receiptId: 'psr-final', execution: { status: 'CONFIRMED' } };
  const client = createPriorSealClient({ fetch: async (url) => {
    if (String(url).endsWith('/v1/executions/observe')) return response({ observation: { chainId: 8453, txHash: '0x1', status: 'PENDING' }, receipt: null, observationJob: { jobId: 'job-1', state: 'QUEUED' } });
    polls += 1;
    return polls === 1
      ? response({ jobId: 'job-1', state: 'RETRY_WAIT', attempts: 1, nextAttemptAt: Date.now() + 20, input: { txHash: '0x1' }, observation: { status: 'PENDING' }, result: null, error: null })
      : response({ jobId: 'job-1', state: 'COMPLETED', attempts: 2, nextAttemptAt: Date.now(), input: { txHash: '0x1' }, observation: { status: 'CONFIRMED' }, result: { observation: { chainId: 8453, txHash: '0x1', status: 'CONFIRMED' }, receipt, verification: { valid: true, code: 'OK' } }, error: null });
  } });
  const result = await client.observeExecutionUntilFinal({ authorizationId: 'auth-1', chainId: 8453, txHash: '0x1' }, { pollIntervalMs: 10, timeoutMs: 100 });
  assert.ok(result.receipt);
  assert.ok(result.observationJob);
  assert.equal(result.receipt.receiptId, 'psr-final');
  assert.equal(result.observation.status, 'CONFIRMED');
  assert.equal(result.observationJob.state, 'COMPLETED');
});

test('SDK waits until the retry is due without repeatedly fetching the same job', async () => {
  const nextAttemptAt = Date.now() + 100;
  const pollTimes: number[] = [];
  const client = createPriorSealClient({ fetch: async () => {
    const polledAt = Date.now();
    pollTimes.push(polledAt);
    return response({ jobId: 'job-retry', state: polledAt >= nextAttemptAt ? 'COMPLETED' : 'RETRY_WAIT', attempts: polledAt >= nextAttemptAt ? 2 : 1, nextAttemptAt, input: { txHash: '0x1' }, observation: null, result: null, error: null });
  } });
  const job = await client.waitForObservationJob('job-retry', { pollIntervalMs: 10, timeoutMs: 1000 });
  assert.equal(job.state, 'COMPLETED');
  assert.ok(pollTimes.length <= 3, `Expected at most three polls, received ${pollTimes.length}`);
  assert.ok((pollTimes.at(-1) ?? 0) >= nextAttemptAt);
});

test('SDK wait timeout interrupts an in-flight poll and preserves the last known job', async () => {
  let polls = 0;
  const stalled: { signal?: AbortSignal } = {};
  const previous = { jobId: 'job-stalled', state: 'QUEUED', attempts: 0, nextAttemptAt: Date.now(), input: { authorizationId: 'auth-1', txHash: '0x1' } };
  const client = createPriorSealClient({ timeoutMs: 250, fetch: async (_url, init) => {
    if (++polls === 1) return response(previous);
    stalled.signal = init?.signal as AbortSignal;
    return new Promise<Response>(() => {});
  } });
  await assert.rejects(client.waitForObservationJob('job-stalled', { pollIntervalMs: 10, timeoutMs: 30 }), (error) =>
    error instanceof PriorSealApiError && error.code === 'OBSERVATION_WAIT_TIMEOUT' && isRecord(error.details) &&
    error.details.jobId === previous.jobId && error.details.authorizationId === previous.input.authorizationId &&
    error.details.txHash === previous.input.txHash && isRecord(error.details.job) && error.details.job.state === 'QUEUED');
  assert.equal(polls, 2);
  assert.equal(stalled.signal?.aborted, true);
});

test('SDK polling remains abortable while waiting for a retry', async () => {
  const controller = new AbortController();
  const client = createPriorSealClient({ fetch: async () => response({ jobId: 'job-retry', state: 'RETRY_WAIT', attempts: 1, nextAttemptAt: Date.now() + 60_000, input: { txHash: '0x1' } }) });
  const waiting = client.waitForObservationJob('job-retry', { pollIntervalMs: 10, timeoutMs: 120_000, signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(waiting, { code: 'REQUEST_ABORTED' });
});

test('SDK derives the default authorization audience from the deployment host', () => {
  const hosted = createPriorSealClient({ baseUrl: 'https://priorseal.xyz', fetch: async () => response({}) });
  assert.equal(hosted.defaultAudience, 'priorseal.xyz');
  const trailingSlash = createPriorSealClient({ baseUrl: 'https://api.example.com/', fetch: async () => response({}) });
  assert.equal(trailingSlash.defaultAudience, 'api.example.com');
  const fallback = createPriorSealClient({ fetch: async () => response({}) });
  assert.equal(fallback.defaultAudience, 'priorseal');
  const explicit = createPriorSealClient({ baseUrl: 'https://priorseal.xyz', fetch: async () => response({}) });
  assert.notEqual(explicit.defaultAudience, 'priorseal');
});
