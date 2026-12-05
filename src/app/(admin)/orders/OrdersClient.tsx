'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import WaiterCallsPanel from '@/components/admin/WaiterCallsPanel'
import { startVisiblePolling } from '@/lib/visible-polling'
import type { Order, OrderItem } from '@/types/database'
import { useElapsedTime } from './useElapsedTime'
import { Bell, BellOff, LayoutGrid, List, MessageSquare, Package, Clock, CheckCircle2, XCircle, AlertCircle, Play, Check, X, ChevronRight, Plus, UtensilsCrossed, Truck, Building2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import ModalPortal from '@/components/ui/ModalPortal'
import { formatScheduled } from '@/components/menu/schedule-format'
import { PrintTicket } from './KitchenTicket'
import type { PosLocale } from '@/lib/orders/pos-locale'
import { customerDisplayName } from '@/lib/orders/checkout-fields'
import { KDS_WORK_STATUSES } from '@/lib/orders/kds-order-list'
import { canKitchenMove, isOrderStatus } from '@/lib/orders/status-machine'
import { hasReservedCounterTender, type CounterTenderReservation } from '@/lib/orders/counter-tender'

/** "Scheduled · Tue 9:00 AM" for an order a guest booked for later, in the restaurant's time zone (the device's when unknown). */
function scheduledBadge(order: { scheduled_for?: string | null }, timeZone: string | null | undefined): string | null {
  const ms = order.scheduled_for ? Date.parse(order.scheduled_for) : NaN
  if (!Number.isFinite(ms)) return null
  return `Scheduled · ${formatScheduled(ms, timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone, 'en')}`
}

type OrderWithItems = Order & { order_items: OrderItem[] }

const STATUS_COLORS: Record<string, {
  border: string
  bg: string
  badge: string
  label: string
  icon: any
}> = {
  pending:          { border: 'border-blue-500',    bg: 'bg-blue-50/30',    badge: 'bg-blue-100 text-blue-800',         label: 'Pending', icon: Clock },
  paid:             { border: 'border-emerald-500', bg: 'bg-emerald-50/30', badge: 'bg-emerald-100 text-emerald-800',   label: 'Paid', icon: CheckCircle2 },
  payment_failed:   { border: 'border-red-500',     bg: 'bg-red-50/30',     badge: 'bg-red-100 text-red-800',           label: 'Payment failed', icon: AlertCircle },
  preparing:        { border: 'border-amber-500',   bg: 'bg-amber-50/30',   badge: 'bg-amber-100 text-amber-800',       label: 'Preparing', icon: Play },
  ready:            { border: 'border-green-500',   bg: 'bg-green-50/30',   badge: 'bg-green-100 text-green-800',       label: 'Ready', icon: CheckCircle2 },
  out_for_delivery: { border: 'border-indigo-500',  bg: 'bg-indigo-50/30',  badge: 'bg-indigo-100 text-indigo-800',     label: 'Out for Delivery', icon: Truck },
  done:             { border: 'border-zinc-400',    bg: 'bg-zinc-50/30',    badge: 'bg-zinc-100 text-zinc-600',         label: 'Done', icon: Check },
  cancelled:        { border: 'border-red-500',     bg: 'bg-red-50/30',     badge: 'bg-red-100 text-red-800',           label: 'Cancelled', icon: XCircle },
}

const ORDER_TYPE_CONFIG: Record<string, { badge: string; label: string; Icon: any }> = {
  dine_in:  { badge: 'bg-blue-100 text-blue-700 border border-blue-200',     label: 'Dine-In',  Icon: UtensilsCrossed },
  pickup:   { badge: 'bg-amber-100 text-amber-700 border border-amber-200',   label: 'Pick-Up',  Icon: Package },
  delivery: { badge: 'bg-purple-100 text-purple-700 border border-purple-200', label: 'Delivery', Icon: Truck },
}

type AdvanceStatus = Extract<Order['status'], 'preparing' | 'ready' | 'out_for_delivery' | 'done'>

const NEXT_STATUS: Partial<Record<Order['status'], AdvanceStatus>> = {
  pending:          'preparing',
  paid:             'preparing',
  preparing:        'ready',
  ready:            'done',
  out_for_delivery: 'done',
} satisfies Record<(typeof KDS_WORK_STATUSES)[number], AdvanceStatus>

const ADVANCE_LABEL: Record<AdvanceStatus, string> = {
  preparing: 'Start preparing',
  ready: 'Mark ready',
  out_for_delivery: 'Out for delivery',
  done: 'Complete',
}

export function getKitchenOrderActions(order: Pick<Order, 'status' | 'order_type'> & CounterTenderReservation) {
  const { status, order_type } = order
  const next = status === 'ready' && order_type === 'delivery' ? 'out_for_delivery' : NEXT_STATUS[status]
  if (!next || !canKitchenMove(status, next, order_type)) return null

  return {
    next,
    label: status === 'out_for_delivery' ? 'Mark delivered' : ADVANCE_LABEL[next],
    canCancel: !hasReservedCounterTender(order) && canKitchenMove(status, 'cancelled', order_type),
  }
}

const KDS_VIEW_KEY    = (tenantId: string) => `kds_view_${tenantId}`
const KDS_FILTER_KEY  = (tenantId: string) => `kds_filter_${tenantId}`
const KDS_MUTE_KEY    = (tenantId: string) => `kds_mute_${tenantId}`

type FilterValue = 'active' | 'pending' | 'preparing' | 'ready' | 'all'

const FILTER_CHIPS: { value: FilterValue; label: string }[] = [
  { value: 'active',    label: 'Active' },
  { value: 'pending',   label: 'Pending' },
  { value: 'preparing', label: 'Preparing' },
  { value: 'ready',     label: 'Ready' },
  { value: 'all',       label: 'All' },
]

const DEFAULT_FILTER: FilterValue = 'active'

export function matchesKitchenOrderFilter(order: Pick<Order, 'status' | 'order_type'>, filter: FilterValue): boolean {
  if (order.status === 'awaiting_payment') return false
  if (filter === 'all') return true
  if (filter === 'active') return KDS_WORK_STATUSES.some(status => status === order.status)
  if (filter === 'pending') return order.status === 'pending' || order.status === 'paid'
  return order.status === filter
}

interface LocationOption {
  id: string
  name: string
  slug: string
}

interface OrdersClientProps {
  initialOrders: OrderWithItems[]
  initialLoadError?: string | null
  tenantId: string
  amberThreshold: number
  redThreshold: number
  locations?: LocationOption[]
  currency?: string
  locale?: PosLocale
  /** The restaurant's time zone, for scheduled orders. */
  timeZone?: string | null
  /** The restaurant's name, printed on the kitchen ticket. */
  restaurantName?: string | null
  /** Owners and admins (not staff) may download the opted-in marketing contacts. */
  canExportContacts?: boolean
}

function OrderCard({
  order,
  loadingId,
  onAdvance,
  onCancel,
  amberMinutes,
  redMinutes,
  onClick,
  formatMoney,
  timeZone,
  onPrint,
}: {
  order: OrderWithItems
  loadingId: string | null
  onAdvance: (id: string, status: Order['status']) => void
  onCancel: (id: string) => void
  amberMinutes: number
  redMinutes: number
  onClick: () => void
  formatMoney: (value: number) => string
  timeZone?: string | null
  onPrint: () => void
}) {
  const scheduledLabel = scheduledBadge(order, timeZone)
  const { minutes, chipClass } = useElapsedTime(order.created_at, amberMinutes, redMinutes)
  const colors = STATUS_COLORS[order.status] ?? STATUS_COLORS['pending']
  const actions = getKitchenOrderActions(order)
  const isLoading = loadingId === order.id
  const StatusIcon = colors.icon

  return (
    <div className={cn(
      "group relative bg-white border border-zinc-100 rounded-[1.25rem] p-6 transition-all duration-500 hover:border-primary hover:shadow-2xl hover:shadow-primary/10 flex flex-col gap-6",
      order.status === 'ready' && "ring-2 ring-green-100"
    )}>
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className={cn("w-10 h-10 rounded-xl flex items-center justify-center transition-colors", colors.bg)}>
            <StatusIcon className={cn("w-5 h-5", colors.badge.split(' ')[1])} />
          </div>
          <div>
            <p className="text-[10px] font-black uppercase tracking-widest text-zinc-400">Order ID</p>
            <p className="text-sm font-black text-zinc-950 font-mono tracking-tight">#{order.id.slice(0, 8)}</p>
          </div>
        </div>
        <div className={cn("px-4 py-1.5 rounded-full text-[10px] font-black uppercase tracking-widest shadow-sm", colors.badge)}>
          {colors.label}
        </div>
      </div>

      {/* Fulfillment badge */}
      {(() => {
        const orderType = (order as any).order_type ?? 'dine_in'
        const cfg = ORDER_TYPE_CONFIG[orderType]
        if (!cfg) return null
        const { badge, label, Icon } = cfg
        return (
          <div className="flex items-center gap-2 -mt-3">
            <span className={cn("inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-widest", badge)}>
              <Icon className="w-3 h-3" />
              {label}
            </span>
            {orderType === 'delivery' && (() => {
              const street = (order as any).delivery_street
              const zip = (order as any).delivery_zipcode
              const city = (order as any).delivery_city
              const display = [street, zip, city].filter(Boolean).join(', ') || (order as any).delivery_address
              return display ? <span className="text-[10px] text-zinc-400 font-medium truncate max-w-[150px]">{display}</span> : null
            })()}
            {(order.check_table_name ?? order.table_name) && (
              // The table is where the food goes: make it the loudest thing on the ticket.
              <span className="text-xs font-black text-white bg-zinc-900 px-2.5 py-0.5 rounded-full tracking-wide">
                {order.check_table_name ?? order.table_name}
              </span>
            )}
          </div>
        )
      })()}

      {scheduledLabel && (
        <div className="-mt-3">
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-black tracking-wide bg-amber-100 text-amber-900">
            <Clock className="w-3.5 h-3.5" />
            {scheduledLabel}
          </span>
        </div>
      )}

      {/* Customer */}
      <div onClick={onClick} className="cursor-pointer space-y-1">
        <h3 className="text-xl font-black text-zinc-950 tracking-tight leading-tight group-hover:text-primary transition-colors">{customerDisplayName(order.customer_name, order.customer_phone)}</h3>
        <p className="text-xs font-bold text-zinc-500">{order.customer_phone}</p>
      </div>

      {/* Items */}
      <div className="flex-1 space-y-3">
        {order.order_items.map((item, i) => (
          <div key={i} className="flex gap-3">
            <span className="shrink-0 w-6 h-6 rounded-lg bg-zinc-50 flex items-center justify-center text-[10px] font-black text-zinc-950 border border-zinc-100">
              {item.quantity}
            </span>
            <div className="min-w-0">
              <p className="text-sm font-bold text-zinc-800 leading-tight truncate">{item.product_name}</p>
              {item.notes && (
                <div className="flex items-center gap-1.5 mt-1">
                  <MessageSquare size={12} className="text-primary shrink-0" />
                  <p className="text-[11px] font-medium text-zinc-500 italic truncate">{item.notes}</p>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Footer */}
      <div className="pt-6 border-t border-zinc-50 flex items-center justify-between">
        <div>
          <p className="text-[10px] font-black uppercase tracking-widest text-zinc-400 mb-0.5">Total</p>
          <p className="text-xl font-black text-zinc-950 tracking-tighter">{formatMoney(order.total)}</p>
          {(order as any).tip_cents > 0 && (
            <p className="text-[10px] font-bold text-zinc-400">tip {formatMoney((order as any).tip_cents / 100)}</p>
          )}
          {(order as any).discount_cents > 0 && (
            <p className="text-[10px] font-bold text-zinc-400">{(order as any).loyalty_points_redeemed > 0 ? 'Reward' : 'discount'} -{formatMoney((order as any).discount_cents / 100)}{(order as any).loyalty_points_redeemed > 0 ? ` (${(order as any).loyalty_points_redeemed} pts)` : (order as any).promo_code ? ` (${(order as any).promo_code})` : ''}</p>
          )}
          {(order as any).tax_cents > 0 && (
            <p className="text-[10px] font-bold text-zinc-400">tax {formatMoney((order as any).tax_cents / 100)}</p>
          )}
        </div>
        <div className={cn("px-4 py-2 rounded-xl flex items-center gap-2 shadow-sm border", chipClass)}>
          <Clock className="w-3.5 h-3.5" />
          <span className="text-xs font-black tracking-widest">{minutes}m</span>
        </div>
      </div>

      {/* Actions */}
      <div className="space-y-2">
        {actions && (
          <button
            onClick={() => onAdvance(order.id, actions.next)}
            disabled={loadingId !== null}
            className="w-full py-4 bg-zinc-950 text-white rounded-full text-xs font-black uppercase tracking-widest hover:bg-primary hover:text-primary-foreground transition-all active:scale-95 disabled:opacity-50 shadow-lg shadow-zinc-950/10"
          >
            {isLoading ? 'Processing...' : actions.label}
          </button>
        )}
        <button
          type="button"
          onClick={onPrint}
          className="w-full py-2 text-[10px] font-black uppercase tracking-widest text-zinc-400 hover:text-zinc-950 transition-colors"
        >
          Print ticket
        </button>
        {actions?.canCancel && (
          <button
            onClick={() => onCancel(order.id)}
            disabled={loadingId !== null}
            className="w-full py-2 text-[10px] font-black uppercase tracking-widest text-zinc-400 hover:text-red-500 transition-colors disabled:opacity-50"
          >
            Cancel Order
          </button>
        )}
      </div>
    </div>
  )
}

export default function OrdersClient({ initialOrders, initialLoadError = null, tenantId, amberThreshold, redThreshold, locations = [], currency = 'USD', locale, timeZone = null, restaurantName = null, canExportContacts = false }: OrdersClientProps) {
  // Render money in the tenant's configured currency (the KDS previously
  // hardcoded "R$" regardless of currency).
  const fmtMoney = (value: number) => {
    try {
      return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(value)
    } catch {
      return `${currency} ${value.toFixed(2)}`
    }
  }
  const [orders, setOrders] = useState(initialOrders)
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null)
  // The order whose 80 mm ticket is being printed (see KitchenTicket.tsx).
  const [printOrder, setPrintOrder] = useState<OrderWithItems | null>(null)
  const clearPrint = useCallback(() => setPrintOrder(null), [])
  const [loadingId, setLoadingId] = useState<string | null>(null)
  const [syncError, setSyncError] = useState(initialLoadError)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [view, setView] = useState<'grid' | 'list'>('grid')
  const [activeFilter, setActiveFilter] = useState<FilterValue>(DEFAULT_FILTER)
  const [orderTypeFilter, setOrderTypeFilter] = useState<'all' | 'dine_in' | 'pickup' | 'delivery'>('all')
  const [locationFilter, setLocationFilter] = useState<'all' | string>('all')
  const [muted, setMuted] = useState(false)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const mutedRef = useRef(false)
  const knownStatusesRef = useRef<Map<string, Order['status']> | null>(null)
  const mutationRef = useRef({ pending: false, revision: 0 })

  useEffect(() => {
    const saved = localStorage.getItem(KDS_VIEW_KEY(tenantId))
    if (saved === 'grid' || saved === 'list') setView(saved)
  }, [tenantId])

  useEffect(() => {
    const saved = localStorage.getItem(KDS_FILTER_KEY(tenantId))
    if (saved === 'pending' || saved === 'preparing' || saved === 'ready' || saved === 'all') {
      setActiveFilter(saved)
    }
  }, [tenantId])

  useEffect(() => {
    const saved = localStorage.getItem(KDS_MUTE_KEY(tenantId))
    if (saved === 'true') setMuted(true)
  }, [tenantId])

  useEffect(() => {
    mutedRef.current = muted
  }, [muted])

  function playBeep() {
    try {
      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioContext()
      }
      const ctx = audioCtxRef.current
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.type = 'sine'
      osc.frequency.value = 880
      gain.gain.setValueAtTime(0.3, ctx.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.1)
      osc.start(ctx.currentTime)
      osc.stop(ctx.currentTime + 0.1)
    } catch {}
  }

  useEffect(() => {
    if (loadingId !== null) return
    let stopped = false
    knownStatusesRef.current ??= new Map(initialOrders.map(order => [order.id, order.status]))
    const stop = startVisiblePolling(async signal => {
      const revision = mutationRef.current.revision
      const superseded = () => stopped || mutationRef.current.pending || mutationRef.current.revision !== revision
      let detail = ''
      try {
        const res = await fetch('/api/orders', { signal, cache: 'no-store' })
        if (!res.ok) {
          const body = res.status === 503 ? await res.json().catch(() => null) : null
          if (typeof body?.error === 'string') detail = body.error
          throw new Error()
        }
        const data = await res.json() as { orders: OrderWithItems[] }
        if (!Array.isArray(data.orders)) throw new Error()
        if (signal.aborted || superseded()) return false

        const known = knownStatusesRef.current
        const arrival = data.orders.some(order => {
          const previous = known?.get(order.id)
          return (order.status === 'pending' && previous === undefined) ||
            (order.status === 'paid' && previous !== 'paid')
        })
        knownStatusesRef.current = new Map(data.orders.map(order => [order.id, order.status]))
        if (arrival && !mutedRef.current) playBeep()
        // Successful responses contain the complete live queue and the bounded history.
        setOrders(data.orders)
        setSelectedOrderId(id => data.orders.some(order => order.id === id && order.status !== 'awaiting_payment') ? id : null)
        setSyncError(null)
        return true
      } catch {
        if (!superseded() && !document.hidden) {
          setSyncError(detail ? `Order sync failed. Showing the last synced orders. ${detail}` : 'Order sync failed. Showing the last synced orders. Retrying automatically.')
        }
        return false
      }
    })
    return () => {
      stopped = true
      stop()
    }
  }, [initialOrders, loadingId])

  function toggleView(next: 'grid' | 'list') {
    setView(next)
    localStorage.setItem(KDS_VIEW_KEY(tenantId), next)
  }

  function selectFilter(next: FilterValue) {
    setActiveFilter(next)
    localStorage.setItem(KDS_FILTER_KEY(tenantId), next)
  }

  function toggleMute() {
    const next = !muted
    setMuted(next)
    localStorage.setItem(KDS_MUTE_KEY(tenantId), String(next))
  }

  const filteredOrders = orders.filter(order => matchesKitchenOrderFilter(order, activeFilter)
    && (orderTypeFilter === 'all' || order.order_type === orderTypeFilter)
    && (locationFilter === 'all' || order.location_id === locationFilter))
  const selectedOrder = orders.find(order => order.id === selectedOrderId)
  const selectedActions = selectedOrder ? getKitchenOrderActions(selectedOrder) : null

  async function updateStatus(orderId: string, status: Order['status']) {
    if (mutationRef.current.pending) return
    mutationRef.current.pending = true
    mutationRef.current.revision++
    setLoadingId(orderId)
    setStatusError(null)
    const failure = `Could not update order #${orderId.slice(0, 8)}.`
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15_000)
    try {
      const res = await fetch(`/api/orders/${orderId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_id: orderId, status }),
        signal: controller.signal,
      })
      if (!res.ok) {
        const body = res.status < 500 ? await res.json().catch(() => null) : null
        setStatusError(typeof body?.error === 'string' ? `${failure} ${body.error}` : failure)
        return
      }
      const data = await res.json()
      const confirmedStatus = data?.status
      if (!isOrderStatus(confirmedStatus)) throw new Error()
      setOrders((prev) =>
        prev.map((o) => (o.id === orderId ? { ...o, status: confirmedStatus } : o))
      )
    } catch {
      setStatusError(failure)
    } finally {
      clearTimeout(timeout)
      mutationRef.current.pending = false
      // Reopen polling immediately, including after a conflict or request failure.
      setLoadingId(null)
    }
  }

  const errorNotice = (syncError || statusError) && (
    <div role="alert" className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-950">
      {syncError && <p>{syncError}</p>}
      {statusError && <p>{statusError}</p>}
    </div>
  )

  return (
    <div className="p-8 w-full space-y-8">
      <WaiterCallsPanel tenantId={tenantId} />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-6 pb-6 border-b border-zinc-100">
        <div>
          <div className="flex items-center gap-2 mb-2">
            <Package className="w-5 h-5 text-primary" />
            <span className="text-[10px] font-black uppercase tracking-[0.3em] text-zinc-400">Kitchen Display</span>
          </div>
          <h1 className="text-3xl font-black text-zinc-950 tracking-tight sm:text-4xl">Orders Queue</h1>
          <p className="text-sm font-bold text-zinc-500 mt-1">Real-time order management and fulfillment</p>
        </div>
        <div className="flex shrink-0 items-center justify-between gap-3 sm:justify-start sm:gap-4">
          <div className="text-right mr-2 hidden sm:block">
            <p className="text-[10px] font-black uppercase tracking-widest text-zinc-400">Volume</p>
            <p className="text-lg font-black text-zinc-950">{filteredOrders.length} {filteredOrders.length === 1 ? 'order' : 'orders'}</p>
          </div>
          <button
            onClick={toggleMute}
            className={cn(
              "p-4 rounded-xl border transition-all duration-300",
              muted 
                ? "bg-zinc-50 text-zinc-400 border-zinc-100" 
                : "bg-primary/10 text-primary border-primary/20 shadow-lg shadow-primary/5"
            )}
            title={muted ? 'Enable notification sound' : 'Mute notifications'}
          >
            {muted ? <BellOff className="w-5 h-5" /> : <Bell className="w-5 h-5" />}
          </button>
          <div className="flex items-center gap-1 bg-zinc-50 border border-zinc-100 p-1.5 rounded-[0.75rem] shadow-sm">
            <button
              onClick={() => toggleView('grid')}
              className={cn(
                "p-2.5 rounded-xl transition-all",
                view === 'grid' ? "bg-zinc-950 text-white shadow-lg" : "text-zinc-400 hover:text-zinc-900"
              )}
            >
              <LayoutGrid className="w-5 h-5" />
            </button>
            <button
              onClick={() => toggleView('list')}
              className={cn(
                "p-2.5 rounded-xl transition-all",
                view === 'list' ? "bg-zinc-950 text-white shadow-lg" : "text-zinc-400 hover:text-zinc-900"
              )}
            >
              <List className="w-5 h-5" />
            </button>
          </div>
        </div>
      </div>

      {!selectedOrder && errorNotice}

      {canExportContacts && (
        <div className="flex justify-end">
          <a href="/api/admin/orders/contacts-export" download className="text-[10px] font-black uppercase tracking-widest text-zinc-500 underline-offset-4 hover:text-zinc-950 hover:underline">
            Download opted-in contacts (CSV)
          </a>
        </div>
      )}

      {/* Filter Chips */}
      <div className="flex gap-2 pb-2 overflow-x-auto no-scrollbar">
        {FILTER_CHIPS.map((chip) => (
          <button
            key={chip.value}
            onClick={() => selectFilter(chip.value)}
            className={cn(
              "flex-shrink-0 text-[10px] font-black uppercase tracking-widest px-6 py-3 rounded-full border transition-all active:scale-95",
              activeFilter === chip.value
                ? "bg-zinc-950 text-white border-zinc-950 shadow-lg shadow-zinc-950/10"
                : "bg-white border-zinc-100 text-zinc-400 hover:border-zinc-300"
            )}
          >
            {chip.label}
          </button>
        ))}
      </div>

      {/* Order type filter */}
      <div className="flex items-center gap-2 pb-2 overflow-x-auto no-scrollbar">
        <span className="flex-shrink-0 text-[10px] font-black text-zinc-400 uppercase tracking-widest">Type</span>
        {(['all', 'dine_in', 'pickup', 'delivery'] as const).map(type => (
          <button
            key={type}
            onClick={() => setOrderTypeFilter(type)}
            className={cn(
              "flex-shrink-0 text-[10px] font-black uppercase tracking-widest px-5 py-2 rounded-full border transition-all active:scale-95",
              orderTypeFilter === type
                ? "bg-zinc-950 text-white border-zinc-950 shadow-lg shadow-zinc-950/10"
                : "bg-white border-zinc-100 text-zinc-400 hover:border-zinc-300"
            )}
          >
            {type === 'all' ? 'All' : type === 'dine_in' ? 'Dine-In' : type === 'pickup' ? 'Pick-Up' : 'Delivery'}
          </button>
        ))}
      </div>

      {/* Location filter — only shown when 2+ locations */}
      {locations.length >= 2 && (
        <div className="flex items-center gap-2 pb-2 overflow-x-auto no-scrollbar">
          <Building2 className="flex-shrink-0 w-3.5 h-3.5 text-zinc-400" />
          <span className="flex-shrink-0 text-[10px] font-black text-zinc-400 uppercase tracking-widest">Branch</span>
          <button
            onClick={() => setLocationFilter('all')}
            className={cn(
              "flex-shrink-0 text-[10px] font-black uppercase tracking-widest px-5 py-2 rounded-full border transition-all active:scale-95",
              locationFilter === 'all'
                ? "bg-zinc-950 text-white border-zinc-950 shadow-lg shadow-zinc-950/10"
                : "bg-white border-zinc-100 text-zinc-400 hover:border-zinc-300"
            )}
          >
            All
          </button>
          {locations.map(loc => (
            <button
              key={loc.id}
              onClick={() => setLocationFilter(loc.id)}
              className={cn(
                "flex-shrink-0 text-[10px] font-black uppercase tracking-widest px-5 py-2 rounded-full border transition-all active:scale-95",
                locationFilter === loc.id
                  ? "bg-zinc-950 text-white border-zinc-950 shadow-lg shadow-zinc-950/10"
                  : "bg-white border-zinc-100 text-zinc-400 hover:border-zinc-300"
              )}
            >
              {loc.name}
            </button>
          ))}
        </div>
      )}

      {filteredOrders.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 text-center bg-zinc-50 rounded-[1.5rem] border border-dashed border-zinc-200">
          <div className="w-20 h-20 bg-white rounded-2xl flex items-center justify-center shadow-sm mb-6">
            <Package className="w-10 h-10 text-zinc-200" />
          </div>
          <h3 className="text-xl font-black text-zinc-950 mb-2">{syncError ? 'No orders to show until sync recovers' : 'Queue is clear'}</h3>
          {!syncError && <p className="text-sm text-zinc-500 max-w-xs mx-auto font-medium">All caught up! New orders will appear here automatically.</p>}
        </div>
      ) : view === 'grid' ? (
        <div className="grid grid-cols-1 gap-4 sm:gap-6 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {filteredOrders.map((order) => (
            <OrderCard
              key={order.id}
              order={order}
              loadingId={loadingId}
              onAdvance={updateStatus}
              onCancel={(id) => updateStatus(id, 'cancelled')}
              amberMinutes={amberThreshold}
              redMinutes={redThreshold}
              onClick={() => setSelectedOrderId(order.id)}
              formatMoney={fmtMoney}
              timeZone={timeZone}
              onPrint={() => setPrintOrder(order)}
            />
          ))}
        </div>
      ) : (
        <div className="bg-white border border-zinc-100 rounded-[1.5rem] overflow-hidden shadow-sm">
          <div className="overflow-x-auto">
            <table className="min-w-[900px] w-full text-left">
              <thead>
                <tr className="bg-zinc-50 border-b border-zinc-100">
                  <th className="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-zinc-400">Order ID</th>
                  <th className="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-zinc-400">Customer</th>
                  <th className="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-zinc-400 text-center">Volume</th>
                  <th className="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-zinc-400">Total</th>
                  <th className="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-zinc-400">Status</th>
                  <th className="px-8 py-5 text-[10px] font-black uppercase tracking-widest text-zinc-400 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-50">
                {filteredOrders.map((order) => {
                  const colors = STATUS_COLORS[order.status] ?? STATUS_COLORS['pending']
                  const StatusIcon = colors.icon
                  return (
                    <tr
                      key={order.id}
                      className="group hover:bg-zinc-50/50 transition-colors cursor-pointer"
                      onClick={() => setSelectedOrderId(order.id)}
                    >
                      <td className="px-8 py-6">
                        <span className="font-mono text-xs font-black text-zinc-400 group-hover:text-primary transition-colors">#{order.id.slice(0, 8)}</span>
                      </td>
                      <td className="px-8 py-6">
                        <p className="text-sm font-black text-zinc-950 tracking-tight">{customerDisplayName(order.customer_name, order.customer_phone)}</p>
                        <p className="text-[10px] font-bold text-zinc-500">{order.customer_phone}</p>
                      </td>
                      <td className="px-8 py-6 text-center">
                        <span className="inline-flex items-center justify-center w-8 h-8 rounded-xl bg-zinc-100 text-xs font-black text-zinc-950">
                          {order.order_items?.length ?? 0}
                        </span>
                      </td>
                      <td className="px-8 py-6">
                        <span className="text-sm font-black text-zinc-950 tracking-tight">{fmtMoney(order.total)}</span>
                      </td>
                      <td className="px-8 py-6">
                        <div className={cn("inline-flex items-center gap-2 px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-widest", colors.badge)}>
                          <StatusIcon className="w-3 h-3" />
                          {colors.label}
                        </div>
                      </td>
                      <td className="px-8 py-6 text-right">
                        <button className="p-3 rounded-full bg-zinc-950 text-white hover:bg-primary hover:text-primary-foreground transition-all shadow-lg shadow-zinc-950/10">
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Details Modal */}
      {selectedOrder && (
        <ModalPortal onClose={() => setSelectedOrderId(null)}>
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/40 p-3 backdrop-blur-sm sm:p-4" onClick={() => setSelectedOrderId(null)}>
          <div role="dialog" aria-modal="true" aria-label="Order details" className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl sm:max-h-[calc(100dvh-2rem)] sm:rounded-[1.5rem]" onClick={e => e.stopPropagation()}>
            <div className="flex shrink-0 items-center justify-between border-b border-zinc-100 bg-zinc-50/50 px-4 py-4 sm:px-10 sm:py-8">
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 rounded-[1.25rem] bg-zinc-950 flex items-center justify-center text-primary shadow-xl shadow-zinc-950/10">
                  <Package className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="text-xl font-black text-zinc-950 tracking-tight sm:text-2xl">Order Details</h2>
                  <p className="text-[10px] font-bold text-zinc-500 uppercase tracking-[0.2em] mt-0.5">Reference #{selectedOrder.id.slice(0, 8)}</p>
                </div>
              </div>
              <button onClick={() => setSelectedOrderId(null)} className="p-3 hover:bg-zinc-100 rounded-full transition-colors"><X className="w-6 h-6 text-zinc-400" /></button>
            </div>
            
            <div className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain p-4 custom-scrollbar sm:space-y-10 sm:p-10">
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 sm:gap-10">
                <div className="space-y-6">
                  <div>
                    <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest mb-1.5 block">Customer</label>
                    <p className="text-lg font-black text-zinc-950 tracking-tight">{customerDisplayName(selectedOrder.customer_name, selectedOrder.customer_phone)}</p>
                    <p className="text-xs font-bold text-zinc-500">{selectedOrder.customer_phone}</p>
                  </div>
                  <div>
                    <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest mb-1.5 block">Timeline</label>
                    <div className="flex items-center gap-2 text-sm font-bold text-zinc-600">
                      <Clock className="w-4 h-4" />
                      {new Date(selectedOrder.created_at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}
                    </div>
                  </div>
                  {scheduledBadge(selectedOrder, timeZone) && (
                    <div>
                      <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest mb-1.5 block">Scheduled for</label>
                      <p className="text-sm font-black text-amber-900">{scheduledBadge(selectedOrder, timeZone)}</p>
                    </div>
                  )}
                  {(selectedOrder.check_table_name ?? selectedOrder.table_name) && (
                    <div>
                      <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest mb-1.5 block">Table</label>
                      <p className="text-sm font-bold text-zinc-900">{selectedOrder.check_table_name ?? selectedOrder.table_name}</p>
                    </div>
                  )}
                  {(selectedOrder as any).order_type === 'delivery' && (() => {
                    const street = (selectedOrder as any).delivery_street
                    const complement = (selectedOrder as any).delivery_complement
                    const zip = (selectedOrder as any).delivery_zipcode
                    const city = (selectedOrder as any).delivery_city
                    const notes = (selectedOrder as any).delivery_notes
                    const fallback = (selectedOrder as any).delivery_address
                    if (!street && !fallback) return null
                    return (
                      <div>
                        <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest mb-1.5 block">Delivery Address</label>
                        <div className="space-y-0.5 text-sm font-bold text-zinc-700">
                          {street ? (
                            <>
                              <p>{street}{complement ? `, ${complement}` : ''}</p>
                              {(zip || city) && <p className="text-xs text-zinc-500">{[zip, city].filter(Boolean).join(' — ')}</p>}
                            </>
                          ) : (
                            <p>{fallback}</p>
                          )}
                          {notes && <p className="text-xs text-zinc-400 italic">{notes}</p>}
                        </div>
                      </div>
                    )
                  })()}
                </div>
                <div className="space-y-6">
                  <div>
                    <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest mb-1.5 block">Status</label>
                    <div className={cn("inline-flex items-center gap-2 px-4 py-2 rounded-full text-[10px] font-black uppercase tracking-widest shadow-sm", STATUS_COLORS[selectedOrder.status]?.badge)}>
                      {selectedOrder.status}
                    </div>
                  </div>
                  <div>
                    <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest mb-1.5 block">Total Value</label>
                    <p className="text-2xl font-black text-zinc-950 tracking-tighter">{fmtMoney(selectedOrder.total)}</p>
                    {(selectedOrder as any).tip_cents > 0 && (
                      <p className="text-xs font-bold text-zinc-500 mt-0.5">incl. tip {fmtMoney((selectedOrder as any).tip_cents / 100)}</p>
                    )}
                    {(selectedOrder as any).discount_cents > 0 && (
                      <p className="text-xs font-bold text-zinc-500 mt-0.5">{(selectedOrder as any).loyalty_points_redeemed > 0 ? 'Reward' : 'Discount'} -{fmtMoney((selectedOrder as any).discount_cents / 100)}{(selectedOrder as any).loyalty_points_redeemed > 0 ? ` (${(selectedOrder as any).loyalty_points_redeemed} pts)` : (selectedOrder as any).promo_code ? ` (${(selectedOrder as any).promo_code})` : ''}</p>
                    )}
                    {(selectedOrder as any).tax_cents > 0 && (
                      <p className="text-xs font-bold text-zinc-500 mt-0.5">Tax {fmtMoney((selectedOrder as any).tax_cents / 100)}</p>
                    )}
                  </div>
                </div>
              </div>

              {selectedOrder.notes && (
                <div className="bg-amber-50 border border-amber-100 rounded-[1rem] p-6 flex gap-4">
                  <AlertCircle className="w-6 h-6 text-amber-500 shrink-0" />
                  <div>
                    <p className="text-[10px] font-black text-amber-600 uppercase tracking-widest mb-1">Global Instructions</p>
                    <p className="text-sm font-medium text-amber-900 leading-relaxed">{selectedOrder.notes}</p>
                  </div>
                </div>
              )}

              <div className="space-y-4">
                <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest mb-2 block">Order Composition</label>
                <div className="space-y-3">
                  {selectedOrder.order_items?.map((item, idx) => (
                    <div key={idx} className="bg-zinc-50 rounded-[1rem] p-6 border border-zinc-100 group hover:border-primary/30 transition-all">
                      <div className="flex justify-between items-start mb-3">
                        <div className="flex items-center gap-3">
                          <span className="w-8 h-8 rounded-xl bg-white border border-zinc-200 flex items-center justify-center text-xs font-black text-zinc-950">{item.quantity}x</span>
                          <span className="text-base font-black text-zinc-950 tracking-tight">{item.product_name}</span>
                        </div>
                        <span className="text-sm font-black text-zinc-950 tracking-tight">{fmtMoney(item.unit_price * item.quantity)}</span>
                      </div>

                      {/* Choices (size, flavours, add-ons) as the server priced them. */}
                      {item.selected_options && typeof item.selected_options === 'object' && Object.keys(item.selected_options).length > 0 && (
                        <ul className="mb-3 space-y-1">
                          {Object.entries(item.selected_options as Record<string, unknown>).map(([group, choice]) => (
                            <li key={group} className="text-[12px] font-bold text-zinc-700">
                              <span className="text-zinc-400">{group}:</span> {String(choice)}
                            </li>
                          ))}
                        </ul>
                      )}

                      {item.notes && (
                        <div className="flex items-start gap-2 bg-white rounded-xl p-3 border border-zinc-100 mb-3">
                          <MessageSquare className="w-3.5 h-3.5 text-primary mt-0.5 shrink-0" />
                          <p className="text-[11px] font-medium text-zinc-500 italic">{item.notes}</p>
                        </div>
                      )}

                      {item.ingredient_modifications && (() => {
                        const mods = item.ingredient_modifications
                        if (mods.removed.length === 0 && mods.extras.length === 0 && mods.added.length === 0) return null
                        return (
                          <div className="flex flex-wrap gap-2 pt-2">
                            {mods.removed.map(r => (
                              <span key={r.ingredient_id} className="text-[9px] font-black uppercase px-2.5 py-1 bg-red-50 text-red-600 rounded-lg border border-red-100 flex items-center gap-1.5"><X className="w-3 h-3" /> NO {r.name}</span>
                            ))}
                            {mods.extras.map(e => (
                              <span key={e.ingredient_id} className="text-[9px] font-black uppercase px-2.5 py-1 bg-amber-50 text-amber-600 rounded-lg border border-amber-100 flex items-center gap-1.5"><Plus className="w-3 h-3" /> {e.qty}x {e.name}</span>
                            ))}
                            {mods.added.map(a => (
                              <span key={a.ingredient_id} className="text-[9px] font-black uppercase px-2.5 py-1 bg-green-50 text-green-600 rounded-lg border border-green-100 flex items-center gap-1.5"><Check className="w-3 h-3" /> ADD {a.name}</span>
                            ))}
                          </div>
                        )
                      })()}
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {errorNotice && <div className="shrink-0 px-4 pb-4 sm:px-10">{errorNotice}</div>}
            <div className="flex shrink-0 flex-col gap-3 border-t border-zinc-100 bg-zinc-50/50 p-4 sm:flex-row sm:gap-4 sm:p-10">
              {selectedActions && (
                <button
                  onClick={() => updateStatus(selectedOrder.id, selectedActions.next)}
                  disabled={loadingId !== null}
                  className="min-h-12 flex-1 rounded-full bg-zinc-950 px-4 py-3 text-sm font-black uppercase tracking-widest text-white shadow-xl shadow-zinc-950/10 transition-colors hover:bg-primary hover:text-primary-foreground disabled:opacity-50 sm:py-5"
                >
                  {loadingId === selectedOrder.id ? 'Processing...' : selectedActions.label}
                </button>
              )}
              <button
                type="button"
                onClick={() => setPrintOrder(selectedOrder)}
                className="min-h-12 rounded-full px-6 py-3 text-sm font-black uppercase tracking-widest text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-950 sm:px-10 sm:py-5"
              >
                Print
              </button>
              {selectedActions?.canCancel && (
                <button
                  onClick={() => updateStatus(selectedOrder.id, 'cancelled')}
                  disabled={loadingId !== null}
                  className="min-h-12 rounded-full px-6 py-3 text-sm font-black uppercase tracking-widest text-zinc-400 transition-colors hover:bg-red-50 hover:text-red-500 disabled:opacity-50 sm:px-10 sm:py-5"
                >
                  Cancel Order
                </button>
              )}
            </div>
          </div>
        </div>
        </ModalPortal>
      )}
      {printOrder && <PrintTicket order={printOrder} restaurantName={restaurantName} timeZone={timeZone} formatMoney={fmtMoney} locale={locale} onDone={clearPrint} />}
    </div>
  )
}
