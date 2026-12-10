export const proofSequence = [
  {
    number: '01',
    title: 'Propose',
    body: 'An Agent runtime proposes an exact chain action, including its executor, recipient, asset, amount, validity window and any constrained call fields.',
  },
  {
    number: '02',
    title: 'Authorize',
    body: 'The user reviews and approves the canonical intent with EIP-712, an ERC-1271 smart wallet, or a supported Solana authorization.',
  },
  {
    number: '03',
    title: 'Timestamp',
    body: 'Use independent time evidence: an RFC 3161 timestamp, witness quorum, or EVM anchor. Issuer-only acceptance has a narrower proof scope.',
  },
  {
    number: '04',
    title: 'Observe',
    body: 'PriorSeal records an identified EVM transaction while preserving source, finality and uncertainty.',
  },
  {
    number: '05',
    title: 'Bind',
    body: 'Deterministic rules compare signed authority with observed execution and return durable reason codes.',
  },
  {
    number: '06',
    title: 'Verify',
    body: 'Export a signed receipt and check it with independently confirmed keys. Some proof modes require additional chain-state checks.',
  },
] as const

export const audiences = [
  {
    label: 'Agent developers',
    text: 'Give an Agent one explicit action boundary without giving it a blank check or a transaction-signing key.',
  },
  {
    label: 'Agent runtime operators',
    text: 'Connect a user-approved action, its execution result and any external decision evidence the Agent uses.',
  },
  {
    label: 'Agent integration owners',
    text: 'Give the Agent a portable record that users and independent reviewers can inspect.',
  },
] as const

export const boundaries = [
  ['Artifact integrity & authority', 'CAN ESTABLISH', 'Local verification can recompute the receipt and check its signatures against independently selected trust. It establishes only the claims covered by those artifacts and keys.'],
  ['Cross-evidence binding', 'CAN ESTABLISH', 'A signed context commitment can bind an exact external digest. A supported review can match oracle assessments from Insight or other external evidence without merging trust roots or business semantics.'],
  ['Observed execution & compliance', 'CAN ESTABLISH', 'PriorSeal can correlate an observed EVM transaction with signed constraints and report execution state separately from authorization compliance.'],
  ['External decision use', 'SEPARATE EVIDENCE', 'A commitment does not prove that another application read a decision or placed every signer path behind it. That requires separately reviewed integration evidence.'],
] as const

export const receiptLines = [
  ['authorization', 'auth_5e91…c20a'],
  ['authorizer', 'eip712 / 0x71…09f4'],
  ['timestamp', 'RFC 3161 / VERIFIED'],
  ['execution', 'eip155:8453 / 0xa8…d120'],
  ['binding', 'BOUND / 0 exceptions'],
  ['outcome', 'COMPLETED'],
] as const
