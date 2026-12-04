export const CASH_MAX_MINOR = 2_147_483_647

// Local cash amounts follow the currency's native minor units.
export function cashCurrencyDigits(currency: string) {
  return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2
}
