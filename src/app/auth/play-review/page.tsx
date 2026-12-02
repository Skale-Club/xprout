import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import { identityRuntimeConfig } from '@/lib/auth/identity-runtime-config'
import { ownedAuthSelected } from '@/lib/auth/owned-principal'
import { readPlayReviewAuthConfig } from '@/lib/auth/play-review-config'
import PlayReviewForm from './PlayReviewForm'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { robots: { index: false, follow: false } }

export default async function PlayReviewPage() {
  const review = readPlayReviewAuthConfig()
  if (!ownedAuthSelected() || !review) notFound()
  const { origin } = identityRuntimeConfig()
  if ((await headers()).get('host')?.toLowerCase() !== new URL(origin).host.toLowerCase()) notFound()
  return <PlayReviewForm guestAvailable={Boolean(review.guest)} />
}
