import { hashJson } from '../domain/hashing.mjs';
import { SOLANA_MAINNET_CAIP2 } from '../domain/solana.mjs';
import { HYPERLIQUID_MAINNET_CHAIN_REF, HYPERLIQUID_TESTNET_CHAIN_REF, HYPERLIQUID_SPOT_IOC_ACTION, HYPERLIQUID_SPOT_IOC_PROFILE, HYPERLIQUID_PERP_IOC_ACTION, HYPERLIQUID_PERP_IOC_PROFILE, HYPERLIQUID_OUTCOME_IOC_ACTION, HYPERLIQUID_OUTCOME_IOC_PROFILE } from '../domain/hyperliquid.mjs';
import { evidenceProfileForExecution, evidenceProfilesForChains, EVIDENCE_API_SCHEMA } from '../domain/evidence-api.mjs';
import { SUPPORTED_CHAINS } from '../infrastructure/blockchain/evm/chains.mjs';
import { matchX402Route, X402_STAGING_NETWORKS, type X402Config, type X402NetworkDescriptor } from '../infrastructure/payments/x402-exact-evm.mjs';
import type { AgentMeter } from './commerce/agent-meter.mjs';
import type { SelfserveClaim } from './commerce/selfserve-claim.mjs';
import type { X402CreditPacks } from './commerce/x402-credit-packs.mjs';
import { INTEGRATION_READINESS_SMOKE_PATH } from '../domain/integration-readiness.mjs';

type CapabilityPolicy = { allowedChainIds?: (number | string)[]; allowedActions?: unknown; allowedAssets?: string[]; allowedRecipients?: string[]; maxAmount?: string; minConfirmations?: number; maxToleratedReorgDepth?: number; finalityRequirement?: 'CONFIRMATIONS' | 'RPC_FINALIZED' };
type CapabilityStore = { health?: () => Promise<unknown> | unknown; archiveRetention?: string };
export async function deploymentCapabilities({ issuer, audience, keyConfigured, policy, proofMode, timestampConfigured, witnessConfigured, anchorConfigured, rpcChainIds, erc4337EntryPoints = [], safe4337Trust = [], eip7702Delegates = [], hyperliquidSpotIocConfigured = false, store, archiveEnabled, contractSignatureConfigured = false, publicPaidCommerceEnabled = true, x402, x402AvailableNetworks, agentMeter = null, selfserveClaim = null, x402CreditPacks, now }: { issuer: string; audience: string; keyConfigured: boolean; policy?: CapabilityPolicy | null; proofMode: string; timestampConfigured: boolean; witnessConfigured: boolean; anchorConfigured: boolean; rpcChainIds?: number[]; erc4337EntryPoints?: { chainId: number; version: '0.6' | '0.7' | '0.8' | '0.9'; address: string; codeHash: string }[]; safe4337Trust?: { chainId: number; version: '0.6' | '0.7' | '0.8' | '0.9'; entryPointAddress: string; moduleAddress: string; moduleCodeHash: string; safeProxyCodeHash: string; safeSingletonCodeHash: string }[]; eip7702Delegates?: { chainId: number; address: string; codeHash: string }[]; hyperliquidSpotIocConfigured?: boolean; store: CapabilityStore; archiveEnabled: boolean; contractSignatureConfigured?: boolean; publicPaidCommerceEnabled?: boolean; x402?: X402Config; x402AvailableNetworks?: X402NetworkDescriptor[]; agentMeter?: AgentMeter | null; selfserveClaim?: SelfserveClaim | null; x402CreditPacks?: X402CreditPacks; now: number }) {
  let storage = 'available';
  try { if (store.health) await store.health(); } catch { storage = 'unavailable'; }
  // Non-EVM profiles use explicit network references rather than a numeric
  // EIP-155 id. Solana uses CAIP-2; HyperCore uses a profile-scoped reference.
  // Keep discovery aligned with the policy evaluator's Solana compatibility.
  const configuredChains = Object.keys(SUPPORTED_CHAINS).map(Number).filter(id => policyAllowsChain(policy, id));
  const evmChains = configuredChains.filter(id => id > 0);
  // Runtime policy matching is case-insensitive; capability discovery must use the same semantics.
  const actions = policy?.allowedActions === undefined ? null : Array.isArray(policy.allowedActions) ? policy.allowedActions.map((action) => String(action).toUpperCase()) : [];
  const exactCall = evmChains.length > 0 && policy?.allowedAssets === undefined && policy?.allowedRecipients === undefined && policy?.maxAmount === undefined && (!actions || actions.includes('CONTRACT_CALL'));
  const solanaFinalityCompatible = Number(policy?.minConfirmations ?? 0) <= 1
    && (policy?.maxToleratedReorgDepth == null || Number(policy.maxToleratedReorgDepth) === 0)
    && policy?.finalityRequirement !== 'RPC_FINALIZED';
  const solanaTransaction = configuredChains.includes(0) && solanaFinalityCompatible
    && policy?.allowedAssets === undefined && policy?.allowedRecipients === undefined && policy?.maxAmount === undefined
    && (!actions || actions.includes('SOLANA_TRANSACTION'));
  const hyperliquidFinalityCompatible = Number(policy?.minConfirmations ?? 0) <= 1
    && (policy?.maxToleratedReorgDepth == null || Number(policy.maxToleratedReorgDepth) === 0)
    && policy?.finalityRequirement !== 'RPC_FINALIZED';
  const hyperliquidSpotIoc = hyperliquidSpotIocConfigured && policyAllowsNetwork(policy, HYPERLIQUID_MAINNET_CHAIN_REF) && hyperliquidFinalityCompatible
    && policy?.allowedAssets === undefined && policy?.allowedRecipients === undefined && policy?.maxAmount === undefined
    && (!actions || actions.includes(HYPERLIQUID_SPOT_IOC_ACTION));
  const hyperliquidPerpIoc = hyperliquidSpotIocConfigured && policyAllowsNetwork(policy, HYPERLIQUID_MAINNET_CHAIN_REF) && hyperliquidFinalityCompatible
    && policy?.allowedAssets === undefined && policy?.allowedRecipients === undefined && policy?.maxAmount === undefined
    && (!actions || actions.includes(HYPERLIQUID_PERP_IOC_ACTION));
  const hyperliquidOutcomeNetworks = [HYPERLIQUID_MAINNET_CHAIN_REF, HYPERLIQUID_TESTNET_CHAIN_REF]
    .filter(network => policyAllowsNetwork(policy, network));
  const hyperliquidOutcomeIoc = hyperliquidOutcomeNetworks.length > 0 && hyperliquidFinalityCompatible
    && policy?.allowedAssets === undefined && policy?.allowedRecipients === undefined && policy?.maxAmount === undefined
    && (!actions || actions.includes(HYPERLIQUID_OUTCOME_IOC_ACTION));
  const erc4337 = evmChains.length > 0 && policy?.allowedAssets === undefined && policy?.allowedRecipients === undefined && policy?.maxAmount === undefined && (!actions || actions.includes('ERC4337_USER_OPERATION')) && erc4337EntryPoints.some(entry => evmChains.includes(entry.chainId));
  const transfer = evmChains.length > 0 && (!actions || actions.includes('TRANSFER'));
  const chains = [...evmChains, ...(solanaTransaction ? [0] : [])];
  const evidenceBundleRoute = x402 ? matchX402Route(x402, 'GET', '/v1/receipts/evidence/bundle') : undefined;
  const integrationReadinessRoute = x402 ? matchX402Route(x402, 'GET', '/v1/integration-readiness') : undefined;
  const integrationReadinessSmokeRoute = x402 ? matchX402Route(x402, 'GET', INTEGRATION_READINESS_SMOKE_PATH) : undefined;
  const verifiedAction = agentMeter ? verifiedActionProduct(agentMeter.routes) : undefined;
  const proofConfigured = proofMode === 'issuer' || (proofMode === 'rfc3161' ? timestampConfigured : proofMode === 'witness-quorum' ? witnessConfigured : anchorConfigured);
  const rpc = rpcChainIds === undefined ? 'unknown' : chains.some(id => rpcChainIds.includes(id)) ? 'configured' : 'unavailable';
  const fourProductCoverage = [
    ...chains.map(chainId => chainProductCoverage({
      chainId,
      network: chainId === 0 ? SOLANA_MAINNET_CAIP2 : `eip155:${chainId}`,
      family: chainId === 0 ? 'svm' : 'evm',
      authorizers: chainId === 0 ? ['solana-ed25519'] : ['eip712', ...(contractSignatureConfigured ? ['eip1271'] : [])],
      matchProfile: chainId === 0 ? 'compiled_solana_transaction' : 'evm_transaction_receipt',
      reviewProfile: chainId === 0 ? 'priorseal.evidence-profile.solana-transaction.v1' : 'priorseal.evidence-profile.evm.v1',
      matchConfigured: rpcChainIds === undefined ? 'unknown' : rpcChainIds.includes(chainId) ? 'configured' : 'unavailable',
      proofMode,
      proofConfigured,
      keyConfigured,
      storage,
    })),
    ...(hyperliquidSpotIoc ? [chainProductCoverage({
      chainId: 0,
      network: HYPERLIQUID_MAINNET_CHAIN_REF,
      family: 'hypercore',
      authorizers: ['eip712'],
      matchProfile: 'hyperliquid_spot_ioc',
      reviewProfile: 'priorseal.evidence-profile.hyperliquid-spot-ioc.v1',
      matchConfigured: hyperliquidSpotIocConfigured ? 'configured' : 'unavailable',
      proofMode,
      proofConfigured,
      keyConfigured,
      storage,
    })] : []),
    ...(hyperliquidPerpIoc ? [chainProductCoverage({
      chainId: 0,
      network: HYPERLIQUID_MAINNET_CHAIN_REF,
      family: 'hypercore',
      authorizers: ['eip712'],
      matchProfile: 'hyperliquid_perp_ioc',
      reviewProfile: 'priorseal.evidence-profile.hyperliquid-perp-ioc.v1',
      matchConfigured: hyperliquidSpotIocConfigured ? 'configured' : 'unavailable',
      proofMode,
      proofConfigured,
      keyConfigured,
      storage,
    })] : []),
    ...(hyperliquidOutcomeIoc ? [chainProductCoverage({
      chainId: 0,
      network: HYPERLIQUID_TESTNET_CHAIN_REF,
      family: 'hypercore',
      authorizers: ['eip712'],
      matchProfile: 'hyperliquid_outcome_ioc_testnet',
      reviewProfile: 'priorseal.evidence-profile.hyperliquid-outcome-ioc.v1',
      matchConfigured: 'configured',
      proofMode,
      proofConfigured,
      keyConfigured,
      storage,
    })] : []),
  ];
  return {
    schema: 'priorseal.capabilities.v1', issuer, audience,
    payments: { publicPaidCommerce: { enabled: publicPaidCommerceEnabled, mode: publicPaidCommerceEnabled ? 'PUBLIC_PAID' : 'PILOT_OPERATOR_MANAGED' }, x402: { configured: Boolean(x402), networks: x402 ? x402AvailableNetworks ?? X402_STAGING_NETWORKS
      .filter(network => x402.networks.includes(network.network) && (network.family === 'evm' ? Boolean(x402.payTo) : Boolean(x402.solanaPayTo)))
      .map(({ family, network, chainId, name, asset, assetName }) => ({ family, network, chainId, name, asset, assetName })) : [], routes: x402?.routes.map(({ method, path, description, price }) => ({ method, path, description, price })) ?? [] }, agentCredits: { configured: Boolean(agentMeter), creditUnitUsd: agentMeter?.config.creditUnitUsd ?? null, credentialHeader: agentMeter ? 'x-priorseal-agent-key' : null, accountStatusPath: agentMeter ? '/v1/agent-accounts/self' : null, usagePath: agentMeter ? '/v1/agent-accounts/self/usage' : null, products: verifiedAction ? [verifiedAction] : [], creditPacks: x402CreditPacks ? { checkoutProtocol: 'x402', requiresAgentCredential: true, packs: x402CreditPacks.packs.map(({ packId, credits, priceUsd, checkoutPath }) => ({ packId, credits, priceUsd, method: 'GET', checkoutPath })) } : { configured: false }, routes: agentMeter?.routes.map(({ routeId, method, path, credits, priceUsd }) => ({ routeId, method, path, credits, priceUsd })) ?? [] }, selfserveClaim: selfserveClaim ? { configured: true, method: 'POST', path: '/v1/selfserve/claim', chainId: selfserveClaim.config.chainId, asset: selfserveClaim.config.usdcAddress, payTo: selfserveClaim.config.payTo, minPayUsd: selfserveClaim.config.minPayUsd, creditUnitUsd: selfserveClaim.config.creditUnitUsd } : { configured: false } },
    executionProfiles: [...(transfer ? ['priorseal.intent.v1'] : []), ...(exactCall ? ['priorseal.execution-profile.exact-call.v1'] : []), ...(erc4337 ? ['priorseal.execution-profile.erc4337-user-operation.v1'] : []), ...(solanaTransaction ? ['priorseal.execution-profile.solana-transaction.v2'] : []), ...(hyperliquidSpotIoc ? [HYPERLIQUID_SPOT_IOC_PROFILE] : []), ...(hyperliquidPerpIoc ? [HYPERLIQUID_PERP_IOC_PROFILE] : []), ...(hyperliquidOutcomeIoc ? [HYPERLIQUID_OUTCOME_IOC_PROFILE] : [])],
    erc4337EntryPoints: erc4337EntryPoints.filter(entry => chains.includes(entry.chainId)),
    safe4337Trust: safe4337Trust.filter(entry => evmChains.includes(entry.chainId)),
    eip7702Delegates: eip7702Delegates.filter(entry => evmChains.includes(entry.chainId)),
    chains, networks: [...(solanaTransaction ? [SOLANA_MAINNET_CAIP2] : []), ...(hyperliquidSpotIoc || hyperliquidPerpIoc ? [HYPERLIQUID_MAINNET_CHAIN_REF] : []), ...(hyperliquidOutcomeIoc ? hyperliquidOutcomeNetworks : [])], authorizers: ['eip712', ...(contractSignatureConfigured ? ['eip1271'] : []), ...(solanaTransaction ? ['solana-ed25519'] : [])], proofMode,
    policyHash: policy ? `0x${hashJson(policy)}` : `0x${'0'.repeat(64)}`,
    minConfirmations: policy?.minConfirmations ?? 0,
    maxToleratedReorgDepth: policy?.maxToleratedReorgDepth ?? null,
    finalityRequirement: policy?.finalityRequirement ?? 'CONFIRMATIONS',
    dependencies: { issuer: keyConfigured ? 'configured' : 'unavailable', timestamp: proofMode === 'issuer' ? 'not_required' : proofConfigured ? 'configured' : 'unavailable', rpc, hyperliquidInfo: hyperliquidSpotIocConfigured ? 'configured' : 'not_configured', storage },
    workflowReady: Boolean(keyConfigured && proofConfigured && (rpc === 'configured' || hyperliquidSpotIoc || hyperliquidPerpIoc || hyperliquidOutcomeIoc) && storage === 'available' && (chains.length || hyperliquidSpotIoc || hyperliquidPerpIoc || hyperliquidOutcomeIoc) && (transfer || exactCall || erc4337 || solanaTransaction || hyperliquidSpotIoc || hyperliquidPerpIoc || hyperliquidOutcomeIoc)),
    chainReadiness: chains.map(chainId => ({ chainId, rpc: rpcChainIds === undefined ? 'unknown' : rpcChainIds.includes(chainId) ? 'configured' : 'unavailable' })),
    fourProductCoverage,
    readinessScope: 'Configuration and storage check only; prepare evaluates the actual request policy. RPC/TSA reachability is not probed.',
    checkedAt: Math.floor(now / 1000),
    evidenceApi: {
      schema: EVIDENCE_API_SCHEMA,
      receiptPath: '/v1/evidence/receipts/{receiptId}',
      profiles: [
        ...evidenceProfilesForChains(chains),
        ...(hyperliquidSpotIoc ? [evidenceProfileForExecution({ chainId: 0, chainRef: HYPERLIQUID_MAINNET_CHAIN_REF, action: HYPERLIQUID_SPOT_IOC_ACTION })] : []),
        ...(hyperliquidPerpIoc ? [evidenceProfileForExecution({ chainId: 0, chainRef: HYPERLIQUID_MAINNET_CHAIN_REF, action: HYPERLIQUID_PERP_IOC_ACTION })] : []),
        ...(hyperliquidOutcomeIoc ? hyperliquidOutcomeNetworks.map(network => evidenceProfileForExecution({ chainId: 0, chainRef: network, action: HYPERLIQUID_OUTCOME_IOC_ACTION })) : []),
      ],
      verification: 'The response embeds a portable verification bundle. Pin issuer-key trust independently and verify locally before relying on claims.',
      boundaries: ['Does not submit transactions or custody keys.', 'Does not turn a service payment into execution authority.', 'Only receipts already issued by PriorSeal are addressable.'],
      commerce: { x402: evidenceBundleRoute ? { enabled: true, price: evidenceBundleRoute.price, paymentPath: '/v1/evidence/receipts/{receiptId}/check', staticExportPaths: ['/v1/receipts/{receiptId}/bundle', '/v1/evidence/receipts/{receiptId}'], samePriceAs: evidenceBundleRoute.path, product: 'fresh_evidence_check' } : { enabled: false } },
    },
    integrationReadiness: integrationReadinessRoute ? {
      enabled: true,
      product: 'signed_evm_integration_readiness',
      method: 'GET',
      path: '/v1/integration-readiness',
      price: integrationReadinessRoute.price,
      input: { query: ['chainId', 'subjectAddress'] },
      output: 'priorseal.integration-readiness.v1',
      smokeTest: integrationReadinessSmokeRoute ? { path: integrationReadinessSmokeRoute.path, price: integrationReadinessSmokeRoute.price, purpose: 'Payment and signed-delivery compatibility only; it is not a real-target assessment.' } : { configured: false },
      activation: { product: 'agent_trust_activation', next: 'Run a real-target readiness report, then use the published Agent integration and live Credit options to complete one bounded, independently verifiable action.' },
      boundary: 'Read-only point-in-time EVM RPC configuration and bytecode presence check. It never proves ownership, contract safety, execution authority, or a right to transact.',
    } : { enabled: false },
    archive: { enabled: archiveEnabled, retention: store.archiveRetention ?? 'operator_defined', scope: 'project_uploaded_evidence' },
  };
}

/**
 * These are configuration facts, not a live reachability claim. Publishing
 * them beside the normal capability response makes the Seal/Witness/Match/
 * Review product boundary explicit for every advertised subject network.
 */
function chainProductCoverage({ chainId, network, family, authorizers, matchProfile, reviewProfile, matchConfigured, proofMode, proofConfigured, keyConfigured, storage }: {
  chainId: number;
  network: string;
  family: 'evm' | 'svm' | 'hypercore';
  authorizers: string[];
  matchProfile: string;
  reviewProfile: string;
  matchConfigured: 'configured' | 'unavailable' | 'unknown';
  proofMode: string;
  proofConfigured: boolean;
  keyConfigured: boolean;
  storage: string;
}) {
  const witnessStatus = !keyConfigured
    ? 'unavailable'
    : proofMode === 'issuer'
    ? 'issuer_only'
    : proofConfigured ? 'configured' : 'unavailable';
  return {
    chainId,
    network,
    family,
    seal: { status: keyConfigured ? 'configured' : 'unavailable', authorizers },
    witness: { status: witnessStatus, mode: proofMode },
    match: { status: matchConfigured, profile: matchProfile },
    review: { status: keyConfigured && storage === 'available' ? 'configured' : 'unavailable', profile: reviewProfile },
  };
}

/**
 * This is discovery-only: acceptance and observation remain separate
 * idempotent state transitions. Publishing a product must never imply that a
 * single payment can safely force both writes to happen.
 */
function verifiedActionProduct(routes: readonly { routeId: string; method: string; path: string; credits: string; priceUsd: string }[]) {
  const acceptance = routes.find(route => route.routeId === 'authorization-acceptance' && route.method === 'POST' && route.path === '/v1/authorizations');
  const observation = routes.find(route => route.routeId === 'execution-observation' && route.method === 'POST' && route.path === '/v1/executions/observe');
  if (!acceptance || !observation) return undefined;
  return {
    productId: 'verified_action',
    name: 'Verified Action',
    priceMechanism: 'AGENT_CREDITS',
    credits: (BigInt(acceptance.credits) + BigInt(observation.credits)).toString(),
    priceUsd: addUsd(acceptance.priceUsd, observation.priceUsd),
    components: [
      { routeId: acceptance.routeId, method: acceptance.method, path: acceptance.path, credits: acceptance.credits, priceUsd: acceptance.priceUsd },
      { routeId: observation.routeId, method: observation.method, path: observation.path, credits: observation.credits, priceUsd: observation.priceUsd },
    ],
    included: ['first_portable_evidence_bundle'],
    boundary: 'Discovery only. Each component remains an independently idempotent state transition; x402 is not accepted on these POST routes.',
  };
}

function addUsd(left: string, right: string) {
  const [leftWhole, leftFraction = ''] = left.split('.');
  const [rightWhole, rightFraction = ''] = right.split('.');
  const scale = Math.max(leftFraction.length, rightFraction.length);
  const units = BigInt(`${leftWhole}${leftFraction.padEnd(scale, '0')}`) + BigInt(`${rightWhole}${rightFraction.padEnd(scale, '0')}`);
  const value = units.toString().padStart(scale + 1, '0');
  return `${value.slice(0, -scale)}.${value.slice(-scale)}`;
}

function policyAllowsChain(policy: CapabilityPolicy | null | undefined, chainId: number): boolean {
  const allowed = policy?.allowedChainIds;
  if (allowed === undefined) return true;
  return allowed.some(chain => String(chain) === String(chainId) || (chainId === 0 && chain === SOLANA_MAINNET_CAIP2));
}

function policyAllowsNetwork(policy: CapabilityPolicy | null | undefined, network: string): boolean {
  const allowed = policy?.allowedChainIds;
  return allowed === undefined || allowed.some(chain => String(chain) === network);
}
