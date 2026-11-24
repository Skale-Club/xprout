import { posFailure, posJson } from '@/lib/pos/http'
import { startCloverPosOAuth } from '@/lib/pos/clover-oauth-runtime'

export const dynamic = 'force-dynamic'
export async function POST(request: Request) {
  try { return posJson(await startCloverPosOAuth(request)) } catch (error) { return posFailure(error) }
}
