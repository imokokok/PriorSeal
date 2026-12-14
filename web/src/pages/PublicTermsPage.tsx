import { Link } from 'react-router-dom'
import { PublicToolShell } from '../components'
import '../public-information.css'

const contact = 'contact@priorseal.xyz'

export function PublicTermsPage() {
  return <PublicToolShell className="public-document public-info-document public-terms">
    <article className="public-info-article">
      <header className="public-info-hero">
        <p className="eyebrow">PUBLIC SERVICE TERMS &amp; RISK / 001</p>
        <h1 data-route-heading tabIndex={-1}>Bounded service.<br />User control.</h1>
        <p className="public-document__lede">These public pilot terms describe the current PriorSeal service boundary. They are deliberately narrower than a brokerage, custody, exchange, investment-advice or autonomous-trading service.</p>
      </header>

      <div className="public-info-facts" aria-label="Service terms at a glance">
        <div><span>THE SERVICE</span><strong>Authorize · observe · review</strong><p>One bounded action with evidence.</p></div>
        <div><span>YOUR WALLET</span><strong>You remain in control</strong><p>Your wallet signs and pays network fees.</p></div>
        <div><span>PAYMENTS</span><strong>Service credits only</strong><p>Payment does not authorize an action.</p></div>
      </div>

      <div className="public-info-layout">
        <aside className="public-info-index" aria-label="Terms contents"><span>IN THIS DOCUMENT</span><nav aria-label="Terms sections">
          <a href="#service">01 / The service</a><a href="#wallet">02 / Your wallet and decision</a><a href="#risks">03 / Risks</a><a href="#payments">04 / Payments and refunds</a><a href="#availability">05 / Availability and changes</a><a href="#contact">06 / Contact</a>
        </nav><Link to="/support">Need help? Visit support →</Link></aside>
        <div className="public-info-sections">
          <section id="service"><span className="public-info-number">01 / SERVICE</span><div><h2>What PriorSeal provides</h2><p>PriorSeal helps an application or Agent prepare one bounded action, present the exact review, retain the principal’s confirmation, and preserve evidence afterward. The service is operated by YuTao Peng under the PriorSeal name. Questions about the service go to <a href={`mailto:${contact}`}>{contact}</a>.</p><p>PriorSeal does not hold customer assets, request a transaction-signing key, choose an investment, guarantee token safety, price, route availability, settlement or profit. A receipt establishes only the authorization and observation claims it contains.</p></div></section>
          <section id="wallet"><span className="public-info-number">02 / WALLET &amp; DECISION</span><div><h2>Your wallet and decision</h2><p>You remain responsible for understanding the destination, asset, amount, contract call and fees described by your application, along with the expiry and wallet prompts, before signing. Your wallet remains the signer and network-fee payer. An Agent proposal is context, not investment advice or a guarantee of quality.</p><p>If an outcome is unknown, ask your integration to observe the original transaction; PriorSeal will not create or submit a replacement action.</p></div></section>
          <section id="risks"><span className="public-info-number">03 / RISK</span><div><h2>Risks you accept</h2><p>Digital-asset transactions can be irreversible and may fail, be delayed, be front-run, settle at an unfavorable price, or interact with unavailable third-party infrastructure. Token, smart-contract, wallet, network, routing, price, liquidity, tax and regulatory risks remain yours.</p><p>Do not use the service where its use is prohibited or where you cannot independently assess the action.</p></div></section>
          <section id="payments"><span className="public-info-number">04 / PAYMENTS</span><div><h2>Service, payments and refunds</h2><p>Wallet sign-in opens a PriorSeal service account and starts with zero service credits. There is no recurring subscription. When public x402 access is enabled, the current Standard Action credit pack provides 12 service credits for $0.12; the live quote shown at checkout controls the purchase. Credits are consumed only for the metered PriorSeal authorization and observation service, at the rates disclosed by the service. Credit purchases require an x402-capable client. Payment or wallet sign-in does not authorize or execute a subject-chain transaction. A displayed capability or reference price is not a separate offer. Any design-partner fee, delivery scope and support commitment are agreed in writing before service begins.</p><p>YuTao Peng is the manual refund decision owner for an agreed pilot. There is no automatic refund path for an onchain payment, network fee, completed PriorSeal service, or result of the subject-chain action. Documented duplicate charges, billing errors and paid-but-undelivered PriorSeal service are reviewed through <a href={`mailto:${contact}?subject=Billing%20%2F%20PriorSeal`}>{contact}</a>. Any approved refund is returned only after the payment reference and service record are reviewed.</p><Link className="public-info-inline-link" to="/pricing">Review current service pricing →</Link></div></section>
          <section id="availability"><span className="public-info-number">05 / AVAILABILITY</span><div><h2>Availability and changes</h2><p>PriorSeal is a public online service and may be paused or changed to protect users or maintain service integrity. PriorSeal will publish material changes to this page before applying them to a newly presented paid service. Do not use the service where you cannot independently assess the action or where use is prohibited.</p><p>PriorSeal does not custody assets, sign or broadcast the subject-chain action, or sign on a user’s behalf.</p></div></section>
          <section id="contact"><span className="public-info-number">06 / CONTACT</span><div><h2>Contact</h2><p>For support, security, privacy, billing or service access, email <a href={`mailto:${contact}`}>{contact}</a>. Never send credentials, secret phrases, private keys or raw signed payloads by email.</p><Link className="public-info-inline-link" to="/support">Open support and security guidance →</Link></div></section>
          <footer><Link to="/privacy">Privacy and storage</Link><span>Effective 13 December 2026</span></footer>
        </div>
      </div>
    </article>
  </PublicToolShell>
}
