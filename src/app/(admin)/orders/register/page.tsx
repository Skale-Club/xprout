import { notFound } from 'next/navigation'
import { getRegisterActor, registerSetup } from '@/lib/data/pos-cash-runtime'
import { terminalRegisterLocationIds } from '@/lib/data/pos-terminal-runtime'
import { pixRegisterLocationIds } from '@/lib/data/pos-pix-runtime'
import { OrderDataError } from '@/lib/data/orders'
import RegisterClient from './RegisterClient'

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ location?: string; order?: string; check?: string }> }) {
  const { actor, locations, currency, locale } = await getRegisterActor().then(async actor => ({
    actor,
    ...await registerSetup(actor),
  })).catch(error => {
    if (error instanceof OrderDataError && [401, 403, 404].includes(error.status)) notFound()
    throw error
  })
  if (!locations.length) notFound()
  const { location, order, check } = await searchParams
  const initialLocationId = locations.find(item => item.id === location)?.id
  const initialOrderId = initialLocationId && typeof order === 'string' && /^[0-9a-f-]{36}$/i.test(order) ? order : undefined
  const initialCheckId = initialLocationId && typeof check === 'string' && /^[0-9a-f-]{36}$/i.test(check) ? check : undefined
  const [terminalLocationIds, pixLocationIds] = await Promise.all([terminalRegisterLocationIds(actor.tenantId), pixRegisterLocationIds(actor.tenantId)])
  return <RegisterClient locations={locations} currency={currency} canManage={actor.role !== 'store-staff'}
    recoveryScope={`${actor.tenantId}:${actor.actorId}`} initialLocationId={initialLocationId} initialOrderId={initialOrderId} initialCheckId={initialCheckId}
    locale={locale} restaurantName={actor.restaurantName} terminalLocationIds={terminalLocationIds} pixLocationIds={pixLocationIds} />
}
