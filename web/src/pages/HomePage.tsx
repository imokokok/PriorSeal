import { useState } from 'react'
import { Link } from 'react-router-dom'
import { PublicToolShell } from '../components'
import museum800 from '../assets/images/priorseal-museum-800.jpg'
import museum1200 from '../assets/images/priorseal-museum-1200.jpg'
import museum1600 from '../assets/images/priorseal-museum-1600.jpg'
import '../home.css'

const evidenceStages = [
  {
    name: 'SEAL',
    short: 'Set the exact boundary',
    title: 'One action. One human signature.',
    copy: 'The principal signs a bounded, time-limited authorization for a specific supported intent before execution.',
    record: 'The fields the principal authorized, within the signed intent.',
    boundary: 'A single authorization is not an open-ended mandate and does not submit a transaction.',
  },
  {
    name: 'WITNESS',
    short: 'Record configured evidence',
    title: 'Show when evidence was observed.',
    copy: 'PriorSeal records the configured evidence around authorization and execution so reviewers can inspect the ordering.',
    record: 'The evidence and timing available in the current deployment profile.',
    boundary: 'Assurance mode and supported networks depend on the published profile.',
  },
  {
    name: 'MATCH',
    short: 'Compare supported fields',
    title: 'Relate the signed intent to execution.',
    copy: 'The integrating application submits the subject transaction. PriorSeal compares supported fields with the observed execution.',
    record: 'The reported relationship between authorized fields and observed evidence.',
    boundary: 'A field match does not interpret arbitrary contract or economic semantics.',
  },
  {
    name: 'REVIEW',
    short: 'Inspect the portable receipt',
    title: 'Carry the evidence beyond the service.',
    copy: 'A reviewer can inspect the signed receipt locally and see the claims, evidence and limits behind the result.',
    record: 'A portable signed receipt and its verification result.',
    boundary: 'Trust in the issuer key and expected audience must be established independently.',
  },
] as const

const actionProfiles = [
  {
    id: 'evm-transfer',
    label: 'EVM transfer',
    kind: 'STANDARD AUTHORIZATION',
    fields: ['Agent', 'Sender', 'Recipient', 'Asset', 'Amount', 'Chain', 'Nonce', 'Expiry'],
    establishes: 'The values covered by the principal’s signed transfer intent.',
    boundary: 'It does not prove a transaction was submitted, finalized, economically safe or successful.',
  },
  {
    id: 'exact-evm-call',
    label: 'Exact EVM call',
    kind: 'EXACT CALL ENVELOPE',
    fields: ['Chain', 'Executor', 'Nonce', 'Target', 'Calldata hash', 'Native value'],
    establishes: 'The exact call envelope covered by the authorization.',
    boundary: 'It does not establish token settlement, output amount, price, slippage or contract safety.',
  },
  {
    id: 'solana-transaction',
    label: 'Solana transaction',
    kind: 'COMPILED MESSAGE',
    fields: ['Complete compiled transaction message'],
    establishes: 'The complete transaction message covered by the supported authorization.',
    boundary: 'Availability depends on the published deployment profile; the receipt does not infer business semantics.',
  },
] as const

const integrationSurfaces = [
  {
    label: 'TYPESCRIPT SDK',
    title: 'Build typed workflows',
    copy: 'Prepare wallet authorization, resume durable observation and verify receipts locally from TypeScript.',
    to: '/sdk',
    action: 'Explore the SDK',
  },
  {
    label: 'REST API',
    title: 'Connect your own stack',
    copy: 'Use service endpoints from the Agent runtime and keep policy and subject-transaction submission in your system.',
    to: '/api',
    action: 'Read the API guide',
  },
  {
    label: 'MCP',
    title: 'Make evidence tools available to Agents',
    copy: 'Connect a compatible client to the bounded authorization and review workflow while your wallet and execution stay yours.',
    to: '/integrations/mcp',
    action: 'Open the MCP guide',
  },
] as const

const receiptResults = [
  { label: 'Signature', value: 'VALID' },
  { label: 'Outcome', value: 'COMPLETED' },
  { label: 'Execution', value: 'CONFIRMED' },
  { label: 'Compliance', value: 'COMPLIANT' },
] as const

export function HomePage() {
  const [activeStage, setActiveStage] = useState(0)
  const [activeProfile, setActiveProfile] = useState(0)
  const stage = evidenceStages[activeStage]
  const profile = actionProfiles[activeProfile]

  return <PublicToolShell>
    <div className="home-page">
      <section className="home-hero" aria-labelledby="home-title">
        <div className="home-hero__copy">
          <p className="eyebrow">PRIORSEAL / VERIFIED ACTION</p>
          <h1 id="home-title" data-route-heading tabIndex={-1}>Authority,<br /><em>before action.</em></h1>
          <p className="home-hero__lede">Link one bounded, human-signed authorization to supported evidence of an Agent’s onchain execution. PriorSeal returns a portable receipt for independent review.</p>
          <div className="home-hero__actions">
            <a className="button primary" href="#evidence-flow">See how it works <span aria-hidden="true">↓</span></a>
            <Link className="button secondary" to="/developers">Build with PriorSeal <span aria-hidden="true">↗</span></Link>
          </div>
          <p className="home-hero__boundary">PERSON SIGNS <i>·</i> INTEGRATOR SUBMITS <i>·</i> PRIORSEAL RECORDS</p>
        </div>

        <figure className="home-hero__visual">
          <img src={museum1200} srcSet={museum800 + ' 800w, ' + museum1200 + ' 1200w, ' + museum1600 + ' 1600w'} sizes="(max-width: 980px) 100vw, 54vw" width="1200" height="1600" fetchPriority="high" decoding="async" alt="Visitors viewing works inside a contemporary museum gallery" />
          <div className="home-hero__artifact" aria-hidden="true">
            <span>VERIFIED ACTION / MODEL</span>
            <strong>AUTHORIZE <i>→</i> OBSERVE <i>→</i> REVIEW</strong>
            <small>One bounded action · portable evidence</small>
          </div>
          <figcaption>
            <span>FIELD REFERENCE / 01</span>
            <p>A record should remain legible beyond the system that produced it.</p>
            <a href="https://unsplash.com/photos/people-observe-exhibits-in-a-modern-museum-interior-e11OulaSBzo" target="_blank" rel="noreferrer">MONA, Tasmania · Neon Wang ↗</a>
          </figcaption>
        </figure>
      </section>

      <section className="home-journey" id="evidence-flow" aria-labelledby="home-journey-title">
        <header className="home-journey__heading">
          <div>
            <p className="eyebrow">ONE ACTION / FOUR EVIDENCE LAYERS</p>
            <h2 id="home-journey-title">Follow the action.<br /><em>Inspect every boundary.</em></h2>
          </div>
          <p>An onchain result shows what happened. PriorSeal connects supported evidence about what was authorized, when it was observed and how the fields compare.</p>
        </header>

        <div className="home-journey__layout">
          <ol className="home-journey__steps">
            {evidenceStages.map((item, index) => <li key={item.name}>
              <button type="button" aria-pressed={activeStage === index} onClick={() => setActiveStage(index)}>
                <span className="home-journey__number">0{index + 1}</span>
                <span className="home-journey__step-copy"><strong>{item.name}</strong><small>{item.short}</small></span>
                <span className="home-journey__arrow" aria-hidden="true">↗</span>
              </button>
            </li>)}
          </ol>

          <article className="home-journey__detail" id="home-journey-detail" aria-live="polite">
            <div className="home-journey__detail-top"><span>0{activeStage + 1} / {stage.name}</span><span>WHAT THIS LAYER ADDS</span></div>
            <h3>{stage.title}</h3>
            <p>{stage.copy}</p>
            <dl>
              <div><dt>RECORD</dt><dd>{stage.record}</dd></div>
              <div><dt>BOUNDARY</dt><dd>{stage.boundary}</dd></div>
            </dl>
          </article>
        </div>
        <p className="home-journey__note">The integrating application owns policy, signing and transaction submission. <Link to="/developers#capabilities">See the current published profile →</Link></p>
      </section>

      <section className="home-receipt" id="receipt-specimen" aria-labelledby="home-receipt-title">
        <div className="home-receipt__intro">
          <p className="eyebrow">PORTABLE REVIEW / SYNTHETIC EXAMPLE</p>
          <h2 id="home-receipt-title">See what a receipt lets you inspect.</h2>
          <p>The local verifier checks signed claims and evidence. Reviewers choose issuer-key and audience trust independently before relying on another issuer’s receipt.</p>
          <p className="home-receipt__disclaimer">Generated fixture · no onchain transaction. This example demonstrates verifier output, not a live action.</p>
          <Link className="text-link" to="/verify">Open the receipt verifier <span aria-hidden="true">↗</span></Link>
        </div>

        <article className="home-receipt__card" aria-label="Synthetic receipt result example">
          <header>
            <span>PRIORSEAL / RECEIPT SPECIMEN</span>
            <span className="home-receipt__sample">SYNTHETIC</span>
          </header>
          <div className="home-receipt__card-title"><small>LOCAL VERIFIER OUTPUT</small><strong>Result snapshot</strong></div>
          <dl>
            {receiptResults.map((result, index) => <div key={result.label}>
              <dt><span>0{index + 1}</span>{result.label}</dt>
              <dd><i aria-hidden="true" />{result.value}</dd>
            </div>)}
          </dl>
          <footer><span>Trust the issuer key independently.</span><span>PRIORSEAL / EXAMPLE</span></footer>
        </article>
      </section>

      <section className="home-profiles" id="supported-actions" aria-labelledby="home-profiles-title">
        <header className="home-section-heading">
          <div><p className="eyebrow">SUPPORTED ACTION PROFILES</p><h2 id="home-profiles-title">Make the scope visible before integration.</h2></div>
          <p>Each authorization binds a defined intent. Select a profile to see the fields and limits reviewers should understand.</p>
        </header>

        <div className="home-profile-select" role="group" aria-label="Supported action profiles">
          {actionProfiles.map((item, index) => <button key={item.id} type="button" aria-pressed={activeProfile === index} onClick={() => setActiveProfile(index)}>
            <span>0{index + 1}</span>{item.label}<i aria-hidden="true">↗</i>
          </button>)}
        </div>
        <article className="home-profile-detail" aria-live="polite">
          <div className="home-profile-detail__intro">
            <p className="eyebrow">{profile.kind}</p>
            <h3>{profile.label}</h3>
            <p>{profile.establishes}</p>
          </div>
          <div className="home-profile-detail__scope">
            <p>BOUND FIELDS</p>
            <ul>{profile.fields.map(field => <li key={field}>{field}</li>)}</ul>
            <p className="home-profile-detail__boundary"><strong>Limit</strong>{profile.boundary}</p>
          </div>
        </article>
        <p className="home-profile-note">Network availability and evidence mode vary by deployment. <Link to="/developers#capabilities">Check published capabilities →</Link></p>
      </section>

      <section className="home-integrations" aria-labelledby="home-integrations-title">
        <header className="home-section-heading">
          <div><p className="eyebrow">FOR AGENT BUILDERS</p><h2 id="home-integrations-title">Connect through the surface your stack needs.</h2></div>
          <p>All three paths work with the same explicit authorization boundary while execution stays in the system you operate.</p>
        </header>
        <div className="home-integration-list">
          {integrationSurfaces.map((surface, index) => <article key={surface.to}>
            <span className="home-integration-list__index">0{index + 1}</span>
            <div><p className="eyebrow">{surface.label}</p><h3>{surface.title}</h3></div>
            <p>{surface.copy}</p>
            <Link className="text-link" to={surface.to}>{surface.action} <span aria-hidden="true">↗</span></Link>
          </article>)}
        </div>
      </section>

      <section className="home-responsibilities" aria-labelledby="home-responsibilities-title">
        <header className="home-section-heading">
          <div><p className="eyebrow">CLEAR RESPONSIBILITIES</p><h2 id="home-responsibilities-title">Keep authority and keys in the right hands.</h2></div>
          <p>PriorSeal records supported evidence; the person, Agent integrator and reviewer retain their own decisions and controls.</p>
        </header>
        <ol className="home-responsibility-flow">
          <li><span>01 / PRINCIPAL</span><h3>Reviews and signs</h3><p>The person controls the wallet or signing service and authorizes one bounded intent.</p></li>
          <li><span>02 / AGENT INTEGRATION</span><h3>Applies policy and submits</h3><p>The integration owns execution controls and submits or broadcasts the subject transaction.</p></li>
          <li><span>03 / PRIORSEAL</span><h3>Records supported evidence</h3><p>PriorSeal relates the authorization to observed execution evidence and issues a receipt.</p></li>
          <li><span>04 / REVIEWER</span><h3>Checks claims and trust</h3><p>The reviewer independently chooses issuer and audience trust and inspects the receipt’s scope.</p></li>
        </ol>
      </section>

      <section className="home-final-cta" aria-labelledby="home-final-cta-title">
        <div><p className="eyebrow">START WITH THE EVIDENCE</p><h2 id="home-final-cta-title">Build the action. Keep the record.</h2><p>Connect an Agent workflow or inspect a receipt with the public verifier.</p></div>
        <div className="home-final-cta__actions">
          <Link className="button primary" to="/developers">Build an integration <span aria-hidden="true">↗</span></Link>
          <Link className="button secondary" to="/verify">Verify a receipt <span aria-hidden="true">↗</span></Link>
        </div>
      </section>

      <footer className="home-footer">
        <span>PRIORSEAL / VERIFIED ACTION</span>
        <nav aria-label="Legal and support"><Link to="/pricing">Pricing</Link><Link to="/privacy">Privacy</Link><Link to="/terms">Terms</Link><Link to="/support">Support</Link></nav>
      </footer>
    </div>
  </PublicToolShell>
}
