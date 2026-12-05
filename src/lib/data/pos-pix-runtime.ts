import { advancePixCheckout, type PixCheckoutCommand } from '../orders/pos-pix-checkout'
import { pixSandboxLocations } from '../orders/pos-pix-config'
import { createPixSandbox } from '../orders/pos-pix-sandbox'
import { OrderDataError, type OrderQuery } from './orders'
import { ownedOrderTransaction } from './orders-runtime'
import { paymentsDataOwned } from './payments'
import { cashRegisterLocations, ensureRegisterAccess, getRegisterActor } from './pos-cash-runtime'
import { listPixAttempts, pixAttemptSchemaReady, readPixAttempt, transitionPixAttempt, type PixAttempt } from './pos-pix-attempts'

type RegisterActor = Awaited<ReturnType<typeof getRegisterActor>>

export function pixRegisterPilots(tenantId: string) {
  if (!paymentsDataOwned()) return []
  const locations = cashRegisterLocations(tenantId)
  return pixSandboxLocations(tenantId).filter(pilot => locations.includes(pilot.locationId))
}

export async function pixRegisterLocationIds(tenantId: string) {
  const locations = pixRegisterPilots(tenantId).map(entry => entry.locationId)
  if (!locations.length) return []
  return await ownedOrderTransaction(false, pixAttemptSchemaReady) ? locations : []
}

async function ensurePixAccess(query: OrderQuery, actor: RegisterActor, locationId: string) {
  await ensureRegisterAccess(query, actor)
  const active = (await query(`SELECT l.id FROM public.locations l JOIN public.tenants t ON t.id=l.tenant_id AND t.is_active
    WHERE l.tenant_id=$1 AND l.id=$2 AND l.is_active`, [actor.tenantId, locationId])).rows.length === 1
  if (!active) throw new OrderDataError(404, 'Simulated Pix is unavailable at this location')
  if (!await pixAttemptSchemaReady(query)) throw new OrderDataError(503, 'Simulated Pix is unavailable')
}

function attemptView({ orderId, amountMinor, state, expiresAt, confirmedAt, payload }: PixAttempt) {
  return { orderId, amountMinor, state, expiresAt, confirmedAt, payload: state === 'pending' ? payload : null }
}

export async function pixRegisterRequest(locationId: string, focusOrderId?: string, command?: PixCheckoutCommand) {
  const actor = await getRegisterActor()
  const pilot = pixRegisterPilots(actor.tenantId).find(entry => entry.locationId === locationId)
  if (!pilot) throw new OrderDataError(404, 'Simulated Pix is unavailable at this location')

  const locationScope = { tenantId: actor.tenantId, locationId }
  const access = <T>(write: boolean, operation: (query: OrderQuery) => Promise<T>) => ownedOrderTransaction(write, async query => {
    await ensurePixAccess(query, actor, locationId)
    return operation(query)
  })
  const list = () => access(false, async query => (await listPixAttempts(query, locationScope, command?.orderId ?? focusOrderId)).map(attemptView))
  if (!command) return { attempts: await list() }

  const scope = { ...locationScope, orderId: command.orderId }
  const progress = await advancePixCheckout(command, {
    read: () => access(false, query => readPixAttempt(query, scope)),
    transition: step => access(true, query => transitionPixAttempt(query, scope, step)),
  }, createPixSandbox(pilot.port))
  if (!progress.found) throw new OrderDataError(404, 'Simulated Pix order not found at this location')
  return { attempts: await list(), warning: progress.warning }
}
