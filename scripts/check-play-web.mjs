import assert from 'node:assert/strict'
import { assetLinks, loadInputs, localManifestIcons } from '../android/lib.mjs'

const { config, web } = loadInputs()
const icons = localManifestIcons(web)
async function check(path, type) {
  const response = await fetch(new URL(path, config.siteOrigin), { redirect: 'manual', signal: AbortSignal.timeout(15000) })
  assert.equal(response.status, 200, path)
  assert.match(response.headers.get('content-type') ?? '', type, path)
  return response
}

try {
  const manifest = await (await check(config.manifestPath, /application\/(?:manifest\+json|json)/i)).json()
  assert.ok(manifest.icons.some((icon) => icon.src === icons.any.src && icon.sizes === '512x512'), 'regular launcher icon')
  assert.ok(manifest.icons.some((icon) => icon.src === icons.maskable.src && icon.sizes === '512x512' && icon.purpose === 'maskable'), 'maskable launcher icon')
  await Promise.all([check(icons.any.src, /image\/png/i), check(icons.maskable.src, /image\/png/i), check('/privacy', /text\/html/i)])
  const deletion = await (await check('/delete-account?lang=en', /text\/html/i)).text()
  assert.match(deletion, /Delete your Xprout account/, 'public account deletion page')
  assert.match(deletion, /mailto:support@xprout\.app/, 'public deletion contact')
  const expected = assetLinks(config)
  const live = await (await check('/.well-known/assetlinks.json', /application\/json/i)).json()
  assert.deepEqual(live, expected, 'production Digital Asset Links')
  assert.ok(config.certificateRoles.upload.length && config.certificateRoles.playAppSigning.length, 'both certificate roles must be configured before testing a release')
  console.log('Xprout Play web preflight passed.')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
