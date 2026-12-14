import { Link } from 'react-router-dom'
import { PublicToolShell } from '../components'
import '../public-information.css'
import '../public-outcomes.css'

export function PublicNotFoundPage() {
  return <PublicToolShell className="public-document public-info-document public-missing">
    <article className="public-info-article">
      <span className="outcome-index">PRIORSEAL / 404</span>
      <h1 data-route-heading tabIndex={-1}>This page is not available.</h1>
      <p className="public-document__lede">The address may have changed, or the page may no longer be available. Use the main navigation above, or choose a destination below to continue with PriorSeal.</p>
      <nav className="public-missing__routes" aria-label="Useful pages">
        <Link to="/"><span>01 / OVERVIEW</span><strong>Understand the evidence flow</strong><small>See how bounded authorization connects to execution evidence.</small><b aria-hidden="true">↗</b></Link>
        <Link to="/verify"><span>02 / VERIFY</span><strong>Review a receipt locally</strong><small>Check a receipt against a trusted issuer key in your browser.</small><b aria-hidden="true">↗</b></Link>
        <Link to="/developers"><span>03 / DEVELOPERS</span><strong>Build with PriorSeal</strong><small>Explore supported SDK, REST API and MCP integration paths.</small><b aria-hidden="true">↗</b></Link>
      </nav>
      <div className="public-missing__footer"><span>PRIORSEAL / VERIFIED ACTION</span><span>404 / UNKNOWN ADDRESS</span></div>
    </article>
  </PublicToolShell>
}
