import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigationType } from 'react-router-dom'
import { PrivacyPreferences } from './PrivacyPreferences'
import { LandingPage } from './landing/LandingPage'

function lazyPage<K extends string>(load: () => Promise<Record<K, ComponentType>>, key: K) {
  return lazy(() => load().then((module) => ({ default: module[key] })))
}

const PrivacyPage = lazyPage(() => import('./pages/PrivacyPage'), 'PrivacyPage')
const PublicTermsPage = lazyPage(() => import('./pages/PublicTermsPage'), 'PublicTermsPage')
const SupportPage = lazyPage(() => import('./pages/SupportPage'), 'SupportPage')
const McpPage = lazyPage(() => import('./pages/McpPage'), 'McpPage')
const SolutionsPage = lazyPage(() => import('./pages/SolutionsPage'), 'SolutionsPage')
const PublicNotFoundPage = lazyPage(() => import('./pages/OutcomePages'), 'PublicNotFoundPage')
const ReceiptVerifierPage = lazyPage(() => import('./pages/VerifyPage'), 'VerifyPage')
const ApiReferencePage = lazyPage(() => import('./pages/ApiReferencePage'), 'ApiReferencePage')
const SdkPage = lazyPage(() => import('./pages/SdkPage'), 'SdkPage')
const DeveloperHubPage = lazyPage(() => import('./pages/DeveloperHubPage'), 'DeveloperHubPage')

type ScrollPosition = { left: number; top: number }

function ScrollManager() {
  const location = useLocation()
  const navigationType = useNavigationType()
  const positions = useRef(new Map<string, ScrollPosition>())

  useLayoutEffect(() => {
    const previousRestoration = window.history.scrollRestoration
    window.history.scrollRestoration = 'manual'
    let observer: MutationObserver | undefined
    let fallbackTimer: number | undefined
    const restorePosition = () => {
      const saved = navigationType === 'POP' ? positions.current.get(location.key) : undefined
      window.scrollTo(saved ?? { left: 0, top: 0 })
    }
    const scrollToHash = () => {
      if (location.hash) {
        let id = location.hash.slice(1)
        try { id = decodeURIComponent(id) } catch { /* Use the literal fragment when it is not URI encoded correctly. */ }
        const target = document.getElementById(id)
        if (target) {
          const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
          target.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' })
          observer?.disconnect()
          if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer)
          return true
        }
      }
      return false
    }
    const frame = window.requestAnimationFrame(() => {
      if (!location.hash || scrollToHash()) {
        if (!location.hash) restorePosition()
        return
      }
      observer = new MutationObserver(() => { if (scrollToHash()) observer?.disconnect() })
      observer.observe(document.getElementById('root') ?? document.body, { childList: true, subtree: true })
      fallbackTimer = window.setTimeout(() => {
        observer?.disconnect()
        restorePosition()
      }, 5000)
    })

    return () => {
      window.cancelAnimationFrame(frame)
      observer?.disconnect()
      if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer)
      positions.current.set(location.key, { left: window.scrollX, top: window.scrollY })
      window.history.scrollRestoration = previousRestoration
    }
  }, [location.hash, location.key, navigationType])

  return null
}

function RouteAccessibility() {
  const location = useLocation()
  const previousPath = useRef(location.pathname)
  const [announcement, setAnnouncement] = useState('')

  useEffect(() => {
    let stopped = false
    let observer: MutationObserver | undefined
    const shouldFocus = previousPath.current !== location.pathname
    previousPath.current = location.pathname

    const update = () => {
      if (stopped) return true
      const heading = document.querySelector<HTMLElement>('[data-route-heading]')
      if (!heading) return false
      const title = heading.textContent?.replace(/\s+/g, ' ').trim() || 'PriorSeal'
      document.title = location.pathname === '/' ? 'PriorSeal — Verified Action for onchain Agents' : `${title} — PriorSeal`
      if (shouldFocus) {
        heading.focus({ preventScroll: true })
        setAnnouncement(`${title} page loaded`)
      }
      observer?.disconnect()
      return true
    }

    const frame = window.requestAnimationFrame(() => {
      if (update()) return
      observer = new MutationObserver(update)
      observer.observe(document.getElementById('root') ?? document.body, { childList: true, subtree: true })
    })

    return () => {
      stopped = true
      window.cancelAnimationFrame(frame)
      observer?.disconnect()
    }
  }, [location.pathname])

  return <div className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</div>
}

function RouteFallback() {
  return <main id="main-content" className="route-loading" role="status">Loading PriorSeal…</main>
}

export default function RootApp() {
  return <BrowserRouter><a className="skip-link" href="#main-content">Skip to main content</a><ScrollManager /><RouteAccessibility /><Suspense fallback={<RouteFallback />}><Routes><Route path="/" element={<LandingPage />} /><Route path="/solutions" element={<SolutionsPage />} /><Route path="/capabilities" element={<Navigate to="/developers#capabilities" replace />} /><Route path="/integrations/mcp" element={<McpPage />} /><Route path="/privacy" element={<PrivacyPage />} /><Route path="/terms" element={<PublicTermsPage />} /><Route path="/support" element={<SupportPage />} /><Route path="/verify" element={<ReceiptVerifierPage />} /><Route path="/api" element={<ApiReferencePage />} /><Route path="/sdk" element={<SdkPage />} /><Route path="/developers" element={<DeveloperHubPage />} /><Route path="/keys" element={<Navigate to="/verify#issuer-trust" replace />} /><Route path="*" element={<PublicNotFoundPage />} /></Routes></Suspense><PrivacyPreferences /></BrowserRouter>
}
