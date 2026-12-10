import { errorCode } from '../../../shared/error-code.mjs';
import { normalizeExecution } from '../../../domain/execution.mjs';
import { SUPPORTED_CHAINS, getRpcUrls } from './chains.mjs';
import { PriorSealError } from '../../../domain/errors.mjs';
import { createRpcClient } from './rpc-client.mjs';
import { keccak256 } from 'viem';
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const TRANSFER_SELECTORS = ['0xa9059cbb', '0x23b872dd'];
const BLOCK_HASH = /^0x[0-9a-fA-F]{64}$/;
const ABI_WORD = /^0x[0-9a-fA-F]{64}$/;
type RpcTransaction = { hash: string; nonce: string; from?: string | null; to?: string | null; input?: string; value?: string; gasPrice?: string; blockNumber?: string | null; blockHash?: string | null };
type RpcLog = { removed?: boolean; transactionHash?: string | null; blockHash?: string | null; blockNumber?: string | null; topics?: string[]; address?: string; data?: string; logIndex?: string };
type RpcReceipt = { transactionHash?: string | null; status: string; blockNumber: string; gasUsed: string; blockHash: string; logs?: RpcLog[]; effectiveGasPrice?: string };
type RpcBlock = { number?: string | null; hash?: string; timestamp: string };
const clean = (x: string | null | undefined) => x?.toLowerCase();
const address = (topic: unknown) => typeof topic === 'string' && /^0x[0-9a-fA-F]{64}$/.test(topic) ? `0x${topic.slice(-40)}`.toLowerCase() : null;
const hexBig = (x: unknown) => typeof x === 'string' && /^0x[0-9a-fA-F]+$/.test(x) ? BigInt(x).toString() : null;
const safeSource = (chainId: number | string, index: number) => `evm-json-rpc:eip155:${chainId}:configured-${index + 1}`;
const actionFor = (tx: RpcTransaction) => {
  const input = clean(tx.input ?? '0x') ?? '0x';
  return input === '0x' || input === '0x0' || TRANSFER_SELECTORS.some((selector) => input.startsWith(selector)) ? 'TRANSFER' : 'CONTRACT_CALL';
};
function isTransferLog(log: RpcLog): log is RpcLog & { topics: [string, string, string]; address: string; data: string; logIndex: string } {
  return clean(log.topics?.[0]) === TRANSFER_TOPIC && log.topics?.length === 3 && /^0x[0-9a-fA-F]{40}$/.test(log.address ?? '') && Boolean(address(log.topics[1])) && Boolean(address(log.topics[2])) && ABI_WORD.test(log.data ?? '') && hexBig(log.logIndex) !== null;
}
export async function observeEvm({ chainId, txHash, workflow = 'execution_observation', confirmations = 0, finalityRequirement = 'CONFIRMATIONS', maxToleratedReorgDepth = null, rpcUrls, timeoutMs = 10000, signal, rpcClient = createRpcClient({ timeoutMs }) }: {
  chainId: number | string;
  txHash: string;
  workflow?: 'execution_observation';
  confirmations?: number;
  finalityRequirement?: 'CONFIRMATIONS' | 'RPC_FINALIZED';
  maxToleratedReorgDepth?: number | null;
  rpcUrls?: string[] | null;
  timeoutMs?: number;
  signal?: AbortSignal;
  rpcClient?: ReturnType<typeof createRpcClient>;
}) {
  if (!Number.isSafeInteger(confirmations) || confirmations < 0 || confirmations > 10_000) throw new PriorSealError('INVALID_REQUEST', 'confirmations must be an integer between 0 and 10000');
  if (!['CONFIRMATIONS', 'RPC_FINALIZED'].includes(finalityRequirement)) throw new PriorSealError('INVALID_REQUEST', 'Unsupported finality requirement');
  if (maxToleratedReorgDepth != null && (!Number.isSafeInteger(maxToleratedReorgDepth) || maxToleratedReorgDepth < 0 || maxToleratedReorgDepth > 9_999)) throw new PriorSealError('INVALID_REQUEST', 'Invalid reorg tolerance depth');
  if (!(SUPPORTED_CHAINS as Record<number, { name: string; rpcEnv: string }>)[Number(chainId)]) return normalizeExecution({ chainId, txHash, status: 'UNSUPPORTED_CHAIN', executionDataAvailable: false, observationSource: 'evm-json-rpc' });
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) throw new PriorSealError('INVALID_TX_HASH', 'txHash must be a 32-byte hex hash');
  const urls = rpcUrls ?? getRpcUrls(chainId); if (!urls?.length) throw new PriorSealError('RPC_NOT_CONFIGURED', `Configure ${(SUPPORTED_CHAINS as Record<number, { name: string; rpcEnv: string }>)[Number(chainId)].rpcEnv}; PriorSeal will not guess an endpoint`);
  let lastError; let fallbackObservation; for (const [index, url] of urls.entries()) { try {
    const observationSource = safeSource(chainId, index);
    const call = <T = unknown,>(method: string, params: unknown[]) => rpcClient.call<T>(url, method, params, signal, { chain: `eip155:${chainId}`, operation: 'execution_observation', workflow, endpoint: String(index + 1) });
    const reportedChainId = await call<string>('eth_chainId', []); if (Number(BigInt(reportedChainId)) !== Number(chainId)) throw new PriorSealError('RPC_CHAIN_MISMATCH', 'RPC endpoint reported an unexpected chain ID');
    const tx = await call<RpcTransaction | null>('eth_getTransactionByHash', [txHash]);
    if (!tx) { fallbackObservation ??= normalizeExecution({ chainId, txHash, status: 'NOT_FOUND', executionDataAvailable: false, observationSource }); continue; }
    if (String(tx.hash).toLowerCase() !== txHash.toLowerCase()) throw new PriorSealError('RPC_INVALID_RESPONSE', 'Transaction hash does not match request');
    const transactionNonce = hexBig(tx.nonce);
    if (transactionNonce === null) throw new PriorSealError('RPC_INVALID_RESPONSE', 'RPC endpoint returned an invalid transaction nonce');
    const receipt = await call<RpcReceipt | null>('eth_getTransactionReceipt', [txHash]);
    if (!receipt) { fallbackObservation = normalizeExecution({ chainId, txHash, status: 'PENDING', action: actionFor(tx), nonce: transactionNonce, sender: tx.from, recipient: tx.to, target: tx.to, calldataHash: keccak256((tx.input ?? '0x') as `0x${string}`), nativeValue: hexBig(tx.value), executionDataAvailable: true, observationSource, finalityState: 'PENDING' }); continue; }
    if (receipt.transactionHash && String(receipt.transactionHash).toLowerCase() !== txHash.toLowerCase()) throw new PriorSealError('RPC_INVALID_RESPONSE', 'Receipt hash does not match request');
    const receiptStatus = String(receipt.status).toLowerCase();
    const receiptBlockNumber = hexBig(receipt.blockNumber);
    const gasUsed = hexBig(receipt.gasUsed);
    if (!['0x0', '0x1'].includes(receiptStatus)) throw new PriorSealError('RPC_INVALID_RESPONSE', 'RPC endpoint returned an invalid transaction status');
    if (receiptBlockNumber === null || gasUsed === null || !BLOCK_HASH.test(receipt.blockHash ?? '')) throw new PriorSealError('RPC_INVALID_RESPONSE', 'RPC endpoint returned invalid receipt block evidence');
    const [head, containingBlock] = await Promise.all([
      call<string>('eth_blockNumber', []),
      call<RpcBlock | null>('eth_getBlockByHash', [receipt.blockHash, false]),
    ]);
    const headNumber = hexBig(head);
    const containingBlockNumber = containingBlock?.number == null ? receiptBlockNumber : hexBig(containingBlock.number);
    const txBlockNumber = tx.blockNumber == null ? receiptBlockNumber : hexBig(tx.blockNumber);
    if (!containingBlock || clean(containingBlock.hash) !== clean(receipt.blockHash) || hexBig(containingBlock.timestamp) === null || containingBlockNumber !== receiptBlockNumber) throw new PriorSealError('RPC_INVALID_RESPONSE', 'RPC endpoint returned inconsistent block evidence');
    if (headNumber === null || BigInt(headNumber) < BigInt(receiptBlockNumber)) throw new PriorSealError('RPC_INVALID_RESPONSE', 'Receipt block is ahead of the reported chain head');
    if (BigInt(headNumber) > BigInt(Number.MAX_SAFE_INTEGER) || BigInt(receiptBlockNumber) > BigInt(Number.MAX_SAFE_INTEGER)) throw new PriorSealError('RPC_INVALID_RESPONSE', 'RPC block height exceeds the supported safe integer range');
    if ((tx.blockHash != null && clean(tx.blockHash) !== clean(receipt.blockHash)) || txBlockNumber !== receiptBlockNumber) throw new PriorSealError('RPC_INVALID_RESPONSE', 'Transaction and receipt block evidence do not match');
    const confirmationsSeen = Number(BigInt(headNumber) - BigInt(receiptBlockNumber) + 1n);
    const requiredConfirmations = Math.max(confirmations, (maxToleratedReorgDepth ?? -1) + 1);
    let finalizedBlock: { number: number; hash: string } | null = null;
    let observedHeadHash: string | null = null;
    let canonicalInclusion = true;
    if (finalityRequirement === 'RPC_FINALIZED') {
      const observedHead = await call<RpcBlock | null>('eth_getBlockByNumber', [`0x${BigInt(headNumber).toString(16)}`, false]);
      if (!observedHead || !BLOCK_HASH.test(observedHead.hash ?? '') || hexBig(observedHead.number) !== headNumber) throw new PriorSealError('RPC_INVALID_RESPONSE', 'RPC endpoint did not return the observed chain head');
      observedHeadHash = observedHead.hash!.toLowerCase();
      const canonical = await call<RpcBlock | null>('eth_getBlockByNumber', [`0x${BigInt(receiptBlockNumber).toString(16)}`, false]);
      if (!canonical || !BLOCK_HASH.test(canonical.hash ?? '') || hexBig(canonical.number) !== receiptBlockNumber) throw new PriorSealError('RPC_INVALID_RESPONSE', 'RPC endpoint did not return a canonical inclusion block');
      canonicalInclusion = clean(canonical.hash) === clean(receipt.blockHash);
      try {
        const finalized = await call<RpcBlock | null>('eth_getBlockByNumber', ['finalized', false]);
        if (finalized && BLOCK_HASH.test(finalized.hash ?? '') && hexBig(finalized.number) !== null && BigInt(finalized.number!) <= BigInt(headNumber)) {
          finalizedBlock = { number: Number(BigInt(finalized.number!)), hash: finalized.hash!.toLowerCase() };
        }
      } catch (error) {
        if (signal?.aborted) throw error;
        // An unsupported finalized tag cannot satisfy an explicit finality requirement.
      }
      if (finalizedBlock) {
        const canonicalFinalized = await call<RpcBlock | null>('eth_getBlockByNumber', [`0x${BigInt(finalizedBlock.number).toString(16)}`, false]);
        if (!canonicalFinalized || hexBig(canonicalFinalized.number) !== String(finalizedBlock.number) || clean(canonicalFinalized.hash) !== finalizedBlock.hash) throw new PriorSealError('RPC_INVALID_RESPONSE', 'RPC finalized block is not canonical at its height');
      }
      if (finalizedBlock && ((canonicalInclusion && finalizedBlock.number === Number(BigInt(receiptBlockNumber)) && finalizedBlock.hash !== clean(receipt.blockHash)) || finalizedBlock.number === Number(BigInt(headNumber)) && finalizedBlock.hash !== observedHeadHash)) throw new PriorSealError('RPC_INVALID_RESPONSE', 'RPC finalized block conflicts with the observed chain');
    }
    const logs = receipt.logs ?? [];
    if (!Array.isArray(logs)) throw new PriorSealError('RPC_INVALID_RESPONSE', 'RPC endpoint returned invalid receipt logs');
    const transfers: Array<{ asset: string; sender: string | null; recipient: string | null; amount: string | null; logIndex: number }> = [];
    for (const log of logs) {
      if (!log || typeof log !== 'object' || log.removed === true || (log.transactionHash != null && clean(log.transactionHash) !== clean(txHash)) || (log.blockHash != null && clean(log.blockHash) !== clean(receipt.blockHash)) || (log.blockNumber != null && hexBig(log.blockNumber) !== receiptBlockNumber)) throw new PriorSealError('RPC_INVALID_RESPONSE', 'RPC endpoint returned a log outside the receipt');
      if (isTransferLog(log)) transfers.push({ asset: log.address.toLowerCase(), sender: address(log.topics[1]), recipient: address(log.topics[2]), amount: hexBig(log.data), logIndex: Number(BigInt(log.logIndex)) });
    }
    const first = transfers[0];
    const gasPrice = receipt.effectiveGasPrice ?? tx.gasPrice;
    const depthReached = confirmationsSeen >= requiredConfirmations;
    const finalized = finalityRequirement === 'RPC_FINALIZED' && finalizedBlock !== null && finalizedBlock.number >= Number(BigInt(receiptBlockNumber));
    const finalityReached = depthReached && (finalityRequirement === 'CONFIRMATIONS' || finalized);
    const finalityState = !canonicalInclusion ? 'REORGED' : finalityReached ? finalityRequirement === 'RPC_FINALIZED' ? 'FINALIZED' : 'CONFIRMED' : 'INSUFFICIENT_FINALITY';
    const status = !canonicalInclusion ? 'REORGED' : !finalityReached ? 'PENDING' : receiptStatus === '0x0' ? 'REVERTED' : 'CONFIRMED';
    return normalizeExecution({
      chainId, txHash, status, executedAt: Number(BigInt(containingBlock.timestamp)), action: actionFor(tx),
      nonce: transactionNonce, sender: tx.from, recipient: first?.recipient ?? tx.to, target: tx.to,
      calldataHash: keccak256((tx.input ?? '0x') as `0x${string}`), asset: first ? `eip155:${chainId}/erc20:${first.asset}` : `eip155:${chainId}/native`,
      amount: first?.amount ?? hexBig(tx.value), transfers, nativeValue: hexBig(tx.value),
      gasUsed, fee: gasPrice ? (BigInt(gasPrice) * BigInt(gasUsed)).toString() : null,
      executionDataAvailable: true, observationSource, finalityState, confirmations: confirmationsSeen,
      blockNumber: Number(BigInt(receiptBlockNumber)), blockHash: receipt.blockHash,
      temporalEvidence: { schema: 'priorseal.temporal-evidence.v1', criterion: finalityRequirement, requiredConfirmations, maxToleratedReorgDepth, observedHeadNumber: Number(BigInt(headNumber)), observedHeadHash, finalizedBlock },
    });
  } catch (error) { lastError = error; } }
  if (fallbackObservation) return fallbackObservation;
  throw new PriorSealError(signal?.aborted ? 'REQUEST_ABORTED' : errorCode(lastError) === 'RPC_TIMEOUT' ? 'RPC_TIMEOUT' : 'RPC_FAILURE', 'All RPC endpoints failed');
}
