import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { privateKeyToAccount } from 'viem/accounts';
import { authorizeIntent, authorizationTypedData, buildAuthorization, buildAuthorizedReceipt, createMemoryStore, hashJson, LEGACY_AUTHORIZED_RECEIPT_SCHEMA, verifyAuthorization, verifyAuthorizedReceipt } from '../../src/index.mjs';
import { signReceipt } from '../../src/domain/receipt.mjs';
import { authorizedReceiptId, buildAuthorizationReceipt, signAuthorizationReceipt } from '../../src/domain/authorization.mjs';
import { observeExecution } from '../../src/application/observations/observe-execution.mjs';
import { normalizeExecution } from '../../src/domain/execution.mjs';

const errorCodeIs = (error: unknown, code: string): boolean => error instanceof Error && 'code' in error && error.code === code;

const account = privateKeyToAccount(`0x${'1'.repeat(64)}`);
const executor = `0x${'a'.repeat(40)}`;
const intentInput = { intentId: 'authorized-intent-1', chainId: 8453, action: 'TRANSFER', asset: 'eip155:8453/native', amount: '10', sender: executor, recipient: `0x${'b'.repeat(40)}`, validUntil: 2_000, nonce: '7' };

async function signedAuthorization(intent = intentInput, nonceByte = '2') {
  const draft = buildAuthorization({ intent, principal: { type: 'user', id: 'user-1', account: account.address }, authorizer: { type: 'eip712', address: account.address }, delegate: { agentId: 'agent-1', executor }, issuedAt: 1_000, notBefore: 1_000, expiresAt: 2_000, authorizationNonce: `0x${nonceByte.repeat(64)}`, maxUses: '1', audience: 'priorseal', policyHash: `0x${'0'.repeat(64)}` });
  return buildAuthorization({ ...draft, signature: await account.signTypedData(authorizationTypedData(draft)) });
}

test('EOA authorization proves the signer approved canonical intent and agent fields', async () => {
  const authorization = await signedAuthorization();
  assert.equal(authorization.schema, 'priorseal.authorization.v2');
  assert.equal((await verifyAuthorization(authorization, { now: 1_001 })).valid, true);
  assert.equal((await verifyAuthorization({ ...authorization, delegate: { ...authorization.delegate, executor: `0x${'c'.repeat(40)}` } }, { now: 1_001 })).valid, false);
  const { authorizationId, ...withoutId } = authorization;
  const changedAgent = buildAuthorization({ ...withoutId, delegate: { ...authorization.delegate, agentId: 'agent-impersonated' } });
  assert.equal((await verifyAuthorization(changedAgent, { now: 1_001 })).code, 'INVALID_AUTHORIZATION_SIGNATURE');
});

test('legacy v1 authorizations remain verifiable', async () => {
  const current = buildAuthorization({ intent: intentInput, principal: { type: 'user', id: 'user-1', account: account.address }, authorizer: { type: 'eip712', address: account.address }, delegate: { agentId: 'legacy-label', executor }, issuedAt: 1_000, notBefore: 1_000, expiresAt: 2_000, authorizationNonce: `0x${'3'.repeat(64)}`, maxUses: '1', audience: 'priorseal', policyHash: `0x${'0'.repeat(64)}`, schema: 'priorseal.authorization.v1', domain: 'priorseal/authorization/v1' });
  const legacy = buildAuthorization({ ...current, signature: await account.signTypedData(authorizationTypedData(current)) });
  assert.equal((await verifyAuthorization(legacy, { now: 1_001 })).valid, true);
});

test('new authorization APIs reject organization principals while signed legacy receipts remain verifiable', async () => {
  const userAuthorization = await signedAuthorization();
  const { authorizationId: _userId, signature: _userSignature, ...unsignedUserAuthorization } = userAuthorization;
  const unsignedOrganizationAuthorization = { ...unsignedUserAuthorization, principal: { ...userAuthorization.principal, type: 'organization' as const } };
  const typedData = authorizationTypedData(userAuthorization);
  const organizationAuthorization = {
    ...unsignedOrganizationAuthorization,
    signature: await account.signTypedData({ ...typedData, message: { ...typedData.message, principalType: 'organization' } }),
    authorizationId: `auth_${hashJson(unsignedOrganizationAuthorization).slice(0, 32)}`,
  };

  assert.throws(() => buildAuthorization(organizationAuthorization), (error: unknown) => errorCodeIs(error, 'INVALID_AUTHORIZATION'));
  assert.equal((await verifyAuthorization(organizationAuthorization, { now: 1_001 })).code, 'INVALID_AUTHORIZATION');

  const issuerKeys = generateKeyPairSync('ed25519');
  const privateKeyPem = issuerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicKeyPem = issuerKeys.publicKey.export({ type: 'spki', format: 'pem' });
  const acceptedAt = 1_001;
  const userAcceptance = signAuthorizationReceipt(buildAuthorizationReceipt({ authorization: userAuthorization, issuer: 'test', keyId: 'key-1', acceptedAt }), privateKeyPem);
  const organizationAuthorizationHash = hashJson(organizationAuthorization);
  const { signature: _acceptanceSignature, ...unsignedAcceptance } = userAcceptance;
  const organizationAcceptance = signAuthorizationReceipt({
    ...unsignedAcceptance,
    authorizationId: organizationAuthorization.authorizationId,
    authorizationHash: organizationAuthorizationHash,
    entryHash: hashJson({ sequence: userAcceptance.sequence, authorizationHash: organizationAuthorizationHash, acceptedAt, previousEntryHash: userAcceptance.previousEntryHash }),
  }, privateKeyPem);
  const execution = { chainId: 8453, txHash: `0x${'5'.repeat(64)}`, status: 'CONFIRMED', action: 'TRANSFER', sender: executor, recipient: intentInput.recipient, asset: intentInput.asset, amount: intentInput.amount, nonce: intentInput.nonce, executedAt: 1_100, observedAt: 1_101, confirmations: 1, gasUsed: '21000', transfers: [], finalityState: 'CONFIRMED' };
  const userReceipt = buildAuthorizedReceipt({ authorization: userAuthorization, acceptance: userAcceptance, execution, issuer: 'test', keyId: 'key-1', issuedAt: 1_101, schema: LEGACY_AUTHORIZED_RECEIPT_SCHEMA });
  const organizationReceipt = {
    ...userReceipt,
    authorizationHash: organizationAuthorizationHash,
    authorizationEvidence: { ...userReceipt.authorizationEvidence, authorization: organizationAuthorization, acceptance: organizationAcceptance },
  };
  organizationReceipt.receiptId = authorizedReceiptId(organizationReceipt);
  const signedLegacyReceipt = signReceipt(organizationReceipt, privateKeyPem);
  assert.equal((await verifyAuthorizedReceipt(signedLegacyReceipt, publicKeyPem)).valid, true);

  await assert.rejects(
    () => authorizeIntent({ input: organizationAuthorization as Parameters<typeof authorizeIntent>[0]['input'], store: createMemoryStore(), privateKeyPem, issuer: 'test', keyId: 'key-1', now: () => 1_001_000 }),
    (error: unknown) => errorCodeIs(error, 'INVALID_AUTHORIZATION'),
  );
});

test('new authorization construction rejects Hyperliquid, ERC-4337, Safe and EIP-7702 profiles', () => {
  const base = { principal: { type: 'user', id: 'user-1', account: account.address }, authorizer: { type: 'eip712', address: account.address }, delegate: { agentId: 'agent-1', executor }, issuedAt: 1_000, notBefore: 1_000, expiresAt: 2_000, authorizationNonce: `0x${'6'.repeat(64)}`, maxUses: '1', audience: 'priorseal', policyHash: `0x${'0'.repeat(64)}` };
  const unsupportedIntents = [
    { ...intentInput, schema: 'priorseal.intent.v2', executionProfile: 'priorseal.execution-profile.erc4337-user-operation.v1', action: 'ERC4337_USER_OPERATION' },
    { ...intentInput, schema: 'priorseal.intent.v2', executionProfile: 'priorseal.execution-profile.hyperliquid-spot-ioc.v1', action: 'HYPERLIQUID_SPOT_IOC_ORDER' },
    { ...intentInput, schema: 'priorseal.intent.v2', executionProfile: 'priorseal.execution-profile.exact-call.v1', action: 'CONTRACT_CALL', eip7702: { delegateAddress: account.address, delegateCodeHash: `0x${'7'.repeat(64)}` } },
    { ...intentInput, schema: 'priorseal.intent.v2', executionProfile: 'priorseal.execution-profile.exact-call.v1', action: 'CONTRACT_CALL', accountCallProfile: 'safe-4337.v1' },
  ];
  for (const intent of unsupportedIntents) {
    assert.throws(() => buildAuthorization({ ...base, intent }), (error: unknown) => errorCodeIs(error, 'UNSUPPORTED_EXECUTION_PROFILE'));
  }
});

test('new issuance rejects contradictory executor identity without changing historical verification', async () => {
  const mismatchedIntent = { ...intentInput, intentId: 'executor-mismatch', sender: `0x${'b'.repeat(40)}` };
  const authorization = await signedAuthorization(mismatchedIntent, '8');
  assert.equal((await verifyAuthorization(authorization, { now: 1_001 })).valid, true);
  const issuerKeys = generateKeyPairSync('ed25519');
  await assert.rejects(
    () => authorizeIntent({ input: authorization, store: createMemoryStore(), privateKeyPem: issuerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }), issuer: 'test', keyId: 'key-1', now: () => 1_001_000 }),
    (error: unknown) => errorCodeIs(error, 'INVALID_AUTHORIZATION'),
  );
});

test('ERC-1271 verifier availability failures remain distinguishable from invalid signatures', async () => {
  const safe = `0x${'c'.repeat(40)}`;
  const authorization = buildAuthorization({ intent: intentInput, principal: { type: 'user', id: 'user-1', account: safe }, authorizer: { type: 'eip1271', address: safe }, delegate: { agentId: 'agent-1', executor }, issuedAt: 1_000, notBefore: 1_000, expiresAt: 2_000, authorizationNonce: `0x${'a'.repeat(64)}`, maxUses: '1', audience: 'priorseal', policyHash: `0x${'0'.repeat(64)}`, signature: '0x01' });
  const unavailable = await verifyAuthorization(authorization, { now: 1_001, verifyContractSignature: async () => { const error: Error & { code?: string } = new Error('RPC unavailable'); error.code = 'AUTHORIZATION_VERIFIER_UNAVAILABLE'; throw error; } });
  assert.equal(unavailable.code, 'AUTHORIZATION_VERIFIER_UNAVAILABLE');
  assert.equal((await verifyAuthorization(authorization, { now: 1_001, verifyContractSignature: async () => false })).code, 'INVALID_AUTHORIZATION_SIGNATURE');
});

test('accepted authorization is single-use and produces a self-checking v3 receipt while v2 remains verifiable', async () => {
  const issuerKeys = generateKeyPairSync('ed25519');
  const privateKeyPem = issuerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicKeyPem = issuerKeys.publicKey.export({ type: 'spki', format: 'pem' });
  const authorization = await signedAuthorization();
  const store = createMemoryStore({ clock: () => 1_001_000 });
  const accepted = await authorizeIntent({ input: authorization, store, privateKeyPem, issuer: 'test', keyId: 'key-1', now: () => 1_001_000 });
  const execution = { chainId: 8453, txHash: `0x${'3'.repeat(64)}`, status: 'CONFIRMED', action: 'TRANSFER', sender: executor, recipient: intentInput.recipient, asset: intentInput.asset, amount: intentInput.amount, nonce: intentInput.nonce, executedAt: 1_100, observedAt: 1_101, confirmations: 12, gasUsed: '21000', transfers: [], finalityState: 'CONFIRMED' };
  assert.equal((await store.bindAuthorization(authorization.authorizationId, execution.txHash)).ok, true);
  assert.equal((await store.bindAuthorization(authorization.authorizationId, `0x${'4'.repeat(64)}`)).code, 'AUTHORIZATION_ALREADY_USED');
  const receipt = signReceipt(buildAuthorizedReceipt({ authorization: accepted.response.authorization, acceptance: accepted.response.acceptance, execution, issuer: 'test', keyId: 'key-1', issuedAt: 1_101 }), privateKeyPem);
  assert.equal(receipt.schema, 'priorseal.execution-receipt.v3');
  assert.equal(receipt.executionStatus, 'CONFIRMED');
  assert.equal(receipt.compliance!.status, 'COMPLIANT');
  assert.equal(receipt.binding.bound, true);
  assert.equal((await verifyAuthorizedReceipt(receipt, publicKeyPem)).valid, true);
  assert.equal((await verifyAuthorizedReceipt(receipt, publicKeyPem, { key: { keyId: 'key-1', issuer: 'test', algorithm: 'Ed25519', publicKey: publicKeyPem, status: 'revoked', validFrom: null, validUntil: null } })).code, 'INVALID_KEY');
  assert.equal((await verifyAuthorizedReceipt(receipt, publicKeyPem, { key: { keyId: 'key-1', issuer: 'test', algorithm: 'Ed25519', publicKey: publicKeyPem, status: 'retired', validFrom: 1_050, validUntil: null } })).code, 'KEY_NOT_YET_VALID');
  assert.equal((await verifyAuthorizedReceipt(receipt, publicKeyPem, { now: 1_000 })).code, 'NOT_YET_VALID');
  assert.equal((await verifyAuthorizedReceipt(signReceipt({ ...receipt, outcome: 'FAILED' }, privateKeyPem), publicKeyPem)).code, 'OUTCOME_MISMATCH');
  assert.equal((await verifyAuthorizedReceipt(signReceipt({ ...receipt, validUntil: 1_999 }, privateKeyPem), publicKeyPem)).code, 'VALID_UNTIL_MISMATCH');
  const extendedAuthorization = structuredClone(receipt);
  (extendedAuthorization.authorizationEvidence.authorization as Record<string, unknown>).unsignedPrivilege = true;
  assert.equal((await verifyAuthorizedReceipt(signReceipt(extendedAuthorization, privateKeyPem), publicKeyPem)).code, 'UNKNOWN_FIELD');
  assert.equal((await verifyAuthorizedReceipt(signReceipt({ ...receipt, unsignedClaim: true }, privateKeyPem), publicKeyPem)).code, 'UNKNOWN_FIELD');
  assert.equal((await verifyAuthorizedReceipt({ ...receipt, signature: `${receipt.signature}!` }, publicKeyPem)).code, 'INVALID_SIGNATURE');
  const legacy = signReceipt(buildAuthorizedReceipt({ authorization: accepted.response.authorization, acceptance: accepted.response.acceptance, execution, issuer: 'test', keyId: 'key-1', issuedAt: 1_101, schema: LEGACY_AUTHORIZED_RECEIPT_SCHEMA }), privateKeyPem);
  assert.equal(legacy.schema, 'priorseal.execution-receipt.v2');
  assert.equal(legacy.compliance, undefined);
  assert.equal((await verifyAuthorizedReceipt(legacy, publicKeyPem)).valid, true);
  assert.notEqual(legacy.receiptId, receipt.receiptId);
});

test('exact-call mismatch is signed as confirmed non-compliance', async () => {
  const issuerKeys = generateKeyPairSync('ed25519');
  const privateKeyPem = issuerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicKeyPem = issuerKeys.publicKey.export({ type: 'spki', format: 'pem' });
  const exactIntent = { ...intentInput, intentId: 'exact-call-1', callTarget: intentInput.recipient, calldataHash: `0x${'5'.repeat(64)}`, transactionValue: '10' };
  const authorization = await signedAuthorization(exactIntent, '6');
  const store = createMemoryStore({ clock: () => 1_001_000 });
  const accepted = await authorizeIntent({ input: authorization, store, privateKeyPem, issuer: 'test', keyId: 'key-1', now: () => 1_001_000 });
  const execution = { chainId: 8453, txHash: `0x${'7'.repeat(64)}`, status: 'CONFIRMED', action: 'TRANSFER', sender: executor, recipient: intentInput.recipient, target: intentInput.recipient, calldataHash: `0x${'8'.repeat(64)}`, nativeValue: '10', asset: intentInput.asset, amount: intentInput.amount, nonce: intentInput.nonce, executedAt: 1_100, observedAt: 1_101, confirmations: 12, gasUsed: '21000', transfers: [], finalityState: 'CONFIRMED' };
  const receipt = signReceipt(buildAuthorizedReceipt({ authorization: accepted.response.authorization, acceptance: accepted.response.acceptance, execution, issuer: 'test', keyId: 'key-1', issuedAt: 1_101 }), privateKeyPem);
  assert.equal(receipt.binding.bound, false);
  assert.deepEqual(receipt.reasonCodes, ['CALLDATA_MISMATCH']);
  assert.equal(receipt.outcome, 'COMPLETED');
  assert.deepEqual(receipt.compliance, { schema: 'priorseal.compliance-assessment.v1', status: 'NON_COMPLIANT', reasonCodes: ['CALLDATA_MISMATCH'] });
  assert.equal((await verifyAuthorizedReceipt(receipt, publicKeyPem)).valid, true);
  const changedAssessment = structuredClone(receipt);
  changedAssessment.compliance!.status = 'COMPLIANT';
  assert.equal((await verifyAuthorizedReceipt(signReceipt(changedAssessment, privateKeyPem), publicKeyPem)).code, 'COMPLIANCE_MISMATCH');
});

test('a final but unrelated transaction is not assessable rather than evidence of breach', async () => {
  const issuerKeys = generateKeyPairSync('ed25519');
  const privateKeyPem = issuerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicKeyPem = issuerKeys.publicKey.export({ type: 'spki', format: 'pem' });
  const authorization = await signedAuthorization(intentInput, '9');
  const store = createMemoryStore({ clock: () => 1_001_000 });
  const accepted = await authorizeIntent({ input: authorization, store, privateKeyPem, issuer: 'test', keyId: 'key-1', now: () => 1_001_000 });
  const execution = { chainId: 8453, txHash: `0x${'9'.repeat(64)}`, status: 'CONFIRMED', action: 'TRANSFER', sender: `0x${'d'.repeat(40)}`, recipient: intentInput.recipient, asset: intentInput.asset, amount: intentInput.amount, nonce: intentInput.nonce, executedAt: 1_100, observedAt: 1_101, confirmations: 12, gasUsed: '21000', transfers: [], finalityState: 'CONFIRMED' };
  const receipt = signReceipt(buildAuthorizedReceipt({ authorization: accepted.response.authorization, acceptance: accepted.response.acceptance, execution, issuer: 'test', keyId: 'key-1', issuedAt: 1_101 }), privateKeyPem);
  assert.equal(receipt.outcome, 'COMPLETED');
  assert.deepEqual(receipt.compliance, { schema: 'priorseal.compliance-assessment.v1', status: 'NOT_ASSESSABLE', reasonCodes: ['EXECUTOR_MISMATCH'] });
  assert.equal((await verifyAuthorizedReceipt(receipt, publicKeyPem)).valid, true);
});

test('insufficient finality and missing constrained gas remain not assessable', async () => {
  const issuerKeys = generateKeyPairSync('ed25519');
  const privateKeyPem = issuerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicKeyPem = issuerKeys.publicKey.export({ type: 'spki', format: 'pem' });
  const constrainedIntent = { ...intentInput, intentId: 'evidence-completeness', constraints: { minConfirmations: 12, maxGasUsed: '21000' } };
  const authorization = await signedAuthorization(constrainedIntent, 'b');
  const accepted = await authorizeIntent({ input: authorization, store: createMemoryStore({ clock: () => 1_001_000 }), privateKeyPem, issuer: 'test', keyId: 'key-1', now: () => 1_001_000 });
  const execution = { chainId: 8453, txHash: `0x${'b'.repeat(64)}`, status: 'CONFIRMED', action: 'TRANSFER', sender: executor, recipient: intentInput.recipient, asset: intentInput.asset, amount: intentInput.amount, nonce: intentInput.nonce, executedAt: 1_100, observedAt: 1_101, confirmations: 1, gasUsed: '21000', transfers: [], finalityState: 'INSUFFICIENT_FINALITY' };
  const pendingReceipt = signReceipt(buildAuthorizedReceipt({ authorization: accepted.response.authorization, acceptance: accepted.response.acceptance, execution, issuer: 'test', keyId: 'key-1', issuedAt: 1_101 }), privateKeyPem);
  assert.equal(pendingReceipt.outcome, 'PENDING');
  assert.deepEqual(pendingReceipt.compliance, { schema: 'priorseal.compliance-assessment.v1', status: 'NOT_ASSESSABLE', reasonCodes: ['EXECUTION_PENDING'] });
  assert.equal((await verifyAuthorizedReceipt(pendingReceipt, publicKeyPem)).valid, true);

  const { gasUsed: _gasUsed, ...withoutGas } = execution;
  const missingGas = { ...withoutGas, txHash: `0x${'c'.repeat(64)}`, confirmations: 12, finalityState: 'CONFIRMED' };
  const missingGasReceipt = signReceipt(buildAuthorizedReceipt({ authorization: accepted.response.authorization, acceptance: accepted.response.acceptance, execution: missingGas, issuer: 'test', keyId: 'key-1', issuedAt: 1_101 }), privateKeyPem);
  assert.equal(missingGasReceipt.binding.bound, false);
  assert.deepEqual(missingGasReceipt.reasonCodes, ['EXECUTION_UNAVAILABLE']);
  assert.deepEqual(missingGasReceipt.compliance, { schema: 'priorseal.compliance-assessment.v1', status: 'NOT_ASSESSABLE', reasonCodes: ['EXECUTION_UNAVAILABLE'] });
  assert.equal((await verifyAuthorizedReceipt(missingGasReceipt, publicKeyPem)).valid, true);
});

test('exact-call profile completes despite multi-transfer swap logs when exact transaction bytes match', async () => {
  const issuerKeys = generateKeyPairSync('ed25519');
  const privateKeyPem = issuerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicKeyPem = issuerKeys.publicKey.export({ type: 'spki', format: 'pem' });
  const router = `0x${'c'.repeat(40)}`;
  const calldataHash = `0x${'5'.repeat(64)}`;
  const exactIntent = {
    ...intentInput,
    schema: 'priorseal.intent.v2',
    executionProfile: 'priorseal.execution-profile.exact-call.v1',
    intentId: 'agent-swap-exact-call',
    action: 'CONTRACT_CALL',
    recipient: router,
    callTarget: router,
    calldataHash,
    transactionValue: '0',
  };
  const authorization = await signedAuthorization(exactIntent, '7');
  const store = createMemoryStore({ clock: () => 1_001_000 });
  const accepted = await authorizeIntent({ input: authorization, store, privateKeyPem, issuer: 'test', keyId: 'key-1', now: () => 1_001_000 });
  const execution = {
    chainId: 8453,
    txHash: `0x${'8'.repeat(64)}`,
    status: 'CONFIRMED',
    action: 'CONTRACT_CALL',
    sender: executor,
    recipient: `0x${'d'.repeat(40)}`,
    target: router,
    calldataHash,
    nativeValue: '0',
    asset: 'eip155:8453/erc20:0x2222222222222222222222222222222222222222',
    amount: '999',
    nonce: intentInput.nonce,
    executedAt: 1_100,
    observedAt: 1_101,
    confirmations: 12,
    gasUsed: '180000',
    transfers: [{}, {}, {}],
    finalityState: 'CONFIRMED',
  };
  const receipt = signReceipt(buildAuthorizedReceipt({ authorization: accepted.response.authorization, acceptance: accepted.response.acceptance, execution, issuer: 'test', keyId: 'key-1', issuedAt: 1_101 }), privateKeyPem);
  assert.equal(receipt.binding.bound, true);
  assert.equal(receipt.outcome, 'COMPLETED');
  assert.equal(receipt.compliance!.status, 'COMPLIANT');
  assert.deepEqual(receipt.reasonCodes, []);
  assert.equal((await verifyAuthorizedReceipt(receipt, publicKeyPem)).valid, true);
});

test('authorization accepted after execution is preserved as explicit non-compliance evidence', async () => {
  const issuerKeys = generateKeyPairSync('ed25519');
  const privateKeyPem = issuerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicKeyPem = issuerKeys.publicKey.export({ type: 'spki', format: 'pem' });
  const authorization = await signedAuthorization({ ...intentInput, intentId: 'post-hoc-1' }, '9');
  const store = createMemoryStore({ clock: () => 1_200_000 });
  const accepted = await authorizeIntent({ input: authorization, store, privateKeyPem, issuer: 'test', keyId: 'key-1', now: () => 1_200_000 });
  const execution = { chainId: 8453, txHash: `0x${'a'.repeat(64)}`, status: 'CONFIRMED', action: 'TRANSFER', sender: executor, recipient: intentInput.recipient, asset: intentInput.asset, amount: intentInput.amount, nonce: intentInput.nonce, executedAt: 1_100, observedAt: 1_201, confirmations: 12, gasUsed: '21000', transfers: [], finalityState: 'CONFIRMED' };
  const receipt = signReceipt(buildAuthorizedReceipt({ authorization: accepted.response.authorization, acceptance: accepted.response.acceptance, execution, issuer: 'test', keyId: 'key-1', issuedAt: 1_201 }), privateKeyPem);
  assert.equal(receipt.binding.bound, false);
  assert.ok(receipt.reasonCodes.includes('AUTHORIZATION_AFTER_EXECUTION'));
  assert.equal(receipt.outcome, 'COMPLETED');
  assert.equal(receipt.compliance!.status, 'NON_COMPLIANT');
  assert.equal((await verifyAuthorizedReceipt(receipt, publicKeyPem)).valid, true);
});

test('execution outside the narrower authorization window is non-compliant', async () => {
  const issuerKeys = generateKeyPairSync('ed25519');
  const privateKeyPem = issuerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicKeyPem = issuerKeys.publicKey.export({ type: 'spki', format: 'pem' });
  const draft = buildAuthorization({ intent: { ...intentInput, intentId: 'authorization-window-1' }, principal: { type: 'user', id: 'user-1', account: account.address }, authorizer: { type: 'eip712', address: account.address }, delegate: { agentId: 'agent-1', executor }, issuedAt: 1_000, notBefore: 1_000, expiresAt: 1_200, authorizationNonce: `0x${'d'.repeat(64)}`, maxUses: '1', audience: 'priorseal', policyHash: `0x${'0'.repeat(64)}` });
  const authorization = buildAuthorization({ ...draft, signature: await account.signTypedData(authorizationTypedData(draft)) });
  const store = createMemoryStore({ clock: () => 1_001_000 });
  const accepted = await authorizeIntent({ input: authorization, store, privateKeyPem, issuer: 'test', keyId: 'key-1', now: () => 1_001_000 });
  const execution = { chainId: 8453, txHash: `0x${'e'.repeat(64)}`, status: 'CONFIRMED', action: 'TRANSFER', sender: executor, recipient: intentInput.recipient, asset: intentInput.asset, amount: intentInput.amount, nonce: intentInput.nonce, executedAt: 1_300, observedAt: 1_301, confirmations: 12, gasUsed: '21000', transfers: [], finalityState: 'CONFIRMED' };
  const receipt = signReceipt(buildAuthorizedReceipt({ authorization: accepted.response.authorization, acceptance: accepted.response.acceptance, execution, issuer: 'test', keyId: 'key-1', issuedAt: 1_301 }), privateKeyPem);
  assert.deepEqual(receipt.reasonCodes, ['OUTSIDE_AUTHORIZATION_WINDOW']);
  assert.equal(receipt.outcome, 'COMPLETED');
  assert.equal(receipt.compliance!.status, 'NON_COMPLIANT');
  assert.equal((await verifyAuthorizedReceipt(receipt, publicKeyPem)).valid, true);
});

test('v3 receipt embeds and verifies the principal identity policy snapshot', async () => {
  const issuerKeys = generateKeyPairSync('ed25519');
  const privateKeyPem = issuerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicKeyPem = issuerKeys.publicKey.export({ type: 'spki', format: 'pem' });
  const policy = { policyId: 'identity-v1', principals: [{ id: 'verified-user', type: 'user', account: account.address, authorizerType: 'eip712' }], allowedChainIds: [8453], requireDistinctAuthorizerAndExecutor: true };
  const draft = buildAuthorization({ intent: { ...intentInput, intentId: 'identity-policy-1' }, principal: { type: 'user', id: 'verified-user', account: account.address }, authorizer: { type: 'eip712', address: account.address }, delegate: { agentId: 'agent-1', executor }, issuedAt: 1_000, notBefore: 1_000, expiresAt: 2_000, authorizationNonce: `0x${'f'.repeat(64)}`, maxUses: '1', audience: 'priorseal', policyHash: `0x${hashJson(policy)}` });
  const authorization = buildAuthorization({ ...draft, signature: await account.signTypedData(authorizationTypedData(draft)) });
  const store = createMemoryStore({ clock: () => 1_001_000 });
  const accepted = await authorizeIntent({ input: authorization, store, privateKeyPem, issuer: 'test', keyId: 'key-1', policy, now: () => 1_001_000 });
  const execution = { chainId: 8453, txHash: `0x${'1'.repeat(64)}`, status: 'CONFIRMED', action: 'TRANSFER', sender: executor, recipient: intentInput.recipient, asset: intentInput.asset, amount: intentInput.amount, nonce: intentInput.nonce, executedAt: 1_100, observedAt: 1_101, confirmations: 12, gasUsed: '21000', transfers: [], finalityState: 'CONFIRMED' };
  const receipt = signReceipt(buildAuthorizedReceipt({ authorization: accepted.response.authorization, acceptance: accepted.response.acceptance, policyEvidence: accepted.response.policyEvidence as Parameters<typeof buildAuthorizedReceipt>[0]['policyEvidence'], execution, issuer: 'test', keyId: 'key-1', issuedAt: 1_101 }), privateKeyPem);
  const embeddedPolicy = receipt.authorizationEvidence.policy.document as typeof policy;
  assert.equal(embeddedPolicy.policyId, 'identity-v1');
  assert.equal(embeddedPolicy.requireDistinctAuthorizerAndExecutor, true);
  assert.equal((await verifyAuthorizedReceipt(receipt, publicKeyPem)).valid, true);
  const mutated = structuredClone(receipt);
  (mutated.authorizationEvidence.policy.document as typeof policy).principals[0].id = 'lookalike';
  assert.equal((await verifyAuthorizedReceipt(signReceipt(mutated, privateKeyPem), publicKeyPem)).code, 'INVALID_POLICY_EVIDENCE');
});

test('required transparency failure does not consume the authorization', async () => {
  const issuerKeys = generateKeyPairSync('ed25519');
  const privateKeyPem = issuerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const authorization = await signedAuthorization({ ...intentInput, intentId: 'anchor-gate-1' }, '3');
  const store = createMemoryStore({ clock: () => 1_001_000 });
  await authorizeIntent({ input: authorization, store, privateKeyPem, issuer: 'test', keyId: 'key-1', now: () => 1_001_000 });
  const txHash = `0x${'4'.repeat(64)}`;
  const observer: Parameters<typeof observeExecution>[0]['observer'] = async () => normalizeExecution({ chainId: 8453, txHash, status: 'CONFIRMED', action: 'TRANSFER', sender: executor, recipient: intentInput.recipient, asset: intentInput.asset, amount: intentInput.amount, nonce: intentInput.nonce, executedAt: 1_100, observedAt: 1_101, confirmations: 12, gasUsed: '21000', transfers: [], finalityState: 'CONFIRMED' });
  let before: number | undefined;
  await assert.rejects(() => observeExecution({ input: { authorizationId: authorization.authorizationId, chainId: 8453, txHash, confirmations: 12 }, store, observer, issuer: 'test', keyId: 'key-1', transparencyProvider: async (_acceptance, options) => { before = options?.before; const error: Error & { code?: string } = new Error('anchor required'); error.code = 'TRANSPARENCY_ANCHOR_REQUIRED'; throw error; } }), (error: unknown) => errorCodeIs(error, 'TRANSPARENCY_ANCHOR_REQUIRED'));
  assert.equal(before, 1_100);
  assert.equal((await store.getAuthorization(authorization.authorizationId))!.boundTxHash, null);
});

test('legacy authorization schemas cannot be newly accepted', async () => {
  const issuerKeys = generateKeyPairSync('ed25519');
  const privateKeyPem = issuerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const draft = buildAuthorization({ intent: { ...intentInput, intentId: 'legacy-issuance' }, principal: { type: 'user', id: 'user-1', account: account.address }, authorizer: { type: 'eip712', address: account.address }, delegate: { agentId: 'legacy-label', executor }, issuedAt: 1_000, expiresAt: 2_000, authorizationNonce: `0x${'4'.repeat(64)}`, maxUses: '1', audience: 'priorseal', policyHash: `0x${'0'.repeat(64)}`, schema: 'priorseal.authorization.v1', domain: 'priorseal/authorization/v1' });
  const legacy = buildAuthorization({ ...draft, signature: await account.signTypedData(authorizationTypedData(draft)) });
  await assert.rejects(() => authorizeIntent({ input: legacy, store: createMemoryStore(), privateKeyPem, issuer: 'test', keyId: 'key-1', now: () => 1_001_000 }), (error: unknown) => errorCodeIs(error, 'INVALID_AUTHORIZATION'));
});

test('authorization nonce uniqueness and atomic acceptance are enforced in memory', async () => {
  const issuerKeys = generateKeyPairSync('ed25519');
  const privateKeyPem = issuerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const store = createMemoryStore();
  const first = await signedAuthorization({ ...intentInput, intentId: 'nonce-first' }, '5');
  const second = await signedAuthorization({ ...intentInput, intentId: 'nonce-second' }, '5');
  await authorizeIntent({ input: first, store, privateKeyPem, issuer: 'test', keyId: 'key-1', now: () => 1_001_000 });
  await assert.rejects(() => authorizeIntent({ input: second, store, privateKeyPem, issuer: 'test', keyId: 'key-1', now: () => 1_001_000 }), (error: unknown) => errorCodeIs(error, 'AUTHORIZATION_NONCE_REUSED'));
  const before = (await store.listAuthorizationLog()).length;
  const atomicFailure = await signedAuthorization({ ...intentInput, intentId: 'atomic-failure' }, '6');
  await assert.rejects(() => store.saveAcceptedAuthorization({ authorization: atomicFailure, acceptedAt: 1_001, createRecord: () => { throw new Error('signing failed'); } }), /signing failed/);
  assert.equal((await store.listAuthorizationLog()).length, before);
});
