export type OAuthClient = { clientId: string; clientName: string; redirectUris: string[]; createdAt: number; expiresAt: number };
export type OAuthChallenge = { challengeHash: string; clientId: string; redirectUri: string; resource: string; state: string; codeChallenge: string; scope: string; walletType: 'evm' | 'solana'; address: string; message: string; createdAt: number; expiresAt: number; usedAt: number | null };
export type OAuthAuthorizationCode = { codeHash: string; clientId: string; accountId: string; redirectUri: string; resource: string; codeChallenge: string; scope: string; expiresAt: number; usedAt: number | null };
export type OAuthToken = { tokenHash: string; tokenType: 'access' | 'refresh'; clientId: string; accountId: string; resource: string; scope: string; familyId: string; issuedAt: number; expiresAt: number; revokedAt: number | null; replacedBy: string | null };

type ClientRow = { client_id: string; client_name: string; redirect_uris_json: string; created_at: number; expires_at: number };
type ChallengeRow = { challenge_hash: string; client_id: string; redirect_uri: string; resource: string; state: string; code_challenge: string; scope: string; wallet_type: 'evm' | 'solana'; address: string; message: string; created_at: number; expires_at: number; used_at: number | null };
type CodeRow = { code_hash: string; client_id: string; account_id: string; redirect_uri: string; resource: string; code_challenge: string; scope: string; expires_at: number; used_at: number | null };
type TokenRow = { token_hash: string; token_type: 'access' | 'refresh'; client_id: string; account_id: string; resource: string; scope: string; family_id: string; issued_at: number; expires_at: number; revoked_at: number | null; replaced_by: string | null };

const clientFromRow = (row: ClientRow): OAuthClient => ({ clientId: row.client_id, clientName: row.client_name, redirectUris: parseRedirectUris(row.redirect_uris_json), createdAt: Number(row.created_at), expiresAt: Number(row.expires_at) });
const challengeFromRow = (row: ChallengeRow): OAuthChallenge => ({ challengeHash: row.challenge_hash, clientId: row.client_id, redirectUri: row.redirect_uri, resource: row.resource, state: row.state, codeChallenge: row.code_challenge, scope: row.scope, walletType: row.wallet_type, address: row.address, message: row.message, createdAt: Number(row.created_at), expiresAt: Number(row.expires_at), usedAt: row.used_at == null ? null : Number(row.used_at) });
const codeFromRow = (row: CodeRow): OAuthAuthorizationCode => ({ codeHash: row.code_hash, clientId: row.client_id, accountId: row.account_id, redirectUri: row.redirect_uri, resource: row.resource, codeChallenge: row.code_challenge, scope: row.scope, expiresAt: Number(row.expires_at), usedAt: row.used_at == null ? null : Number(row.used_at) });
const tokenFromRow = (row: TokenRow): OAuthToken => ({ tokenHash: row.token_hash, tokenType: row.token_type, clientId: row.client_id, accountId: row.account_id, resource: row.resource, scope: row.scope, familyId: row.family_id, issuedAt: Number(row.issued_at), expiresAt: Number(row.expires_at), revokedAt: row.revoked_at == null ? null : Number(row.revoked_at), replacedBy: row.replaced_by });

export function createD1McpOAuthStore(database: D1Database) {
  if (!database?.prepare || !database?.batch) throw new TypeError('OAuth persistence requires a D1 database');
  const statement = (sql: string, ...values: (string | number | null)[]) => database.prepare(sql).bind(...values);
  const first = <T,>(sql: string, ...values: (string | number | null)[]) => statement(sql, ...values).first<T>();
  const run = (sql: string, ...values: (string | number | null)[]) => statement(sql, ...values).run();
  const tokenInsert = (token: OAuthToken) => statement(
    'INSERT INTO mcp_oauth_tokens (token_hash,token_type,client_id,account_id,resource,scope,family_id,issued_at,expires_at,revoked_at,replaced_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    token.tokenHash, token.tokenType, token.clientId, token.accountId, token.resource, token.scope, token.familyId, token.issuedAt, token.expiresAt, token.revokedAt, token.replacedBy,
  );

  return {
    async registerClient(client: OAuthClient) {
      await run(`INSERT INTO mcp_oauth_clients (client_id,client_name,redirect_uris_json,created_at,expires_at) VALUES (?,?,?,?,?)
        ON CONFLICT(client_id) DO UPDATE SET client_name=excluded.client_name,redirect_uris_json=excluded.redirect_uris_json,expires_at=MAX(mcp_oauth_clients.expires_at,excluded.expires_at)`, client.clientId, client.clientName, JSON.stringify(client.redirectUris), client.createdAt, client.expiresAt);
    },
    async getClient(clientId: string, now: number) {
      const row = await first<ClientRow>('SELECT * FROM mcp_oauth_clients WHERE client_id=? AND expires_at>? LIMIT 1', clientId, now);
      return row ? clientFromRow(row) : null;
    },
    async createChallenge(challenge: OAuthChallenge) {
      await run('INSERT INTO mcp_oauth_challenges (challenge_hash,client_id,redirect_uri,resource,state,code_challenge,scope,wallet_type,address,message,created_at,expires_at,used_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NULL)', challenge.challengeHash, challenge.clientId, challenge.redirectUri, challenge.resource, challenge.state, challenge.codeChallenge, challenge.scope, challenge.walletType, challenge.address, challenge.message, challenge.createdAt, challenge.expiresAt);
    },
    async consumeChallenge(challengeHash: string, now: number) {
      const row = await first<ChallengeRow>('SELECT * FROM mcp_oauth_challenges WHERE challenge_hash=? AND used_at IS NULL AND expires_at>? LIMIT 1', challengeHash, now);
      if (!row) return null;
      const result = await run('UPDATE mcp_oauth_challenges SET used_at=? WHERE challenge_hash=? AND used_at IS NULL AND expires_at>?', now, challengeHash, now);
      return result.meta.changes === 1 ? challengeFromRow({ ...row, used_at: now }) : null;
    },
    async createAuthorizationCode(code: OAuthAuthorizationCode) {
      await run('INSERT INTO mcp_oauth_codes (code_hash,client_id,account_id,redirect_uri,resource,code_challenge,scope,expires_at,used_at) VALUES (?,?,?,?,?,?,?,?,NULL)', code.codeHash, code.clientId, code.accountId, code.redirectUri, code.resource, code.codeChallenge, code.scope, code.expiresAt);
    },
    async getAuthorizationCode(codeHash: string, now: number) {
      const row = await first<CodeRow>('SELECT * FROM mcp_oauth_codes WHERE code_hash=? AND used_at IS NULL AND expires_at>? LIMIT 1', codeHash, now);
      return row ? codeFromRow(row) : null;
    },
    async consumeAuthorizationCode(codeHash: string, now: number) {
      const row = await first<CodeRow>('SELECT * FROM mcp_oauth_codes WHERE code_hash=? AND used_at IS NULL AND expires_at>? LIMIT 1', codeHash, now);
      if (!row) return null;
      const result = await run('UPDATE mcp_oauth_codes SET used_at=? WHERE code_hash=? AND used_at IS NULL AND expires_at>?', now, codeHash, now);
      return result.meta.changes === 1 ? codeFromRow({ ...row, used_at: now }) : null;
    },
    async createTokens(tokens: OAuthToken[]) {
      if (tokens.length !== 2 || tokens.some((token) => token.familyId !== tokens[0].familyId)) throw new TypeError('An OAuth grant must create one access and one refresh token');
      await database.batch(tokens.map(tokenInsert));
    },
    async getToken(tokenHash: string) {
      const row = await first<TokenRow>('SELECT * FROM mcp_oauth_tokens WHERE token_hash=? LIMIT 1', tokenHash);
      return row ? tokenFromRow(row) : null;
    },
    async rotateRefreshToken(previousHash: string, nextTokens: OAuthToken[], now: number) {
      if (nextTokens.length !== 2 || nextTokens.some((token) => token.tokenType !== 'access' && token.tokenType !== 'refresh')) throw new TypeError('OAuth refresh rotation requires an access and a refresh token');
      const [access, refresh] = nextTokens;
      const statements: D1PreparedStatement[] = [
        statement('UPDATE mcp_oauth_tokens SET revoked_at=?,replaced_by=? WHERE token_hash=? AND token_type=\'refresh\' AND revoked_at IS NULL AND expires_at>?', now, refresh.tokenHash, previousHash, now),
        statement(`INSERT INTO mcp_oauth_tokens (token_hash,token_type,client_id,account_id,resource,scope,family_id,issued_at,expires_at,revoked_at,replaced_by)
          SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM mcp_oauth_tokens WHERE token_hash=? AND revoked_at=? AND replaced_by=?)`, access.tokenHash, access.tokenType, access.clientId, access.accountId, access.resource, access.scope, access.familyId, access.issuedAt, access.expiresAt, access.revokedAt, access.replacedBy, previousHash, now, refresh.tokenHash),
        statement(`INSERT INTO mcp_oauth_tokens (token_hash,token_type,client_id,account_id,resource,scope,family_id,issued_at,expires_at,revoked_at,replaced_by)
          SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM mcp_oauth_tokens WHERE token_hash=? AND revoked_at=? AND replaced_by=?)`, refresh.tokenHash, refresh.tokenType, refresh.clientId, refresh.accountId, refresh.resource, refresh.scope, refresh.familyId, refresh.issuedAt, refresh.expiresAt, refresh.revokedAt, refresh.replacedBy, previousHash, now, refresh.tokenHash),
      ];
      await database.batch(statements);
      return Boolean(await first<TokenRow>('SELECT token_hash FROM mcp_oauth_tokens WHERE token_hash=?', access.tokenHash));
    },
    async revokeToken(tokenHash: string, now: number) {
      return (await run('UPDATE mcp_oauth_tokens SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL', now, tokenHash)).meta.changes === 1;
    },
    async revokeFamily(familyId: string, now: number) {
      await run('UPDATE mcp_oauth_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE family_id=?', now, familyId);
    },
    async revokeClientTokens(clientId: string, accountId: string, now: number) {
      await run('UPDATE mcp_oauth_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE client_id=? AND account_id=?', now, clientId, accountId);
    },
  };
}

export async function pruneExpiredMcpOAuthRecords(database: D1Database, now: number, limit = 250) {
  const batchSize = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 500) : 250;
  const statement = (sql: string) => database.prepare(sql).bind(now, batchSize);
  const results = await database.batch([
    statement('DELETE FROM mcp_oauth_tokens WHERE rowid IN (SELECT rowid FROM mcp_oauth_tokens WHERE expires_at<=? ORDER BY expires_at LIMIT ?)'),
    statement('DELETE FROM mcp_oauth_codes WHERE rowid IN (SELECT rowid FROM mcp_oauth_codes WHERE expires_at<=? ORDER BY expires_at LIMIT ?)'),
    statement('DELETE FROM mcp_oauth_challenges WHERE rowid IN (SELECT rowid FROM mcp_oauth_challenges WHERE expires_at<=? ORDER BY expires_at LIMIT ?)'),
    statement('DELETE FROM mcp_oauth_clients WHERE rowid IN (SELECT rowid FROM mcp_oauth_clients WHERE expires_at<=? ORDER BY expires_at LIMIT ?)'),
  ]);
  return results.reduce((sum, result) => sum + result.meta.changes, 0);
}

function parseRedirectUris(value: string): string[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || parsed.length > 10 || parsed.some((uri) => typeof uri !== 'string')) throw new TypeError('Stored OAuth redirect URIs are invalid');
  return parsed;
}
