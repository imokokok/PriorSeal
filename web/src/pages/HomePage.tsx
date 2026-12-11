import { Link } from 'react-router-dom'
import { PriorSealMark } from '../brand'
import { PublicToolShell } from '../components'
import '../home.css'

const evidenceStages = [
  { name: 'SEAL', title: 'Record the authorization', copy: 'Bind a person’s authorization to a defined Agent action.' },
  { name: 'WITNESS', title: 'Observe the execution', copy: 'Record supported execution evidence submitted through your integration.' },
  { name: 'MATCH', title: 'Compare supported fields', copy: 'Check the relationship between the authorized intent and observed execution.' },
  { name: 'REVIEW', title: 'Inspect the receipt', copy: 'Verify the signed evidence and read exactly what it establishes.' },
] as const

export function HomePage() {
  return <PublicToolShell>
    <div className="home-page">
      <section className="home-hero" aria-labelledby="home-title">
        <div className="home-hero__copy">
          <p className="eyebrow">PRIORSEAL / VERIFIED ACTION</p>
          <h1 id="home-title" data-route-heading tabIndex={-1}>Check whether an Agent’s action matched what a person authorized.</h1>
          <p className="home-hero__lede">PriorSeal links a bounded authorization to observed execution evidence, so people and downstream systems can review whether supported fields match.</p>
          <div className="home-hero__actions">
            <Link className="button primary" to="/verify">Verify a receipt <span aria-hidden="true">→</span></Link>
            <Link className="button secondary" to="/developers">For Agent builders</Link>
          </div>
          <p className="home-hero__boundary">Signing and submission stay with the user and their integration. PriorSeal does not custody assets or decide whether an action is safe.</p>
        </div>

        <aside className="home-evidence-card" aria-label="PriorSeal evidence path">
          <div className="home-evidence-card__header">
            <span>THE EVIDENCE PATH</span>
            <span className="home-evidence-card__mark"><PriorSealMark /></span>
          </div>
          <ol>
            {evidenceStages.map((stage, index) => <li key={stage.name}>
              <span className="home-evidence-card__index">0{index + 1}</span>
              <div><span className="home-evidence-card__name">{stage.name}</span><strong>{stage.title}</strong><p>{stage.copy}</p></div>
            </li>)}
          </ol>
          <p className="home-evidence-card__foot">Evidence is reported within its stated scope.</p>
        </aside>
      </section>

      <section className="home-action-path" id="action-path" aria-labelledby="home-action-path-title">
        <header className="home-section-heading">
          <div><p className="eyebrow">ONE ACTION / FOUR EVIDENCE LAYERS</p><h2 id="home-action-path-title">A clear record from authorization to review.</h2></div>
          <p>Your integration keeps control of the wallet, signing flow and transaction submission. PriorSeal connects the supported evidence around the action.</p>
        </header>
        <div className="home-stage-grid">
          {evidenceStages.map((stage, index) => <article key={stage.name}>
            <span className="home-stage-grid__number">0{index + 1} / {stage.name}</span>
            <h3>{stage.title}</h3>
            <p>{stage.copy}</p>
          </article>)}
        </div>
      </section>

      <section className="home-audiences" aria-label="Who PriorSeal is for">
        <article className="home-audience home-audience--principal">
          <p className="eyebrow">FOR THE PERSON AUTHORIZING</p>
          <h2>See what the evidence says.</h2>
          <p>Review a PriorSeal receipt locally, confirm the issuer and audience through an independent source, and inspect the limits of the result.</p>
          <Link className="text-link" to="/verify">Open receipt verification →</Link>
        </article>
        <article className="home-audience home-audience--builder">
          <p className="eyebrow">FOR AGENT BUILDERS</p>
          <h2>Add evidence to the flow you already run.</h2>
          <p>Connect authorization, execution observation and receipt verification through the existing SDK, API or MCP integration surfaces.</p>
          <Link className="text-link" to="/developers">Explore integration options →</Link>
        </article>
      </section>

      <section className="home-boundary panel" aria-labelledby="home-boundary-title">
        <div className="home-boundary__intro">
          <p className="eyebrow">PRODUCT BOUNDARY</p>
          <h2 id="home-boundary-title">Verifiable evidence, with a precise limit.</h2>
          <p>PriorSeal reports what its supported evidence establishes. It does not take over the authority to transact or make a safety decision for you.</p>
        </div>
        <ul>
          <li><strong>Your wallet or signing service</strong><span>Controls user signatures and keys.</span></li>
          <li><strong>Your integration</strong><span>Controls policy, transaction submission and broadcast.</span></li>
          <li><strong>PriorSeal</strong><span>Records, observes and verifies supported authorization and execution evidence.</span></li>
        </ul>
      </section>

      <section className="home-final-cta" aria-labelledby="home-final-cta-title">
        <div><p className="eyebrow">START WITH THE EVIDENCE</p><h2 id="home-final-cta-title">Have a PriorSeal receipt to review?</h2></div>
        <Link className="button primary" to="/verify">Verify a receipt <span aria-hidden="true">→</span></Link>
      </section>

      <footer className="home-footer">
        <span>PRIORSEAL / VERIFIED ACTION</span>
        <nav aria-label="Legal and support"><Link to="/privacy">Privacy</Link><Link to="/terms">Terms</Link><Link to="/support">Support</Link></nav>
      </footer>
    </div>
  </PublicToolShell>
}
