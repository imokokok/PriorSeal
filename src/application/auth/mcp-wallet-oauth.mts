import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify as verifyEd25519 } from 'node:crypto';
import { verifyMessage } from 'viem';
import { decodeBase58, isSolanaPublicKey } from '../../domain/solana.mjs';
import type { OAuthToken } from '../../infrastructure/persistence/d1-mcp-oauth-store.mjs';

export const PRIORSEAL_MCP_RESOURCE = 'https://priorseal.xyz/mcp';
export const PRIORSEAL_OAUTH_ISSUER = 'https://priorseal.xyz';
export const PRIORSEAL_OAUTH_SCOPES = ['priorseal:read', 'priorseal:act'] as const;
const CLIENT_LIFETIME_MS = 5 * 365 * 24 * 60 * 60 * 1000;
const CHALLENGE_LIFETIME_MS = 5 * 60 * 1000;
const CODE_LIFETIME_MS = 5 * 60 * 1000;
const ACCESS_LIFETIME_SECONDS = 60 * 60;
const REFRESH_LIFETIME_SECONDS = 30 * 24 * 60 * 60;

export type OAuthPrincipal = { accountId: string; clientId: string; resource: string; scopes: string[]; familyId: string };
export type WalletOAuthStore = ReturnType<typeof import('../../infrastructure/persistence/d1-mcp-oauth-store.mjs').createD1McpOAuthStore>;

export class McpOAuthAccessError extends Error {
  readonly code: string;
  constructor(readonly oauthError: 'invalid_token' | 'insufficient_scope', message: string, readonly scopes: string[] = []) { super(message); this.name = 'McpOAuthAccessError'; this.code = oauthError; }
}

export class WalletOAuthError extends Error {
  constructor(readonly oauthError: string, message: string, readonly status = 400) { super(message); this.name = 'WalletOAuthError'; }
}

export function createMcpWalletOAuth({ store, createWalletAccount, now = () => Date.now() }: { store: WalletOAuthStore; createWalletAccount: (accountId: string) => Promise<unknown>; now?: () => number }) {
  const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
  const randomToken = (prefix: 'psacode' | 'psach') => `${prefix}_${randomBytes(32).toString('base64url')}`;
  const requireClient = async (clientId: string) => {
    if (!/^psac_[A-Za-z0-9_-]{40,}$/.test(clientId)) throw new WalletOAuthError('invalid_client', 'OAuth client was not found', 401);
    const client = await store.getClient(clientId, now());
    if (!client) throw new WalletOAuthError('invalid_client', 'OAuth client was not found', 401);
    return client;
  };

  return {
    async registerClient(value: unknown) {
      if (!isRecord(value) || !Array.isArray(value.redirect_uris) || value.redirect_uris.length < 1 || value.redirect_uris.length > 10 || value.redirect_uris.some((uri) => typeof uri !== 'string' || uri.length > 2_048 || !validRedirectUri(uri))) {
        throw new WalletOAuthError('invalid_client_metadata', 'Register one to ten valid HTTPS redirect URIs');
      }
      const grantTypes = value.grant_types === undefined ? ['authorization_code', 'refresh_token'] : value.grant_types;
      const responseTypes = value.response_types === undefined ? ['code'] : value.response_types;
      if (!isStringArray(grantTypes) || !grantTypes.includes('authorization_code') || grantTypes.some((item) => !['authorization_code', 'refresh_token'].includes(item))
        || !isStringArray(responseTypes) || responseTypes.length !== 1 || responseTypes[0] !== 'code'
        || (value.token_endpoint_auth_method !== undefined && value.token_endpoint_auth_method !== 'none')) {
        throw new WalletOAuthError('invalid_client_metadata', 'Only public authorization-code clients with PKCE are supported');
      }
      const redirectUris = [...new Set(value.redirect_uris as string[])].sort();
      const clientName = typeof value.client_name === 'string' && value.client_name.trim() ? value.client_name.trim().slice(0, 128) : 'PriorSeal MCP client';
      const clientId = `psac_${sha256(JSON.stringify({ clientName, redirectUris }))}`;
      await store.registerClient({ clientId, clientName, redirectUris, createdAt: now(), expiresAt: now() + CLIENT_LIFETIME_MS });
      return { client_id: clientId, client_name: clientName, redirect_uris: redirectUris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', client_id_issued_at: Math.floor(now() / 1000), client_id_expires_at: Math.floor((now() + CLIENT_LIFETIME_MS) / 1000) };
    },

    async createWalletChallenge(value: unknown) {
      if (!isRecord(value)) throw new WalletOAuthError('invalid_request', 'Wallet sign-in request must be an object');
      const clientId = string(value.client_id, 'client_id', 256);
      const client = await requireClient(clientId);
      const redirectUri = string(value.redirect_uri, 'redirect_uri', 2048);
      if (!client.redirectUris.includes(redirectUri)) throw new WalletOAuthError('invalid_request', 'redirect_uri is not registered for this OAuth client');
      if (value.response_type !== 'code' || value.code_challenge_method !== 'S256') throw new WalletOAuthError('invalid_request', 'Authorization code with S256 PKCE is required');
      const codeChallenge = string(value.code_challenge, 'code_challenge', 128);
      if (!/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge)) throw new WalletOAuthError('invalid_request', 'code_challenge is invalid');
      const state = string(value.state, 'state', 512);
      const resource = string(value.resource, 'resource', 512);
      if (!isAllowedResource(resource)) throw new WalletOAuthError('invalid_target', 'The requested OAuth resource is not served by PriorSeal');
      if (value.wallet_type !== 'evm' && value.wallet_type !== 'solana') throw new WalletOAuthError('invalid_request', 'Choose a supported EVM or Solana wallet');
      const walletType = value.wallet_type;
      const rawAddress = string(value.address, 'address', 128);
      const address = normalizeAddress(walletType, rawAddress);
      const scopes = parseScopes(typeof value.scope === 'string' ? value.scope : PRIORSEAL_OAUTH_SCOPES.join(' '));
      const issuedAt = now();
      const expiresAt = issuedAt + CHALLENGE_LIFETIME_MS;
      const challengeId = randomToken('psach');
      const nonce = randomBytes(32).toString('base64url');
      const message = [
        'PriorSeal wallet sign-in',
        'Domain: priorseal.xyz',
        'URI: https://priorseal.xyz/oauth/authorize',
        `Wallet: ${walletType}`,
        `Address: ${address}`,
        `OAuth client: ${client.clientName}`,
        `Redirect URI: ${redirectUri}`,
        `Resource: ${resource}`,
        `Scopes: ${scopes.join(' ')}`,
        `Nonce: ${nonce}`,
        `Issued At: ${new Date(issuedAt).toISOString()}`,
        `Expiration Time: ${new Date(expiresAt).toISOString()}`,
        '',
        'Sign to create or access a PriorSeal service account. This signature does not authorize or submit a blockchain transaction.',
      ].join('\n');
      await store.createChallenge({ challengeHash: sha256(challengeId), clientId, redirectUri, resource, state, codeChallenge, scope: scopes.join(' '), walletType, address, message, createdAt: issuedAt, expiresAt, usedAt: null });
      return { challenge_id: challengeId, message, expires_at: new Date(expiresAt).toISOString() };
    },

    async approveWalletChallenge(value: unknown) {
      if (!isRecord(value)) throw new WalletOAuthError('invalid_request', 'Wallet approval must be an object');
      const challengeId = string(value.challenge_id, 'challenge_id', 256);
      const signature = string(value.signature, 'signature', 1024);
      const challenge = await store.consumeChallenge(sha256(challengeId), now());
      if (!challenge) throw new WalletOAuthError('invalid_grant', 'Wallet sign-in challenge expired or was already used');
      const valid = await verifyWalletSignature(challenge.walletType, challenge.address, challenge.message, signature);
      if (!valid) throw new WalletOAuthError('invalid_grant', 'Wallet signature does not match this sign-in request');
      const accountId = `wallet-${sha256(`${challenge.walletType}:${challenge.address}`)}`;
      await createWalletAccount(accountId);
      const code = randomToken('psacode');
      await store.createAuthorizationCode({ codeHash: sha256(code), clientId: challenge.clientId, accountId, redirectUri: challenge.redirectUri, resource: challenge.resource, codeChallenge: challenge.codeChallenge, scope: challenge.scope, expiresAt: now() + CODE_LIFETIME_MS, usedAt: null });
      const redirect = new URL(challenge.redirectUri);
      redirect.searchParams.set('code', code);
      redirect.searchParams.set('state', challenge.state);
      redirect.searchParams.set('iss', PRIORSEAL_OAUTH_ISSUER);
      return { redirect_uri: redirect.toString() };
    },

    async exchangeToken(value: URLSearchParams) {
      if (value.has('client_secret') || value.has('client_assertion')) throw new WalletOAuthError('invalid_client', 'PriorSeal accepts public OAuth clients without client secrets', 401);
      const grantType = value.get('grant_type');
      if (grantType === 'authorization_code') return exchangeAuthorizationCode(value);
      if (grantType === 'refresh_token') return exchangeRefreshToken(value);
      throw new WalletOAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token');
    },

    async authenticateAccessToken(rawToken: string): Promise<OAuthPrincipal | null> {
      if (!/^psat_[A-Za-z0-9_-]{40,}$/.test(rawToken)) return null;
      const token = await store.getToken(sha256(rawToken));
      if (!token || token.tokenType !== 'access' || token.revokedAt !== null || token.expiresAt <= now() || !isAllowedResource(token.resource)) return null;
      return { accountId: token.accountId, clientId: token.clientId, resource: token.resource, scopes: parseScopes(token.scope), familyId: token.familyId };
    },

    async revokeToken(value: URLSearchParams) {
      const rawToken = value.get('token');
      if (!rawToken || rawToken.length > 512) return;
      const token = await store.getToken(sha256(rawToken));
      if (token) await store.revokeFamily(token.familyId, now());
    },
  };

  async function exchangeAuthorizationCode(value: URLSearchParams) {
    const clientId = requiredParam(value, 'client_id');
    await requireClient(clientId);
    const code = requiredParam(value, 'code');
    const redirectUri = requiredParam(value, 'redirect_uri');
    const verifier = requiredParam(value, 'code_verifier');
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw new WalletOAuthError('invalid_grant', 'code_verifier is invalid');
    const resource = requiredParam(value, 'resource');
    const codeHash = sha256(code);
    const record = await store.getAuthorizationCode(codeHash, now());
    if (!record || record.clientId !== clientId || record.redirectUri !== redirectUri || record.resource !== resource || !isAllowedResource(resource)) throw new WalletOAuthError('invalid_grant', 'Authorization code, redirect URI, or resource is invalid or expired');
    if (!constantStringEqual(pkceChallenge(verifier), record.codeChallenge)) throw new WalletOAuthError('invalid_grant', 'PKCE code_verifier does not match');
    if (value.has('scope') && !sameScopes(parseScopes(value.get('scope')!), parseScopes(record.scope))) throw new WalletOAuthError('invalid_scope', 'Requested token scopes do not match the approved scopes');
    if (!await store.consumeAuthorizationCode(codeHash, now())) throw new WalletOAuthError('invalid_grant', 'Authorization code was already exchanged');
    const pair = makeTokenPair({ clientId, accountId: record.accountId, resource, scope: record.scope, familyId: randomBytes(16).toString('hex'), issuedAt: now() });
    await store.createTokens(pair.records);
    return pair.response;
  }

  async function exchangeRefreshToken(value: URLSearchParams) {
    const clientId = requiredParam(value, 'client_id');
    await requireClient(clientId);
    const rawToken = requiredParam(value, 'refresh_token');
    const old = await store.getToken(sha256(rawToken));
    if (!old || old.tokenType !== 'refresh' || old.clientId !== clientId || old.expiresAt <= now()) throw new WalletOAuthError('invalid_grant', 'Refresh token is invalid or expired');
    if (old.revokedAt !== null) {
      await store.revokeFamily(old.familyId, now());
      throw new WalletOAuthError('invalid_grant', 'Refresh token was already used; the token family was revoked');
    }
    if (value.has('resource') && value.get('resource') !== old.resource) throw new WalletOAuthError('invalid_target', 'The refreshed token must keep its original resource');
    if (value.has('scope') && !sameScopes(parseScopes(value.get('scope')!), parseScopes(old.scope))) throw new WalletOAuthError('invalid_scope', 'Refresh requests must keep the original scopes');
    const pair = makeTokenPair({ clientId, accountId: old.accountId, resource: old.resource, scope: old.scope, familyId: old.familyId, issuedAt: now() });
    const rotated = await store.rotateRefreshToken(old.tokenHash, pair.records, now());
    if (!rotated) {
      await store.revokeFamily(old.familyId, now());
      throw new WalletOAuthError('invalid_grant', 'Refresh token reuse detected; the token family was revoked');
    }
    return pair.response;
  }
}

function makeTokenPair({ clientId, accountId, resource, scope, familyId, issuedAt }: { clientId: string; accountId: string; resource: string; scope: string; familyId: string; issuedAt: number }) {
  const access = `psat_${randomBytes(32).toString('base64url')}`;
  const refresh = `psar_${randomBytes(32).toString('base64url')}`;
  const records: OAuthToken[] = [
    { tokenHash: digest(access), tokenType: 'access', clientId, accountId, resource, scope, familyId, issuedAt, expiresAt: issuedAt + ACCESS_LIFETIME_SECONDS * 1000, revokedAt: null, replacedBy: null },
    { tokenHash: digest(refresh), tokenType: 'refresh', clientId, accountId, resource, scope, familyId, issuedAt, expiresAt: issuedAt + REFRESH_LIFETIME_SECONDS * 1000, revokedAt: null, replacedBy: null },
  ];
  return { records, response: { access_token: access, token_type: 'Bearer', expires_in: ACCESS_LIFETIME_SECONDS, refresh_token: refresh, scope } };
}

async function verifyWalletSignature(walletType: 'evm' | 'solana', address: string, message: string, signature: string) {
  try {
    if (walletType === 'evm') return await verifyMessage({ address: address as `0x${string}`, message, signature: signature as `0x${string}` });
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(signature)) return false;
    const signatureBytes = Buffer.from(signature, 'base64');
    if (signatureBytes.length !== 64 || signatureBytes.toString('base64') !== signature) return false;
    const publicKeyBytes = Buffer.from(decodeBase58(address));
    if (publicKeyBytes.length !== 32) return false;
    const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), publicKeyBytes]), format: 'der', type: 'spki' });
    return verifyEd25519(null, Buffer.from(message, 'utf8'), publicKey, signatureBytes);
  } catch { return false; }
}

function normalizeAddress(walletType: 'evm' | 'solana', value: string) {
  if (walletType === 'evm') {
    if (!/^0x[0-9a-fA-F]{40}$/.test(value)) throw new WalletOAuthError('invalid_request', 'EVM wallet address is invalid');
    return value.toLowerCase();
  }
  if (!isSolanaPublicKey(value)) throw new WalletOAuthError('invalid_request', 'Solana wallet address is invalid');
  return value;
}
function validRedirectUri(value: string) {
  try {
    if (value.length > 2_048) return false;
    const uri = new URL(value);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(uri.hostname);
    return !uri.username && !uri.password && !uri.hash && (uri.protocol === 'https:' || (loopback && uri.protocol === 'http:'));
  } catch { return false; }
}
function isAllowedResource(value: string) { return value === PRIORSEAL_MCP_RESOURCE; }
function parseScopes(value: string) {
  const scopes = value.trim().split(/\s+/).filter(Boolean);
  if (!scopes.length || scopes.some((scope) => !(PRIORSEAL_OAUTH_SCOPES as readonly string[]).includes(scope)) || new Set(scopes).size !== scopes.length) throw new WalletOAuthError('invalid_scope', 'Requested OAuth scopes are not supported');
  return scopes;
}
function sameScopes(left: string[], right: string[]) { return left.length === right.length && left.every((scope) => right.includes(scope)); }
function pkceChallenge(verifier: string) { return createHash('sha256').update(verifier).digest('base64url'); }
function digest(value: string) { return createHash('sha256').update(value, 'utf8').digest('hex'); }
function constantStringEqual(left: string, right: string) { const a = Buffer.from(left), b = Buffer.from(right); return a.length === b.length && a.length > 0 && timingSafeEqual(a, b); }
function requiredParam(value: URLSearchParams, key: string) { const item = value.get(key); if (!item || item.length > 4096) throw new WalletOAuthError('invalid_request', `Missing or invalid ${key}`); return item; }
function string(value: unknown, field: string, maxLength: number) { if (typeof value !== 'string' || !value || value.length > maxLength) throw new WalletOAuthError('invalid_request', `${field} is missing or invalid`); return value; }
function isStringArray(value: unknown): value is string[] { return Array.isArray(value) && value.every((item) => typeof item === 'string') && value.length <= 8; }
function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
