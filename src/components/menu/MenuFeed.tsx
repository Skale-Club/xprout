'use client'

import DishPhoto from './DishPhoto'
import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Eye, Minus, Play, Plus, ShoppingBag, X } from 'lucide-react'
import { fill, formatMoney, getMenuCopy } from './menu-i18n'
import { dishFeature } from '@/lib/menu/dish-tags'
import DishFeaturePill from './DishFeaturePill'
import { ctaStyle, ui } from './menu-ui'
import type { Product, ProductMedia, PublicProductArModel } from '@/types/database'
import ArButton, { type ArCart, type ArSequenceItem } from '@/components/ar/ArButton'
import FeedDescription from './FeedDescription'
import FeedSizeSheet from './FeedSizeSheet'
import type { FeedSize } from './feed-sizes'
import type { DishDetail } from '@/lib/public-dish-details'
import { getFeedSlideDuration, getProductImages, getFeedSlides, isFeedPortrait } from './menu-utils'
import { prefetchImage } from '@/lib/media/prefetch-image'
import { dishAt, dragOffset, lockAxis, loops, resolveSwipe, type SwipeAxis } from './feed-gestures'
import { FeedPager, keyStep, type PagerEffect } from './feed-pager'
import DishHeading from './DishHeading'
import { computePrimaryForeground, readableTextColor } from '@/lib/color-utils'

function feedImageSrc(url: string) {
  if (!url.includes('/brands/celes-confections/')) return url
  return `${url}${url.includes('?') ? '&' : '?'}v=20261029`
}

interface FeedProps {
  products: Product[]
  productMediaByProductId: Record<string, ProductMedia[]>
  currency: string
  /** The guest's language, for every label and the price format. */
  lang: string
  primaryColor: string
  accentColor: string
  autoplayVideos: boolean
  directOrdersEnabled: boolean
  cartCount: number
  /** The order as the AR camera's order sheet shows it. */
  arOrder?: ArCart['summary']
  /** The menu's 3D dishes, to walk through inside the camera. */
  arSequence?: ArSequenceItem[]
  /** Adds one of a dish without options from the AR camera (no upsell, the camera stays open). */
  onAddFromAr?: (product: Product) => void
  exitLabel: string
  hasCustomization: (productId: string) => boolean
  /** Sizes to pick from before adding; [] when the dish has none to pick on the feed. */
  sizesFor: (product: Product) => FeedSize[]
  /** Ingredient and allergen notes shown when the description is expanded. */
  detailsFor: (product: Product) => DishDetail[]
  /** Photos shown after the dish's own (e.g. the whole cake). */
  extraImagesFor: (product: Product) => string[]
  quantityFor: (productId: string) => number
  onExit: () => void
  onOpenCart: () => void
  onOpen: (product: Product) => void
  onAdd: (product: Product, size?: FeedSize) => void
  onIncrement: (product: Product) => void
  onDecrement: (product: Product) => void
  onMediaEvent: (event: 'media_started' | 'media_completed' | 'media_swiped', product: Product, mediaType: 'image' | 'video', mediaIndex: number) => void
  /** Dish to open on (restored after a reload). */
  initialIndex?: number
  /** Reports the dish on screen, so the page can restore it. */
  onIndexChange?: (index: number) => void
  /** The price as shown on the dish ("From $15.00" for a dish with sizes); defaults to its own price. */
  priceLabel?: (product: Product) => string
  /** The dish's 3D model: a round cube button opens it on the guest's table (phones with an AR camera only). */
  arModelFor?: (product: Product) => PublicProductArModel | null
  onArOpened?: (product: Product) => void
  onArLaunched?: (product: Product) => void
  /**
   * Registers a dish card with the page's impression tracker; returns how to
   * unregister it. Cards exist only around the dish on screen, so the page
   * cannot find them once.
   */
  observeCard?: (element: Element) => (() => void) | void
}

const EMPTY_MEDIA: ProductMedia[] = []
/** Dishes kept mounted on each side of the one on screen: their photos are decoded before they are needed. */
const WINDOW = 2
/** The page hears about the dish on screen only once the guest has stopped on it this long (ms). */
const REPORT_IDLE_MS = 300

/**
 * The visual feed (phones): one dish per screen, moved like Instagram Reels.
 *
 * How it moves (owner, 2026-12-08: "identical to Instagram"; rules and physics
 * in feed-pager.ts):
 * - Vertical: a pager driven by the finger, not browser scroll snapping. The
 *   track follows the finger 1:1 and settles on a spring that starts at the
 *   finger's speed; a page in flight can be caught, and quick flicks move one
 *   dish each. The closing move is a CSS transition, so it runs off the main
 *   thread; while the finger is down nothing re-renders.
 * - Only the dish on screen and two on each side exist. Each sits at its own
 *   unbounded position, so the feed is endless without copies or jumps, and a
 *   neighbour is always painted before it comes into view.
 * - The dish on screen is the pager's, known the moment the finger lifts: its
 *   video starts then, the one left behind stops.
 * - The page is told the dish on screen only once the guest rests on it, so
 *   browsing never re-renders the menu underneath.
 * - Horizontal: a photo carousel per dish (feed-gestures.ts); the two axes
 *   never mix, and a tap is only a tap when nothing moved.
 * - Each card keeps its own state, so a photo change re-renders one card.
 */
export default function MenuFeed({
  products,
  productMediaByProductId,
  currency,
  lang,
  primaryColor,
  accentColor,
  autoplayVideos,
  directOrdersEnabled,
  cartCount,
  arOrder,
  arSequence,
  onAddFromAr,
  exitLabel,
  hasCustomization,
  sizesFor,
  detailsFor,
  extraImagesFor,
  quantityFor,
  onExit,
  onOpenCart,
  onOpen,
  onAdd,
  onIncrement,
  onDecrement,
  onMediaEvent,
  initialIndex = 0,
  onIndexChange,
  priceLabel,
  arModelFor,
  onArOpened,
  onArLaunched,
  observeCard,
}: FeedProps) {
  const copy = getMenuCopy(lang)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const trackRef = useRef<HTMLDivElement | null>(null)
  const count = products.length
  // The first card shown: the restored dish. Fixed for this mount.
  const [startAt] = useState(() => Math.max(0, Math.min(count - 1, Math.trunc(initialIndex) || 0)))
  // The position on screen (or being flown to). Only ever changes when a gesture ends.
  const [center, setCenter] = useState(startAt)
  const pagerRef = useRef<FeedPager | null>(null)
  const onIndexChangeRef = useRef(onIndexChange)
  useEffect(() => { onIndexChangeRef.current = onIndexChange })
  const [sizePick, setSizePick] = useState<{ product: Product; sizes: FeedSize[] } | null>(null)
  const pickSize = useCallback((product: Product, sizes: FeedSize[]) => setSizePick({ product, sizes }), [])

  useEffect(() => {
    pagerRef.current?.setCount(count)
  }, [count])

  // The pager: pointer, wheel and key events in, track moves out. Nothing here re-renders while the finger is down.
  useEffect(() => {
    const viewport = viewportRef.current
    const track = trackRef.current
    if (!viewport || !track) return
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const pager = new FeedPager({
      index: startAt,
      count,
      height: viewport.clientHeight,
      linearEasing: typeof CSS !== 'undefined' && CSS.supports('transition-timing-function', 'linear(0, 1)'),
      reducedMotion: motion.matches,
    })
    pagerRef.current = pager
    // Read by the end-to-end tests (tests/e2e/flows/guest-feed.spec.ts): which dish is showing, and whether it is at rest.
    viewport.dataset.feedState = 'idle'
    viewport.dataset.feedDish = String(pager.dish)

    let flightTimer = 0
    let reportTimer = 0
    let flight = 0
    let reportedDish = pager.dish

    // Where the track is right now, in px from rest on the pager's position (read from the compositor's result).
    const readShift = () => -new DOMMatrixReadOnly(getComputedStyle(track).transform).m42 - pager.index * viewport.clientHeight
    const report = () => {
      window.clearTimeout(reportTimer)
      if (pager.dish === reportedDish) return
      reportedDish = pager.dish
      onIndexChangeRef.current?.(reportedDish)
    }
    const reportWhenResting = () => {
      window.clearTimeout(reportTimer)
      if (pager.phase === 'idle') reportTimer = window.setTimeout(report, REPORT_IDLE_MS)
    }
    const apply = (effects: PagerEffect[]) => {
      for (const effect of effects) {
        if (effect.type === 'hold' || effect.type === 'drag') {
          track.style.transition = 'none'
          track.style.transform = `translate3d(0, calc(${-pager.index * 100}% - ${effect.shift}px), 0)`
        } else if (effect.type === 'settle') {
          window.clearTimeout(flightTimer)
          window.clearTimeout(reportTimer)
          flight = effect.flight
          viewport.dataset.feedState = 'moving'
          // Make the browser take in the finger's last position first, so the move starts exactly there
          // and not from the frame before it.
          void getComputedStyle(track).transform
          if (effect.settle.duration > 0) {
            track.style.transition = `transform ${effect.settle.duration}ms ${effect.settle.easing}`
            // `transitionend` normally closes the move; the timer covers a browser that drops it.
            flightTimer = window.setTimeout(() => apply(pager.flightEnded(effect.flight)), effect.settle.duration + 80)
          } else {
            track.style.transition = 'none'
          }
          track.style.transform = `translate3d(0, ${-effect.index * 100}%, 0)`
          // The window of mounted dishes follows without delaying the move that just started.
          if (effect.step !== 0) startTransition(() => setCenter(effect.index))
        } else {
          window.clearTimeout(flightTimer)
          viewport.dataset.feedState = 'idle'
          viewport.dataset.feedDish = String(pager.dish)
          setCenter(effect.index)
          reportWhenResting()
        }
      }
    }
    const point = (event: PointerEvent) => ({ id: event.pointerId, x: event.clientX, y: event.clientY, t: event.timeStamp, primary: event.isPrimary })
    // The expanded description scrolls on its own: gestures inside it are not the pager's.
    const ownScroll = (target: EventTarget | null) => target instanceof Element && target.closest('[data-feed-scroll]') !== null

    const onPointerDown = (event: PointerEvent) => {
      if ((event.pointerType === 'mouse' && event.button !== 0) || ownScroll(event.target)) return
      window.clearTimeout(reportTimer)
      const effects = pager.pointerDown(point(event), readShift)
      // A page caught in flight: this touch belongs to the pager alone (no photo swipe, no tap).
      if (pager.phase === 'dragging') {
        event.stopPropagation()
        try { viewport.setPointerCapture(event.pointerId) } catch { /* the pointer is already gone */ }
      }
      apply(effects)
    }
    const onPointerMove = (event: PointerEvent) => {
      const effects = pager.pointerMove(point(event), readShift)
      if (effects.length === 0) return
      if (!viewport.hasPointerCapture(event.pointerId)) {
        try { viewport.setPointerCapture(event.pointerId) } catch { /* the pointer is already gone */ }
      }
      apply(effects)
    }
    const onPointerUp = (event: PointerEvent) => {
      apply(pager.pointerUp({ id: event.pointerId, t: event.timeStamp }))
      reportWhenResting()
    }
    const onPointerCancel = (event: PointerEvent) => {
      apply(pager.pointerCancel({ id: event.pointerId, t: event.timeStamp }))
      reportWhenResting()
    }
    // The click a browser sends after a drag is not a tap on whatever ended up under the finger.
    const onClick = (event: MouseEvent) => {
      if (!pager.swallowClick(event.timeStamp)) return
      event.preventDefault()
      event.stopPropagation()
    }
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || ownScroll(event.target)) return
      event.preventDefault()
      apply(pager.wheel(event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY, event.timeStamp, readShift))
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const step = keyStep(event.key)
      if (step === 0 || (event.target instanceof Element && event.target.closest('input, textarea, select, [data-feed-scroll]'))) return
      event.preventDefault()
      apply(pager.step(step, readShift))
      // The card that had the focus is leaving the screen: keep the keys on the feed.
      viewport.focus({ preventScroll: true })
    }
    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target === track && event.propertyName === 'transform') apply(pager.flightEnded(flight))
    }
    const onInterrupted = () => {
      apply(pager.cancel(performance.now()))
      reportWhenResting()
    }
    const onMotionChange = () => pager.setReducedMotion(motion.matches)
    const resize = new ResizeObserver(() => pager.resize(viewport.clientHeight))

    viewport.dataset.feedState = 'idle'
    viewport.dataset.feedDish = String(pager.dish)
    viewport.addEventListener('pointerdown', onPointerDown)
    viewport.addEventListener('pointermove', onPointerMove)
    viewport.addEventListener('pointerup', onPointerUp)
    viewport.addEventListener('pointercancel', onPointerCancel)
    viewport.addEventListener('click', onClick, true)
    viewport.addEventListener('wheel', onWheel, { passive: false })
    viewport.addEventListener('keydown', onKeyDown)
    track.addEventListener('transitionend', onTransitionEnd)
    window.addEventListener('blur', onInterrupted)
    motion.addEventListener('change', onMotionChange)
    resize.observe(viewport)
    return () => {
      window.clearTimeout(flightTimer)
      // Leaving the feed: the page still learns the dish the guest was on.
      report()
      viewport.removeEventListener('pointerdown', onPointerDown)
      viewport.removeEventListener('pointermove', onPointerMove)
      viewport.removeEventListener('pointerup', onPointerUp)
      viewport.removeEventListener('pointercancel', onPointerCancel)
      viewport.removeEventListener('click', onClick, true)
      viewport.removeEventListener('wheel', onWheel)
      viewport.removeEventListener('keydown', onKeyDown)
      track.removeEventListener('transitionend', onTransitionEnd)
      window.removeEventListener('blur', onInterrupted)
      motion.removeEventListener('change', onMotionChange)
      resize.disconnect()
      pagerRef.current = null
    }
    // Mount-only: the pager lives as long as the feed; `count` is kept current above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Dishes just outside the mounted window are already downloading.
  useEffect(() => {
    if (count <= WINDOW * 2 + 1) return
    for (const step of [WINDOW + 1, WINDOW + 2]) {
      const next = products[dishAt(center + step, count)]
      const slide = next && getFeedSlides(next, productMediaByProductId[next.id] ?? EMPTY_MEDIA, extraImagesFor(next)).find(item => item.type === 'image')
      if (slide) prefetchImage(feedImageSrc(slide.url))
    }
  }, [center, count, products, productMediaByProductId, extraImagesFor])

  const offsets = loops(count) ? [-2, -1, 0, 1, 2] : [0]

  return (
    <section className="fixed inset-0 z-40 touch-none select-none bg-zinc-950 text-white [-webkit-touch-callout:none] md:hidden" aria-label="Visual menu feed">
      <div className="pointer-events-none absolute inset-x-0 top-0 z-30 flex items-center justify-between px-4 pb-4 pt-[max(1rem,env(safe-area-inset-top))]">
        {/* Leave the feed: a plain X, the same in every app. */}
        <button
          type="button"
          onClick={onExit}
          aria-label={exitLabel}
          title={exitLabel}
          className="pointer-events-auto flex size-11 items-center justify-center rounded-full border border-white/15 bg-black/45 text-white shadow-xl backdrop-blur-xl transition active:scale-95"
        >
          <X className="size-5" />
        </button>

        {directOrdersEnabled && cartCount > 0 ? (
          <button
            type="button"
            onClick={onOpenCart}
            aria-label={fill(copy.openOrderCount, { count: cartCount })}
            className="pointer-events-auto relative flex size-11 items-center justify-center rounded-full border border-white/15 bg-black/45 text-white shadow-xl backdrop-blur-xl transition active:scale-95"
          >
            <ShoppingBag className="size-4" />
            <span className="absolute -right-1 -top-1 flex min-h-5 min-w-5 items-center justify-center rounded-full px-1 text-[9px] font-black" style={{ backgroundColor: accentColor, color: computePrimaryForeground(accentColor, '#09090b') }}>
              {cartCount}
            </span>
          </button>
        ) : null /* No dish-count chip: the card's "02 / 05" already says it, and the feed is endless. */}
      </div>

      <div
        ref={viewportRef}
        tabIndex={0}
        data-feed-viewport
        aria-label="Swipe vertically through dishes"
        className="absolute inset-0 overflow-hidden outline-none"
      >
        {/* Moved only by the pager (never by React after the first paint): one layer, one transform. */}
        <div ref={trackRef} className="absolute inset-0 will-change-transform" style={{ transform: `translate3d(0, ${-startAt * 100}%, 0)` }}>
          {offsets.map(offset => {
            const position = center + offset
            const index = dishAt(position, count)
            const product = products[index]
            if (!product) return null
            return (
              <div key={position} data-feed-position={position} className="absolute inset-0" style={{ transform: `translate3d(0, ${position * 100}%, 0)` }} inert={offset !== 0}>
                <FeedCard
                  product={product}
                  index={index}
                  count={count}
                  priority={position === startAt}
                  active={offset === 0}
                  near={Math.abs(offset) <= 1}
                  media={productMediaByProductId[product.id] ?? EMPTY_MEDIA}
                  quantity={quantityFor(product.id)}
                  autoplay={autoplayVideos}
                  copy={copy}
                  lang={lang}
                  currency={currency}
                  primaryColor={primaryColor}
                  accentColor={accentColor}
                  directOrdersEnabled={directOrdersEnabled}
                  cartCount={cartCount}
                  arOrder={arOrder}
                  arSequence={arSequence}
                  hasCustomization={hasCustomization}
                  sizesFor={sizesFor}
                  detailsFor={detailsFor}
                  extraImagesFor={extraImagesFor}
                  priceLabel={priceLabel}
                  arModelFor={arModelFor}
                  observeCard={observeCard}
                  onOpen={onOpen}
                  onAdd={onAdd}
                  onPickSize={pickSize}
                  onIncrement={onIncrement}
                  onDecrement={onDecrement}
                  onOpenCart={onOpenCart}
                  onAddFromAr={onAddFromAr}
                  onArOpened={onArOpened}
                  onArLaunched={onArLaunched}
                  onMediaEvent={onMediaEvent}
                />
              </div>
            )
          })}
        </div>
      </div>

      {sizePick ? (
        <FeedSizeSheet
          productName={sizePick.product.name}
          sizes={sizePick.sizes}
          currency={currency}
          lang={lang}
          primaryColor={primaryColor}
          priceColor={readableTextColor(accentColor)}
          onClose={() => setSizePick(null)}
          onConfirm={size => {
            onAdd(sizePick.product, size)
            setSizePick(null)
          }}
        />
      ) : null}
    </section>
  )
}

/**
 * One dish, one screen: its own photo state, so a photo change re-renders only
 * this card. Memoized: turning a page re-renders the card that became the one
 * on screen and the one that stopped being it, not the others.
 */
const FeedCard = memo(function FeedCard({
  product, index, count, priority, active, near, media, autoplay, copy, lang, currency,
  primaryColor, accentColor, directOrdersEnabled, cartCount, arOrder, arSequence, quantity,
  hasCustomization, sizesFor, detailsFor, extraImagesFor, priceLabel, arModelFor, observeCard,
  onOpen, onAdd, onPickSize, onIncrement, onDecrement, onOpenCart,
  onAddFromAr, onArOpened, onArLaunched, onMediaEvent,
}: {
  product: Product
  index: number
  count: number
  /** The dish the feed opened on: its photo loads first. */
  priority: boolean
  /** The dish on screen: its video plays and its photos advance. */
  active: boolean
  /** On screen or next to it: heavier parts (video, the 3D button) exist only here. */
  near: boolean
  media: ProductMedia[]
  autoplay: boolean
  copy: ReturnType<typeof getMenuCopy>
  lang: string
  currency: string
  primaryColor: string
  accentColor: string
  directOrdersEnabled: boolean
  cartCount: number
  arOrder?: ArCart['summary']
  arSequence?: ArSequenceItem[]
  quantity: number
  hasCustomization: FeedProps['hasCustomization']
  sizesFor: FeedProps['sizesFor']
  detailsFor: FeedProps['detailsFor']
  extraImagesFor: FeedProps['extraImagesFor']
  priceLabel: FeedProps['priceLabel']
  arModelFor: FeedProps['arModelFor']
  observeCard: FeedProps['observeCard']
  onOpen: (product: Product) => void
  onAdd: (product: Product, size?: FeedSize) => void
  onPickSize: (product: Product, sizes: FeedSize[]) => void
  onIncrement: (product: Product) => void
  onDecrement: (product: Product) => void
  onOpenCart: () => void
  onAddFromAr?: (product: Product) => void
  onArOpened?: (product: Product) => void
  onArLaunched?: (product: Product) => void
  onMediaEvent: FeedProps['onMediaEvent']
}) {
  const [slides, setSlides] = useState({ index: 0, count: 0 })
  const reportSlides = useCallback((slideIndex: number, slideCount: number) => {
    setSlides(prev => (prev.index === slideIndex && prev.count === slideCount ? prev : { index: slideIndex, count: slideCount }))
  }, [])
  const extraImages = useMemo(() => extraImagesFor(product), [extraImagesFor, product])
  const sizes = useMemo(() => sizesFor(product), [sizesFor, product])
  const details = useMemo(() => detailsFor(product), [detailsFor, product])
  const price = priceLabel ? priceLabel(product) : formatMoney(product.price, currency, lang)
  const arModel = arModelFor?.(product) ?? null
  const customizable = hasCustomization(product.id)
  // Cards come and go as the guest browses: each one reports itself to the page's impression tracker.
  const articleRef = useCallback((node: HTMLElement | null) => (node && observeCard ? observeCard(node) : undefined), [observeCard])

  return (
    <article
      ref={articleRef}
      data-analytics-product-id={product.id}
      data-analytics-source="feed"
      aria-label={`${product.name}, dish ${index + 1} of ${count}`}
      className="group relative h-full overflow-hidden bg-zinc-950"
    >
      <FeedMedia
        product={product}
        media={media}
        extraImages={extraImages}
        onSlidesChange={reportSlides}
        priority={priority}
        active={active}
        near={near}
        autoplay={autoplay}
        onOpen={() => onOpen(product)}
        viewDishLabel={copy.viewDish}
        onMediaEvent={(event, mediaType, mediaIndex) => onMediaEvent(event, product, mediaType, mediaIndex)}
      />

      <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/45 via-transparent to-black/95" />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-28">
        {slides.count > 1 ? <SlideDots count={slides.count} index={slides.index} label={product.name} /> : null}

        <div className={`mb-3 flex items-center gap-2 ${ui.label} text-white/65`}>
          <span>{String(index + 1).padStart(2, '0')} / {String(count).padStart(2, '0')}</span>
          <span className="h-px w-8 bg-white/35" />
          <span>{copy.swipeNext}</span>
        </div>

        {/* One feature per dish (dishFeature), the system-wide pill. */}
        {(() => { const feature = dishFeature(product); return feature ? <div className="mb-3 flex"><DishFeaturePill tag={feature} lang={lang} tone="glass" /></div> : null })()}

        <DishHeading size="feed" name={product.name} price={price} className="gap-5"
          titleClassName="text-white drop-shadow-lg" priceClassName="text-white drop-shadow-lg" />

        {product.description ? <FeedDescription text={product.description} details={details} seeMore={copy.seeMore} seeLess={copy.seeLess} /> : null}

        <div className="pointer-events-auto mt-5 flex items-center gap-3">
          {arModel && near ? (
            <ArButton
              iconOnly
              model={arModel}
              name={product.name}
              lang={lang}
              onOpen={() => onArOpened?.(product)}
              onMoreInfo={() => onOpen(product)}
              onArLaunch={() => onArLaunched?.(product)}
              priceLabel={price}
              details={{ description: product.description }}
              theme={{ primary: primaryColor, accent: accentColor }}
              sequence={arSequence && arSequence.length > 1 ? { items: arSequence, startId: product.id } : null}
              cart={directOrdersEnabled && onAddFromAr ? (
                sizes.length > 0 || customizable
                  ? { mode: 'choose', count: cartCount, summary: arOrder, onOpenCart, onAdd: () => {}, onChoose: () => onOpen(product) }
                  : {
                      mode: 'add', count: cartCount, summary: arOrder, onOpenCart,
                      priceLabel: price,
                      quantity,
                      onRemove: () => onDecrement(product),
                      lineLabel: formatMoney(product.price * quantity, currency, lang),
                      onAdd: () => onAddFromAr(product),
                      onChoose: () => onOpen(product),
                    }
              ) : null}
              className="flex size-12 shrink-0 items-center justify-center rounded-full border border-white/25 bg-black/55 text-white transition active:scale-90"
            />
          ) : null}
          {/* View-only menu: "View dish" below is the one action. */}
          {directOrdersEnabled ? (
            <button
              type="button"
              onClick={() => onOpen(product)}
              aria-label={`${copy.viewDish}: ${product.name}`}
              className="flex size-12 shrink-0 items-center justify-center rounded-full border border-white/25 bg-black/55 text-white transition active:scale-90"
            >
              <Eye className="size-4" />
            </button>
          ) : null}

          {directOrdersEnabled && quantity === 0 ? (
            <button
              type="button"
              onClick={() => {
                if (sizes.length > 0) onPickSize(product, sizes)
                else if (customizable) onOpen(product)
                else onAdd(product)
              }}
              className={`${ui.cta} min-h-12 flex-1`}
              style={ctaStyle(primaryColor, computePrimaryForeground(primaryColor, '#09090b'))}
            >
              <ShoppingBag className="size-4" /> {copy.orderNow}
            </button>
          ) : null}

          {directOrdersEnabled && quantity > 0 ? (
            <div className="flex min-h-12 flex-1 items-center justify-between overflow-hidden rounded-full border border-white/20 bg-white text-zinc-950 shadow-2xl">
              <button type="button" aria-label={`Remove one ${product.name}`} onClick={() => onDecrement(product)} className="flex h-12 w-12 items-center justify-center transition hover:bg-zinc-100 active:scale-90"><Minus className="size-4" /></button>
              <span className="text-xs font-black uppercase tracking-wider tabular-nums">{quantity} in order</span>
              <button type="button" aria-label={`Add one ${product.name}`} onClick={() => onIncrement(product)} className="flex h-12 w-12 items-center justify-center transition hover:bg-zinc-100 active:scale-90"><Plus className="size-4" /></button>
            </div>
          ) : null}

          {!directOrdersEnabled ? (
            <button
              type="button"
              onClick={() => onOpen(product)}
              className="min-h-12 flex-1 rounded-full bg-white px-5 text-xs font-black uppercase tracking-widest"
              style={{ color: readableTextColor(accentColor, '#ffffff') }}
            >
              {copy.viewDish}
            </button>
          ) : null}
        </div>
      </div>
    </article>
  )
})

function FeedMedia({
  product,
  media,
  extraImages,
  onSlidesChange,
  priority,
  active,
  near,
  autoplay,
  onOpen,
  viewDishLabel,
  onMediaEvent,
}: {
  product: Product
  media: ProductMedia[]
  extraImages: string[]
  onSlidesChange: (index: number, count: number) => void
  priority: boolean
  /** This dish is the one on screen (the pager says so the moment the finger lifts). */
  active: boolean
  /** On screen or next to it: the video element exists and buffers. */
  near: boolean
  autoplay: boolean
  onOpen: () => void
  viewDishLabel: string
  onMediaEvent: (event: 'media_started' | 'media_completed' | 'media_swiped', mediaType: 'image' | 'video', index: number) => void
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const trackRef = useRef<HTMLDivElement | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const startedRef = useRef(false)
  const completedRef = useRef(false)
  const advanceGuardRef = useRef(false)
  const [mediaIndex, setMediaIndex] = useState(0)
  // Horizontal drag inside the dish (feed-gestures.ts): the photo track follows
  // the finger without re-rendering (written straight to the track's style),
  // then animates to the next/previous photo or springs back.
  const gestureRef = useRef<{ pointerId: number; startX: number; startY: number; startedAt: number; axis: SwipeAxis | null } | null>(null)
  const [dragging, setDragging] = useState(false)
  // A finger (or the mouse button) on the photo freezes the progress bar and any video.
  const [held, setHeld] = useState(false)
  const images = useMemo(() => getProductImages(product), [product])
  const slides = useMemo(() => getFeedSlides(product, media, extraImages), [product, media, extraImages])
  const current = slides[mediaIndex] ?? null

  useEffect(() => {
    onSlidesChange(mediaIndex, slides.length)
  }, [mediaIndex, onSlidesChange, slides.length])

  const placeTrack = useCallback((offsetPx: number, animate: boolean) => {
    const track = trackRef.current
    if (!track) return
    track.style.transition = animate ? 'transform 320ms cubic-bezier(0.2, 0.8, 0.2, 1)' : 'none'
    track.style.transform = `translate3d(calc(${-mediaIndex * 100}% + ${offsetPx}px), 0, 0)`
  }, [mediaIndex])
  // Every photo change animates the track to the new photo.
  useEffect(() => { placeTrack(0, true) }, [placeTrack])

  const goTo = useCallback((nextIndex: number) => {
    if (nextIndex < 0 || nextIndex >= slides.length || nextIndex === mediaIndex) return
    const next = slides[nextIndex]
    startedRef.current = false
    completedRef.current = false
    advanceGuardRef.current = false
    setMediaIndex(nextIndex)
    onMediaEvent('media_swiped', next.type, nextIndex)
  }, [mediaIndex, onMediaEvent, slides])

  // The progress bar or a video ended: next photo, or back to the first one.
  // Never the next dish: only the guest changes dish.
  const advanceTimed = useCallback(() => {
    if (!current || advanceGuardRef.current) return
    advanceGuardRef.current = true
    if (!completedRef.current) {
      completedRef.current = true
      onMediaEvent('media_completed', current.type, mediaIndex)
    }
    if (slides.length < 2) return
    goTo(mediaIndex < slides.length - 1 ? mediaIndex + 1 : 0)
  }, [current, goTo, mediaIndex, onMediaEvent, slides.length])

  // Photos next to the screen are decoded before they slide in, so a page never arrives blank.
  useEffect(() => {
    const node = containerRef.current
    if (!node || active) return
    node.querySelectorAll('img').forEach(image => { void image.decode?.().catch(() => undefined) })
  }, [active, mediaIndex, slides])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (active && autoplay && !reducedMotion && !held) {
      void video.play().catch(() => undefined)
    } else {
      video.pause()
    }
  }, [active, autoplay, held, near, mediaIndex])

  // A dish left behind starts over when the guest comes back to it.
  useEffect(() => {
    const video = videoRef.current
    if (active || !video || video.currentTime === 0) return
    video.currentTime = 0
  }, [active])

  useEffect(() => {
    startedRef.current = false
    completedRef.current = false
    advanceGuardRef.current = false
  }, [current?.url, mediaIndex])

  useEffect(() => {
    if (active) advanceGuardRef.current = false
  }, [active])

  useEffect(() => {
    if (!active || current?.type !== 'image' || startedRef.current) return
    startedRef.current = true
    onMediaEvent('media_started', 'image', mediaIndex)
  }, [active, current?.type, mediaIndex, onMediaEvent])

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    gestureRef.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, startedAt: performance.now(), axis: null }
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const gesture = gestureRef.current
    if (!gesture || gesture.pointerId !== event.pointerId) return
    const dx = event.clientX - gesture.startX
    const dy = event.clientY - gesture.startY
    const wasLocked = gesture.axis
    gesture.axis = lockAxis(dx, dy, gesture.axis)
    // Vertical belongs to the scroller (touch-action: pan-y): leave it alone.
    if (gesture.axis !== 'horizontal') return
    if (!wasLocked) {
      setDragging(true)
      setHeld(true)
    }
    placeTrack(dragOffset(dx, slides.length, mediaIndex), false)
  }

  function endGesture(event: React.PointerEvent<HTMLDivElement>, cancelled: boolean) {
    const gesture = gestureRef.current
    if (!gesture || gesture.pointerId !== event.pointerId) return
    gestureRef.current = null
    if (gesture.axis !== 'horizontal') return
    setDragging(false)
    setHeld(false)
    const dx = event.clientX - gesture.startX
    const direction = cancelled ? 0 : resolveSwipe(dx, performance.now() - gesture.startedAt, slides.length, mediaIndex)
    if (direction !== 0) goTo(mediaIndex + direction)
    else placeTrack(0, true)
  }

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 overflow-hidden bg-zinc-950"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={event => endGesture(event, false)}
      onPointerCancel={event => endGesture(event, true)}
    >
      {/* Photo track: every photo side by side; only the current one and its neighbours load. */}
      <div ref={trackRef} className="absolute inset-0 flex will-change-transform" style={{ transform: `translate3d(${-mediaIndex * 100}%, 0, 0)` }}>
        {slides.length === 0 ? (
          <button type="button" onClick={onOpen} className="flex h-full w-full shrink-0 flex-col items-center justify-center gap-3 bg-[radial-gradient(circle_at_center,_#27272a,_#09090b_70%)] text-white/60">
            <span className="text-7xl">🍽️</span><span className="text-[10px] font-black uppercase tracking-[0.24em]">{viewDishLabel}</span>
          </button>
        ) : slides.map((slide, slideIndex) => {
          const isCurrent = slideIndex === mediaIndex
          const nearSlide = Math.abs(slideIndex - mediaIndex) <= 1
          const direct = slide.type === 'video' && /\.(mp4|webm|ogg)(?:$|\?)/i.test(slide.url)
          return (
            <div key={`${slide.url}-${slideIndex}`} className="relative h-full w-full shrink-0 overflow-hidden">
              {!nearSlide ? null : slide.type === 'image' ? (
                <DishPhoto
                  src={feedImageSrc(slide.url)}
                  alt={isCurrent ? product.name : ''}
                  priority={priority && isCurrent}
                  eager
                  tone="dark"
                  fit="feed"
                  portrait={isFeedPortrait(product, slide.url)}
                  sizes="100vw"
                />
              ) : direct && isCurrent && near ? (
                <video
                  key={slide.url}
                  ref={videoRef}
                  src={slide.url}
                  poster={images[0] ? feedImageSrc(images[0]) : undefined}
                  muted
                  playsInline
                  loop={slides.length === 1}
                  controls={!autoplay}
                  preload="auto"
                  className="h-full w-full object-cover"
                  aria-label={`${product.name} video`}
                  onPlay={() => {
                    if (startedRef.current) return
                    startedRef.current = true
                    onMediaEvent('media_started', 'video', mediaIndex)
                  }}
                  onEnded={advanceTimed}
                  onTimeUpdate={event => {
                    const video = event.currentTarget
                    if (completedRef.current || !Number.isFinite(video.duration) || video.duration <= 0) return
                    if (video.currentTime / video.duration >= 0.9) {
                      completedRef.current = true
                      onMediaEvent('media_completed', 'video', mediaIndex)
                    }
                  }}
                />
              ) : direct ? (
                images[0] ? <DishPhoto src={feedImageSrc(images[0])} alt="" eager fit="feed" portrait={isFeedPortrait(product, images[0])} tone="dark" sizes="100vw" /> : null
              ) : (
                <button type="button" onClick={onOpen} className="absolute inset-0 flex items-center justify-center bg-black/15" aria-label={`Open ${product.name} video in details`}><span className="flex size-14 items-center justify-center rounded-full border border-white/40 bg-black/45 text-white backdrop-blur"><Play className="ml-1 size-5 fill-current" /></span></button>
              )}
            </div>
          )
        })}
      </div>

      {slides.length > 0 ? (
        <div className="absolute inset-x-4 top-[max(4.5rem,calc(env(safe-area-inset-top)+3.75rem))] z-10 flex gap-1" role="group" aria-label={`Media ${mediaIndex + 1} of ${slides.length}${slides.length > 1 ? ' — swipe sideways for more' : ''}`}>
          {slides.map((slide, index) => (
            <span key={`${slide.url}-${index}`} className="relative h-1 flex-1 overflow-hidden rounded-full bg-white/30 shadow-sm">
              {index < mediaIndex ? <span className="absolute inset-0 bg-white" /> : null}
              {index === mediaIndex ? (
                <span
                  key={`${slide.url}-${mediaIndex}-${active ? 'active' : 'inactive'}`}
                  className="menu-feed-slide-progress absolute inset-0 bg-white"
                  style={{ animationDuration: `${getFeedSlideDuration(slide.type)}ms`, animationPlayState: active && !held && !dragging ? 'running' : 'paused' }}
                  onAnimationEnd={advanceTimed}
                />
              ) : null}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function SlideDots({ count, index, label }: { count: number; index: number; label: string }) {
  return (
    <div className="mb-4 flex justify-center gap-1.5" role="img" aria-label={`${label}: photo ${index + 1} of ${count}`}>
      {Array.from({ length: count }, (_, i) => (
        <span key={i} className={`h-1.5 rounded-full transition-all duration-200 ${i === index ? 'w-5 bg-white' : 'w-1.5 bg-white/45'}`} />
      ))}
    </div>
  )
}
