import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import sharp from 'sharp'

const root = new URL('../../', import.meta.url)
const forest = '#283F32'
const ivory = '#F3EFE5'
const wine = '#602021'
const sand = '#DDD5C2'
const wordmarkSource = (await readFile(new URL('docs/brand/xprout/v1/xprout-wordmark-forest.svg', root), 'utf8')).trim()
const wordmark = wordmarkSource.replace('<svg ', '<svg x="95" y="183" width="301" height="109" ')
assert.notEqual(wordmark, wordmarkSource, 'Expected the outlined v1 wordmark')

const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="500" viewBox="0 0 1024 500">
  <path fill="${ivory}" d="M0 0h1024v500H0z"/>
  <path fill="#E9E3D4" d="M0 420c156-31 311-23 465 25l62 55H0z"/>
  <path fill="${forest}" d="M552 0h472v500H477c-60-125-75-248-20-369z"/>
  <path fill="#365544" d="M749 0h275v206c-128-13-228-91-275-206z"/>
  <path fill="#20352A" d="M493 379c115-22 322 15 531 77v44H477z"/>
  <path d="M81 303h118" stroke="${wine}" stroke-width="2"/>
  ${wordmark}
  <g transform="translate(677 251)">
    <circle cx="3" cy="11" r="169" fill="#1A2D22"/>
    <circle r="165" fill="#D9D0BC"/>
    <circle r="154" fill="${ivory}" stroke="#B8A88D" stroke-width="2"/>
    <circle r="131" fill="#F7F1E3" stroke="${sand}" stroke-width="2"/>
    <path fill="#D8C396" d="M-71 63c-25-36-6-80 15-95 21-14 55-19 75-12 28 11 43 21 43 42 0 34-36 69-71 82-26 10-46 3-62-17z"/>
    <path fill="#68805C" d="M-63 52c17-49 41-64 70-69C4 13-16 46-63 52zM-52 62C-22 26 14 21 40 25 24 54-3 70-52 62z"/>
    <path fill="#96473D" d="M21-58c13-2 25 9 22 22-2 14-17 20-29 11-11-8-6-28 7-33zM-46 18c9-15 29-13 35 1 6 17-14 28-27 20-8-4-12-10-8-21zM35 55c10-10 28-8 34 4 6 12-1 25-15 26-19 1-30-17-19-30z"/>
    <path d="M-67 78q22-24 57-45M-23 88q39-24 53-60" stroke="#627A57" stroke-width="2" fill="none"/>
    <circle cx="-21" cy="-71" r="4" fill="#9B7F49"/>
    <circle cx="82" cy="-16" r="4" fill="#9B7F49"/>
  </g>
  <g transform="translate(862 204) rotate(12)" fill="none" stroke-linecap="round">
    <path d="M-7-53v39c0 10 13 10 13 0v-39m-6 0v30m0 46v103" stroke="#A99572" stroke-width="3"/>
    <path d="M31-53c-9 24-9 44 0 64v114" stroke="#A99572" stroke-width="3"/>
  </g>
  <g transform="translate(497 167) rotate(-13 67 85)">
    <rect x="5" y="10" width="137" height="173" rx="5" fill="#28231F" opacity=".24"/>
    <rect width="137" height="173" rx="5" fill="#F8F2E4" stroke="#C6B69D" stroke-width="2"/>
    <path d="M21 23h94M21 147h94" stroke="#D1C3AA" stroke-width="1.5"/>
    <g transform="translate(33 48)" fill="${wine}">
      <path fill-rule="evenodd" d="M0 0h22v22H0zm5 5v12h12V5z M50 0h22v22H50zm5 5v12h12V5z M0 50h22v22H0zm5 5v12h12V55z"/>
      <path d="M30 5h11v11H30zM28 27h8v8h-8zM42 22h7v8h-7zM58 29h14v8H58zM42 39h12v12H42zM58 50h12v10H58zM29 59h11v8H29zM46 60h7v12h-7zM63 63h9v9h-9zM0 31h11v8H0z"/>
    </g>
  </g>
  <path d="M950 420c21-9 45-9 74-1M967 446c19-5 38-4 57 2" fill="none" stroke="#577465" stroke-width="2"/>
</svg>`

const graphic = await sharp(Buffer.from(svg)).flatten({ background: ivory }).removeAlpha()
  .png({ compressionLevel: 9, palette: false }).toBuffer()
const approvedIcon = new URL('public/brand/xprout/v1/icon-maskable-512.png', root)
const icon = await sharp(await readFile(approvedIcon)).flatten({ background: forest }).ensureAlpha(1)
  .png({ compressionLevel: 9, palette: false }).toBuffer()

const assets = [
  { name: 'feature-graphic.png', bytes: graphic, width: 1024, height: 500, channels: 3, max: 180 * 1024 },
  { name: 'store-icon.png', bytes: icon, width: 512, height: 512, channels: 4, max: 40 * 1024 },
]
for (const asset of assets) {
  const meta = await sharp(asset.bytes).metadata()
  assert.equal(meta.format, 'png', asset.name)
  assert.equal(meta.width, asset.width, asset.name)
  assert.equal(meta.height, asset.height, asset.name)
  assert.equal(meta.channels, asset.channels, asset.name)
  assert.equal(meta.depth, 'uchar', asset.name)
  assert.ok(asset.bytes.length <= asset.max, `${asset.name} exceeds its encoded byte budget`)
}
for (const asset of assets) {
  await writeFile(new URL(asset.name, import.meta.url), asset.bytes)
  console.log(`${asset.name} ${asset.width}×${asset.height}, ${asset.bytes.length} bytes`)
}
