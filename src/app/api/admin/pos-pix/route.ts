import { NextResponse } from 'next/server'
import { z } from 'zod'
import { OrderDataError } from '@/lib/data/orders'
import { pixRegisterRequest } from '@/lib/data/pos-pix-runtime'
import { withApi } from '@/lib/observability/with-api'

const id = z.uuid().transform(value => value.toLowerCase())
const command = z.strictObject({ orderId: id, action: z.enum(['start', 'refresh', 'cancel']) })

function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
}

async function handle(request: Request) {
  const params = new URL(request.url).searchParams
  const location = id.safeParse(params.get('location'))
  const focusOrder = id.optional().safeParse(params.get('order') ?? undefined)
  if (!location.success || !focusOrder.success) return reply({ error: 'Select a register location and order' }, 400)
  try {
    if (request.method === 'GET') return reply(await pixRegisterRequest(location.data, focusOrder.data))
    if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') return reply({ error: 'Expected a JSON request' }, 415)
    const input = command.safeParse(await request.json().catch(() => null))
    if (!input.success) return reply({ error: 'Invalid simulated Pix operation' }, 400)
    return reply(await pixRegisterRequest(location.data, focusOrder.data, input.data))
  } catch (error) {
    if (error instanceof OrderDataError) return reply({ error: error.message }, error.status)
    throw error
  }
}

export const GET = withApi('GET /api/admin/pos-pix', handle)
export const POST = withApi('POST /api/admin/pos-pix', handle)
