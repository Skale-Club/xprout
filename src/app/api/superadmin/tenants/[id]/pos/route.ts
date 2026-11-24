import { assertSuperadmin } from '@/lib/superadmin-auth'
import { hasSameOriginAdminMutation } from '@/lib/data/admin-display-settings'
import { posFailure, posJson, readPosBody } from '@/lib/pos/http'
import { changePosAccess, readPos } from '@/lib/pos/runtime'
import { POS_PROVIDERS, PosError, type PosActor } from '@/lib/pos/types'
import { z } from 'zod'

export const dynamic = 'force-dynamic'
const input = z.object({ providers: z.array(z.enum(POS_PROVIDERS)).max(POS_PROVIDERS.length) }).strict()
async function actor(tenantId: string): Promise<PosActor> {
  const authorization = await assertSuperadmin()
  if (!authorization) throw new PosError(403, 'forbidden', 'Platform administrator access is required')
  return { actorId: authorization.principal.userId, role: 'superadmin', tenantId }
}
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try { return posJson(await readPos(await actor((await context.params).id))) } catch (error) { return posFailure(error) }
}
export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    if (!hasSameOriginAdminMutation(request)) throw new PosError(403, 'origin_mismatch', 'Origin mismatch')
    const authorization = await actor((await context.params).id), parsed = input.safeParse(await readPosBody(request))
    if (!parsed.success) throw new PosError(400, 'invalid_providers', 'Choose valid POS providers')
    return posJson(await changePosAccess(authorization, parsed.data.providers))
  } catch (error) { return posFailure(error) }
}
