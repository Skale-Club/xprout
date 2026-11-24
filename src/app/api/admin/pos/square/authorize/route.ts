import { posFailure, posJson } from '@/lib/pos/http'
import { startPosOAuth } from '@/lib/pos/oauth-runtime'

export const dynamic = 'force-dynamic'
export async function POST(request: Request) {
  try { return posJson(await startPosOAuth(request)) } catch (error) { return posFailure(error) }
}
