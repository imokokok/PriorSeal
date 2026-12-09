import { Link, useLocation } from 'react-router-dom'
import { PriorSealMark } from '../brand'
import { TelegramScenarioMiniAppPage } from './TelegramScenarioMiniAppPage'
import '../public-outcomes.css'

export function PublicNotFoundPage() {
  const location = useLocation()
  if (location.pathname === '/telegram/scenarios') return <TelegramScenarioMiniAppPage />

  return <main id="main-content" className="public-document public-missing">
    <header className="public-document__nav">
      <Link className="logo" to="/" aria-label="PriorSeal home"><span className="logo-symbol"><PriorSealMark /></span><span className="logo-type">PriorSeal<small>Verified Action</small></span></Link>
      <Link to="/developers">Agent developer guide</Link>
    </header>
    <article>
      <span className="outcome-index">PUBLIC COLLECTION / 404</span>
      <h1 data-route-heading tabIndex={-1}>This page is not in the collection.</h1>
      <p className="public-document__lede">The address may have changed, or the page may no longer be available. Continue with the public Agent integration and verification resources.</p>
      <div className="outcome-actions"><Link className="button primary" to="/">Return to the collection</Link><Link className="button secondary" to="/verify">Verify a receipt</Link></div>
      <div className="public-missing__footer"><span>PRIORSEAL / VERIFIED ACTION</span><span>404 / UNKNOWN ADDRESS</span></div>
    </article>
  </main>
}
