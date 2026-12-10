import { hashJson } from '../domain/hashing.mjs';
import { SOLANA_MAINNET_CAIP2 } from '../domain/solana.mjs';
import { SUPPORTED_CHAINS } from '../infrastructure/blockchain/evm/chains.mjs';
import { X402_STAGING_NETWORKS, type X402Config, type X402NetworkDescriptor } from '../infrastructure/payments/x402-exact-evm.mjs';
import type { AgentMeter } from './commerce/agent-meter.mjs';
import type { X402CreditPacks } from './commerce/x402-credit-packs.mjs';

type CapabilityPolicy = { allowedChainIds?: (number | string)[]; allowedActions?: unknown; allowedAssets?: string[]; allowedRecipients?: string[]; maxAmount?: string; minConfirmations?: number; maxToleratedReorgDepth?: number; finalityRequirement?: 'CONFIRMATIONS' | 'RPC_FINALIZED' };
type CapabilityStore = { health?: () => Promise<unknown> | unknown };

export async function deploymentCapabilities({ issuer, audience, keyConfigured, policy, proofMode, timestampConfigured, witnessConfigured, anchorConfigured, rpcChainIds, store, contractSignatureConfigured = false, publicPaidCommerceEnabled = true, x402, x402AvailableNetworks, agentMeter = null, x402CreditPacks, now }: {
  issuer: string;
  audience: string;
  keyConfigured: boolean;
  policy?: CapabilityPolicy | null;
  proofMode: string;
  timestampConfigured: boolean;
  witnessConfigured: boolean;
  anchorConfigured: boolean;
  rpcChainIds?: number[];
  store: CapabilityStore;
  contractSignatureConfigured?: boolean;
  publicPaidCommerceEnabled?: boolean;
  x402?: X402Config;
  x402AvailableNetworks?: X402NetworkDescriptor[];
  agentMeter?: AgentMeter | null;
  x402CreditPacks?: X402CreditPacks;
  now: number;
}) {
  let storage = 'available';
  try { if (store.health) await store.health(); } catch { storage = 'unavailable'; }

  const configuredChains = Object.keys(SUPPORTED_CHAINS).map(Number).filter(id => policyAllowsChain(policy, id));
  const evmChains = configuredChains.filter(id => id > 0);
  const actions = policy?.allowedActions === undefined ? null : Array.isArray(policy.allowedActions) ? policy.allowedActions.map(action => String(action).toUpperCase()) : [];
  const exactCall = evmChains.length > 0 && policy?.allowedAssets === undefined && policy?.allowedRecipients === undefined && policy?.maxAmount === undefined && (!actions || actions.includes('CONTRACT_CALL'));
  const solanaFinalityCompatible = Number(policy?.minConfirmations ?? 0) <= 1
    && (policy?.maxToleratedReorgDepth == null || Number(policy.maxToleratedReorgDepth) === 0)
    && policy?.finalityRequirement !== 'RPC_FINALIZED';
  const solanaTransaction = configuredChains.includes(0) && solanaFinalityCompatible
    && policy?.allowedAssets === undefined && policy?.allowedRecipients === undefined && policy?.maxAmount === undefined
    && (!actions || actions.includes('SOLANA_TRANSACTION'));
  const transfer = evmChains.length > 0 && (!actions || actions.includes('TRANSFER'));
  const chains = [...evmChains, ...(solanaTransaction ? [0] : [])];
  const verifiedActionRoutes = x402?.routes.filter(route => route.method === 'GET'
    && route.path === '/v1/verified-action'
    && route.operationParam === 'operation'
    && route.discoveryOperation === 'standard-action'
    && Object.keys(route.pricesByOperation ?? {}).length === 1
    && Object.hasOwn(route.pricesByOperation ?? {}, 'standard-action')) ?? [];
  const verifiedActionCheckoutConfigured = verifiedActionRoutes.length === 1;
  const verifiedAction = agentMeter ? verifiedActionProduct(agentMeter.routes) : undefined;
  const proofConfigured = proofMode === 'issuer' || (proofMode === 'rfc3161' ? timestampConfigured : proofMode === 'witness-quorum' ? witnessConfigured : anchorConfigured);
  const rpc = rpcChainIds === undefined ? 'unknown' : chains.some(id => rpcChainIds.includes(id)) ? 'configured' : 'unavailable';
  const stageCoverage = chains.map(chainId => stageCoverageForChain({
    chainId,
    network: chainId === 0 ? SOLANA_MAINNET_CAIP2 : `eip155:${chainId}`,
    family: chainId === 0 ? 'svm' : 'evm',
    authorizers: chainId === 0 ? ['solana-ed25519'] : ['eip712', ...(contractSignatureConfigured && rpcChainIds?.includes(chainId) ? ['eip1271'] : [])],
    observationProfile: chainId === 0 ? 'solana_transaction_observation' : 'evm_transaction_observation',
    reviewProfile: chainId === 0 ? 'priorseal.evidence-profile.solana-transaction.v1' : 'priorseal.evidence-profile.evm.v1',
    observationStatus: rpcChainIds === undefined ? 'unknown' : rpcChainIds.includes(chainId) ? 'configured' : 'unavailable',
    proofMode,
    proofConfigured,
    keyConfigured,
    storage,
  }));

  return {
    schema: 'priorseal.capabilities.v1', issuer, audience,
    payments: {
      publicPaidCommerce: { enabled: publicPaidCommerceEnabled, mode: publicPaidCommerceEnabled ? 'PUBLIC_PAID' : 'PILOT_OPERATOR_MANAGED' },
      x402: {
        configured: verifiedActionCheckoutConfigured,
        networks: verifiedActionCheckoutConfigured ? x402AvailableNetworks ?? X402_STAGING_NETWORKS
          .filter(network => x402!.networks.includes(network.network) && (network.family === 'evm' ? Boolean(x402!.payTo) : Boolean(x402!.solanaPayTo)))
          .map(({ family, network, chainId, name, asset, assetName }) => ({ family, network, chainId, name, asset, assetName })) : [],
        routes: verifiedActionRoutes.map(({ method, path, description, price, operationParam, discoveryOperation, pricesByOperation }) => ({ method, path, description, price, ...(operationParam ? { operationParam, discoveryOperation, pricesByOperation } : {}) })),
      },
      agentCredits: {
        configured: Boolean(agentMeter), creditUnitUsd: agentMeter?.config.creditUnitUsd ?? null,
        credentialHeader: agentMeter ? 'x-priorseal-agent-key' : null,
        accountStatusPath: agentMeter ? '/v1/agent-accounts/self' : null,
        usagePath: agentMeter ? '/v1/agent-accounts/self/usage' : null,
        products: verifiedAction ? [verifiedAction] : [],
        creditPacks: x402CreditPacks ? { checkoutProtocol: 'x402', requiresAgentCredential: true, packs: x402CreditPacks.packs.map(({ packId, credits, priceUsd, checkoutPath }) => ({ packId, credits, priceUsd, method: 'GET', checkoutPath })) } : { configured: false },
        routes: agentMeter?.routes.map(({ routeId, method, path, credits, priceUsd }) => ({ routeId, method, path, credits, priceUsd })) ?? [],
      },
    },
    executionProfiles: [...(transfer ? ['priorseal.intent.v1'] : []), ...(exactCall ? ['priorseal.execution-profile.exact-call.v1'] : []), ...(solanaTransaction ? ['priorseal.execution-profile.solana-transaction.v2'] : [])],
    chains,
    networks: solanaTransaction ? [SOLANA_MAINNET_CAIP2] : [],
    authorizers: [...(evmChains.length > 0 ? ['eip712'] : []), ...(contractSignatureConfigured && evmChains.some(id => rpcChainIds?.includes(id)) ? ['eip1271'] : []), ...(solanaTransaction ? ['solana-ed25519'] : [])],
    proofMode,
    policyHash: policy ? `0x${hashJson(policy)}` : `0x${'0'.repeat(64)}`,
    minConfirmations: policy?.minConfirmations ?? 0,
    maxToleratedReorgDepth: policy?.maxToleratedReorgDepth ?? null,
    finalityRequirement: policy?.finalityRequirement ?? 'CONFIRMATIONS',
    dependencies: { issuer: keyConfigured ? 'configured' : 'unavailable', timestamp: proofMode === 'issuer' ? 'not_required' : proofConfigured ? 'configured' : 'unavailable', rpc, storage },
    workflowReady: Boolean(keyConfigured && proofConfigured && rpc === 'configured' && storage === 'available' && chains.length > 0 && (transfer || exactCall || solanaTransaction)),
    chainReadiness: chains.map(chainId => ({ chainId, rpc: rpcChainIds === undefined ? 'unknown' : rpcChainIds.includes(chainId) ? 'configured' : 'unavailable' })),
    stageCoverage,
    workflowReadinessScope: 'Configuration only: service keys, storage, RPC and proof-mode configuration are checked, but external endpoint reachability is not probed. This does not prove a real integrator-submitted transaction has been matched end to end.',
    checkedAt: Math.floor(now / 1000),
    review: { path: '/v1/receipts/{receiptId}/evidence', format: 'priorseal.verification-bundle.v1', verification: 'Pin issuer-key trust independently and verify the portable bundle locally before relying on its claims.' },
  };
}

function policyAllowsChain(policy: CapabilityPolicy | null | undefined, chainId: number) {
  return policy?.allowedChainIds === undefined || policy.allowedChainIds.map(String).includes(String(chainId));
}

function stageCoverageForChain({ chainId, network, family, authorizers, observationProfile, reviewProfile, observationStatus, proofMode, proofConfigured, keyConfigured, storage }: {
  chainId: number; network: string; family: 'evm' | 'svm'; authorizers: string[]; observationProfile: string; reviewProfile: string;
  observationStatus: string; proofMode: string; proofConfigured: boolean; keyConfigured: boolean; storage: string;
}) {
  return {
    chainId, network, family,
    stages: {
      seal: { status: keyConfigured ? 'configured' : 'unavailable', authorizers, proofMode: proofConfigured ? proofMode : 'unavailable' },
      witness: { status: observationStatus, profile: observationProfile },
      match: { status: observationStatus, profile: 'authorization_execution_field_match.v1' },
      review: { status: keyConfigured && storage === 'available' ? 'configured' : 'unavailable', profile: reviewProfile },
    },
  };
}

function verifiedActionProduct(routes: AgentMeter['routes']) {
  const authorization = routes.find(candidate => candidate.routeId === 'authorization-acceptance');
  const observation = routes.find(candidate => candidate.routeId === 'execution-observation');
  if (!authorization || !observation || authorization.method !== 'POST' || authorization.path !== '/v1/authorizations' || observation.method !== 'POST' || observation.path !== '/v1/executions/observe') return null;
  const components = [authorization, observation];
  return {
    productId: 'verified_action',
    name: 'Verified Action',
    priceMechanism: 'AGENT_CREDITS',
    credits: components.reduce((sum, route) => sum + BigInt(route.credits), 0n).toString(),
    priceUsd: addUsd(authorization.priceUsd, observation.priceUsd),
    components: components.map(({ routeId, method, path, credits, priceUsd }) => ({ routeId, method, path, credits, priceUsd })),
    included: ['first_portable_evidence_bundle'],
    boundary: 'Discovery only. Each component remains an independently idempotent state transition; x402 is not accepted on these POST routes.',
  };
}

function addUsd(left: string, right: string) {
  const micros = (value: string) => {
    const [whole, fraction = ''] = value.split('.');
    return BigInt(whole!) * 1_000_000n + BigInt(fraction.padEnd(6, '0'));
  };
  const total = micros(left) + micros(right);
  const whole = (total / 1_000_000n).toString();
  const fraction = (total % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
}
