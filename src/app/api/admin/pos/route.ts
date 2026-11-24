import { posActionSchema, posActor, posFailure, posJson, readPosBody } from '@/lib/pos/http'
import { catalogPos, connectPos, mapProductPos, productOptionsPos, queueOrderPos, readPos, reconcileOrderPos, sendOrderPos, statusOrderPos, stopPos, payTestOrderPos } from '@/lib/pos/runtime'
import { PosError, posProvider } from '@/lib/pos/types'
import { choosePosOAuthLocation, posOAuthLocations, posSessionActor } from '@/lib/pos/oauth-runtime'

export const dynamic = 'force-dynamic'
export async function GET(request: Request) {
  try {
    const actor = await posActor(), params = new URL(request.url).searchParams
    if (params.get('view') === 'oauth-locations') return posJson(await posOAuthLocations(await posSessionActor(), params.get('attempt') ?? ''))
    if (params.get('view') === 'catalog') return posJson(await catalogPos(actor, posProvider(params.get('provider')), params.get('cursor') ?? undefined))
    if (params.get('view') === 'products') return posJson(await productOptionsPos(actor, posProvider(params.get('provider') ?? 'square')))
    return posJson(await readPos(actor))
  } catch (error) { return posFailure(error) }
}
export async function POST(request: Request) {
  try {
    const actor = await posActor(request, true), parsed = posActionSchema.safeParse(await readPosBody(request))
    if (!parsed.success) throw new PosError(400, 'invalid_action', 'Invalid POS request')
    const input = parsed.data
    switch (input.action) {
      case 'connect': return posJson(await connectPos(actor, input.provider, input.accessToken, input.locationId))
      case 'disconnect': return posJson(await stopPos(actor, input.provider))
      case 'map': return posJson(await mapProductPos(actor, input.provider, input.productId, input.variationId, input.cursor))
      case 'queue': return posJson(await queueOrderPos(actor, input.orderId, input.provider))
      case 'send': return posJson(await sendOrderPos(actor, input.jobId))
      case 'status': return posJson(await statusOrderPos(actor, input.jobId))
      case 'reconcile': return posJson(await reconcileOrderPos(actor, input.jobId, input.externalId))
      case 'sandbox-payment': return posJson(await payTestOrderPos(actor, input.jobId))
      case 'oauth-location': {
        await choosePosOAuthLocation(await posSessionActor(request, true), input.attempt, input.locationId)
        return posJson(await readPos(actor))
      }
    }
  } catch (error) { return posFailure(error) }
}
