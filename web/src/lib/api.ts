import { createPriorSealClient, type DeploymentCapabilities } from 'priorseal-sdk'

export const BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '')

export const api = createPriorSealClient({ baseUrl: BASE_URL, timeoutMs: 15_000 })

export type Capabilities = DeploymentCapabilities

let pendingCapabilities: Promise<Capabilities> | null = null

export function getCapabilities(): Promise<Capabilities> {
  if (pendingCapabilities) return pendingCapabilities
  const request = api.capabilities()
  pendingCapabilities = request
  void request.then(
    () => { if (pendingCapabilities === request) pendingCapabilities = null },
    () => { if (pendingCapabilities === request) pendingCapabilities = null },
  )
  return request
}
