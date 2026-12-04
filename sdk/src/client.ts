import type {
  AcceptedAuthorization,
  Authorization,
  AuthorizationRecord,
  Eip1193Provider,
  ExactCallWalletAuthorizationInput,
  Intent,
  KeyRegistry,
  ObservationJob,
  ObservationJobStatus,
  ObservationResult,
  ObserveExecutionInput,
  PrepareAuthorizationInput,
  PreparedAuthorization,
  TransparencyEvidence,
  Receipt,
  RequestOptions,
  VerificationResult,
  VerificationBundle,
  WalletAuthorizationInput,
  WaitForObservationOptions,
  AuthorizationFlowOptions,
  AuthorizationCheckpoint,
  SolanaMessageWallet,
  DeploymentCapabilities,
  EvidenceEnvelope,
  AgentServiceAccount,
  AgentUsage,
  AgentActionInput,
  AgentActionResult,
  AuthorizationFlowResult,
  Eip712AuthorizationSigner,
} from './types.js'
import { buildExactCallIntent } from './exact-call.js'
import { validatePriorSealResponse } from './response-validation.js'
import { parseAuthorizationCheckpoint } from './checkpoint.js'

export type PriorSealClientOptions = {
  baseUrl?: string
  fetch?: typeof fetch
  timeoutMs?: number
  headers?: HeadersInit
  idempotencyKey?: () => string
}

function defaultAudienceForBaseUrl(baseUrl: string): string {
  try {
    const hostname = new URL(baseUrl).hostname
    if (hostname) return hostname
  } catch {
    // fall through to protocol default
  }
  return 'priorseal'
}

export class PriorSealApiError extends Error {
  readonly code?: string
  readonly status?: number
  readonly details?: unknown

  constructor(message: string, options: { code?: string; status?: number; details?: unknown; cause?: unknown } = {}) {
    super(message, { cause: options.cause })
    this.name = 'PriorSealApiError'
    this.code = options.code
    this.status = options.status
    this.details = options.details
  }
}

export class PriorSealClient {
  readonly baseUrl: string
  readonly timeoutMs: number
  readonly defaultAudience: string
  private readonly fetcher: typeof fetch
  private readonly defaultHeaders: HeadersInit
  private readonly makeIdempotencyKey: () => string

  constructor(options: PriorSealClientOptions = {}) {
    const fetcher = options.fetch ?? globalThis.fetch?.bind(globalThis)
    if (!fetcher) throw new TypeError('PriorSealClient requires a Fetch-compatible implementation')
    this.fetcher = fetcher
    this.baseUrl = (options.baseUrl ?? '').replace(/\/$/, '')
    this.defaultAudience = defaultAudienceForBaseUrl(this.baseUrl)
    this.timeoutMs = options.timeoutMs ?? 15_000
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs < 1) throw new TypeError('timeoutMs must be a positive integer')
    this.defaultHeaders = options.headers ?? {}
    this.makeIdempotencyKey = options.idempotencyKey ?? generateIdempotencyKey
  }

  health(options?: RequestOptions) {
    return this.request<{ status: string; requestId?: string }>('/health/live', {}, options)
  }

  readiness(options?: RequestOptions) {
    return this.request<{ status: string; storage?: string; requestId?: string }>('/health/ready', {}, options)
  }

  version(options?: RequestOptions) {
    return this.request<{ service: string; version: string; protocol: string[]; requestId?: string }>('/v1/version', {}, options)
  }

  capabilities(options?: RequestOptions) {
    return this.request<DeploymentCapabilities>('/v1/capabilities', {}, options)
  }

  /** Read the balance and status of the configured Agent service credential. */
  agentAccount(options?: RequestOptions) {
    return this.request<{ account: AgentServiceAccount; requestId?: string }>('/v1/agent-accounts/self', {}, options)
  }

  /** Read the credential holder's recent debit ledger; this cannot grant execution authority. */
  agentUsage(limit = 25, options?: RequestOptions) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new TypeError('agent usage limit must be an integer from 1 through 100')
    return this.request<{ items: AgentUsage[]; requestId?: string }>(`/v1/agent-accounts/self/usage?limit=${limit}`, {}, options)
  }

  /** Claim metered credits for an on-chain USDC transfer with a payer-wallet signature. See selfServeTopup for the composed flow. */
  selfServeClaim(input: { txHash: string; signature: string }, options?: RequestOptions) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(input.txHash)) throw new TypeError('txHash must be a 32-byte transaction hash')
    if (!/^0x[0-9a-fA-F]{130}$/.test(input.signature)) throw new TypeError('signature must be a 65-byte EIP-191 signature')
    return this.request<{ account: AgentServiceAccount; credential: string; credits: string; txHash: string; requestId?: string }>(
      '/v1/selfserve/claim',
      { method: 'POST', body: JSON.stringify({ txHash: input.txHash.toLowerCase(), signature: input.signature }) },
      options,
    )
  }

  createIntent(intent: Intent, options?: RequestOptions) {
    return this.request<{ intent: Intent; intentHash: string; policy: { allowed: boolean; reasonCodes: string[]; policyId: string | null }; requestId?: string }>('/v1/intents', { method: 'POST', body: JSON.stringify(intent) }, options)
  }

  prepareAuthorization(input: PrepareAuthorizationInput, options?: RequestOptions) {
    return this.request<PreparedAuthorization>('/v1/authorizations/prepare', { method: 'POST', body: JSON.stringify(input) }, options)
  }

  authorize(authorization: Authorization, options?: RequestOptions) {
    return this.request<AcceptedAuthorization>('/v1/authorizations', { method: 'POST', body: JSON.stringify(authorization) }, options)
  }

  acceptAuthorization(authorization: Authorization, options?: RequestOptions) {
    return this.authorize(authorization, options)
  }

  authorization(id: string, options?: RequestOptions) {
    return this.request<AuthorizationRecord>(`/v1/authorizations/${encodeURIComponent(id)}`, {}, options)
  }

  getAuthorization(id: string, options?: RequestOptions) {
    return this.authorization(id, options)
  }

  transparency(authorizationId: string, options?: RequestOptions) {
    return this.request<TransparencyEvidence>(`/v1/authorizations/${encodeURIComponent(authorizationId)}/transparency`, {}, options)
  }

  getTransparencyEvidence(authorizationId: string, options?: RequestOptions) {
    return this.transparency(authorizationId, options)
  }

  observe(input: ObserveExecutionInput, options?: RequestOptions) {
    return this.request<ObservationResult>('/v1/executions/observe', { method: 'POST', body: JSON.stringify({ ...input, confirmations: input.confirmations ?? 0 }) }, options)
  }

  observeExecution(input: ObserveExecutionInput, options?: RequestOptions) {
    return this.observe(input, options)
  }

  observationJob(jobId: string, options?: RequestOptions) {
    return this.request<ObservationJob>(`/v1/observation-jobs/${encodeURIComponent(jobId)}`, {}, options)
  }

  getObservationJob(jobId: string, options?: RequestOptions) {
    return this.observationJob(jobId, options)
  }

  observationJobStatus(jobId: string, options?: RequestOptions) {
    return this.request<ObservationJobStatus>(`/v1/observation-jobs/${encodeURIComponent(jobId)}/status`, {}, options)
  }

  getObservationJobStatus(jobId: string, options?: RequestOptions) {
    return this.observationJobStatus(jobId, options)
  }

  async waitForObservationJob(jobId: string, options: WaitForObservationOptions = {}) {
    const pollIntervalMs = options.pollIntervalMs ?? 1_000
    const timeoutMs = options.timeoutMs ?? 120_000
    if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 10) throw new TypeError('pollIntervalMs must be an integer of at least 10')
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new TypeError('timeoutMs must be a positive integer')
    const startedAt = Date.now()
    let lastStatus: ObservationJobStatus | undefined
    let previousState: string | undefined
    let nextPollIntervalMs = pollIntervalMs
    const maxPollIntervalMs = Math.max(pollIntervalMs, 5_000)
    const timedOut = () => new PriorSealApiError(`Observation job did not finish within ${timeoutMs}ms; resume this job instead of submitting a new transaction`, { code: 'OBSERVATION_WAIT_TIMEOUT', details: { jobId, ...(lastStatus?.input.authorizationId ? { authorizationId: lastStatus.input.authorizationId } : {}), ...(lastStatus?.input.txHash ? { txHash: lastStatus.input.txHash } : {}), job: lastStatus, retryAfterMs: nextPollIntervalMs } })
    const controller = new AbortController()
    const onAbort = () => controller.abort(options.signal?.reason)
    if (options.signal?.aborted) onAbort()
    else options.signal?.addEventListener('abort', onAbort, { once: true })
    let timer: ReturnType<typeof setTimeout> | undefined
    let timeoutFailure: PriorSealApiError | undefined
    const deadline = new Promise<never>((_resolve, reject) => {
      const check = () => {
        const remaining = timeoutMs - (Date.now() - startedAt)
        if (remaining > 0) { timer = setTimeout(check, Math.min(remaining, 2_147_483_647)); return }
        timeoutFailure = timedOut()
        reject(timeoutFailure)
        controller.abort(timeoutFailure)
      }
      check()
    })
    try {
      while (true) {
        lastStatus = await Promise.race([this.observationJobStatus(jobId, { ...options, signal: controller.signal }), deadline])
        if (Date.now() - startedAt >= timeoutMs) throw timedOut()
        if (['COMPLETED', 'UNDETERMINED', 'FAILED'].includes(lastStatus.state)) return await Promise.race([this.observationJob(jobId, { ...options, signal: controller.signal }), deadline])
        if (lastStatus.state !== previousState) { previousState = lastStatus.state; nextPollIntervalMs = pollIntervalMs }
        const retryWaitMs = lastStatus.state === 'RETRY_WAIT' && Number.isFinite(lastStatus.nextAttemptAt) ? Math.max(0, lastStatus.nextAttemptAt - Date.now()) : 0
        await Promise.race([abortableDelay(Math.min(Math.max(nextPollIntervalMs, retryWaitMs), Math.max(1, timeoutMs - (Date.now() - startedAt))), controller.signal), deadline])
        nextPollIntervalMs = Math.min(nextPollIntervalMs * 2, maxPollIntervalMs)
      }
    } catch (error) {
      if (timeoutFailure) throw timeoutFailure
      throw error
    } finally {
      if (timer) clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      controller.abort()
    }
  }

  async observeExecutionUntilFinal(input: ObserveExecutionInput, options: WaitForObservationOptions = {}) {
    const initial = await this.observeExecution(input, options)
    if (!initial.observationJob) return initial
    const job = await this.waitForObservationJob(initial.observationJob.jobId, options)
    if (job.result) return { ...job.result, observationJob: job }
    return { ...initial, observation: job.observation ?? initial.observation, observationJob: job }
  }

  receipt(id: string, options?: RequestOptions) {
    return this.request<Receipt>(`/v1/receipts/${encodeURIComponent(id)}`, {}, options)
  }

  getReceipt(id: string, options?: RequestOptions) {
    return this.receipt(id, options)
  }

  verificationBundle(id: string, options?: RequestOptions) {
    return this.request<VerificationBundle>(`/v1/verified-action?operation=evidence-bundle&receiptId=${encodeURIComponent(id)}`, {}, options)
  }

  getVerificationBundle(id: string, options?: RequestOptions) {
    return this.verificationBundle(id, options)
  }

  /** Read a chain-neutral Evidence API envelope for an already issued receipt. */
  evidence(id: string, options?: RequestOptions) {
    return this.request<EvidenceEnvelope>(`/v1/verified-action?operation=evidence&receiptId=${encodeURIComponent(id)}`, {}, options)
  }

  getEvidence(id: string, options?: RequestOptions) {
    return this.evidence(id, options)
  }

  verify(receipt: Receipt, options?: RequestOptions) {
    return this.request<{ convenienceEndpoint: true; independentVerification: string; result: VerificationResult; requestId?: string }>('/v1/receipts/verify', { method: 'POST', body: JSON.stringify({ receipt }) }, options)
  }

  async verifyReceiptRemotely(receipt: Receipt, options?: RequestOptions) {
    return (await this.verify(receipt, options)).result
  }

  keys(options?: RequestOptions) {
    return this.request<KeyRegistry>('/.well-known/priorseal-keys.json', {}, options)
  }

  getKeyRegistry(options?: RequestOptions) {
    return this.keys(options)
  }

  async authorizeWithWallet(input: WalletAuthorizationInput, provider: Eip1193Provider, options: AuthorizationFlowOptions = {}) {
    let checkpoint: AuthorizationCheckpoint | undefined
    try { checkpoint = options.checkpoint ? parseAuthorizationCheckpoint(options.checkpoint) : undefined }
    catch (error) { throw new PriorSealApiError('Checkpoint is malformed', { code: 'AUTHORIZATION_CHECKPOINT_MISMATCH', cause: error }) }
    if (checkpoint && (checkpoint.schema !== 'priorseal.authorization-checkpoint.v1' || stableJson(checkpoint.request) !== stableJson(input) || !checkpoint.acceptIdempotencyKey || !['PREPARED', 'SIGNED', 'ACCEPTED'].includes(checkpoint.stage))) throw new PriorSealApiError('Checkpoint does not belong to this authorization request', { code: 'AUTHORIZATION_CHECKPOINT_MISMATCH' })
    const accounts = checkpoint ? [checkpoint.account] : input.account ? [input.account] : await provider.request({ method: 'eth_requestAccounts' }) as string[]
    const account = accounts[0]?.toLowerCase()
    if (!/^0x[0-9a-f]{40}$/.test(account ?? '')) throw new PriorSealApiError('The wallet did not return a valid EVM account', { code: 'WALLET_ACCOUNT_UNAVAILABLE' })
    const issuedAt = input.issuedAt ?? checkpoint?.prepared.authorization.issuedAt ?? Math.floor(Date.now() / 1000)
    const prepared = checkpoint?.prepared ?? await this.prepareAuthorization({
      intent: input.intent,
      principal: { ...input.principal, account },
      authorizer: { type: 'eip712', address: account },
      delegate: input.delegate,
      issuedAt,
      notBefore: input.notBefore ?? issuedAt,
      expiresAt: input.expiresAt ?? input.intent.validUntil,
      authorizationNonce: input.authorizationNonce ?? generateAuthorizationNonce(),
      maxUses: input.maxUses ?? '1',
      audience: input.audience ?? this.defaultAudience,
    }, options)
    if (stableJson(comparableIntent(prepared.authorization.intent)) !== stableJson(comparableIntent(input.intent)) || prepared.authorization.principal.account.toLowerCase() !== account || prepared.authorization.authorizer.address.toLowerCase() !== account || prepared.authorization.principal.id !== input.principal.id || prepared.authorization.principal.type !== input.principal.type || prepared.authorization.delegate.agentId !== input.delegate.agentId || prepared.authorization.delegate.executor.toLowerCase() !== input.delegate.executor.toLowerCase()) throw new PriorSealApiError('Prepared authorization does not match the requested intent and identity', { code: 'AUTHORIZATION_CHECKPOINT_MISMATCH' })
    const authorization = prepared.authorization
    const expectedNotBefore = input.notBefore ?? issuedAt
    const expectedExpiresAt = input.expiresAt ?? input.intent.validUntil
    if (authorization.schema !== 'priorseal.authorization.v2' || authorization.authorizer.type !== 'eip712' || authorization.audience !== (input.audience ?? this.defaultAudience) || authorization.issuedAt !== issuedAt || authorization.notBefore !== expectedNotBefore || authorization.expiresAt !== expectedExpiresAt || authorization.maxUses !== (input.maxUses ?? '1') || (input.authorizationNonce !== undefined && authorization.authorizationNonce.toLowerCase() !== input.authorizationNonce.toLowerCase()) || (input.account && account !== input.account.toLowerCase()) || (checkpoint?.stage === 'PREPARED' && checkpoint.signature) || (checkpoint && checkpoint.stage !== 'PREPARED' && !checkpoint.signature)) throw new PriorSealApiError('Prepared authorization differs from requested audience, timing or permissions', { code: 'AUTHORIZATION_CHECKPOINT_MISMATCH' })
    const { hashTypedData, recoverTypedDataAddress } = await import('./authorization-signature.js')
    let signingData: Exclude<Awaited<ReturnType<typeof import('./verifier.js')['authorizationSigningData']>>, { profile: 'solana-ed25519'; message: string }>
    try {
      const { authorizationSigningData } = await import('./verifier.js')
      const candidate = await authorizationSigningData(authorization)
      if ('profile' in candidate) throw new Error('Solana message signing must use authorizeWithSolanaWallet')
      signingData = candidate
      if (hashTypedData(signingData) !== hashTypedData(prepared.typedData as unknown as Parameters<typeof hashTypedData>[0])) throw new Error('Prepared typed data does not match authorization')
    } catch (error) {
      throw new PriorSealApiError('Prepared authorization or wallet typed data is inconsistent', { code: 'AUTHORIZATION_CHECKPOINT_MISMATCH', cause: error })
    }
    const walletSigningData = {
      ...signingData,
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' },
        ] as const,
        ...signingData.types,
      },
    }
    const walletSigningDataForHash = { ...walletSigningData, domain: { ...walletSigningData.domain, chainId: BigInt(walletSigningData.domain.chainId) } }
    if (hashTypedData(walletSigningDataForHash) !== hashTypedData(signingData)) throw new PriorSealApiError('Wallet EIP-712 domain definition changes the authorization digest', { code: 'AUTHORIZATION_CHECKPOINT_MISMATCH' })
    const state: AuthorizationCheckpoint = { schema: 'priorseal.authorization-checkpoint.v1', stage: checkpoint?.signature ? 'SIGNED' : 'PREPARED', account, request: structuredClone(input), prepared, ...(checkpoint?.signature ? { signature: checkpoint.signature } : {}), acceptIdempotencyKey: checkpoint?.acceptIdempotencyKey ?? options.idempotencyKey ?? this.makeIdempotencyKey() }
    await options.onCheckpoint?.(structuredClone(state))
    if (!state.signature && prepared.authorization.expiresAt <= Math.floor(Date.now() / 1000)) throw new PriorSealApiError('Authorization expired before wallet signing; refresh and authorize again', { code: 'AUTHORIZATION_EXPIRED', details: { checkpoint: state } })
    const signature = state.signature ?? await provider.request({ method: 'eth_signTypedData_v4', params: [account, JSON.stringify(walletSigningData, (_key, value) => typeof value === 'bigint' ? value.toString() : value)] })
    if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(signature)) throw new PriorSealApiError('The wallet did not return an EVM signature', { code: 'WALLET_SIGNATURE_UNAVAILABLE' })
    let recoveredSigner: string
    try {
      recoveredSigner = await recoverTypedDataAddress({ ...signingData, signature: signature as `0x${string}` })
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Unknown signature recovery error'
      throw new PriorSealApiError(`Wallet signature could not be recovered: ${reason}`, { code: 'AUTHORIZATION_SIGNATURE_MISMATCH', cause: error })
    }
    if (recoveredSigner.toLowerCase() !== account) throw new PriorSealApiError(`Wallet signed as ${recoveredSigner}, but the connected account is ${account}`, { code: 'AUTHORIZATION_SIGNATURE_MISMATCH', details: { expectedAccount: account, recoveredSigner } })
    state.signature = signature
    state.stage = 'SIGNED'
    await options.onCheckpoint?.(structuredClone(state))
    // An accepted operation may be replayed after expiry. The server decides;
    // keep exactly the same signed bytes and acceptance idempotency key.
    let accepted: AcceptedAuthorization
    try {
      accepted = await this.authorize({ ...prepared.authorization, signature }, { ...options, idempotencyKey: state.acceptIdempotencyKey })
    } catch (error) {
      if (error instanceof PriorSealApiError) throw new PriorSealApiError(error.message, { code: error.code, status: error.status, details: { checkpoint: structuredClone(state), originalDetails: error.details }, cause: error })
      throw error
    }
    if (accepted.acceptance?.status !== 'ACCEPTED' || accepted.acceptance.authorizationId !== prepared.authorization.authorizationId || stableJson(accepted.authorization) !== stableJson({ ...prepared.authorization, signature })) throw new PriorSealApiError('Accepted authorization differs from the signed authorization', { code: 'AUTHORIZATION_RESPONSE_MISMATCH', details: { checkpoint: state } })
    state.stage = 'ACCEPTED'
    await options.onCheckpoint?.(structuredClone(state))
    const checkedAt = Math.floor(Date.now() / 1000)
    return { account, signature, prepared, accepted, checkpoint: state, authorizationWindow: { checkedAt, active: prepared.authorization.notBefore <= checkedAt && checkedAt < prepared.authorization.expiresAt, expiresAt: prepared.authorization.expiresAt }, nextAction: checkedAt >= prepared.authorization.expiresAt ? 'REVIEW_ACCEPTED_HISTORY_DO_NOT_EXECUTE' as const : checkedAt < prepared.authorization.notBefore ? 'WAIT_UNTIL_AUTHORIZATION_WINDOW' as const : 'CHECK_DISPATCH_POLICY' as const }
  }

  /**
   * Authorize from a Node or agent runtime without giving the SDK a private
   * key. The supplied signer remains the principal-controlled signature
   * boundary; the SDK verifies the returned signature before acceptance.
   */
  async authorizeWithEip712Signer(input: WalletAuthorizationInput, signer: Eip712AuthorizationSigner, options: AuthorizationFlowOptions = {}): Promise<AuthorizationFlowResult> {
    if (!signer || typeof signer.account !== 'string' || typeof signer.signTypedData !== 'function') throw new PriorSealApiError('The authorization signer is not usable', { code: 'WALLET_ACCOUNT_UNAVAILABLE' })
    const account = signer.account.toLowerCase()
    if (!/^0x[0-9a-f]{40}$/.test(account)) throw new PriorSealApiError('The authorization signer did not provide a valid EVM account', { code: 'WALLET_ACCOUNT_UNAVAILABLE' })
    if (input.account && input.account.toLowerCase() !== account) throw new PriorSealApiError('The authorization signer does not match the requested account', { code: 'WALLET_ACCOUNT_MISMATCH', details: { expectedAccount: input.account, signerAccount: account } })
    const provider: Eip1193Provider = {
      async request({ method, params }) {
        if (method === 'eth_requestAccounts') return [account]
        if (method !== 'eth_signTypedData_v4' || String(params?.[0] ?? '').toLowerCase() !== account || typeof params?.[1] !== 'string') throw new PriorSealApiError('PriorSeal requested an unexpected authorization signer operation', { code: 'AUTHORIZATION_CHECKPOINT_MISMATCH' })
        const typedData = safeJson(params[1])
        if (!isRecord(typedData)) throw new PriorSealApiError('PriorSeal prepared invalid EIP-712 typed data', { code: 'AUTHORIZATION_CHECKPOINT_MISMATCH' })
        const signature = await signer.signTypedData(typedData)
        if (typeof signature !== 'string') throw new PriorSealApiError('The authorization signer did not return an EVM signature', { code: 'WALLET_SIGNATURE_UNAVAILABLE' })
        return signature
      },
    }
    return this.authorizeWithWallet({ ...input, account }, provider, options)
  }

  /**
   * Runs one bounded agent action without taking custody of either principal or
   * executor keys. `submit` is invoked once only; callers must reconcile an
   * uncertain submission rather than retrying it automatically.
   */
  async runAgentAction(input: AgentActionInput, options: AuthorizationFlowOptions & WaitForObservationOptions = {}): Promise<AgentActionResult> {
    const authorization = await this.authorizeWithEip712Signer(input.authorization, input.signer, options)
    if (!authorization.authorizationWindow.active) throw new PriorSealApiError('Accepted authorization is not active for agent submission', { code: 'AUTHORIZATION_NOT_ACTIVE', details: { nextAction: authorization.nextAction, authorizationId: authorization.accepted.authorization.authorizationId } })
    const chainId = Number(authorization.accepted.authorization.intent.chainId)
    if (!Number.isSafeInteger(chainId) || chainId < 1) throw new PriorSealApiError('Agent actions signed with EIP-712 require an EVM chain identifier', { code: 'INVALID_CHAIN_ID' })
    const submitted = await input.submit({ authorization: authorization.accepted.authorization, acceptance: authorization.accepted, prepared: authorization.prepared })
    if (!submitted || typeof submitted.txHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(submitted.txHash)) throw new PriorSealApiError('The agent executor did not return a transaction hash', { code: 'AGENT_SUBMISSION_INVALID' })
    const execution = await this.observeExecutionUntilFinal({ authorizationId: authorization.accepted.authorization.authorizationId, chainId, txHash: submitted.txHash, confirmations: input.confirmations ?? 0 }, options)
    return { authorization, execution }
  }

  async authorizeWithSolanaWallet(input: WalletAuthorizationInput, wallet: SolanaMessageWallet, options: RequestOptions = {}) {
    const { SOLANA_MAINNET_CAIP2, SOLANA_TRANSACTION_PROFILE } = await import('./solana-transaction.js')
    if (input.intent.executionProfile !== SOLANA_TRANSACTION_PROFILE || input.intent.chainId !== 0 || input.intent.chainRef !== SOLANA_MAINNET_CAIP2 || !input.intent.solanaTransaction) {
      throw new PriorSealApiError('A Solana mainnet transaction intent is required', { code: 'INVALID_SOLANA_INTENT' })
    }
    if (!wallet || typeof wallet.signMessage !== 'function' || !wallet.publicKey) throw new PriorSealApiError('The connected Solana wallet does not support message signing', { code: 'WALLET_MESSAGE_SIGNING_UNAVAILABLE' })
    const account = typeof wallet.publicKey === 'string' ? wallet.publicKey : wallet.publicKey.toBase58()
    if (input.account && input.account !== account) throw new PriorSealApiError('The connected wallet does not match the requested account', { code: 'WALLET_ACCOUNT_MISMATCH' })
    if (input.intent.sender !== input.intent.solanaTransaction.feePayer || input.delegate.executor !== input.intent.sender) {
      throw new PriorSealApiError('The delegated executor must match the transaction fee payer', { code: 'WALLET_ACCOUNT_MISMATCH' })
    }
    const issuedAt = input.issuedAt ?? Math.floor(Date.now() / 1000)
    const prepared = await this.prepareAuthorization({
      intent: input.intent,
      principal: { ...input.principal, account },
      authorizer: { type: 'solana-ed25519', address: account },
      delegate: input.delegate,
      issuedAt,
      notBefore: input.notBefore ?? issuedAt,
      expiresAt: input.expiresAt ?? input.intent.validUntil,
      authorizationNonce: input.authorizationNonce ?? generateAuthorizationNonce(),
      maxUses: input.maxUses ?? '1',
      audience: input.audience ?? this.defaultAudience,
    }, options)
    const authorization = prepared.authorization
    const expectedIntent = { ...input.intent, schema: input.intent.schema ?? 'priorseal.intent.v2' }
    const { intentHash: _expectedHash, ...expectedIntentBody } = expectedIntent
    const { intentHash: _preparedHash, ...preparedIntentBody } = authorization.intent
    if (stableJson(expectedIntentBody) !== stableJson(preparedIntentBody)
      || authorization.schema !== 'priorseal.authorization.v2' || authorization.authorizer.type !== 'solana-ed25519'
      || authorization.authorizer.address !== account || authorization.principal.account !== account
      || authorization.delegate.executor !== input.intent.sender || authorization.principal.id !== input.principal.id
      || authorization.principal.type !== input.principal.type || authorization.delegate.agentId !== input.delegate.agentId
      || authorization.audience !== (input.audience ?? this.defaultAudience) || authorization.issuedAt !== issuedAt
      || authorization.notBefore !== (input.notBefore ?? issuedAt) || authorization.expiresAt !== (input.expiresAt ?? input.intent.validUntil)
      || authorization.maxUses !== (input.maxUses ?? '1')
      || (input.authorizationNonce !== undefined && authorization.authorizationNonce !== input.authorizationNonce.toLowerCase())) {
      throw new PriorSealApiError('Prepared Solana authorization differs from the requested intent and identity', { code: 'AUTHORIZATION_CHECKPOINT_MISMATCH' })
    }
    const { authorizationSigningData } = await import('./verifier.js')
    const signingData = await authorizationSigningData(authorization)
    if (!('profile' in signingData) || signingData.profile !== 'solana-ed25519'
      || stableJson(prepared.typedData) !== stableJson(signingData)) {
      throw new PriorSealApiError('Prepared Solana signing message does not match authorization', { code: 'AUTHORIZATION_CHECKPOINT_MISMATCH' })
    }
    const walletResult = await wallet.signMessage(new TextEncoder().encode(signingData.message))
    const signatureBytes = walletResult instanceof Uint8Array ? walletResult : walletResult?.signature
    if (!(signatureBytes instanceof Uint8Array) || signatureBytes.length !== 64) throw new PriorSealApiError('The wallet did not return a 64-byte Ed25519 message signature', { code: 'WALLET_SIGNATURE_UNAVAILABLE' })
    const signature = encodeBase64(signatureBytes)
    const accepted = await this.authorize({ ...authorization, signature }, options)
    if (accepted.acceptance?.status !== 'ACCEPTED' || accepted.acceptance.authorizationId !== authorization.authorizationId
      || stableJson(accepted.authorization) !== stableJson({ ...authorization, signature })) {
      throw new PriorSealApiError('Accepted authorization differs from the signed Solana authorization', { code: 'AUTHORIZATION_RESPONSE_MISMATCH' })
    }
    const checkedAt = Math.floor(Date.now() / 1000)
    return { account, signature, prepared, accepted, authorizationWindow: { checkedAt, active: authorization.notBefore <= checkedAt && checkedAt < authorization.expiresAt, expiresAt: authorization.expiresAt }, nextAction: checkedAt >= authorization.expiresAt ? 'REVIEW_ACCEPTED_HISTORY_DO_NOT_EXECUTE' as const : checkedAt < authorization.notBefore ? 'WAIT_UNTIL_AUTHORIZATION_WINDOW' as const : 'CHECK_DISPATCH_POLICY' as const }
  }

  authorizeExactCallWithWallet(input: ExactCallWalletAuthorizationInput, provider: Eip1193Provider, options?: AuthorizationFlowOptions) {
    const intent = buildExactCallIntent(input)
    return this.authorizeWithWallet({
      intent,
      principal: input.principal,
      delegate: { agentId: input.agentId, executor: intent.sender },
      account: input.account,
      issuedAt: input.issuedAt,
      notBefore: input.notBefore,
      expiresAt: input.expiresAt,
      authorizationNonce: input.authorizationNonce,
      audience: input.audience,
    }, provider, options)
  }

  private async request<T>(path: string, init: RequestInit, options: RequestOptions = {}): Promise<T> {
    const controller = new AbortController()
    const onAbort = () => controller.abort(options.signal?.reason)
    if (options.signal?.aborted) controller.abort(options.signal.reason)
    else options.signal?.addEventListener('abort', onAbort, { once: true })
    const timeout = setTimeout(() => controller.abort(new Error('PriorSeal request timed out')), this.timeoutMs)
    const headers = new Headers(this.defaultHeaders)
    new Headers(options.headers).forEach((value, key) => headers.set(key, value))
    headers.set('Accept', 'application/json')
    if (init.body !== undefined) {
      headers.set('Content-Type', 'application/json')
      headers.set('Idempotency-Key', options.idempotencyKey ?? this.makeIdempotencyKey())
    }
    try {
      const response = await this.fetcher(`${this.baseUrl}${path}`, { ...init, headers, signal: controller.signal })
      const text = await response.text()
      const data = text ? safeJson(text) : null
      if (!response.ok) {
        const payload = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : null
        const detail = payload?.error && typeof payload.error === 'object' && !Array.isArray(payload.error) ? payload.error as Record<string, unknown> : null
        throw new PriorSealApiError(typeof detail?.message === 'string' ? detail.message : `PriorSeal request failed (${response.status})`, { code: typeof detail?.code === 'string' ? detail.code : undefined, status: response.status, details: detail?.details })
      }
      try { validatePriorSealResponse(path, data) }
      catch (error) { throw new PriorSealApiError('PriorSeal API returned an invalid response', { code: 'INVALID_RESPONSE', status: response.status, cause: error }) }
      return data as T
    } catch (error) {
      if (error instanceof PriorSealApiError) throw error
      if (controller.signal.aborted) {
        const external = options.signal?.aborted
        throw new PriorSealApiError(external ? 'PriorSeal request was aborted' : `The PriorSeal API did not respond within ${this.timeoutMs}ms`, { code: external ? 'REQUEST_ABORTED' : 'REQUEST_TIMEOUT', cause: error })
      }
      throw new PriorSealApiError(error instanceof Error ? error.message : 'PriorSeal request failed', { code: 'NETWORK_ERROR', cause: error })
    } finally {
      clearTimeout(timeout)
      options.signal?.removeEventListener('abort', onAbort)
    }
  }
}

export function createPriorSealClient(options?: PriorSealClientOptions) {
  return new PriorSealClient(options)
}

export function generateAuthorizationNonce() {
  const random = new Uint8Array(32)
  requireCrypto().getRandomValues(random)
  return `0x${[...random].map((value) => value.toString(16).padStart(2, '0')).join('')}`
}

function generateIdempotencyKey() {
  const crypto = requireCrypto()
  return crypto.randomUUID ? crypto.randomUUID() : `priorseal_${generateAuthorizationNonce().slice(2, 34)}`
}

function requireCrypto() {
  if (!globalThis.crypto?.getRandomValues) throw new TypeError('PriorSeal SDK requires Web Crypto')
  return globalThis.crypto
}

function safeJson(value: string): unknown {
  try { return JSON.parse(value) } catch { throw new PriorSealApiError('PriorSeal API returned invalid JSON', { code: 'INVALID_RESPONSE' }) }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function encodeBase64(value: Uint8Array): string {
  let binary = ''
  for (const byte of value) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function stableJson(value: unknown): string {
  if (value === undefined) return 'null'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  return `{${Object.keys(value).sort().filter(key => (value as Record<string, unknown>)[key] !== undefined).map(key => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`).join(',')}}`
}

function comparableIntent(intent: Intent) {
  const { intentHash: _hash, ...value } = intent
  return { ...value, schema: intent.schema ?? (intent.executionProfile ? 'priorseal.intent.v2' : 'priorseal.intent.v1'), chainId: Number(intent.chainId), amount: String(intent.amount), nonce: String(intent.nonce ?? '0'), sender: intent.sender.toLowerCase(), recipient: intent.recipient.toLowerCase(), ...(intent.callTarget ? { callTarget: intent.callTarget.toLowerCase() } : {}), ...(intent.calldataHash ? { calldataHash: intent.calldataHash.toLowerCase() } : {}), ...(intent.contextCommitments ? { contextCommitments: intent.contextCommitments.map(c => ({ ...c, digest: c.digest.toLowerCase() })).sort((a, b) => `${a.namespace}:${a.algorithm}:${a.digest}`.localeCompare(`${b.namespace}:${b.algorithm}:${b.digest}`)) } : {}) }
}

function abortableDelay(milliseconds: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new PriorSealApiError('PriorSeal request was aborted', { code: 'REQUEST_ABORTED' }))
    const timer = setTimeout(done, milliseconds)
    function done() { signal?.removeEventListener('abort', aborted); resolve() }
    function aborted() { clearTimeout(timer); signal?.removeEventListener('abort', aborted); reject(new PriorSealApiError('PriorSeal request was aborted', { code: 'REQUEST_ABORTED' })) }
    signal?.addEventListener('abort', aborted, { once: true })
  })
}
