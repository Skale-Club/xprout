export type PosLocale = 'en-US' | 'pt-BR'

export function restaurantPosLocale(country?: string | null, currency?: string | null): PosLocale {
  const market = country?.trim().toUpperCase()
  return market === 'BR' || (!market && currency?.trim().toUpperCase() === 'BRL') ? 'pt-BR' : 'en-US'
}
