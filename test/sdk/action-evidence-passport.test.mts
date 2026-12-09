import assert from 'node:assert/strict'
import test from 'node:test'
import { generateKeyPairSync } from 'node:crypto'
import { privateKeyToAccount } from 'viem/accounts'
import { authorizeIntent, authorizationTypedData, buildAuthorization, buildAuthorizedReceipt, buildIntent, buildVerificationBundle, createMemoryStore, hashJson } from '../../src/index.mjs'
import { signReceipt } from '../../src/domain/receipt.mjs'
import { buildReviewManifest, type ReviewManifest, createActionEvidencePassport, verifyActionEvidencePassport } from '../../sdk/dist/verifier.js'

async function fixture() {
  const pair = generateKeyPairSync('ed25519')
  const publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' })
  const privateKey = pair.privateKey.export({ type: 'pkcs8', format: 'pem' })
  const key = { issuer: 'test', keyId: 'key-1', algorithm: 'Ed25519', publicKey, status: 'active', validFrom: null, validUntil: null }
  const account = privateKeyToAccount(('0x' + '1'.repeat(64)) as `0x${string}`)
  const executor = '0x' + 'a'.repeat(40)
  const intent = buildIntent({ intentId: 'passport-test', chainId: 8453, action: 'TRANSFER', asset: 'eip155:8453/native', amount: '10', sender: executor, recipient: '0x' + 'b'.repeat(40), validUntil: 2000, nonce: '1' })
  const policy = { policyId: 'passport-policy', requireDistinctAuthorizerAndExecutor: true }
  const draft = buildAuthorization({
    intent,
    principal: { type: 'user', id: 'user-1', account: account.address },
    authorizer: { type: 'eip712', address: account.address },
    delegate: { agentId: 'passport-agent', executor },
    issuedAt: 1000, notBefore: 1000, expiresAt: 2000, authorizationNonce: '0x' + '2'.repeat(64),
    maxUses: '1', audience: 'priorseal', policyHash: '0x' + hashJson(policy),
  })
  const authorization = buildAuthorization({ ...draft, signature: await account.signTypedData(authorizationTypedData(draft)) })
  const accepted = await authorizeIntent({
    input: authorization,
    store: createMemoryStore({ clock: () => 1_001_000 }),
    privateKeyPem: privateKey,
    issuer: 'test',
    keyId: 'key-1',
    policy,
    now: () => 1_001_000,
  })
  const execution = {
    chainId: 8453, txHash: '0x' + '1'.repeat(64), status: 'CONFIRMED' as const,
    action: 'TRANSFER', sender: executor, recipient: intent.recipient, asset: intent.asset, amount: intent.amount,
    nonce: intent.nonce, executedAt: 1100, observedAt: 1101, confirmations: 12, gasUsed: '21000',
    transfers: [], finalityState: 'CONFIRMED',
  }
  const receipt = signReceipt(buildAuthorizedReceipt({
    authorization: accepted.response.authorization,
    acceptance: accepted.response.acceptance,
    policyEvidence: accepted.response.policyEvidence,
    execution,
    issuer: 'test', keyId: 'key-1', issuedAt: 1101,
  }), privateKey)
  const bundle = buildVerificationBundle({ receipt, keyRegistry: { schema: 'priorseal.keys.v1', issuer: 'test', keys: [key] }, assembledAt: 1101 })
  const manifest = await buildReviewManifest({ bundle: bundle as Parameters<typeof buildReviewManifest>[0]['bundle'], assembledAt: 1102 })
  return { manifest: manifest as ReviewManifest, key, options: { trustedKeys: key, now: 1200 } }
}

test('Action Evidence Passport is a faithful wrapper around a complete native review', async () => {
  const f = await fixture()
  const passport = await createActionEvidencePassport({
    title: 'PriorSeal evidence review',
    assembledAt: 1103,
    reviewManifest: f.manifest,
    servicePayment: { kind: 'x402-service-payment', rawJson: '{"reference":"synthetic-service-payment"}' },
  })

  const verified = await verifyActionEvidencePassport(passport, f.options as Parameters<typeof verifyActionEvidencePassport>[1])
  assert.equal(verified.valid, true, JSON.stringify(verified))
  assert.equal(verified.code, 'OK')
  assert.equal(verified.servicePayment, 'UNVERIFIED_SERVICE_PAYMENT')
  assert.equal(passport.summary.txHash, f.manifest.expectedTxHash)
})

test('Action Evidence Passport rejects a convenience summary that no longer matches native evidence', async () => {
  const f = await fixture()
  const passport = await createActionEvidencePassport({ title: 'PriorSeal evidence review', assembledAt: 1103, reviewManifest: f.manifest })
  passport.summary.txHash = '0x' + 'f'.repeat(64)
  const verified = await verifyActionEvidencePassport(passport, f.options as Parameters<typeof verifyActionEvidencePassport>[1])
  assert.equal(verified.valid, false)
  assert.equal(verified.code, 'PASSPORT_SUMMARY_MISMATCH')
})

test('Action Evidence Passport keeps x402 service-payment bytes separate and rejects a changed attachment', async () => {
  const f = await fixture()
  const passport = await createActionEvidencePassport({
    title: 'PriorSeal evidence review', assembledAt: 1103, reviewManifest: f.manifest,
    servicePayment: { kind: 'x402-service-payment', rawJson: '{"reference":"service-payment-a"}' },
  })
  assert.ok(passport.servicePayment)
  passport.servicePayment.rawJson = '{"reference":"service-payment-b"}'
  const verified = await verifyActionEvidencePassport(passport, f.options as Parameters<typeof verifyActionEvidencePassport>[1])
  assert.equal(verified.valid, false)
  assert.equal(verified.code, 'SERVICE_PAYMENT_BYTES_MISMATCH')
  assert.equal(verified.servicePayment, 'UNVERIFIED_SERVICE_PAYMENT')
})

test('Action Evidence Passport reports an invalid embedded native review without upgrading its status', async () => {
  const f = await fixture()
  const passport = await createActionEvidencePassport({ title: 'PriorSeal evidence review', assembledAt: 1103, reviewManifest: f.manifest })
  passport.reviewManifest.manifestHash = '0'.repeat(64)
  const verified = await verifyActionEvidencePassport(passport, f.options as Parameters<typeof verifyActionEvidencePassport>[1])
  assert.equal(verified.valid, false)
  assert.equal(verified.code, 'NATIVE_REVIEW_INVALID')
  assert.equal(verified.review?.code, 'MANIFEST_HASH_MISMATCH')
})
