import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import { identityRuntimeConfig } from '@/lib/auth/identity-runtime-config'
import { readPlayReviewAuthConfig } from '@/lib/auth/play-review-config'
import PlayReviewGuestForm from './PlayReviewGuestForm'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { robots: { index: false, follow: false } }

export default async function PlayReviewGuestPage() {
  if (!readPlayReviewAuthConfig()?.guest) notFound()
  const { origin } = identityRuntimeConfig()
  if ((await headers()).get('host')?.toLowerCase() !== new URL(origin).host.toLowerCase()) notFound()
  return <PlayReviewGuestForm />
}
