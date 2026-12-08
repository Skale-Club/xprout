import { redirect } from 'next/navigation'
import { posActor } from '@/lib/pos/http'
import PosSettingsClient from './PosSettingsClient'

export const dynamic = 'force-dynamic'
export default async function PosSettingsPage() {
  try { await posActor() } catch { redirect('/dashboard') }
  return <PosSettingsClient />
}
