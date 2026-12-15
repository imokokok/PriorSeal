import { cloneElement, isValidElement, useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { PriorSealMark } from './brand'
import { short } from './lib/format'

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

export function PublicToolShell({ children, className = '' }: { children: ReactNode; className?: string }) {
  const { pathname } = useLocation()
  const [developersMenuOpen, setDevelopersMenuOpen] = useState(false)
  const developersMenuId = useId()
  const developersMenuRef = useRef<HTMLDivElement>(null)
  const developersToggleRef = useRef<HTMLButtonElement>(null)
  const developersPointerInsideRef = useRef(false)
  const overviewActive = pathname === '/'
  const verifyActive = pathname === '/verify' || pathname.startsWith('/verify/')
  const developersActive = pathname === '/developers' || pathname === '/sdk' || pathname === '/api' || pathname.startsWith('/integrations/') || pathname === '/oauth/authorize'
  const pricingActive = pathname === '/pricing' || pathname.startsWith('/pricing/')

  useEffect(() => {
    setDevelopersMenuOpen(false)
  }, [pathname])

  useEffect(() => {
    if (!developersMenuOpen) return
    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !developersMenuRef.current?.contains(event.target)) {
        setDevelopersMenuOpen(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDevelopersMenuOpen(false)
        developersToggleRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [developersMenuOpen])

  return <div className="public-tool-shell">
    <header className="public-tool-header">
      <Logo />
      <nav aria-label="PriorSeal navigation">
        <Link to="/" className={overviewActive ? 'is-current' : undefined} aria-current={overviewActive ? 'page' : undefined}>Overview</Link>
        <Link to="/verify" className={verifyActive ? 'is-current' : undefined} aria-current={verifyActive ? 'page' : undefined}>Verify</Link>
        <div
          className="developer-menu"
          ref={developersMenuRef}
          onPointerEnter={(event) => {
            if (event.pointerType !== 'mouse') return
            developersPointerInsideRef.current = true
            setDevelopersMenuOpen(true)
          }}
          onPointerLeave={(event) => {
            if (event.pointerType !== 'mouse') return
            developersPointerInsideRef.current = false
            setDevelopersMenuOpen(false)
          }}
        >
          <Link to="/developers" className={developersActive ? 'is-current' : undefined} aria-current={developersActive ? 'page' : undefined}>Developers</Link>
          <button
            ref={developersToggleRef}
            type="button"
            className={'developer-menu__toggle' + (developersMenuOpen ? ' is-open' : '')}
            aria-label={developersMenuOpen ? 'Close developer pages' : 'Open developer pages'}
            aria-expanded={developersMenuOpen}
            aria-controls={developersMenuId}
            onClick={() => {
              if (developersPointerInsideRef.current) {
                setDevelopersMenuOpen(true)
                return
              }
              setDevelopersMenuOpen((open) => !open)
            }}
          ><svg aria-hidden="true" viewBox="0 0 12 8"><path d="m1 1.5 5 5 5-5" /></svg></button>
          <div id={developersMenuId} className="developer-menu__links" role="group" aria-label="Developer pages" hidden={!developersMenuOpen}>
            <Link to="/developers" aria-current={pathname === '/developers' ? 'page' : undefined} onClick={() => setDevelopersMenuOpen(false)}><span>Overview</span><small>Workflow &amp; capabilities</small></Link>
            <Link to="/sdk" aria-current={pathname === '/sdk' ? 'page' : undefined} onClick={() => setDevelopersMenuOpen(false)}><span>TypeScript SDK</span><small>Typed client for browser &amp; Node</small></Link>
            <Link to="/api" aria-current={pathname === '/api' ? 'page' : undefined} onClick={() => setDevelopersMenuOpen(false)}><span>REST API</span><small>Endpoints, requests &amp; responses</small></Link>
            <Link to="/integrations/mcp" aria-current={pathname === '/integrations/mcp' ? 'page' : undefined} onClick={() => setDevelopersMenuOpen(false)}><span>MCP</span><small>Agent tools &amp; evidence</small></Link>
          </div>
        </div>
        <Link to="/pricing" className={pricingActive ? 'is-current' : undefined} aria-current={pricingActive ? 'page' : undefined}>Pricing</Link>
      </nav>
    </header>
    <main id="main-content" className={'public-tool-main ' + className}>{children}</main>
  </div>
}
