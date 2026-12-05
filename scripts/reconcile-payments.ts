/**
 * Read-only report for one restaurant on the configured owned PostgreSQL.
 * Load the intended runtime environment before invocation.
 *
 * npm run payments:reconcile -- --tenant=<uuid> --days=30
 *
 * Exit 0 for a clean report, 2 for exceptions or failed provider reads,
 * and 1 for invalid configuration or an incomplete database read.
 */
import Stripe from 'stripe'
import { createPaymentsPool, paymentTransaction } from '../src/lib/data/payments-runtime'
import { reconcileOrder, type ReconciliationOrder } from '../src/lib/orders/reconciliation'

const MAX_ORDERS = 500

async function main() {
  const args = process.argv.slice(2)
  if (args.includes('--help')) {
    console.log('Usage: npm run payments:reconcile -- --tenant=<uuid> [--days=30]')
    return
  }
  const tenant = args.find(arg => arg.startsWith('--tenant='))?.slice('--tenant='.length)
  const days = Number(args.find(arg => arg.startsWith('--days='))?.slice('--days='.length) ?? 30)
  if (!tenant || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(tenant)
    || !Number.isInteger(days) || days < 1 || days > 90
    || args.some(arg => !/^--(?:tenant|days)=.+$/.test(arg)) || new Set(args.map(arg => arg.split('=')[0])).size !== args.length) {
    throw new Error('Provide exactly one restaurant UUID and an optional window of 1–90 days')
  }
  const secret = process.env.STRIPE_SECRET_KEY?.trim()
  if (!secret || !/^(sk|rk)_(test|live)_/.test(secret)
    || (process.env.NODE_ENV !== 'production' && !/^(sk|rk)_test_/.test(secret))) {
    throw new Error('This environment requires a matching Stripe key')
  }

  const stripe = new Stripe(secret, { timeout: 6_000, maxNetworkRetries: 1 })
  const pool = createPaymentsPool(process.env)
  try {
    const since = new Date(Date.now() - days * 86_400_000).toISOString()
    const { orders, divergences } = await paymentTransaction(pool, false, async query => {
      const restaurant = await query('SELECT id FROM public.tenants WHERE id=$1', [tenant])
      if (restaurant.rows.length !== 1) return { orders: null, divergences: [] }
      const stamp = await query(`SELECT EXISTS (
        SELECT FROM information_schema.columns WHERE table_schema='public'
          AND table_name='orders' AND column_name='payment_confirmed_at'
      ) AS ready`)
      const confirmedAt = stamp.rows[0]?.ready === true ? 'o.payment_confirmed_at::text' : 'NULL::text'
      const collected = await query(`SELECT o.id,o.tenant_id,o.status,o.total::text,o.currency,o.payment_intent_id,
        ${confirmedAt} AS payment_confirmed_at FROM public.orders o
        WHERE o.tenant_id=$1 AND o.payment_intent_id IS NOT NULL AND o.created_at >= $2::timestamptz
        ORDER BY o.created_at DESC,o.id DESC LIMIT $3`, [tenant, since, MAX_ORDERS + 1])
      const exceptions = await query(`SELECT order_id,payment_intent_id,kind,amount_minor,currency,created_at
        FROM public.payment_divergences WHERE tenant_id=$1 AND resolved_at IS NULL
        ORDER BY created_at DESC,id DESC LIMIT $2`, [tenant, MAX_ORDERS + 1])
      return { orders: collected.rows as (Record<string, unknown> & ReconciliationOrder)[], divergences: exceptions.rows }
    })
    if (orders === null) throw new Error('Restaurant was not found in the configured database')
    if (orders.length > MAX_ORDERS || divergences.length > MAX_ORDERS) {
      throw new Error('Report exceeds 500 records. Use a shorter window or review the open exception backlog.')
    }

    const findings: { order_id: string; payment_intent_id: string; kind: string }[] = []
    for (const order of orders) {
      try {
        const intent = await stripe.paymentIntents.retrieve(order.payment_intent_id)
        const kind = reconcileOrder(order, intent)
        if (kind) findings.push({ order_id: order.id, payment_intent_id: order.payment_intent_id, kind })
      } catch {
        findings.push({ order_id: order.id, payment_intent_id: order.payment_intent_id, kind: 'provider_read_failed' })
      }
    }
    console.log(JSON.stringify({
      tenant_id: tenant, window_days: days, orders_checked: orders.length, findings, open_divergences: divergences,
    }, null, 2))
    if (findings.length || divergences.length) process.exitCode = 2
  } finally {
    await pool.end()
  }
}

main().catch(error => {
  console.error('Reconciliation stopped:', error instanceof Error ? error.message : 'Report unavailable')
  process.exitCode = 1
})
