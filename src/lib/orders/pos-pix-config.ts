import { registerSandboxPort } from './pos-pilot-locations'

type PixEnvironment = Record<string, string | undefined>
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export const PIX_MIN_MINOR = 1
export const PIX_MAX_MINOR = 99_999_999

export function pixSandboxLocations(tenantId: string, env: PixEnvironment = process.env) {
  const port = registerSandboxPort(env.NODE_ENV, env.POS_PIX_SANDBOX_PORT)
  if (!port) return []
  const locations = new Set<string>()
  for (const entry of (env.POS_PIX_SANDBOX_PILOTS ?? '').split(',')) {
    const [tenant, location, ...extra] = entry.trim().toLowerCase().split(':')
    if (tenant === tenantId.toLowerCase() && UUID.test(tenant) && UUID.test(location ?? '') && !extra.length) locations.add(location)
  }
  return [...locations].map(locationId => ({ locationId, port }))
}

export function isBrazilPixMarket(country?: string | null, currency?: string | null) {
  const market = country?.trim().toUpperCase()
  return (market === 'BR' || market === 'BRASIL' || market === 'BRAZIL') && currency?.trim().toUpperCase() === 'BRL'
}
