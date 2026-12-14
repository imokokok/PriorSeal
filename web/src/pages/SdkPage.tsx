import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { IntegrationNav, PublicToolShell, CopyButton, Notice, PageHeader, Status } from '../components'
import { api } from '../lib/api'
import '../sdk.css'

const install = `npm install priorseal-sdk@${__PRIORSEAL_SDK_VERSION__}`

const browserExample = `import { createPriorSealClient } from 'priorseal-sdk'

const priorseal = createPriorSealClient({
  baseUrl: 'https://priorseal.xyz'
})

const { audience } = await priorseal.capabilities()

const { accepted } = await priorseal.authorizeWithWallet({
  intent,
  audience,
  principal: { type: 'user', id: 'user:42' },
  delegate: {
    agentId: 'agent:priorseal-demo',
    executor: intent.sender
  }
}, window.ethereum)

// Your agent submits the transaction separately.
const evidence = await priorseal.observeExecution({
  authorizationId: accepted.authorization.authorizationId,
  chainId: Number(intent.chainId),
  txHash,
  confirmations: 12
})

console.log(evidence.receipt)`

const nodeExample = `import { createPriorSealClient } from 'priorseal-sdk'
import { authorizationSigningData } from 'priorseal-sdk/verifier'

const priorseal = createPriorSealClient({
  baseUrl: process.env.PRIORSEAL_URL
})

const { audience } = await priorseal.capabilities()
const prepared = await priorseal.prepareAuthorization({ ...draft, audience })
const signingData = await authorizationSigningData(prepared.authorization)
// Review canonical fields against your request, then sign signingData.

const accepted = await priorseal.acceptAuthorization({
  ...prepared.authorization,
  signature
})

const evidence = await priorseal.observeExecution({
  authorizationId: accepted.authorization.authorizationId,
  chainId: 8453,
  txHash,
  confirmations: 12
})`

const verificationExample = `import { parseTrustProfile, verifyReceiptLocally } from 'priorseal-sdk/verifier'

const receipt = await priorseal.getReceipt(receiptId)
// Your own independently confirmed store; never the received bundle.
const trustProfile = parseTrustProfile(loadIndependentTrustProfile())
if (!trustProfile.confirmedAt) throw new Error('Confirm the trust profile first')

// No receipt bytes are sent back to PriorSeal.
const result = await verifyReceiptLocally(receipt, {
  trustedKeys: trustProfile.keys,
  expectedAudience: trustProfile.audience
})

console.log(result.valid, result.requiredExternalChecks)`

type Runtime = { state: 'checking' | 'ready' | 'offline'; version?: string; protocols?: number }

export function SdkPage() {
  const [target, setTarget] = useState<'browser' | 'node'>('browser')
  const [runtime, setRuntime] = useState<Runtime>({ state: 'checking' })
  const example = useMemo(() => target === 'browser' ? browserExample : nodeExample, [target])

  useEffect(() => {
    let active = true
    api.version().then((result) => { if (active) setRuntime({ state: 'ready', version: result.version, protocols: result.protocol.length }) }).catch(() => { if (active) setRuntime({ state: 'offline' }) })
    return () => { active = false }
  }, [])

  return <PublicToolShell>
    <PageHeader eyebrow="BUILD / TYPESCRIPT SDK" title="Add evidence to the path you own." actions={<><Link className="button secondary" to="/developers">Developer guide</Link><CopyButton value={install} label="Copy install command" /></>}>One typed client prepares bounded authorization, collects a wallet signature, records configured ordering evidence, matches EVM execution and retrieves portable proof. It never evaluates risk, submits a transaction or receives a transaction-signing key.</PageHeader>

    <IntegrationNav />

    <div className="sdk-path" aria-label="Controlled action integration path"><div><span>01 / INPUT</span><strong>Verify decision evidence</strong></div><div><span>02 / AUTHORITY</span><strong>Prepare bounded approval</strong></div><div><span>03 / EXECUTION</span><strong>Observe your submission</strong></div><div><span>04 / REVIEW</span><strong>Check evidence locally</strong></div></div>

    <section className="sdk-hero panel">
      <div className="sdk-package">
        <p className="eyebrow">PACKAGE / {__PRIORSEAL_SDK_VERSION__}</p>
        <h2>priorseal-sdk</h2>
        <p>Universal ESM · Browser and Node.js 20+ · Typed client and local verifier</p>
        <p>Install the official npm release. The identical package is also available on GitHub Releases.</p>
        <div className="sdk-install"><code>{install}</code><CopyButton value={install} /></div>
      </div>
      <div className="sdk-runtime">
        <span>Version endpoint response</span>
        <Status value={runtime.state === 'ready' ? 'RESPONDING' : runtime.state === 'checking' ? 'CHECKING' : 'OFFLINE'} />
        <dl><div><dt>API version</dt><dd>{runtime.version ?? '—'}</dd></div><div><dt>Protocol schemas</dt><dd>{runtime.protocols ?? '—'}</dd></div><div><dt>API base</dt><dd>{api.baseUrl || window.location.origin}</dd></div></dl>
      </div>
    </section>

    <Notice tone="info" title="Keep external checks in your integration">If your Agent workflow requires external evidence, verify it and bind its approved digest to the intent before asking the user to sign. Your wallet or Agent runtime must enforce that requirement on the transaction submission path it owns.</Notice>

    <section className="sdk-workbench">
      <div className="sdk-code panel">
        <div className="panel-head"><div><span className="sdk-section-index">INTEGRATION / 02</span><h2>Complete integration</h2><p>Choose the environment that owns your signing interaction.</p></div><div className="sdk-tabs" role="group" aria-label="SDK environment"><button type="button" aria-pressed={target === 'browser'} className={target === 'browser' ? 'active' : ''} onClick={() => setTarget('browser')}>Browser wallet</button><button type="button" aria-pressed={target === 'node'} className={target === 'node' ? 'active' : ''} onClick={() => setTarget('node')}>Node service</button></div></div>
        <div className="sdk-code-head"><span>{target === 'browser' ? 'browser.ts' : 'agent-service.ts'}</span><CopyButton value={example} /></div>
        <pre>{example}</pre>
      </div>

      <aside className="sdk-sequence">
        {[
          ['01', 'Input', 'Verify any external assessment before it influences a proposal or authorization.'],
          ['02', 'Authority', 'Canonicalize the intent and collect one principal-controlled signature.'],
          ['03', 'Execution', 'Attach the independently submitted EVM transaction hash.'],
          ['04', 'Review', 'Retrieve the signed receipt and verify it independently.'],
        ].map(([number, title, copy]) => <article className="panel" key={number}><span>{number}</span><div><h3>{title}</h3><p>{copy}</p></div></article>)}
      </aside>
    </section>

    <section className="sdk-methods panel">
      <div className="panel-head"><div><span className="sdk-section-index">METHOD DIRECTORY / 11</span><h2>Typed surface</h2><p>Explicit methods mirror the stable `/v1` API without exposing transport details.</p></div><Link className="text-link" to="/api">Compare raw API →</Link></div>
      <div className="sdk-method-grid">
        {[
          ['prepareAuthorization', 'Build authorization v2 typed data'],
          ['authorizeWithWallet', 'Prepare, sign and accept in one browser flow'],
          ['acceptAuthorization', 'Submit an externally collected signature'],
          ['observeExecution', 'Check an EVM execution against authorization'],
          ['getReceipt', 'Retrieve portable signed evidence'],
          ['getTransparencyEvidence', 'Retrieve the signed log checkpoint and chain'],
          ['getObservationJob', 'Follow automatic finality observation'],
          ['getKeyRegistry', 'Load issuer trust metadata'],
          ['verifyReceiptLocally', 'Verify receipt evidence without calling PriorSeal'],
          ['verifyReceiptRemotely', 'Run the convenience API verifier'],
          ['health / readiness / version', 'Inspect deployment availability'],
        ].map(([method, description]) => <div key={method}><code>{method}()</code><span>{description}</span></div>)}
      </div>
    </section>

    <section className="sdk-verify panel">
      <div><p className="eyebrow">VERIFICATION</p><h2>Keep independent verification explicit.</h2><p>The SDK verifier recomputes hashes, policy, binding, timestamps and signatures locally. Pin the issuer key through a separate trusted channel; the issuer API registry is discovery metadata only.</p><div className="sdk-links"><Link className="button primary" to="/verify">Open receipt verifier</Link><Link className="button secondary" to="/developers">Read the Agent integration guide</Link></div></div>
      <div><div className="sdk-code-head"><span>verification.ts</span><CopyButton value={verificationExample} /></div><pre>{verificationExample}</pre></div>
    </section>

    <Notice tone="info" title="Boundary preserved">The SDK reduces integration work. PriorSeal still observes and verifies evidence only; transaction construction, signing and submission remain with your Agent or wallet infrastructure.</Notice>
  </PublicToolShell>
}
