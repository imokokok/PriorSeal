export type ChainId = 1 | 8453 | 84532 | 42161

/** A service-credit account. It pays only for PriorSeal API usage. */
export type AgentServiceAccount = {
  accountId: string
  provisionedCredits: string
  remainingCredits: string
  status: 'active' | 'revoked'
}

/** A non-secret debit record for the credential currently held by the Agent. */
export type AgentUsage = {
  usageId: string
  accountId: string
  routeId: string
  requestKey: string
  credits: string
  reservedAt: number
  state: 'RESERVED' | 'CONSUMED' | 'RELEASED'
}

export type ContextCommitment = { namespace: string; algorithm: 'keccak256' | 'sha256'; digest: string }
export type ContextCommitmentMatch = {
  matched: boolean
  code: 'OK' | 'CONTEXT_COMMITMENT_MISSING' | 'CONTEXT_COMMITMENT_AMBIGUOUS' | 'CONTEXT_COMMITMENT_ALGORITHM_MISMATCH' | 'CONTEXT_COMMITMENT_DIGEST_MISMATCH' | 'CONTEXT_COMMITMENT_INVALID'
  commitment: ContextCommitment | null
}

export type SolanaTransactionMessage = {
  network: 'mainnet-beta'
  messageVersion: 'legacy' | 'v0' | 'v1'
  transactionConfig?: { computeUnitLimit: number | null; heapSize: number | null; loadedAccountsDataSizeLimit: number | null; priorityFeeLamports: string | null }
  feePayer: string
  recentBlockhash: string
  header: { numRequiredSignatures: number; numReadonlySignedAccounts: number; numReadonlyUnsignedAccounts: number }
  accountKeys: string[]
  addressTableLookups: Array<{ accountKey: string; writableIndexes: number[]; readonlyIndexes: number[] }>
  loadedAddresses: { writable: string[]; readonly: string[] }
  instructions: Array<{ programIdIndex: number; accountIndexes: number[]; data: string }>
}

/** A HyperCore spot IOC limit order. `clientOrderId` is Hyperliquid's 16-byte cloid. */
export type HyperliquidSpotIocOrder = {
  assetId: number
  isBuy: boolean
  limitPrice: string
  size: string
  timeInForce: 'Ioc'
  clientOrderId: string
  expiresAfter: number
}

export type HyperliquidSpotIocExecution = HyperliquidSpotIocOrder & {
  orderId: string
  orderStatus: HyperliquidTerminalOrderStatus
  filledSize: string
  averagePrice: string | null
  fee: string | null
  statusTimestamp: number
}

export type HyperliquidPerpIocOrder = HyperliquidSpotIocOrder & {
  marketKind: 'perp'
  coin: string
  dex?: string
  dexIndex?: number
  marketIndex?: number
}

export type HyperliquidIocOrder = HyperliquidSpotIocOrder | HyperliquidPerpIocOrder
export type HyperliquidIocExecution = HyperliquidSpotIocExecution | (HyperliquidPerpIocOrder & Omit<HyperliquidSpotIocExecution, keyof HyperliquidSpotIocOrder>)

export type HyperliquidTerminalOrderStatus =
  | 'filled' | 'canceled' | 'marginCanceled' | 'vaultWithdrawalCanceled' | 'openInterestCapCanceled'
  | 'selfTradeCanceled' | 'reduceOnlyCanceled' | 'siblingFilledCanceled' | 'delistedCanceled' | 'liquidatedCanceled' | 'scheduledCancel'
  | 'rejected' | 'tickRejected' | 'minTradeNtlRejected' | 'perpMarginRejected' | 'reduceOnlyRejected' | 'badAloPxRejected'
  | 'iocCancelRejected' | 'badTriggerPxRejected' | 'marketOrderNoLiquidityRejected' | 'positionIncreaseAtOpenInterestCapRejected'
  | 'positionFlipAtOpenInterestCapRejected' | 'tooAggressiveAtOpenInterestCapRejected' | 'openInterestIncreaseRejected'
  | 'insufficientSpotBalanceRejected' | 'oracleRejected' | 'perpMaxPositionRejected'

export type HyperliquidInfoObservationEvidence = {
  schema: 'priorseal.hyperliquid-info-observation.v1'
  endpointHash: string
  orderStatusRequestHash: string
  orderStatusResponseHash: string
  fillRequestHashes: string[]
  fillResponseHashes: string[]
  fillPageCount: number
  fillResponseCount: number
  relevantFillCount: number
  fillsComplete: boolean
  observedAtMillis: number
}

/** @deprecated Historical receipt shape only. Use IssuableIntent when preparing a new authorization. */
export type Intent = {
  schema?: 'priorseal.intent.v1' | 'priorseal.intent.v2'
  executionProfile?: 'priorseal.execution-profile.exact-call.v1' | 'priorseal.execution-profile.erc4337-user-operation.v1' | 'priorseal.execution-profile.solana-transaction.v2' | 'priorseal.execution-profile.hyperliquid-spot-ioc.v1' | 'priorseal.execution-profile.hyperliquid-perp-ioc.v1' | 'priorseal.execution-profile.hyperliquid-outcome-ioc.v1'
  intentId: string
  intentHash?: string
  chainId: number | string
  chainRef?: string
  action: string
  asset: string
  amount: string
  sender: string
  recipient: string
  validUntil: number
  nonce?: string
  callTarget?: string
  calldataHash?: string
  transactionValue?: string
  entryPoint?: string
  entryPointCodeHash?: string
  entryPointVersion?: '0.6' | '0.7' | '0.8' | '0.9'
  userOperationHash?: string
  accountCallProfile?: 'safe-4337.v1'
  accountCallTarget?: string
  accountCallValue?: string
  accountCallDataHash?: string
  eip7702?: { delegateAddress: string; delegateCodeHash: string; authorizationTupleHash?: string }
  solanaTransaction?: SolanaTransactionMessage
  hyperliquidOrder?: HyperliquidIocOrder
  contextCommitments?: ContextCommitment[]
  constraints?: { minConfirmations?: number; maxGasUsed?: string; maxToleratedReorgDepth?: number; finalityRequirement?: 'CONFIRMATIONS' | 'RPC_FINALIZED' }
}

/** New authorization requests support only the bounded action profiles PriorSeal currently ships. Historical Intent remains broad for receipt verification. */
export type IssuableIntent =
  | (Omit<Intent, 'action' | 'executionProfile' | 'chainRef' | 'callTarget' | 'calldataHash' | 'transactionValue' | 'entryPoint' | 'entryPointCodeHash' | 'entryPointVersion' | 'userOperationHash' | 'accountCallProfile' | 'accountCallTarget' | 'accountCallValue' | 'accountCallDataHash' | 'eip7702' | 'solanaTransaction' | 'hyperliquidOrder'> & {
      action: 'TRANSFER'
      executionProfile?: never
      chainRef?: never
      callTarget?: never
      calldataHash?: never
      transactionValue?: never
      entryPoint?: never
      entryPointCodeHash?: never
      entryPointVersion?: never
      userOperationHash?: never
      accountCallProfile?: never
      accountCallTarget?: never
      accountCallValue?: never
      accountCallDataHash?: never
      eip7702?: never
      solanaTransaction?: never
      hyperliquidOrder?: never
    })
  | (Omit<Intent, 'action' | 'executionProfile' | 'callTarget' | 'calldataHash' | 'entryPoint' | 'entryPointCodeHash' | 'entryPointVersion' | 'userOperationHash' | 'accountCallProfile' | 'accountCallTarget' | 'accountCallValue' | 'accountCallDataHash' | 'eip7702' | 'solanaTransaction' | 'hyperliquidOrder'> & {
      action: 'CONTRACT_CALL'
      executionProfile: 'priorseal.execution-profile.exact-call.v1'
      callTarget: string
      calldataHash: string
      entryPoint?: never
      entryPointCodeHash?: never
      entryPointVersion?: never
      userOperationHash?: never
      accountCallProfile?: never
      accountCallTarget?: never
      accountCallValue?: never
      accountCallDataHash?: never
      eip7702?: never
      solanaTransaction?: never
      hyperliquidOrder?: never
    })
  | (Omit<Intent, 'action' | 'executionProfile' | 'entryPoint' | 'entryPointCodeHash' | 'entryPointVersion' | 'userOperationHash' | 'accountCallProfile' | 'accountCallTarget' | 'accountCallValue' | 'accountCallDataHash' | 'eip7702' | 'solanaTransaction' | 'hyperliquidOrder'> & {
      action: 'SOLANA_TRANSACTION'
      executionProfile: 'priorseal.execution-profile.solana-transaction.v2'
      solanaTransaction: SolanaTransactionMessage
      entryPoint?: never
      entryPointCodeHash?: never
      entryPointVersion?: never
      userOperationHash?: never
      accountCallProfile?: never
      accountCallTarget?: never
      accountCallValue?: never
      accountCallDataHash?: never
      eip7702?: never
      hyperliquidOrder?: never
    })

export type ExecutionStatus = 'PENDING' | 'CONFIRMED' | 'REVERTED' | 'REORGED' | 'NOT_FOUND' | 'RPC_ERROR' | 'RPC_TIMEOUT' | 'UNSUPPORTED_CHAIN'

type HistoricalExecution = {
  schema?: string
  chainId: number | string
  chainRef?: string
  txHash?: string
  status: ExecutionStatus
  blockNumber?: number | null
  blockHash?: string | null
  executedAt?: number | null
  observedAt?: number
  action?: string | null
  nonce?: string | null
  sender?: string | null
  recipient?: string | null
  target?: string | null
  calldataHash?: string | null
  asset?: string | null
  amount?: string | null
  transfers?: unknown[]
  transferMatchUnique?: boolean
  nativeValue?: string | null
  tokenValue?: string | null
  gasUsed?: string | null
  fee?: string | null
  userOperationHash?: string
  entryPoint?: string
  entryPointCodeHash?: string
  entryPointVersion?: '0.6' | '0.7' | '0.8' | '0.9'
  userOperationSuccess?: boolean | null
  actualGasCost?: string
  accountCallProfile?: 'safe-4337.v1'
  accountCallTarget?: string
  accountCallValue?: string
  accountCallDataHash?: string
  eip7702Delegation?: {
    schema: 'priorseal.eip7702.delegation-evidence.v1'
    delegateAddress: string
    delegateCodeHash: string
    authorizationTupleHash: string | null
    authorizationIncluded: boolean
    operationIncluded: true
    operationSuccess: boolean | null
    outerTransactionStatus: 'SUCCESS' | 'REVERTED'
    outerTransactionGasUsed: string
    outerTransactionFee: string | null
    stateAtTransactionEnd: 'ACTIVE' | 'UNDELEGATED' | 'OTHER_DELEGATE' | 'NON_DELEGATED_CODE'
    delegateObservedForExecution: string | null
    delegateAfter: string | null
    transition: 'SET' | 'REPLACED' | 'UNCHANGED' | 'REVOKED' | 'OTHER'
  }
  executionDataAvailable?: boolean
  observationSource?: string
  finalityState?: string
  confirmations?: number
  temporalEvidence?: {
    schema: 'priorseal.temporal-evidence.v1'
    criterion: 'CONFIRMATIONS' | 'RPC_FINALIZED'
    requiredConfirmations: number
    maxToleratedReorgDepth: number | null
    observedHeadNumber: number
    observedHeadHash: string | null
    finalizedBlock: { number: number; hash: string } | null
  }
  previousBlockHash?: string
  solanaTransaction?: SolanaTransactionMessage
  hyperliquidOrder?: HyperliquidIocExecution
  hyperliquidInfoObservation?: HyperliquidInfoObservationEvidence
}

/** Runtime observation fields exposed for current EVM and Solana action profiles. */
export type Execution = Omit<HistoricalExecution,
  | 'userOperationHash' | 'entryPoint' | 'entryPointCodeHash' | 'entryPointVersion'
  | 'userOperationSuccess' | 'actualGasCost' | 'accountCallProfile'
  | 'accountCallTarget' | 'accountCallValue' | 'accountCallDataHash'
  | 'eip7702Delegation' | 'hyperliquidOrder' | 'hyperliquidInfoObservation'
>

export type Binding = { bound: boolean; reasonCodes: string[]; [key: string]: unknown }
export type ComplianceStatus = 'COMPLIANT' | 'NON_COMPLIANT' | 'NOT_ASSESSABLE'
export type ComplianceAssessment = { schema: 'priorseal.compliance-assessment.v1'; status: ComplianceStatus; reasonCodes: string[] }

export type AuthorizationPrincipalType = 'user'

export type Authorization = {
  schema: 'priorseal.authorization.v1' | 'priorseal.authorization.v2'
  domain: string
  authorizationId: string
  intent: IssuableIntent
  intentHash: string
  principal: { type: AuthorizationPrincipalType; id: string; account: string }
  authorizer: { type: 'eip712' | 'eip1271' | 'solana-ed25519'; address: string }
  delegate: { agentId: string; executor: string }
  issuedAt: number
  notBefore: number
  expiresAt: number
  authorizationNonce: string
  maxUses: string
  audience: string
  policyHash: string
  signature?: string
}

/** Verification-only principal claim preserved for already-issued legacy receipts. Builders accept only user principals. */
export type ReceiptAuthorization = Omit<Authorization, 'principal' | 'intent'> & {
  /** Broad historical shape exists only to validate receipts issued before product narrowing. */
  intent: Intent
  principal: { type: 'user' | 'organization'; id: string; account: string }
}

export type AuthorizationReceipt = {
  schema: string
  domain: string
  authorizationId: string
  authorizationHash: string
  intentHash: string
  acceptedAt: number
  sequence: number
  previousEntryHash: string | null
  entryHash: string
  status: string
  issuer: string
  algorithm: string
  keyId: string
  signature: string
}

export type PolicyEvidence = {
  schema: 'priorseal.policy-evidence.v1'
  policyHash: string
  document: Record<string, unknown> | null
  result: { allowed: boolean; reasonCodes: string[]; policyId: string | null; evaluatedAt: number }
}

export type TimestampPolicy = { schema: 'priorseal.timestamp-policy.v1'; profile: 'digicert-rfc3161-v1'; maxClockSkewSeconds: number }
export type TimestampEvidence = { schema: 'priorseal.rfc3161-evidence.v1'; domain: string; profile: string; tsaUrl: string; authorizationHash: string; requestedAt: number; nonce: string; timestamp: number; serialNumber: string; policyOid: string; digestAlgorithm: string; responseHash: string; response: string }
export type WitnessPolicy = { schema: 'priorseal.witness-policy.v1'; threshold: number; maxClockSkewSeconds: number; witnesses: { witnessId: string; keyId: string; algorithm: 'Ed25519'; publicKey: string }[] }
export type WitnessRequest = { schema: 'priorseal.witness-request.v1'; domain: string; authorizationId: string; authorizationHash: string; intentHash: string; requester: string; requestedAt: number; expiresAt: number }
export type WitnessAttestation = { schema: 'priorseal.witness-attestation.v1'; domain: string; witnessId: string; keyId: string; algorithm: 'Ed25519'; requestHash: string; authorizationId: string; authorizationHash: string; intentHash: string; observedAt: number; expiresAt: number; signature: string }
export type WitnessEvidence = { schema: 'priorseal.witness-evidence.v1'; domain: string; policyHash: string; request: WitnessRequest; attestations: WitnessAttestation[] }
export type TransparencyEntry = { sequence: number; authorizationHash: string; acceptedAt: number; previousEntryHash: string | null; entryHash: string }
export type TransparencyEvidence = { checkpoint: { schema: string; domain: string; size: number; headEntryHash: string; merkleRoot?: string; issuedAt: number; issuer: string; algorithm: string; keyId: string; anchor: null | { type: 'eip155'; chainId: number; contract: string; txHash: string; blockNumber: number; anchoredAt: number; size: number; headEntryHash: string; merkleRoot?: string }; signature: string }; chain?: TransparencyEntry[]; proof?: { side: 'left' | 'right'; hash: string }[] }

export type AuthorizationRecord = {
  authorization: Authorization
  acceptance: AuthorizationReceipt
  policyEvidence?: PolicyEvidence
  timestampEvidence?: TimestampEvidence
  witnessEvidence?: WitnessEvidence
  status?: string
  boundTxHash?: string | null
  uses?: number
}

export type Receipt = {
  schema: string
  domain: string
  receiptId: string
  intentHash: string
  executionHash: string
  execution: HistoricalExecution
  issuer: string
  issuedAt: number
  validUntil: number
  outcome: string
  executionStatus?: ExecutionStatus
  compliance?: ComplianceAssessment
  reasonCodes: string[]
  binding: Binding
  algorithm: string
  keyId: string
  verifierVersion: string
  signature: string
  authorizationHash?: string
  authorizationEvidence?: { authorization: ReceiptAuthorization; acceptance: AuthorizationReceipt; policy: PolicyEvidence; timestamp?: TimestampEvidence; witnesses?: WitnessEvidence; transparency?: TransparencyEvidence }
}

export type VerificationResult = { valid: boolean; code: string; outcome?: string; executionStatus?: ExecutionStatus; complianceStatus?: ComplianceStatus; receiptId?: string; authorizationId?: string }
export type KeyEntry = { issuer: string; keyId: string; algorithm: string; publicKey: string; status: string; validFrom: number | null; validUntil: number | null }
export type KeyRegistry = { schema: string; issuer: string; keys: KeyEntry[]; verifierVersion?: string; schemaVersions?: string[] }
export type VerificationBundle = {
  schema: 'priorseal.verification-bundle.v1'
  receipt: Receipt
  keyRegistry: KeyRegistry
  assembledAt: number
  trust: { model: 'PIN_ISSUER_KEY_OUT_OF_BAND'; notice: string }
  bundleHash: string
}


export type PrepareAuthorizationInput = Omit<Authorization, 'schema' | 'domain' | 'authorizationId' | 'intentHash' | 'signature' | 'policyHash'> & { policyHash?: string }
export type ObserveExecutionInput = { intentId?: string; authorizationId?: string; chainId: number; txHash: string; confirmations?: number }
export type RequestOptions = { idempotencyKey?: string; signal?: AbortSignal; headers?: HeadersInit }

export type Eip1193Provider = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>
}

export type SolanaMessageWallet = {
  publicKey: { toBase58(): string } | string
  signMessage: (message: Uint8Array) => Promise<Uint8Array | { signature: Uint8Array }>
}

export type WalletAuthorizationInput = {
  intent: IssuableIntent
  principal: { type: 'user'; id: string }
  delegate: { agentId: string; executor: string }
  account?: string
  issuedAt?: number
  notBefore?: number
  expiresAt?: number
  authorizationNonce?: string
  maxUses?: '1'
  audience?: string
}

/**
 * A principal-controlled EIP-712 signing boundary for a headless agent.
 * The signer may be a wallet bridge, hardware-backed service, Safe module, or
 * another reviewed authority. It is not an executor private key.
 */
export type Eip712AuthorizationSigner = {
  account: string
  signTypedData: (typedData: Record<string, unknown>) => Promise<string>
}

export type PreparedAuthorization = { authorization: Authorization; typedData: Record<string, unknown>; requestId?: string }
export type AcceptedAuthorization = { authorization: Authorization; acceptance: AuthorizationReceipt; policyEvidence?: PolicyEvidence; timestampEvidence?: TimestampEvidence; witnessEvidence?: WitnessEvidence; policy: { allowed: boolean; reasonCodes: string[]; policyId: string | null }; requestId?: string }
export type ObservationResult = { observation: Execution; receipt: Receipt | null; authorizationAssociation?: 'CANDIDATE' | 'FINAL' | 'UNRELATED'; executionCorrelation?: 'MATCH' | 'MISMATCH' | 'INDETERMINATE'; verification?: VerificationResult; observationJob?: ObservationJob; requestId?: string; replay?: boolean }

export type ExactCallTransaction = { chainId: ChainId | number; from: string; to: string; data: `0x${string}`; value?: bigint | number | string; nonce: bigint | number | string }
export type ExactCallIntentInput = { transaction: ExactCallTransaction; intentId: string; asset: string; amount: bigint | number | string; validUntil: number; contextCommitments?: ContextCommitment[]; constraints?: Intent['constraints'] }
export type ExactCallWalletAuthorizationInput = ExactCallIntentInput & { principal: { type: 'user'; id: string }; agentId: string; account?: string; issuedAt?: number; notBefore?: number; expiresAt?: number; authorizationNonce?: string; audience?: string }
export type ObservationJob = {
  jobId: string
  input: ObserveExecutionInput
  state: 'QUEUED' | 'RUNNING' | 'RETRY_WAIT' | 'COMPLETED' | 'UNDETERMINED' | 'FAILED' | string
  attempts: number
  createdAt: number
  nextAttemptAt: number
  observation: Execution | null
  result?: ObservationResult | null
  error: { code: string; message: string } | null
}
export type ObservationJobStatus = Pick<ObservationJob, 'jobId' | 'state' | 'attempts' | 'nextAttemptAt'> & {
  input: Pick<ObserveExecutionInput, 'authorizationId' | 'txHash'>
}
export type WaitForObservationOptions = RequestOptions & { pollIntervalMs?: number; timeoutMs?: number }

/** Contains signed public artifacts, never private keys. Store only with user consent. */
export type AuthorizationCheckpoint = {
  schema: 'priorseal.authorization-checkpoint.v1'
  stage: 'PREPARED' | 'SIGNED' | 'ACCEPTED'
  account: string
  request: WalletAuthorizationInput
  prepared: PreparedAuthorization
  signature?: string
  acceptIdempotencyKey: string
}
export type AuthorizationFlowOptions = RequestOptions & {
  checkpoint?: AuthorizationCheckpoint
  onCheckpoint?: (checkpoint: AuthorizationCheckpoint) => void | Promise<void>
}

export type AuthorizationFlowResult = {
  account: string
  signature: string
  prepared: PreparedAuthorization
  accepted: AcceptedAuthorization
  checkpoint: AuthorizationCheckpoint
  authorizationWindow: { checkedAt: number; active: boolean; expiresAt: number }
  nextAction: 'CHECK_DISPATCH_POLICY' | 'WAIT_UNTIL_AUTHORIZATION_WINDOW' | 'REVIEW_ACCEPTED_HISTORY_DO_NOT_EXECUTE'
}

/**
 * The SDK supplies only signed public authorization artifacts to this callback.
 * The integrator owns transaction signing and submission and must not retry an
 * uncertain submission as if it were absent.
 */
export type AgentActionInput = {
  authorization: WalletAuthorizationInput
  signer: Eip712AuthorizationSigner
  submit: (input: { authorization: Authorization; acceptance: AcceptedAuthorization; prepared: PreparedAuthorization }) => Promise<{ txHash: string }>
  confirmations?: number
}

export type AgentActionResult = {
  authorization: AuthorizationFlowResult
  execution: ObservationResult
}

export type DeploymentCapabilities = {
  schema: 'priorseal.capabilities.v1'
  issuer: string
  audience: string
  executionProfiles: string[]
  chains: number[]
  networks?: string[]
  authorizers: string[]
  proofMode: string
  policyHash: string
  minConfirmations: number
  maxToleratedReorgDepth: number | null
  finalityRequirement: 'CONFIRMATIONS' | 'RPC_FINALIZED'
  dependencies: { issuer: string; timestamp: string; rpc: string; storage: string }
  workflowReady: boolean
  chainReadiness: { chainId: number; rpc: 'configured' | 'unknown' | 'unavailable' }[]
  workflowReadinessScope: string
  checkedAt: number
  stageCoverage: {
    chainId: number
    network: string
    family: 'evm' | 'svm'
    stages: {
      seal: { status: 'configured' | 'unavailable'; authorizers: string[]; proofMode: string }
      witness: { status: 'configured' | 'unavailable' | 'unknown'; profile: 'evm_transaction_observation' | 'solana_transaction_observation' }
      match: { status: 'configured' | 'unavailable' | 'unknown'; profile: 'authorization_execution_field_match.v1' }
      review: { status: 'configured' | 'unavailable'; profile: 'priorseal.evidence-profile.evm.v1' | 'priorseal.evidence-profile.solana-transaction.v1' }
    }
  }[]
  review: { path: '/v1/receipts/{receiptId}/evidence'; format: 'priorseal.verification-bundle.v1'; verification: string }
  payments: {
    publicPaidCommerce: { enabled: boolean; mode: 'PUBLIC_PAID' | 'PILOT_OPERATOR_MANAGED' }
    x402: { configured: boolean; networks: { family: string; network: string; chainId: number; name: string; asset: string; assetName: string }[]; routes: { method: string; path: string; description: string; price: string; operationParam?: string; discoveryOperation?: string; pricesByOperation?: Record<string, string> }[] }
    agentCredits: { configured: boolean; creditUnitUsd: string | null; credentialHeader: 'x-priorseal-agent-key' | null; accountStatusPath: '/v1/agent-accounts/self' | null; usagePath: '/v1/agent-accounts/self/usage' | null; products: unknown[]; creditPacks: unknown; routes: { routeId: string; method: 'GET' | 'POST'; path: string; credits: string; priceUsd: string }[] }
  }
}
