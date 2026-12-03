import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRuntimeConfig } from '../../src/bootstrap/runtime-config.mjs';
import { parsePolicyDocument } from '../../src/infrastructure/policy/file-policy-provider.mjs';
import { parseKeyRegistryDocument } from '../../src/infrastructure/keys/file-key-registry.mjs';
import { generateKeyPairSync } from 'node:crypto';
import { createPriorSealRuntime, createPriorSealBackgroundRuntime } from '../../src/bootstrap/create-runtime.mjs';
import { testD1 } from '../support/d1.mjs';

const privateKeyPem = '-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----';
const publicKeyPem = '-----BEGIN PUBLIC KEY-----\ntest\n-----END PUBLIC KEY-----';
const policy = { policyId: 'public-beta', allowedChainIds: [8453], allowedActions: ['TRANSFER'], minConfirmations: 12, timestampPolicy: { schema: 'priorseal.timestamp-policy.v1', profile: 'digicert-rfc3161-v1', maxClockSkewSeconds: 300 } };

function workerEnvironment(overrides: Record<string, string> = {}) {
  return {
    PRIORSEAL_RUNTIME: 'cloudflare-workers',
    PRIORSEAL_DATABASE_BACKEND: 'd1',
    PRIORSEAL_ENVIRONMENT: 'production',
    PRIORSEAL_ISSUER: 'priorseal.xyz',
    PRIORSEAL_KEY_ID: 'production-1',
    PRIORSEAL_BUILD_VERSION: 'worker-test',
    PRIORSEAL_AUTHORIZATION_AUDIENCE: 'priorseal.xyz',
    PRIORSEAL_PRIVATE_KEY_PEM: privateKeyPem.replaceAll('\n', '\\n'),
    PRIORSEAL_PUBLIC_KEY_PEM: publicKeyPem.replaceAll('\n', '\\n'),
    PRIORSEAL_POLICY_JSON: JSON.stringify(policy),
    PRIORSEAL_ALLOW_SELF_ASSERTED_PRINCIPALS: 'true',
    PRIORSEAL_PREEXECUTION_PROOF_MODE: 'rfc3161',
    PRIORSEAL_CORS_ORIGINS: 'https://priorseal.xyz',
    PRIORSEAL_TRUST_PROXY: 'true',
    ...overrides,
  };
}

test('Cloudflare production config accepts inline secrets and D1 without PostgreSQL URLs', () => {
  const config = loadRuntimeConfig(workerEnvironment());
  assert.equal(config.runtime, 'cloudflare-workers');
  assert.equal(config.databaseBackend, 'd1');
  assert.equal(config.databaseUrl, undefined);
  assert.equal(config.databaseDirectUrl, undefined);
  assert.equal(config.privateKeyPem, privateKeyPem);
  assert.equal(config.publicKeyPem, publicKeyPem);
  assert.ok(config.policyJson);
  const parsedPolicy = parsePolicyDocument(config.policyJson);
  assert.equal(parsedPolicy?.timestampPolicy?.profile, 'digicert-rfc3161-v1');
});

test('Cloudflare production config fails closed on partial key and malformed JSON secrets', () => {
  assert.throws(() => loadRuntimeConfig(workerEnvironment({ PRIORSEAL_PUBLIC_KEY_PEM: '' })), /configured together/);
  assert.throws(() => loadRuntimeConfig(workerEnvironment({ PRIORSEAL_POLICY_JSON: '{' })), /must be valid JSON/);
  assert.throws(() => loadRuntimeConfig(workerEnvironment({ PRIORSEAL_ARCHIVE_CREDENTIALS_JSON: '[]' })), /1-1000 credentials/);
  assert.throws(() => loadRuntimeConfig(workerEnvironment({ PRIORSEAL_ARCHIVE_CREDENTIALS_JSON: JSON.stringify([{ tokenHash: 'a'.repeat(64), role: 'writer' }]) })), /Invalid or duplicate archive credential/);
});

test('inline key registry parser rejects private or unknown fields', () => {
  assert.deepEqual(parseKeyRegistryDocument({ schema: 'priorseal.keys.v1', keys: [] }), []);
  assert.throws(() => parseKeyRegistryDocument({ schema: 'priorseal.keys.v1', keys: [{ issuer: 'priorseal.xyz', keyId: 'old', algorithm: 'Ed25519', publicKey: 'pem', privateKey: 'never' }] }), /unsupported field/);
});

test('authorization policy parsing rejects malformed allowlists instead of disabling them', () => {
  assert.throws(() => parsePolicyDocument({ allowedRecipients: `0x${'a'.repeat(40)}` }), /must be an array/);
  assert.throws(() => parsePolicyDocument({ allowedChainIds: ['not-a-chain'] }), /chainId must be/);
  assert.throws(() => parsePolicyDocument({ allowedAssets: ['native'] }), /canonical EIP-155 asset/);
  assert.throws(() => parsePolicyDocument({ allowedSenders: [`0x${'a'.repeat(39)}`] }), /20-byte EVM address/);
  assert.throws(() => parsePolicyDocument({ maxAmount: '-1' }), /unsigned base-10 integer/);
  assert.throws(() => parsePolicyDocument({ maxValiditySeconds: '900' }), /non-negative safe integer/);
  assert.throws(() => parsePolicyDocument({ requireDistinctAuthorizerAndExecutor: 'yes' }), /must be a boolean/);
  assert.equal(parsePolicyDocument({ requireDistinctAuthorizerAndExecutor: true })?.requireDistinctAuthorizerAndExecutor, true);
});

test('background composition preserves key validation and protocol services without creating an HTTP server', async () => {
  const fixture = testD1();
  try {
    const keys = generateKeyPairSync('ed25519');
    const config = loadRuntimeConfig({
      PRIORSEAL_PRIVATE_KEY_PEM: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
      PRIORSEAL_PUBLIC_KEY_PEM: keys.publicKey.export({ type: 'spki', format: 'pem' }),
    });
    const background = await createPriorSealBackgroundRuntime({ config, d1: fixture.database });
    assert.equal(background.server, undefined);
    assert.ok(background.baseObservationWorker?.runJob);
    assert.equal(await background.store?.health(), 'd1');
    const http = await createPriorSealRuntime({ config, d1: fixture.database });
    assert.equal(typeof http.server.listen, 'function');
    assert.ok(http.baseObservationWorker?.runJob);
    const mismatched = generateKeyPairSync('ed25519');
    await assert.rejects(() => createPriorSealRuntime({
      config: { ...config, publicKeyPem: mismatched.publicKey.export({ type: 'spki', format: 'pem' }) },
      d1: fixture.database,
    }));
    await assert.rejects(() => createPriorSealBackgroundRuntime({ config: { ...config, publicKeyPem: publicKeyPem }, d1: fixture.database }));
  } finally { fixture.sqlite.close(); }
});
