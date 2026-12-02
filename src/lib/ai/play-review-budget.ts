import { rateLimit } from '@/lib/rate-limit'
import { startOfMonthIso, usageByTenant } from './settings-service'

const REVIEW_MONTHLY_USAGE_USD = 1
const REVIEW_CALLS_PER_HOUR = 30

// Recorded usage is checked before each provider request. Calls already in
// flight can settle together and exceed the measured threshold.
export async function allowPlayReviewAiRequest(tenantId: string): Promise<boolean> {
  try {
    const rate = await rateLimit('play-review-ai', tenantId, REVIEW_CALLS_PER_HOUR, '1 h')
    if (!rate.ok) return false
    const usage = (await usageByTenant(startOfMonthIso(), tenantId)).get(tenantId)
    const cost = usage?.costUsd ?? 0
    return Number.isFinite(cost) && cost >= 0 && cost < REVIEW_MONTHLY_USAGE_USD
  } catch {
    return false
  }
}
