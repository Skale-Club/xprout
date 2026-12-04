const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function locationsFor(entries: string | undefined, tenantId: string) {
  return (entries ?? '').split(',').flatMap(entry => {
    const [tenant, location, ...rest] = entry.trim().toLowerCase().split(':')
    return tenant === tenantId.toLowerCase() && UUID.test(location ?? '') && rest.length === 0 ? [location] : []
  })
}

export function sharedCheckLocationIds(tenantId: string, env: Record<string, string | undefined> = process.env): string[] {
  const cashLocations = new Set(locationsFor(env.POS_CASH_PILOTS, tenantId))
  return [...new Set(locationsFor(env.POS_TABLE_CHECK_PILOTS, tenantId))].filter(location => cashLocations.has(location))
}
