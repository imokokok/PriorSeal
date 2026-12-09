import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { LoadingState, Notice, PageHeader, PublicToolShell, Status } from '../components'
import { publishedCapabilityFeatures } from '../features/capabilities/feature-registry'
import { getCapabilities, type Capabilities } from '../lib/api'
import { chains, dateTime } from '../lib/format'
import '../developer-hub.css'

const actionSteps = [
  { index: '01', label: 'PROPOSE', title: 'The Agent proposes one exact action.', copy: 'Describe the principal, executor, target, parameters and validity window your system needs to review.' },
  { index: '02', label: 'APPROVE', title: 'The principal signs its boundary.', copy: 'Your wallet or signing service reviews the canonical intent and produces the authorization signature.' },
  { index: '03', label: 'EXECUTE', title: 'Your system submits; PriorSeal observes.', copy: 'Keep the transaction gate, signing key and broadcast path in the infrastructure you operate.' },
  { index: '04', label: 'REVIEW', title: 'Share a receipt that can be checked.', copy: 'Export the signed record and let users or reviewers verify it with independently confirmed trust.' },
] as const

const integrationSurfaces = [
  { label: 'TYPESCRIPT SDK', title: 'Use the typed client', copy: 'Prepare authorization, collect signatures in your environment, record execution and verify evidence locally.', to: '/sdk', action: 'Open SDK guide' },
  { label: 'REST API', title: 'Use your own stack', copy: 'Call the same authorization, observation and evidence services from an integration you already operate.', to: '/api', action: 'Open API reference' },
  { label: 'MCP', title: 'Connect an Agent client', copy: 'Expose preparation, recording and evidence tools to a compatible MCP client while keeping execution under your control.', to: '/integrations/mcp', action: 'Open MCP guide' },
] as const

export function DeveloperHubPage() {
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null)
  const [capabilitiesError, setCapabilitiesError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const features = useMemo(() => publishedCapabilityFeatures(capabilities), [capabilities])
  const networkNames = capabilities?.chains.map((chainId) => chains[chainId] ?? (chainId === 0 ? 'Solana' : `Chain ${chainId}`)) ?? []

  useEffect(() => {
    let active = true
    setCapabilities(null)
    setCapabilitiesError('')
    getCapabilities().then((value) => {
      if (active) setCapabilities(value)
    }).catch((caught: Error) => {
      if (active) setCapabilitiesError(caught.message)
    })
    return () => { active = false }
  }, [refresh])

  return <PublicToolShell>
    <PageHeader eyebrow="PRIORSEAL / AGENT INTEGRATION" title="One Agent action, from proposal to proof.">PriorSeal gives your Agent a bounded approval and a portable record of what followed. Your wallet or execution service keeps ownership of signing and submission.</PageHeader>

    <section className="developer-path" aria-label="PriorSeal Agent action flow">
      {actionSteps.map((step) => <article key={step.index}><span>{step.index} / {step.label}</span><h2>{step.title}</h2><p>{step.copy}</p></article>)}
    </section>

    <section className="developer-optional panel" aria-labelledby="optional-decision-title">
      <div><span>OPTIONAL DECISION INPUT</span><h2 id="optional-decision-title">Bring the policy you already trust.</h2></div>
      <p>PriorSeal works with or without Insight. If your policy requires an Insight assessment or another external decision, verify it and bind its digest to the action before asking a principal to sign. Your system enforces that requirement at the submission boundary.</p>
    </section>

    <section className="developer-capabilities" id="capabilities" aria-labelledby="developer-capabilities-title">
      <header><div><span className="developer-section-index">LIVE DEPLOYMENT</span><h2 id="developer-capabilities-title">Check what this service supports now.</h2></div><p>Availability comes from the published deployment document. It describes this deployment, not every possible integration.</p></header>
      {!capabilities && !capabilitiesError && <LoadingState label="Reading published capabilities…" />}
      {capabilitiesError && <div className="developer-capability-error"><Notice tone="warning" title="Live capabilities are unavailable">{capabilitiesError} No deployment-specific support claim is shown until the document can be read.</Notice><button className="developer-retry" type="button" onClick={() => setRefresh((value) => value + 1)}>Try again →</button></div>}
      {capabilities && <>
        <div className="developer-capability-summary" aria-label="Deployment status">
          <article><span>WORKFLOW</span><strong><Status value={capabilities.workflowReady ? 'READY' : 'NOT_ASSESSABLE'} /></strong><small>{capabilities.workflowReady ? 'Required service dependencies report ready.' : 'Review the current configuration before integrating.'}</small></article>
          <article><span>NETWORKS</span><strong>{networkNames.join(' · ') || 'Not published'}</strong><small>Scope published by this deployment.</small></article>
          <article><span>PROOF MODE</span><strong>{capabilities.proofMode}</strong><small>Checked {dateTime(capabilities.checkedAt)}.</small></article>
          <article><span>AUTHORIZERS</span><strong>{capabilities.authorizers.join(' · ') || 'Not published'}</strong><small>Use only a method supported by the signed profile.</small></article>
        </div>
        <div className="developer-feature-list">
          {features.map((feature, index) => <article key={feature.id}>
            <div className="developer-feature-list__title"><span>{String(index + 1).padStart(2, '0')} / AVAILABLE</span><h3>{feature.title}</h3></div>
            <div className="developer-feature-list__body"><p>{feature.description}</p><details><summary>Evidence scope and limits</summary><dl><div><dt>Establishes</dt><dd>{feature.establishes}</dd></div><div><dt>Does not establish</dt><dd>{feature.doesNotEstablish}</dd></div></dl></details></div>
            <Link className="text-link" to={feature.to}>{feature.action} →</Link>
          </article>)}
        </div>
      </>}
    </section>

    <section className="developer-surfaces" aria-labelledby="developer-surfaces-title">
      <header><div><span className="developer-section-index">IMPLEMENTATION</span><h2 id="developer-surfaces-title">Choose how to connect.</h2></div><p>These are integration surfaces for the same action flow.</p></header>
      <div className="developer-resource-grid">{integrationSurfaces.map((surface) => <article className="panel developer-resource" key={surface.to}><span>{surface.label}</span><h3>{surface.title}</h3><p>{surface.copy}</p><Link className="text-link" to={surface.to}>{surface.action} →</Link></article>)}</div>
    </section>

    <section className="developer-boundary panel"><div><span>EXECUTION BOUNDARY</span><h2>Your system controls execution; PriorSeal records and proves its supported boundary.</h2></div><p>A valid authorization does not submit a transaction, and an observed execution does not make it safe. Keep signing, policy enforcement and submission in your system. Published issuer keys help discover verification material; confirm the issuer, audience and key through a separate trusted channel before relying on a receipt.</p><div><Link className="button primary" to="/verify">Review a receipt</Link></div></section>
  </PublicToolShell>
}
