CREATE TABLE execution_bindings (
  execution_key TEXT PRIMARY KEY,
  authorization_id TEXT NOT NULL REFERENCES authorizations(authorization_id),
  chain_id TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  observation_hash TEXT,
  receipt_id TEXT REFERENCES receipts(receipt_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE execution_binding_conflicts (
  execution_key TEXT NOT NULL,
  winner_authorization_id TEXT NOT NULL REFERENCES authorizations(authorization_id),
  claimant_authorization_id TEXT NOT NULL REFERENCES authorizations(authorization_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (execution_key, claimant_authorization_id)
);

WITH candidates AS (
  SELECT
    CASE
      WHEN authorization_json->'intent'->>'executionProfile' = 'priorseal.execution-profile.solana-transaction.v2'
        THEN 'solana:' || bound_tx_hash
      ELSE 'evm:' || lower(authorization_json->'intent'->>'chainId') || ':' || lower(bound_tx_hash)
    END AS execution_key,
    authorization_id,
    authorization_json->'intent'->>'chainId' AS chain_id,
    bound_tx_hash AS tx_hash,
    created_at,
    row_number() OVER (
      PARTITION BY CASE
        WHEN authorization_json->'intent'->>'executionProfile' = 'priorseal.execution-profile.solana-transaction.v2'
          THEN 'solana:' || bound_tx_hash
        ELSE 'evm:' || lower(authorization_json->'intent'->>'chainId') || ':' || lower(bound_tx_hash)
      END
      ORDER BY created_at, authorization_id
    ) AS claim_order
  FROM authorizations
  WHERE bound_tx_hash IS NOT NULL
)
INSERT INTO execution_bindings (execution_key, authorization_id, chain_id, tx_hash)
SELECT execution_key, authorization_id, chain_id, tx_hash
FROM candidates
WHERE claim_order = 1;

WITH candidates AS (
  SELECT
    CASE
      WHEN authorization_json->'intent'->>'executionProfile' = 'priorseal.execution-profile.solana-transaction.v2'
        THEN 'solana:' || bound_tx_hash
      ELSE 'evm:' || lower(authorization_json->'intent'->>'chainId') || ':' || lower(bound_tx_hash)
    END AS execution_key,
    authorization_id,
    row_number() OVER (
      PARTITION BY CASE
        WHEN authorization_json->'intent'->>'executionProfile' = 'priorseal.execution-profile.solana-transaction.v2'
          THEN 'solana:' || bound_tx_hash
        ELSE 'evm:' || lower(authorization_json->'intent'->>'chainId') || ':' || lower(bound_tx_hash)
      END
      ORDER BY created_at, authorization_id
    ) AS claim_order,
    first_value(authorization_id) OVER (
      PARTITION BY CASE
        WHEN authorization_json->'intent'->>'executionProfile' = 'priorseal.execution-profile.solana-transaction.v2'
          THEN 'solana:' || bound_tx_hash
        ELSE 'evm:' || lower(authorization_json->'intent'->>'chainId') || ':' || lower(bound_tx_hash)
      END
      ORDER BY created_at, authorization_id
    ) AS winner_authorization_id
  FROM authorizations
  WHERE bound_tx_hash IS NOT NULL
)
INSERT INTO execution_binding_conflicts (execution_key, winner_authorization_id, claimant_authorization_id)
SELECT execution_key, winner_authorization_id, authorization_id
FROM candidates
WHERE claim_order > 1;
