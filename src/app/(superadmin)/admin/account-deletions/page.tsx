import { notFound } from 'next/navigation'
import { getOwnedPrincipal } from '@/lib/auth/owned-principal-runtime'
import AccountDeletionsClient from './AccountDeletionsClient'

export const dynamic = 'force-dynamic'

export default async function AccountDeletionsPage() {
  const principal = await getOwnedPrincipal()
  if (principal?.role !== 'superadmin' || principal.mustChangePassword) notFound()
  return <AccountDeletionsClient />
}
