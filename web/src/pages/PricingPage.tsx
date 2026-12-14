import { Link } from 'react-router-dom'
import { PageHeader, PublicToolShell } from '../components'
import '../pricing.css'

const operations = [
  { name: 'Authorization acceptance', credits: '3 credits', price: '$0.03', description: 'Validates and records the individual principal’s signed authorization.' },
  { name: 'Execution observation', credits: '9 credits', price: '$0.09', description: 'Observes an integrator-submitted transaction and includes its first portable evidence bundle.' },
] as const

const includedWithoutCredits = [
  'Read-only capability discovery',
  'Action preparation',
  'Receipt verification',
  'Receipt review bundle from the receipt route',
] as const

export function PricingPage() {
  return <PublicToolShell className="page-pricing">
    <PageHeader
      eyebrow="VERIFIED ACTION / SERVICE PRICING"
      title="One pack. Defined service work."
      actions={<Link className="button secondary" to="/integrations/mcp">Agent integration guide</Link>}
    >Service credits cover PriorSeal’s authorization acceptance and execution observation. They are separate from the individual’s authority over an onchain action, network fees, and any payment to another service.
    </PageHeader>

    <nav className="pricing-page-index" aria-label="Pricing page navigation">
      <a href="#pricing-pack">CREDIT PACK</a><a href="#pricing-operations">METERED OPERATIONS</a><a href="#pricing-included">NO-CREDIT TOOLS</a><a href="#pricing-boundary">PAYMENT BOUNDARY</a>
    </nav>

    <section id="pricing-pack" className="pricing-pack panel" aria-labelledby="pricing-pack-title">
      <div>
        <p className="pricing-label">CURRENT STANDARD ACTION PACK</p>
        <h2 id="pricing-pack-title">12 service credits</h2>
        <p>One fixed pack for a Verified Action authorization and execution observation.</p>
      </div>
      <div className="pricing-pack__amount">
        <span>PACK PRICE</span>
        <strong>$0.12</strong>
        <small>Paid in USDC through x402</small>
      </div>
    </section>

    <ol className="pricing-flow" aria-label="How service credits work">
      <li><span>01 / PREPARE</span><strong>Review the published capability</strong><p>Read-only discovery, action preparation and local receipt review do not use service credits.</p></li>
      <li><span>02 / FUND</span><strong>Choose whether to buy a pack</strong><p>An x402-capable client can purchase the published pack for an authenticated service account.</p></li>
      <li><span>03 / METER</span><strong>Use credits for service operations</strong><p>Authorization acceptance and execution observation consume credits at their published rates.</p></li>
    </ol>

    <section id="pricing-operations" className="pricing-section" aria-labelledby="pricing-operations-title">
      <header className="pricing-section__header">
        <div><span className="pricing-label">METERED OPERATIONS</span><h2 id="pricing-operations-title">See how the credits are used.</h2></div>
        <p>The published production rates are 3 credits for authorization acceptance and 9 credits for execution observation.</p>
      </header>
      <dl className="pricing-operations">
        {operations.map((operation) => <div className="pricing-operation" key={operation.name}>
          <dt><strong>{operation.name}</strong><span>{operation.description}</span></dt>
          <dd><strong>{operation.credits}</strong><span>{operation.price}</span></dd>
        </div>)}
      </dl>
    </section>

    <section id="pricing-included" className="pricing-section pricing-included panel" aria-labelledby="pricing-included-title">
      <div>
        <span className="pricing-label">NO CREDITS REQUIRED</span>
        <h2 id="pricing-included-title">Read and prepare before you meter.</h2>
        <p>These read-only or preparation steps do not require service credits:</p>
      </div>
      <ul>{includedWithoutCredits.map((item) => <li key={item}>{item}</li>)}</ul>
    </section>

    <section id="pricing-boundary" className="pricing-boundary" aria-labelledby="pricing-boundary-title">
      <div><span className="pricing-label">AUTHORIZATION BOUNDARY</span><h2 id="pricing-boundary-title">Payment does not authorize the transaction.</h2></div>
      <div>
        <p>New accounts start with zero service credits. PriorSeal does not grant free credits or charge a wallet automatically. To buy the pack, use an x402-capable payment client with the account’s OAuth credential; this page and the public Agent plugin never start a payment.</p>
        <p>The individual principal’s wallet signature authorizes the bounded action. The integrator controls execution and transaction signing. PriorSeal never holds wallet keys or signs or broadcasts the subject-chain transaction.</p>
      </div>
    </section>
  </PublicToolShell>
}
