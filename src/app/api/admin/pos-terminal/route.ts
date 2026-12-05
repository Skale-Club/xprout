import { NextResponse } from 'next/server'
import { z } from 'zod'
import { OrderDataError } from '@/lib/data/orders'
import { terminalRegisterRequest } from '@/lib/data/pos-terminal-runtime'
import { withApi } from '@/lib/observability/with-api'

const id = z.uuid().transform(value => value.toLowerCase())
const command = z.strictObject({
  orderId: id,
  action: z.enum(['start', 'refresh', 'retry', 'cancel']),
  generation: z.number().int().min(0).max(2_147_483_647),
})

function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
}

async function handle(request: Request) {
  const params = new URL(request.url).searchParams
  const location = id.safeParse(params.get('location'))
  const focusOrder = id.optional().safeParse(params.get('order') ?? undefined)
  if (!location.success || !focusOrder.success) return reply({ error: 'Select a register location and order' }, 400)
  try {
    if (request.method === 'GET') return reply(await terminalRegisterRequest(location.data, focusOrder.data))
    if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      return reply({ error: 'Expected a JSON request' }, 415)
    }
    const input = command.safeParse(await request.json().catch(() => null))
    if (!input.success) return reply({ error: 'Invalid simulated card operation' }, 400)
    return reply(await terminalRegisterRequest(location.data, focusOrder.data, input.data))
  } catch (error) {
    if (error instanceof OrderDataError) return reply({ error: error.message }, error.status)
    throw error
  }
}

export const GET = withApi('GET /api/admin/pos-terminal', handle)
export const POST = withApi('POST /api/admin/pos-terminal', handle)
