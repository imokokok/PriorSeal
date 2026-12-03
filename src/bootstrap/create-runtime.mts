import pg from 'pg';
import { createHttpServer } from '../interfaces/http/create-http-server.mjs';
import { createKeyRegistry } from '../domain/key-registry.mjs';
import { createFileKeyProvider } from '../infrastructure/keys/file-key-provider.mjs';
import { parseKeyRegistryDocument, readFileKeyRegistry } from '../infrastructure/keys/file-key-registry.mjs';
import { createPostgresStore } from '../infrastructure/persistence/postgres-store.mjs';
import { createD1Store } from '../infrastructure/persistence/d1-store.mjs';
import { createRpcClient } from '../infrastructure/blockchain/evm/rpc-client.mjs';
import { getRpcUrls, SUPPORTED_CHAINS } from '../infrastructure/blockchain/evm/chains.mjs';
import { PriorSealError } from '../domain/errors.mjs';
import { parsePolicyDocument, readPolicyFile } from '../infrastructure/policy/file-policy-provider.mjs';
import { chainObservationRetryPolicy, createObservationWorker } from '../application/observations/observation-worker.mjs';
import { observeExecution, type ExecutionObserver } from '../application/observations/observe-execution.mjs';
import { createExecutionAdapterRegistry } from '../application/execution-adapters/registry.mjs';
import { createEvmExecutionAdapter } from '../infrastructure/blockchain/evm/execution-adapter.mjs';
import { createIntegrationReadinessInspector } from '../infrastructure/blockchain/evm/integration-readiness.mjs';
import { createSolanaExecutionAdapter } from '../infrastructure/blockchain/solana/execution-adapter.mjs';
import { createHyperliquidExecutionAdapter } from '../infrastructure/blockchain/hyperliquid/execution-adapter.mjs';
import { parseTransparencyAnchor, readTransparencyAnchor, verifyTransparencyAnchor } from '../infrastructure/transparency/file-anchor-provider.mjs';
import { buildMerkleTransparencyEvidence, buildTransparencyEvidence } from '../domain/transparency.mjs';
import { createHttpWitnessProvider, parseWitnessEndpoints, readWitnessEndpoints } from '../infrastructure/witness/http-witness-client.mjs';
import { createDigiCertTimestampProvider } from '../infrastructure/timestamp/digicert-rfc3161-client.mjs';
import { assertProductionSchema } from './production-schema.mjs';
import { createContractSignatureVerifier } from '../infrastructure/blockchain/evm/contract-signature-verifier.mjs';
import { assertEd25519KeyPair } from '../domain/ed25519.mjs';
import { loadRuntimeConfig } from './runtime-config.mjs';
import { createAgentMeter } from '../application/commerce/agent-meter.mjs';
import { createSelfserveClaim } from '../application/commerce/selfserve-claim.mjs';
import type { PoolConfig } from 'pg';
import type { ObservationJob, ObservationWorkInput } from '../application/observations/observation-worker.mjs';
import type { AuthorizationAcceptance } from '../domain/authorization.mjs';

const { Pool } = pg;

/** Composes the protocol once for Node or Cloudflare without leaking runtime details into the domain. */
type RuntimeOptions = { config?: ReturnType<typeof loadRuntimeConfig>; environment?: object; database?: InstanceType<typeof Pool>; d1?: D1Database; evidenceBucket?: R2Bucket | null; databaseConnectionString?: string; poolOptions?: PoolConfig; staticDir?: string; dispatchObservationJob?: (job: ObservationJob) => Promise<unknown>; rateLimiter?: NonNullable<Parameters<typeof createHttpServer>[0]>['rateLimiter']; logger?: NonNullable<Parameters<typeof createHttpServer>[0]>['logger']; assertSchema?: boolean };
export async function createPriorSealRuntime(options: RuntimeOptions = {}) {
  const runtime = await composeRuntime(options, true);
  if (!runtime.server) throw new TypeError('HTTP runtime requires a server');
  return { ...runtime, server: runtime.server };
}

/** Queue and scheduled work share protocol services without constructing HTTP infrastructure. */
export async function createPriorSealBackgroundRuntime(options: RuntimeOptions = {}) {
  return composeRuntime(options, false);
}

async function composeRuntime({ config, environment = process.env, database, d1, evidenceBucket, databaseConnectionString = config?.databaseUrl, poolOptions = {}, staticDir, dispatchObservationJob, rateLimiter, logger, assertSchema = true }: RuntimeOptions, http: boolean) {
  if (!config) throw new TypeError('Runtime config is required');
  const ownsPool = !database;
  const pool = d1 ? null : database ?? (databaseConnectionString ? new Pool({ connectionString: databaseConnectionString, ...poolOptions }) : null);
  try {
    if (assertSchema && config.environment === 'production' && !d1) await assertProductionSchema(pool, { preExecutionProofMode: config.preExecutionProofMode, archiveEnabled: Boolean(config.archiveCredentials), x402Enabled: Boolean(config.x402), agentMeterEnabled: Boolean(config.agentMeter), x402CreditPacksEnabled: Boolean(config.x402CreditPacks) });
    const store = d1 ? createD1Store(d1, { evidenceBucket }) : pool ? createPostgresStore(pool) : undefined;
    const agentMeter = store ? createAgentMeter(config.agentMeter, store) : null;
    const fileKeys = createFileKeyProvider({ privateKeyFile: config.privateKeyFile, publicKeyFile: config.publicKeyFile });
    const privateKeyPem = config.privateKeyPem ?? fileKeys.getPrivateKey();
    const publicKeyPem = config.publicKeyPem ?? fileKeys.getPublicKey();
    if (privateKeyPem || publicKeyPem) {
      if (!privateKeyPem || !publicKeyPem) throw new TypeError('Issuer private and public keys must be configured together');
      // HTTP composition validates the pair while constructing its server.
      // Background composition has no HTTP layer, so it validates here.
      if (!http) assertEd25519KeyPair(privateKeyPem, publicKeyPem);
    }
    const registryEntries = config.keyRegistryJson ? parseKeyRegistryDocument(config.keyRegistryJson) : readFileKeyRegistry(config.keyRegistryFile);
    const registry = createKeyRegistry(registryEntries);
    const policy = config.policyJson ? parsePolicyDocument(config.policyJson) : readPolicyFile(config.policyFile);
    if (config.environment === 'production' && !config.allowSelfAssertedPrincipals && !policy?.principals?.length) throw new TypeError('Production policy must contain at least one reviewed principal or explicitly allow self-asserted principals');
    if (config.preExecutionProofMode === 'witness-quorum' && !policy?.witnessQuorum) throw new TypeError('Witness-quorum mode requires witnessQuorum in the signed authorization policy');
    if (config.preExecutionProofMode === 'rfc3161' && !policy?.timestampPolicy) throw new TypeError('RFC 3161 mode requires timestampPolicy in the signed authorization policy');
    const witnessEndpoints = config.witnessEndpointsJson ? parseWitnessEndpoints(config.witnessEndpointsJson, { requireHttps: config.environment === 'production' }) : readWitnessEndpoints(config.witnessEndpointsFile, { requireHttps: config.environment === 'production' });
    const witnessProvider = config.preExecutionProofMode === 'witness-quorum' ? createHttpWitnessProvider({ policy: policy?.witnessQuorum, endpoints: witnessEndpoints, requester: config.issuer }) : null;
    const timestampProvider = config.preExecutionProofMode === 'rfc3161' ? createDigiCertTimestampProvider() : null;
    // Keep request-level success metrics out of console logs: Workers logs are
    // sampled per request, so one observation can otherwise emit many events.
    // Retain terminal observation counts and failed-request signals.
    const rpcMetrics = logger ? {
      count: (metric: string, tags: Record<string, string>) => {
        if (metric === 'hyperliquid_observation' || (metric === 'hyperliquid_info_request' && tags.outcome === 'error')) logger.info?.({ event: 'rpc_metric', metric, ...tags });
      },
      increment: (metric: string, tags: Record<string, string>) => logger.info?.({ event: 'rpc_metric', metric, ...tags }),
    } : null;
    const rpcClient = createRpcClient({ metrics: rpcMetrics });
    const rpcUrls = (chainId: number | string | undefined) => getRpcUrls(chainId ?? -1, environment) ?? [];
    const selfserveClaim = store && config.selfserveClaim ? createSelfserveClaim(config.selfserveClaim, { store, rpc: rpcClient, rpcUrls: rpcUrls as (chainId: number | string) => string[] }) : null;
    const loadTransparencyAnchor = async () => {
      const candidate = config.transparencyAnchorJson ? parseTransparencyAnchor(config.transparencyAnchorJson) : readTransparencyAnchor(config.transparencyAnchorFile);
      return verifyTransparencyAnchor(candidate, { rpcClient, rpcUrls: rpcUrls(candidate?.chainId), minConfirmations: config.anchorConfirmations });
    };
    if (!http && (config.transparencyAnchorFile || config.transparencyAnchorJson)) await loadTransparencyAnchor();
    const verifyContractSignature = createContractSignatureVerifier({ rpcClient, rpcUrls });
    if (publicKeyPem) registry.add({ issuer: config.issuer, keyId: config.keyId, algorithm: 'Ed25519', publicKey: publicKeyPem, status: 'active', validFrom: null, validUntil: null });
    const transparencyProvider = store && privateKeyPem ? async (acceptance: AuthorizationAcceptance, { before }: { before?: number } = {}) => {
      const anchor = await loadTransparencyAnchor();
      const coveringAnchor = anchor && anchor.size >= acceptance.sequence ? anchor : null;
      const parameters = { acceptance, issuer: config.issuer, keyId: config.keyId, privateKeyPem, issuedAt: Math.floor(Date.now() / 1000), anchor: coveringAnchor, before };
      // Historical anchors commit to the hash-chain head and require the v1
      // chain proof. New Merkle anchors (and unanchored modes) use a compact v2
      // inclusion proof without transferring the entire log from PostgreSQL.
      const evidence = coveringAnchor && !coveringAnchor.merkleRoot
        ? buildTransparencyEvidence({ ...parameters, entries: await store.listAuthorizationLog() })
        : buildMerkleTransparencyEvidence({ ...parameters, snapshot: await store.getAuthorizationMerkleSnapshot(acceptance, coveringAnchor?.size ?? null) });
      if (config.requireExternalAnchor && !evidence.checkpoint.anchor) throw new PriorSealError('TRANSPARENCY_ANCHOR_REQUIRED', 'A verified external anchor covering this authorization is required before execution');
      return evidence;
    } : null;
    const executionAdapters = createExecutionAdapterRegistry([
      createEvmExecutionAdapter({ rpcUrls: (chainId) => rpcUrls(chainId), rpcClient, erc4337EntryPoints: config.erc4337EntryPoints, safe4337Trust: config.safe4337Trust, eip7702Delegates: config.eip7702Delegates }),
      createSolanaExecutionAdapter({ rpcUrls: (chainId) => rpcUrls(chainId), metrics: rpcMetrics }),
      createHyperliquidExecutionAdapter({ infoUrl: config.hyperliquidInfoUrl, metrics: rpcMetrics }),
    ]);
    const observer: ExecutionObserver = (input) => executionAdapters.observe(input);
    const integrationReadinessInspector = createIntegrationReadinessInspector({ rpcClient, rpcUrls: (chainId) => rpcUrls(chainId) });
    const baseObservationWorker = store ? createObservationWorker({ store, observerManagesEvidence: true, retryPolicy: chainObservationRetryPolicy, observe: async (input: ObservationWorkInput) => (await observeExecution({ input, store, observer, privateKeyPem, publicKeyPem, issuer: config.issuer, keyId: config.keyId, transparencyProvider, authorizationAudience: config.authorizationAudience, verifyContractSignature })).response, saveObservation: (observation) => store.saveObservation(observation as Parameters<typeof store.saveObservation>[0]) }) : null;
    const observationWorker = baseObservationWorker && dispatchObservationJob ? {
      ...baseObservationWorker,
      async enqueuePersistent(input: ObservationWorkInput) {
        const job = await baseObservationWorker.enqueuePersistent(input);
        await dispatchObservationJob(job);
        return job;
      },
    } : baseObservationWorker;
    const server = http ? createHttpServer({ archiveCredentials: config.archiveCredentials, proofMode: config.preExecutionProofMode, rpcChainIds: Object.keys(SUPPORTED_CHAINS).map(Number).filter(id => rpcUrls(id).length > 0), erc4337EntryPoints: config.erc4337EntryPoints, safe4337Trust: config.safe4337Trust, eip7702Delegates: config.eip7702Delegates, hyperliquidSpotIocConfigured: Boolean(config.hyperliquidInfoUrl), store, agentMeter, selfserveClaim, x402CreditPacks: config.x402CreditPacks, issuer: config.issuer, keyId: config.keyId, privateKeyPem, publicKeyPem, keyRegistry: registry, policy, authorizationAudience: config.authorizationAudience, verifyContractSignature, timestampProvider, requireTimestamp: config.preExecutionProofMode === 'rfc3161', witnessProvider, requireWitnessQuorum: config.preExecutionProofMode === 'witness-quorum', transparencyProvider, observationWorker, corsOrigins: config.corsOrigins, trustProxy: config.trustProxy, publicPaidCommerceEnabled: config.publicPaidCommerceEnabled, x402: config.x402, version: config.buildVersion, staticDir, observer, integrationReadinessInspector, rateLimiter, logger }) : undefined;
    if (http && (config.transparencyAnchorFile || config.transparencyAnchorJson)) await loadTransparencyAnchor();
    return { config, pool, store, server, observationWorker, baseObservationWorker };
  } catch (error) {
    if (ownsPool) await pool?.end().catch(() => {});
    throw error;
  }
}
