import { buildPlayAssetLinks } from '@/lib/google-play/app-context'

export const dynamic = 'force-static'

export function GET() {
  return Response.json(buildPlayAssetLinks(), { headers: { 'Cache-Control': 'public, max-age=3600' } })
}
