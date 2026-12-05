import { NextResponse } from 'next/server'
import { z } from 'zod'
import { ownedAuthSelected } from '@/lib/auth/owned-principal'
import { isPlayReviewTenantId } from '@/lib/google-play/review-policy'
import { ordersDataOwned, OrderDataError } from '@/lib/data/orders'
import { ownedOrderTransaction } from '@/lib/data/orders-runtime'
import { readTableCheckBalance, tableCheckSchemaReady } from '@/lib/data/pos-table-checks'
import { readNativeTenantCapabilities } from '@/lib/data/tenant-plan'
import { withApi } from '@/lib/observability/with-api'
import { sharedCheckLocationIds } from '@/lib/orders/pos-pilot-locations'
import { getClientIp, rateLimit } from '@/lib/rate-limit'

const invitation = z.strictObject({
  tenantId: z.uuid(),
  tableId: z.uuid(),
  token: z.string().regex(/^[A-Za-z0-9_-]{32}$/),
  attemptKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/).optional(),
})

async function readInvite(request: Request) {
  const headers = { 'Cache-Control': 'private, no-store' }
  const miss = () => NextResponse.json({ error: 'Table invitation is unavailable' }, { status: 404, headers })
  if (!ordersDataOwned() || !ownedAuthSelected()) return miss()
  const parsed = invitation.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return miss()
  const { tenantId, tableId, token, attemptKey } = parsed.data
  const ip = getClientIp(request)
  const exceeded = attemptKey
    ? !(await rateLimit('table-check-recovery', ip, 60, '1 m')).ok
    : !(await rateLimit('table-check-read', ip, 360, '1 m')).ok
      || !(await rateLimit('table-check-invite-read', `${tenantId}:${tableId}`, 120, '1 m')).ok
  if (exceeded) return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers })
  const locations = sharedCheckLocationIds(tenantId)
  if (!locations.length || isPlayReviewTenantId(tenantId)) return miss()

  try {
    return await ownedOrderTransaction(false, async query => {
      if (!(await tableCheckSchemaReady(query))) return miss()
      const capabilities = await readNativeTenantCapabilities(query, tenantId)
      if (!capabilities.dineIn || !capabilities.guestOrdering || !capabilities.waiterOrdering) return miss()
      if (attemptKey) {
        const archive = await query("SELECT to_regclass('public.pos_table_check_retired_invites') IS NOT NULL AS ready")
        const retired = archive.rows[0]?.ready === true ? ` OR EXISTS (
          SELECT FROM public.pos_table_check_retired_invites p WHERE p.check_id=c.id AND p.tenant_id=c.tenant_id
            AND p.location_id=c.location_id AND p.table_id=o.table_id AND p.token_digest=sha256(convert_to($3,'UTF8'))
        )` : ''
        const result = (await query(`SELECT o.id,o.total::text FROM public.orders o
          JOIN public.pos_table_checks c ON c.id=o.pos_table_check_id AND c.tenant_id=o.tenant_id AND c.location_id=o.location_id
          WHERE o.tenant_id=$1 AND o.table_id=$2 AND o.location_id=ANY($4::uuid[]) AND o.idempotency_key=$5
          AND ((c.table_id=o.table_id AND c.token=$3)${retired}) LIMIT 1`,
        [tenantId, tableId, token, locations, attemptKey])).rows[0]
        return NextResponse.json({ order: result ? { id: result.id, total: Number(result.total) } : null }, { headers })
      }
      const match = (await query(`SELECT c.id, c.location_id FROM public.pos_table_checks c
        JOIN public.restaurant_tables t ON t.id=c.table_id AND t.tenant_id=c.tenant_id AND t.location_id=c.location_id
        JOIN public.locations l ON l.id=c.location_id AND l.tenant_id=c.tenant_id
        JOIN public.tenants r ON r.id=c.tenant_id
        WHERE c.tenant_id=$1 AND c.table_id=$2 AND c.token=$3 AND c.location_id=ANY($4::uuid[])
          AND c.closed_at IS NULL AND t.is_active AND l.is_active AND r.is_active LIMIT 1`,
      [tenantId, tableId, token, locations])).rows[0]
      if (typeof match?.id !== 'string' || typeof match.location_id !== 'string') return miss()
      const check = await readTableCheckBalance(query, { tenantId, locationId: match.location_id, checkId: match.id })
      if (!check || check.closedAt) return miss()
      return NextResponse.json({
        currency: check.currency, dueMinor: check.dueMinor,
        paidMinor: check.paidMinor, totalMinor: check.totalMinor,
      }, { headers })
    })
  } catch (error) {
    if (error instanceof OrderDataError && [404, 409].includes(error.status)) return miss()
    throw error
  }
}

export const POST = withApi('POST /api/public/pos-table-check', readInvite)
