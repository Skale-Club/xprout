import { NextResponse } from 'next/server'
import { z } from 'zod'
import { OrderDataError } from '@/lib/data/orders'
import { ownedOrderTransaction } from '@/lib/data/orders-runtime'
import { getRegisterActor } from '@/lib/data/pos-cash-runtime'
import { closeTableCheck, openTableCheck, readTableCheck, readTableCheckBalance, readTableCheckForTable, tableCheckSchemaReady, transferTableCheck } from '@/lib/data/pos-table-checks'
import { readNativeTenantCapabilities } from '@/lib/data/tenant-plan'
import { withApi } from '@/lib/observability/with-api'
import { sharedCheckLocationIds } from '@/lib/orders/pos-pilot-locations'

const scopeSchema = z.object({ location: z.uuid(), table: z.uuid() })
const commandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('open'), key: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/) }),
  z.strictObject({ type: z.literal('close'), checkId: z.uuid() }),
  z.strictObject({ type: z.literal('transfer'), checkId: z.uuid(), destinationTableId: z.uuid() }),
])

async function tableCheck(request: Request) {
  try {
    const actor = await getRegisterActor()
    const params = new URL(request.url).searchParams
    const scope = scopeSchema.safeParse({ location: params.get('location'), table: params.get('table') })
    if (!scope.success) throw new OrderDataError(400, 'Select a restaurant table')
    const { location: locationId, table: tableId } = scope.data
    if (!sharedCheckLocationIds(actor.tenantId).includes(locationId)) throw new OrderDataError(404, 'Shared table checks are unavailable')
    const context = { ...actor, locationId }
    const send = (check: unknown) => NextResponse.json({ check }, { headers: { 'Cache-Control': 'private, no-store' } })

    if (request.method === 'GET') return await ownedOrderTransaction(false, async query => {
      if (!(await readNativeTenantCapabilities(query, actor.tenantId)).waiterOrdering || !(await tableCheckSchemaReady(query))) {
        throw new OrderDataError(404, 'Shared table checks are unavailable')
      }
      return send(await readTableCheckForTable(query, context, tableId))
    })

    if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      throw new OrderDataError(415, 'Expected a JSON request')
    }
    const parsed = commandSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) throw new OrderDataError(400, 'Invalid table check operation')
    return await ownedOrderTransaction(true, async query => {
      if (!(await readNativeTenantCapabilities(query, actor.tenantId)).waiterOrdering || !(await tableCheckSchemaReady(query))) {
        throw new OrderDataError(404, 'Shared table checks are unavailable')
      }
      const command = parsed.data
      if (command.type === 'open') {
        const check = await openTableCheck(query, context, tableId, command.key)
        return send(await readTableCheck(query, context, check.id))
      }
      if (command.type === 'transfer') {
        const moved = await transferTableCheck(query, context, command.checkId, tableId, command.destinationTableId)
        return send(await readTableCheck(query, context, moved.id))
      }
      const check = await readTableCheckBalance(query, { tenantId: actor.tenantId, locationId, checkId: command.checkId }, true)
      if (!check || check.tableId !== tableId) throw new OrderDataError(404, 'Table check not found')
      await closeTableCheck(query, context, command.checkId)
      return send(null)
    })
  } catch (error) {
    if (error instanceof OrderDataError) return NextResponse.json({ error: error.message }, { status: error.status })
    throw error
  }
}

export const GET = withApi('GET /api/admin/pos-table-checks', tableCheck)
export const POST = withApi('POST /api/admin/pos-table-checks', tableCheck)
