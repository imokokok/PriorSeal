import { Link } from 'react-router-dom'
import { PublicToolShell } from '../components'
import '../public-information.css'

const contact = 'contact@priorseal.xyz'

export function SupportPage() {
  return <PublicToolShell className="public-document public-info-document public-support">
    <article className="public-info-article">
      <header className="public-info-hero">
        <p className="eyebrow">SUPPORT &amp; SECURITY / 001</p>
        <h1 data-route-heading tabIndex={-1}>A clear route<br />to the right help.</h1>
        <p className="public-document__lede">Use one accountable contact channel for product help, feedback, privacy requests, security reports, billing questions and service access. PriorSeal does not provide chat-based wallet recovery or transaction execution support.</p>
      </header>

      <div className="public-info-facts public-support-facts" aria-label="Support at a glance">
        <div><span>CONTACT</span><strong><a href={`mailto:${contact}`}>{contact}</a></strong><p>Choose a subject below so the request is routed clearly.</p></div>
        <div><span>RESPONSE CHANNEL</span><strong>Email by subject</strong><p>Choose a topic below so the request reaches the right support queue.</p></div>
        <div><span>SAFETY RULE</span><strong>Keep secrets private</strong><p>PriorSeal will never ask for wallet or Agent secrets.</p></div>
      </div>

      <div className="public-support-guide">
        <section className="public-support-routing" aria-labelledby="support-routing-title">
          <header><span className="public-info-number">CONTACT ROUTING / 01</span><h2 id="support-routing-title">Choose a subject.</h2><p>Start with the category that best matches your request. Share only public identifiers and a redacted description.</p></header>
          <div className="support-routes">
            <a href={`mailto:${contact}?subject=Support%20%2F%20PriorSeal`}><span>01 / PRODUCT</span><strong>Support</strong><small>Capability mismatch or access question</small><span aria-hidden="true">↗</span></a>
            <a href={`mailto:${contact}?subject=Feedback%20%2F%20PriorSeal`}><span>02 / IMPROVEMENT</span><strong>Feedback</strong><small>Clarity, usability or documentation</small><span aria-hidden="true">↗</span></a>
            <a href={`mailto:${contact}?subject=Security%20%2F%20PriorSeal`}><span>03 / INCIDENT</span><strong>Security</strong><small>Exposure, unsafe behavior or unknown result</small><span aria-hidden="true">↗</span></a>
            <a href={`mailto:${contact}?subject=Privacy%20%2F%20PriorSeal`}><span>04 / DATA</span><strong>Privacy</strong><small>Access, correction or deletion review</small><span aria-hidden="true">↗</span></a>
            <a href={`mailto:${contact}?subject=Billing%20%2F%20PriorSeal`}><span>05 / PAYMENT</span><strong>Billing</strong><small>Duplicate charge or service delivery</small><span aria-hidden="true">↗</span></a>
          </div>
          <p className="public-support-routing__access">For account access, use the subject <strong>Access</strong>. Email <a href={`mailto:${contact}?subject=Access%20%2F%20PriorSeal`}>{contact}</a>.</p>
        </section>

        <div className="public-info-layout public-support-layout">
          <aside className="public-info-index" aria-label="Support contents"><span>REQUEST GUIDE</span><nav aria-label="Support sections">
            <a href="#feedback">01 / Product feedback</a><a href="#security">02 / Security and outcomes</a><a href="#billing">03 / Billing and refunds</a><a href="#privacy-requests">04 / Privacy requests</a><a href="#access">05 / Service access</a>
          </nav><Link to="/developers">Review product capabilities →</Link></aside>
          <div className="public-info-sections">
            <section id="feedback"><span className="public-info-number">01 / FEEDBACK</span><div><h2>Product feedback</h2><p>For a clarity, usability or documentation observation, email <a href={`mailto:${contact}?subject=Feedback%20%E2%80%94%20PriorSeal`}>{contact}</a> with the screen or step, the expected outcome and a redacted description. For public open-source discussion, open a <a href="https://github.com/imokokok/PriorSeal/issues/new" target="_blank" rel="noreferrer">redacted PriorSeal issue</a>.</p><p>Do not send a seed phrase, private key, wallet address, transaction signature or payload, Agent credential, customer data, or confidential commercial information.</p></div></section>
            <section id="security"><span className="public-info-number">02 / SECURITY</span><div><h2>Security and unknown outcomes</h2><p>For suspected account compromise, credential exposure, unsafe route behavior, or an unknown transaction outcome, write <strong>Security</strong> in the subject. Include only a public transaction signature, receipt ID, approximate time and a redacted description.</p><p>Do not send a seed phrase, private key, raw signed transaction, wallet signature, Agent credential, payment signature or recovery phrase. PriorSeal will never ask for them.</p><aside className="public-info-callout"><strong>Unknown execution result?</strong><span>Ask your integration to observe the original transaction. PriorSeal does not create or submit a replacement action.</span></aside></div></section>
            <section id="billing"><span className="public-info-number">03 / BILLING</span><div><h2>Billing and refunds</h2><p>Use <strong>Billing</strong> for a duplicate Verified Action charge, an apparent service-delivery failure, or a service-credit question. A request must include the public payment or receipt reference, not a secret.</p><p>YuTao Peng reviews documented duplicate charges, billing mistakes and paid-but-undelivered service manually; PriorSeal does not promise an automatic refund for consumed service, network fees, market losses, or a user-signed action.</p><Link className="public-info-inline-link" to="/pricing">See the current service credit schedule →</Link></div></section>
            <section id="privacy-requests"><span className="public-info-number">04 / PRIVACY</span><div><h2>Privacy requests</h2><p>Use <strong>Privacy</strong> to request access, correction or deletion review for server-side information. Locally saved trust profiles can be deleted from the Privacy page. Server-side deletion requests are evaluated against evidence integrity, security, fraud prevention and applicable retention obligations; do not email sensitive wallet material to prove ownership.</p><Link className="public-info-inline-link" to="/privacy">Read privacy and storage details →</Link></div></section>
            <section id="access"><span className="public-info-number">05 / ACCESS</span><div><h2>Service access</h2><p>The public x402 offer is one service-credit checkout for an authenticated Agent account. Receipt evidence is available from the receipt Review endpoint without a separate export charge. Use <strong>Support</strong> to report a capability mismatch. The contact channel cannot approve an action, widen a route limit, sign for a user, or resubmit an unknown transaction.</p></div></section>
            <footer><Link to="/">← Return to PriorSeal</Link><span>Effective 21 October 2026</span></footer>
          </div>
        </div>
      </div>
    </article>
  </PublicToolShell>
}
