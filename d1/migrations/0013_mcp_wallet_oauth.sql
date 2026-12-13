-- DCR clients and short-lived OAuth grants for wallet-backed PriorSeal MCP.
-- Only SHA-256 digests of authorization codes and bearer tokens are persisted.
CREATE TABLE mcp_oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_name TEXT NOT NULL,
  redirect_uris_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX mcp_oauth_clients_expiry_idx ON mcp_oauth_clients(expires_at);

CREATE TABLE mcp_oauth_challenges (
  challenge_hash TEXT PRIMARY KEY CHECK (length(challenge_hash) = 64),
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  resource TEXT NOT NULL,
  state TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  scope TEXT NOT NULL,
  wallet_type TEXT NOT NULL CHECK (wallet_type IN ('evm','solana')),
  address TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE INDEX mcp_oauth_challenges_expiry_idx ON mcp_oauth_challenges(expires_at);
CREATE INDEX mcp_oauth_challenges_client_idx ON mcp_oauth_challenges(client_id, created_at);

CREATE TABLE mcp_oauth_codes (
  code_hash TEXT PRIMARY KEY CHECK (length(code_hash) = 64),
  client_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES agent_meter_accounts(account_id),
  redirect_uri TEXT NOT NULL,
  resource TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  scope TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE INDEX mcp_oauth_codes_expiry_idx ON mcp_oauth_codes(expires_at);

CREATE TABLE mcp_oauth_tokens (
  token_hash TEXT PRIMARY KEY CHECK (length(token_hash) = 64),
  token_type TEXT NOT NULL CHECK (token_type IN ('access','refresh')),
  client_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES agent_meter_accounts(account_id),
  resource TEXT NOT NULL,
  scope TEXT NOT NULL,
  family_id TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  replaced_by TEXT
);
CREATE INDEX mcp_oauth_tokens_expiry_idx ON mcp_oauth_tokens(expires_at);
CREATE INDEX mcp_oauth_tokens_family_idx ON mcp_oauth_tokens(family_id);
CREATE INDEX mcp_oauth_tokens_access_idx ON mcp_oauth_tokens(token_hash, token_type, expires_at, revoked_at);

UPDATE priorseal_schema_capabilities SET version = 13 WHERE capability = 'cloudflare-runtime';
