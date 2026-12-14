import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { PublicToolShell } from '../components'
import './oauth-authorize.css'

type OAuthWindow = Window & {
  ethereum?: { request: (input: { method: string; params?: unknown[] }) => Promise<unknown> }
  solana?: {
    publicKey?: { toBase58: () => string }
    connect: () => Promise<{ publicKey?: { toBase58: () => string } }>
    signMessage?: (message: Uint8Array, encoding: 'utf8') => Promise<{ signature: Uint8Array } | Uint8Array>
  }
}

export function OAuthAuthorizePage() {
  const [query] = useSearchParams()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [wallet, setWallet] = useState('')
  const [success, setSuccess] = useState(false)
  const request = useMemo(() => ({
    client_id: query.get('client_id') ?? '',
    redirect_uri: query.get('redirect_uri') ?? '',
    response_type: query.get('response_type') ?? '',
    code_challenge: query.get('code_challenge') ?? '',
    code_challenge_method: query.get('code_challenge_method') ?? '',
    state: query.get('state') ?? '',
    resource: query.get('resource') ?? '',
    scope: query.get('scope') ?? 'priorseal:read priorseal:act',
  }), [query])
  const scopes = request.scope.split(/\s+/).filter(Boolean)
  const singleValueParameters = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'resource']
  const validRequest = singleValueParameters.every((key) => query.getAll(key).length === 1) && query.getAll('scope').length <= 1 && new Set(scopes).size === scopes.length && Boolean(request.client_id && request.redirect_uri && request.response_type === 'code' && request.code_challenge && request.code_challenge_method === 'S256' && request.state && request.resource)

  async function connectAndApprove(walletType: 'evm' | 'solana') {
    setBusy(true)
    setError('')
    setWallet('')
    try {
      const browser = window as OAuthWindow
      let address: string
      let sign: (message: string) => Promise<string>
      if (walletType === 'evm') {
        if (!browser.ethereum) throw new Error('No EVM wallet was found in this browser. Open this page in a browser with an EVM wallet extension.')
        const accounts = await browser.ethereum.request({ method: 'eth_requestAccounts' })
        if (!Array.isArray(accounts) || typeof accounts[0] !== 'string') throw new Error('The wallet did not return an account.')
        address = accounts[0]
        sign = async (message) => {
          const hex = `0x${Array.from(new TextEncoder().encode(message), (byte) => byte.toString(16).padStart(2, '0')).join('')}`
          const signature = await browser.ethereum!.request({ method: 'personal_sign', params: [hex, address] })
          if (typeof signature !== 'string') throw new Error('The wallet did not return a message signature.')
          return signature
        }
      } else {
        const provider = browser.solana
        if (!provider?.connect || !provider.signMessage) throw new Error('No compatible Solana wallet was found in this browser. Open this page in a browser with a Solana wallet extension.')
        const connected = await provider.connect()
        const publicKey = connected.publicKey ?? provider.publicKey
        if (!publicKey) throw new Error('The wallet did not return a public key.')
        address = publicKey.toBase58()
        sign = async (message) => {
          const result = await provider.signMessage!(new TextEncoder().encode(message), 'utf8')
          const signature = result instanceof Uint8Array ? result : result.signature
          return btoa(Array.from(signature, (byte) => String.fromCharCode(byte)).join(''))
        }
      }
      setWallet(`${address.slice(0, 7)}…${address.slice(-5)}`)
      const challengeResponse = await postJson('/oauth/authorize/challenge', { ...request, wallet_type: walletType, address })
      const signature = await sign(String(challengeResponse.message))
      const approval = await postJson('/oauth/authorize/approve', { challenge_id: challengeResponse.challenge_id, signature })
      const destination = new URL(String(approval.redirect_uri))
      if (destination.origin !== new URL(request.redirect_uri).origin || destination.pathname !== new URL(request.redirect_uri).pathname) throw new Error('The authorization server returned an unexpected redirect.')
      setSuccess(true)
      window.location.assign(destination.toString())
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Wallet authorization failed. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return <PublicToolShell className="page-oauth"><div className="oauth-page">
    <section className="oauth-card" aria-labelledby="oauth-title">
      <p className="oauth-kicker">WALLET SIGN-IN / MCP</p>
      <ol className="oauth-steps" aria-label="Connection steps"><li><span>01</span><strong>Review request</strong></li><li><span>02</span><strong>Sign in with wallet</strong></li><li><span>03</span><strong>Return to client</strong></li></ol>
      <h1 id="oauth-title" data-route-heading tabIndex={-1}>{success ? 'Wallet connected' : 'Connect your wallet'}</h1>
      {!validRequest ? <div className="oauth-notice" role="alert">This authorization request is incomplete or invalid. Return to the Agent and start the connection again.</div> : <>
        <p className="oauth-intro">An Agent is requesting access to PriorSeal under your wallet identity. Review the permissions, then sign a short login message in your wallet.</p>
        <div className="oauth-permissions"><h2>Requested permissions</h2><ul>{scopes.map((scope) => <li key={scope}><code>{scope}</code><span>{scope === 'priorseal:act' ? 'Accept a signed authorization and observe an already-submitted transaction; service credits may be charged.' : 'Read PriorSeal service-credit balance and verification evidence.'}</span></li>)}</ul></div>
        <div className="oauth-boundary"><strong>Wallet signature only.</strong> This login signature creates or opens a PriorSeal service account. It does not authorize, sign, or submit an onchain transaction. New accounts start with 0 service credits; you can review the current credit pack before any paid service action.</div>
        {wallet && <p className="oauth-wallet">Connected wallet: <code>{wallet}</code></p>}
        {error && <p className="oauth-error" role="alert">{error}</p>}
        <div className="oauth-actions"><button className="button primary" disabled={!validRequest || busy} onClick={() => void connectAndApprove('evm')}>{busy ? 'Waiting for wallet…' : 'Connect EVM wallet'}</button><button className="button secondary" disabled={!validRequest || busy} onClick={() => void connectAndApprove('solana')}>Connect Solana wallet</button></div>
      </>}
      <footer><Link to="/privacy">Privacy</Link><Link to="/terms">Terms</Link><Link to="/support">Support</Link></footer>
    </section>
  </div></PublicToolShell>
}

async function postJson(path: string, value: Record<string, unknown>) {
  const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(value), credentials: 'omit', cache: 'no-store', redirect: 'error' })
  let payload: unknown
  try { payload = await response.json() } catch { throw new Error('PriorSeal returned an invalid authorization response.') }
  if (!response.ok || !isRecord(payload)) throw new Error(isRecord(payload) && typeof payload.error_description === 'string' ? payload.error_description : 'PriorSeal wallet authorization failed.')
  return payload
}

function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value) }
