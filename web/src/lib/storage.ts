export type StoragePreference = 'granted' | 'denied'

const preferenceKey = 'priorseal.storage-preference.v1'
const preferenceMaxAge = 180 * 24 * 60 * 60 * 1000

export const storagePreferenceEvent = 'priorseal:storage-preference'
export const openStoragePreferencesEvent = 'priorseal:open-storage-preferences'
export const trustProfilesClearedEvent = 'priorseal:trust-clear'

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function emit(name: string) {
  window.dispatchEvent(new Event(name))
}

export function getStoragePreference(): StoragePreference | null {
  try {
    const stored = localStorage.getItem(preferenceKey)
    if (!stored) return null
    const value: unknown = JSON.parse(stored)
    if (!record(value) || (value.choice !== 'granted' && value.choice !== 'denied') || typeof value.updatedAt !== 'number' || !Number.isSafeInteger(value.updatedAt) || Date.now() - value.updatedAt > preferenceMaxAge) return null
    return value.choice
  } catch {
    return null
  }
}

export function setStoragePreference(choice: StoragePreference) {
  try { localStorage.setItem(preferenceKey, JSON.stringify({ choice, updatedAt: Date.now() })) } catch { /* The preference is best effort when browser storage is unavailable. */ }
  emit(storagePreferenceEvent)
}

export function openStoragePreferences() {
  emit(openStoragePreferencesEvent)
}
