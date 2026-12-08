import { completeCloverPosOAuth } from '@/lib/pos/clover-oauth-runtime'
import { posFailure } from '@/lib/pos/http'

export const dynamic = 'force-dynamic'
export async function GET(request: Request) {
  try {
    return new Response(null, { status: 303, headers: { Location: await completeCloverPosOAuth(request), 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' } })
  } catch (error) { return posFailure(error) }
}
