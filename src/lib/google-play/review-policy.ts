const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

// The tenant stays isolated even when reviewer sign-in is disabled.
export function isPlayReviewTenantId(tenantId: string | null | undefined): boolean {
  const configured = process.env.PLAY_REVIEW_TENANT_ID?.trim()
  return Boolean(configured && UUID.test(configured) && tenantId?.toLowerCase() === configured.toLowerCase())
}
