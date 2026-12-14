import { errorCode } from '../../shared/error-code.mjs';
import { hashJson } from '../../domain/hashing.mjs';
import { randomUUID } from 'node:crypto';
import { createMerkleProof, merkleAppendNodes, merkleNodeKey, requiredMerkleNodes } from '../../domain/merkle-log.mjs';
import { assertReceiptIdentity } from './receipt-identity.mjs';
import { assertX402PaymentLedgerEvent, type X402PaymentLedgerEvent } from '../../domain/x402-payment-ledger.mjs';
import type { AgentCreditOperation, AgentMeterAccount, AgentUsageReservation, X402CreditPurchase } from '../../application/commerce/agent-meter.mjs';
import type { Pool, PoolClient } from 'pg';
import type { createMemoryStore } from './memory-store.mjs';
import type { ObservationJob, ObservationJobStatus } from '../../application/observations/observation-worker.mjs';
import { compactJobResult, persistedAcceptance, persistedAuthorization, persistedCount, persistedIntent, persistedJobError, persistedJobInput, persistedJobResult, persistedJson, persistedObservation, persistedPolicy, persistedReceipt, persistedStatus, persistedTimestamp, persistedWorkerObservation, restoreJobReceipt } from './persisted-records.mjs';

type MemoryStore = ReturnType<typeof createMemoryStore>;
type Intent = Parameters<MemoryStore['saveIntent']>[0];
type Observation = Parameters<MemoryStore['saveObservation']>[0];
type AuthorizationRecord = Parameters<MemoryStore['saveAuthorization']>[0];
type LogEntry = Awaited<ReturnType<MemoryStore['appendAuthorizationLog']>>;
type Receipt = Parameters<MemoryStore['saveReceipt']>[0] & { intentHash: string; execution: { txHash: string }; schema: string; issuer: string; keyId: string; outcome: string; signature?: string };
type PgJobRow = { job_id: string; idempotency_key: string; coalesce_key: string | null; input_json: unknown; state: string; attempts: number; next_attempt_at: string | Date; observation_json: unknown; result_json: unknown; error_json: unknown; created_at: string | Date; lease_token: string; lease_expires_at: string | Date };
type PgJobStatusRow = Pick<PgJobRow, 'job_id' | 'state' | 'attempts' | 'next_attempt_at'> & { authorization_id: unknown; tx_hash: unknown };
type PgAuthorizationRow = { authorization_json: unknown; acceptance_json: unknown; policy_json: unknown; timestamp_evidence_json: unknown; witness_evidence_json: unknown; status: string; bound_tx_hash: string | null; uses: number };
type PgAgentUsageRow = { usage_id: string; account_id: string; route_id: string; request_key: string; credits: string | number; reserved_at: string | Date; state: AgentUsageReservation['state'] };
type PgAgentMeterAccountRow = { account_id: string; credential_hash: string; provisioned_credits: string | number; remaining_credits: string | number; status: AgentMeterAccount['status'] };
type PgAgentCreditOperationRow = { operation_id: string; account_id: string; request_key: string; credits: string | number; reference: string | null; credited_at: string | Date };
type PgX402CreditPurchaseRow = { purchase_id: string; payment_ledger_id: string; account_id: string; pack_id: string; credits: string | number; price_usd: string; resource_url: string; authorized_at: string | Date; state: X402CreditPurchase['state']; settled_at: string | Date | null; settlement_network: string | null; settlement_transaction: string | null };
type MerkleAcceptance = Pick<AuthorizationRecord['acceptance'], 'sequence' | 'entryHash'>;
function agentAccountState(row: PgAgentMeterAccountRow) { return { accountId: row.account_id, provisionedCredits: String(row.provisioned_credits), remainingCredits: String(row.remaining_credits), status: row.status }; }
function creditOperationRecord(row: PgAgentCreditOperationRow): AgentCreditOperation { return { operationId: row.operation_id, accountId: row.account_id, requestKey: row.request_key, credits: String(row.credits), reference: row.reference, creditedAt: row.credited_at instanceof Date ? row.credited_at.getTime() : new Date(row.credited_at).getTime() }; }
function x402CreditPurchaseRecord(row: PgX402CreditPurchaseRow): X402CreditPurchase { return { purchaseId: row.purchase_id, paymentLedgerId: row.payment_ledger_id, accountId: row.account_id, packId: row.pack_id, credits: String(row.credits), priceUsd: row.price_usd, resourceUrl: row.resource_url, authorizedAt: row.authorized_at instanceof Date ? row.authorized_at.getTime() : new Date(row.authorized_at).getTime(), state: row.state, settledAt: row.settled_at == null ? null : row.settled_at instanceof Date ? row.settled_at.getTime() : new Date(row.settled_at).getTime(), settlementNetwork: row.settlement_network, settlementTransaction: row.settlement_transaction }; }

async function appendMerkleIndex(client: PoolClient, sequence: number, entryHash: string) {
  const siblings: { start: number; level: number }[] = [];
  let start = sequence;
  for (let level = 0; sequence % (2 ** (level + 1)) === 0; level++) {
    start -= 2 ** level;
    siblings.push({ start, level });
  }
  const hashes = new Map<string, string>();
  if (siblings.length) {
    const result = await client.query<{ start_sequence: number | string; level: number; node_hash: string }>('SELECT n.start_sequence,n.level,n.node_hash FROM authorization_log_merkle_nodes n JOIN unnest($1::bigint[],$2::integer[]) AS wanted(start_sequence,level) USING (start_sequence,level)', [siblings.map(node => node.start), siblings.map(node => node.level)]);
    for (const node of result.rows) hashes.set(merkleNodeKey(Number(node.start_sequence), Number(node.level)), node.node_hash);
  }
  const nodes = merkleAppendNodes(sequence, entryHash, (nodeStart, level) => hashes.get(merkleNodeKey(nodeStart, level)));
  // The log row and all immutable subtree nodes commit in the caller's transaction.
  await client.query('INSERT INTO authorization_log_merkle_nodes (start_sequence,level,node_hash) SELECT start_sequence,level,node_hash FROM unnest($1::bigint[],$2::integer[],$3::text[]) AS nodes(start_sequence,level,node_hash)', [nodes.map(node => node.start), nodes.map(node => node.level), nodes.map(node => node.hash)]);
}

// The adapter accepts an injected pg Pool, keeping PostgreSQL optional for the offline verifier.
export function createPostgresStore(pool: Pool) {
  if (!pool?.query) throw new TypeError('createPostgresStore requires a pg-compatible pool');
  const restoreJob = (row: PgJobRow) => restoreJobReceipt(rowToJob(row), async (receiptId) => (await pool.query<{ receipt_json: unknown }>('SELECT receipt_json FROM receipts WHERE receipt_id=$1', [receiptId])).rows[0]?.receipt_json);
  return {
    async appendX402PaymentLedgerEvent(value: X402PaymentLedgerEvent) {
      const event = assertX402PaymentLedgerEvent(value);
      const result = await pool.query<{ event_json: unknown }>('INSERT INTO x402_payment_ledger_events (event_id,ledger_id,payment_network,settlement_tx,event_type,occurred_at,resource_hash,event_json) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (event_id) DO NOTHING RETURNING event_json', [event.eventId, event.ledgerId, event.requirement?.network ?? event.refund!.network, event.settlement?.transaction ?? event.refund?.transaction ?? null, event.type, event.occurredAt, event.resource?.responseHash ?? null, event]);
      if (result.rows[0]) return assertX402PaymentLedgerEvent(persistedJson(result.rows[0].event_json, 'x402 payment ledger event'));
      const existing = await pool.query<{ event_json: unknown }>('SELECT event_json FROM x402_payment_ledger_events WHERE event_id=$1', [event.eventId]);
      if (!existing.rows[0]) throw new Error('x402 payment ledger event disappeared during insert');
      return assertX402PaymentLedgerEvent(persistedJson(existing.rows[0].event_json, 'x402 payment ledger event'));
    },
    async listX402PaymentLedgerEvents(ledgerId: string) {
      if (!/^xpl_[0-9a-f]{32}$/.test(ledgerId)) throw new TypeError('Invalid x402 payment ledger identifier');
      const result = await pool.query<{ event_json: unknown }>("SELECT event_json FROM x402_payment_ledger_events WHERE ledger_id=$1 ORDER BY occurred_at,CASE event_type WHEN 'PAYMENT_AUTHORIZED' THEN 0 WHEN 'REFUND_RECORDED' THEN 2 ELSE 1 END,event_id", [ledgerId]);
      return result.rows.map(row => assertX402PaymentLedgerEvent(persistedJson(row.event_json, 'x402 payment ledger event')));
    },
    async provisionAgentMeterAccount(input: AgentMeterAccount) {
      await pool.query(`INSERT INTO agent_meter_accounts (account_id,credential_hash,provisioned_credits,remaining_credits,status) VALUES ($1,$2,$3,$3,$4) ON CONFLICT(account_id) DO UPDATE SET remaining_credits=agent_meter_accounts.remaining_credits+GREATEST(0,EXCLUDED.provisioned_credits-agent_meter_accounts.provisioned_credits),provisioned_credits=GREATEST(agent_meter_accounts.provisioned_credits,EXCLUDED.provisioned_credits)`, [input.accountId, input.credentialHash, input.provisionedCredits, input.status]);
    },
    async createAgentMeterAccount(input: AgentMeterAccount) { const result = await pool.query<{ account_id: string }>('INSERT INTO agent_meter_accounts (account_id,credential_hash,provisioned_credits,remaining_credits,status) VALUES ($1,$2,$3,$3,$4) ON CONFLICT(account_id) DO NOTHING RETURNING account_id', [input.accountId, input.credentialHash, input.provisionedCredits, input.status]); return Boolean(result.rows[0]); },
    async findAgentMeterAccountByCredentialHash(credentialHash: string) { const result = await pool.query<PgAgentMeterAccountRow>('SELECT * FROM agent_meter_accounts WHERE credential_hash=$1', [credentialHash]); const row = result.rows[0]; return row ? { accountId: row.account_id, credentialHash: row.credential_hash, provisionedCredits: String(row.provisioned_credits), status: row.status } : null; },
    async getAgentMeterAccount(accountId: string) { const result = await pool.query<PgAgentMeterAccountRow>('SELECT * FROM agent_meter_accounts WHERE account_id=$1', [accountId]); const row = result.rows[0]; return row ? agentAccountState(row) : null; },
    async creditAgentMeterAccount(input: AgentCreditOperation) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const account = await client.query<PgAgentMeterAccountRow>('SELECT * FROM agent_meter_accounts WHERE account_id=$1 FOR UPDATE', [input.accountId]);
        if (!account.rows[0]) { await client.query('COMMIT'); return null; }
        const inserted = await client.query<PgAgentCreditOperationRow>('INSERT INTO agent_meter_credit_operations (operation_id,account_id,request_key,credits,reference,credited_at) VALUES ($1,$2,$3,$4,$5,to_timestamp($6 / 1000.0)) ON CONFLICT(account_id,request_key) DO NOTHING RETURNING *', [input.operationId, input.accountId, input.requestKey, input.credits, input.reference, input.creditedAt]);
        if (!inserted.rows[0]) {
          const existing = await client.query<PgAgentCreditOperationRow>('SELECT * FROM agent_meter_credit_operations WHERE account_id=$1 AND request_key=$2', [input.accountId, input.requestKey]);
          const operation = existing.rows[0];
          if (!operation || String(operation.credits) !== input.credits || operation.reference !== input.reference) { const error = Object.assign(new Error('Agent credit idempotency key was reused for a different operation'), { code: 'IDEMPOTENCY_CONFLICT' }); throw error; }
          await client.query('COMMIT'); return { replay: true, operation: creditOperationRecord(operation), account: agentAccountState(account.rows[0]) };
        }
        const credited = await client.query<PgAgentMeterAccountRow>('UPDATE agent_meter_accounts SET provisioned_credits=provisioned_credits+$2,remaining_credits=remaining_credits+$2 WHERE account_id=$1 RETURNING *', [input.accountId, input.credits]);
        await client.query('COMMIT'); return { replay: false, operation: creditOperationRecord(inserted.rows[0]), account: agentAccountState(credited.rows[0]) };
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    },
    async authorizeX402CreditPurchase(input: X402CreditPurchase) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const account = await client.query<PgAgentMeterAccountRow>('SELECT * FROM agent_meter_accounts WHERE account_id=$1 FOR UPDATE', [input.accountId]);
        if (!account.rows[0]) throw commercialError('AGENT_ACCOUNT_NOT_FOUND', 'Agent service account was not found');
        const inserted = await client.query<PgX402CreditPurchaseRow>(`INSERT INTO x402_credit_purchases (purchase_id,payment_ledger_id,account_id,pack_id,credits,price_usd,resource_url,authorized_at,state) VALUES ($1,$2,$3,$4,$5,$6,$7,to_timestamp($8 / 1000.0),'AUTHORIZED') ON CONFLICT DO NOTHING RETURNING *`, [input.purchaseId, input.paymentLedgerId, input.accountId, input.packId, input.credits, input.priceUsd, input.resourceUrl, input.authorizedAt]);
        if (inserted.rows[0]) { await client.query('COMMIT'); return x402CreditPurchaseRecord(inserted.rows[0]); }
        const existing = await client.query<PgX402CreditPurchaseRow>('SELECT * FROM x402_credit_purchases WHERE purchase_id=$1 OR payment_ledger_id=$2 FOR UPDATE', [input.purchaseId, input.paymentLedgerId]);
        if (!existing.rows[0]) throw new Error('x402 credit purchase disappeared during insert');
        const result = x402CreditPurchaseRecord(existing.rows[0]);
        assertSameX402CreditPurchase(result, input);
        await client.query('COMMIT');
        return result;
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    },
    async settleX402CreditPurchase({ purchaseId, settledAt, settlementNetwork, settlementTransaction }: { purchaseId: string; settledAt: number; settlementNetwork: string; settlementTransaction: string }) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const found = await client.query<PgX402CreditPurchaseRow>('SELECT * FROM x402_credit_purchases WHERE purchase_id=$1 FOR UPDATE', [purchaseId]);
        if (!found.rows[0]) { await client.query('COMMIT'); return null; }
        const purchase = x402CreditPurchaseRecord(found.rows[0]);
        const account = await client.query<PgAgentMeterAccountRow>("SELECT * FROM agent_meter_accounts WHERE account_id=$1 AND status='active' FOR UPDATE", [purchase.accountId]);
        if (!account.rows[0]) { await client.query('COMMIT'); return null; }
        if (purchase.state === 'CREDITED') { await client.query('COMMIT'); return { purchase, account: agentAccountState(account.rows[0]) }; }
        const requestKey = `x402-pack-${purchase.purchaseId}`;
        const reference = `x402-credit-pack:${purchase.packId}:${purchase.paymentLedgerId}`;
        const operationId = `aco_${hashJson({ accountId: purchase.accountId, requestKey }).slice(0, 32)}`;
        const inserted = await client.query<PgAgentCreditOperationRow>('INSERT INTO agent_meter_credit_operations (operation_id,account_id,request_key,credits,reference,credited_at) VALUES ($1,$2,$3,$4,$5,to_timestamp($6 / 1000.0)) ON CONFLICT(account_id,request_key) DO NOTHING RETURNING *', [operationId, purchase.accountId, requestKey, purchase.credits, reference, settledAt]);
        if (!inserted.rows[0]) {
          const existing = await client.query<PgAgentCreditOperationRow>('SELECT * FROM agent_meter_credit_operations WHERE account_id=$1 AND request_key=$2 FOR UPDATE', [purchase.accountId, requestKey]);
          if (!existing.rows[0] || String(existing.rows[0].credits) !== purchase.credits || existing.rows[0].reference !== reference) throw commercialError('IDEMPOTENCY_CONFLICT', 'x402 credit purchase conflicts with an existing credit operation');
        } else {
          await client.query('UPDATE agent_meter_accounts SET provisioned_credits=provisioned_credits+$2,remaining_credits=remaining_credits+$2 WHERE account_id=$1', [purchase.accountId, purchase.credits]);
        }
        const saved = await client.query<PgX402CreditPurchaseRow>("UPDATE x402_credit_purchases SET state='CREDITED',settled_at=to_timestamp($2 / 1000.0),settlement_network=$3,settlement_transaction=$4 WHERE purchase_id=$1 RETURNING *", [purchaseId, settledAt, settlementNetwork, settlementTransaction]);
        const updatedAccount = await client.query<PgAgentMeterAccountRow>('SELECT * FROM agent_meter_accounts WHERE account_id=$1', [purchase.accountId]);
        await client.query('COMMIT');
        return { purchase: x402CreditPurchaseRecord(saved.rows[0]), account: agentAccountState(updatedAccount.rows[0]) };
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    },
    async getX402CreditPurchase(purchaseId: string) { const result = await pool.query<PgX402CreditPurchaseRow>('SELECT * FROM x402_credit_purchases WHERE purchase_id=$1', [purchaseId]); return result.rows[0] ? x402CreditPurchaseRecord(result.rows[0]) : null; },
    async revokeAgentMeterAccount(accountId: string) { const result = await pool.query<PgAgentMeterAccountRow>("UPDATE agent_meter_accounts SET status='revoked' WHERE account_id=$1 RETURNING *", [accountId]); const row = result.rows[0]; return row ? agentAccountState(row) : null; },
    async listAgentMeterUsage(accountId: string, limit: number) { const result = await pool.query<PgAgentUsageRow>('SELECT * FROM agent_meter_usage WHERE account_id=$1 ORDER BY reserved_at DESC,usage_id DESC LIMIT $2', [accountId, limit]); return result.rows.map(rowToAgentUsage); },
    async reserveAgentUsage(input: Omit<AgentUsageReservation, 'usageId' | 'state'>) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const existing = await client.query<PgAgentUsageRow>('SELECT * FROM agent_meter_usage WHERE account_id=$1 AND request_key=$2 FOR UPDATE', [input.accountId, input.requestKey]);
        if (existing.rows[0]) {
          const row = existing.rows[0];
          if (row.route_id !== input.routeId || String(row.credits) !== input.credits) { const error: Error & { code?: string } = new Error('Agent request key was reused for a different metered route'); error.code = 'IDEMPOTENCY_CONFLICT'; throw error; }
          await client.query('COMMIT'); return { kind: 'replayed' as const, reservation: rowToAgentUsage(row) };
        }
        const debited = await client.query("UPDATE agent_meter_accounts SET remaining_credits=remaining_credits-$2 WHERE account_id=$1 AND status='active' AND remaining_credits >= $2 RETURNING account_id", [input.accountId, input.credits]);
        if (!debited.rows[0]) { await client.query('COMMIT'); return { kind: 'insufficient' as const }; }
        const usageId = `amu_${hashJson({ accountId: input.accountId, requestKey: input.requestKey }).slice(0, 32)}`;
        const saved = await client.query<PgAgentUsageRow>("INSERT INTO agent_meter_usage (usage_id,account_id,route_id,request_key,credits,reserved_at,state) VALUES ($1,$2,$3,$4,$5,to_timestamp($6 / 1000.0),'RESERVED') RETURNING *", [usageId, input.accountId, input.routeId, input.requestKey, input.credits, input.reservedAt]);
        await client.query('COMMIT'); return { kind: 'reserved' as const, reservation: rowToAgentUsage(saved.rows[0]) };
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    },
    async settleAgentUsage(usageId: string, outcome: 'CONSUMED' | 'RELEASED') {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const found = await client.query<PgAgentUsageRow>('SELECT * FROM agent_meter_usage WHERE usage_id=$1 FOR UPDATE', [usageId]);
        const usage = found.rows[0];
        if (!usage) { await client.query('COMMIT'); return null; }
        if (usage.state === 'RESERVED') {
          if (outcome === 'RELEASED') await client.query('UPDATE agent_meter_accounts SET remaining_credits=remaining_credits+$2 WHERE account_id=$1', [usage.account_id, usage.credits]);
          const settled = await client.query<PgAgentUsageRow>('UPDATE agent_meter_usage SET state=$2 WHERE usage_id=$1 RETURNING *', [usageId, outcome]);
          await client.query('COMMIT'); return rowToAgentUsage(settled.rows[0]);
        }
        await client.query('COMMIT'); return rowToAgentUsage(usage);
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    },
    async saveIntent(intent: Intent) {
      const result = await pool.query(`INSERT INTO intents (intent_id,intent_hash,schema_version,chain_id,action,sender,recipient,asset,amount,nonce,valid_until,constraints_json,intent_json) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (intent_id) DO UPDATE SET intent_id=EXCLUDED.intent_id WHERE intents.intent_hash=EXCLUDED.intent_hash RETURNING intent_json`, [intent.intentId, intent.intentHash, intent.schema, intent.chainId, intent.action, intent.sender, intent.recipient, intent.asset, intent.amount, intent.nonce, intent.validUntil, intent.constraints ?? null, intent]);
      if (result.rows[0]) return persistedIntent(result.rows[0].intent_json);
      const error: Error & { code?: string } = new Error('DUPLICATE_INTENT');
      error.code = 'DUPLICATE_INTENT';
      throw error;
    },
    async getIntent(intentId: string) { const result = await pool.query<{ intent_json: unknown }>('SELECT intent_json FROM intents WHERE intent_id = $1 LIMIT 1', [intentId]); return result.rows[0] ? persistedIntent(result.rows[0].intent_json) : undefined; },
    async saveObservation(observation: Observation) { const result = await pool.query<{ observation_json: unknown }>(`INSERT INTO execution_observations (intent_hash,chain_id,tx_hash,status,block_number,observed_at,finality_state,observation_json,observation_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (chain_id,tx_hash,observation_hash) DO NOTHING RETURNING observation_json`, [observation.intentHash ?? null, observation.chainId, observation.txHash, observation.status, observation.blockNumber, observation.observedAt, observation.finalityState, observation, hashJson(observation)]); return result.rows[0] ? persistedObservation(result.rows[0].observation_json) : observation; },
    async getObservation(chainId: number | string | undefined, txHash: string) { const result = await pool.query<{ observation_json: unknown }>('SELECT observation_json FROM execution_observations WHERE chain_id = $1 AND tx_hash = $2 ORDER BY id DESC LIMIT 1', [chainId, txHash]); return result.rows[0] ? persistedObservation(result.rows[0].observation_json) : undefined; },
    async appendAuthorizationLog({ authorizationHash, acceptedAt }: { authorizationHash: string; acceptedAt: number }) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT pg_advisory_xact_lock(hashtext('priorseal:authorization-log'))");
        const existing = await client.query('SELECT sequence,authorization_hash,accepted_at,previous_entry_hash,entry_hash FROM authorization_log WHERE authorization_hash=$1', [authorizationHash]);
        if (existing.rows[0]) { await client.query('COMMIT'); const row = existing.rows[0]; return { sequence: Number(row.sequence), authorizationHash: row.authorization_hash, acceptedAt: Number(row.accepted_at), previousEntryHash: row.previous_entry_hash, entryHash: row.entry_hash }; }
        const previous = await client.query('SELECT sequence,entry_hash FROM authorization_log ORDER BY sequence DESC LIMIT 1');
        const sequence = Number(previous.rows[0]?.sequence ?? 0) + 1;
        const previousEntryHash = previous.rows[0]?.entry_hash ?? null;
        const entryHash = hashJson({ sequence, authorizationHash, acceptedAt, previousEntryHash });
        await client.query('INSERT INTO authorization_log (sequence,authorization_hash,accepted_at,previous_entry_hash,entry_hash) VALUES ($1,$2,$3,$4,$5)', [sequence, authorizationHash, acceptedAt, previousEntryHash, entryHash]);
        await appendMerkleIndex(client, sequence, entryHash);
        await client.query('COMMIT');
        return { sequence, authorizationHash, acceptedAt, previousEntryHash, entryHash };
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    },
    async listAuthorizationLog() { const result = await pool.query('SELECT sequence,authorization_hash,accepted_at,previous_entry_hash,entry_hash FROM authorization_log ORDER BY sequence'); return result.rows.map((row) => ({ sequence: Number(row.sequence), authorizationHash: row.authorization_hash, acceptedAt: Number(row.accepted_at), previousEntryHash: row.previous_entry_hash, entryHash: row.entry_hash })); },
    async getAuthorizationMerkleSnapshot(acceptance: MerkleAcceptance, size: number | null = null) {
      const accepted = await pool.query('SELECT entry_hash FROM authorization_log WHERE sequence=$1', [acceptance.sequence]);
      if (accepted.rows[0]?.entry_hash !== acceptance.entryHash) throw new TypeError('Authorization acceptance does not match the local log');
      const head = await pool.query(size == null ? 'SELECT sequence,entry_hash FROM authorization_log ORDER BY sequence DESC LIMIT 1' : 'SELECT sequence,entry_hash FROM authorization_log WHERE sequence=$1', size == null ? [] : [size]);
      const row = head.rows[0];
      if (!row || Number(row.sequence) < acceptance.sequence) throw new TypeError('Authorization is not present in the Merkle checkpoint');
      const checkpointSize = Number(row.sequence);
      const required = requiredMerkleNodes(acceptance.sequence, checkpointSize);
      const nodes = new Map<string, string>();
      if (required.length) {
        const hashes = await pool.query('SELECT n.start_sequence,n.level,n.node_hash FROM authorization_log_merkle_nodes n JOIN unnest($1::bigint[],$2::integer[]) AS wanted(start_sequence,level) USING (start_sequence,level)', [required.map(node => node.start), required.map(node => node.level)]);
        for (const node of hashes.rows) nodes.set(merkleNodeKey(Number(node.start_sequence), Number(node.level)), node.node_hash);
      }
      const { root, path } = createMerkleProof(acceptance.entryHash, acceptance.sequence, checkpointSize, nodes);
      return { size: checkpointSize, headEntryHash: row.entry_hash, merkleRoot: root, proof: path };
    },
    async saveAcceptedAuthorization({ authorization, acceptedAt, createRecord }: { authorization: AuthorizationRecord['authorization']; acceptedAt: number; createRecord: (log: LogEntry) => AuthorizationRecord }) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT pg_advisory_xact_lock(hashtext('priorseal:authorization-log'))");
        const existingAuthorization = await client.query('SELECT * FROM authorizations WHERE authorization_id=$1', [authorization.authorizationId]);
        if (existingAuthorization.rows[0]) { await client.query('COMMIT'); return rowToAuthorization(existingAuthorization.rows[0]); }
        const existingNonce = await client.query('SELECT authorization_id FROM authorizations WHERE authorization_nonce=$1', [authorization.authorizationNonce]);
        if (existingNonce.rows[0]) { const error: Error & { code?: string } = new Error('Authorization nonce has already been used'); error.code = 'AUTHORIZATION_NONCE_REUSED'; throw error; }
        const intentResult = await client.query(`INSERT INTO intents (intent_id,intent_hash,schema_version,chain_id,action,sender,recipient,asset,amount,nonce,valid_until,constraints_json,intent_json) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (intent_id) DO UPDATE SET intent_id=EXCLUDED.intent_id WHERE intents.intent_hash=EXCLUDED.intent_hash RETURNING intent_json`, [authorization.intent.intentId, authorization.intentHash, authorization.intent.schema, authorization.intent.chainId, authorization.intent.action, authorization.intent.sender, authorization.intent.recipient, authorization.intent.asset, authorization.intent.amount, authorization.intent.nonce, authorization.intent.validUntil, authorization.intent.constraints ?? null, authorization.intent]);
        if (!intentResult.rows[0]) { const error: Error & { code?: string } = new Error('DUPLICATE_INTENT'); error.code = 'DUPLICATE_INTENT'; throw error; }
        const authorizationHash = hashJson(authorization);
        const existingLog = await client.query('SELECT sequence,authorization_hash,accepted_at,previous_entry_hash,entry_hash FROM authorization_log WHERE authorization_hash=$1', [authorizationHash]);
        let log;
        if (existingLog.rows[0]) {
          const row = existingLog.rows[0]; log = { sequence: Number(row.sequence), authorizationHash: row.authorization_hash, acceptedAt: Number(row.accepted_at), previousEntryHash: row.previous_entry_hash, entryHash: row.entry_hash };
        } else {
          const previous = await client.query('SELECT sequence,entry_hash FROM authorization_log ORDER BY sequence DESC LIMIT 1');
          const sequence = Number(previous.rows[0]?.sequence ?? 0) + 1; const previousEntryHash = previous.rows[0]?.entry_hash ?? null; const entryHash = hashJson({ sequence, authorizationHash, acceptedAt, previousEntryHash });
          await client.query('INSERT INTO authorization_log (sequence,authorization_hash,accepted_at,previous_entry_hash,entry_hash) VALUES ($1,$2,$3,$4,$5)', [sequence, authorizationHash, acceptedAt, previousEntryHash, entryHash]);
          await appendMerkleIndex(client, sequence, entryHash);
          log = { sequence, authorizationHash, acceptedAt, previousEntryHash, entryHash };
        }
        const record = createRecord(log); const value = record.authorization;
        const result = await client.query(`INSERT INTO authorizations (authorization_id,authorization_hash,intent_hash,principal_id,principal_account,authorizer_address,authorizer_type,executor_address,authorization_nonce,expires_at,max_uses,uses,status,bound_tx_hash,authorization_json,acceptance_json,policy_json,witness_evidence_json,timestamp_evidence_json) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING *`, [value.authorizationId, hashJson(value), value.intentHash, value.principal.id, value.principal.account, value.authorizer.address, value.authorizer.type, value.delegate.executor, value.authorizationNonce, value.expiresAt, Number(value.maxUses), record.uses, record.status, record.boundTxHash, value, record.acceptance, record.policyEvidence ?? record.policy, record.witnessEvidence ?? null, record.timestampEvidence ?? null]);
        await client.query('COMMIT'); return rowToAuthorization(result.rows[0]);
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    },
    async saveAuthorization(record: AuthorizationRecord) {
      const value = record.authorization;
      let result: { rows: PgAuthorizationRow[] };
      try { result = await pool.query(`INSERT INTO authorizations (authorization_id,authorization_hash,intent_hash,principal_id,principal_account,authorizer_address,authorizer_type,executor_address,authorization_nonce,expires_at,max_uses,uses,status,bound_tx_hash,authorization_json,acceptance_json,policy_json,witness_evidence_json,timestamp_evidence_json) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) ON CONFLICT (authorization_id) DO NOTHING RETURNING *`, [value.authorizationId, hashJson(value), value.intentHash, value.principal.id, value.principal.account, value.authorizer.address, value.authorizer.type, value.delegate.executor, value.authorizationNonce, value.expiresAt, Number(value.maxUses), record.uses, record.status, record.boundTxHash, value, record.acceptance, record.policyEvidence ?? record.policy, record.witnessEvidence ?? null, record.timestampEvidence ?? null]); }
      catch (error) { throw error; }
      if (result.rows[0]) return rowToAuthorization(result.rows[0]);
      return this.getAuthorization(value.authorizationId);
    },
    async getAuthorization(id: string) { const result = await pool.query<PgAuthorizationRow>('SELECT * FROM authorizations WHERE authorization_id=$1', [id]); return result.rows[0] && rowToAuthorization(result.rows[0]); },
    async claimAuthorization(id: string, txHash: string) {
      const result = await this.bindAuthorization(id, txHash);
      return result.ok && result.replay ? { ok: false as const, code: 'AUTHORIZATION_ALREADY_USED' } : result;
    },
    async bindAuthorization(id: string, txHash: string) {
      const authorization = await this.getAuthorization(id);
      if (!authorization) return { ok: false as const, code: 'AUTHORIZATION_NOT_FOUND' };
      const executionKey = persistenceExecutionKey(authorization.authorization, txHash);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const inserted = await client.query(`INSERT INTO execution_bindings (execution_key,authorization_id,chain_id,tx_hash) SELECT $1,authorization_id,$3,$4 FROM authorizations WHERE authorization_id=$2 AND (bound_tx_hash IS NULL OR bound_tx_hash=$4) ON CONFLICT (execution_key) DO NOTHING RETURNING execution_key`, [executionKey, id, String(authorization.authorization.intent.chainId), txHash]);
        if (!inserted.rows[0]) {
          const existing = await client.query<{ authorization_id: string }>('SELECT authorization_id FROM execution_bindings WHERE execution_key=$1 FOR UPDATE', [executionKey]);
          if (existing.rows[0]?.authorization_id !== id && existing.rows[0]) {
            await client.query('INSERT INTO execution_binding_conflicts (execution_key,winner_authorization_id,claimant_authorization_id) VALUES ($1,$2,$3) ON CONFLICT (execution_key,claimant_authorization_id) DO NOTHING', [executionKey, existing.rows[0].authorization_id, id]);
            await client.query('COMMIT');
            return { ok: false as const, code: 'EXECUTION_ALREADY_BOUND', winnerAuthorizationId: existing.rows[0].authorization_id };
          }
          if (existing.rows[0]?.authorization_id === id) { await client.query('COMMIT'); return { ok: true as const, replay: true, record: authorization }; }
          const current = await client.query('SELECT authorization_id FROM authorizations WHERE authorization_id=$1', [id]);
          await client.query('ROLLBACK');
          return { ok: false as const, code: current.rows[0] ? 'AUTHORIZATION_ALREADY_USED' : 'AUTHORIZATION_NOT_FOUND' };
        }
        const bound = await client.query<PgAuthorizationRow>(`UPDATE authorizations SET bound_tx_hash=COALESCE(bound_tx_hash,$2),uses=CASE WHEN bound_tx_hash IS NULL THEN 1 ELSE uses END,status='BOUND' WHERE authorization_id=$1 AND (bound_tx_hash IS NULL OR bound_tx_hash=$2) RETURNING *`, [id, txHash]);
        if (!bound.rows[0]) {
          const current = await client.query('SELECT authorization_id FROM authorizations WHERE authorization_id=$1', [id]);
          await client.query('ROLLBACK');
          return { ok: false as const, code: current.rows[0] ? 'AUTHORIZATION_ALREADY_USED' : 'AUTHORIZATION_NOT_FOUND' };
        }
        await client.query('COMMIT');
        return { ok: true as const, replay: false, record: rowToAuthorization(bound.rows[0]) };
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    },
    async saveObservationReceipt({ authorizationId, claimAuthorization, executionKey, observation, receipt }: { authorizationId?: string; claimAuthorization: boolean; executionKey?: string; observation: Observation; receipt: Receipt | null }) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        let firstClaim = false;
        const bindingKey = claimAuthorization ? executionKey ?? `evm:${String(observation.chainId)}:${observation.txHash.toLowerCase()}` : undefined;
        if (claimAuthorization && bindingKey && authorizationId) {
          const inserted = await client.query<{ execution_key: string }>(`INSERT INTO execution_bindings (execution_key,authorization_id,chain_id,tx_hash) SELECT $1,authorization_id,$3,$4 FROM authorizations WHERE authorization_id=$2 AND (bound_tx_hash IS NULL OR bound_tx_hash=$4) ON CONFLICT (execution_key) DO NOTHING RETURNING execution_key`, [bindingKey, authorizationId, String(observation.chainId), observation.txHash]);
          firstClaim = Boolean(inserted.rows[0]);
          if (!firstClaim) {
            const existing = await client.query<{ authorization_id: string; observation_hash: string | null; receipt_id: string | null }>('SELECT authorization_id,observation_hash,receipt_id FROM execution_bindings WHERE execution_key=$1 FOR UPDATE', [bindingKey]);
            const binding = existing.rows[0];
            if (binding && binding.authorization_id !== authorizationId) {
              await client.query('INSERT INTO execution_binding_conflicts (execution_key,winner_authorization_id,claimant_authorization_id) VALUES ($1,$2,$3) ON CONFLICT (execution_key,claimant_authorization_id) DO NOTHING', [bindingKey, binding.authorization_id, authorizationId]);
              await client.query('COMMIT');
              return { ok: false as const, code: 'EXECUTION_ALREADY_BOUND', winnerAuthorizationId: binding.authorization_id };
            }
            if (binding?.authorization_id === authorizationId) {
              const originalObservation = binding.observation_hash
                ? await client.query<{ observation_json: unknown }>('SELECT observation_json FROM execution_observations WHERE chain_id=$1 AND tx_hash=$2 AND observation_hash=$3 ORDER BY id DESC LIMIT 1', [observation.chainId, observation.txHash, binding.observation_hash])
                : await client.query<{ observation_json: unknown }>('SELECT observation_json FROM execution_observations WHERE chain_id=$1 AND tx_hash=$2 ORDER BY id DESC LIMIT 1', [observation.chainId, observation.txHash]);
              const originalReceipt = binding.receipt_id
                ? await client.query<{ receipt_json: unknown }>('SELECT receipt_json FROM receipts WHERE receipt_id=$1', [binding.receipt_id])
                : await client.query<{ receipt_json: unknown }>(`SELECT receipt_json FROM receipts WHERE tx_hash=$1 AND receipt_json->'authorizationEvidence'->'authorization'->>'authorizationId'=$2 ORDER BY created_at ASC LIMIT 1`, [observation.txHash, authorizationId]);
              await client.query('COMMIT');
              return { ok: true as const, replay: true, observation: originalObservation.rows[0] ? persistedJson(originalObservation.rows[0].observation_json, 'execution observation') as Observation : undefined, receipt: originalReceipt.rows[0] ? persistedReceipt(originalReceipt.rows[0].receipt_json) as Receipt : null };
            }
            const authorization = await client.query('SELECT authorization_id FROM authorizations WHERE authorization_id=$1', [authorizationId]);
            await client.query('ROLLBACK');
            return { ok: false as const, code: authorization.rows[0] ? 'AUTHORIZATION_ALREADY_USED' : 'AUTHORIZATION_NOT_FOUND' };
          }
        }
        if (receipt) {
          const existingReceipt = await client.query('SELECT receipt_json FROM receipts WHERE receipt_id=$1', [receipt.receiptId]);
          assertReceiptIdentity(existingReceipt.rows[0] ? persistedReceipt(existingReceipt.rows[0].receipt_json) : null, receipt);
        }
        if (claimAuthorization) {
          const bound = await client.query(`UPDATE authorizations SET bound_tx_hash=COALESCE(bound_tx_hash,$2),uses=CASE WHEN bound_tx_hash IS NULL THEN 1 ELSE uses END,status='BOUND' WHERE authorization_id=$1 AND (bound_tx_hash IS NULL OR bound_tx_hash=$2) RETURNING *`, [authorizationId, observation.txHash]);
          if (!bound.rows[0]) {
            const existing = await client.query('SELECT authorization_id FROM authorizations WHERE authorization_id=$1', [authorizationId]);
            const error: Error & { code?: string } = new Error(existing.rows[0] ? 'Authorization has already been bound to another transaction' : 'Authorization not found'); error.code = existing.rows[0] ? 'AUTHORIZATION_ALREADY_USED' : 'AUTHORIZATION_NOT_FOUND'; throw error;
          }
        }
        await client.query(`INSERT INTO execution_observations (intent_hash,chain_id,tx_hash,status,block_number,observed_at,finality_state,observation_json,observation_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (chain_id,tx_hash,observation_hash) DO NOTHING`, [observation.intentHash ?? null, observation.chainId, observation.txHash, observation.status, observation.blockNumber, observation.observedAt, observation.finalityState, observation, hashJson(observation)]);
        if (receipt) {
          const insertedReceipt = await client.query('INSERT INTO receipts (receipt_id,intent_hash,tx_hash,schema,issuer,key_id,outcome,receipt_json,signature) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (receipt_id) DO NOTHING RETURNING receipt_json', [receipt.receiptId, receipt.intentHash, receipt.execution.txHash, receipt.schema, receipt.issuer, receipt.keyId, receipt.outcome, receipt, receipt.signature ?? null]);
          if (!insertedReceipt.rows[0]) {
            const existingReceipt = await client.query('SELECT receipt_json FROM receipts WHERE receipt_id=$1', [receipt.receiptId]);
            assertReceiptIdentity(existingReceipt.rows[0] ? persistedReceipt(existingReceipt.rows[0].receipt_json) : null, receipt);
          }
        }
        if (firstClaim && bindingKey) await client.query('UPDATE execution_bindings SET observation_hash=$2,receipt_id=$3 WHERE execution_key=$1', [bindingKey, hashJson(observation), receipt?.receiptId ?? null]);
        await client.query('COMMIT'); return { ok: true, replay: false };
      } catch (error) { await client.query('ROLLBACK'); if (errorCode(error) === 'AUTHORIZATION_ALREADY_USED' || errorCode(error) === 'AUTHORIZATION_NOT_FOUND') return { ok: false, code: errorCode(error) }; throw error; } finally { client.release(); }
    },
    async saveReceipt(receipt: Receipt) { const result = await pool.query<{ receipt_json: unknown }>('INSERT INTO receipts (receipt_id,intent_hash,tx_hash,schema,issuer,key_id,outcome,receipt_json,signature) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (receipt_id) DO NOTHING RETURNING receipt_json', [receipt.receiptId, receipt.intentHash, receipt.execution.txHash, receipt.schema, receipt.issuer, receipt.keyId, receipt.outcome, receipt, receipt.signature ?? null]); if (result.rows[0]) return persistedReceipt(result.rows[0].receipt_json); const existing = await pool.query<{ receipt_json: unknown }>('SELECT receipt_json FROM receipts WHERE receipt_id = $1', [receipt.receiptId]); const stored = existing.rows[0] ? persistedReceipt(existing.rows[0].receipt_json) : undefined; assertReceiptIdentity(stored, receipt); return stored; },
    async getReceipt(receiptId: string) { const result = await pool.query<{ receipt_json: unknown }>('SELECT receipt_json FROM receipts WHERE receipt_id = $1', [receiptId]); return result.rows[0] ? persistedReceipt(result.rows[0].receipt_json) : undefined; },
    async getIdempotency<Response>(scope: string, key: string) { const result = await pool.query<{ request_hash: string; response_json: unknown; expires_at: Date | string }>('SELECT request_hash,response_json,expires_at FROM idempotency_records WHERE scope = $1 AND idempotency_key = $2', [scope, key]); const row = result.rows[0]; return row ? { requestHash: row.request_hash, response: persistedJson(row.response_json, 'idempotency response') as Response, expiresAt: persistedTimestamp(row.expires_at, 'idempotency.expiresAt') } : undefined; },
    async reserveIdempotency<Response>({ scope, key, requestHash, response, expiresAt }: { scope: string; key: string; requestHash: string; response: Response; expiresAt: number }) {
      const result = await pool.query(`INSERT INTO idempotency_records (scope,idempotency_key,request_hash,response_json,expires_at) VALUES ($1,$2,$3,$4,to_timestamp($5 / 1000.0)) ON CONFLICT (scope,idempotency_key) DO UPDATE SET request_hash=EXCLUDED.request_hash,response_json=EXCLUDED.response_json,expires_at=EXCLUDED.expires_at,created_at=now() WHERE idempotency_records.expires_at <= now() RETURNING response_json`, [scope, key, requestHash, response, expiresAt]);
      if (result.rows[0]) return { replay: false, response };
      const existing = await pool.query('SELECT request_hash,response_json,expires_at FROM idempotency_records WHERE scope = $1 AND idempotency_key = $2', [scope, key]);
      if (!existing.rows[0]) throw new Error('Idempotency record disappeared during request');
      if (existing.rows[0].request_hash !== requestHash) { const error: Error & { code?: string } = new Error('Idempotency key was reused with a different request'); error.code = 'IDEMPOTENCY_CONFLICT'; throw error; }
      return { replay: true, response: persistedJson(existing.rows[0].response_json, 'idempotency response') as Response };
    },
    async enqueueJob(job: ObservationJob) {
      const idempotencyKey = job.idempotencyKey ?? `${job.input.chainId}:${job.input.txHash}`;
      const coalesceKey = job.coalesceKey ?? idempotencyKey;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const inserted = await pool.query<PgJobRow>(`INSERT INTO observation_jobs (job_id,idempotency_key,coalesce_key,input_json,state,attempts,next_attempt_at) VALUES ($1,$2,$3,$4,$5,$6,to_timestamp($7 / 1000.0)) ON CONFLICT DO NOTHING RETURNING *`, [job.jobId, idempotencyKey, coalesceKey, job.input, job.state, job.attempts, job.nextAttemptAt]);
        if (inserted.rows[0]) return rowToJob(inserted.rows[0]);
        const existing = await pool.query<PgJobRow>(`SELECT * FROM observation_jobs WHERE idempotency_key=$1 OR (coalesce_key=$2 AND state IN ('QUEUED','RUNNING','RETRY_WAIT')) ORDER BY CASE WHEN idempotency_key=$1 THEN 0 ELSE 1 END LIMIT 1`, [idempotencyKey, coalesceKey]);
        if (existing.rows[0]) return restoreJob(existing.rows[0]);
      }
      throw new Error('Observation job enqueue conflict could not be resolved');
    },
    async claimDueJobs(now: number, limit = 10, leaseDurationMs = 15 * 60_000) {
      const client = await pool.connect(); const leaseToken = randomUUID();
      try {
        await client.query('BEGIN');
        const result = await client.query<PgJobRow>(`WITH due AS (SELECT job_id FROM observation_jobs WHERE (state IN ('QUEUED','RETRY_WAIT') AND next_attempt_at <= to_timestamp($1 / 1000.0)) OR (state='RUNNING' AND lease_expires_at <= to_timestamp($1 / 1000.0)) ORDER BY COALESCE(lease_expires_at,next_attempt_at) FOR UPDATE SKIP LOCKED LIMIT $2) UPDATE observation_jobs j SET state='RUNNING',attempts=j.attempts+1,lease_token=$3,lease_expires_at=to_timestamp(($1 + $4) / 1000.0),updated_at=now() FROM due WHERE j.job_id=due.job_id RETURNING j.*`, [now, limit, leaseToken, leaseDurationMs]);
        await client.query('COMMIT'); return result.rows.map((row) => rowToJob(row, { includeLease: true }));
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    },
    async claimJob(jobId: string, now: number, leaseDurationMs = 15 * 60_000) {
      const result = await pool.query<PgJobRow>(`UPDATE observation_jobs SET state='RUNNING',attempts=attempts+1,lease_token=$3,lease_expires_at=to_timestamp(($2 + $4) / 1000.0),updated_at=now() WHERE job_id=$1 AND ((state IN ('QUEUED','RETRY_WAIT') AND next_attempt_at<=to_timestamp($2 / 1000.0)) OR (state='RUNNING' AND lease_expires_at<=to_timestamp($2 / 1000.0))) RETURNING *`, [jobId, now, randomUUID(), leaseDurationMs]);
      return result.rows[0] && rowToJob(result.rows[0], { includeLease: true });
    },
    async saveJob(job: ObservationJob) { const result = await pool.query<{ job_id: string }>(`UPDATE observation_jobs SET state=$2,attempts=$3,next_attempt_at=to_timestamp($4 / 1000.0),observation_json=$5,result_json=$6,error_json=$7,lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE job_id=$1 AND lease_token=$8 RETURNING job_id`, [job.jobId, job.state, job.attempts, job.nextAttemptAt, job.observation, compactJobResult(job.result), job.error, job.leaseToken]); return result.rows[0] && job; },
    async getJob(jobId: string) { const result = await pool.query<PgJobRow>('SELECT * FROM observation_jobs WHERE job_id = $1', [jobId]); return result.rows[0] && restoreJob(result.rows[0]); },
    async getJobStatus(jobId: string): Promise<ObservationJobStatus | undefined> {
      const result = await pool.query<PgJobStatusRow>("SELECT job_id,state,attempts,next_attempt_at,input_json->>'authorizationId' AS authorization_id,input_json->>'txHash' AS tx_hash FROM observation_jobs WHERE job_id=$1", [jobId]);
      const row = result.rows[0];
      return row ? { jobId: persistedStatus(row.job_id, 'job.jobId'), state: persistedStatus(row.state, 'job.state'), attempts: persistedCount(row.attempts, 'job.attempts'), nextAttemptAt: persistedTimestamp(row.next_attempt_at, 'job.nextAttemptAt'), input: { txHash: persistedStatus(row.tx_hash, 'job.input.txHash'), ...(row.authorization_id == null ? {} : { authorizationId: persistedStatus(row.authorization_id, 'job.input.authorizationId') }) } } : undefined;
    },
    async health() { await pool.query('SELECT 1'); return 'postgresql'; },
  };
}

function rowToJob(row: PgJobRow, { includeLease = false } = {}): ObservationJob {
  const observation = row.observation_json == null ? null : persistedWorkerObservation(row.observation_json);
  return { jobId: persistedStatus(row.job_id, 'job.jobId'), idempotencyKey: row.idempotency_key, ...(row.coalesce_key ? { coalesceKey: row.coalesce_key } : {}), input: persistedJobInput(row.input_json), state: persistedStatus(row.state, 'job.state'), attempts: persistedCount(row.attempts, 'job.attempts'), nextAttemptAt: persistedTimestamp(row.next_attempt_at, 'job.nextAttemptAt'), observation, result: persistedJobResult(row.result_json, observation), error: persistedJobError(row.error_json), createdAt: persistedTimestamp(row.created_at, 'job.createdAt'), ...(includeLease ? { leaseToken: row.lease_token, leaseExpiresAt: persistedTimestamp(row.lease_expires_at, 'job.leaseExpiresAt') } : {}) };
}
function rowToAgentUsage(row: PgAgentUsageRow): AgentUsageReservation { return { usageId: row.usage_id, accountId: row.account_id, routeId: row.route_id, requestKey: row.request_key, credits: String(row.credits), reservedAt: persistedTimestamp(row.reserved_at, 'agent usage reservedAt'), state: row.state }; }
function assertSameX402CreditPurchase(existing: X402CreditPurchase, input: X402CreditPurchase) {
  for (const key of ['purchaseId', 'paymentLedgerId', 'accountId', 'packId', 'credits', 'priceUsd', 'resourceUrl'] as const) if (existing[key] !== input[key]) throw commercialError('IDEMPOTENCY_CONFLICT', 'x402 credit purchase identifier was reused with different purchase details');
}
function commercialError(code: string, message: string) { return Object.assign(new Error(message), { code }); }
function rowToAuthorization(row: PgAuthorizationRow): AuthorizationRecord { const policyEvidence = persistedPolicy(row.policy_json); return { authorization: persistedAuthorization(row.authorization_json), acceptance: persistedAcceptance(row.acceptance_json), policy: policyEvidence?.result ?? policyEvidence, policyEvidence: policyEvidence?.schema === 'priorseal.policy-evidence.v1' ? policyEvidence : undefined, ...(row.timestamp_evidence_json ? { timestampEvidence: persistedJson(row.timestamp_evidence_json, 'timestamp evidence') } : {}), ...(row.witness_evidence_json ? { witnessEvidence: persistedJson(row.witness_evidence_json, 'witness evidence') } : {}), status: persistedStatus(row.status, 'authorization.status'), boundTxHash: row.bound_tx_hash, uses: persistedCount(row.uses, 'authorization.uses') }; }
function persistenceExecutionKey(authorization: AuthorizationRecord['authorization'], txHash: string) {
  return authorization.intent.executionProfile === 'priorseal.execution-profile.solana-transaction.v2'
    ? `solana:${txHash}`
    : `evm:${String(authorization.intent.chainId)}:${txHash.toLowerCase()}`;
}
