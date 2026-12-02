import { notFound } from 'next/navigation'
import { getOwnedPrincipal } from '@/lib/auth/owned-principal-runtime'
import ContentReportsClient from './ContentReportsClient'

export const dynamic = 'force-dynamic'

export default async function ContentReportsPage() {
  const principal = await getOwnedPrincipal()
  if (principal?.role !== 'superadmin' || principal.mustChangePassword) notFound()
  return <ContentReportsClient />
}
