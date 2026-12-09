import { cloneElement, createContext, isValidElement, useCallback, useContext, useEffect, useId, useState, type ReactElement, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { PriorSealMark } from './brand'
import { getCapabilities, type Capabilities } from './lib/api'
import { short } from './lib/format'
import { summarizeWalletGuardedAction, type WalletGuardedAction } from 'priorseal-sdk'

export function Logo() { return <Link className="logo" to="/" aria-label="PriorSeal public home"><span className="logo-symbol"><PriorSealMark /></span><span className="logo-type">PriorSeal<small>Verified Action</small></span></Link> }
export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) { const [copied, setCopied] = useState(false); return <button type="button" className="copy-button" aria-live="polite" onClick={async () => { try { await navigator.clipboard?.writeText(value); setCopied(true); window.setTimeout(() => setCopied(false), 1600) } catch { setCopied(false) } }}>{copied ? 'Copied' : label}</button> }
export function CodeValue({ value, title }: { value?: string | null; title?: string }) { return <span className="code-value" title={title ?? value ?? ''}>{short(value)}{value && <CopyButton value={value} />}</span> }
export function Status({ value, small = false }: { value?: string | null; small?: boolean }) {
  const text = value ?? 'UNKNOWN'
  const tokens = new Set(text.toUpperCase().split(/[\s_]+/))
  const contains = (values: string[]) => values.some((candidate) => tokens.has(candidate))
  const upper = text.toUpperCase()
  const tone = upper === 'NON_COMPLIANT' || contains(['BLOCKED', 'FAILED', 'INVALID', 'MISSING', 'REVERTED', 'EXPIRED', 'ERROR', 'MISMATCH', 'OFFLINE']) || upper === 'NOT_FOUND' ? 'danger' : upper === 'NOT_ASSESSABLE' || contains(['PENDING', 'CHECKING', 'INACTIVE', 'UNDETERMINED', 'REORGED', 'UNKNOWN', 'INSUFFICIENT']) ? 'warning' : contains(['COMPLIANT', 'COMPLETED', 'CONFIRMED', 'VALID', 'BOUND', 'ACTIVE', 'OK', 'SIGNED', 'ACCEPTED', 'AUTHORIZED', 'READY', 'ONLINE', 'HEALTHY', 'CLEAR']) ? 'success' : 'neutral'
  return <span className={'status ' + tone + (small ? ' small' : '')}><span aria-hidden="true">{tone === 'success' ? '✓' : tone === 'danger' ? '!' : '•'}</span>{text.replaceAll('_', ' ')}</span>
}
export function Notice({ tone = 'info', title, children }: { tone?: 'info' | 'warning' | 'danger' | 'success'; title: string; children: ReactNode }) { return <section className={'notice ' + tone} role={tone === 'danger' ? 'alert' : 'status'}><span className="notice-icon" aria-hidden="true">{tone === 'warning' ? '!' : tone === 'danger' ? '×' : 'i'}</span><div><strong>{title}</strong><p>{children}</p></div></section> }
export function Empty({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) { return <div className="empty"><div className="empty-icon" aria-hidden="true">∅</div><h3>{title}</h3><p>{children}</p>{action}</div> }
export function LoadingState({ label }: { label: string }) { return <div className="loading" role="status" aria-live="polite"><span>{label}</span><span className="loading-lines" aria-hidden="true"><i /><i /><i /></span></div> }
export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: ReactNode }) {
  const descriptionId = useId()
  const child = isValidElement(children) ? cloneElement(children as ReactElement<{ 'aria-describedby'?: string; 'aria-labelledby'?: string; 'aria-invalid'?: boolean }>, {
    'aria-describedby': error || hint ? descriptionId : undefined,
    'aria-labelledby': `${descriptionId}-label`,
    'aria-invalid': error ? true : undefined,
  }) : children
  return <label className="field"><span className="field-label" id={`${descriptionId}-label`}>{label}</span>{child}{error ? <span id={descriptionId} className="field-error">{error}</span> : hint && <span id={descriptionId} className="field-hint">{hint}</span>}</label>
}
export function PageHeader({ eyebrow, title, children, actions }: { eyebrow?: string; title: string; children?: ReactNode; actions?: ReactNode }) { return <div className="page-header"><div className="page-heading">{eyebrow && <p className="eyebrow">{eyebrow}</p>}<h1 data-route-heading tabIndex={-1}>{title}</h1>{children && <p className="lede">{children}</p>}</div>{actions && <div className="header-actions">{actions}</div>}</div> }

/** A reusable, presentation-only card. Integrators persist and transition the SDK record themselves. */
export function GuardedActionCard({ action }: { action: WalletGuardedAction }) {
  const summary = summarizeWalletGuardedAction(action)
  return <article className="panel" aria-label={`Guarded action ${action.actionId}`}>
    <span className="exact-index">GUARDED ACTION / {action.chainId}</span>
    <div className="receipt-badges"><Status value={summary.state} /><Status value={summary.terminal ? 'TERMINAL' : 'IN PROGRESS'} small /></div>
    <h2>{summary.title}</h2>
    <p>{summary.detail}</p>
    <dl className="data-grid">
      <div><dt>Action</dt><dd><CodeValue value={action.actionId} /></dd></div>
      <div><dt>Intent</dt><dd><CodeValue value={action.intentId} /></dd></div>
      <div><dt>Transaction</dt><dd><CodeValue value={action.submission?.txHash} /></dd></div>
      <div><dt>Receipt</dt><dd><CodeValue value={action.observation?.receiptId} /></dd></div>
    </dl>
    <Notice tone={summary.state === 'RISK_BLOCKED' || summary.state === 'FAILED' ? 'danger' : summary.state === 'UNKNOWN' ? 'warning' : 'info'} title="Next safe step">{summary.nextStep}</Notice>
  </article>
}

type ToolPageContext = {
  capabilities: Capabilities | null
  capabilitiesState: 'loading' | 'ready' | 'unavailable'
  capabilitiesError: string
  refreshCapabilities: () => void
}

const ToolPageContext = createContext<ToolPageContext>({ capabilities: null, capabilitiesState: 'loading', capabilitiesError: '', refreshCapabilities: () => {} })

export function useDeploymentCapabilities() {
  return useContext(ToolPageContext)
}

export function PublicToolShell({ children }: { children: ReactNode }) {
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null)
  const [capabilitiesState, setCapabilitiesState] = useState<'loading' | 'ready' | 'unavailable'>('loading')
  const [capabilitiesError, setCapabilitiesError] = useState('')
  const refreshCapabilities = useCallback(() => {
    setCapabilitiesState('loading')
    setCapabilitiesError('')
    getCapabilities().then((value) => {
      setCapabilities(value)
      setCapabilitiesState('ready')
    }).catch((caught: Error) => {
      setCapabilities(null)
      setCapabilitiesState('unavailable')
      setCapabilitiesError(caught.message)
    })
  }, [])

  useEffect(() => { refreshCapabilities() }, [refreshCapabilities])

  return <ToolPageContext.Provider value={{ capabilities, capabilitiesState, capabilitiesError, refreshCapabilities }}>
    <div className="public-tool-shell">
      <header className="public-tool-header">
        <Logo />
        <nav aria-label="PriorSeal tools"><Link to="/developers">Guide</Link><Link to="/api">API</Link><Link to="/sdk">SDK</Link><Link to="/keys">Keys</Link><Link to="/verify">Verify</Link></nav>
      </header>
      <main id="main-content" className="public-tool-main">{children}</main>
    </div>
  </ToolPageContext.Provider>
}
