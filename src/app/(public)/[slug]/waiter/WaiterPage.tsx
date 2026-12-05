'use client'

import { useEffect, useRef, useState } from 'react'
import { idempotencyKeyFor } from '@/lib/orders/idempotency-client'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { DeliveryImage } from '@/components/delivery-image'
import { ShoppingBag, ChevronLeft, Plus, Minus, CheckCircle, SlidersHorizontal } from 'lucide-react'
import WaiterCallsPanel from '@/components/admin/WaiterCallsPanel'
import type { Product, ProductIngredientWithIngredient } from '@/types/database'
import type { GroupWithOptions } from '@/app/(admin)/menu/products/[id]/page'
import type { TenantCapabilities } from '@/lib/service-modes'
import { startVisiblePolling } from '@/lib/visible-polling'
import { summarizeIngredientMods, summarizeOptions } from '@/components/menu/menu-utils'
import { getMenuCopy } from '@/components/menu/menu-i18n'
import { waiterPresentation, type WaiterLocale } from './waiter-copy'
import { WaiterTableCheck, useWaiterTableCheck } from './WaiterTableCheck'
import {
  addWaiterLine,
  changeWaiterLine,
  needsDishSheet,
  plainLineKey,
  quantityOfProduct,
  waiterCartTotal,
  waiterOrderItems,
  type WaiterLine,
} from './waiter-cart'

// The same dish sheet guests use: sizes, add-ons, ingredients, note.
const ProductModal = dynamic(() => import('@/components/menu/ProductModal'), { ssr: false })

interface Table {
  id: string
  name: string
  position: number
  location_id?: string | null
  is_active?: boolean
}

interface Category {
  id: string
  name: string
}

interface ActiveOrder {
  id: string
  table_id: string | null
  table_name: string | null
  location_id: string | null
  status: string
}

interface Props {
  slug: string
  actorId: string
  tenantId: string
  tenantName: string
  tables: Table[]
  categories: Category[]
  products: Product[]
  optionGroupsByProductId: Record<string, GroupWithOptions[]>
  productIngredientsByProductId?: Record<string, ProductIngredientWithIngredient[]>
  /** What the plan and the restaurant allow (the page already requires waiterOrdering). */
  capabilities: TenantCapabilities
  activeOrders: ActiveOrder[] | null
  locations: { id: string; name: string }[] | null
  counterLocationIds?: string[]
  terminalLocationIds?: string[]
  pixLocationIds?: string[]
  sharedCheckLocationIds?: string[]
  currency: string
  locale?: WaiterLocale
  primaryColor: string
}

function getTableStatus(table: Table, activeOrders: ActiveOrder[]): 'free' | 'active' | 'ready' {
  const orders = activeOrders.filter(order => order.table_id === table.id)
  if (orders.length === 0) return 'free'
  if (orders.some(o => o.status === 'ready')) return 'ready'
  return 'active'
}

const STATUS_STYLES = {
  free:   { bg: 'bg-zinc-50 border-zinc-200 hover:bg-zinc-100', label: 'text-zinc-700', dot: 'bg-zinc-300' },
  active: { bg: 'bg-amber-50 border-amber-300 hover:bg-amber-100', label: 'text-amber-700', dot: 'bg-amber-400' },
  ready:  { bg: 'bg-green-50 border-green-400 hover:bg-green-100', label: 'text-green-700', dot: 'bg-green-500' },
}

interface PendingRound {
  key: string
  body: string
}

type CounterTender = 'cash' | 'terminal' | 'pix'
type RequestedOrder = { order_type?: string; location_id?: string; counter_terminal?: boolean; counter_pix?: boolean }

export default function WaiterPage({ slug, actorId, tenantId, tenantName, tables, categories, products, optionGroupsByProductId, productIngredientsByProductId = {}, capabilities, activeOrders, locations, counterLocationIds = [], terminalLocationIds = [], pixLocationIds = [], sharedCheckLocationIds = [], currency, locale = 'en-US', primaryColor }: Props) {
  const { copy, lang, price } = waiterPresentation(locale, currency)
  const ingredientCopy = getMenuCopy(lang)
  const [selectedTable, setSelectedTable] = useState<Table | null>(null)
  const [tableSelection, setTableSelection] = useState(0)
  const [counterSale, setCounterSale] = useState<CounterTender | null>(null)
  const [confirmedCounterOrder, setConfirmedCounterOrder] = useState<{ id: string; locationId: string; tender: CounterTender } | null>(null)
  const [cart, setCart] = useState<WaiterLine[]>([])
  const submittingRef = useRef(false)
  const [pendingRound, setPendingRound] = useState<PendingRound | null>(null)
  const [storageReady, setStorageReady] = useState(false)
  const [activeCategory, setActiveCategory] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [sheetProduct, setSheetProduct] = useState<Product | null>(null)
  const [customerName] = useState('Mesa')
  const [customerPhone] = useState('0000000000')

  const [liveOrders, setLiveOrders] = useState(activeOrders ?? [])
  const [statusStale, setStatusStale] = useState(activeOrders === null)
  const [statusRefresh, setStatusRefresh] = useState(0)
  const [locationId, setLocationId] = useState(locations?.length === 1 ? locations[0].id : '')
  const submissionVersion = useRef(0)
  const canSelectTable = locations !== null && (locations.length === 0 || Boolean(locationId))
  const visibleTables = tables.filter(table => !table.location_id || table.location_id === locationId)
  const attemptStorageKey = `xm:waiter:round:${tenantId}:${actorId}`
  const statusUrl = `/api/admin/waiter-table-status?tenant=${encodeURIComponent(tenantId)}`
  const sharedCheckEnabled = Boolean(selectedTable?.location_id === locationId && sharedCheckLocationIds.includes(locationId))
  const tableCheck = useWaiterTableCheck(locationId, sharedCheckEnabled ? selectedTable?.id : undefined, tableSelection, () => {
    submissionVersion.current++
    setStatusRefresh(previous => previous + 1)
  })
  const canSendToCheck = !sharedCheckEnabled || tableCheck.ready
  const movingCheck = tableCheck.operation === 'transfer'
  const focusedCounterOrder = confirmedCounterOrder?.locationId === locationId ? confirmedCounterOrder : null
  const savedPaymentMessage = focusedCounterOrder?.tender === 'pix' ? copy.pixOrderSaved
    : focusedCounterOrder?.tender === 'terminal' ? copy.terminalOrderSaved : null
  const registerHref = `/orders/register?location=${encodeURIComponent(locationId)}${focusedCounterOrder ? `&order=${encodeURIComponent(focusedCounterOrder.id)}` : ''}`

  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const stored = sessionStorage.getItem(attemptStorageKey)
        if (stored) {
          const round = JSON.parse(stored) as Partial<PendingRound>
          if (typeof round.key === 'string' && typeof round.body === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(round.key)) {
            setPendingRound({ key: round.key, body: round.body })
          }
        }
      } catch {
        // The current page can still retry in memory when storage is unavailable.
      }
      setStorageReady(true)
    })
    return () => clearTimeout(timer)
  }, [attemptStorageKey])

  useEffect(() => startVisiblePolling(async signal => {
    const version = submissionVersion.current
    try {
      const response = await fetch(statusUrl, { signal, cache: 'no-store' })
      if (!response.ok) throw new Error('Table refresh failed')
      const data = await response.json() as { orders: ActiveOrder[] }
      if (signal.aborted) return false
      if (version === submissionVersion.current) setLiveOrders(data.orders)
      setStatusStale(false)
      return true
    } catch {
      if (!document.hidden && version === submissionVersion.current) setStatusStale(true)
      return false
    }
  }), [statusUrl, statusRefresh])

  const groupsOf = (productId: string) => optionGroupsByProductId[productId] ?? []
  const ingredientsOf = (productId: string) => (capabilities.ingredientCustomization ? productIngredientsByProductId[productId] ?? [] : [])
  const hasChoices = (product: Product) => needsDishSheet(groupsOf(product.id).length, ingredientsOf(product.id).length, capabilities)

  function addProduct(product: Product) {
    if (tableCheck.changing.current) return
    setSubmitError(null)
    if (hasChoices(product)) {
      setSheetProduct(product)
      return
    }
    setCart(prev => addWaiterLine(prev, { product, quantity: 1, selectedOptions: {}, unitPrice: product.price }))
  }

  function changeLine(key: string, delta: number) {
    setSubmitError(null)
    setCart(prev => changeWaiterLine(prev, key, delta))
  }

  const cartTotal = waiterCartTotal(cart)
  const cartCount = cart.reduce((s, i) => s + i.quantity, 0)

  function rememberRound(round: PendingRound | null) {
    setPendingRound(round)
    try {
      if (round) sessionStorage.setItem(attemptStorageKey, JSON.stringify(round))
      else sessionStorage.removeItem(attemptStorageKey)
    } catch {
      // Retain the same attempt in memory when browser storage is unavailable.
    }
  }

  async function sendRound(round: PendingRound, recovering: boolean) {
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    setSubmitError(null)
    rememberRound(round)

    const complete = (orderId: string, requested: RequestedOrder) => {
      rememberRound(null)
      submissionVersion.current++
      if (selectedTable) {
        setLiveOrders(previous => previous.some(order => order.id === orderId) ? previous : [...previous, {
          id: orderId,
          table_id: selectedTable.id,
          table_name: selectedTable.name,
          location_id: locationId || null,
          status: 'pending',
        }])
      }
      setCart([])
      if (requested.order_type === 'pickup' && requested.location_id && counterLocationIds.includes(requested.location_id)) {
        setLocationId(requested.location_id)
        const tender = requested.counter_pix ? 'pix' : requested.counter_terminal ? 'terminal' : 'cash'
        setConfirmedCounterOrder({ id: orderId, locationId: requested.location_id, tender })
      }
      setSubmitted(true)
      setTimeout(() => {
        setSubmitted(false)
        setSelectedTable(null)
        setCounterSale(null)
      }, 2000)
    }

    try {
      const requested = JSON.parse(round.body) as RequestedOrder
      if (recovering) {
        const lookup = await fetch(`${statusUrl}&attempt=${encodeURIComponent(round.key)}`, { cache: 'no-store', signal: AbortSignal.timeout(15_000) })
        if (!lookup.ok) throw new Error('The previous order result is unavailable')
        const data = await lookup.json() as { order: { id: string } | null }
        if (data.order?.id) {
          complete(data.order.id, requested)
          return
        }
      }
      const res = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': round.key },
        body: round.body,
        signal: AbortSignal.timeout(20_000),
      })
      const data = await res.json().catch(() => ({}))
      if (res.status === 409 && data.code === 'table_check_unavailable') {
        rememberRound(null)
        tableCheck.refresh()
        setSubmitError(copy.checkChanged)
        return
      }
      if (!res.ok && !recovering && [400, 401, 403, 422, 429].includes(res.status) && typeof data.error === 'string') {
        rememberRound(null)
        setSubmitError(copy.orderNotSent(data.error, res.status))
        return
      }
      if (!res.ok || typeof data.id !== 'string') throw new Error('Order result is unavailable')
      complete(data.id, requested)
    } catch {
      setSubmitError(copy.cannotConfirm)
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  function handleSubmitOrder() {
    if (!storageReady || (!selectedTable && !counterSale) || !canSelectTable || cart.length === 0 || pendingRound || submitted) return
    if (!canSendToCheck || tableCheck.changing.current) return
    const checkId = sharedCheckEnabled ? tableCheck.check?.id : undefined
    const body = {
      tenant_id: tenantId,
      customer_name: selectedTable ? `${customerName} (${selectedTable.name})` : 'Counter sale',
      customer_phone: customerPhone,
      order_type: counterSale ? 'pickup' : 'dine_in',
      table_name: selectedTable?.name,
      table_id: selectedTable?.id,
      location_id: locationId || undefined,
      ...(checkId ? { table_check_id: checkId } : {}),
      ...(counterSale === 'terminal' ? { counter_terminal: true } : {}),
      ...(counterSale === 'pix' ? { counter_pix: true } : {}),
      items: waiterOrderItems(cart),
    }
    const attempt = idempotencyKeyFor(null, body)
    void sendRound({ key: attempt.key, body: attempt.fingerprint }, false)
  }

  function startCounterSale(tender: CounterTender) {
    setCounterSale(tender)
    setConfirmedCounterOrder(null)
    setCart([])
    setSubmitError(null)
  }

  const recoverRound = pendingRound && (
    <div className="my-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
      <p role="status">{submitError ?? copy.awaitingConfirmation}</p>
      <button type="button" disabled={submitting} onClick={() => void sendRound(pendingRound, true)} className="mt-2 min-h-11 rounded-lg border border-amber-900 px-3 font-semibold disabled:opacity-50">
        {submitting ? copy.checking : copy.recover}
      </button>
    </div>
  )

  const filteredProducts = activeCategory
    ? products.filter(p => p.category_id === activeCategory)
    : products

  // Table grid view
  if (!selectedTable && !counterSale) {
    return (
      <div lang={locale} className="min-h-screen bg-zinc-50 p-6" style={{ '--primary': primaryColor } as React.CSSProperties}>
        <div className="max-w-2xl mx-auto">
          <div className="flex items-center justify-between mb-8">
            <div>
              <p className="text-xs font-bold text-zinc-600 uppercase tracking-widest mb-1">{copy.heading}</p>
              <h1 className="text-2xl font-bold text-zinc-900">{tenantName}</h1>
            </div>
            <div className="flex items-center gap-3 text-xs">
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-zinc-300" />{copy.free}</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-amber-400" />{copy.active}</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-green-500" />{copy.ready}</span>
            </div>
          </div>

          <div className="mb-6">
            <WaiterCallsPanel tenantId={tenantId} locale={locale} />
          </div>

          {locations && locations.length > 1 && (
            <label className="mb-4 block text-sm font-semibold text-zinc-900">
              {copy.location}
              <select className="mt-1 block min-h-11 w-full rounded-lg border border-zinc-300 bg-white px-3" value={locationId} onChange={event => setLocationId(event.target.value)}>
                <option value="">{copy.selectLocation}</option>
                {locations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}
              </select>
            </label>
          )}
          {locations === null && <p role="alert" className="mb-4 text-sm text-red-700">{copy.locationsUnavailable}</p>}
          {statusStale && <p role="status" className="mb-4 text-sm text-amber-800">{copy.tableUpdatesUnavailable}</p>}
          {recoverRound}
          {submitError && !pendingRound && <p role="alert" className="mb-4 text-sm text-red-700">{submitError}</p>}
          {submitted && <p role="status" className="mb-4 text-sm text-green-800">{savedPaymentMessage ?? copy.orderConfirmed}</p>}
          {counterLocationIds.includes(locationId) && (
            <div className="mb-4 flex flex-wrap items-center gap-3">
              <button type="button" disabled={!storageReady || Boolean(pendingRound) || submitted}
                onClick={() => startCounterSale('cash')}
                className="min-h-11 rounded-lg bg-zinc-950 px-4 text-sm font-semibold text-white disabled:opacity-50">{copy.newCounterSale}</button>
              {terminalLocationIds.includes(locationId) && <button type="button" disabled={!storageReady || Boolean(pendingRound) || submitted}
                onClick={() => startCounterSale('terminal')}
                className="min-h-11 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-semibold text-zinc-950 disabled:opacity-50">{copy.newTerminalSale}</button>}
              {pixLocationIds.includes(locationId) && <button type="button" disabled={!storageReady || Boolean(pendingRound) || submitted}
                onClick={() => startCounterSale('pix')}
                className="min-h-11 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-semibold text-zinc-950 disabled:opacity-50">{copy.newPixSale}</button>}
              <Link href={registerHref} className="flex min-h-11 items-center text-sm font-semibold underline">
                {focusedCounterOrder ? copy.collectInRegister(focusedCounterOrder.id.slice(0, 8).toUpperCase()) : copy.openRegister}
              </Link>
            </div>
          )}

          {visibleTables.length === 0 ? (
            <div className="text-center py-20 text-zinc-600">
              <p className="font-semibold">{copy.noTables}</p>
              <p className="text-sm mt-1">{copy.addTables}</p>
            </div>
          ) : (
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-3">
              {visibleTables.map(table => {
                const status = getTableStatus(table, liveOrders.filter(order => locations?.length === 1
                  ? order.location_id === locationId || order.location_id === null
                  : order.location_id === (locationId || null)))
                const styles = STATUS_STYLES[status]
                return (
                  <button
                    key={table.id}
                    aria-description={copy[status]}
                    disabled={!canSelectTable || !storageReady || Boolean(pendingRound) || submitted}
                    onClick={() => { setTableSelection(value => value + 1); setSelectedTable(table); setCart([]); setSubmitted(false); setSubmitError(null) }}
                    className={`relative aspect-square rounded-2xl border-2 flex flex-col items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50 ${styles.bg}`}
                  >
                    <span className={`absolute top-2.5 right-2.5 w-2.5 h-2.5 rounded-full ${styles.dot}`} />
                    <span className={`text-sm font-bold text-center px-2 leading-snug ${styles.label}`}>{table.name}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </div>
    )
  }

  // Order entry view
  return (
    <div lang={locale} className="min-h-screen bg-zinc-50">
      {/* Header */}
      <div className="sticky top-0 z-30 bg-white border-b border-zinc-200 px-4 py-3 flex items-center gap-3">
        <button onClick={() => { setSelectedTable(null); setCounterSale(null) }} disabled={submitting || tableCheck.busy} aria-label={copy.backToTables} className="p-2 rounded-lg hover:bg-zinc-100 transition-colors">
          <ChevronLeft className="w-5 h-5 text-zinc-600" />
        </button>
        <div className="flex-1">
          <p className="text-[13px] text-zinc-600 font-medium">{copy.newOrderFor}</p>
          <h2 className="text-base font-bold text-zinc-900">{selectedTable?.name ?? (counterSale === 'pix' ? copy.pixSale : counterSale === 'terminal' ? copy.terminalSale : copy.counterSale)}</h2>
        </div>
        {cartCount > 0 && (
          <button
            onClick={handleSubmitOrder}
            disabled={submitting || submitted || Boolean(pendingRound) || !canSendToCheck}
            className="flex items-center gap-2 px-4 py-2 bg-zinc-900 text-white text-sm font-semibold rounded-xl hover:bg-zinc-800 disabled:opacity-60 transition-colors"
          >
            {submitted ? (
              <><CheckCircle className="w-4 h-4 text-green-400" /> {copy.sent}</>
            ) : (
              <><ShoppingBag className="w-4 h-4" /> {cartCount} · {price(cartTotal)}</>
            )}
          </button>
        )}
      </div>

      <div className="px-4 pt-3">
        <WaiterCallsPanel tenantId={tenantId} locale={locale} compact />
        {recoverRound}
        {submitted && savedPaymentMessage && <p role="status" className="my-3 text-sm text-zinc-700">
          {savedPaymentMessage} <Link className="font-semibold underline" href={registerHref}>{copy.openRegister}</Link>
        </p>}
        {sharedCheckEnabled && <WaiterTableCheck slug={slug} lang={lang} copy={copy} state={tableCheck}
          orderBusy={submitting || submitted || Boolean(pendingRound)} hasDraft={cartCount > 0}
          registerEnabled={counterLocationIds.includes(locationId)} tables={tables} />}
      </div>

      {/* Category pills */}
      {categories.length > 0 && (
        <div className="flex gap-2 px-4 py-3 overflow-x-auto no-scrollbar">
          <button
            onClick={() => setActiveCategory(null)}
            className={`flex-shrink-0 px-4 py-1.5 rounded-full text-sm font-semibold transition-colors ${!activeCategory ? 'bg-zinc-900 text-white' : 'bg-white border border-zinc-200 text-zinc-600'}`}
          >
            {copy.all}
          </button>
          {categories.map(cat => (
            <button
              key={cat.id}
              onClick={() => setActiveCategory(cat.id)}
              className={`flex-shrink-0 px-4 py-1.5 rounded-full text-sm font-semibold transition-colors ${activeCategory === cat.id ? 'bg-zinc-900 text-white' : 'bg-white border border-zinc-200 text-zinc-600'}`}
            >
              {cat.name}
            </button>
          ))}
        </div>
      )}

      {/* Product list */}
      <div className="px-4 pb-72 space-y-2">
        {filteredProducts.map(product => {
          const choices = hasChoices(product)
          const inCart = quantityOfProduct(cart, product.id)
          const plainKey = plainLineKey(product)
          const plainQuantity = cart.find(l => l.key === plainKey)?.quantity ?? 0
          return (
            <div key={product.id} className="flex items-center gap-3 bg-white border border-zinc-100 rounded-xl px-4 py-3">
              {product.image_url && (
                <div className="w-12 h-12 rounded-lg overflow-hidden flex-shrink-0 relative">
                  <DeliveryImage variant="card" src={product.image_url} alt={product.name} fill className="object-cover" sizes="48px" />
                </div>
              )}
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-zinc-900 truncate">{product.name}</p>
                <p className="text-sm font-bold text-zinc-700">
                  {price(product.price)}
                  {choices && <span className="ml-2 text-xs font-medium text-zinc-600">{copy.options}</span>}
                </p>
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                {choices ? (
                  <>
                    {inCart > 0 && <span className="min-w-6 text-center text-sm font-bold text-zinc-900">{inCart}</span>}
                    <button
                      onClick={() => addProduct(product)}
                      disabled={movingCheck}
                      aria-label={copy.chooseOptions(product.name)}
                      className="h-8 px-3 rounded-full bg-zinc-900 flex items-center gap-1.5 text-xs font-semibold text-white hover:bg-zinc-800 transition-colors"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" /> {copy.add}
                    </button>
                  </>
                ) : plainQuantity > 0 ? (
                  <>
                    <button
                      onClick={() => changeLine(plainKey, -1)}
                      aria-label={copy.removeProduct(product.name)}
                      className="w-8 h-8 rounded-full bg-zinc-100 flex items-center justify-center hover:bg-zinc-200 transition-colors"
                    >
                      <Minus className="w-4 h-4 text-zinc-700" />
                    </button>
                    <span className="w-6 text-center text-sm font-bold text-zinc-900">{plainQuantity}</span>
                    <button
                      onClick={() => addProduct(product)}
                      disabled={movingCheck}
                      aria-label={copy.addProduct(product.name)}
                      className="w-8 h-8 rounded-full bg-zinc-900 flex items-center justify-center hover:bg-zinc-800 transition-colors"
                    >
                      <Plus className="w-4 h-4 text-white" />
                    </button>
                  </>
                ) : (
                  <button
                    onClick={() => addProduct(product)}
                    disabled={movingCheck}
                    aria-label={copy.addProduct(product.name)}
                    className="w-8 h-8 rounded-full bg-zinc-900 flex items-center justify-center hover:bg-zinc-800 transition-colors"
                  >
                    <Plus className="w-4 h-4 text-white" />
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {/* Order summary: every line with its choices, then send */}
      {cartCount > 0 && !submitted && (
        <div className="fixed bottom-0 inset-x-0 bg-white border-t border-zinc-200 px-4 py-4 space-y-2">
          <ul className="max-h-40 overflow-y-auto divide-y divide-zinc-100">
            {cart.map(line => {
              const details = [
                summarizeOptions(line.selectedOptions),
                ...summarizeIngredientMods(line.ingredientModifications, ingredientCopy),
                line.note ? `“${line.note}”` : '',
              ].filter(Boolean).join(' · ')
              return (
                <li key={line.key} className="flex items-center gap-3 py-1.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-zinc-900">{line.product.name}</p>
                    {details && <p className="truncate text-xs text-zinc-600">{details}</p>}
                  </div>
                  <span className="text-xs font-semibold tabular-nums text-zinc-600">{price(line.unitPrice * line.quantity)}</span>
                  <div className="flex items-center gap-1.5">
                    <button onClick={() => changeLine(line.key, -1)} aria-label={copy.removeOne(line.product.name)} className="w-7 h-7 rounded-full bg-zinc-100 flex items-center justify-center hover:bg-zinc-200">
                      <Minus className="w-3.5 h-3.5 text-zinc-700" />
                    </button>
                    <span className="w-5 text-center text-sm font-bold text-zinc-900">{line.quantity}</span>
                    <button onClick={() => changeLine(line.key, 1)} aria-label={copy.addOne(line.product.name)} className="w-7 h-7 rounded-full bg-zinc-900 flex items-center justify-center hover:bg-zinc-800">
                      <Plus className="w-3.5 h-3.5 text-white" />
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
          <div className="flex items-center justify-between text-sm font-bold text-zinc-900">
            <span>{copy.itemCount(cartCount)}</span>
            <span>{price(cartTotal)}</span>
          </div>
          {submitError && !pendingRound && (
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-700">{submitError}</p>
          )}
          <button
            onClick={handleSubmitOrder}
            disabled={submitting || Boolean(pendingRound) || !canSendToCheck}
            className="w-full py-3.5 bg-zinc-900 text-white font-bold rounded-xl hover:bg-zinc-800 disabled:opacity-60 transition-colors text-sm"
          >
            {submitting ? copy.sending : submitError ? copy.retry : selectedTable ? copy.sendToTable(selectedTable.name)
              : counterSale === 'pix' ? copy.savePixOrder : counterSale === 'terminal' ? copy.saveTerminalOrder : copy.sendCounterOrder}
          </button>
        </div>
      )}

      {sheetProduct && (
        <ProductModal
          product={sheetProduct}
          primaryColor={primaryColor}
          currency={currency}
          lang={lang}
          showcase={false}
          onClose={() => setSheetProduct(null)}
          optionGroups={groupsOf(sheetProduct.id)}
          itemNotesEnabled={capabilities.itemNotes}
          ingredientCustomizationEnabled={capabilities.ingredientCustomization}
          productIngredients={ingredientsOf(sheetProduct.id)}
          onAddToCart={(selectedOptions, unitPrice, note, ingredientModifications, editorState, quantity) => {
            if (tableCheck.changing.current) return
            setCart(prev => addWaiterLine(prev, {
              product: sheetProduct,
              quantity: quantity ?? 1,
              selectedOptions,
              unitPrice,
              note,
              ingredientModifications: ingredientModifications ?? null,
              editorState: editorState ?? null,
            }))
            setSheetProduct(null)
          }}
        />
      )}
    </div>
  )
}
