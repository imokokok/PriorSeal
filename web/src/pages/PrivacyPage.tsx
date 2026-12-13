import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { PriorSealMark } from '../brand'
import { getStoragePreference, openStoragePreferences, storagePreferenceEvent } from '../lib/storage'
import '../privacy-document.css'

export function PrivacyPage() {
  const [preference, setPreference] = useState(getStoragePreference)

  useEffect(() => {
    const update = () => setPreference(getStoragePreference())
    window.addEventListener(storagePreferenceEvent, update)
    return () => window.removeEventListener(storagePreferenceEvent, update)
  }, [])

  return <main id="main-content" className="public-document privacy-document">
    <header className="public-document__nav"><Link className="logo" to="/" aria-label="PriorSeal home"><span className="logo-symbol"><PriorSealMark /></span><span className="logo-type">PriorSeal<small>Verified Action</small></span></Link><Link to="/developers">Agent developer guide →</Link></header>
    <article>
      <div className="privacy-document__hero">
        <p className="eyebrow">PRIVACY &amp; STORAGE / 001</p>
        <h1 data-route-heading tabIndex={-1}>Privacy in plain language</h1>
        <p className="public-document__lede">PriorSeal is designed to verify evidence without behavioural profiling. This page describes what the public web tools store, when information leaves your browser, and how to request privacy help.</p>
        <div className="privacy-principles" aria-label="Privacy at a glance">
          <div><span>01 / TRACKING</span><strong>No third-party analytics</strong></div>
          <div><span>02 / TRUST</span><strong>Your device, your choice</strong></div>
          <div><span>03 / TRANSFER</span><strong>Explicit API requests</strong></div>
        </div>
      </div>

      <div className="privacy-document__body">
        <aside className="privacy-index" aria-label="On this page"><span>IN THIS DOCUMENT</span><nav><a href="#tracking">01 / Cookies and tracking</a><a href="#local-storage">02 / Trust-profile storage</a><a href="#choice-record">03 / Your choice record</a><a href="#data-transfer">04 / When data is sent</a><a href="#your-controls">05 / Your controls</a><a href="#contact">06 / Contact and requests</a></nav><small>Current web application<br />13 December 2026 revision</small></aside>
        <div className="privacy-sections">
          <section id="tracking" className="privacy-section"><span className="privacy-section__number">01 / TRACKING</span><div><h2>Cookies and tracking</h2><p>The current PriorSeal web application does not set cookies, include advertising or cross-site tracking scripts, or send browser interaction analytics. It has no third-party analytics SDK.</p></div></section>
          <section id="local-storage" className="privacy-section"><span className="privacy-section__number">02 / LOCAL STORAGE</span><div><h2>Trust-profile storage</h2><p>If you choose “Allow trust-profile saving”, PriorSeal can use browser local storage to retain up to 20 confirmed issuer trust profiles, including public keys, audiences and key validity windows. These profiles support later verification on this device. They stay here until you delete them or clear browser storage.</p><p>If you choose “Use without saving”, trust profiles are not saved persistently. Verification inputs and results stay in the current page.</p></div></section>
          <section id="choice-record" className="privacy-section"><span className="privacy-section__number">03 / PREFERENCE</span><div><h2>Your choice record</h2><p>PriorSeal stores one functional preference record to remember whether trust-profile saving is allowed. The choice expires after 180 days and can be changed at any time. It is not used to identify you across websites.</p></div></section>
          <section id="data-transfer" className="privacy-section"><span className="privacy-section__number">04 / DATA TRANSFER</span><div><h2>When data is sent</h2><p>Opening public pages and using the offline verifier does not send receipt contents to an analytics provider. When an Agent or developer tool calls a configured PriorSeal API—for example, to retrieve a receipt or observe a transaction—the request includes the fields needed for that operation. Trust-profile imports and offline evidence are not automatically uploaded.</p><p>To connect an Agent, you may ask your EVM or Solana wallet to sign a one-time login message. The message includes the selected wallet address, OAuth client, redirect URI, requested permissions, service resource, and a one-time nonce. It does not authorize or submit a blockchain transaction. The address and signed challenge are temporarily stored to finish sign-in and are removed by scheduled expiry cleanup. A service account is keyed by a one-way hash of the wallet type and address; PriorSeal does not store the wallet address in the service account row. OAuth codes, access tokens, and refresh tokens are stored only as SHA-256 digests. Access tokens expire after one hour; refresh tokens expire after 30 days and rotate when used.</p><p>Acceptance and execution observation consume PriorSeal service credits. New accounts start at zero credits. The production Standard Action pack is 12 credits for $0.12 through x402. Payment details and settlement records are stored for credit delivery, reconciliation, and fraud prevention; paying for PriorSeal service never authorizes, signs, or broadcasts a subject-chain action.</p><p>For reliability, security and payment delivery, the service may record operational metadata such as the request method and path, request ID, status or error code, payment network, and bounded RPC metrics. Application logs are designed to exclude request bodies, wallet signatures, OAuth tokens, and payment signatures; do not put personal information or secrets in custom identifiers or URL paths.</p></div></section>
          <section id="your-controls" className="privacy-section privacy-section--controls"><span className="privacy-section__number">05 / YOUR CONTROLS</span><div><h2>Your controls</h2><p>Your current choice is <strong>{preference === 'granted' ? 'trust-profile saving allowed' : preference === 'denied' ? 'use without saving' : 'not chosen'}</strong>. You can change it or delete trust profiles saved on this device.</p><button className="button primary" onClick={openStoragePreferences}>Open privacy choices <span aria-hidden="true">↗</span></button></div></section>
          <section id="contact" className="privacy-section"><span className="privacy-section__number">06 / CONTACT</span><div><h2>Contact and requests</h2><p>PriorSeal’s current pilot operator is YuTao Peng. For privacy access, correction or deletion review, email <a href="mailto:contact@priorseal.xyz?subject=Privacy%20%2F%20PriorSeal">contact@priorseal.xyz</a> with the subject <strong>Privacy</strong>. Do not send a seed phrase, private key, Agent credential, raw signature or raw transaction to establish a request.</p><p>Trust profiles saved in this browser can be removed immediately with the control above. Server-side requests are reviewed against the disclosed purpose, evidence integrity, security, fraud prevention and applicable retention obligations. If the collection purpose, data category or retention basis changes materially, this page is updated before the new use begins.</p></div></section>
          <footer><Link to="/">← Return to PriorSeal</Link><span>Last updated 13 December 2026</span></footer>
        </div>
      </div>
    </article>
  </main>
}
