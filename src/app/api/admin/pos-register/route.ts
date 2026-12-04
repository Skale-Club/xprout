import { NextResponse } from 'next/server'
import { z } from 'zod'
import { OrderDataError } from '@/lib/data/orders'
import { exportRegisterClose, registerRequest } from '@/lib/data/pos-cash-runtime'
import { withApi } from '@/lib/observability/with-api'
import { CASH_MAX_MINOR } from '@/lib/orders/cash-money'
import { CHECK_ITEM_SELECTION_LIMIT, CHECK_ITEM_UNIT_LIMIT } from '@/lib/orders/check-item-split'

const key = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/)
const id = z.uuid()
const money = z.number().int().nonnegative().max(CASH_MAX_MINOR)
const reason = z.string().trim().min(1).max(240)
const movement = { key, drawerId: id, amountMinor: money.positive(), reason }
const itemUnit = z.strictObject({ itemId: id, unit: z.number().int().min(1).max(CHECK_ITEM_UNIT_LIMIT) })
const operationSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('open'), key, openingMinor: money }),
  z.strictObject({ type: z.literal('cash_in'), ...movement }),
  z.strictObject({ type: z.literal('cash_out'), ...movement }),
  z.strictObject({ type: z.literal('collect'), key, drawerId: id, orderId: id, receivedMinor: money.positive() }),
  z.strictObject({
    type: z.literal('check_collect'), key, drawerId: id, checkId: id,
    amountMinor: money.positive(), receivedMinor: money.positive(), itemUnits: z.array(itemUnit).min(1).max(CHECK_ITEM_SELECTION_LIMIT).optional(),
  }),
  z.strictObject({ type: z.literal('refund'), ...movement, orderId: id }),
  z.strictObject({ type: z.literal('check_refund'), ...movement, checkId: id, receiptId: id }),
  z.strictObject({ type: z.literal('close'), key, drawerId: id, countedMinor: money, reason: reason.optional() }),
])

async function handle(request: Request) {
  const params = new URL(request.url).searchParams
  const location = id.safeParse(params.get('location'))
  if (!location.success) return NextResponse.json({ error: 'Select a register location' }, { status: 400 })
  try {
    const focus = id.safeParse(params.get('order'))
    const focusCheck = id.safeParse(params.get('check'))
    const checkHint: [string?] = focusCheck.success ? [focusCheck.data.toLowerCase()] : []
    if (request.method === 'GET' && params.get('export') === 'close') {
      const close = await exportRegisterClose(location.data)
      return new NextResponse(close.csv, {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="xprout-close-${close.drawerId}.csv"`,
          'Cache-Control': 'private, no-store',
        },
      })
    }
    if (request.method === 'GET') return NextResponse.json(await registerRequest(location.data, undefined, focus.data, ...checkHint))
    if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      return NextResponse.json({ error: 'Expected a JSON request' }, { status: 415 })
    }
    const operation = operationSchema.safeParse(await request.json().catch(() => null))
    if (!operation.success) return NextResponse.json({ error: 'Invalid register operation' }, { status: 400 })
    return NextResponse.json(await registerRequest(location.data, operation.data, focus.data, ...checkHint))
  } catch (error) {
    if (error instanceof OrderDataError) return NextResponse.json({ error: error.message }, { status: error.status })
    throw error
  }
}

export const GET = withApi('GET /api/admin/pos-register', handle)
export const POST = withApi('POST /api/admin/pos-register', handle)
