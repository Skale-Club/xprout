import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import sharp from 'sharp'

const readJson = async (file) => JSON.parse(await readFile(new URL(file, import.meta.url), 'utf8'))
const metadata = await readJson('metadata.json')

test('listing metadata uses the Xprout identity and public legal URLs', () => {
  assert.equal(metadata.packageName, 'com.xprout.app')
  assert.equal(metadata.defaultLocale, 'en-US')
  assert.deepEqual(metadata.additionalLocales, ['pt-BR', 'es-419'])
  assert.equal(metadata.distributionPrice, 'FREE')
  assert.equal(metadata.privacyPolicy, 'https://xprout.app/privacy')
  assert.equal(metadata.accountDeletionUrl, 'https://xprout.app/delete-account')
  assert.equal(metadata.supportEmail, 'support@xprout.app')
  assert.ok(Array.isArray(metadata.phoneScreenshots) && metadata.phoneScreenshots.length <= 8)
})

for (const locale of [metadata.defaultLocale, ...metadata.additionalLocales]) {
  test(locale + ' copy fits the Play fields and states the account prerequisite', async () => {
    const listing = await readJson(locale + '.json')
    for (const [field, max] of [['title', 30], ['shortDescription', 80], ['fullDescription', 4000]]) {
      const value = listing[field]
      assert.equal(typeof value, 'string', field)
      assert.ok(value.trim().length > 0 && Array.from(value).length <= max, field)
    }
    assert.match(listing.fullDescription, /existing Xprout restaurant account|conta de restaurante já cadastrada|cuenta de restaurante que ya esté registrada/i)
    assert.doesNotMatch(listing.fullDescription, /https?:\/\//i)
    assert.ok(listing.featureGraphicAlt.length <= 140)
  })
}

for (const [file, width, height, channels, max] of [
  [metadata.featureGraphic, 1024, 500, 3, 180 * 1024],
  [metadata.icon, 512, 512, 4, 40 * 1024],
]) {
  test(file + ' meets the required PNG format and local byte budget', async () => {
    const bytes = await readFile(new URL(file, import.meta.url))
    const picture = await sharp(bytes).metadata()
    assert.deepEqual(
      [picture.format, picture.width, picture.height, picture.channels, picture.depth],
      ['png', width, height, channels, 'uchar'],
    )
    assert.equal(picture.hasAlpha, channels === 4)
    assert.ok(bytes.length <= max)
  })
}
