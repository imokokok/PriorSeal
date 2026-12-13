import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { privateKeyToAccount } from 'viem/accounts';
import { createMcpWalletOAuth, PRIORSEAL_MCP_RESOURCE, type WalletOAuthStore } from '../../src/application/auth/mcp-wallet-oauth.mjs';
import { createD1McpOAuthStore, pruneExpiredMcpOAuthRecords, type OAuthAuthorizationCode, type OAuthChallenge, type OAuthClient, type OAuthToken } from '../../src/infrastructure/persistence/d1-mcp-oauth-store.mjs';
import { testD1 } from '../support/d1.mjs';

test('wallet OAuth provisions a wallet account, enforces PKCE, binds resource and rotates refresh tokens', async () => {
  let now = 1_800_000_000_000;
  const store = createMemoryOAuthStore();
  const account = privateKeyToAccount(`0x${'11'.repeat(32)}`);
  const provisionedAccounts: string[] = [];
  const oauth = createMcpWalletOAuth({ store: store as unknown as WalletOAuthStore, now: () => now, createWalletAccount: async (accountId) => { provisionedAccounts.push(accountId); } });
  const client = await oauth.registerClient({
    client_name: 'PriorSeal test Agent',
    redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
    response_types: ['code'],
    grant_types: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_method: 'none',
  });
  const repeatedClient = await oauth.registerClient({ client_name: 'PriorSeal test Agent', redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'], response_types: ['code'], grant_types: ['authorization_code', 'refresh_token'], token_endpoint_auth_method: 'none' });
  assert.equal(repeatedClient.client_id, client.client_id, 'identical DCR registrations reuse their persisted client identity');
  const verifier = 'test-code-verifier-that-is-long-enough-for-pkce-0001';
  const codeChallenge = createHash('sha256').update(verifier).digest('base64url');
  const authRequest = {
    client_id: client.client_id,
    redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
    response_type: 'code',
    code_challenge_method: 'S256',
    code_challenge: codeChallenge,
    state: 'state-value-42',
    resource: PRIORSEAL_MCP_RESOURCE,
    scope: 'priorseal:read priorseal:act',
  };
  const challenge = await oauth.createWalletChallenge({ ...authRequest, wallet_type: 'evm', address: account.address });
  assert.match(challenge.message, /does not authorize or submit a blockchain transaction/);
  const signature = await account.signMessage({ message: challenge.message });
  const approval = await oauth.approveWalletChallenge({ challenge_id: challenge.challenge_id, signature });
  const redirect = new URL(approval.redirect_uri);
  assert.equal(redirect.searchParams.get('state'), authRequest.state);
  assert.equal(redirect.searchParams.get('iss'), 'https://priorseal.xyz');
  assert.equal(provisionedAccounts.length, 1);

  const wrongVerifierRequest = new URLSearchParams({ grant_type: 'authorization_code', client_id: client.client_id, code: redirect.searchParams.get('code')!, redirect_uri: authRequest.redirect_uri, code_verifier: `${verifier}x`, resource: PRIORSEAL_MCP_RESOURCE });
  await assert.rejects(oauth.exchangeToken(wrongVerifierRequest), (error: unknown) => isOAuthError(error, 'invalid_grant'));
  const tokenRequest = new URLSearchParams({ grant_type: 'authorization_code', client_id: client.client_id, code: redirect.searchParams.get('code')!, redirect_uri: authRequest.redirect_uri, code_verifier: verifier, resource: PRIORSEAL_MCP_RESOURCE });
  const initial = await oauth.exchangeToken(tokenRequest);
  assert.equal(initial.token_type, 'Bearer');
  assert.equal(initial.expires_in, 3600);
  assert.ok(initial.access_token);
  assert.ok(initial.refresh_token);
  const principal = await oauth.authenticateAccessToken(initial.access_token);
  assert.equal(principal?.resource, PRIORSEAL_MCP_RESOURCE);
  assert.deepEqual(principal?.scopes, ['priorseal:read', 'priorseal:act']);

  now += 60_000;
  const refresh = await oauth.exchangeToken(new URLSearchParams({ grant_type: 'refresh_token', client_id: client.client_id, refresh_token: initial.refresh_token }));
  assert.ok(await oauth.authenticateAccessToken(refresh.access_token));
  await assert.rejects(oauth.exchangeToken(new URLSearchParams({ grant_type: 'refresh_token', client_id: client.client_id, refresh_token: initial.refresh_token })), (error: unknown) => isOAuthError(error, 'invalid_grant'));
  assert.equal(await oauth.authenticateAccessToken(refresh.access_token), null, 'refresh token reuse revokes its family');
  await assert.rejects(oauth.approveWalletChallenge({ challenge_id: challenge.challenge_id, signature }), (error: unknown) => isOAuthError(error, 'invalid_grant'));
});

test('wallet OAuth rejects unregistered redirect URIs and non-S256 authorization requests', async () => {
  const oauth = createMcpWalletOAuth({ store: createMemoryOAuthStore() as unknown as WalletOAuthStore, createWalletAccount: async () => {} });
  const client = await oauth.registerClient({ redirect_uris: ['https://chatgpt.com/callback'] });
  const request = { client_id: client.client_id, redirect_uri: 'https://attacker.example/callback', response_type: 'code', code_challenge_method: 'plain', code_challenge: 'x', state: 'state', resource: PRIORSEAL_MCP_RESOURCE, wallet_type: 'evm', address: `0x${'11'.repeat(20)}` };
  await assert.rejects(oauth.createWalletChallenge(request), (error: unknown) => isOAuthError(error, 'invalid_request'));
});

test('D1 OAuth persistence consumes one-time challenges and codes, rotates tokens, and prunes bounded expiry rows', async () => {
  const fixture = testD1();
  try {
    const store = createD1McpOAuthStore(fixture.database);
    const now = 1_800_000_000_000;
    const client: OAuthClient = { clientId: `psac_${'c'.repeat(43)}`, clientName: 'D1 OAuth test', redirectUris: ['https://chatgpt.com/callback'], createdAt: now, expiresAt: now + 60_000 };
    await store.registerClient(client);
    assert.deepEqual(await store.getClient(client.clientId, now), client);
    await store.registerClient({ ...client, expiresAt: now + 120_000 });
    assert.equal((await store.getClient(client.clientId, now))?.expiresAt, now + 120_000);
    const accountId = `wallet-${'a'.repeat(64)}`;
    await fixture.database.prepare('INSERT INTO agent_meter_accounts (account_id,credential_hash,provisioned_credits,remaining_credits,status) VALUES (?,?,?,?,?)')
      .bind(accountId, 'b'.repeat(64), 0, 0, 'active').run();
    const challenge: OAuthChallenge = { challengeHash: '1'.repeat(64), clientId: client.clientId, redirectUri: client.redirectUris[0]!, resource: PRIORSEAL_MCP_RESOURCE, state: 'state', codeChallenge: 'challenge', scope: 'priorseal:act', walletType: 'evm', address: `0x${'1'.repeat(40)}`, message: 'PriorSeal login', createdAt: now, expiresAt: now + 5_000, usedAt: null };
    await store.createChallenge(challenge);
    assert.equal((await store.consumeChallenge(challenge.challengeHash, now))?.usedAt, now);
    assert.equal(await store.consumeChallenge(challenge.challengeHash, now), null);
    const code: OAuthAuthorizationCode = { codeHash: '2'.repeat(64), clientId: client.clientId, accountId, redirectUri: client.redirectUris[0]!, resource: PRIORSEAL_MCP_RESOURCE, codeChallenge: challenge.codeChallenge, scope: challenge.scope, expiresAt: now + 5_000, usedAt: null };
    await store.createAuthorizationCode(code);
    assert.equal((await store.getAuthorizationCode(code.codeHash, now))?.accountId, accountId);
    assert.equal((await store.consumeAuthorizationCode(code.codeHash, now))?.usedAt, now);
    assert.equal(await store.consumeAuthorizationCode(code.codeHash, now), null);
    const initial: OAuthToken[] = [token('3', 'access', client, accountId, now), token('4', 'refresh', client, accountId, now)];
    await store.createTokens(initial);
    const next: OAuthToken[] = [token('5', 'access', client, accountId, now + 1), token('6', 'refresh', client, accountId, now + 1)];
    assert.equal(await store.rotateRefreshToken(initial[1]!.tokenHash, next, now + 1), true);
    assert.equal((await store.getToken(initial[1]!.tokenHash))?.revokedAt, now + 1);
    assert.equal((await store.getToken(next[0]!.tokenHash))?.tokenType, 'access');
    await store.revokeFamily(next[0]!.familyId, now + 2);
    assert.equal((await store.getToken(next[1]!.tokenHash))?.revokedAt, now + 2);
    assert.equal(await pruneExpiredMcpOAuthRecords(fixture.database, now + 60_000), 4);
  } finally { fixture.sqlite.close(); }
});

function createMemoryOAuthStore() {
  const clients = new Map<string, OAuthClient>();
  const challenges = new Map<string, OAuthChallenge>();
  const codes = new Map<string, OAuthAuthorizationCode>();
  const tokens = new Map<string, OAuthToken>();
  return {
    async registerClient(client: OAuthClient) { clients.set(client.clientId, client); },
    async getClient(clientId: string, now: number) { const client = clients.get(clientId); return client && client.expiresAt > now ? client : null; },
    async createChallenge(challenge: OAuthChallenge) { challenges.set(challenge.challengeHash, challenge); },
    async consumeChallenge(hash: string, now: number) { const challenge = challenges.get(hash); if (!challenge || challenge.usedAt !== null || challenge.expiresAt <= now) return null; challenge.usedAt = now; return { ...challenge }; },
    async createAuthorizationCode(code: OAuthAuthorizationCode) { codes.set(code.codeHash, code); },
    async getAuthorizationCode(hash: string, now: number) { const code = codes.get(hash); return code && code.usedAt === null && code.expiresAt > now ? code : null; },
    async consumeAuthorizationCode(hash: string, now: number) { const code = codes.get(hash); if (!code || code.usedAt !== null || code.expiresAt <= now) return null; code.usedAt = now; return { ...code }; },
    async createTokens(created: OAuthToken[]) { for (const token of created) tokens.set(token.tokenHash, token); },
    async getToken(hash: string) { return tokens.get(hash) ?? null; },
    async rotateRefreshToken(previousHash: string, next: OAuthToken[], now: number) { const previous = tokens.get(previousHash); if (!previous || previous.revokedAt !== null || previous.expiresAt <= now) return false; previous.revokedAt = now; previous.replacedBy = next.find((token) => token.tokenType === 'refresh')!.tokenHash; for (const token of next) tokens.set(token.tokenHash, token); return true; },
    async revokeToken(hash: string, now: number) { const token = tokens.get(hash); if (!token || token.revokedAt !== null) return false; token.revokedAt = now; return true; },
    async revokeFamily(familyId: string, now: number) { for (const token of tokens.values()) if (token.familyId === familyId) token.revokedAt ??= now; },
    async revokeClientTokens(clientId: string, accountId: string, now: number) { for (const token of tokens.values()) if (token.clientId === clientId && token.accountId === accountId) token.revokedAt ??= now; },
  };
}

function isOAuthError(value: unknown, code: string) { return value instanceof Error && 'oauthError' in value && (value as Error & { oauthError: string }).oauthError === code; }

function token(seed: string, tokenType: OAuthToken['tokenType'], client: OAuthClient, accountId: string, issuedAt: number): OAuthToken {
  return { tokenHash: seed.repeat(64), tokenType, clientId: client.clientId, accountId, resource: PRIORSEAL_MCP_RESOURCE, scope: 'priorseal:act', familyId: 'family-1', issuedAt, expiresAt: issuedAt + 60_000, revokedAt: null, replacedBy: null };
}
