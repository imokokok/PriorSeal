import assert from 'node:assert/strict';
import test from 'node:test';
import { hashTypedData, keccak256, toBytes } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { canonicalize } from '../../src/domain/canonical-json.mjs';
import { verifyInsightScenarioContext } from '../../src/domain/insight-scenario-context.mjs';

const now = Date.parse('2026-12-01T12:00:30.000Z');
const issuedAt = Math.floor(now / 1_000) - 10;
const validUntil = issuedAt + 120;
const signer = privateKeyToAccount(`0x${'1'.repeat(64)}`);
const domain = { name: 'Insight Telegram Read-only Assessment', version: '1' } as const;
const types = { TelegramScenarioAssessment: [
  { name: 'assessmentHash', type: 'bytes32' }, { name: 'scenario', type: 'string' },
  { name: 'verdict', type: 'uint8' }, { name: 'issuedAt', type: 'uint256' },
  { name: 'validUntil', type: 'uint256' }, { name: 'schemaVersion', type: 'uint256' },
] } as const;

async function fixture(options: { ageSeconds?: number; profileId?: string; chainId?: number; amountIn?: string } = {}) {
  const request = { scenario: 'dex_swap', input: {
    profileId: options.profileId ?? 'base-aerodrome-slipstream-weth-usdc-cl100', direction: 'token0-to-token1',
    amountIn: options.amountIn ?? '1', maxSlippageBps: 100, deadlineUnixSeconds: Math.floor(now / 1_000) + 600,
  } };
  const observedAt = new Date(now - (options.ageSeconds ?? 20) * 1_000).toISOString();
  const retrievedAt = new Date(now - 5_000).toISOString();
  const assessment = {
    schema: 'insight.telegram-dex-readonly-assessment.v1', request,
    scope: { chainId: options.chainId ?? 8453, venue: 'aerodrome-slipstream', transactionAuthority: 'none' },
    market: { profileId: request.input.profileId, direction: request.input.direction, market: 'WETH/USDC' },
    quote: { amountIn: request.input.amountIn, estimatedAmountOut: '1875.1234', observedAt, sourceFreshnessSeconds: (Date.parse(retrievedAt) - Date.parse(observedAt)) / 1_000, block: { number: '123456', hash: `0x${'a'.repeat(64)}` } },
    transactionIntent: { execution: 'not_performed', recipientBinding: 'not_collected' },
    verdict: 'ALLOW', evaluatedAt: new Date(now - 4_000).toISOString(),
    evidenceContract: {
      schema: 'insight.telegram-assessment-evidence.v2', version: 2,
      requestHash: keccak256(toBytes(canonicalize(request))), request,
      evaluatedAt: new Date(now - 4_000).toISOString(),
      inputSources: [{ path: 'input.profileId', kind: 'user_selected' }],
      observations: [{ kind: 'onchain_quote', provider: 'aerodrome-slipstream', status: 'observed', retrievedAt, observedAt, freshnessSeconds: (Date.parse(retrievedAt) - Date.parse(observedAt)) / 1_000,
        chain: { chainId: options.chainId ?? 8453, blockNumber: '123456', blockHash: `0x${'a'.repeat(64)}`, readWindow: null }, attestation: null }],
      accountState: 'not_read', transactionAuthority: 'none',
    },
  };
  const assessmentHash = keccak256(toBytes(canonicalize({ scenario: request.scenario, assessment })));
  const message = { assessmentHash, scenario: request.scenario, verdict: 0, issuedAt: BigInt(issuedAt), validUntil: BigInt(validUntil), schemaVersion: 2n };
  const signature = await signer.signTypedData({ domain, types, primaryType: 'TelegramScenarioAssessment', message });
  const decision = {
    schema: 'insight.telegram-scenario-assessment.v2', scenario: request.scenario, assessment,
    attestation: { type: 'TelegramScenarioAssessment', data: { ...message, issuedAt, validUntil, schemaVersion: 2, verdict: 0 }, attester: signer.address,
      signature, uid: hashTypedData({ domain, types, primaryType: 'TelegramScenarioAssessment', message }), signedAt: new Date(issuedAt * 1_000).toISOString(),
      validForSeconds: validUntil - issuedAt, eip712: { domain, types, primaryType: 'TelegramScenarioAssessment' } },
  };
  return { request, decision, keyRegistry: { keys: [{ key_id: 'insight-prod-1', public_key: signer.address, role: 'production', validFrom: new Date((issuedAt - 1) * 1_000).toISOString(), validUntil: new Date((validUntil + 10) * 1_000).toISOString() }], revoked: [] as { key_id: string }[] } };
}

test('verifies a signed, request-bound and fresh Insight DEX market context', async () => {
  const value = await fixture();
  const verified = await verifyInsightScenarioContext({ ...value, now });
  assert.equal(verified.marketContext?.schema, 'priorseal.read-only-market-context.v1');
  assert.equal(verified.marketContext?.route.chainId, 8453);
  assert.equal(verified.marketContext?.assessment.transactionAuthority, 'none');
  assert.equal(verified.marketContext?.request.maxSlippageBps, 100);
  assert.equal(verified.marketContext?.quote.ageSeconds, 20);
  assert.match(verified.marketContext?.contextHash ?? '', /^0x[\da-f]{64}$/i);
});

test('rejects stale quotes, unsupported routes, and a changed assessment request', async () => {
  await assert.rejects(async () => verifyInsightScenarioContext({ ...(await fixture({ ageSeconds: 61 })), now }), /MARKET_CONTEXT_INVALID_OR_STALE/);
  await assert.rejects(async () => verifyInsightScenarioContext({ ...(await fixture({ profileId: 'base-arbitrary-pool' })), now }), /MARKET_CONTEXT_INVALID_OR_STALE/);
  await assert.rejects(async () => verifyInsightScenarioContext({ ...(await fixture({ profileId: 'bnb-pancakeswap-v3-usdt-usdc', chainId: 8453 })), now }), /MARKET_CONTEXT_INVALID_OR_STALE/);
  const value = await fixture();
  await assert.rejects(async () => verifyInsightScenarioContext({ ...value, request: { ...value.request, input: { ...value.request.input, amountIn: '2' } }, now }), /SCENARIO_ATTESTATION_INVALID|SCENARIO_HASH_MISMATCH/);
  const revoked = await fixture();
  revoked.keyRegistry.revoked.push({ key_id: 'insight-prod-1' });
  await assert.rejects(async () => verifyInsightScenarioContext({ ...revoked, now }), /SCENARIO_ATTESTER_UNTRUSTED/);
});
