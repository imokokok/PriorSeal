import { useState } from 'react'
import { Link } from 'react-router-dom'
import { PriorSealMark } from '../brand'
import { PublicToolShell } from '../components'
import '../home.css'

const evidenceStages = [
  { name: 'SEAL', title: 'Set the boundary', copy: 'Record a person’s supported, signed authorization before an Agent acts.' },
  { name: 'WITNESS', title: 'Establish ordering', copy: 'Use the configured time evidence to show when authorization and execution were observed.' },
  { name: 'MATCH', title: 'Compare the action', copy: 'Check supported fields against the authorization and keep execution status separate.' },
  { name: 'REVIEW', title: 'Inspect the receipt', copy: 'Verify signed evidence locally and read the scope and limits of the result.' },
] as const

const capabilities = [
  {
    index: '01 / AUTHORIZE',
    title: 'Bounded authorization',
    copy: 'Prepare an action with explicit participants, assets, amounts, nonces, timing or exact call details. The principal signs in a wallet or signing service they control.',
    to: '/sdk',
    action: 'Explore the SDK',
  },
  {
    index: '02 / OBSERVE',
    title: 'Execution evidence',
    copy: 'Connect an already submitted action to its authorization. PriorSeal records supported observations and reports how the fields relate.',
    to: '/api',
    action: 'Explore the API',
  },
  {
    index: '03 / VERIFY',
    title: 'Portable receipt review',
    copy: 'Open an exported receipt in the browser verifier. Check its signature and evidence using issuer and audience trust you confirm independently.',
    to: '/verify',
    action: 'Open the verifier',
  },
] as const

const integrationSurfaces = [
  { label: 'TYPESCRIPT SDK', title: 'Build with typed workflows', copy: 'Prepare authorization, record supported execution evidence and verify receipts from TypeScript.', to: '/sdk' },
  { label: 'REST API', title: 'Connect your own stack', copy: 'Use service endpoints for supported authorization, observation and evidence workflows.', to: '/api' },
  { label: 'MCP', title: 'Give an Agent evidence tools', copy: 'Connect a compatible MCP client while your wallet, policy and execution stay in your environment.', to: '/integrations/mcp' },
] as const

export function HomePage() {
  const [markAnimated, setMarkAnimated] = useState(false)

  return <PublicToolShell>
    <div className="home-page">
      <section className="home-hero" aria-labelledby="home-title">
        <div className="home-hero__copy">
          <p className="eyebrow">PRIORSEAL / VERIFIED ACTION</p>
          <h1 id="home-title" data-route-heading tabIndex={-1}>Authority before action. Evidence after execution.</h1>
          <p className="home-hero__lede">Connect what a person authorized to what an Agent did. PriorSeal links a bounded authorization with supported execution evidence and a receipt people can review independently.</p>
          <div className="home-hero__actions">
            <Link className="button primary" to="/developers">Build an integration <span aria-hidden="true">→</span></Link>
            <Link className="button secondary" to="/verify">Verify a receipt</Link>
          </div>
          <p className="home-hero__boundary">Your wallet signs and your integration submits. PriorSeal records supported evidence; it does not custody assets or decide whether an action is safe.</p>
        </div>

        <aside className={`home-mark-stage${markAnimated ? ' is-activated' : ''}`} aria-label="Interactive PriorSeal mark">
          <div className="home-mark-stage__header"><span>THE VERIFIED ACTION</span><span>01 — 04</span></div>
          <div className="home-mark-stage__instrument">
            <div className="home-mark-stage__orbit" aria-hidden="true"><i /><i /><i /></div>
            <span className="home-mark-stage__label home-mark-stage__label--top" aria-hidden="true">AUTHORIZED</span>
            <span className="home-mark-stage__label home-mark-stage__label--right" aria-hidden="true">OBSERVED</span>
            <span className="home-mark-stage__label home-mark-stage__label--bottom" aria-hidden="true">REVIEWABLE</span>
            <button
              className="home-mark-trigger"
              type="button"
              aria-label="Animate the PriorSeal mark"
              aria-pressed={markAnimated}
              onClick={() => setMarkAnimated((active) => !active)}
            ><PriorSealMark /></button>
          </div>
          <div className="home-mark-stage__caption">
            <div><span>PRIORSEAL</span><strong>One action. A reviewable record.</strong></div>
            <span className="home-mark-stage__hint">CLICK THE MARK ↗</span>
          </div>
          <p className="sr-only" aria-live="polite">{markAnimated ? 'The PriorSeal mark animation is active.' : ''}</p>
        </aside>
      </section>

      <section className="home-evidence-index" aria-label="Evidence layers">
        {evidenceStages.map((stage, index) => <div key={stage.name}><span>0{index + 1}</span><strong>{stage.name}</strong><small>{stage.title}</small></div>)}
      </section>

      <section className="home-action-path" id="action-path" aria-labelledby="home-action-path-title">
        <header className="home-section-heading">
          <div><p className="eyebrow">ONE ACTION / FOUR EVIDENCE LAYERS</p><h2 id="home-action-path-title">A clear record from authorization to review.</h2></div>
          <p>An onchain result shows what happened. PriorSeal connects supported evidence about what was authorized, when it was observed and how the fields compare.</p>
        </header>
        <div className="home-stage-grid">
          {evidenceStages.map((stage, index) => <article key={stage.name}>
            <span className="home-stage-grid__number">0{index + 1} / {stage.name}</span>
            <h3>{stage.title}</h3>
            <p>{stage.copy}</p>
          </article>)}
        </div>
        <p className="home-stage-note">Time evidence and supported networks depend on the current deployment profile. <Link to="/developers#capabilities">Check published capabilities →</Link></p>
      </section>

      <section className="home-capabilities" aria-labelledby="home-capabilities-title">
        <header className="home-section-heading">
          <div><p className="eyebrow">WHAT PRIORSEAL PROVIDES</p><h2 id="home-capabilities-title">Evidence you can carry and inspect.</h2></div>
          <p>Use the parts your workflow needs. The verifier explains what a receipt establishes and what still depends on your system or trust choices.</p>
        </header>
        <div className="home-capability-grid">
          {capabilities.map((capability) => <article key={capability.index}>
            <span>{capability.index}</span>
            <h3>{capability.title}</h3>
            <p>{capability.copy}</p>
            <Link className="text-link" to={capability.to}>{capability.action} →</Link>
          </article>)}
        </div>
      </section>

      <section className="home-integrations" aria-labelledby="home-integrations-title">
        <header className="home-section-heading">
          <div><p className="eyebrow">FOR AGENT BUILDERS</p><h2 id="home-integrations-title">Choose the connection that fits your stack.</h2></div>
          <p>Keep policy, keys and transaction submission in the systems you operate. Connect PriorSeal through a developer surface that fits your Agent flow.</p>
        </header>
        <div className="home-integration-grid">
          {integrationSurfaces.map((surface, index) => <article key={surface.to}>
            <span>0{index + 1} / {surface.label}</span>
            <h3>{surface.title}</h3>
            <p>{surface.copy}</p>
            <Link className="text-link" to={surface.to}>View {surface.label.toLowerCase()} guide →</Link>
          </article>)}
        </div>
      </section>

      <section className="home-audiences" aria-label="Who uses PriorSeal evidence">
        <header><p className="eyebrow">ONE RECORD / DIFFERENT QUESTIONS</p><h2>For the people who build, operate and review Agent actions.</h2></header>
        <div className="home-audience-grid">
          <article><span>01 / BUILD</span><h3>Agent builders</h3><p>Connect an Agent’s proposed action to the boundary a person actually signed.</p></article>
          <article><span>02 / OPERATE</span><h3>Wallet and treasury teams</h3><p>Keep approval, signing and transaction submission under the controls you already operate.</p></article>
          <article><span>03 / REVIEW</span><h3>Auditors and reviewers</h3><p>Inspect a portable record, confirm trust sources independently and see where evidence stops.</p></article>
        </div>
      </section>

      <section className="home-boundary panel" aria-labelledby="home-boundary-title">
        <div className="home-boundary__intro">
          <p className="eyebrow">CLEAR RESPONSIBILITIES</p>
          <h2 id="home-boundary-title">Keep authority where it belongs.</h2>
          <p>PriorSeal reports supported evidence and comparisons. A matching record does not by itself establish economic safety or make an external policy decision.</p>
        </div>
        <ul>
          <li><strong>Person and wallet</strong><span>Review the action and control the principal’s signature and keys.</span></li>
          <li><strong>Agent integration</strong><span>Own policy, execution controls, transaction submission and broadcast.</span></li>
          <li><strong>PriorSeal</strong><span>Record supported authorization and execution evidence, then issue material for review.</span></li>
        </ul>
      </section>

      <section className="home-final-cta" aria-labelledby="home-final-cta-title">
        <div><p className="eyebrow">START WITH THE EVIDENCE</p><h2 id="home-final-cta-title">Have a PriorSeal receipt to review?</h2><p>Verify it locally and inspect the claims and trust choices behind the result.</p></div>
        <Link className="button primary" to="/verify">Verify a receipt <span aria-hidden="true">→</span></Link>
      </section>

      <footer className="home-footer">
        <span>PRIORSEAL / VERIFIED ACTION</span>
        <nav aria-label="Legal and support"><Link to="/pricing">Pricing</Link><Link to="/privacy">Privacy</Link><Link to="/terms">Terms</Link><Link to="/support">Support</Link></nav>
      </footer>
    </div>
  </PublicToolShell>
}
