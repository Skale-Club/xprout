/**
 * The visual feed's vertical pager (MenuFeed.tsx): one dish per screen, moved
 * the way Instagram Reels moves, which is the way a native paging scroll view
 * moves. The browser's scroll snapping is not used: its physics differ between
 * phones and cannot be tuned, so every decision is made here.
 *
 * The rules (owner, 2026-12-08: "identical to Instagram"):
 * - The page follows the finger 1:1, from the first pixel after the axis is
 *   settled (no jump when the drag starts).
 * - On release: a flick turns the page in its direction, however short; a slow
 *   drag turns it only past half the screen; anything else springs back.
 *   Dragging one way and flicking back returns to the same dish.
 * - One page per gesture, never two.
 * - The move ends on a spring that starts at the finger's speed, so the hand
 *   and the animation are one motion.
 * - A finger on a page in flight catches it where it is. A flick on a page in
 *   flight counts: quick flicks move one dish each, none is swallowed.
 * - Endless: positions are unbounded integers and the dish is the position
 *   modulo the dish count, so there is no end and no jump back.
 * - A single dish has nowhere to go: it stretches a little and springs back.
 *
 * Pure: no DOM. The component feeds pointer, wheel and key events in and
 * applies the effects that come out. Tested in tests/unit/menu/feed-pager.test.ts.
 */

import { lockAxis, loops } from './feed-gestures'

/** A release at or above this speed (px/ms) is a flick. */
export const FLING_VELOCITY = 0.3
/** Without a flick the page turns once dragged past this share of the screen. */
export const TURN_RATIO = 0.5
/** The finger's speed is measured over the last moments before it lifts. */
export const VELOCITY_WINDOW_MS = 100
/** A finger that rested this long before lifting has no speed. */
export const VELOCITY_STALE_MS = 60
/** Spring stiffness as angular frequency (rad/ms), critically damped: no bounce. */
export const SPRING_OMEGA = 0.02
/** The move is over once this close (px) to the page. */
export const REST_PX = 0.5
export const MAX_SETTLE_MS = 700
/** A page this close (px) to rest is treated as resting: a tap on it is a tap. */
export const NEAR_REST_PX = 24
/** Resistance of the stretch on a single dish (the iOS rubber band constant). */
export const RUBBER_FACTOR = 0.55
/** Wheel travel (px) that turns one page. */
export const WHEEL_STEP_PX = 40
/** A wheel gesture is over after this long without wheel events. */
export const WHEEL_QUIET_MS = 150
/** After a drag, the click the browser may still send is ignored for this long. */
export const CLICK_GUARD_MS = 400

export type PageStep = -1 | 0 | 1

export interface VelocitySample { t: number; y: number }

/**
 * The finger's speed along y when it lifts (px/ms, positive = moving down),
 * measured over the last VELOCITY_WINDOW_MS. Zero when it rested first.
 */
export function releaseVelocity(samples: readonly VelocitySample[], now: number): number {
  const last = samples[samples.length - 1]
  if (!last || now - last.t > VELOCITY_STALE_MS) return 0
  let first = last
  for (let i = samples.length - 1; i >= 0; i--) {
    if (last.t - samples[i].t > VELOCITY_WINDOW_MS) break
    first = samples[i]
  }
  const elapsed = last.t - first.t
  return elapsed > 0 ? (last.y - first.y) / elapsed : 0
}

/**
 * The page to turn to when the finger lifts.
 * `shift`: how far the page has moved from rest (px, positive = towards the next dish).
 * `velocity`: px/ms, positive = towards the next dish.
 * `caught`: the direction the page was flying in when the finger caught it (0: it was at rest).
 */
export function decideStep(shift: number, velocity: number, height: number, caught: PageStep, canPage: boolean): PageStep {
  if (!canPage || height <= 0) return 0
  if (Math.abs(velocity) >= FLING_VELOCITY) {
    const direction: PageStep = velocity > 0 ? 1 : -1
    // Flicked the way the page was dragged: turn it.
    if (shift * direction >= 0) return direction
    // Flicked a page in flight further the way it was going: one more page.
    if (caught === direction) return direction
    // Dragged one way, flicked back: stay.
    return 0
  }
  if (shift > height * TURN_RATIO) return 1
  if (shift < -height * TURN_RATIO) return -1
  return 0
}

/** How far a drag of `distance` px stretches when there is nowhere to go (never past `dimension`). */
export function rubberBand(distance: number, dimension: number): number {
  if (dimension <= 0) return 0
  const travel = Math.abs(distance)
  return Math.sign(distance) * (1 - 1 / ((travel * RUBBER_FACTOR) / dimension + 1)) * dimension
}

/**
 * A critically damped spring: the distance (px) still to go after `elapsed` ms,
 * having started `distance` px away at `velocity` px/ms towards the target.
 */
export function springRemaining(elapsed: number, distance: number, velocity: number): number {
  return (distance + (SPRING_OMEGA * distance - velocity) * elapsed) * Math.exp(-SPRING_OMEGA * elapsed)
}

export interface Settle {
  /** ms; 0 = no animation. */
  duration: number
  /** A CSS easing for a transition of `duration` ms. */
  easing: string
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

/**
 * The closing move: a CSS transition (it runs off the main thread) whose curve
 * is the spring above sampled into `linear()`, so it starts at the finger's
 * speed. Browsers without `linear()` get the nearest cubic-bezier.
 * `velocity` is px/ms towards the target (negative = still moving away).
 */
export function planSettle(distance: number, velocity: number, options: { linearEasing?: boolean; reducedMotion?: boolean } = {}): Settle {
  const travel = Math.abs(distance)
  if (options.reducedMotion || travel < REST_PX) return { duration: 0, easing: 'linear' }
  // Never faster than the spring can absorb: the page does not overshoot.
  const speed = clamp(velocity, -SPRING_OMEGA * travel, SPRING_OMEGA * travel)
  let duration = MAX_SETTLE_MS
  for (let t = 16; t <= MAX_SETTLE_MS; t += 8) {
    if (Math.abs(springRemaining(t, travel, speed)) <= REST_PX) { duration = t; break }
  }
  if (options.linearEasing === false) {
    const slope = (speed * duration) / travel
    return { duration, easing: `cubic-bezier(0.12, ${round(clamp(slope * 0.12, 0, 1))}, 0.25, 1)` }
  }
  const steps = clamp(Math.round(duration / 12), 2, 40)
  const stops: number[] = []
  for (let i = 0; i <= steps; i++) {
    stops.push(i === steps ? 1 : round(1 - springRemaining((i / steps) * duration, travel, speed) / travel))
  }
  return { duration, easing: `linear(${stops.join(', ')})` }
}

function round(value: number): number {
  return Math.round(value * 10000) / 10000
}

/** The page a key turns to: arrows and Page keys, like any pager. */
export function keyStep(key: string): PageStep {
  if (key === 'ArrowDown' || key === 'PageDown') return 1
  if (key === 'ArrowUp' || key === 'PageUp') return -1
  return 0
}

export interface PagerPoint {
  id: number
  x: number
  y: number
  /** ms, any monotonic clock. */
  t: number
  /** False for a second finger: only the first one moves the feed. */
  primary?: boolean
}

export type PagerEffect =
  /** A finger caught the page in flight: freeze it `shift` px from rest. */
  | { type: 'hold'; shift: number }
  /** Follow the finger: the page is `shift` px from rest (positive = towards the next dish). */
  | { type: 'drag'; shift: number }
  /**
   * The finger lifted (or a key, or the wheel): animate to rest on `index`,
   * starting `shift` px away from it. `flight` identifies this move to `flightEnded`.
   */
  | { type: 'settle'; index: number; step: PageStep; shift: number; flight: number; settle: Settle }
  /** The move is over and the feed rests on `index`. */
  | { type: 'rest'; index: number }

export interface PagerOptions {
  /** The position to start on. */
  index?: number
  /** How many dishes there are. */
  count: number
  /** The screen's height (px). */
  height?: number
  linearEasing?: boolean
  reducedMotion?: boolean
}

type Gesture = 'none' | 'pressed' | 'dragging' | 'foreign'

/**
 * The pager's state. `index` is the position the feed rests on or is flying
 * to: it changes the moment the finger lifts, so the next gesture always
 * starts from where the feed is going.
 */
export class FeedPager {
  index: number
  count: number
  height: number
  linearEasing: boolean
  reducedMotion: boolean

  private gesture: Gesture = 'none'
  private pointerId = -1
  private startX = 0
  private startY = 0
  /** The finger's y when the drag started moving the page. */
  private originY = 0
  /** Where the page was (px from rest) when the drag started moving it. */
  private grab = 0
  private shift = 0
  private caught: PageStep = 0
  private samples: VelocitySample[] = []
  private flight: { id: number; direction: 1 | -1 } | null = null
  private flights = 0
  private clickGuardUntil = -Infinity
  private wheelTravel = 0
  private wheelAt = -Infinity
  private wheelSpent = false

  constructor(options: PagerOptions) {
    this.index = options.index ?? 0
    this.count = options.count
    this.height = options.height ?? 0
    this.linearEasing = options.linearEasing ?? true
    this.reducedMotion = options.reducedMotion ?? false
  }

  /** The dish (0…count-1) at the position the feed rests on or is flying to. */
  get dish(): number {
    if (this.count <= 0) return 0
    return ((this.index % this.count) + this.count) % this.count
  }

  get canPage(): boolean {
    return loops(this.count)
  }

  /** What the pager is doing, for the component and the tests. */
  get phase(): 'idle' | 'pressed' | 'dragging' | 'foreign' | 'settling' {
    if (this.gesture !== 'none') return this.gesture
    return this.flight ? 'settling' : 'idle'
  }

  /** Whether a page is still moving on its own. */
  get flying(): boolean {
    return this.flight !== null
  }

  /**
   * A finger (or the mouse button) went down. `readShift` gives where the page
   * is right now (px from rest on `index`); it is only called while a page is in flight.
   */
  pointerDown(point: PagerPoint, readShift: () => number = () => 0): PagerEffect[] {
    if (point.primary === false) return []
    // A new first finger while a gesture is open: its end was never seen. Close it.
    const effects = this.gesture === 'none' ? [] : this.release(point.t, true)
    this.pointerId = point.id
    this.startX = point.x
    this.startY = point.y
    this.originY = point.y
    this.samples = [{ t: point.t, y: point.y }]
    this.clickGuardUntil = -Infinity
    this.caught = 0
    this.grab = 0
    this.shift = 0
    this.gesture = 'pressed'
    if (this.flight) {
      const shift = readShift()
      // Close to rest the page counts as resting: a tap stays a tap and the move finishes.
      if (Math.abs(shift) > NEAR_REST_PX) effects.push(...this.catchFlight(shift))
    }
    return effects
  }

  pointerMove(point: PagerPoint, readShift: () => number = () => 0): PagerEffect[] {
    if (point.id !== this.pointerId || this.gesture === 'none' || this.gesture === 'foreign') return []
    const effects: PagerEffect[] = []
    if (this.gesture === 'pressed') {
      const axis = lockAxis(point.x - this.startX, point.y - this.startY, null)
      if (!axis) return []
      if (axis === 'horizontal') {
        // The photos of the dish: not this pager's gesture. A move in flight just finishes.
        this.gesture = 'foreign'
        return []
      }
      if (this.flight) effects.push(...this.catchFlight(readShift()))
      else this.gesture = 'dragging'
      // The drag starts here, so the page does not jump by the pixels spent settling the axis.
      this.originY = point.y
    }
    this.samples.push({ t: point.t, y: point.y })
    if (this.samples.length > 24) this.samples.shift()
    const raw = this.grab - (point.y - this.originY)
    this.shift = this.canPage
      ? clamp(raw, Math.min(-this.height, this.grab), Math.max(this.height, this.grab))
      : rubberBand(raw, this.height)
    effects.push({ type: 'drag', shift: this.shift })
    return effects
  }

  pointerUp(point: Pick<PagerPoint, 'id' | 't'>): PagerEffect[] {
    if (point.id !== this.pointerId || this.gesture === 'none') return []
    return this.release(point.t, false)
  }

  /** The browser took the gesture away (or it has to end now): settle on the nearest page. */
  pointerCancel(point: Pick<PagerPoint, 'id' | 't'>): PagerEffect[] {
    if (point.id !== this.pointerId || this.gesture === 'none') return []
    return this.release(point.t, true)
  }

  /** Whatever gesture is open ends now (the window lost focus, the app went to the background). */
  cancel(t: number): PagerEffect[] {
    return this.gesture === 'none' ? [] : this.release(t, true)
  }

  /** The move identified by `flight` finished on screen. */
  flightEnded(flight: number): PagerEffect[] {
    if (!this.flight || this.flight.id !== flight) return []
    this.flight = null
    return [{ type: 'rest', index: this.index }]
  }

  /**
   * One page by key or wheel. Counts while a page is in flight (`readShift`
   * says where that page is), but never further than two screens of travel.
   */
  step(direction: 1 | -1, readShift: () => number = () => 0): PagerEffect[] {
    if (!this.canPage || this.gesture === 'dragging' || this.height <= 0) return []
    const from = (this.flight ? readShift() : 0) - direction * this.height
    if (Math.abs(from) > 2 * this.height) return []
    this.index += direction
    return this.settleFrom(from, 0, direction)
  }

  /** A wheel or trackpad move: one page per gesture, however long its momentum runs. */
  wheel(deltaY: number, t: number, readShift: () => number = () => 0): PagerEffect[] {
    if (t - this.wheelAt > WHEEL_QUIET_MS) {
      this.wheelTravel = 0
      this.wheelSpent = false
    }
    this.wheelAt = t
    if (this.wheelSpent) return []
    this.wheelTravel += deltaY
    if (Math.abs(this.wheelTravel) < WHEEL_STEP_PX) return []
    const direction = this.wheelTravel > 0 ? 1 : -1
    this.wheelTravel = 0
    this.wheelSpent = true
    return this.step(direction, readShift)
  }

  /** Whether a click arriving now is the tail of a drag and must be ignored. Answers once. */
  swallowClick(now: number): boolean {
    const swallow = now <= this.clickGuardUntil
    this.clickGuardUntil = -Infinity
    return swallow
  }

  resize(height: number) {
    this.height = height
  }

  setCount(count: number) {
    this.count = count
  }

  setReducedMotion(reducedMotion: boolean) {
    this.reducedMotion = reducedMotion
  }

  private catchFlight(shift: number): PagerEffect[] {
    this.caught = this.flight?.direction ?? 0
    this.flight = null
    this.grab = shift
    this.shift = shift
    this.gesture = 'dragging'
    return [{ type: 'hold', shift }]
  }

  private release(t: number, cancelled: boolean): PagerEffect[] {
    const gesture = this.gesture
    this.gesture = 'none'
    this.pointerId = -1
    if (gesture === 'pressed') return []
    this.clickGuardUntil = t + CLICK_GUARD_MS
    if (gesture === 'foreign') return []
    // Screen y grows downwards and the next dish comes from below: a finger moving up is a positive speed.
    const velocity = cancelled ? 0 : -releaseVelocity(this.samples, t)
    const step = decideStep(this.shift, velocity, this.height, this.caught, this.canPage)
    this.index += step
    return this.settleFrom(this.shift - step * this.height, velocity, step)
  }

  /** Animate to rest on `index` from `from` px away, moving at `velocity` px/ms (positive = towards the next dish). */
  private settleFrom(from: number, velocity: number, step: PageStep): PagerEffect[] {
    const settle = planSettle(Math.abs(from), from > 0 ? -velocity : velocity, { linearEasing: this.linearEasing, reducedMotion: this.reducedMotion })
    const flight = ++this.flights
    const effect: PagerEffect = { type: 'settle', index: this.index, step, shift: from, flight, settle }
    if (settle.duration === 0) {
      this.flight = null
      return [effect, { type: 'rest', index: this.index }]
    }
    this.flight = { id: flight, direction: from < 0 ? 1 : -1 }
    return [effect]
  }
}
