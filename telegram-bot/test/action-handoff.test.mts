import assert from 'node:assert/strict'
import test from 'node:test'
import { generateKeyPairSync } from 'node:crypto'
import { privateKeyToAccount } from 'viem/accounts'
import { buildExactCallIntent, parseExactCallTransaction } from 'priorseal-sdk'
import {
  buildAuthorization,
  authorizationTypedData,
  buildAuthorizationReceipt,
  signAuthorizationReceipt,
  buildAuthorizedReceipt,
} from '../../src/domain/authorization.mjs'
import { buildIntent } from '../../src/domain/intent.mjs'
import { signReceipt } from '../../src/domain/receipt.mjs'
import {
  parseTelegramActionChainAllowlist,
  parseTelegramActionRequest,
  telegramActionFeeCommitment,
  validateAcceptedAuthorization,
  validatePinnedPriorSealReceipt,
} from '../src/action-handoff.ts'
import { createTelegramUserActionRequest, handleTelegramActionHandoffApi } from '../src/action-handoff-api.ts'
import {
  buildTelegramActionWalletTransaction,
  confirmTelegramActionAuthorization,
  createTelegramAuthorizationFetch,
  loadTelegramActionHandoff,
  readTelegramActionHandoffReference,
  reportTelegramActionExecution,
} from '../../web/src/lib/telegram-action-handoff.ts'

const now = Math.floor(Date.now() / 1000)

test('action chain allowlist accepts only unique positive decimal chain IDs', () => {
  assert.deepEqual(parseTelegramActionChainAllowlist('1, 8453,42161'), [1, 8453, 42161])
  for (const invalid of [undefined, '', '*', '1,,8453', '1,1', '0', '01', '9007199254740992', '1;8453']) {
    assert.equal(parseTelegramActionChainAllowlist(invalid), null)
  }
})

function request() {
  return {
    requestId: 'run_2026_12_03_01',
    telegramUserId: 145034722,
    intentId: 'agent_payment_01',
    transaction: {
      chainId: 8453,
      from: '0x1111111111111111111111111111111111111111',
      to: '0x2222222222222222222222222222222222222222',
      nonce: '7',
      value: '0',
      data: '0xa9059cbb',
    },
    asset: 'eip155:8453/erc20:0x2222222222222222222222222222222222222222',
    amount: '1000000',
    expiresAt: now + 3_600,
    constraints: {
      minConfirmations: 12,
      finalityRequirement: 'CONFIRMATIONS',
      maxToleratedReorgDepth: 2,
      maxGasUsed: '250000',
    },
    contextCommitments: [
      {
        namespace: 'insight.report.v1',
        algorithm: 'sha256',
        digest: `0x${'ab'.repeat(32)}`,
      },
    ],
  }
}

const serviceFee = {
  schema: 'priorseal.telegram-action-service-fee.v1' as const,
  productId: 'verified_action' as const,
  totalCredits: '12',
  totalUsd: '0.12',
  components: [
    {
      routeId: 'authorization-acceptance' as const,
      credits: '3',
      priceUsd: '0.03',
    },
    {
      routeId: 'execution-observation' as const,
      credits: '9',
      priceUsd: '0.09',
    },
  ],
  paymentMethod: 'AGENT_CREDITS' as const,
  payer: 'integrated_agent_account' as const,
  gasPayer: 'user_wallet' as const,
  includesFirstEvidenceBundle: true as const,
  x402Accepted: false as const,
}

async function pricedRequestPayload() {
  const source = request()
  const commitment = await telegramActionFeeCommitment(serviceFee)
  return {
    ...source,
    contextCommitments: [...(source.contextCommitments ?? []), commitment],
  }
}

async function acceptedFixture(value = request()) {
  const parsed = await parseTelegramActionRequest(value, now, {
    allowServiceFeeCommitment: true,
  })
  const intent = buildIntent(
    buildExactCallIntent({
      transaction: parseExactCallTransaction(parsed.transaction),
      intentId: parsed.intentId,
      asset: parsed.asset,
      amount: parsed.amount,
      validUntil: parsed.expiresAt,
      constraints: {
        minConfirmations: parsed.constraints.minConfirmations,
        maxToleratedReorgDepth: parsed.constraints.maxToleratedReorgDepth!,
        maxGasUsed: parsed.constraints.maxGasUsed!,
      },
      contextCommitments: parsed.contextCommitments,
    }),
  )
  const account = privateKeyToAccount(`0x${'11'.repeat(32)}`)
  const authorizationDraft = buildAuthorization({
    intent,
    principal: {
      type: 'user',
      id: `wallet:${account.address.slice(2)}`,
      account: account.address,
    },
    authorizer: { type: 'eip712', address: account.address },
    delegate: {
      agentId: `agent:${intent.sender.slice(2)}`,
      executor: intent.sender,
    },
    issuedAt: now - 120,
    notBefore: now - 120,
    expiresAt: parsed.expiresAt,
    authorizationNonce: `0x${'22'.repeat(32)}`,
    maxUses: '1',
    audience: 'priorseal',
  })
  const authorization = buildAuthorization({
    ...authorizationDraft,
    signature: await account.signTypedData(authorizationTypedData(authorizationDraft)),
  })
  const ed25519 = generateKeyPairSync('ed25519')
  const privateKeyPem = ed25519.privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  })
  const publicKeyPem = ed25519.publicKey.export({
    type: 'spki',
    format: 'pem',
  })
  const issuer = 'priorseal.xyz'
  const keyId = 'test-pinned-key'
  const acceptance = signAuthorizationReceipt(
    buildAuthorizationReceipt({
      authorization,
      issuer,
      keyId,
      acceptedAt: now - 60,
    }),
    privateKeyPem,
  )
  const pinned = { issuer, keyId, publicKeyPem }
  const receiptExecution = {
    chainId: parsed.transaction.chainId,
    txHash: `0x${'cd'.repeat(32)}`,
    status: 'CONFIRMED',
    finalityState: 'CONFIRMED',
    action: 'CONTRACT_CALL',
    sender: parsed.transaction.from,
    target: parsed.transaction.to,
    calldataHash: intent.calldataHash,
    nativeValue: parsed.transaction.value,
    nonce: parsed.transaction.nonce,
    executedAt: now - 20,
    observedAt: now - 10,
    confirmations: 12,
    gasUsed: '100000',
    transfers: [],
  }
  const receipt = signReceipt(
    buildAuthorizedReceipt({
      authorization,
      acceptance,
      execution: receiptExecution,
      issuer,
      keyId,
      issuedAt: now - 5,
    }),
    privateKeyPem,
  )
  return {
    parsed,
    authorization,
    acceptance,
    pinned,
    receipt,
    receiptExecution,
  }
}

test('action handoff parser canonicalizes a bounded exact-call request', async () => {
  const parsed = await parseTelegramActionRequest(request(), now)
  assert.equal(parsed.telegramUserId, 145034722)
  assert.equal(parsed.transaction.from, '0x1111111111111111111111111111111111111111')
  assert.equal(parsed.constraints.maxGasUsed, '250000')
  assert.equal(parsed.contextCommitments[0]?.namespace, 'insight.report.v1')
  assert.match(parsed.expectedIntentHash, /^[a-f0-9]{64}$/)
})

test('action handoff parser defaults omitted native value and finality fields canonically', async () => {
  const value = request() as ReturnType<typeof request> & {
    transaction: { value?: string }
    constraints: Record<string, unknown>
  }
  delete value.transaction.value
  value.constraints = { minConfirmations: 0 }
  delete (value as { contextCommitments?: unknown }).contextCommitments
  const parsed = await parseTelegramActionRequest(value, now)
  assert.equal(parsed.transaction.value, '0')
  assert.equal(parsed.constraints.finalityRequirement, 'CONFIRMATIONS')
  assert.equal(parsed.constraints.maxToleratedReorgDepth, null)
  assert.deepEqual(parsed.contextCommitments, [])
})

test('action handoff parser rejects unknown fields, expired requests, and invalid transaction addresses', async () => {
  const extra = { ...request(), execute: true }
  await assert.rejects(() => parseTelegramActionRequest(extra, now), /INVALID_ACTION_REQUEST/)
  await assert.rejects(
    () => parseTelegramActionRequest({ ...request(), expiresAt: now + 30 }, now),
    /INVALID_ACTION_REQUEST/,
  )
  const invalidTx = request()
  invalidTx.transaction.to = '0x1234'
  await assert.rejects(() => parseTelegramActionRequest(invalidTx, now), /INVALID_ACTION_TRANSACTION/)
})

test('authorization handoff verifies the wallet signature, issuer acceptance, and exact signed intent', async () => {
  const fixture = await acceptedFixture()
  const validated = await validateAcceptedAuthorization(
    { authorization: fixture.authorization, acceptance: fixture.acceptance },
    fixture.parsed,
    fixture.pinned,
  )
  assert.equal(validated.authorizationId, fixture.authorization.authorizationId)
  assert.equal(validated.intentHash, fixture.parsed.expectedIntentHash)
})

test('authorization handoff rejects unsigned or differently pinned PriorSeal state', async () => {
  const parsed = await parseTelegramActionRequest(request(), now)
  await assert.rejects(
    () =>
      validateAcceptedAuthorization({}, parsed, {
        issuer: 'priorseal.xyz',
        keyId: 'production-2026-01',
        publicKeyPem: 'invalid',
      }),
    /PRIORSEAL_AUTHORIZATION_INVALID/,
  )
})

test('action request preflight discloses the configured Agent Credits fee and binds it into the intent', async () => {
  const requestPayload = request()
  requestPayload.telegramUserId = 999999
  let storedJson = ''
  const env = {
    TELEGRAM_BOT_TOKEN: 'test-token',
    TELEGRAM_ACTION_PUBLIC_ORIGIN: 'https://bot.priorseal.xyz',
    TELEGRAM_ACTION_PORTAL_ORIGIN: 'https://priorseal.xyz',
    TELEGRAM_ACTION_ALLOWED_CHAIN_IDS: '8453',
    PRIORSEAL_API_BASE_URL: 'https://priorseal.xyz',
    PRIORSEAL_AGENT_API_KEY: 'test-agent-secret',
    PRIORSEAL_RECEIPT_ISSUER: 'priorseal.xyz',
    PRIORSEAL_RECEIPT_KEY_ID: 'test-key',
    PRIORSEAL_RECEIPT_PUBLIC_KEY_PEM: '-----BEGIN PUBLIC KEY-----\ntest\n-----END PUBLIC KEY-----',
    ALLOWED_CHAT_IDS: '145034722',
    STATE: {
      getByName: () => ({
        createActionHandoff: async (input: { requestJson: string }) => {
          storedJson = input.requestJson
          return { kind: 'created', token: 'a'.repeat(32), status: 'PENDING' }
        },
        getActionHandoffByRequestId: async () => null,
        getLocale: async () => 'en',
        markActionRequestDelivered: async () => true,
      }),
    },
  }
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url.endsWith('/v1/capabilities'))
      return Response.json({
        payments: {
          agentCredits: {
            configured: true,
            products: [
              {
                productId: 'verified_action',
                priceMechanism: 'AGENT_CREDITS',
                credits: '12',
                priceUsd: '0.12',
                included: ['first_portable_evidence_bundle'],
                components: [
                  {
                    routeId: 'authorization-acceptance',
                    method: 'POST',
                    path: '/v1/authorizations',
                    credits: '3',
                    priceUsd: '0.03',
                  },
                  {
                    routeId: 'execution-observation',
                    method: 'POST',
                    path: '/v1/executions/observe',
                    credits: '9',
                    priceUsd: '0.09',
                  },
                ],
              },
            ],
          },
        },
      })
    if (url.endsWith('/v1/agent-accounts/self')) {
      assert.equal(new Headers(init?.headers).get('x-priorseal-agent-key'), 'test-agent-secret')
      return Response.json({
        account: { status: 'active', remainingCredits: '12' },
      })
    }
    return Response.json({ ok: true })
  }
  try {
    const response = await createTelegramUserActionRequest(requestPayload, 145034722, env as never)
    assert.equal(response.status, 201)
    const stored = JSON.parse(storedJson) as Record<string, unknown>
    assert.equal(stored.telegramUserId, 145034722)
    assert.deepEqual(stored.serviceFee, serviceFee)
    assert.equal(
      (stored.contextCommitments as Array<{ namespace: string }>).at(-1)?.namespace,
      'priorseal.agent-credits.quote.v1',
    )
    const disallowedChain = await createTelegramUserActionRequest(requestPayload, 145034722, {
      ...env,
      TELEGRAM_ACTION_ALLOWED_CHAIN_IDS: '1',
    } as never)
    assert.equal(disallowedChain.status, 422)
    const disallowedChat = await createTelegramUserActionRequest(requestPayload, 145034722, {
      ...env,
      ALLOWED_CHAT_IDS: '*',
    } as never)
    assert.equal(disallowedChat.status, 403)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('action request preflight fails closed without an active funded service account', async () => {
  const requestPayload = request()
  const env = {
    TELEGRAM_BOT_TOKEN: 'test-token',
    TELEGRAM_ACTION_PUBLIC_ORIGIN: 'https://bot.priorseal.xyz',
    TELEGRAM_ACTION_PORTAL_ORIGIN: 'https://priorseal.xyz',
    TELEGRAM_ACTION_ALLOWED_CHAIN_IDS: '8453',
    PRIORSEAL_API_BASE_URL: 'https://priorseal.xyz',
    PRIORSEAL_AGENT_API_KEY: 'test-agent-secret',
    PRIORSEAL_RECEIPT_ISSUER: 'priorseal.xyz',
    PRIORSEAL_RECEIPT_KEY_ID: 'test-key',
    PRIORSEAL_RECEIPT_PUBLIC_KEY_PEM: '-----BEGIN PUBLIC KEY-----\ntest\n-----END PUBLIC KEY-----',
    ALLOWED_CHAT_IDS: '145034722',
    STATE: {
      getByName: () => {
        throw new Error('must not create a handoff')
      },
    },
  }
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input) =>
    String(input).endsWith('/v1/capabilities')
      ? Response.json({
          payments: {
            agentCredits: {
              configured: true,
              products: [
                {
                  productId: 'verified_action',
                  priceMechanism: 'AGENT_CREDITS',
                  credits: '12',
                  priceUsd: '0.12',
                  included: ['first_portable_evidence_bundle'],
                  components: [
                    {
                      routeId: 'authorization-acceptance',
                      method: 'POST',
                      path: '/v1/authorizations',
                      credits: '3',
                      priceUsd: '0.03',
                    },
                    {
                      routeId: 'execution-observation',
                      method: 'POST',
                      path: '/v1/executions/observe',
                      credits: '9',
                      priceUsd: '0.09',
                    },
                  ],
                },
              ],
            },
          },
        })
      : Response.json({
          account: { status: 'active', remainingCredits: '11' },
        })
  try {
    const response = await createTelegramUserActionRequest(requestPayload, 145034722, env as never)
    assert.equal(response.status, 402)
    assert.deepEqual(await response.json(), {
      error: 'agent_credits_insufficient',
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('receipt handoff verifies a pinned v3 receipt locally and binds it to the accepted transaction', async () => {
  const fixture = await acceptedFixture()
  const verified = await validatePinnedPriorSealReceipt(
    fixture.receipt,
    {
      authorizationId: fixture.authorization.authorizationId,
      intentHash: fixture.parsed.expectedIntentHash,
      txHash: fixture.receiptExecution.txHash,
      chainId: fixture.parsed.transaction.chainId,
    },
    fixture.pinned,
  )
  assert.equal(verified.receiptId, fixture.receipt.receiptId)
  assert.equal(verified.verification.valid, true)
})

test('receipt handoff rejects mismatched transaction and issuer before delivery', async () => {
  await assert.rejects(
    () =>
      validatePinnedPriorSealReceipt(
        {},
        {
          authorizationId: 'auth_123',
          intentHash: 'ab'.repeat(32),
          txHash: `0x${'cd'.repeat(32)}`,
          chainId: 8453,
        },
        {
          issuer: 'priorseal.xyz',
          keyId: 'production-2026-01',
          publicKeyPem: 'invalid',
        },
      ),
    /PRIORSEAL_RECEIPT_BINDING_INVALID/,
  )
})

test('Web handoff parses only high-entropy tokens and PriorSeal-controlled HTTPS API origins', () => {
  const hash = new URLSearchParams({
    telegram_handoff: 'a'.repeat(32),
    telegram_api: 'https://telegram-bot.priorseal.xyz',
    telegram_user_id: '145034722',
  }).toString()
  assert.deepEqual(readTelegramActionHandoffReference(`#${hash}`), {
    token: 'a'.repeat(32),
    apiOrigin: 'https://telegram-bot.priorseal.xyz',
    telegramUserId: 145034722,
  })
  const attacker = new URLSearchParams({
    telegram_handoff: 'a'.repeat(32),
    telegram_api: 'https://priorseal.xyz.attacker.example',
    telegram_user_id: '145034722',
  }).toString()
  assert.equal(readTelegramActionHandoffReference(`#${attacker}`), null)
  const missingUser = new URLSearchParams({
    telegram_handoff: 'a'.repeat(32),
    telegram_api: 'https://telegram-bot.priorseal.xyz',
    telegram_user_id: '-1',
  }).toString()
  assert.equal(readTelegramActionHandoffReference(`#${missingUser}`), null)
})

test('browser handoff sends its short-lived capability in a header, never in the URL', async () => {
  const priced = await pricedRequestPayload()
  const action = {
    ...(await parseTelegramActionRequest(priced, now, {
      allowServiceFeeCommitment: true,
    })),
    serviceFee,
  }
  const token = 'c'.repeat(32)
  const reference = {
    token,
    apiOrigin: 'https://bot.priorseal.xyz',
    telegramUserId: action.telegramUserId,
  }
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init })
    return Response.json(calls.length === 1 ? action : { status: 'AUTHORIZED' })
  }
  try {
    await loadTelegramActionHandoff(reference)
    await confirmTelegramActionAuthorization(reference, {
      authorizationId: 'auth_123',
      intentHash: action.expectedIntentHash,
    })
  } finally {
    globalThis.fetch = originalFetch
  }
  assert.equal(calls.length, 2)
  assert.equal(new URL(calls[0]!.url).pathname, '/telegram/action-handoffs')
  assert.equal(new URL(calls[1]!.url).pathname, '/telegram/action-handoffs/authorization')
  for (const call of calls) {
    assert.equal(call.url.includes(token), false)
    assert.equal(new Headers(call.init?.headers).get('X-Telegram-Action-Handoff'), token)
  }
})

test('browser proxies only signed authorization acceptance and preserves its idempotency key', async () => {
  const reference = {
    token: 'f'.repeat(32),
    apiOrigin: 'https://bot.priorseal.xyz',
    telegramUserId: 145034722,
  }
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init })
    return Response.json({ acceptance: { status: 'ACCEPTED' } })
  }
  try {
    const proxyFetch = createTelegramAuthorizationFetch(reference, 'https://priorseal.xyz')
    await proxyFetch('https://priorseal.xyz/v1/authorizations', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'acceptance-operation-1' },
      body: JSON.stringify({ signature: `0x${'11'.repeat(65)}` }),
    })
    await proxyFetch('https://priorseal.xyz/v1/receipts/receipt_1', {
      method: 'GET',
    })
  } finally {
    globalThis.fetch = originalFetch
  }
  assert.equal(calls.length, 2)
  assert.equal(new URL(calls[0]!.url).pathname, '/telegram/action-handoffs/authorization')
  assert.equal(new URL(calls[1]!.url).pathname, '/v1/receipts/receipt_1')
  assert.equal(new Headers(calls[0]!.init?.headers).get('Idempotency-Key'), 'acceptance-operation-1')
  assert.equal(new Headers(calls[0]!.init?.headers).get('X-Telegram-Action-Handoff'), reference.token)
  assert.equal(calls[0]!.url.includes(reference.token), false)
})

test('browser reports an EIP-1193 transaction hash with its scoped capability in a header', async () => {
  const token = 'e'.repeat(32)
  const reference = {
    token,
    apiOrigin: 'https://bot.priorseal.xyz',
    telegramUserId: 145034722,
  }
  let receivedUrl = ''
  let receivedInit: RequestInit | undefined
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    receivedUrl = String(input)
    receivedInit = init
    return Response.json(
      {
        requestId: 'run_2026_12_03_01',
        status: 'OBSERVING',
        observationJobId: 'observation_1',
      },
      { status: 202 },
    )
  }
  try {
    const result = await reportTelegramActionExecution(reference, {
      requestId: 'run_2026_12_03_01',
      chainId: 8453,
      txHash: `0x${'cd'.repeat(32)}`,
    })
    assert.equal(result.status, 'OBSERVING')
    assert.equal(result.observationJobId, 'observation_1')
  } finally {
    globalThis.fetch = originalFetch
  }
  assert.equal(new URL(receivedUrl).pathname, '/telegram/action-handoffs/run_2026_12_03_01/execution')
  assert.equal(receivedUrl.includes(token), false)
  assert.equal(new Headers(receivedInit?.headers).get('X-Telegram-Action-Handoff'), token)
})

test('wallet submission is bound to the reviewed sender, chain, nonce, value, target and calldata', async () => {
  const action = await parseTelegramActionRequest(request(), now)
  const transaction = buildTelegramActionWalletTransaction(
    action,
    action.transaction.from,
    action.transaction.chainId,
    now,
  )
  assert.deepEqual(transaction, {
    from: action.transaction.from,
    to: action.transaction.to,
    data: action.transaction.data,
    value: '0x0',
    nonce: '0x7',
  })
  assert.throws(
    () =>
      buildTelegramActionWalletTransaction(
        action,
        '0x3333333333333333333333333333333333333333',
        action.transaction.chainId,
        now,
      ),
    /transaction sender/,
  )
  assert.throws(
    () => buildTelegramActionWalletTransaction(action, action.transaction.from, 1, now),
    /Switch your wallet/,
  )
  assert.throws(
    () =>
      buildTelegramActionWalletTransaction(
        action,
        action.transaction.from,
        action.transaction.chainId,
        action.expiresAt,
      ),
    /expired/,
  )
})

test('portal reads action handoffs through asynchronous Durable Object RPC', async () => {
  const priced = await pricedRequestPayload()
  const action = {
    ...(await parseTelegramActionRequest(priced, now, {
      allowServiceFeeCommitment: true,
    })),
    serviceFee,
  }
  const token = 'a'.repeat(32)
  const row = {
    requestId: action.requestId,
    telegramUserId: action.telegramUserId,
    requestJson: JSON.stringify(action),
    intentHash: action.expectedIntentHash,
    expiresAt: action.expiresAt,
    linkExpiresAt: action.expiresAt,
    status: 'PENDING',
    authorizationId: null,
  }
  const env = {
    TELEGRAM_BOT_TOKEN: 'test-token',
    TELEGRAM_ACTION_INTEGRATION_SECRET: 'test-secret',
    TELEGRAM_ACTION_PUBLIC_ORIGIN: 'https://bot.priorseal.xyz',
    PRIORSEAL_API_BASE_URL: 'https://priorseal.xyz',
    PRIORSEAL_RECEIPT_ISSUER: 'priorseal.xyz',
    PRIORSEAL_RECEIPT_KEY_ID: 'test-key',
    PRIORSEAL_RECEIPT_PUBLIC_KEY_PEM: '-----BEGIN PUBLIC KEY-----\ntest\n-----END PUBLIC KEY-----',
    STATE: {
      getByName: () => ({
        getActionHandoffByToken: async (receivedToken: string) => (receivedToken === token ? row : null),
      }),
    },
  }
  const response = await handleTelegramActionHandoffApi(
    new Request(`https://bot.priorseal.xyz/telegram/action-handoffs?telegramUserId=${action.telegramUserId}`, {
      headers: {
        Origin: 'https://priorseal.xyz',
        'X-Telegram-Action-Handoff': token,
      },
    }),
    env as never,
  )
  assert.equal(response?.status, 200)
  assert.equal(response?.headers.get('Access-Control-Allow-Origin'), 'https://priorseal.xyz')
  const body = (await response!.json()) as Record<string, unknown>
  assert.equal(body.requestId, action.requestId)
  assert.equal(body.telegramUserId, undefined)
  assert.equal(body.expectedIntentHash, action.expectedIntentHash)
  assert.deepEqual(body.serviceFee, serviceFee)
})

test('portal authorization reads its Durable Object handoff before validating the accepted record', async () => {
  const priced = await pricedRequestPayload()
  const action = {
    ...(await parseTelegramActionRequest(priced, now, {
      allowServiceFeeCommitment: true,
    })),
    serviceFee,
  }
  const token = 'b'.repeat(32)
  let lookupCount = 0
  const row = {
    requestId: action.requestId,
    telegramUserId: action.telegramUserId,
    requestJson: JSON.stringify(action),
    intentHash: action.expectedIntentHash,
    expiresAt: action.expiresAt,
    linkExpiresAt: action.expiresAt,
    status: 'PENDING',
    authorizationId: null,
  }
  const env = {
    TELEGRAM_BOT_TOKEN: 'test-token',
    TELEGRAM_ACTION_INTEGRATION_SECRET: 'test-secret',
    TELEGRAM_ACTION_PUBLIC_ORIGIN: 'https://bot.priorseal.xyz',
    PRIORSEAL_API_BASE_URL: 'https://priorseal.xyz',
    PRIORSEAL_RECEIPT_ISSUER: 'priorseal.xyz',
    PRIORSEAL_RECEIPT_KEY_ID: 'test-key',
    PRIORSEAL_RECEIPT_PUBLIC_KEY_PEM: '-----BEGIN PUBLIC KEY-----\ntest\n-----END PUBLIC KEY-----',
    STATE: {
      getByName: () => ({
        getActionHandoffByToken: async (receivedToken: string) => {
          lookupCount++
          return receivedToken === token ? row : null
        },
      }),
    },
  }
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () =>
    new Response('{}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  try {
    const response = await handleTelegramActionHandoffApi(
      new Request('https://bot.priorseal.xyz/telegram/action-handoffs/authorization', {
        method: 'POST',
        headers: {
          Origin: 'https://priorseal.xyz',
          'Content-Type': 'application/json',
          'X-Telegram-Action-Handoff': token,
        },
        body: JSON.stringify({
          authorizationId: 'auth_123',
          intentHash: action.expectedIntentHash,
          telegramUserId: action.telegramUserId,
        }),
      }),
      env as never,
    )
    const body = await response!.json()
    assert.equal(lookupCount, 1, JSON.stringify({ status: response?.status, body }))
    assert.equal(response?.status, 422)
    assert.deepEqual(body, { error: 'PRIORSEAL_AUTHORIZATION_INVALID' })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('portal proxies the user-signed authorization through the server Agent credential and persists acceptance', async () => {
  const priced = await pricedRequestPayload()
  const fixture = await acceptedFixture(priced)
  const action = {
    ...(await parseTelegramActionRequest(priced, now, {
      allowServiceFeeCommitment: true,
    })),
    serviceFee,
  }
  const token = 'c'.repeat(32)
  const row: Record<string, unknown> = {
    requestId: action.requestId,
    telegramUserId: action.telegramUserId,
    requestJson: JSON.stringify(action),
    intentHash: action.expectedIntentHash,
    expiresAt: action.expiresAt,
    linkExpiresAt: action.expiresAt,
    status: 'PENDING',
    authorizationId: null,
  }
  const state = {
    getActionHandoffByToken: async (received: string) => (received === token ? row : null),
    setActionHandoffAuthorized: async (_requestId: string, authorizationId: string, intentHash: string) => {
      row.status = 'AUTHORIZED'
      row.authorizationId = authorizationId
      row.intentHash = intentHash
      return true
    },
    getLocale: async () => 'en',
  }
  const env = {
    TELEGRAM_BOT_TOKEN: 'test-token',
    TELEGRAM_ACTION_PUBLIC_ORIGIN: 'https://bot.priorseal.xyz',
    TELEGRAM_ACTION_PORTAL_ORIGIN: 'https://priorseal.xyz',
    PRIORSEAL_API_BASE_URL: 'https://priorseal.xyz',
    PRIORSEAL_AGENT_API_KEY: 'test-agent-secret',
    PRIORSEAL_RECEIPT_ISSUER: fixture.pinned.issuer,
    PRIORSEAL_RECEIPT_KEY_ID: fixture.pinned.keyId,
    PRIORSEAL_RECEIPT_PUBLIC_KEY_PEM: fixture.pinned.publicKeyPem,
    ALLOWED_CHAT_IDS: String(action.telegramUserId),
    STATE: { getByName: () => state },
  }
  const originalFetch = globalThis.fetch
  let forwardedKey: string | null = null
  let forwardedIdempotencyKey: string | null = null
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url.endsWith('/v1/capabilities'))
      return Response.json({
        payments: {
          agentCredits: {
            configured: true,
            products: [
              {
                productId: 'verified_action',
                priceMechanism: 'AGENT_CREDITS',
                credits: '12',
                priceUsd: '0.12',
                included: ['first_portable_evidence_bundle'],
                components: [
                  {
                    routeId: 'authorization-acceptance',
                    method: 'POST',
                    path: '/v1/authorizations',
                    credits: '3',
                    priceUsd: '0.03',
                  },
                  {
                    routeId: 'execution-observation',
                    method: 'POST',
                    path: '/v1/executions/observe',
                    credits: '9',
                    priceUsd: '0.09',
                  },
                ],
              },
            ],
          },
        },
      })
    if (url.endsWith('/v1/agent-accounts/self')) {
      assert.equal(new Headers(init?.headers).get('x-priorseal-agent-key'), 'test-agent-secret')
      return Response.json({
        account: { status: 'active', remainingCredits: '12' },
      })
    }
    if (url.endsWith('/v1/authorizations')) {
      const headers = new Headers(init?.headers)
      forwardedKey = headers.get('x-priorseal-agent-key')
      forwardedIdempotencyKey = headers.get('idempotency-key')
      return Response.json({
        authorization: fixture.authorization,
        acceptance: fixture.acceptance,
      })
    }
    if (new URL(url).hostname === 'api.telegram.org') return Response.json({ ok: true })
    throw new Error(`Unexpected fetch ${url}`)
  }
  try {
    const response = await handleTelegramActionHandoffApi(
      new Request('https://bot.priorseal.xyz/telegram/action-handoffs/authorization', {
        method: 'POST',
        headers: {
          Origin: 'https://priorseal.xyz',
          'Content-Type': 'application/json',
          'X-Telegram-Action-Handoff': token,
          'Idempotency-Key': 'wallet-acceptance-123',
        },
        body: JSON.stringify({
          authorization: {
            ...fixture.authorization,
            signature: fixture.authorization.signature,
          },
          telegramUserId: action.telegramUserId,
        }),
      }),
      env as never,
    )
    assert.equal(response?.status, 200)
    assert.equal(row.status, 'AUTHORIZED')
    assert.equal(forwardedKey, 'test-agent-secret')
    assert.equal(forwardedIdempotencyKey, 'wallet-acceptance-123')
    const accepted = (await response!.json()) as Record<string, unknown>
    assert.equal(
      (accepted.authorization as Record<string, unknown>).authorizationId,
      fixture.authorization.authorizationId,
    )
    assert.equal(JSON.stringify(accepted).includes('test-agent-secret'), false)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('portal execution accepts only its handoff capability and reports the same transaction to PriorSeal', async () => {
  const action = await parseTelegramActionRequest(request(), now)
  const token = 'd'.repeat(32)
  const row: Record<string, unknown> = {
    requestId: action.requestId,
    telegramUserId: action.telegramUserId,
    intentHash: action.expectedIntentHash,
    status: 'AUTHORIZED',
    authorizationId: 'auth_123',
    txHash: null,
    chainId: action.transaction.chainId,
    expiresAt: action.expiresAt,
    observationJobId: null,
    receiptId: null,
    receiptDelivered: false,
  }
  const state = {
    getActionHandoffByToken: async (received: string) => (received === token ? row : null),
    getActionHandoffByRequestId: async () => row,
    updateActionHandoffObservation: async (input: Record<string, unknown>) => {
      row.status = 'OBSERVING'
      row.txHash = input.txHash
      row.observationJobId = input.observationJobId
      return true
    },
    getLocale: async () => 'en',
  }
  const env = {
    TELEGRAM_BOT_TOKEN: 'test-token',
    TELEGRAM_ACTION_PUBLIC_ORIGIN: 'https://bot.priorseal.xyz',
    TELEGRAM_ACTION_PORTAL_ORIGIN: 'https://priorseal.xyz',
    PRIORSEAL_API_BASE_URL: 'https://priorseal.xyz',
    PRIORSEAL_RECEIPT_ISSUER: 'priorseal.xyz',
    PRIORSEAL_RECEIPT_KEY_ID: 'test-key',
    PRIORSEAL_RECEIPT_PUBLIC_KEY_PEM: '-----BEGIN PUBLIC KEY-----\ntest\n-----END PUBLIC KEY-----',
    ALLOWED_CHAT_IDS: String(action.telegramUserId),
    STATE: { getByName: () => state },
  }
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () =>
    Response.json({
      observation: { status: 'PENDING' },
      observationJob: { jobId: 'observation_1' },
    })
  try {
    const response = await handleTelegramActionHandoffApi(
      new Request(`https://bot.priorseal.xyz/telegram/action-handoffs/${action.requestId}/execution`, {
        method: 'POST',
        headers: {
          Origin: 'https://priorseal.xyz',
          'Content-Type': 'application/json',
          'X-Telegram-Action-Handoff': token,
        },
        body: JSON.stringify({
          telegramUserId: action.telegramUserId,
          chainId: action.transaction.chainId,
          txHash: `0x${'ef'.repeat(32)}`,
        }),
      }),
      env as never,
    )
    assert.equal(response?.status, 202)
    assert.equal(response?.headers.get('Access-Control-Allow-Origin'), 'https://priorseal.xyz')
    assert.deepEqual(await response!.json(), {
      requestId: action.requestId,
      status: 'OBSERVING',
      observationStatus: 'PENDING',
      observationJobId: 'observation_1',
      receiptId: null,
    })
    assert.equal(row.txHash, `0x${'ef'.repeat(32)}`)

    const rejected = await handleTelegramActionHandoffApi(
      new Request(`https://bot.priorseal.xyz/telegram/action-handoffs/${action.requestId}/execution`, {
        method: 'POST',
        headers: {
          Origin: 'https://priorseal.xyz',
          'Content-Type': 'application/json',
          'X-Telegram-Action-Handoff': 'f'.repeat(32),
        },
        body: JSON.stringify({
          telegramUserId: action.telegramUserId,
          chainId: action.transaction.chainId,
          txHash: `0x${'aa'.repeat(32)}`,
        }),
      }),
      env as never,
    )
    assert.equal(rejected?.status, 404)
  } finally {
    globalThis.fetch = originalFetch
  }
})
