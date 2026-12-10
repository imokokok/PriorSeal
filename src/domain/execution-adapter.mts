/**
 * Typed, protocol-neutral boundary for observing an already user-submitted
 * execution.  The reference is common; the signed payload and finality rules
 * stay specific to EVM, Solana, or a venue.
 */
import type { ExecutionInput } from "./execution.mjs";
import type { SolanaTransactionMessage } from "./solana.mjs";

export const EXECUTION_ADAPTER_SCHEMA = "priorseal.execution-adapter.v1";

export type ExecutionReference =
	| { kind: "evm-transaction"; chainId: number; txHash: string }
	| { kind: "solana-signature"; chainRef: string; signature: string };

type ObservationRequestBase = {
	workflow?: "execution_observation";
	chainId: number;
	txHash: string;
	confirmations: number;
	finalityRequirement: "CONFIRMATIONS" | "RPC_FINALIZED";
	maxToleratedReorgDepth: number | null;
	signal?: AbortSignal;
};

export type EvmExecutionObservationRequest = ObservationRequestBase & {
	kind: "evm-transaction";
	reference: Extract<ExecutionReference, { kind: "evm-transaction" }>;
};

export type SolanaExecutionObservationRequest = ObservationRequestBase & {
	kind: "solana-signature";
	reference: Extract<ExecutionReference, { kind: "solana-signature" }>;
	solanaTransaction: SolanaTransactionMessage;
};

export type ExecutionObservationRequest =
	| EvmExecutionObservationRequest
	| SolanaExecutionObservationRequest
;

export interface ExecutionObservationAdapter {
	readonly id: string;
	readonly kinds: readonly ExecutionObservationRequest["kind"][];
	supports(request: ExecutionObservationRequest): boolean;
	observe(request: ExecutionObservationRequest): Promise<ExecutionInput>;
}
