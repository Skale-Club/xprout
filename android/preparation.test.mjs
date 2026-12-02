import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { assetLinks, loadInputs, root, twaManifest, validateConfig } from './lib.mjs'

const { config, web } = loadInputs()
const synthetic = Array(32).fill('A1').join(':')
const pending = { ...config, certificateRoles: { upload: [], playAppSigning: [] } }

test('merchant TWA uses vetted local artwork, SDK and canonical launch URL', () => {
  const manifest = twaManifest(config, web)
  assert.equal(manifest.packageId, 'com.xprout.app')
  assert.equal(manifest.host, 'xprout.app')
  assert.equal(manifest.startUrl, '/dashboard?source=twa')
  assert.equal(web.start_url, '/')
  assert.equal(manifest.webManifestUrl, 'https://xprout.app/manifest.webmanifest')
  assert.equal(manifest.iconUrl, 'https://xprout.app/brand/xprout/v1/icon-512.png')
  assert.equal(manifest.maskableIconUrl, 'https://xprout.app/brand/xprout/v1/icon-maskable-512.png')
  assert.equal(manifest.minSdkVersion, 24)
  assert.equal(config.targetSdkVersion, 36)
  assert.equal(manifest.enableNotifications, false)
  assert.deepEqual(manifest.signingKey, { path: '', alias: 'upload' })
  assert.deepEqual(manifest.additionalTrustedOrigins, [])
})

test('validates configuration and emits only real, formatted certificate entries', () => {
  assert.deepEqual(assetLinks(pending), [])
  assert.deepEqual(assetLinks({
    ...pending, certificateRoles: { upload: [synthetic.toLowerCase()], playAppSigning: [synthetic] },
  })[0].target.sha256_cert_fingerprints, [synthetic])
  assert.throws(() => validateConfig({ ...config, startPath: '/pricing' }))
  assert.throws(() => validateConfig({ ...config, siteOrigin: 'https://example.com' }))
  assert.throws(() => validateConfig({ ...config, signingKey: { path: 'fixture.p12' } }))
  assert.throws(() => validateConfig({ ...config, certificateRoles: { upload: ['A1'], playAppSigning: [] } }))
})

test('preparation and Bubblewrap generation refuse to overwrite prior outputs', (t) => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'xprout-android-'))
  t.after(() => fs.rmSync(temporary, { recursive: true }))
  const destination = path.join(temporary, 'input')
  const localConfig = path.join(temporary, 'config.json')
  fs.writeFileSync(localConfig, JSON.stringify(pending))
  const prep = () => spawnSync(process.execPath, [path.join(root, 'android/prepare.mjs'), 'generate',
    '--out', destination, '--config', localConfig], { encoding: 'utf8' })
  const result = prep()
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(fs.readdirSync(destination).sort(), ['readiness.json', 'twa-manifest.json'])
  const before = fs.readFileSync(path.join(destination, 'twa-manifest.json'), 'utf8')
  assert.match(prep().stderr, /Output already exists/)
  const regenerate = spawnSync(process.execPath, [path.join(root, 'android/generate-project.mjs'),
    '--out', destination], { encoding: 'utf8' })
  assert.equal(regenerate.status, 1)
  assert.match(regenerate.stderr, /Output already exists/)
  assert.equal(fs.readFileSync(path.join(destination, 'twa-manifest.json'), 'utf8'), before)
})
