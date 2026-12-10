import { PriorSealError } from "../../../domain/errors.mjs";
import { observeEvm } from "./observer.mjs";
import type {
	EvmExecutionObservationRequest,
	ExecutionObservationAdapter,
	ExecutionObservationRequest,
} from "../../../domain/execution-adapter.mjs";
import type { createRpcClient } from "./rpc-client.mjs";

type EvmAdapterOptions = {
	rpcUrls: (chainId: number) => string[];
	rpcClient: ReturnType<typeof createRpcClient>;
};

function isEvmRequest(
	request: ExecutionObservationRequest,
): request is EvmExecutionObservationRequest {
	return request.kind === "evm-transaction";
}

/** Adapts the generic observation request to JSON-RPC transaction evidence. */
export function createEvmExecutionAdapter(
	options: EvmAdapterOptions,
): ExecutionObservationAdapter {
	return {
		id: "priorseal.evm-observation.v1",
		kinds: ["evm-transaction"],
		supports: isEvmRequest,
		async observe(request) {
			if (!isEvmRequest(request)) {
				throw new PriorSealError(
					"UNSUPPORTED_EXECUTION_ADAPTER",
					"EVM adapter received a non-EVM request",
				);
			}
			return observeEvm({
				chainId: request.chainId,
				workflow: request.workflow,
				txHash: request.txHash,
				confirmations: request.confirmations,
				finalityRequirement: request.finalityRequirement,
				maxToleratedReorgDepth: request.maxToleratedReorgDepth,
				rpcUrls: options.rpcUrls(request.chainId),
				rpcClient: options.rpcClient,
				signal: request.signal,
			});
		},
	};
}
