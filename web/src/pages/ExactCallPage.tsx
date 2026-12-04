import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  buildExactCallIntent,
  createPriorSealClient,
  parseAuthorizationCheckpoint,
  parseContextCommitments,
  parseExactCallTransaction,
} from 'priorseal-sdk'
import { AppShell, CodeValue, Field, Notice, PageHeader, Status, useDeploymentCapabilities } from '../components'
import '../console-exact-call.css'
import { api, BASE_URL } from '../lib/api'
import { capabilityFeature, featureIsPublished } from '../features/capabilities/feature-registry'
import { downloadJson } from '../lib/download'
import { dateTime, fromUnix, toUnix } from '../lib/format'
import { session } from '../lib/storage'
import {
  buildTelegramActionWalletTransaction,
  confirmTelegramActionAuthorization,
  createTelegramAuthorizationFetch,
  loadTelegramActionHandoff,
  readTelegramActionHandoffReference,
  reportTelegramActionExecution,
  type TelegramActionExecutionStatus,
  type TelegramActionHandoff,
  type TelegramActionHandoffReference,
} from '../lib/telegram-action-handoff'
import type {
  AuthorizationCheckpoint,
  AuthorizationRecord,
  Eip1193Provider,
  PreparedAuthorization,
  WalletAuthorizationInput,
} from '../types'

const example = JSON.stringify(
  {
    chainId: 8453,
    from: '0x1111111111111111111111111111111111111111',
    to: '0x2222222222222222222222222222222222222222',
    nonce: '0',
    value: '0',
    data: '0x',
  },
  null,
  2,
)
const RETIRED_SWAP_APPROVAL_NAMESPACE = 'priorseal.swap-approval.v1'

function InsightAssessmentNotice({ handoff }: { handoff: TelegramActionHandoff | null }) {
  const assessment = handoff?.insightAssessmentSummary
  if (!assessment) return null
  return (
    <Notice tone="info" title="Insight read-only assessment attached">
      <p>
        {assessment.scenario} · {assessment.verdict}. Signed by trusted Insight key {assessment.keyId ?? 'unknown'} at{' '}
        {new Date(assessment.issuedAt * 1000).toISOString()}; valid through{' '}
        {new Date(assessment.validUntil * 1000).toISOString()}.
      </p>
      <p>
        Assessment hash: <code>{assessment.assessmentHash}</code>
      </p>
      <p>
        This signed report is committed to the wallet authorization. If PriorSeal returns a verifiable receipt and
        included evidence bundle, the Bot will independently verify them before attempting to deliver an Action Evidence
        Passport. The commitment does not prove that the integrator enforced the report as a policy gate.
      </p>
    </Notice>
  )
}

export function ExactCallPage() {
  const draftRevision = useRef(0)
  const capsInitialized = useRef(false)
  const { capabilities: caps, capabilitiesError: capError, refreshCapabilities } = useDeploymentCapabilities()
  const [raw, setRaw] = useState('')
  const [intentId, setIntentId] = useState(() => `intent_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`)
  const [asset, setAsset] = useState('')
  const [amount, setAmount] = useState('0')
  const [expiry, setExpiry] = useState(() => fromUnix(Math.floor(Date.now() / 1000) + 3600))
  const [contexts, setContexts] = useState('')
  const [confirmations, setConfirmations] = useState(12)
  const [finalityRequirement, setFinalityRequirement] = useState<'CONFIRMATIONS' | 'RPC_FINALIZED'>('CONFIRMATIONS')
  const [reorgDepth, setReorgDepth] = useState<number | null>(null)
  const [maxGasUsed, setMaxGasUsed] = useState('')
  const [handoff, setHandoff] = useState<TelegramActionHandoff | null>(null)
  const [handoffReference, setHandoffReference] = useState<TelegramActionHandoffReference | null>(null)
  const [handoffMode, setHandoffMode] = useState(false)
  const [handoffLoading, setHandoffLoading] = useState(false)
  const [handoffError, setHandoffError] = useState('')
  const [handoffCallbackError, setHandoffCallbackError] = useState('')
  const [handoffCallbackConfirmed, setHandoffCallbackConfirmed] = useState(false)
  const [executionTxHash, setExecutionTxHash] = useState('')
  const [executionStatus, setExecutionStatus] = useState<TelegramActionExecutionStatus | null>(null)
  const [executionError, setExecutionError] = useState('')
  const [executionBusy, setExecutionBusy] = useState(false)
  const executionPollDeadline = useRef(0)
  const [prepared, setPrepared] = useState<PreparedAuthorization | null>(null)
  const [checkpoint, setCheckpoint] = useState<AuthorizationCheckpoint | null>(null)
  const [authorizationActive, setAuthorizationActive] = useState(true)
  const [result, setResult] = useState<AuthorizationRecord | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const signed = Boolean(checkpoint?.signature)
  const exactCallFeature = capabilityFeature('exact-evm-call')

  useEffect(() => {
    const markers = new URLSearchParams(
      window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash,
    )
    if (!markers.has('telegram_handoff') && !markers.has('telegram_api') && !markers.has('telegram_user_id')) return
    setHandoffMode(true)
    const reference = readTelegramActionHandoffReference(window.location.hash)
    if (!reference) {
      setHandoffError(
        'This Telegram authorization link is invalid or incomplete. Request a fresh link in the private bot chat.',
      )
      return
    }
    let active = true
    setHandoffReference(reference)
    setHandoffLoading(true)
    setHandoffError('')
    void loadTelegramActionHandoff(reference)
      .then((action) => {
        if (!active) return
        setHandoff(action)
        setIntentId(action.intentId)
        setRaw(JSON.stringify(action.transaction, null, 2))
        setAsset(action.asset)
        setAmount(action.amount)
        setExpiry(fromUnix(action.expiresAt))
        setContexts(JSON.stringify(action.contextCommitments, null, 2))
        setConfirmations(action.constraints.minConfirmations)
        setFinalityRequirement(action.constraints.finalityRequirement)
        setReorgDepth(action.constraints.maxToleratedReorgDepth)
        setMaxGasUsed(action.constraints.maxGasUsed ?? '')
      })
      .catch((caught) => {
        if (active) setHandoffError((caught as Error).message)
      })
      .finally(() => {
        if (active) setHandoffLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (!caps || capsInitialized.current) return
    capsInitialized.current = true
    if (handoff) return
    setConfirmations((current) => Math.max(current, caps.minConfirmations))
    if (caps.finalityRequirement === 'RPC_FINALIZED') setFinalityRequirement('RPC_FINALIZED')
    if (caps.maxToleratedReorgDepth != null)
      setReorgDepth((current) => Math.max(current ?? 0, caps.maxToleratedReorgDepth!))
  }, [caps, handoff])

  useEffect(() => {
    draftRevision.current += 1
    setPrepared(null)
    setCheckpoint(null)
    setError('')
  }, [raw, asset, amount, expiry, contexts, confirmations, finalityRequirement, reorgDepth, maxGasUsed, intentId])

  const draft = useMemo(() => {
    if (!raw.trim()) return { intent: null, error: '' }
    try {
      const transaction = parseExactCallTransaction(JSON.parse(raw) as unknown)
      const contextCommitments = contexts.trim() ? parseContextCommitments(JSON.parse(contexts) as unknown) : undefined
      if (contextCommitments?.some((entry) => entry.namespace === RETIRED_SWAP_APPROVAL_NAMESPACE))
        throw new Error('This retired swap-approval commitment is not supported by exact-call authorization.')
      const constraints = {
        minConfirmations: confirmations,
        ...(reorgDepth === null ? {} : { maxToleratedReorgDepth: reorgDepth }),
        ...(finalityRequirement === 'RPC_FINALIZED' ? { finalityRequirement } : {}),
        ...(maxGasUsed === '' ? {} : { maxGasUsed }),
      }
      const intent = buildExactCallIntent({
        transaction,
        intentId,
        asset: asset.trim() || `eip155:${transaction.chainId}/native`,
        amount,
        validUntil: toUnix(expiry),
        constraints,
        contextCommitments,
      })
      if (!Number.isSafeInteger(confirmations) || confirmations < (caps?.minConfirmations ?? 0))
        throw new Error('Confirmations must satisfy the deployment minimum.')
      if (finalityRequirement !== 'RPC_FINALIZED' && caps?.finalityRequirement === 'RPC_FINALIZED')
        throw new Error('This deployment requires an RPC-finalized observation.')
      if (
        reorgDepth != null &&
        (!Number.isSafeInteger(reorgDepth) || reorgDepth < (caps?.maxToleratedReorgDepth ?? 0) || reorgDepth > 9_999)
      )
        throw new Error('Reorg buffer must satisfy the deployment minimum and be at most 9999 blocks.')
      if (reorgDepth == null && caps?.maxToleratedReorgDepth != null)
        throw new Error('This deployment requires a signed reorg buffer.')
      if (intent.validUntil <= Math.floor(Date.now() / 1000)) throw new Error('Choose a future authorization expiry.')
      return { intent, error: '' }
    } catch (caught) {
      return { intent: null, error: (caught as Error).message }
    }
  }, [raw, intentId, asset, amount, expiry, contexts, confirmations, finalityRequirement, reorgDepth, maxGasUsed, caps])

  const unsupported =
    caps && draft.intent
      ? !caps.executionProfiles.includes('priorseal.execution-profile.exact-call.v1')
        ? 'This deployment does not support the exact-call profile.'
        : !caps.chains.includes(Number(draft.intent.chainId))
          ? 'This chain is not supported by the selected deployment.'
          : caps.chainReadiness?.find((entry) => entry.chainId === Number(draft.intent.chainId))?.rpc === 'unavailable'
            ? 'An RPC source is not configured for this chain.'
            : !caps.authorizers.includes('eip712')
              ? 'This deployment does not support EIP-712 wallet authorization.'
              : !caps.workflowReady
                ? 'The deployment is missing a required configured dependency. Resolve its readiness checks before requesting a signature.'
                : ''
      : ''

  function wallet() {
    const provider = (window as Window & { ethereum?: Eip1193Provider }).ethereum
    if (!provider) throw new Error('Connect an EIP-1193 wallet to authorize this intent.')
    return provider
  }

  async function prepare() {
    const revision = draftRevision.current
    setBusy(true)
    setError('')
    try {
      if (!draft.intent || !caps || unsupported)
        throw new Error(unsupported || 'Load deployment capabilities and a valid transaction first.')
      const accounts = (await wallet().request({
        method: 'eth_requestAccounts',
      })) as string[]
      const account = accounts[0]?.toLowerCase()
      if (!account) throw new Error('The wallet did not return an account.')
      if (handoff && draft.intent.sender.toLowerCase() !== account)
        throw new Error(
          'Connect the transaction sender shown in this Telegram request. The authorization cannot be signed by a different wallet account.',
        )
      const now = Math.floor(Date.now() / 1000)
      if (draft.intent.validUntil <= now) throw new Error('The draft expired. Update the expiry and prepare again.')
      const authorizationNonce = `0x${Array.from(crypto.getRandomValues(new Uint8Array(32)), (value) => value.toString(16).padStart(2, '0')).join('')}`
      const request: WalletAuthorizationInput = {
        intent: draft.intent,
        principal: { type: 'user', id: `wallet:${account.slice(2)}` },
        delegate: {
          agentId: `agent:${draft.intent.sender.slice(2)}`,
          executor: draft.intent.sender,
        },
        account,
        issuedAt: now,
        notBefore: now,
        expiresAt: draft.intent.validUntil,
        authorizationNonce,
        maxUses: '1',
        audience: caps.audience,
      }
      const value = await api.prepareAuthorization({
        intent: request.intent,
        delegate: request.delegate,
        principal: { ...request.principal, account },
        authorizer: { type: 'eip712', address: account },
        issuedAt: now,
        notBefore: now,
        expiresAt: draft.intent.validUntil,
        authorizationNonce,
        maxUses: '1',
        audience: caps.audience,
      })
      if (revision !== draftRevision.current)
        throw new Error('Inputs changed while preparing. Review the current draft and prepare again.')
      if (handoff && value.authorization.intentHash.toLowerCase() !== handoff.expectedIntentHash.toLowerCase())
        throw new Error(
          'The server-canonicalized intent does not match the Telegram action request. Do not sign; ask the integrator to create a fresh request.',
        )
      setPrepared(value)
      setCheckpoint({
        schema: 'priorseal.authorization-checkpoint.v1',
        stage: 'PREPARED',
        account,
        request,
        prepared: value,
        acceptIdempotencyKey: crypto.randomUUID(),
      })
    } catch (caught) {
      setError((caught as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function importCheckpoint(file: File | undefined) {
    if (!file) return
    setBusy(true)
    setError('')
    try {
      if (file.size > 1_000_000) throw new Error('Use a checkpoint file smaller than 1 MB.')
      const value = parseAuthorizationCheckpoint(JSON.parse(await file.text()) as unknown)
      const { authorizationSigningData } = await import('priorseal-sdk/verifier')
      await authorizationSigningData(value.prepared.authorization)
      if (
        value.prepared.authorization.intent.contextCommitments?.some(
          (entry) => entry.namespace === RETIRED_SWAP_APPROVAL_NAMESPACE,
        )
      )
        throw new Error('This checkpoint uses the retired swap-approval integration and cannot be resumed here.')
      setCheckpoint(value)
      setPrepared(value.prepared)
    } catch (caught) {
      setError((caught as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function accept() {
    if (!prepared || !checkpoint) return
    setBusy(true)
    setError('')
    try {
      const provider: Eip1193Provider = checkpoint.signature
        ? {
            request: async () => {
              throw new Error('A signed checkpoint must never request another wallet signature.')
            },
          }
        : wallet()
      const acceptanceApi =
        handoff && handoffReference
          ? createPriorSealClient({
              baseUrl: BASE_URL,
              fetch: createTelegramAuthorizationFetch(handoffReference, BASE_URL),
            })
          : api
      const completed = await acceptanceApi.authorizeWithWallet(checkpoint.request, provider, {
        checkpoint,
        onCheckpoint: setCheckpoint,
      })
      const accepted = completed.accepted
      const record: AuthorizationRecord = {
        authorization: accepted.authorization,
        acceptance: accepted.acceptance,
        policyEvidence: accepted.policyEvidence,
        timestampEvidence: accepted.timestampEvidence,
        witnessEvidence: accepted.witnessEvidence,
        status: 'ACCEPTED',
        boundTxHash: null,
        uses: 0,
      }
      setAuthorizationActive(completed.authorizationWindow.active)
      session.saveIntent(record.authorization.intent)
      session.saveAuthorization(record)
      setResult(record)
      if (handoff && handoffReference) {
        try {
          await confirmTelegramActionAuthorization(handoffReference, {
            authorizationId: record.authorization.authorizationId,
            intentHash: record.authorization.intentHash,
          })
          setHandoffCallbackConfirmed(true)
          setHandoffCallbackError('')
        } catch (caught) {
          setHandoffCallbackError((caught as Error).message)
        }
      }
    } catch (caught) {
      setError((caught as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function retryHandoffCallback() {
    if (!result || !handoffReference) return
    setBusy(true)
    setHandoffCallbackError('')
    try {
      await confirmTelegramActionAuthorization(handoffReference, {
        authorizationId: result.authorization.authorizationId,
        intentHash: result.authorization.intentHash,
      })
      setHandoffCallbackConfirmed(true)
    } catch (caught) {
      setHandoffCallbackError((caught as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function reportSubmittedTransaction(txHash: string) {
    if (!handoff || !handoffReference) return
    setExecutionBusy(true)
    setExecutionError('')
    try {
      const status = await reportTelegramActionExecution(handoffReference, {
        requestId: handoff.requestId,
        chainId: handoff.transaction.chainId,
        txHash,
      })
      setExecutionStatus(status)
    } catch (caught) {
      setExecutionError((caught as Error).message)
    } finally {
      setExecutionBusy(false)
    }
  }

  async function submitTelegramActionTransaction() {
    if (
      !handoff ||
      !handoffReference ||
      !result ||
      !authorizationActive ||
      !handoffCallbackConfirmed ||
      executionTxHash
    )
      return
    setExecutionBusy(true)
    setExecutionError('')
    try {
      if (result.authorization.intentHash.toLowerCase() !== handoff.expectedIntentHash.toLowerCase())
        throw new Error('The accepted authorization no longer matches this Telegram request. Do not submit it.')
      const provider = wallet()
      const accounts = await provider.request({ method: 'eth_accounts' })
      const account = Array.isArray(accounts) && typeof accounts[0] === 'string' ? accounts[0].toLowerCase() : ''
      if (!account)
        throw new Error('Reconnect the same wallet account shown as the transaction sender before submitting.')
      const chainValue = await provider.request({ method: 'eth_chainId' })
      let chainId = 0
      try {
        if (typeof chainValue === 'string') chainId = Number(BigInt(chainValue))
      } catch {
        /* reported below as a network mismatch */
      }
      const tx = buildTelegramActionWalletTransaction(handoff, account, chainId)
      const txHash = await provider.request({
        method: 'eth_sendTransaction',
        params: [tx],
      })
      if (typeof txHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(txHash))
        throw new Error(
          'The wallet returned an invalid transaction hash. Check the wallet before trying again; do not resubmit an unknown transaction.',
        )
      const normalizedHash = txHash.toLowerCase()
      setExecutionTxHash(normalizedHash)
      setExecutionStatus({ requestId: handoff.requestId, status: 'OBSERVING' })
      executionPollDeadline.current = Date.now() + 5 * 60 * 1000
      setExecutionBusy(false)
      await reportSubmittedTransaction(normalizedHash)
    } catch (caught) {
      setExecutionError((caught as Error).message)
    } finally {
      setExecutionBusy(false)
    }
  }

  useEffect(() => {
    if (
      !executionTxHash ||
      executionStatus?.status !== 'OBSERVING' ||
      !handoffReference ||
      executionBusy ||
      Date.now() >= executionPollDeadline.current
    )
      return
    const timer = window.setTimeout(() => void reportSubmittedTransaction(executionTxHash), 15_000)
    return () => window.clearTimeout(timer)
  }, [executionTxHash, executionStatus?.status, executionBusy, handoffReference])

  if (caps && !featureIsPublished(exactCallFeature, caps))
    return (
      <AppShell>
        <PageHeader eyebrow="EXACT CALL" title="Exact-call authorization is not published.">
          This deployment did not advertise the exact EVM call profile, so PriorSeal will not render an authorization
          form for it.
        </PageHeader>
        <Notice tone="info" title="Choose a published workflow">
          Open the action launcher to see only profiles this deployment currently publishes.
        </Notice>
        <Link className="button primary" to="/app/actions/new">
          View published workflows
        </Link>
      </AppShell>
    )
  if (result)
    return (
      <AppShell>
        <PageHeader eyebrow="EXACT CALL" title="Authorization accepted">
          {handoff
            ? 'Review the transaction details again in your wallet before submitting the exact call.'
            : 'The signed intent binds this call envelope. No transaction was submitted by this page.'}
        </PageHeader>
        {handoff?.serviceFee && (
          <Notice tone="info" title="Service fee and gas">
            <p>
              PriorSeal service fee: ${handoff.serviceFee.totalUsd} USD, paid by the integrating Agent Credits account
              (authorization acceptance $
              {handoff.serviceFee.components.find((entry) => entry.routeId === 'authorization-acceptance')?.priceUsd};
              execution observation $
              {handoff.serviceFee.components.find((entry) => entry.routeId === 'execution-observation')?.priceUsd}
              ). The first portable evidence bundle is included.
            </p>
            <p>
              Network gas is separate and will be shown and paid in your wallet. This Telegram flow does not use x402.
            </p>
          </Notice>
        )}
        <InsightAssessmentNotice handoff={handoff} />
        {handoff && handoffCallbackConfirmed && !executionTxHash && authorizationActive && (
          <Notice tone="info" title="Ready for your wallet">
            PriorSeal accepted this one-use authorization. Submit the exact transaction below only if the wallet prompt
            still matches the reviewed chain, sender, target, value, nonce and calldata.
            <p>
              <button
                className="button primary"
                disabled={executionBusy}
                onClick={() => void submitTelegramActionTransaction()}
              >
                {executionBusy ? 'Waiting for your wallet…' : 'Submit exact transaction with wallet'}
              </button>
            </p>
          </Notice>
        )}
        {handoff && handoffCallbackError && (
          <Notice tone="warning" title="Authorization accepted; Bot confirmation pending">
            Do not sign again or submit the transaction yet. Retry sends only the existing authorization ID and intent
            hash to Telegram.
            <p>
              <button className="text-link" disabled={busy} onClick={() => void retryHandoffCallback()}>
                Retry handoff confirmation
              </button>
            </p>
            <p>{handoffCallbackError}</p>
          </Notice>
        )}
        {handoff && !handoffCallbackConfirmed && !handoffCallbackError && (
          <Notice tone="info" title="Authorization accepted">
            The wallet signature was accepted by PriorSeal. Confirm the handoff to Telegram before submitting the
            transaction.
          </Notice>
        )}
        {handoff && executionTxHash && (
          <Notice
            tone={
              executionStatus?.status === 'RECEIPT_VERIFIED'
                ? 'success'
                : executionStatus?.status === 'FAILED' || executionStatus?.status === 'RECEIPT_REJECTED'
                  ? 'danger'
                  : 'warning'
            }
            title={
              executionStatus?.status === 'RECEIPT_VERIFIED'
                ? 'PriorSeal receipt verified'
                : executionStatus?.status === 'FAILED' || executionStatus?.status === 'RECEIPT_REJECTED'
                  ? 'Execution needs review'
                  : 'Transaction submitted; observing finality'
            }
          >
            <p>
              Transaction: <CodeValue value={executionTxHash} />
            </p>
            {executionStatus?.status === 'RECEIPT_VERIFIED' ? (
              <p>
                {executionStatus.receiptDelivered
                  ? 'The Bot delivered the verified signed receipt to this Telegram chat.'
                  : 'The receipt passed signature and request-binding checks. The Bot could not confirm document delivery yet; check again to retry delivery.'}
              </p>
            ) : executionStatus?.status === 'FAILED' || executionStatus?.status === 'RECEIPT_REJECTED' ? (
              <p>PriorSeal did not issue a verified receipt for this transaction. Do not submit it again.</p>
            ) : (
              <p>
                The page checks the existing transaction every 15 seconds for up to five minutes. Keep this page open;
                never submit the transaction again to retry observation.
              </p>
            )}
            {executionError && (
              <p>
                {executionError} The saved transaction hash is unchanged; retrying will not open another wallet
                transaction.
              </p>
            )}
            {executionStatus?.status !== 'RECEIPT_VERIFIED' &&
              executionStatus?.status !== 'FAILED' &&
              executionStatus?.status !== 'RECEIPT_REJECTED' && (
                <button
                  className="button secondary"
                  disabled={executionBusy}
                  onClick={() => void reportSubmittedTransaction(executionTxHash)}
                >
                  {executionBusy ? 'Checking…' : 'Check this transaction again'}
                </button>
              )}
          </Notice>
        )}
        <section className="panel exact-result">
          <span className="exact-index">ACCEPTED / 01</span>
          <Status value={authorizationActive ? 'AUTHORIZED' : 'HISTORICAL ACCEPTANCE'} />
          {!authorizationActive && (
            <Notice tone="warning" title="Authorization window is not active">
              This replay recovered an existing acceptance. It does not grant permission to execute now. Reconcile prior
              execution or obtain a fresh authorization for new work.
            </Notice>
          )}
          <dl className="data-grid">
            <div>
              <dt>Authorization</dt>
              <dd>
                <CodeValue value={result.authorization.authorizationId} />
              </dd>
            </div>
            <div>
              <dt>Intent hash</dt>
              <dd>
                <CodeValue value={result.authorization.intentHash} />
              </dd>
            </div>
            <div>
              <dt>Expires</dt>
              <dd>{dateTime(result.authorization.expiresAt)}</dd>
            </div>
            <div>
              <dt>Timestamp</dt>
              <dd>
                {result.timestampEvidence ? dateTime(result.timestampEvidence.timestamp) : 'Issuer acceptance only'}
              </dd>
            </div>
          </dl>
          <div className="header-actions">
            <button
              className="button secondary"
              onClick={() => downloadJson(result, `${result.authorization.authorizationId}.json`)}
            >
              Download authorization
            </button>
            <Link className="button primary" to="/app/observe">
              {authorizationActive ? 'Observe execution →' : 'Reconcile original execution →'}
            </Link>
          </div>
        </section>
      </AppShell>
    )

  return (
    <AppShell>
      <PageHeader
        eyebrow="AUTHORIZATION"
        title="Authorize an exact call"
        actions={
          <Link className="button secondary" to="/app/actions/standard">
            Standard authorization
          </Link>
        }
      >
        Import an already constructed EVM call. In a Telegram handoff, your EIP-1193 wallet signs the one-use
        authorization and separately submits the exact call after you confirm it in the wallet.
      </PageHeader>
      <div className="exact-flow" aria-label="Exact-call authorization steps">
        <div>
          <span>01 / IMPORT</span>
          <strong>Inspect the call</strong>
        </div>
        <div>
          <span>02 / BOUND</span>
          <strong>Set the limits</strong>
        </div>
        <div>
          <span>03 / SIGN</span>
          <strong>Confirm the canonical intent</strong>
        </div>
      </div>
      {handoffMode && (
        <Notice tone="info" title="Telegram action request">
          Review every transaction field and context commitment below. Your wallet signs the one-use authorization.
          After PriorSeal accepts it, you can explicitly submit the same call with that wallet; the Bot only observes
          and verifies the receipt.
        </Notice>
      )}
      {handoff?.serviceFee && (
        <Notice tone="warning" title="PriorSeal service fee and wallet gas">
          <p>
            Service fee: ${handoff.serviceFee.totalUsd} USD, paid from the integrating Agent Credits account
            (authorization acceptance $
            {handoff.serviceFee.components.find((entry) => entry.routeId === 'authorization-acceptance')?.priceUsd};
            execution observation $
            {handoff.serviceFee.components.find((entry) => entry.routeId === 'execution-observation')?.priceUsd}
            ). The first portable evidence bundle is included.
          </p>
          <p>
            Gas is separate and paid by your wallet when you submit the transaction. This Telegram flow does not accept
            x402.
          </p>
        </Notice>
      )}
      <InsightAssessmentNotice handoff={handoff} />
      {handoffLoading && (
        <Notice tone="info" title="Loading action request">
          Fetching the short-lived request from the authenticated Telegram Bot.
        </Notice>
      )}
      {handoffError && (
        <Notice tone="danger" title="Action request unavailable">
          {handoffError}
        </Notice>
      )}
      {capError && (
        <Notice tone="warning" title="Deployment capabilities unavailable">
          {capError}{' '}
          <button className="text-link" onClick={refreshCapabilities}>
            Retry capabilities
          </button>
        </Notice>
      )}
      <section className="panel exact-checkpoint">
        <span className="exact-index">RECOVERY / OPTIONAL</span>
        <h2>Resume a saved authorization</h2>
        <Field
          label="Authorization checkpoint file"
          hint="Checkpoints contain public artifacts and an operation key, never a private key."
        >
          <input
            type="file"
            disabled={busy || handoffMode}
            accept="application/json,.json"
            onChange={(event) => void importCheckpoint(event.target.files?.[0])}
          />
        </Field>
      </section>
      <div className="form-layout">
        <section className="panel intent-form exact-form">
          <fieldset disabled={busy} className="polish-fieldset">
            <div className="exact-form-intro">
              <span className="exact-index">01 / TRANSACTION</span>
              <h2>Start with the exact call.</h2>
              <p>Inspect the full transaction before setting its authorization boundary.</p>
            </div>
            <Field
              label="Transaction JSON"
              hint="Required: chainId (number), from, to, nonce, data; value defaults to zero. Contract creation is not supported."
            >
              <textarea
                rows={10}
                value={raw}
                placeholder={example}
                readOnly={Boolean(handoff)}
                onChange={(event) => setRaw(event.target.value)}
              />
            </Field>
            <Field label="Import transaction file">
              <input
                type="file"
                disabled={Boolean(handoff)}
                accept="application/json,.json"
                onChange={async (event) => {
                  const file = event.target.files?.[0]
                  if (file) {
                    if (file.size > 2_000_000) {
                      setError('Use a transaction JSON file smaller than 2 MB.')
                      return
                    }
                    setRaw(await file.text())
                  }
                }}
              />
            </Field>
            <div className="exact-section-heading">
              <span>02 / BOUNDS</span>
              <strong>Authorization limits</strong>
            </div>
            <div className="form-grid">
              <Field label="Asset context" hint="Descriptive metadata; exact-call does not verify token settlement.">
                <input
                  value={asset}
                  readOnly={Boolean(handoff)}
                  onChange={(event) => setAsset(event.target.value)}
                  placeholder="eip155:8453/native"
                />
              </Field>
              <Field label="Amount context" hint="Atomic-unit integer; not a verified amount-out or spend limit.">
                <input value={amount} readOnly={Boolean(handoff)} onChange={(event) => setAmount(event.target.value)} />
              </Field>
              <Field label="Valid until">
                <input
                  type="datetime-local"
                  value={expiry}
                  readOnly={Boolean(handoff)}
                  onChange={(event) => setExpiry(event.target.value)}
                />
              </Field>
              <Field label="Minimum confirmations">
                <input
                  type="number"
                  min={caps?.minConfirmations ?? 0}
                  value={confirmations}
                  readOnly={Boolean(handoff)}
                  onChange={(event) => setConfirmations(Number(event.target.value))}
                />
              </Field>
              <Field
                label="Finality criterion"
                hint="RPC finalized waits for the configured endpoint's finalized block to cover the transaction."
              >
                <select
                  value={finalityRequirement}
                  disabled={Boolean(handoff)}
                  onChange={(event) => setFinalityRequirement(event.target.value as 'CONFIRMATIONS' | 'RPC_FINALIZED')}
                >
                  <option value="CONFIRMATIONS" disabled={caps?.finalityRequirement === 'RPC_FINALIZED'}>
                    Confirmation count
                  </option>
                  <option value="RPC_FINALIZED">RPC finalized block</option>
                </select>
              </Field>
              <Field
                label="Reorg buffer (blocks)"
                hint="N requires at least N + 1 confirmations; it is not a finality guarantee."
              >
                <input
                  type="number"
                  min={caps?.maxToleratedReorgDepth ?? 0}
                  max="9999"
                  value={reorgDepth ?? ''}
                  readOnly={Boolean(handoff)}
                  onChange={(event) => setReorgDepth(event.target.value === '' ? null : Number(event.target.value))}
                />
              </Field>
              <Field
                label="Maximum gas used"
                hint="Optional execution constraint, included in the signed authorization."
              >
                <input
                  inputMode="numeric"
                  value={maxGasUsed}
                  readOnly={Boolean(handoff)}
                  onChange={(event) => setMaxGasUsed(event.target.value)}
                  placeholder="250000"
                />
              </Field>
            </div>
            <div className="exact-section-heading">
              <span>03 / CONTEXT</span>
              <strong>Optional commitments</strong>
            </div>
            <Field
              label="Context commitments (optional)"
              hint="Paste existing namespace, algorithm and digest entries. Digests are bound directly; they are not hashed again."
            >
              <textarea
                rows={4}
                value={contexts}
                readOnly={Boolean(handoff)}
                onChange={(event) => setContexts(event.target.value)}
                placeholder={'[{"namespace":"agent-call-envelope.v1","algorithm":"sha256","digest":"0x…"}]'}
              />
            </Field>
            {(draft.error || error || unsupported) && (
              <Notice tone="danger" title="Authorization needs attention">
                {error || unsupported || draft.error}
              </Notice>
            )}
            <button
              className="button primary"
              disabled={
                busy || !draft.intent || !caps || Boolean(unsupported) || (handoffMode && (!handoff || handoffLoading))
              }
              onClick={() => void prepare()}
            >
              {busy ? 'Preparing…' : handoff ? 'Review this action →' : 'Prepare canonical intent →'}
            </button>
          </fieldset>
        </section>
        <aside className="panel preview exact-preview">
          <span className="exact-index">LIVE REVIEW / 01</span>
          <h2>{prepared ? 'Review canonical authorization' : 'Intent preview'}</h2>
          <p>
            {prepared
              ? 'These are the exact server-canonicalized fields your wallet will sign.'
              : 'Built locally with the same exact-call helper used by the SDK.'}
          </p>
          {prepared || draft.intent ? (
            <>
              <pre className="review-json">{JSON.stringify(prepared?.authorization ?? draft.intent, null, 2)}</pre>
              <Notice tone="info" title="Scope of this authorization">
                Binds chain, executor, nonce, target, calldata hash, native value and listed constraints. It does not
                prove output amount, price, slippage or token safety.
              </Notice>
            </>
          ) : (
            <p className="muted">Import a transaction to inspect the complete binding fields.</p>
          )}
          {prepared && (
            <>
              <button
                className="button secondary"
                disabled={busy || !checkpoint}
                onClick={() => downloadJson(checkpoint, 'authorization-checkpoint.json')}
              >
                Export recovery checkpoint
              </button>
              <button className="button primary" disabled={busy} onClick={() => void accept()}>
                {busy
                  ? 'Waiting for wallet or acceptance…'
                  : signed
                    ? 'Retry acceptance of the same signed bytes'
                    : 'Confirm and sign authorization'}
              </button>
              {signed && !result && (
                <p className="panel-copy">
                  Retrying reuses the same signed bytes and operation key. An expired signed checkpoint may only recover
                  an existing acceptance; it cannot authorize new execution. Export this checkpoint before refreshing to
                  preserve recovery.
                </p>
              )}
            </>
          )}
        </aside>
      </div>
    </AppShell>
  )
}
