import { randomUUID } from 'node:crypto';
import { hashJson } from '../../domain/hashing.mjs';
import { createMerkleProof, merkleAppendNodes, merkleNodeKey, requiredMerkleNodes } from '../../domain/merkle-log.mjs';
import { assertReceiptIdentity } from './receipt-identity.mjs';
import { assertX402PaymentLedgerEvent, type X402PaymentLedgerEvent } from '../../domain/x402-payment-ledger.mjs';
import type { AgentCreditOperation, AgentMeterAccount, AgentUsageReservation, X402CreditPurchase } from '../../application/commerce/agent-meter.mjs';
import type { createMemoryStore } from './memory-store.mjs';
import type { ObservationJob, ObservationJobStatus } from '../../application/observations/observation-worker.mjs';
import { compactJobResult, persistedAcceptance, persistedAuthorization, persistedCount, persistedIntent, persistedJobError, persistedJobInput, persistedJobResult, persistedJson, persistedObservation, persistedPolicy, persistedReceipt, persistedStatus, persistedWorkerObservation, restoreJobReceipt } from './persisted-records.mjs';

type MemoryStore = ReturnType<typeof createMemoryStore>;
type Intent = Parameters<MemoryStore['saveIntent']>[0];
type Observation = Parameters<MemoryStore['saveObservation']>[0];
type AuthorizationRecord = Parameters<MemoryStore['saveAuthorization']>[0];
type LogEntry = Awaited<ReturnType<MemoryStore['appendAuthorizationLog']>>;
type Receipt = Parameters<MemoryStore['saveReceipt']>[0] & { intentHash: string; execution: { txHash: string }; schema: string; issuer: string; keyId: string; outcome: string; signature?: string };
type D1Value = string | number | boolean | null;
type LogRow = { sequence: number; authorization_hash: string; accepted_at: number; previous_entry_hash: string | null; entry_hash: string };
type AuthorizationRow = { authorization_json: string; acceptance_json: string; policy_json: string; timestamp_evidence_json: string | null; witness_evidence_json: string | null; status: string; bound_tx_hash: string | null; uses: number };
type JobRow = { job_id: string; idempotency_key: string; coalesce_key: string | null; input_json: string; state: ObservationJob['state']; attempts: number; next_attempt_at: number; observation_json: string | null; result_json: string | null; error_json: string | null; created_at: number; lease_token: string | null; lease_expires_at: number | null };
type JobStatusRow = Pick<JobRow, 'job_id' | 'state' | 'attempts' | 'next_attempt_at'> & { authorization_id: unknown; tx_hash: unknown };
type AgentUsageRow = { usage_id: string; account_id: string; route_id: string; request_key: string; credits: number; reserved_at: number; state: AgentUsageReservation['state'] };
type AgentMeterAccountRow = { account_id: string; credential_hash: string; provisioned_credits: number; remaining_credits: number; status: AgentMeterAccount['status'] };
type AgentCreditOperationRow = { operation_id: string; account_id: string; request_key: string; credits: number; reference: string | null; credited_at: number };
type X402CreditPurchaseRow = { purchase_id: string; payment_ledger_id: string; account_id: string; pack_id: string; credits: number; price_usd: string; resource_url: string; authorized_at: number; state: X402CreditPurchase['state']; settled_at: number | null; settlement_network: string | null; settlement_transaction: string | null };

const MAX_IDEMPOTENCY_CLEANUP_BATCH = 500;

/** Deletes only expired replay records, in a bounded indexed batch. */
export async function pruneExpiredIdempotencyRecords(database: D1Database, now: number, limit = MAX_IDEMPOTENCY_CLEANUP_BATCH) {
  const batchSize = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, MAX_IDEMPOTENCY_CLEANUP_BATCH) : MAX_IDEMPOTENCY_CLEANUP_BATCH;
  const result = await database.prepare(
    `DELETE FROM idempotency_records
     WHERE rowid IN (
       SELECT rowid FROM idempotency_records
        WHERE expires_at <= ?
        ORDER BY expires_at
        LIMIT ?
     )`,
  ).bind(now, batchSize).run();
  return result.meta.changes;
}

const json = (value: unknown): string | null => value == null ? null : JSON.stringify(value);
const parsed = (value: string | null | undefined, label: string): unknown => value == null ? null : persistedJson(value, label);
const numeric = (value: unknown): number | null => value == null ? null : typeof value === 'number' && Number.isFinite(value) ? value : null;
const failed = (code: string, message = code): Error & { code: string } => Object.assign(new Error(message), { code });
const logEntry = (row: LogRow): LogEntry => ({ sequence: Number(row.sequence), authorizationHash: row.authorization_hash, acceptedAt: Number(row.accepted_at), previousEntryHash: row.previous_entry_hash, entryHash: row.entry_hash });
function authorizationRecord(row: AuthorizationRow): AuthorizationRecord {
  const policyEvidence = persistedPolicy(row.policy_json);
  return {
    authorization: persistedAuthorization(row.authorization_json),
    acceptance: persistedAcceptance(row.acceptance_json),
    policy: policyEvidence?.result ?? policyEvidence,
    ...(policyEvidence?.schema === 'priorseal.policy-evidence.v1' ? { policyEvidence } : {}),
    ...(row.timestamp_evidence_json ? { timestampEvidence: parsed(row.timestamp_evidence_json, 'timestamp evidence') } : {}),
    ...(row.witness_evidence_json ? { witnessEvidence: parsed(row.witness_evidence_json, 'witness evidence') } : {}),
    status: persistedStatus(row.status, 'authorization.status'),
    boundTxHash: row.bound_tx_hash,
    uses: persistedCount(row.uses, 'authorization.uses'),
  };
}
function jobRecord(row: JobRow, includeLease = false): ObservationJob {
  const observation = row.observation_json == null ? null : persistedWorkerObservation(row.observation_json);
  return {
    jobId: persistedStatus(row.job_id, 'job.jobId'), idempotencyKey: row.idempotency_key, ...(row.coalesce_key ? { coalesceKey: row.coalesce_key } : {}), input: persistedJobInput(row.input_json),
    state: persistedStatus(row.state, 'job.state'), attempts: persistedCount(row.attempts, 'job.attempts'), nextAttemptAt: persistedCount(row.next_attempt_at, 'job.nextAttemptAt'),
    observation,
    result: persistedJobResult(row.result_json, observation), error: persistedJobError(row.error_json),
    createdAt: persistedCount(row.created_at, 'job.createdAt'),
    ...(includeLease && row.lease_token ? { leaseToken: row.lease_token } : {}),
  };
}
function agentUsageRecord(row: AgentUsageRow): AgentUsageReservation { return { usageId: row.usage_id, accountId: row.account_id, routeId: row.route_id, requestKey: row.request_key, credits: String(row.credits), reservedAt: Number(row.reserved_at), state: row.state }; }
function creditOperationRecord(row: AgentCreditOperationRow): AgentCreditOperation { return { operationId: row.operation_id, accountId: row.account_id, requestKey: row.request_key, credits: String(row.credits), reference: row.reference, creditedAt: Number(row.credited_at) }; }
function x402CreditPurchaseRecord(row: X402CreditPurchaseRow): X402CreditPurchase { return { purchaseId: row.purchase_id, paymentLedgerId: row.payment_ledger_id, accountId: row.account_id, packId: row.pack_id, credits: String(row.credits), priceUsd: row.price_usd, resourceUrl: row.resource_url, authorizedAt: Number(row.authorized_at), state: row.state, settledAt: row.settled_at == null ? null : Number(row.settled_at), settlementNetwork: row.settlement_network, settlementTransaction: row.settlement_transaction }; }
function assertSameX402CreditPurchase(existing: X402CreditPurchase, input: X402CreditPurchase) {
  for (const key of ['purchaseId', 'paymentLedgerId', 'accountId', 'packId', 'credits', 'priceUsd', 'resourceUrl'] as const) if (existing[key] !== input[key]) throw failed('IDEMPOTENCY_CONFLICT', 'x402 credit purchase identifier was reused with different purchase details');
}
function agentAccountState(row: AgentMeterAccountRow) { return { accountId: row.account_id, provisionedCredits: String(row.provisioned_credits), remainingCredits: String(row.remaining_credits), status: row.status }; }
/** D1's batch is the transaction boundary; concurrent log appends retry after a unique-sequence collision. */
export function createD1Store(database: D1Database) {
  if (!database?.prepare || !database?.batch) throw new TypeError('createD1Store requires a D1 binding');
  const statement = (sql: string, ...values: D1Value[]) => database.prepare(sql).bind(...values);
  const first = <T,>(sql: string, ...values: D1Value[]) => statement(sql, ...values).first<T>();
  const all = async <T,>(sql: string, ...values: D1Value[]) => (await statement(sql, ...values).all<T>()).results;
  const run = (sql: string, ...values: D1Value[]) => statement(sql, ...values).run();
  const batch = (statements: D1PreparedStatement[]) => database.batch(statements);
  const restoreJob = (row: JobRow) => restoreJobReceipt(jobRecord(row), async (receiptId) => (await first<{ receipt_json: string }>('SELECT receipt_json FROM receipts WHERE receipt_id=?', receiptId))?.receipt_json);
  async function merkleStatements(sequence: number, entryHash: string): Promise<D1PreparedStatement[]> {
    const previous = new Map<string, string>();
    const ranges: { start: number; level: number }[] = [];
    let level = 0;
    while (sequence % (2 ** (level + 1)) === 0) {
      // A left subtree covers 2^level leaves before the right subtree ending
      // at sequence; its start is not the position of its last leaf.
      ranges.push({ start: sequence - 2 ** (level + 1) + 1, level });
      level++;
    }
    if (ranges.length) {
      const results = await database.batch<{ node_hash: string }>(ranges.map((node) => statement('SELECT node_hash FROM authorization_log_merkle_nodes WHERE start_sequence=? AND level=?', node.start, node.level)));
      for (const [index, node] of ranges.entries()) {
        const left = results[index].results[0];
        if (!left) throw new TypeError('Authorization Merkle index is incomplete');
        previous.set(merkleNodeKey(node.start, node.level), left.node_hash);
      }
    }
    return merkleAppendNodes(sequence, entryHash, (start, depth) => previous.get(merkleNodeKey(start, depth)))
      .map((node) => statement('INSERT INTO authorization_log_merkle_nodes (start_sequence,level,node_hash) VALUES (?,?,?)', node.start, node.level, node.hash));
  }

  async function appendLog(authorizationHash: string, acceptedAt: number, record?: AuthorizationRecord, intent?: Intent): Promise<LogEntry> {
    for (let attempt = 0; attempt < 8; attempt++) {
      const existing = await first<LogRow>('SELECT * FROM authorization_log WHERE authorization_hash=?', authorizationHash);
      if (existing) return logEntry(existing);
      const head = await first<LogRow>('SELECT * FROM authorization_log ORDER BY sequence DESC LIMIT 1');
      const sequence = Number(head?.sequence ?? 0) + 1;
      const previousEntryHash = head?.entry_hash ?? null;
      const entryHash = hashJson({ sequence, authorizationHash, acceptedAt, previousEntryHash });
      const log = { sequence, authorizationHash, acceptedAt, previousEntryHash, entryHash };
      const statements = [statement('INSERT INTO authorization_log (sequence,authorization_hash,accepted_at,previous_entry_hash,entry_hash) VALUES (?,?,?,?,?)', sequence, authorizationHash, acceptedAt, previousEntryHash, entryHash), ...await merkleStatements(sequence, entryHash)];
      if (record && intent) statements.push(...authorizationStatements(record, intent, sequence));
      try { await batch(statements); return log; }
      catch (error) {
        if (record) {
          const saved = await first<AuthorizationRow>('SELECT * FROM authorizations WHERE authorization_id=?', record.authorization.authorizationId);
          if (saved) return logEntry((await first<LogRow>('SELECT * FROM authorization_log WHERE sequence=?', persistedAcceptance(saved.acceptance_json).sequence))!);
          const nonce = await first('SELECT authorization_id FROM authorizations WHERE authorization_nonce=?', record.authorization.authorizationNonce);
          if (nonce) throw failed('AUTHORIZATION_NONCE_REUSED', 'Authorization nonce has already been used');
        }
        const winner = await first<LogRow>('SELECT * FROM authorization_log WHERE authorization_hash=?', authorizationHash);
        if (winner) return logEntry(winner);
        if (await first('SELECT intent_hash FROM intents WHERE intent_id=? AND intent_hash<>?', intent?.intentId ?? '', intent?.intentHash ?? '')) throw failed('DUPLICATE_INTENT');
        if (await first('SELECT sequence FROM authorization_log WHERE sequence=?', sequence)) continue;
        throw error;
      }
    }
    throw new Error('Authorization log append contention exceeded retry limit');
  }

  function authorizationStatements(record: AuthorizationRecord, intent: Intent, sequence: number): D1PreparedStatement[] {
    const value = record.authorization;
    return [
      statement(`INSERT INTO intents (intent_id,intent_hash,schema_version,chain_id,action,sender,recipient,asset,amount,nonce,valid_until,constraints_json,intent_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(intent_id) DO UPDATE SET intent_id=excluded.intent_id WHERE intents.intent_hash=excluded.intent_hash`, intent.intentId, intent.intentHash, intent.schema, Number(intent.chainId), intent.action, intent.sender, intent.recipient, intent.asset, intent.amount, intent.nonce, Number(intent.validUntil), json(intent.constraints), json(intent)),
      statement(`INSERT INTO authorizations (authorization_id,authorization_hash,intent_hash,principal_id,principal_account,authorizer_address,authorizer_type,executor_address,authorization_nonce,expires_at,max_uses,uses,status,bound_tx_hash,authorization_json,acceptance_json,policy_json,witness_evidence_json,timestamp_evidence_json,log_sequence) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, value.authorizationId, hashJson(value), value.intentHash, value.principal.id, value.principal.account, value.authorizer.address, value.authorizer.type, value.delegate.executor, value.authorizationNonce, Number(value.expiresAt), Number(value.maxUses), Number(record.uses), record.status, record.boundTxHash, json(value), json(record.acceptance), json(record.policyEvidence ?? record.policy), json(record.witnessEvidence), json(record.timestampEvidence), sequence),
    ];
  }

  const store = {
    async appendX402PaymentLedgerEvent(value: X402PaymentLedgerEvent) {
      const event = assertX402PaymentLedgerEvent(value);
      await run('INSERT INTO x402_payment_ledger_events (event_id,ledger_id,payment_network,settlement_tx,event_type,occurred_at,resource_hash,event_json) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(event_id) DO NOTHING', event.eventId, event.ledgerId, event.requirement?.network ?? event.refund!.network, event.settlement?.transaction ?? event.refund?.transaction ?? null, event.type, event.occurredAt, event.resource?.responseHash ?? null, json(event));
      const saved = await first<{ event_json: string }>('SELECT event_json FROM x402_payment_ledger_events WHERE event_id=?', event.eventId);
      if (!saved) throw new Error('x402 payment ledger event disappeared during insert');
      return assertX402PaymentLedgerEvent(persistedJson(saved.event_json, 'x402 payment ledger event'));
    },
    async listX402PaymentLedgerEvents(ledgerId: string) {
      if (!/^xpl_[0-9a-f]{32}$/.test(ledgerId)) throw new TypeError('Invalid x402 payment ledger identifier');
      const rows = await all<{ event_json: string }>("SELECT event_json FROM x402_payment_ledger_events WHERE ledger_id=? ORDER BY occurred_at,CASE event_type WHEN 'PAYMENT_AUTHORIZED' THEN 0 WHEN 'REFUND_RECORDED' THEN 2 ELSE 1 END,event_id", ledgerId);
      return rows.map(row => assertX402PaymentLedgerEvent(persistedJson(row.event_json, 'x402 payment ledger event')));
    },
    async provisionAgentMeterAccount(input: AgentMeterAccount) {
      const credits = Number(input.provisionedCredits);
      await run(`INSERT INTO agent_meter_accounts (account_id,credential_hash,provisioned_credits,remaining_credits,status) VALUES (?,?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET remaining_credits=agent_meter_accounts.remaining_credits+MAX(0,excluded.provisioned_credits-agent_meter_accounts.provisioned_credits),provisioned_credits=MAX(agent_meter_accounts.provisioned_credits,excluded.provisioned_credits)`, input.accountId, input.credentialHash, credits, credits, input.status);
    },
    async createAgentMeterAccount(input: AgentMeterAccount) { return Boolean(await first<{ account_id: string }>('INSERT INTO agent_meter_accounts (account_id,credential_hash,provisioned_credits,remaining_credits,status) VALUES (?,?,?,?,?) ON CONFLICT(account_id) DO NOTHING RETURNING account_id', input.accountId, input.credentialHash, Number(input.provisionedCredits), Number(input.provisionedCredits), input.status)); },
    async findAgentMeterAccountByCredentialHash(credentialHash: string) { const row = await first<AgentMeterAccountRow>('SELECT * FROM agent_meter_accounts WHERE credential_hash=?', credentialHash); return row ? { accountId: row.account_id, credentialHash: row.credential_hash, provisionedCredits: String(row.provisioned_credits), status: row.status } : null; },
    async getAgentMeterAccount(accountId: string) { const row = await first<AgentMeterAccountRow>('SELECT * FROM agent_meter_accounts WHERE account_id=?', accountId); return row ? agentAccountState(row) : null; },
    async creditAgentMeterAccount(input: AgentCreditOperation) {
      const existing = await first<AgentCreditOperationRow>('SELECT * FROM agent_meter_credit_operations WHERE account_id=? AND request_key=?', input.accountId, input.requestKey);
      if (existing) {
        if (String(existing.credits) !== input.credits || existing.reference !== input.reference) throw failed('IDEMPOTENCY_CONFLICT', 'Agent credit idempotency key was reused for a different operation');
        const account = await first<AgentMeterAccountRow>('SELECT * FROM agent_meter_accounts WHERE account_id=?', input.accountId);
        return account ? { replay: true, operation: creditOperationRecord(existing), account: agentAccountState(account) } : null;
      }
      if (!await first<AgentMeterAccountRow>('SELECT * FROM agent_meter_accounts WHERE account_id=?', input.accountId)) return null;
      await batch([
        statement('INSERT INTO agent_meter_credit_operations (operation_id,account_id,request_key,credits,reference,credited_at) VALUES (?,?,?,?,?,?) ON CONFLICT(account_id,request_key) DO NOTHING', input.operationId, input.accountId, input.requestKey, Number(input.credits), input.reference, input.creditedAt),
        statement('UPDATE agent_meter_accounts SET provisioned_credits=provisioned_credits+?,remaining_credits=remaining_credits+? WHERE account_id=? AND changes()=1', Number(input.credits), Number(input.credits), input.accountId),
      ]);
      const operation = await first<AgentCreditOperationRow>('SELECT * FROM agent_meter_credit_operations WHERE account_id=? AND request_key=?', input.accountId, input.requestKey);
      const account = await first<AgentMeterAccountRow>('SELECT * FROM agent_meter_accounts WHERE account_id=?', input.accountId);
      if (!operation || !account) return null;
      if (String(operation.credits) !== input.credits || operation.reference !== input.reference) throw failed('IDEMPOTENCY_CONFLICT', 'Agent credit idempotency key was reused for a different operation');
      return { replay: operation.operation_id !== input.operationId, operation: creditOperationRecord(operation), account: agentAccountState(account) };
    },
    async authorizeX402CreditPurchase(input: X402CreditPurchase) {
      const existing = await first<X402CreditPurchaseRow>('SELECT * FROM x402_credit_purchases WHERE purchase_id=?', input.purchaseId);
      if (existing) {
        const purchase = x402CreditPurchaseRecord(existing);
        assertSameX402CreditPurchase(purchase, input);
        return purchase;
      }
      const account = await first<AgentMeterAccountRow>('SELECT * FROM agent_meter_accounts WHERE account_id=?', input.accountId);
      if (!account) throw failed('AGENT_ACCOUNT_NOT_FOUND', 'Agent service account was not found');
      await run(`INSERT INTO x402_credit_purchases (purchase_id,payment_ledger_id,account_id,pack_id,credits,price_usd,resource_url,authorized_at,state) VALUES (?,?,?,?,?,?,?,?, 'AUTHORIZED') ON CONFLICT DO NOTHING`, input.purchaseId, input.paymentLedgerId, input.accountId, input.packId, Number(input.credits), input.priceUsd, input.resourceUrl, input.authorizedAt);
      const saved = await first<X402CreditPurchaseRow>('SELECT * FROM x402_credit_purchases WHERE purchase_id=?', input.purchaseId);
      if (!saved) {
        const ledgerPurchase = await first<X402CreditPurchaseRow>('SELECT * FROM x402_credit_purchases WHERE payment_ledger_id=?', input.paymentLedgerId);
        if (ledgerPurchase) throw failed('IDEMPOTENCY_CONFLICT', 'x402 payment ledger was already bound to a different credit purchase');
        throw new Error('x402 credit purchase disappeared during insert');
      }
      const purchase = x402CreditPurchaseRecord(saved);
      assertSameX402CreditPurchase(purchase, input);
      return purchase;
    },
    async settleX402CreditPurchase({ purchaseId, settledAt, settlementNetwork, settlementTransaction }: { purchaseId: string; settledAt: number; settlementNetwork: string; settlementTransaction: string }) {
      const purchaseRow = await first<X402CreditPurchaseRow>('SELECT * FROM x402_credit_purchases WHERE purchase_id=?', purchaseId);
      if (!purchaseRow) return null;
      const purchase = x402CreditPurchaseRecord(purchaseRow);
      const account = await first<AgentMeterAccountRow>("SELECT * FROM agent_meter_accounts WHERE account_id=? AND status='active'", purchase.accountId);
      if (!account) return null;
      if (purchase.state === 'CREDITED') return { purchase, account: agentAccountState(account) };
      const requestKey = `x402-pack-${purchase.purchaseId}`;
      const reference = `x402-credit-pack:${purchase.packId}:${purchase.paymentLedgerId}`;
      const operationId = `aco_${hashJson({ accountId: purchase.accountId, requestKey }).slice(0, 32)}`;
      const existingOperation = await first<AgentCreditOperationRow>('SELECT * FROM agent_meter_credit_operations WHERE account_id=? AND request_key=?', purchase.accountId, requestKey);
      if (existingOperation) {
        // A previous attempt may have committed the credit operation but
        // stopped before marking the purchase delivered. Do not credit the
        // account a second time during that recovery path.
        if (String(existingOperation.credits) !== purchase.credits || existingOperation.reference !== reference) throw failed('IDEMPOTENCY_CONFLICT', 'x402 credit purchase conflicts with an existing credit operation');
        await run(`UPDATE x402_credit_purchases SET state='CREDITED',settled_at=?,settlement_network=?,settlement_transaction=? WHERE purchase_id=? AND state='AUTHORIZED'`, settledAt, settlementNetwork, settlementTransaction, purchaseId);
      } else {
        await batch([
          statement(`INSERT INTO agent_meter_credit_operations (operation_id,account_id,request_key,credits,reference,credited_at) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM x402_credit_purchases WHERE purchase_id=? AND state='AUTHORIZED') ON CONFLICT(account_id,request_key) DO NOTHING`, operationId, purchase.accountId, requestKey, Number(purchase.credits), reference, settledAt, purchaseId),
          statement(`UPDATE agent_meter_accounts SET provisioned_credits=provisioned_credits+?,remaining_credits=remaining_credits+? WHERE account_id=? AND status='active' AND EXISTS (SELECT 1 FROM agent_meter_credit_operations WHERE account_id=? AND request_key=? AND operation_id=?)`, Number(purchase.credits), Number(purchase.credits), purchase.accountId, purchase.accountId, requestKey, operationId),
          statement(`UPDATE x402_credit_purchases SET state='CREDITED',settled_at=?,settlement_network=?,settlement_transaction=? WHERE purchase_id=? AND state='AUTHORIZED' AND EXISTS (SELECT 1 FROM agent_meter_credit_operations WHERE account_id=? AND request_key=?)`, settledAt, settlementNetwork, settlementTransaction, purchaseId, purchase.accountId, requestKey),
        ]);
      }
      const operation = await first<AgentCreditOperationRow>('SELECT * FROM agent_meter_credit_operations WHERE account_id=? AND request_key=?', purchase.accountId, requestKey);
      const saved = await first<X402CreditPurchaseRow>('SELECT * FROM x402_credit_purchases WHERE purchase_id=?', purchaseId);
      const creditedAccount = await first<AgentMeterAccountRow>('SELECT * FROM agent_meter_accounts WHERE account_id=?', purchase.accountId);
      if (!operation || !saved || !creditedAccount || saved.state !== 'CREDITED') return null;
      if (String(operation.credits) !== purchase.credits || operation.reference !== reference) throw failed('IDEMPOTENCY_CONFLICT', 'x402 credit purchase conflicts with an existing credit operation');
      return { purchase: x402CreditPurchaseRecord(saved), account: agentAccountState(creditedAccount) };
    },
    async getX402CreditPurchase(purchaseId: string) { const row = await first<X402CreditPurchaseRow>('SELECT * FROM x402_credit_purchases WHERE purchase_id=?', purchaseId); return row ? x402CreditPurchaseRecord(row) : null; },
    async revokeAgentMeterAccount(accountId: string) { const row = await first<AgentMeterAccountRow>("UPDATE agent_meter_accounts SET status='revoked' WHERE account_id=? RETURNING *", accountId); return row ? agentAccountState(row) : null; },
    async listAgentMeterUsage(accountId: string, limit: number) { const rows = await all<AgentUsageRow>('SELECT * FROM agent_meter_usage WHERE account_id=? ORDER BY reserved_at DESC,usage_id DESC LIMIT ?', accountId, limit); return rows.map(agentUsageRecord); },
    async reserveAgentUsage(input: Omit<AgentUsageReservation, 'usageId' | 'state'>) {
      const existing = await first<AgentUsageRow>('SELECT * FROM agent_meter_usage WHERE account_id=? AND request_key=?', input.accountId, input.requestKey);
      if (existing) {
        if (existing.route_id !== input.routeId || String(existing.credits) !== input.credits) throw failed('IDEMPOTENCY_CONFLICT', 'Agent request key was reused for a different metered route');
        return { kind: 'replayed' as const, reservation: agentUsageRecord(existing) };
      }
      const usageId = `amu_${hashJson({ accountId: input.accountId, requestKey: input.requestKey }).slice(0, 32)}`;
      const credits = Number(input.credits);
      await batch([
        statement(`UPDATE agent_meter_accounts SET remaining_credits=remaining_credits-? WHERE account_id=? AND status='active' AND remaining_credits>=? AND NOT EXISTS (SELECT 1 FROM agent_meter_usage WHERE account_id=? AND request_key=?)`, credits, input.accountId, credits, input.accountId, input.requestKey),
        statement(`INSERT INTO agent_meter_usage (usage_id,account_id,route_id,request_key,credits,reserved_at,state) SELECT ?,?,?,?,?,?,'RESERVED' WHERE changes()=1`, usageId, input.accountId, input.routeId, input.requestKey, credits, input.reservedAt),
      ]);
      const reserved = await first<AgentUsageRow>('SELECT * FROM agent_meter_usage WHERE account_id=? AND request_key=?', input.accountId, input.requestKey);
      return reserved ? { kind: 'reserved' as const, reservation: agentUsageRecord(reserved) } : { kind: 'insufficient' as const };
    },
    async settleAgentUsage(usageId: string, outcome: 'CONSUMED' | 'RELEASED') {
      if (!/^amu_[0-9a-f]{32}$/.test(usageId)) throw new TypeError('Invalid agent metering usage identifier');
      if (outcome === 'CONSUMED') await run(`UPDATE agent_meter_usage SET state='CONSUMED' WHERE usage_id=? AND state='RESERVED'`, usageId);
      else await batch([
        statement(`UPDATE agent_meter_accounts SET remaining_credits=remaining_credits+(SELECT credits FROM agent_meter_usage WHERE usage_id=? AND state='RESERVED') WHERE account_id=(SELECT account_id FROM agent_meter_usage WHERE usage_id=? AND state='RESERVED')`, usageId, usageId),
        statement(`UPDATE agent_meter_usage SET state='RELEASED' WHERE usage_id=? AND state='RESERVED'`, usageId),
      ]);
      const saved = await first<AgentUsageRow>('SELECT * FROM agent_meter_usage WHERE usage_id=?', usageId);
      return saved ? agentUsageRecord(saved) : null;
    },
    async saveIntent(intent: Intent) {
      const saved = await first<{ intent_json: string }>(`INSERT INTO intents (intent_id,intent_hash,schema_version,chain_id,action,sender,recipient,asset,amount,nonce,valid_until,constraints_json,intent_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(intent_id) DO UPDATE SET intent_id=excluded.intent_id WHERE intents.intent_hash=excluded.intent_hash RETURNING intent_json`, intent.intentId, intent.intentHash, intent.schema, Number(intent.chainId), intent.action, intent.sender, intent.recipient, intent.asset, intent.amount, intent.nonce, Number(intent.validUntil), json(intent.constraints), json(intent));
      if (!saved) throw failed('DUPLICATE_INTENT');
      return persistedIntent(saved.intent_json);
    },
    async getIntent(id: string) { const row = await first<{ intent_json: string }>('SELECT intent_json FROM intents WHERE intent_id=?', id); return row ? persistedIntent(row.intent_json) : undefined; },
    async saveObservation(observation: Observation) {
      await run('INSERT INTO execution_observations (intent_hash,chain_id,tx_hash,status,block_number,observed_at,finality_state,observation_json,observation_hash) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(chain_id,tx_hash,observation_hash) DO NOTHING', String(observation.intentHash ?? '') || null, Number(observation.chainId), observation.txHash, observation.status, numeric(observation.blockNumber), numeric(observation.observedAt), typeof observation.finalityState === 'string' ? observation.finalityState : null, json(observation), hashJson(observation));
      return observation;
    },
    async getObservation(chainId: number | string | undefined, txHash: string) { const row = await first<{ observation_json: string }>('SELECT observation_json FROM execution_observations WHERE chain_id=? AND tx_hash=? ORDER BY id DESC LIMIT 1', Number(chainId), txHash); return row ? persistedObservation(row.observation_json) : undefined; },
    async appendAuthorizationLog({ authorizationHash, acceptedAt }: { authorizationHash: string; acceptedAt: number }) { return appendLog(authorizationHash, acceptedAt); },
    async listAuthorizationLog() { return (await all<LogRow>('SELECT * FROM authorization_log ORDER BY sequence')).map(logEntry); },
    async getAuthorizationMerkleSnapshot(acceptance: Pick<AuthorizationRecord['acceptance'], 'sequence' | 'entryHash'>, size: number | null = null) {
      const accepted = await first<{ entry_hash: string }>('SELECT entry_hash FROM authorization_log WHERE sequence=?', acceptance.sequence);
      if (accepted?.entry_hash !== acceptance.entryHash) throw new TypeError('Authorization acceptance does not match the local log');
      const head = size == null ? await first<LogRow>('SELECT * FROM authorization_log ORDER BY sequence DESC LIMIT 1') : await first<LogRow>('SELECT * FROM authorization_log WHERE sequence=?', size);
      if (!head || Number(head.sequence) < acceptance.sequence) throw new TypeError('Authorization is not present in the Merkle checkpoint');
      const nodes = new Map<string, string>();
      const ranges = requiredMerkleNodes(acceptance.sequence, Number(head.sequence));
      if (ranges.length) {
        const results = await database.batch<{ node_hash: string }>(ranges.map((node) => statement('SELECT node_hash FROM authorization_log_merkle_nodes WHERE start_sequence=? AND level=?', node.start, node.level)));
        for (const [index, node] of ranges.entries()) {
          const found = results[index].results[0];
          if (found) nodes.set(merkleNodeKey(node.start, node.level), found.node_hash);
        }
      }
      const proof = createMerkleProof(acceptance.entryHash, acceptance.sequence, Number(head.sequence), nodes);
      return { size: Number(head.sequence), headEntryHash: head.entry_hash, merkleRoot: proof.root, proof: proof.path };
    },
    async saveAcceptedAuthorization({ authorization, acceptedAt, createRecord }: { authorization: AuthorizationRecord['authorization']; acceptedAt: number; createRecord: (log: LogEntry) => AuthorizationRecord }) {
      const saved = await this.getAuthorization(authorization.authorizationId);
      if (saved) return saved;
      if (await first('SELECT authorization_id FROM authorizations WHERE authorization_nonce=?', authorization.authorizationNonce)) throw failed('AUTHORIZATION_NONCE_REUSED', 'Authorization nonce has already been used');
      if (await first('SELECT intent_hash FROM intents WHERE intent_id=? AND intent_hash<>?', authorization.intent.intentId, authorization.intentHash)) throw failed('DUPLICATE_INTENT');
      const authorizationHash = hashJson(authorization);
      const existing = await first<LogRow>('SELECT * FROM authorization_log WHERE authorization_hash=?', authorizationHash);
      if (existing) {
        const record = createRecord(logEntry(existing));
        try { await batch(authorizationStatements(record, authorization.intent, existing.sequence)); }
        catch (error) { const winner = await this.getAuthorization(authorization.authorizationId); if (winner) return winner; throw error; }
        return record;
      }
      // The record contains the signed acceptance, so build it from the candidate log before the atomic batch.
      for (let attempt = 0; attempt < 8; attempt++) {
        const head = await first<LogRow>('SELECT * FROM authorization_log ORDER BY sequence DESC LIMIT 1');
        const sequence = Number(head?.sequence ?? 0) + 1;
        const previousEntryHash = head?.entry_hash ?? null;
        const entryHash = hashJson({ sequence, authorizationHash, acceptedAt, previousEntryHash });
        const record = createRecord({ sequence, authorizationHash, acceptedAt, previousEntryHash, entryHash });
        const statements = [statement('INSERT INTO authorization_log (sequence,authorization_hash,accepted_at,previous_entry_hash,entry_hash) VALUES (?,?,?,?,?)', sequence, authorizationHash, acceptedAt, previousEntryHash, entryHash), ...await merkleStatements(sequence, entryHash), ...authorizationStatements(record, authorization.intent, sequence)];
        try { await batch(statements); return record; }
        catch (error) {
          const winner = await this.getAuthorization(authorization.authorizationId);
          if (winner) return winner;
          if (await first('SELECT authorization_id FROM authorizations WHERE authorization_nonce=?', authorization.authorizationNonce)) throw failed('AUTHORIZATION_NONCE_REUSED', 'Authorization nonce has already been used');
          if (await first('SELECT intent_hash FROM intents WHERE intent_id=? AND intent_hash<>?', authorization.intent.intentId, authorization.intentHash)) throw failed('DUPLICATE_INTENT');
          if (await first('SELECT sequence FROM authorization_log WHERE sequence=?', sequence)) continue;
          throw error;
        }
      }
      throw new Error('Authorization log append contention exceeded retry limit');
    },
    async saveAuthorization(record: AuthorizationRecord) {
      const existing = await this.getAuthorization(record.authorization.authorizationId);
      if (existing) return existing;
      try { await batch(authorizationStatements(record, record.authorization.intent, record.acceptance.sequence)); }
      catch (error) { const winner = await this.getAuthorization(record.authorization.authorizationId); if (winner) return winner; throw error; }
      return record;
    },
    async getAuthorization(id: string) { const row = await first<AuthorizationRow>('SELECT * FROM authorizations WHERE authorization_id=?', id); return row ? authorizationRecord(row) : undefined; },
    async claimAuthorization(id: string, txHash: string) {
      const result = await this.bindAuthorization(id, txHash);
      return result.ok && result.replay ? { ok: false as const, code: 'AUTHORIZATION_ALREADY_USED' } : result;
    },
    async bindAuthorization(id: string, txHash: string) {
      const authorization = await this.getAuthorization(id);
      if (!authorization) return { ok: false as const, code: 'AUTHORIZATION_NOT_FOUND' };
      const executionKey = d1ExecutionKey(authorization.authorization, txHash);
      const results = await batch([
        statement(`UPDATE authorizations SET bound_tx_hash=COALESCE(bound_tx_hash,?),uses=CASE WHEN bound_tx_hash IS NULL THEN 1 ELSE uses END,status='BOUND' WHERE authorization_id=? AND (bound_tx_hash IS NULL OR bound_tx_hash=?) AND NOT EXISTS (SELECT 1 FROM execution_bindings WHERE execution_key=? AND authorization_id<>?) RETURNING authorization_id`, txHash, id, txHash, executionKey, id),
        statement(`INSERT INTO execution_bindings (execution_key,authorization_id,chain_id,tx_hash) SELECT ?,authorization_id,?,? FROM authorizations WHERE authorization_id=? AND bound_tx_hash=? AND NOT EXISTS (SELECT 1 FROM execution_bindings WHERE execution_key=? AND authorization_id<>?) ON CONFLICT (execution_key) DO NOTHING RETURNING execution_key`, executionKey, String(authorization.authorization.intent.chainId), txHash, id, txHash, executionKey, id),
        statement(`INSERT INTO execution_binding_conflicts (execution_key,winner_authorization_id,claimant_authorization_id) SELECT ?,authorization_id,? FROM execution_bindings WHERE execution_key=? AND authorization_id<>? ON CONFLICT (execution_key,claimant_authorization_id) DO NOTHING`, executionKey, id, executionKey, id),
      ]);
      const binding = await first<{ authorization_id: string }>('SELECT authorization_id FROM execution_bindings WHERE execution_key=?', executionKey);
      if (binding?.authorization_id !== id && binding) return { ok: false as const, code: 'EXECUTION_ALREADY_BOUND', winnerAuthorizationId: binding.authorization_id };
      if (binding?.authorization_id === id) return { ok: true as const, replay: !results[1].results.length, record: await this.getAuthorization(id) };
      return { ok: false as const, code: await first('SELECT 1 FROM authorizations WHERE authorization_id=?', id) ? 'AUTHORIZATION_ALREADY_USED' : 'AUTHORIZATION_NOT_FOUND' };
    },
    async saveObservationReceipt({ authorizationId, claimAuthorization, executionKey, observation, receipt }: { authorizationId?: string; claimAuthorization: boolean; executionKey?: string; observation: Observation; receipt: Receipt | null }) {
      const bindingKey = claimAuthorization ? executionKey ?? `evm:${String(observation.chainId)}:${observation.txHash.toLowerCase()}` : undefined;
      const existingReceipt = receipt && await first<{ receipt_json: string }>('SELECT receipt_json FROM receipts WHERE receipt_id=?', receipt.receiptId);
      if (existingReceipt && receipt) assertReceiptIdentity(persistedReceipt(existingReceipt.receipt_json), receipt);
      const statements: D1PreparedStatement[] = [];
      if (claimAuthorization && bindingKey) {
        statements.push(statement(`UPDATE authorizations SET bound_tx_hash=COALESCE(bound_tx_hash,?),uses=CASE WHEN bound_tx_hash IS NULL THEN 1 ELSE uses END,status='BOUND' WHERE authorization_id=? AND (bound_tx_hash IS NULL OR bound_tx_hash=?) AND NOT EXISTS (SELECT 1 FROM execution_bindings WHERE execution_key=? AND authorization_id<>?) RETURNING authorization_id`, observation.txHash, authorizationId ?? null, observation.txHash, bindingKey, authorizationId ?? null));
        statements.push(statement(`INSERT INTO execution_bindings (execution_key,authorization_id,chain_id,tx_hash) SELECT ?,authorization_id,?,? FROM authorizations WHERE authorization_id=? AND bound_tx_hash=? AND NOT EXISTS (SELECT 1 FROM execution_bindings WHERE execution_key=? AND authorization_id<>?) ON CONFLICT (execution_key) DO NOTHING RETURNING execution_key`, bindingKey, String(observation.chainId), observation.txHash, authorizationId ?? null, observation.txHash, bindingKey, authorizationId ?? null));
        statements.push(statement(`INSERT INTO execution_binding_conflicts (execution_key,winner_authorization_id,claimant_authorization_id) SELECT ?,authorization_id,? FROM execution_bindings WHERE execution_key=? AND authorization_id<>? ON CONFLICT (execution_key,claimant_authorization_id) DO NOTHING`, bindingKey, authorizationId ?? null, bindingKey, authorizationId ?? null));
      }
      const guard = claimAuthorization && bindingKey
        ? ' WHERE EXISTS (SELECT 1 FROM authorizations a JOIN execution_bindings b ON b.authorization_id=a.authorization_id WHERE a.authorization_id=? AND a.bound_tx_hash=? AND b.execution_key=? AND b.observation_hash IS NULL)'
        : ' WHERE 1';
      statements.push(statement(`INSERT INTO execution_observations (intent_hash,chain_id,tx_hash,status,block_number,observed_at,finality_state,observation_json,observation_hash) SELECT ?,?,?,?,?,?,?,?,?${guard} ON CONFLICT(chain_id,tx_hash,observation_hash) DO NOTHING`, String(observation.intentHash ?? '') || null, Number(observation.chainId), observation.txHash, observation.status, numeric(observation.blockNumber), numeric(observation.observedAt), typeof observation.finalityState === 'string' ? observation.finalityState : null, json(observation), hashJson(observation), ...(guard === ' WHERE 1' ? [] : [authorizationId ?? null, observation.txHash, bindingKey!])));
      if (receipt) statements.push(statement(`INSERT INTO receipts (receipt_id,intent_hash,tx_hash,schema,issuer,key_id,outcome,receipt_json,signature) SELECT ?,?,?,?,?,?,?,?,?${guard} ON CONFLICT (receipt_id) DO NOTHING`, receipt.receiptId, receipt.intentHash, receipt.execution.txHash, receipt.schema, receipt.issuer, receipt.keyId, receipt.outcome, json(receipt), receipt.signature ?? null, ...(guard === ' WHERE 1' ? [] : [authorizationId ?? null, observation.txHash, bindingKey!])));
      if (claimAuthorization && bindingKey) statements.push(statement(`UPDATE execution_bindings SET observation_hash=COALESCE(observation_hash,?),receipt_id=COALESCE(receipt_id,?) WHERE execution_key=? AND authorization_id=?`, hashJson(observation), receipt?.receiptId ?? null, bindingKey, authorizationId ?? null));
      const results = await batch(statements);
      if (claimAuthorization && bindingKey) {
        const binding = await first<{ authorization_id: string; observation_hash: string | null; receipt_id: string | null }>('SELECT authorization_id,observation_hash,receipt_id FROM execution_bindings WHERE execution_key=?', bindingKey);
        if (binding && binding.authorization_id !== authorizationId) return { ok: false as const, code: 'EXECUTION_ALREADY_BOUND', winnerAuthorizationId: binding.authorization_id };
        if (!binding) return { ok: false as const, code: await first('SELECT 1 FROM authorizations WHERE authorization_id=?', authorizationId ?? null) ? 'AUTHORIZATION_ALREADY_USED' : 'AUTHORIZATION_NOT_FOUND' };
        if (!results[1]?.results.length) {
          const originalObservation = binding.observation_hash ? await first<{ observation_json: string }>('SELECT observation_json FROM execution_observations WHERE chain_id=? AND tx_hash=? AND observation_hash=? ORDER BY id DESC LIMIT 1', Number(observation.chainId), observation.txHash, binding.observation_hash) : await first<{ observation_json: string }>('SELECT observation_json FROM execution_observations WHERE chain_id=? AND tx_hash=? ORDER BY id DESC LIMIT 1', Number(observation.chainId), observation.txHash);
          const originalReceipt = binding.receipt_id ? await first<{ receipt_json: string }>('SELECT receipt_json FROM receipts WHERE receipt_id=?', binding.receipt_id) : authorizationId ? await first<{ receipt_json: string }>(`SELECT receipt_json FROM receipts WHERE tx_hash=? AND json_extract(receipt_json,'$.authorizationEvidence.authorization.authorizationId')=? ORDER BY created_at LIMIT 1`, observation.txHash, authorizationId) : undefined;
          if (originalReceipt) assertReceiptIdentity(persistedReceipt(originalReceipt.receipt_json), receipt ?? persistedReceipt(originalReceipt.receipt_json));
          return { ok: true as const, replay: true, observation: originalObservation ? persistedObservation(originalObservation.observation_json) as Observation : undefined, receipt: originalReceipt ? persistedReceipt(originalReceipt.receipt_json) as Receipt : null };
        }
      } else if (claimAuthorization && !results[0]?.results.length) {
        return { ok: false as const, code: await first('SELECT 1 FROM authorizations WHERE authorization_id=?', authorizationId ?? null) ? 'AUTHORIZATION_ALREADY_USED' : 'AUTHORIZATION_NOT_FOUND' };
      }
      if (receipt) {
        const stored = await first<{ receipt_json: string }>('SELECT receipt_json FROM receipts WHERE receipt_id=?', receipt.receiptId);
        if (stored) assertReceiptIdentity(persistedReceipt(stored.receipt_json), receipt);
      }
      return { ok: true as const, replay: false };
    },
    async saveReceipt(receipt: Receipt) {
      await run('INSERT INTO receipts (receipt_id,intent_hash,tx_hash,schema,issuer,key_id,outcome,receipt_json,signature) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(receipt_id) DO NOTHING', receipt.receiptId, receipt.intentHash, receipt.execution.txHash, receipt.schema, receipt.issuer, receipt.keyId, receipt.outcome, json(receipt), receipt.signature ?? null);
      const row = await first<{ receipt_json: string }>('SELECT receipt_json FROM receipts WHERE receipt_id=?', receipt.receiptId);
      const existing = row ? persistedReceipt(row.receipt_json) : null;
      assertReceiptIdentity(existing, receipt);
      return existing!;
    },
    async getReceipt(id: string) { const row = await first<{ receipt_json: string }>('SELECT receipt_json FROM receipts WHERE receipt_id=?', id); return row ? persistedReceipt(row.receipt_json) : null; },
    async getIdempotency<Response>(scope: string, key: string) {
      const row = await first<{ request_hash: string; response_json: string; expires_at: number }>('SELECT request_hash,response_json,expires_at FROM idempotency_records WHERE scope=? AND idempotency_key=?', scope, key);
      return row ? { requestHash: row.request_hash, response: persistedJson(row.response_json, 'idempotency response') as Response, expiresAt: Number(row.expires_at) } : undefined;
    },
    async reserveIdempotency<Response>({ scope, key, requestHash, response, expiresAt }: { scope: string; key: string; requestHash: string; response: Response; expiresAt: number }) {
      const saved = await first<{ response_json: string }>(`INSERT INTO idempotency_records (scope,idempotency_key,request_hash,response_json,expires_at) VALUES (?,?,?,?,?) ON CONFLICT(scope,idempotency_key) DO UPDATE SET request_hash=excluded.request_hash,response_json=excluded.response_json,expires_at=excluded.expires_at,created_at=unixepoch()*1000 WHERE idempotency_records.expires_at<=unixepoch()*1000 RETURNING response_json`, scope, key, requestHash, json(response), expiresAt);
      if (saved) return { replay: false, response };
      const existing = await this.getIdempotency<Response>(scope, key);
      if (!existing) throw new Error('Idempotency record disappeared during request');
      if (existing.requestHash !== requestHash) throw failed('IDEMPOTENCY_CONFLICT', 'Idempotency key was reused with a different request');
      return { replay: true, response: existing.response };
    },
    async enqueueJob(job: ObservationJob) {
      const idempotencyKey = job.idempotencyKey ?? `${job.input.chainId}:${job.input.txHash}`;
      const coalesceKey = job.coalesceKey ?? idempotencyKey;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const inserted = await first<JobRow>(`INSERT INTO observation_jobs (job_id,idempotency_key,coalesce_key,input_json,state,attempts,next_attempt_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING *`, job.jobId, idempotencyKey, coalesceKey, json(job.input), job.state, job.attempts, job.nextAttemptAt);
        if (inserted) return jobRecord(inserted);
        const existing = await first<JobRow>(`SELECT * FROM observation_jobs WHERE idempotency_key=? OR (coalesce_key=? AND state IN ('QUEUED','RUNNING','RETRY_WAIT')) ORDER BY CASE WHEN idempotency_key=? THEN 0 ELSE 1 END LIMIT 1`, idempotencyKey, coalesceKey, idempotencyKey);
        if (existing) return restoreJob(existing);
      }
      throw failed('JOB_ENQUEUE_CONFLICT', 'Observation job enqueue conflict could not be resolved');
    },
    async claimDueJobs(now: number, limit = 10, leaseDurationMs = 15 * 60_000) {
      const leaseToken = randomUUID();
      const rows = await all<JobRow>(`UPDATE observation_jobs SET state='RUNNING',attempts=attempts+1,lease_token=?,lease_expires_at=?,updated_at=? WHERE job_id IN (SELECT job_id FROM observation_jobs WHERE (state IN ('QUEUED','RETRY_WAIT') AND next_attempt_at<=?) OR (state='RUNNING' AND lease_expires_at<=?) ORDER BY COALESCE(lease_expires_at,next_attempt_at) LIMIT ?) RETURNING *`, leaseToken, now + leaseDurationMs, now, now, now, limit);
      return rows.map((row) => jobRecord(row, true));
    },
    async claimJob(jobId: string, now: number, leaseDurationMs = 15 * 60_000) {
      const row = await first<JobRow>(`UPDATE observation_jobs SET state='RUNNING',attempts=attempts+1,lease_token=?,lease_expires_at=?,updated_at=? WHERE job_id=? AND ((state IN ('QUEUED','RETRY_WAIT') AND next_attempt_at<=?) OR (state='RUNNING' AND lease_expires_at<=?)) RETURNING *`, randomUUID(), now + leaseDurationMs, now, jobId, now, now);
      return row ? jobRecord(row, true) : undefined;
    },
    async saveJob(job: ObservationJob) {
      const row = await first<{ job_id: string }>(`UPDATE observation_jobs SET state=?,attempts=?,next_attempt_at=?,observation_json=?,result_json=?,error_json=?,lease_token=NULL,lease_expires_at=NULL,updated_at=? WHERE job_id=? AND lease_token=? RETURNING job_id`, job.state, job.attempts, job.nextAttemptAt, json(job.observation), json(compactJobResult(job.result)), json(job.error), Date.now(), job.jobId, job.leaseToken ?? null);
      return row ? job : undefined;
    },
    async getJob(jobId: string) { const row = await first<JobRow>('SELECT * FROM observation_jobs WHERE job_id=?', jobId); return row ? restoreJob(row) : undefined; },
    async getJobStatus(jobId: string): Promise<ObservationJobStatus | undefined> {
      const row = await first<JobStatusRow>("SELECT job_id,state,attempts,next_attempt_at,JSON_EXTRACT(input_json,'$.authorizationId') AS authorization_id,JSON_EXTRACT(input_json,'$.txHash') AS tx_hash FROM observation_jobs WHERE job_id=?", jobId);
      return row ? { jobId: persistedStatus(row.job_id, 'job.jobId'), state: persistedStatus(row.state, 'job.state'), attempts: persistedCount(row.attempts, 'job.attempts'), nextAttemptAt: persistedCount(row.next_attempt_at, 'job.nextAttemptAt'), input: { txHash: persistedStatus(row.tx_hash, 'job.input.txHash'), ...(row.authorization_id == null ? {} : { authorizationId: persistedStatus(row.authorization_id, 'job.input.authorizationId') }) } } : undefined;
    },
    async health() { await first('SELECT 1'); return 'd1'; },
  };
  return store;
}

function d1ExecutionKey(authorization: AuthorizationRecord['authorization'], txHash: string) {
  return authorization.intent.executionProfile === 'priorseal.execution-profile.solana-transaction.v2'
    ? `solana:${txHash}`
    : `evm:${String(authorization.intent.chainId)}:${txHash.toLowerCase()}`;
}
