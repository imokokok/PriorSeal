import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  getStoragePreference,
  openStoragePreferencesEvent,
  setStoragePreference,
  storagePreferenceEvent,
  type StoragePreference,
} from './lib/storage'
import { clearTrustProfiles } from './lib/trust-profiles'

export function PrivacyPreferences() {
  const [preference, setPreference] = useState<StoragePreference | null>(getStoragePreference)
  const [open, setOpen] = useState(() => getStoragePreference() === null)
  const [confirmingClear, setConfirmingClear] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    const sync = () => setPreference(getStoragePreference())
    const show = () => {
      setConfirmingClear(false)
      setOpen(true)
      window.requestAnimationFrame(() => headingRef.current?.focus())
    }
    window.addEventListener(storagePreferenceEvent, sync)
    window.addEventListener(openStoragePreferencesEvent, show)
    return () => {
      window.removeEventListener(storagePreferenceEvent, sync)
      window.removeEventListener(openStoragePreferencesEvent, show)
    }
  }, [])

  useEffect(() => {
    if (!open || !preference) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, preference])

  function choose(choice: StoragePreference) {
    setStoragePreference(choice)
    setPreference(choice)
    setOpen(false)
    setAnnouncement(choice === 'granted' ? 'Saving confirmed trust profiles on this device is enabled.' : 'PriorSeal will not save trust profiles on this device.')
  }

  function clearProfiles() {
    clearTrustProfiles()
    setConfirmingClear(false)
    setAnnouncement('Saved trust profiles were deleted from this browser.')
  }

  return <>
    <div className="sr-only" aria-live="polite">{announcement}</div>
    {open && <section className="privacy-panel" role="dialog" aria-modal="false" aria-labelledby="privacy-title" aria-describedby="privacy-description">
      <div className="privacy-panel__copy">
        <p className="privacy-kicker">PRIVACY &amp; LOCAL STORAGE</p>
        <h2 id="privacy-title" ref={headingRef} tabIndex={-1}>{preference ? 'Your storage choice' : 'Save trust profiles on this device?'}</h2>
        <p id="privacy-description">PriorSeal does not use cookies, advertising trackers or analytics. With your permission, it can save up to 20 confirmed issuer trust profiles in this browser for later verification.</p>
        <p className="privacy-current">Current setting: <strong>{preference === 'granted' ? 'Trust-profile saving allowed' : preference === 'denied' ? 'Use without saving' : 'Not chosen'}</strong></p>
        <Link to="/privacy" onClick={() => setOpen(false)}>Read privacy and storage details</Link>
      </div>
      <div className="privacy-panel__actions">
        <button type="button" className="button secondary" onClick={() => choose('denied')}>Use without saving</button>
        <button type="button" className="button secondary" onClick={() => choose('granted')}>Allow trust-profile saving</button>
        {preference && !confirmingClear && <button type="button" className="text-link privacy-clear" onClick={() => setConfirmingClear(true)}>Delete saved trust profiles</button>}
        {confirmingClear && <div className="privacy-confirm" role="alert"><span>This permanently removes saved trust profiles from this browser.</span><div><button type="button" className="button secondary" onClick={() => setConfirmingClear(false)}>Cancel</button><button type="button" className="button danger" onClick={clearProfiles}>Delete profiles</button></div></div>}
        {preference && <button type="button" className="privacy-close" aria-label="Close privacy choices" onClick={() => setOpen(false)}>×</button>}
      </div>
    </section>}
  </>
}
