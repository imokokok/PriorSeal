import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { PriorSealMark } from '../brand'
import { trackConversion } from '../lib/conversion-measurement'
import './solutions-page.css'
import '../landing/landing.css'

function PublicMark() {
  return <Link className="museum-mark" to="/" aria-label="PriorSeal home"><span className="museum-mark__symbol"><PriorSealMark /></span><span className="museum-mark__name">PriorSeal<small>Verified Action</small></span></Link>
}

const paths = [
  {
    index: '01',
    eyebrow: 'PRIORSEAL / VERIFIED ACTION',
    title: 'Verified Action',
    copy: 'For an Agent action that needs an explicit user-approved boundary and a verifiable record of what happened.',
    steps: ['Agent proposal', 'User authorization', 'Time evidence', 'Execution match', 'Portable receipt'],
    action: 'Run one Verified Action',
    to: '/sdk',
  },
  {
    index: '02',
    eyebrow: 'OPTIONAL / EXTERNAL DECISION EVIDENCE',
    title: 'Agent action with decision context',
    copy: 'For an Agent that uses a separate quote, simulation, risk assessment or policy result before presenting an action for user authorization.',
    steps: ['Agent reads external evidence', 'Integrator applies its gate', 'User authorizes one action', 'Execution is observed', 'Evidence is reviewed'],
    action: 'Review Agent integration',
    to: '/developers',
  },
] as const

const roles = [
  { title: 'Agent developers', copy: 'Give the Agent one explicit action boundary and keep transaction signing outside PriorSeal.' },
  { title: 'Agent runtime operators', copy: 'Observe the submitted action and retain a portable receipt with clear uncertainty states.' },
  { title: 'Agent integration owners', copy: 'Bind optional external evidence while keeping authorization, submission and review responsibilities clear.' },
] as const

export function SolutionsPage() {
  const [menuOpen, setMenuOpen] = useState(false)
  useEffect(() => { trackConversion('choose_path') }, [])
  return <div className="priorseal-museum solutions-public">
    <header className="museum-nav">
      <PublicMark />
      <nav className={menuOpen ? 'is-open' : ''} aria-label="PriorSeal navigation" id="solutions-navigation"><Link to="/developers" onClick={() => setMenuOpen(false)}>Integrate</Link><Link to="/verify" onClick={() => setMenuOpen(false)}>Verify</Link><Link to="/solutions" onClick={() => setMenuOpen(false)}>Solutions</Link></nav>
      <button className="museum-nav__menu" type="button" aria-controls="solutions-navigation" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>{menuOpen ? 'Close' : 'Menu'} <span aria-hidden="true">{menuOpen ? '×' : '+'}</span></button>
      <Link className="museum-nav__entry" to="/developers">Start an integration <span>↗</span></Link>
    </header>
    <main id="main-content">
      <section className="solutions-hero">
        <div><p className="museum-kicker">PRIORSEAL / SOLUTIONS</p><h1 data-route-heading tabIndex={-1}>Bound one<br /><em>action</em>,<br />review its evidence.</h1></div>
        <div className="solutions-hero__copy"><p>Verified Action links one Agent proposal, the user's approval, the observed execution and a receipt that can be checked independently.</p><Link className="museum-button" to="/developers">Review Agent integration <span>→</span></Link></div>
      </section>

      <section className="solution-register" aria-labelledby="solution-register-title">
        <header><div className="museum-section-id"><span>01</span><p>Agent workflow</p></div><div><p className="museum-kicker">ONE ACTION / ONE PROOF TRAIL</p><h2 id="solution-register-title">Keep the boundary.<br />Prove the result.</h2></div></header>
        <div className="solution-register__list">
          {paths.map((path) => <article key={path.title}>
            <span className="solution-register__index">{path.index}</span>
            <div><p className="museum-kicker">{path.eyebrow}</p><h3>{path.title}</h3><p>{path.copy}</p></div>
            <ol aria-label={`${path.title} path`}>{path.steps.map((step, index) => <li key={step}><span>{String(index + 1).padStart(2, '0')}</span>{step}</li>)}</ol>
            <Link className="museum-text-link" to={path.to}>{path.action} <span>→</span></Link>
          </article>)}
        </div>
      </section>

      <section className="solution-roles">
        <header><p className="museum-kicker">DESIGNED FOR AGENT RUNTIMES</p><h2>Same action.<br /><em>Clear responsibilities.</em></h2></header>
        <div>{roles.map((role, index) => <article key={role.title}><span>0{index + 1}</span><h3>{role.title}</h3><p>{role.copy}</p></article>)}</div>
      </section>

      <section className="solution-boundary">
        <div><p className="museum-kicker">THE OPERATING MODEL</p><h2>Evidence does not<br />replace enforcement.</h2></div>
        <div><p>PriorSeal records a user's bounded authorization, configured prior-proof evidence and an observed execution in a portable receipt. It does not route or block a transaction by itself.</p><p>When an Agent requires external decision evidence or authorization before execution, its wallet or runtime must enforce those requirements on the submission path it owns.</p><Link className="museum-button" to="/developers">Design the integration <span>→</span></Link></div>
      </section>
    </main>
  </div>
}
