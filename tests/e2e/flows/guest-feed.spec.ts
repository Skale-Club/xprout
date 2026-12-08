/**
 * The visual feed on a phone, in a real browser: the dish follows the finger,
 * a swipe turns one dish, a short slow drag springs back, the list of dishes
 * is endless, and only the dish on screen can be used.
 *
 * Every rule of the gesture (velocity, catching a dish in flight, the spring)
 * is covered without a browser in tests/unit/menu/feed-pager.test.ts; this
 * file checks that the page is wired to it. The pointer is a mouse here: the
 * feed takes mouse, touch and pen through the same pointer events.
 */
import { expect, test, type Page } from '@playwright/test'
import { updateSettings } from '../fixtures/db'
import { TENANTS } from '../fixtures/seed'

// Not `test-switch`: the cache test there (api/public-menu-cache.spec.ts) needs its cached menu left
// alone, and this file drops the cache when it switches the feed on. Nothing else reads this switch.
const tenant = TENANTS.menu
/** Dishes of a seeded restaurant (supabase/seed.sql). */
const DISHES = 5

// One worker for the whole file: it switches the feed on for the restaurant and off again.
test.describe.configure({ mode: 'serial' })
test.beforeAll(() => updateSettings(tenant.id, { visual_feed_enabled: true }))
test.afterAll(() => updateSettings(tenant.id, { visual_feed_enabled: false }))

const feed = (page: Page) => page.locator('[data-feed-viewport]')

async function openFeed(page: Page) {
  await page.goto(`/${tenant.slug}?view=feed`)
  await expect(feed(page)).toHaveAttribute('data-feed-state', 'idle')
  await expect(feed(page)).toHaveAttribute('data-feed-dish', '0')
}

/** The feed came to rest on this dish (0-based), and it is the only one that can be used. */
async function expectDish(page: Page, dish: number) {
  await expect(feed(page)).toHaveAttribute('data-feed-dish', String(dish))
  await expect(feed(page)).toHaveAttribute('data-feed-state', 'idle')
  const usable = page.locator('[data-feed-position]:not([inert]) article')
  await expect(usable).toHaveCount(1)
  await expect(usable).toHaveAttribute('aria-label', new RegExp(`, dish ${dish + 1} of ${DISHES}$`))
}

/**
 * Press at `from` and move to `to` (fractions of the screen height). With
 * `restMs` the pointer stops before lifting, so the release has no speed and
 * only the distance decides.
 */
async function drag(page: Page, from: number, to: number, restMs = 0, whileHeld?: () => Promise<void>) {
  const box = await feed(page).boundingBox()
  if (!box) throw new Error('The feed is not on screen')
  const x = box.x + box.width / 2
  await page.mouse.move(x, box.y + box.height * from)
  await page.mouse.down()
  await page.mouse.move(x, box.y + box.height * to, { steps: 20 })
  if (restMs > 0) await page.waitForTimeout(restMs)
  if (whileHeld) await whileHeld()
  await page.mouse.up()
}

// More than half the screen, so the dish turns however fast the machine running the test moves the pointer.
const swipeUp = (page: Page) => drag(page, 0.85, 0.25)
const swipeDown = (page: Page) => drag(page, 0.2, 0.8)

/** How far (px) the dishes have moved up from the first one. */
function travelled(page: Page) {
  return feed(page).evaluate(viewport => -new DOMMatrixReadOnly(getComputedStyle(viewport.firstElementChild as Element).transform).m42)
}

test.describe('visual feed', () => {
  test('a swipe up shows the next dish and a swipe down brings the last one back', async ({ page }) => {
    await openFeed(page)
    await expectDish(page, 0)

    await swipeUp(page)
    await expectDish(page, 1)
    await swipeUp(page)
    await expectDish(page, 2)

    await swipeDown(page)
    await expectDish(page, 1)
    await swipeDown(page)
    await expectDish(page, 0)
    // Endless: before the first dish comes the last.
    await swipeDown(page)
    await expectDish(page, DISHES - 1)
    await swipeUp(page)
    await expectDish(page, 0)
  })

  test('the dish follows the pointer, springs back from a short drag and turns past half the screen', async ({ page }) => {
    await openFeed(page)
    const height = (await feed(page).boundingBox())!.height

    // A fifth of the screen, held: the dish is exactly under the pointer and nothing has turned.
    await drag(page, 0.6, 0.4, 250, async () => {
      const moved = await travelled(page)
      expect(moved).toBeGreaterThan(height * 0.2 - 40)
      expect(moved).toBeLessThanOrEqual(height * 0.2 + 1)
      await expect(feed(page)).toHaveAttribute('data-feed-dish', '0')
    })
    await expectDish(page, 0)
    expect(Math.abs(await travelled(page))).toBeLessThan(1)

    // Slowly past the middle of the screen: it turns.
    await drag(page, 0.85, 0.2, 250)
    await expectDish(page, 1)
    expect(Math.abs(await travelled(page) - height)).toBeLessThan(1)
  })

  test('arrow keys turn one dish at a time', async ({ page }) => {
    await openFeed(page)
    await feed(page).focus()
    await page.keyboard.press('ArrowDown')
    await expectDish(page, 1)
    await page.keyboard.press('ArrowDown')
    await expectDish(page, 2)
    await page.keyboard.press('ArrowUp')
    await expectDish(page, 1)
  })

  test('leaving the feed and coming back lands on the same dish', async ({ page }) => {
    await openFeed(page)
    await swipeUp(page)
    await swipeUp(page)
    await expectDish(page, 2)

    await page.locator('section[aria-label="Visual menu feed"]').getByRole('button', { name: 'Menu', exact: true }).click()
    await expect(feed(page)).toHaveCount(0)
    await page.getByRole('button', { name: 'View feed' }).click()
    await expectDish(page, 2)
  })
})
