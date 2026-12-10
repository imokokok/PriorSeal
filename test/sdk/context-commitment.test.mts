import test from 'node:test'
import assert from 'node:assert/strict'

import { matchContextCommitment, matchUniqueContextCommitment } from '../../sdk/dist/index.js'
import type { ContextCommitment } from '../../sdk/dist/index.js'

const externalEvidence: ContextCommitment = {
  namespace: 'external.decision-evidence.v1',
  algorithm: 'keccak256',
  digest: `0x${'a'.repeat(64)}`,
}

test('matches a namespaced external evidence digest without interpreting its semantics', () => {
  const result = matchContextCommitment(
    { contextCommitments: [externalEvidence] },
    { ...externalEvidence, digest: externalEvidence.digest.toUpperCase().replace('0X', '0x') },
  )
  assert.deepEqual(result, { matched: true, code: 'OK', commitment: externalEvidence })
})

test('distinguishes missing, algorithm, and digest mismatches', () => {
  assert.equal(
    matchContextCommitment({ contextCommitments: [] }, externalEvidence).code,
    'CONTEXT_COMMITMENT_MISSING',
  )
  assert.equal(
    matchContextCommitment(
      { contextCommitments: [{ ...externalEvidence, algorithm: 'sha256' }] },
      externalEvidence,
    ).code,
    'CONTEXT_COMMITMENT_ALGORITHM_MISMATCH',
  )
  assert.equal(
    matchContextCommitment(
      { contextCommitments: [{ ...externalEvidence, digest: `0x${'b'.repeat(64)}` }] },
      externalEvidence,
    ).code,
    'CONTEXT_COMMITMENT_DIGEST_MISMATCH',
  )
})

test('strict matching rejects an ambiguous namespace without interpreting it', () => {
  const intent = {
    contextCommitments: [externalEvidence, { ...externalEvidence, digest: `0x${'b'.repeat(64)}` }],
  }

  assert.equal(matchContextCommitment(intent, externalEvidence).code, 'OK')
  assert.deepEqual(matchUniqueContextCommitment(intent, externalEvidence), {
    matched: false,
    code: 'CONTEXT_COMMITMENT_AMBIGUOUS',
    commitment: null,
  })
})
