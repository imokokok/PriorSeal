import { cloneElement, createContext, isValidElement, useCallback, useContext, useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { PriorSealMark } from './brand'
import { api, getCapabilities, type Capabilities } from './lib/api'
import { consoleNavigation, matchesConsoleNavigation } from './lib/console-navigation'
import { hasPublishedAuthorization } from './features/capabilities/feature-registry'
import { chains, dateTime, short } from './lib/format'
import { openStoragePreferences } from './lib/storage'
import { trackConversion } from './lib/conversion-measurement'
import { summarizeWalletGuardedAction, type WalletGuardedAction } from 'priorseal-sdk'
import type { Receipt } from './types'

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

type ConsoleContextValue = {
  inShell: boolean
  capabilities: Capabilities | null
  capabilitiesState: 'loading' | 'ready' | 'unavailable'
  capabilitiesError: string
  refreshCapabilities: () => void
}

const AppShellContext = createContext<ConsoleContextValue>({ inShell: false, capabilities: null, capabilitiesState: 'loading', capabilitiesError: '', refreshCapabilities: () => {} })

export function useDeploymentCapabilities() {
  return useContext(AppShellContext)
}

export function AppShell({ children }: { children: ReactNode }) {
  return useContext(AppShellContext).inShell ? <>{children}</> : <AppShellFrame>{children}</AppShellFrame>
}

function AppShellFrame({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [secondaryNavigationOpen, setSecondaryNavigationOpen] = useState(false)
  const [compactNavigation, setCompactNavigation] = useState(false)
  const [apiState, setApiState] = useState<'checking' | 'online' | 'offline'>('checking')
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null)
  const [capabilitiesState, setCapabilitiesState] = useState<'loading' | 'ready' | 'unavailable'>('loading')
  const [capabilitiesError, setCapabilitiesError] = useState('')
  const location = useLocation()
  const menuButton = useRef<HTMLButtonElement>(null)
  const sidebar = useRef<HTMLElement>(null)
  const restoreFocus = useRef<HTMLElement | null>(null)
  const current = [...consoleNavigation].reverse().find((item) => matchesConsoleNavigation(item, location.pathname)) ?? { ...consoleNavigation[0], key: 'missing', index: '—', label: 'Page not found' }
  const pageKey = current.pageKey?.(location.pathname) ?? current.key

  useEffect(() => {
    const media = window.matchMedia('(max-width: 980px)')
    const sync = () => { setCompactNavigation(media.matches); if (!media.matches) setOpen(false) }
    sync()
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [])

  useEffect(() => {
    let active = true
    api.health().then(() => { if (active) setApiState('online') }).catch(() => { if (active) setApiState('offline') })
    return () => { active = false }
  }, [])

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

  useEffect(() => {
    if (!compactNavigation || !open) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const focusable = () => [...(sidebar.current?.querySelectorAll<HTMLElement>('a[href], button:not([disabled])') ?? [])].filter((element) => !element.closest('details:not([open])'))
    window.requestAnimationFrame(() => focusable()[0]?.focus())
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); setOpen(false); return }
      if (event.key !== 'Tab') return
      const items = focusable()
      if (!items.length) return
      const first = items[0]
      const last = items.at(-1)!
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onKeyDown)
      restoreFocus.current?.focus()
    }
  }, [compactNavigation, open])

  function showNavigation() {
    restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : menuButton.current
    setOpen(true)
  }

  const visibleNavigation = consoleNavigation.filter((item) => item.visible?.(capabilities) ?? true)
  const primaryKeys = new Set(['overview', 'new-action', 'evidence', 'verify'])
  const primaryNavigation = visibleNavigation.filter((item) => primaryKeys.has(item.key))
  const secondaryNavigation = visibleNavigation.filter((item) => !primaryKeys.has(item.key))
  const secondaryGroups = [...new Set(secondaryNavigation.map((item) => item.group))]
  const secondaryRouteActive = secondaryNavigation.some((item) => matchesConsoleNavigation(item, location.pathname))
  const actionAvailable = hasPublishedAuthorization(capabilities)
  return <AppShellContext.Provider value={{ inShell: true, capabilities, capabilitiesState, capabilitiesError, refreshCapabilities }}><div className="shell">
    {compactNavigation && open && <button className="sidebar-backdrop" aria-label="Close navigation" onClick={() => setOpen(false)} />}
    <aside ref={sidebar} id="console-navigation" className={open ? 'sidebar open' : 'sidebar'} aria-hidden={compactNavigation && !open} inert={compactNavigation && !open ? true : undefined}>
      <div className="side-top"><Logo /><button type="button" className="mobile-close" onClick={() => setOpen(false)} aria-label="Close navigation">×</button></div>
      <div className="environment"><span className={`live-dot ${apiState}`} /><span>Local collection</span><small>DEVICE SCOPE</small></div>
      <nav aria-label="Console navigation"><div className="nav-group nav-group--primary"><p className="side-caption">Core workflow</p>{primaryNavigation.map((item, index) => <Link key={item.to} to={item.to} onClick={() => setOpen(false)} aria-current={matchesConsoleNavigation(item, location.pathname) ? 'page' : undefined} className={matchesConsoleNavigation(item, location.pathname) ? 'active' : undefined}><span className="nav-index">{String(index + 1).padStart(2, '0')}</span><span>{item.label}</span></Link>)}</div>{secondaryNavigation.length > 0 && <details className="nav-secondary" open={secondaryNavigationOpen || secondaryRouteActive} onToggle={(event) => setSecondaryNavigationOpen(event.currentTarget.open)}><summary>More workspace tools</summary><div className="nav-secondary__body">{secondaryGroups.map((group) => <div className="nav-group" key={group}><p className="side-caption">{group}</p>{secondaryNavigation.filter((item) => item.group === group).map((item) => <Link key={item.to} to={item.to} onClick={() => setOpen(false)} aria-current={matchesConsoleNavigation(item, location.pathname) ? 'page' : undefined} className={matchesConsoleNavigation(item, location.pathname) ? 'active' : undefined}><span className="nav-index">{item.index}</span><span>{item.label}</span></Link>)}</div>)}</div></details>}</nav>
      <div className="side-bottom"><span>Local evidence collection</span><small>Browser activity remains on this device when local saving is allowed. Project archive access appears above when the deployment enables it.</small><button type="button" className="side-privacy" onClick={() => { setOpen(false); openStoragePreferences() }}>Privacy &amp; storage</button><span className="side-accession">PRIORSEAL / LOCAL / 001</span></div>
  </aside>
    <main id="main-content"><header className="app-topbar"><button ref={menuButton} type="button" className="menu" onClick={showNavigation} aria-label="Open navigation" aria-controls="console-navigation" aria-expanded={open}>☰</button><div className="top-title"><span>{current.group} / {current.index}</span><strong>{current.label}</strong></div><div className="topbar-right"><Link className={`api-state ${apiState}`} to="/app/quickstart" aria-label={`API ${apiState}. Open deployment status and readiness details.`}><span className={`live-dot ${apiState}`} /> API {apiState}</Link><Link className="topbar-help" to="/support">Help</Link>{actionAvailable && <Link className="button primary topbar-action" to="/app/actions/new" onClick={() => trackConversion('new_verified_action')}>New verified action</Link>}</div></header><div key={location.pathname} className={`page page-${pageKey}`}>{children}</div></main>
  </div></AppShellContext.Provider>
}

export const receiptPrimaryStatus = (receipt: Receipt) => receipt.compliance?.status ?? receipt.outcome
export function ReceiptSummary({ receipt, timestampStatus }: { receipt: Receipt; timestampStatus?: 'VALID' | 'INVALID' | 'MISSING' | 'NOT_REQUIRED' | 'CHECKING' }) { const navigate = useNavigate(); const timestampLabel = timestampStatus === 'NOT_REQUIRED' ? 'TIMESTAMP N/A' : `TIMESTAMP ${timestampStatus ?? (receipt.authorizationEvidence?.timestamp ? 'ATTACHED' : 'N/A')}`; return <article className="receipt-row"><div><div className="receipt-badges"><Status value={receiptPrimaryStatus(receipt)} />{receipt.executionStatus && <Status value={receipt.executionStatus} small />}<Status value={timestampLabel} small /></div><strong>{receipt.receiptId}</strong><span>{chains[Number(receipt.execution.chainId)] ?? 'Chain ' + receipt.execution.chainId} · {dateTime(receipt.issuedAt)} · receipt claim</span></div><div className="receipt-row-actions"><CodeValue value={receipt.intentHash} /><button type="button" className="text-link" onClick={() => navigate('/app/evidence/' + encodeURIComponent(receipt.receiptId))}>View</button></div></article> }
