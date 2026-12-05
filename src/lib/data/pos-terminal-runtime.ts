import Stripe from 'stripe'
import { advanceTerminalCheckout, type TerminalCheckoutCommand } from '../orders/pos-terminal-checkout'
import { terminalSandboxLocations } from '../orders/pos-terminal-config'
import { createStripeTerminalSandbox } from '../orders/pos-terminal-sandbox'
import { OrderDataError, type OrderQuery } from './orders'
import { ownedOrderTransaction } from './orders-runtime'
import { paymentsDataOwned } from './payments'
import { cashRegisterLocations, ensureRegisterAccess, getRegisterActor } from './pos-cash-runtime'
import { listTerminalAttempts, readTerminalAttempt, terminalAttemptSchemaReady, transitionTerminalAttempt, type TerminalAttempt } from './pos-terminal-attempts'

type RegisterActor = Awaited<ReturnType<typeof getRegisterActor>>

export function terminalRegisterReaders(tenantId: string) {
  if (!paymentsDataOwned()) return []
  const locations = cashRegisterLocations(tenantId)
  return terminalSandboxLocations(tenantId).filter(reader => locations.includes(reader.locationId))
}

export async function terminalRegisterLocationIds(tenantId: string) {
  const locations = terminalRegisterReaders(tenantId).map(reader => reader.locationId)
  if (locations.length === 0) return []
  return await ownedOrderTransaction(false, terminalAttemptSchemaReady) ? locations : []
}

async function ensureTerminalAccess(query: OrderQuery, actor: RegisterActor, locationId: string) {
  await ensureRegisterAccess(query, actor)
  const active = (await query(`SELECT l.id FROM public.locations l JOIN public.tenants t ON t.id=l.tenant_id AND t.is_active
    WHERE l.tenant_id=$1 AND l.id=$2 AND l.is_active`, [actor.tenantId, locationId])).rows.length === 1
  if (!active) throw new OrderDataError(404, 'Simulated card payments are unavailable at this location')
  if (!await terminalAttemptSchemaReady(query)) throw new OrderDataError(503, 'Simulated card payments are unavailable')
}

function attemptView(attempt: TerminalAttempt) {
  const { orderId, amountMinor, state, generation, confirmedAt } = attempt
  return { orderId, amountMinor, state, generation, confirmedAt, submitted: attempt.submittedAt !== null }
}

export async function terminalRegisterRequest(locationId: string, focusOrderId?: string, command?: TerminalCheckoutCommand) {
  const actor = await getRegisterActor()
  const reader = terminalRegisterReaders(actor.tenantId).find(entry => entry.locationId === locationId)
  if (!reader) throw new OrderDataError(404, 'Simulated card payments are unavailable at this location')
  const locationScope = { tenantId: actor.tenantId, locationId }
  const list = () => ownedOrderTransaction(false, async query => {
    await ensureTerminalAccess(query, actor, locationId)
    return (await listTerminalAttempts(query, locationScope, command?.orderId ?? focusOrderId)).map(attemptView)
  })
  if (!command) return { attempts: await list() }

  const scope = { ...locationScope, orderId: command.orderId }
  // No shared Stripe credentials or provider DNS. The pilot only talks to a loopback fixture.
  const stripe = new Stripe('sk_test_xprout_terminal_fixture', {
    host: '127.0.0.1', port: reader.port, protocol: 'http', apiVersion: '2026-04-22.dahlia', telemetry: false,
  })
  const progress = await advanceTerminalCheckout(command, {
    read: () => ownedOrderTransaction(false, async query => {
      await ensureTerminalAccess(query, actor, locationId)
      const attempt = await readTerminalAttempt(query, scope)
      if (attempt && command.action !== 'cancel' && (attempt.readerId !== reader.readerId || attempt.stripeLocationId !== reader.stripeLocationId)) {
        throw new OrderDataError(409, 'The simulated reader configuration changed for this order')
      }
      return attempt
    }),
    transition: step => ownedOrderTransaction(true, async query => {
      await ensureTerminalAccess(query, actor, locationId)
      return transitionTerminalAttempt(query, scope, step)
    }),
  }, createStripeTerminalSandbox(stripe)).catch(error => {
    if (error instanceof OrderDataError && error.code === 'reader_busy') return { found: true as const, warning: error.code }
    throw error
  })
  if (!progress.found) throw new OrderDataError(404, 'Simulated card order not found at this location')
  return { attempts: await list(), warning: progress.warning }
}
