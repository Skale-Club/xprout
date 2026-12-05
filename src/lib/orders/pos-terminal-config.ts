type TerminalEnvironment = Record<string, string | undefined>

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const STRIPE_LOCATION = /^tml_[A-Za-z0-9]{1,124}$/
const STRIPE_READER = /^tmr_[A-Za-z0-9]{1,124}$/

export const TERMINAL_MIN_MINOR = 50
export const TERMINAL_MAX_MINOR = 99_999_999

export function terminalSandboxPort(env: TerminalEnvironment = process.env) {
  if (env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test') return null
  const configured = env.POS_TERMINAL_SANDBOX_PORT ?? ''
  if (!/^\d{4,5}$/.test(configured)) return null
  const port = Number(configured)
  return port >= 1024 && port <= 65535 ? port : null
}

export function terminalSandboxLocations(tenantId: string, env: TerminalEnvironment = process.env) {
  const port = terminalSandboxPort(env)
  if (!port) return []
  const entries = (env.POS_TERMINAL_SANDBOX_PILOTS ?? '').split(',').flatMap(entry => {
    const [tenant, locationId, stripeLocationId, readerId, ...extra] = entry.trim().split(':')
    if (!UUID.test(tenant) || !UUID.test(locationId ?? '') || !STRIPE_LOCATION.test(stripeLocationId ?? '')
      || !STRIPE_READER.test(readerId ?? '') || extra.length > 0) return []
    return [{ tenantId: tenant.toLowerCase(), locationId: locationId.toLowerCase(), stripeLocationId, readerId, port }]
  })
  return entries.filter(entry => entry.tenantId === tenantId.toLowerCase()
    && entries.filter(other => other.readerId === entry.readerId).length === 1
    && entries.filter(other => other.tenantId === entry.tenantId && other.locationId === entry.locationId).length === 1)
}

export function isUsTerminalMarket(country?: string | null, currency?: string | null) {
  const market = country?.trim().toUpperCase()
  return (market === 'US' || market === 'USA' || market === 'UNITED STATES') && currency?.trim().toUpperCase() === 'USD'
}
