import { describe, expect, it } from 'vitest'
import {
  CLICK_GUARD_MS, FLING_VELOCITY, FeedPager, MAX_SETTLE_MS, NEAR_REST_PX, REST_PX, SPRING_OMEGA,
  VELOCITY_STALE_MS, WHEEL_QUIET_MS, WHEEL_STEP_PX,
  decideStep, keyStep, planSettle, releaseVelocity, rubberBand, springRemaining,
  type PagerEffect, type Settle,
} from '@/components/menu/feed-pager'
import { AXIS_LOCK_PX } from '@/components/menu/feed-gestures'

const H = 800
/** `Screen.drag` moves in 16 steps and the axis settles on the first: that share of the travel does not move the page. */
const FIRST_MOVE = 1 / 16

/** The stops of a `linear()` easing. */
function stops(easing: string): number[] {
  const match = /^linear\((.+)\)$/.exec(easing)
  if (!match) throw new Error(`not a linear() easing: ${easing}`)
  return match[1].split(',').map(Number)
}

/** What a browser does with `linear()`: the share of the move done after `elapsed` ms. */
function progress(settle: Settle, elapsed: number): number {
  if (settle.duration === 0 || elapsed >= settle.duration) return 1
  const points = stops(settle.easing)
  const at = (elapsed / settle.duration) * (points.length - 1)
  const i = Math.floor(at)
  return points[i] + (points[i + 1] - points[i]) * (at - i)
}

/**
 * Stands in for the component and the phone: it keeps the clock, applies the
 * pager's effects the way MenuFeed does, and answers "where is the page now"
 * from the running transition, like the compositor.
 */
class Screen {
  t = 1000
  pager: FeedPager
  log: PagerEffect[] = []
  rests: number[] = []
  private held = 0
  private flight: { id: number; from: number; start: number; settle: Settle } | null = null
  private x = 200
  private y = 400

  constructor(count = 5, options: { index?: number; height?: number; reducedMotion?: boolean; linearEasing?: boolean } = {}) {
    this.pager = new FeedPager({ count, height: H, ...options })
  }

  /** px from rest on the pager's position (positive = towards the next dish). */
  shift = (): number => {
    if (!this.flight) return this.held
    return this.flight.from * (1 - progress(this.flight.settle, this.t - this.flight.start))
  }

  apply(effects: PagerEffect[]): PagerEffect[] {
    for (const effect of effects) {
      this.log.push(effect)
      if (effect.type === 'hold' || effect.type === 'drag') {
        this.flight = null
        this.held = effect.shift
      } else if (effect.type === 'settle') {
        this.held = effect.shift
        this.flight = effect.settle.duration > 0 ? { id: effect.flight, from: effect.shift, start: this.t, settle: effect.settle } : null
      } else {
        this.flight = null
        this.held = 0
        this.rests.push(effect.index)
      }
    }
    return effects
  }

  advance(ms: number) {
    this.t += ms
    if (this.flight && this.t - this.flight.start >= this.flight.settle.duration) this.apply(this.pager.flightEnded(this.flight.id))
  }

  /** Let any move finish. */
  finish() {
    this.advance(MAX_SETTLE_MS + 100)
  }

  down(y = 400, x = 200, id = 1, primary = true) {
    if (primary) { this.x = x; this.y = y }
    return this.apply(this.pager.pointerDown({ id, x, y, t: this.t, primary }, this.shift))
  }

  move(y: number, x = this.x, id = 1) {
    if (id === 1) { this.x = x; this.y = y }
    return this.apply(this.pager.pointerMove({ id, x, y, t: this.t }, this.shift))
  }

  up(id = 1) {
    return this.apply(this.pager.pointerUp({ id, t: this.t }))
  }

  /** Finger down, `dy` px of travel (negative = up = next dish) over `ms`, finger still down. */
  drag(dy: number, ms = 400, steps = 16) {
    const from = this.y
    this.down(from)
    for (let i = 1; i <= steps; i++) {
      this.advance(ms / steps)
      this.move(from + (dy * i) / steps)
    }
  }

  /** A quick swipe: `dy` px in `ms`, lifted while still moving. */
  flick(dy: number, ms = 80) {
    this.drag(dy, ms, 5)
    return this.up()
  }

  /** A slow drag: the finger rests before it lifts. */
  slow(dy: number) {
    this.drag(dy, 500)
    this.advance(VELOCITY_STALE_MS + 60)
    return this.up()
  }

  settle(): Extract<PagerEffect, { type: 'settle' }> {
    const last = [...this.log].reverse().find(effect => effect.type === 'settle')
    if (!last || last.type !== 'settle') throw new Error('no settle yet')
    return last
  }
}

describe('feed pager: the finger\'s speed when it lifts', () => {
  const steady = (speed: number, ms = 120) => Array.from({ length: ms / 10 + 1 }, (_, i) => ({ t: i * 10, y: i * 10 * speed }))

  it('measures a steady move (positive = downwards)', () => {
    expect(releaseVelocity(steady(1), 120)).toBeCloseTo(1)
    expect(releaseVelocity(steady(-2.5), 120)).toBeCloseTo(-2.5)
  })

  it('is zero when the finger rested before lifting', () => {
    expect(releaseVelocity(steady(2), 120 + VELOCITY_STALE_MS + 1)).toBe(0)
    expect(releaseVelocity(steady(2), 120 + VELOCITY_STALE_MS)).toBeCloseTo(2)
  })

  it('only counts the last moments: a fast start and a slow end is slow', () => {
    const samples = [{ t: 0, y: 0 }, { t: 50, y: 400 }, { t: 100, y: 800 }, { t: 200, y: 810 }, { t: 300, y: 820 }]
    expect(releaseVelocity(samples, 300)).toBeCloseTo(0.1)
  })

  it('takes the direction of the end of the gesture, not of its start', () => {
    const samples = [{ t: 0, y: 0 }, { t: 100, y: -300 }, { t: 200, y: -600 }, { t: 250, y: -560 }, { t: 300, y: -500 }]
    expect(releaseVelocity(samples, 300)).toBeGreaterThan(0)
  })

  it('needs two samples and some time between them', () => {
    expect(releaseVelocity([], 0)).toBe(0)
    expect(releaseVelocity([{ t: 5, y: 9 }], 5)).toBe(0)
    expect(releaseVelocity([{ t: 5, y: 9 }, { t: 5, y: 40 }], 5)).toBe(0)
  })
})

describe('feed pager: which page a release turns to', () => {
  const flick = FLING_VELOCITY
  const lazy = FLING_VELOCITY - 0.01

  it('turns nothing when there is nowhere to go or no screen yet', () => {
    expect(decideStep(700, 3, H, 0, false)).toBe(0)
    expect(decideStep(700, 3, 0, 0, true)).toBe(0)
  })

  it('a flick turns the page in its direction, however short the drag', () => {
    expect(decideStep(12, flick, H, 0, true)).toBe(1)
    expect(decideStep(-12, -flick, H, 0, true)).toBe(-1)
    expect(decideStep(0, 2, H, 0, true)).toBe(1)
  })

  it('without a flick the page turns only past half the screen', () => {
    expect(decideStep(H / 2, lazy, H, 0, true)).toBe(0)
    expect(decideStep(H / 2 + 1, 0, H, 0, true)).toBe(1)
    expect(decideStep(-H / 2, -lazy, H, 0, true)).toBe(0)
    expect(decideStep(-H / 2 - 1, 0, H, 0, true)).toBe(-1)
    expect(decideStep(120, lazy, H, 0, true)).toBe(0)
  })

  it('dragged one way and flicked back stays on the dish', () => {
    expect(decideStep(500, -2, H, 0, true)).toBe(0)
    expect(decideStep(-500, 2, H, 0, true)).toBe(0)
  })

  it('a flick on a page in flight counts: one more page the way it was going', () => {
    // Caught 600px short of the page it was flying to (next), flicked next again.
    expect(decideStep(-600, 2, H, 1, true)).toBe(1)
    expect(decideStep(600, -2, H, -1, true)).toBe(-1)
  })

  it('a page caught in flight and flicked back returns where it came from', () => {
    expect(decideStep(-600, -2, H, 1, true)).toBe(-1)
    expect(decideStep(600, 2, H, -1, true)).toBe(1)
  })

  it('a page caught in flight and let go without speed goes to the nearest page', () => {
    expect(decideStep(-300, 0, H, 1, true)).toBe(0)
    expect(decideStep(-500, 0, H, 1, true)).toBe(-1)
  })
})

describe('feed pager: the stretch on a single dish', () => {
  it('resists, grows with the drag and never reaches a full screen', () => {
    expect(rubberBand(0, H)).toBe(0)
    let previous = 0
    for (const distance of [10, 50, 100, 300, 800, 5000, 100000]) {
      const stretch = rubberBand(distance, H)
      expect(stretch).toBeGreaterThan(previous)
      expect(stretch).toBeLessThan(distance)
      expect(stretch).toBeLessThan(H)
      previous = stretch
    }
  })

  it('is the same both ways and safe without a screen', () => {
    expect(rubberBand(-240, H)).toBeCloseTo(-rubberBand(240, H))
    expect(rubberBand(240, 0)).toBe(0)
  })
})

describe('feed pager: the closing spring', () => {
  it('starts at the distance, only ever closes, and never overshoots', () => {
    for (const velocity of [0, 0.5, 2, SPRING_OMEGA * H]) {
      expect(springRemaining(0, H, velocity)).toBe(H)
      let previous = H
      for (let t = 8; t <= MAX_SETTLE_MS; t += 8) {
        const remaining = springRemaining(t, H, velocity)
        expect(remaining).toBeLessThanOrEqual(previous + 1e-9)
        expect(remaining).toBeGreaterThanOrEqual(-1e-9)
        previous = remaining
      }
      expect(previous).toBeLessThan(REST_PX)
    }
  })

  it('does not animate a page already at rest, or when the guest asked for no motion', () => {
    expect(planSettle(0, 0).duration).toBe(0)
    expect(planSettle(REST_PX / 2, 3).duration).toBe(0)
    expect(planSettle(H, 2, { reducedMotion: true }).duration).toBe(0)
  })

  it('turns a full page in well under a second, on a curve that only moves forward from 0 to 1', () => {
    const settle = planSettle(H, 0)
    expect(settle.duration).toBeGreaterThan(250)
    expect(settle.duration).toBeLessThanOrEqual(MAX_SETTLE_MS)
    const points = stops(settle.easing)
    expect(points[0]).toBe(0)
    expect(points[points.length - 1]).toBe(1)
    for (let i = 1; i < points.length; i++) expect(points[i]).toBeGreaterThanOrEqual(points[i - 1])
  })

  it('starts at the finger\'s speed and only gains from there', () => {
    for (const velocity of [0.5, 1, 2, 4]) {
      const distance = 600
      // The spring's own speed at the instant the finger lifts.
      const instant = 0.01
      expect((distance - springRemaining(instant, distance, velocity)) / instant).toBeCloseTo(velocity, 1)
      // The curve handed to the browser: after one frame, at least what the finger would have covered.
      expect(progress(planSettle(distance, velocity), 16) * distance).toBeGreaterThan(velocity * 16)
    }
  })

  it('a harder flick lands sooner, never later', () => {
    const durations = [0, 0.5, 1, 2, 4, 8].map(velocity => planSettle(600, velocity).duration)
    for (let i = 1; i < durations.length; i++) expect(durations[i]).toBeLessThanOrEqual(durations[i - 1])
    expect(durations[durations.length - 1]).toBeLessThan(durations[0])
  })

  it('never overshoots, however hard the flick or short the way', () => {
    for (const distance of [5, 40, 200, 800, 1600]) {
      for (const velocity of [0, 1, 5, 20, 1000]) {
        for (const point of stops(planSettle(distance, velocity).easing)) {
          expect(point).toBeLessThanOrEqual(1)
          expect(point).toBeGreaterThanOrEqual(0)
        }
      }
    }
  })

  it('a finger still drifting away is carried a few pixels before the page comes back', () => {
    const settle = planSettle(200, -(FLING_VELOCITY - 0.01))
    const points = stops(settle.easing)
    expect(Math.min(...points) * 200).toBeGreaterThan(-12)
    expect(points[points.length - 1]).toBe(1)
    // A wild value is bounded the same way.
    expect(Math.min(...stops(planSettle(200, -1000).easing))).toBeGreaterThan(-0.5)
  })

  it('falls back to a cubic-bezier where linear() is missing', () => {
    const settle = planSettle(H, 1.5, { linearEasing: false })
    expect(settle.easing).toMatch(/^cubic-bezier\(0\.12, (0|1|0\.\d+), 0\.25, 1\)$/)
    expect(settle.duration).toBe(planSettle(H, 1.5).duration)
    expect(planSettle(H, -5, { linearEasing: false }).easing).toBe('cubic-bezier(0.12, 0, 0.25, 1)')
  })
})

describe('feed pager: keys', () => {
  it('arrows and Page keys turn pages, nothing else does', () => {
    expect(keyStep('ArrowDown')).toBe(1)
    expect(keyStep('PageDown')).toBe(1)
    expect(keyStep('ArrowUp')).toBe(-1)
    expect(keyStep('PageUp')).toBe(-1)
    for (const key of ['ArrowLeft', 'ArrowRight', ' ', 'Enter', 'Tab', 'a']) expect(keyStep(key)).toBe(0)
  })
})

describe('feed pager: taps', () => {
  it('a tap moves nothing and stays a tap', () => {
    const screen = new Screen()
    screen.down()
    screen.advance(60)
    expect(screen.up()).toEqual([])
    expect(screen.log).toEqual([])
    expect(screen.pager.phase).toBe('idle')
    expect(screen.pager.swallowClick(screen.t)).toBe(false)
  })

  it('a finger that trembles a few pixels is still a tap', () => {
    const screen = new Screen()
    screen.down(400)
    screen.advance(20)
    screen.move(400 - (AXIS_LOCK_PX - 1), 200 + (AXIS_LOCK_PX - 1))
    screen.advance(20)
    screen.up()
    expect(screen.log).toEqual([])
    expect(screen.pager.swallowClick(screen.t)).toBe(false)
  })

  it('the click after a drag is ignored once, and only for a moment', () => {
    const screen = new Screen()
    screen.slow(-200)
    expect(screen.pager.swallowClick(screen.t + 5)).toBe(true)
    expect(screen.pager.swallowClick(screen.t + 6)).toBe(false)

    screen.finish()
    screen.slow(-200)
    expect(screen.pager.swallowClick(screen.t + CLICK_GUARD_MS + 1)).toBe(false)
  })

  it('a tap after a drag is a tap again', () => {
    const screen = new Screen()
    screen.slow(-200)
    screen.finish()
    screen.down()
    screen.up()
    expect(screen.pager.swallowClick(screen.t)).toBe(false)
  })
})

describe('feed pager: dragging', () => {
  it('follows the finger 1:1 from the moment the axis is settled, without a jump', () => {
    const screen = new Screen()
    screen.down(400)
    screen.advance(16)
    expect(screen.move(400 - AXIS_LOCK_PX)).toEqual([{ type: 'drag', shift: 0 }])
    screen.advance(16)
    expect(screen.move(400 - AXIS_LOCK_PX - 100)).toEqual([{ type: 'drag', shift: 100 }])
    screen.advance(16)
    expect(screen.move(400 - AXIS_LOCK_PX + 37)).toEqual([{ type: 'drag', shift: -37 }])
    expect(screen.pager.phase).toBe('dragging')
    expect(screen.pager.index).toBe(0)
  })

  it('never drags further than one screen either way', () => {
    const screen = new Screen()
    screen.drag(-5000)
    expect(screen.shift()).toBe(H)
    screen.move(9000)
    expect(screen.shift()).toBe(-H)
  })

  it('a diagonal that leans vertical is a page drag', () => {
    const screen = new Screen()
    screen.down(400, 200)
    screen.advance(16)
    screen.move(380, 212)
    expect(screen.pager.phase).toBe('dragging')
  })

  it('a slow drag short of half the screen springs back to the same dish', () => {
    const screen = new Screen()
    const effects = screen.slow(-0.4 * H)
    expect(effects).toHaveLength(1)
    expect(screen.settle()).toMatchObject({ index: 0, step: 0 })
    // The page moved as far as the finger did after the axis settled (on its first move).
    expect(screen.settle().shift).toBeCloseTo(0.4 * H - FIRST_MOVE * 0.4 * H)
    expect(screen.pager.phase).toBe('settling')
    screen.finish()
    expect(screen.rests).toEqual([0])
    expect(screen.pager.phase).toBe('idle')
    expect(screen.shift()).toBe(0)
  })

  it('a slow drag past half the screen turns the page', () => {
    const screen = new Screen()
    screen.slow(-0.6 * H)
    expect(screen.settle()).toMatchObject({ index: 1, step: 1 })
    // What is left to travel, seen from the new page.
    expect(screen.settle().shift).toBeCloseTo(0.6 * H - FIRST_MOVE * 0.6 * H - H)
    screen.finish()
    expect(screen.rests).toEqual([1])
  })

  it('a slow drag down past half goes to the previous dish, around the end of the list', () => {
    const screen = new Screen()
    screen.slow(0.6 * H)
    expect(screen.pager.index).toBe(-1)
    expect(screen.pager.dish).toBe(4)
  })
})

describe('feed pager: flicks', () => {
  it('a short quick flick up shows the next dish', () => {
    const screen = new Screen()
    screen.flick(-60)
    expect(screen.settle()).toMatchObject({ index: 1, step: 1 })
    expect(screen.pager.dish).toBe(1)
    screen.finish()
    expect(screen.rests).toEqual([1])
  })

  it('a short quick flick down shows the previous dish', () => {
    const screen = new Screen(5, { index: 2 })
    screen.flick(60)
    expect(screen.pager.index).toBe(1)
  })

  it('a short drag that is not quick enough goes nowhere', () => {
    const screen = new Screen()
    screen.flick(-60, 400)
    expect(screen.settle()).toMatchObject({ index: 0, step: 0 })
  })

  it('dragged far up and flicked back down stays on the dish', () => {
    const screen = new Screen()
    screen.drag(-500, 300)
    for (const y of [-80, -160, -260]) {
      screen.advance(16)
      screen.move(400 - 500 - y)
    }
    screen.up()
    expect(screen.settle()).toMatchObject({ index: 0, step: 0 })
  })

  it('lifted while moving, the page lands sooner than lifted at rest from the same place', () => {
    const fast = new Screen()
    fast.drag(-0.55 * H, 100)
    fast.up()
    const slow = new Screen()
    slow.drag(-0.55 * H, 100)
    slow.advance(200)
    slow.up()
    expect(fast.settle().shift).toBe(slow.settle().shift)
    expect(fast.settle().settle.duration).toBeLessThan(slow.settle().settle.duration)
  })

  it('is one page per gesture, however hard the flick', () => {
    const screen = new Screen()
    screen.flick(-790, 40)
    expect(screen.pager.index).toBe(1)
  })
})

describe('feed pager: the photos\' axis and other fingers', () => {
  it('a sideways drag is not the pager\'s: nothing moves, and the click after it is ignored', () => {
    const screen = new Screen()
    screen.down(400, 200)
    screen.advance(16)
    expect(screen.move(402, 230)).toEqual([])
    expect(screen.pager.phase).toBe('foreign')
    screen.advance(16)
    expect(screen.move(100, 320)).toEqual([])
    expect(screen.up()).toEqual([])
    expect(screen.log).toEqual([])
    expect(screen.pager.index).toBe(0)
    expect(screen.pager.swallowClick(screen.t)).toBe(true)
  })

  it('a second finger is ignored: only the first one moves the feed', () => {
    const screen = new Screen()
    screen.drag(-200)
    const before = screen.shift()
    expect(screen.down(100, 100, 2, false)).toEqual([])
    expect(screen.move(700, 100, 2)).toEqual([])
    expect(screen.up(2)).toEqual([])
    expect(screen.shift()).toBe(before)
    expect(screen.pager.phase).toBe('dragging')
    screen.advance(200)
    screen.up()
    expect(screen.settle().index).toBe(0)
  })

  it('moves and lifts from an unknown pointer do nothing', () => {
    const screen = new Screen()
    expect(screen.move(100, 200, 7)).toEqual([])
    expect(screen.up(7)).toEqual([])
    expect(screen.apply(screen.pager.pointerCancel({ id: 7, t: screen.t }))).toEqual([])
  })
})

describe('feed pager: interrupted gestures', () => {
  it('a gesture the browser cancels settles on the nearest page, even mid-flick', () => {
    const screen = new Screen()
    screen.drag(-100, 40, 4)
    screen.apply(screen.pager.pointerCancel({ id: 1, t: screen.t }))
    expect(screen.settle()).toMatchObject({ index: 0, step: 0 })
    screen.finish()
    expect(screen.pager.phase).toBe('idle')
  })

  it('losing the window ends the gesture the same way', () => {
    const screen = new Screen()
    screen.drag(-0.7 * H)
    screen.apply(screen.pager.cancel(screen.t))
    expect(screen.settle()).toMatchObject({ index: 1, step: 1 })
    expect(screen.apply(screen.pager.cancel(screen.t))).toEqual([])
  })

  it('a lift that never arrived does not freeze the feed: the next finger closes it and starts over', () => {
    const screen = new Screen()
    screen.drag(-100)
    screen.advance(500)
    const effects = screen.down(400, 200, 2)
    expect(effects.some(effect => effect.type === 'settle')).toBe(true)
    screen.finish()
    screen.up(2)
    screen.flick(-60)
    expect(screen.pager.index).toBe(1)
  })

  it('a move reported finished twice, or late, is ignored', () => {
    const screen = new Screen()
    screen.flick(-60)
    const first = screen.settle().flight
    screen.advance(40)
    screen.flick(-60)
    expect(screen.pager.flightEnded(first)).toEqual([])
    screen.finish()
    expect(screen.pager.flightEnded(screen.settle().flight)).toEqual([])
    expect(screen.rests).toEqual([2])
  })
})

describe('feed pager: catching a page in flight', () => {
  it('a finger on a flying page freezes it where it is', () => {
    const screen = new Screen()
    screen.flick(-60)
    screen.advance(50)
    const where = screen.shift()
    expect(where).toBeLessThan(-NEAR_REST_PX)
    expect(where).toBeGreaterThan(-H)
    expect(screen.down()).toEqual([{ type: 'hold', shift: where }])
    expect(screen.pager.phase).toBe('dragging')
    expect(screen.pager.flying).toBe(false)
    screen.advance(300)
    expect(screen.shift()).toBe(where)
  })

  it('and follows it from there, with no dead zone', () => {
    const screen = new Screen()
    screen.flick(-60)
    screen.advance(50)
    const where = screen.shift()
    screen.down(400)
    screen.advance(16)
    expect(screen.move(397)).toEqual([{ type: 'drag', shift: where + 3 }])
  })

  it('held and let go, it settles on the nearest page', () => {
    for (const wait of [30, 60, 90, 130]) {
      const screen = new Screen()
      screen.flick(-60)
      screen.advance(wait)
      const where = screen.shift()
      if (Math.abs(where) <= NEAR_REST_PX) continue
      screen.down()
      screen.advance(200)
      screen.up()
      expect(screen.pager.index).toBe(where < -H / 2 ? 0 : 1)
      // A catch is never a tap on whatever was under the finger.
      expect(screen.pager.swallowClick(screen.t)).toBe(true)
      screen.finish()
      expect(screen.pager.phase).toBe('idle')
    }
  })

  it('a second flick on a flying page counts: two flicks, two dishes', () => {
    const screen = new Screen()
    screen.flick(-60)
    screen.advance(70)
    screen.flick(-60)
    expect(screen.pager.index).toBe(2)
    screen.finish()
    expect(screen.rests).toEqual([2])
  })

  it('twenty quick flicks move exactly twenty dishes, none swallowed', () => {
    for (const gap of [40, 90, 150, 260]) {
      const screen = new Screen(7)
      for (let i = 0; i < 20; i++) {
        screen.flick(-70, 60)
        screen.advance(gap)
      }
      expect(screen.pager.index).toBe(20)
      expect(screen.pager.dish).toBe(20 % 7)
      screen.finish()
      expect(screen.pager.phase).toBe('idle')
    }
  })

  it('a flick back on a flying page returns to the dish it left', () => {
    const screen = new Screen()
    screen.flick(-60)
    screen.advance(60)
    screen.flick(60)
    expect(screen.pager.index).toBe(0)
    screen.finish()
    expect(screen.rests).toEqual([0])
  })

  it('a page springing back, flicked the way it is going, turns that way', () => {
    const screen = new Screen(5, { index: 3 })
    screen.slow(-0.4 * H)
    expect(screen.pager.index).toBe(3)
    screen.advance(40)
    screen.flick(60)
    expect(screen.pager.index).toBe(2)
  })

  it('no move ever covers more than two screens', () => {
    const screen = new Screen(9)
    for (let i = 0; i < 12; i++) {
      screen.flick(i % 3 === 2 ? 80 : -80, 50)
      screen.advance(25 + (i % 4) * 30)
    }
    for (const effect of screen.log) {
      if (effect.type === 'settle') expect(Math.abs(effect.shift)).toBeLessThanOrEqual(2 * H)
    }
  })
})

describe('feed pager: touching a page that has almost landed', () => {
  /** A flick whose page is within NEAR_REST_PX of rest but still moving. */
  function almostLanded() {
    const screen = new Screen()
    screen.flick(-60)
    while (Math.abs(screen.shift()) > NEAR_REST_PX / 2) screen.advance(8)
    expect(screen.pager.flying).toBe(true)
    return screen
  }

  it('a tap is a tap: the move finishes and the click goes through', () => {
    const screen = almostLanded()
    expect(screen.down()).toEqual([])
    screen.advance(40)
    expect(screen.up()).toEqual([])
    expect(screen.pager.swallowClick(screen.t)).toBe(false)
    screen.finish()
    expect(screen.rests).toEqual([1])
  })

  it('a sideways swipe goes to the photos and the move finishes on its own', () => {
    const screen = almostLanded()
    screen.down(400, 200)
    screen.advance(8)
    expect(screen.move(401, 240)).toEqual([])
    expect(screen.pager.phase).toBe('foreign')
    screen.finish()
    expect(screen.rests).toEqual([1])
    screen.up()
    expect(screen.pager.phase).toBe('idle')
  })

  it('a vertical drag takes the page from where it is', () => {
    const screen = almostLanded()
    screen.down(400)
    screen.advance(8)
    const effects = screen.move(400 - AXIS_LOCK_PX - 2)
    expect(effects[0].type).toBe('hold')
    expect(effects[1].type).toBe('drag')
    expect(screen.pager.phase).toBe('dragging')
    screen.advance(8)
    screen.move(300)
    screen.advance(8)
    screen.move(200)
    screen.up()
    expect(screen.pager.index).toBe(2)
  })
})

describe('feed pager: the endless loop', () => {
  it('goes round forwards and backwards without an end', () => {
    const screen = new Screen(3)
    const seen: number[] = []
    for (let i = 0; i < 7; i++) {
      screen.flick(-60)
      screen.finish()
      seen.push(screen.pager.dish)
    }
    expect(seen).toEqual([1, 2, 0, 1, 2, 0, 1])
    for (let i = 0; i < 9; i++) {
      screen.flick(60)
      screen.finish()
    }
    expect(screen.pager.index).toBe(-2)
    expect(screen.pager.dish).toBe(1)
  })

  it('two dishes alternate', () => {
    const screen = new Screen(2)
    const seen: number[] = []
    for (let i = 0; i < 4; i++) {
      screen.flick(-60)
      screen.finish()
      seen.push(screen.pager.dish)
    }
    expect(seen).toEqual([1, 0, 1, 0])
  })

  it('opens on the dish it was given', () => {
    const screen = new Screen(5, { index: 3 })
    expect(screen.pager.dish).toBe(3)
    expect(screen.pager.phase).toBe('idle')
  })

  it('keeps its place when the list changes size', () => {
    const screen = new Screen(5, { index: 7 })
    expect(screen.pager.dish).toBe(2)
    screen.pager.setCount(4)
    expect(screen.pager.dish).toBe(3)
    screen.pager.setCount(0)
    expect(screen.pager.dish).toBe(0)
  })
})

describe('feed pager: a single dish', () => {
  it('stretches a little under the finger and springs back, whatever the flick', () => {
    const screen = new Screen(1)
    screen.drag(-300, 60, 5)
    const stretch = screen.shift()
    expect(stretch).toBeGreaterThan(0)
    expect(stretch).toBeLessThan(300 - AXIS_LOCK_PX)
    screen.up()
    expect(screen.settle()).toMatchObject({ index: 0, step: 0 })
    screen.finish()
    expect(screen.rests).toEqual([0])
    expect(screen.pager.dish).toBe(0)
  })

  it('keys and the wheel go nowhere', () => {
    const screen = new Screen(1)
    expect(screen.pager.step(1)).toEqual([])
    expect(screen.pager.wheel(400, screen.t)).toEqual([])
    expect(screen.pager.index).toBe(0)
  })
})

describe('feed pager: screen and settings', () => {
  it('uses the screen\'s height of the moment (rotation, browser bars)', () => {
    const screen = new Screen()
    screen.pager.resize(400)
    screen.slow(-250)
    expect(screen.pager.index).toBe(1)
    expect(screen.settle().shift).toBeCloseTo(250 - FIRST_MOVE * 250 - 400)
  })

  it('does nothing harmful before the screen has a height', () => {
    const screen = new Screen()
    screen.pager.resize(0)
    screen.flick(-60)
    expect(screen.pager.index).toBe(0)
    expect(screen.pager.step(1)).toEqual([])
    for (const effect of screen.log) {
      if (effect.type === 'drag' || effect.type === 'settle') expect(Number.isFinite(effect.shift)).toBe(true)
    }
  })

  it('without motion the page is simply there, and rests at once', () => {
    const screen = new Screen(5, { reducedMotion: true })
    const effects = screen.flick(-60)
    expect(effects.map(effect => effect.type)).toEqual(['settle', 'rest'])
    expect(screen.settle().settle.duration).toBe(0)
    expect(screen.pager.phase).toBe('idle')
    expect(screen.rests).toEqual([1])
  })

  it('hands browsers without linear() a cubic-bezier', () => {
    const screen = new Screen(5, { linearEasing: false })
    screen.pager.pointerDown({ id: 1, x: 0, y: 400, t: 0 })
    screen.pager.pointerMove({ id: 1, x: 0, y: 380, t: 16 })
    screen.pager.pointerMove({ id: 1, x: 0, y: 340, t: 32 })
    const [effect] = screen.pager.pointerUp({ id: 1, t: 34 })
    expect(effect.type === 'settle' && effect.settle.easing).toMatch(/^cubic-bezier\(/)
  })
})

describe('feed pager: keys and the wheel', () => {
  it('a key turns one page from rest', () => {
    const screen = new Screen()
    screen.apply(screen.pager.step(1, screen.shift))
    expect(screen.settle()).toMatchObject({ index: 1, step: 1, shift: -H })
    screen.finish()
    screen.apply(screen.pager.step(-1, screen.shift))
    expect(screen.settle()).toMatchObject({ index: 0, step: -1, shift: H })
  })

  it('a second key press on a flying page counts, a third waits for the page to catch up', () => {
    const screen = new Screen()
    screen.apply(screen.pager.step(1, screen.shift))
    screen.advance(20)
    screen.apply(screen.pager.step(1, screen.shift))
    expect(screen.pager.index).toBe(2)
    expect(Math.abs(screen.settle().shift)).toBeLessThanOrEqual(2 * H)
    expect(screen.apply(screen.pager.step(1, screen.shift))).toEqual([])
    expect(screen.pager.index).toBe(2)
    screen.finish()
    expect(screen.rests).toEqual([2])
  })

  it('a key does nothing while a finger is dragging', () => {
    const screen = new Screen()
    screen.drag(-100)
    expect(screen.pager.step(1, screen.shift)).toEqual([])
    expect(screen.pager.index).toBe(0)
  })

  it('one wheel gesture turns one page, however long its momentum runs', () => {
    const screen = new Screen()
    let turned = 0
    for (let i = 0; i < 60; i++) {
      turned += screen.apply(screen.pager.wheel(30, screen.t, screen.shift)).filter(effect => effect.type === 'settle').length
      screen.advance(16)
    }
    expect(turned).toBe(1)
    expect(screen.pager.index).toBe(1)
  })

  it('the next wheel gesture, after a pause, turns the next page (either way)', () => {
    const screen = new Screen()
    screen.apply(screen.pager.wheel(WHEEL_STEP_PX, screen.t, screen.shift))
    screen.advance(WHEEL_QUIET_MS + MAX_SETTLE_MS)
    screen.apply(screen.pager.wheel(WHEEL_STEP_PX, screen.t, screen.shift))
    expect(screen.pager.index).toBe(2)
    screen.advance(WHEEL_QUIET_MS + MAX_SETTLE_MS)
    screen.apply(screen.pager.wheel(-WHEEL_STEP_PX, screen.t, screen.shift))
    expect(screen.pager.index).toBe(1)
  })

  it('a nudge of the wheel is not a page, and nudges far apart do not add up', () => {
    const screen = new Screen()
    for (let i = 0; i < 5; i++) {
      expect(screen.pager.wheel(WHEEL_STEP_PX - 1, screen.t)).toEqual([])
      screen.advance(WHEEL_QUIET_MS + 1)
    }
    expect(screen.pager.index).toBe(0)
  })
})

describe('feed pager: any storm of gestures', () => {
  /** A small seeded generator, so a failure can be replayed. */
  function random(seed: number) {
    let state = seed
    return () => {
      state = (state * 1664525 + 1013904223) % 4294967296
      return state / 4294967296
    }
  }

  it('keeps every promise: one page per gesture, bounded moves, and always comes to rest', () => {
    for (const seed of [1, 7, 42, 2026, 90210]) {
      const next = random(seed)
      const count = 2 + Math.floor(next() * 9)
      const screen = new Screen(count)
      for (let gesture = 0; gesture < 250; gesture++) {
        const before = screen.pager.index
        const kind = next()
        if (kind < 0.35) screen.flick((next() < 0.5 ? -1 : 1) * (20 + next() * 500), 30 + next() * 120)
        else if (kind < 0.55) screen.slow((next() - 0.5) * 2 * H)
        else if (kind < 0.65) { screen.down(); screen.advance(next() * 300); screen.up() }
        else if (kind < 0.75) { screen.down(400, 200); screen.advance(16); screen.move(400 + next() * 6, 200 + 40 + next() * 200); screen.advance(16); screen.up() }
        else if (kind < 0.85) { screen.drag((next() - 0.5) * 900, 80 + next() * 300); screen.apply(screen.pager.pointerCancel({ id: 1, t: screen.t })) }
        else if (kind < 0.93) screen.apply(screen.pager.step(next() < 0.5 ? 1 : -1, screen.shift))
        else screen.apply(screen.pager.wheel((next() - 0.5) * 300, screen.t, screen.shift))
        expect(Math.abs(screen.pager.index - before)).toBeLessThanOrEqual(1)
        expect(['idle', 'settling']).toContain(screen.pager.phase)
        // Sometimes the next gesture lands on a page still in flight.
        screen.advance(next() < 0.5 ? next() * 200 : MAX_SETTLE_MS + 100)
      }
      screen.finish()
      expect(screen.pager.phase).toBe('idle')
      expect(screen.shift()).toBe(0)
      expect(screen.pager.dish).toBeGreaterThanOrEqual(0)
      expect(screen.pager.dish).toBeLessThan(count)
      expect(screen.rests[screen.rests.length - 1]).toBe(screen.pager.index)
      for (const effect of screen.log) {
        if (effect.type === 'rest') continue
        expect(Number.isFinite(effect.shift)).toBe(true)
        if (effect.type === 'settle') {
          expect(Math.abs(effect.shift)).toBeLessThanOrEqual(2 * H)
          expect(effect.settle.duration).toBeLessThanOrEqual(MAX_SETTLE_MS)
          if (effect.settle.duration > 0) for (const point of stops(effect.settle.easing)) expect(Number.isFinite(point)).toBe(true)
        } else {
          expect(Math.abs(effect.shift)).toBeLessThanOrEqual(2 * H)
        }
      }
    }
  })
})
