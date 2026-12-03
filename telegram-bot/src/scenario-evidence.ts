type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Keep the signed account-read status consistent with the accompanying read payload. */
export function accountReadMatchesEvidence(
  expectedAddressHash: string | null,
  accountRead: JsonRecord | null,
  evidenceContract: JsonRecord | null
): boolean {
  if (!evidenceContract) return expectedAddressHash === null && accountRead === null
  if (expectedAddressHash === null) {
    return accountRead === null && evidenceContract.accountState === 'not_read'
  }
  if (!accountRead || accountRead.addressHash !== expectedAddressHash) return false
  if (accountRead.status === 'observed') return evidenceContract.accountState === 'public_read'
  if (accountRead.status === 'unavailable') return evidenceContract.accountState === 'unavailable'
  return false
}
