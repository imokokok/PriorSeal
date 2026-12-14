import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { IntegrationNav, LoadingState, Notice, PageHeader, PublicToolShell, Status } from '../components'
import { publishedCapabilityFeatures } from '../features/capabilities/feature-registry'
import { getCapabilities, type Capabilities } from '../lib/api'
import { chains, dateTime } from '../lib/format'
import '../developer-hub.css'

const actionSteps = [
  { index: '01', label: 'PREPARE', title: 'Prepare one bounded action.', copy: 'Your integration builds the supported intent and keeps its policy decisions in the system you operate.' },
  { index: '02', label: 'AUTHORIZE', title: 'The individual signs the boundary.', copy: 'Use a wallet or signing flow supported by the published profile. Signing stays in your environment.' },
  { index: '03', label: 'OBSERVE', title: 'Your system submits; PriorSeal observes.', copy: 'PriorSeal records supported execution evidence. It does not hold keys or broadcast transactions.' },
  { index: '04', label: 'VERIFY', title: 'Review the resulting evidence.', copy: 'Inspect a receipt locally with an issuer and audience trust source confirmed independently.' },
] as const

const integrationSurfaces = [
  { label: 'TYPESCRIPT SDK', title: 'Integrate from TypeScript', copy: 'Prepare authorization, record execution evidence and verify a receipt with the typed client.', to: '/sdk', action: 'Open SDK guide' },
  { label: 'REST API', title: 'Connect your own stack', copy: 'Use the service endpoints for supported authorization, observation and evidence workflows.', to: '/api', action: 'Open API reference' },
  { label: 'MCP', title: 'Connect an Agent client', copy: 'Expose supported PriorSeal tools to a compatible MCP client while your system retains execution control.', to: '/integrations/mcp', action: 'Open MCP guide' },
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
    <PageHeader
      eyebrow="FOR AGENT BUILDERS"
      title="Add verifiable action evidence to your Agent flow."
      actions={<Link className="button secondary" to="/verify">Open receipt verifier</Link>}
    >Connect PriorSeal to the authorization and execution flow you already operate. Your wallet or signing service keeps the keys; your integration keeps policy and transaction submission.
    </PageHeader>

    <IntegrationNav />

    <section className="developer-path" aria-label="PriorSeal Agent action flow">
      {actionSteps.map((step) => <article key={step.index}>
        <span>{step.index} / {step.label}</span>
        <h2>{step.title}</h2>
        <p>{step.copy}</p>
      </article>)}
    </section>

    <section className="developer-surfaces" aria-labelledby="developer-surfaces-title">
      <header>
        <div><span className="developer-section-index">INTEGRATION</span><h2 id="developer-surfaces-title">Choose how to connect.</h2></div>
        <p>Use the interface that fits your Agent stack. Each path connects to the same supported action evidence.</p>
      </header>
      <div className="developer-resource-grid">{integrationSurfaces.map((surface) => <article className="panel developer-resource" key={surface.to}>
        <span>{surface.label}</span><h3>{surface.title}</h3><p>{surface.copy}</p><Link className="text-link" to={surface.to}>{surface.action} →</Link>
      </article>)}</div>
    </section>

    <section className="developer-capabilities" id="capabilities" aria-labelledby="developer-capabilities-title">
      <header><div><span className="developer-section-index">CURRENT DEPLOYMENT</span><h2 id="developer-capabilities-title">Confirm what is supported now.</h2></div><p>Published service capabilities describe this deployment. Check them before relying on a network, authorizer or execution profile.</p></header>
      {!capabilities && !capabilitiesError && <LoadingState label="Reading published capabilities…" />}
      {capabilitiesError && <div className="developer-capability-error"><Notice tone="warning" title="Live capabilities are unavailable">{capabilitiesError} No deployment-specific support claim is shown until the document can be read.</Notice><button className="developer-retry" type="button" onClick={() => setRefresh((value) => value + 1)}>Try again →</button></div>}
      {capabilities && <>
        <div className="developer-capability-summary" aria-label="Published deployment scope">
          <article><span>WORKFLOW</span><strong><Status value={capabilities.workflowReady ? 'READY' : 'NOT_ASSESSABLE'} /></strong><small>{capabilities.workflowReady ? 'Required service dependencies report ready.' : 'Review the current configuration before integrating.'}</small></article>
          <article><span>NETWORKS</span><strong>{networkNames.join(' · ') || 'Not published'}</strong><small>Scope published by this deployment.</small></article>
          <article><span>PROOF MODE</span><strong>{capabilities.proofMode}</strong><small>Checked {dateTime(capabilities.checkedAt)}.</small></article>
          <article><span>AUTHORIZERS</span><strong>{capabilities.authorizers.join(' · ') || 'Not published'}</strong><small>Use a method supported by the signed profile.</small></article>
        </div>
        <div className="developer-feature-list">
          {features.map((feature, index) => <article key={feature.id}>
            <div className="developer-feature-list__title"><span>{('0' + (index + 1)).slice(-2)} / AVAILABLE</span><h3>{feature.title}</h3></div>
            <div className="developer-feature-list__body"><p>{feature.description}</p><details><summary>Evidence scope and limits</summary><dl><div><dt>Establishes</dt><dd>{feature.establishes}</dd></div><div><dt>Does not establish</dt><dd>{feature.doesNotEstablish}</dd></div></dl></details></div>
            <Link className="text-link" to={feature.to}>{feature.action} →</Link>
          </article>)}
        </div>
      </>}
    </section>

    <section className="developer-boundary panel" aria-labelledby="developer-boundary-title">
      <div><span>EXECUTION BOUNDARY</span><h2 id="developer-boundary-title">Keep signing and execution in your system.</h2></div>
      <p>PriorSeal records and verifies supported evidence. It does not custody assets, sign or broadcast transactions, enforce your external policy, assess economic risk or attest that an Agent is trustworthy.</p>
      <div><Link className="button primary" to="/verify">Verify a receipt</Link></div>
    </section>
  </PublicToolShell>
}
