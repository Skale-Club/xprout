'use client'

import PanelPlatformBrand from '@/components/branding/PanelPlatformBrand'

import { BRAND_NAME } from '@/lib/brand'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { cn } from '@/lib/utils'
import { createClient } from '@/lib/supabase/client'
import { useRouter } from 'next/navigation'
import type { Menu, UserRole } from '@/types/database'
import { NO_CAPABILITIES, type TenantCapabilities } from '@/lib/service-modes'
import {
  LayoutDashboard,
  ClipboardList,
  FolderOpen,
  UtensilsCrossed,
  Package,
  Store,
  CreditCard,
  Palette,
  QrCode,
  Key,
  Users,
  Settings,
  ChevronDown,
  ExternalLink,
  LogOut,
  Salad,
  Newspaper,
  Globe,
  Building2,
  Bot,
  Sparkles,
  History,
  Inbox,
  Search,
  BarChart3,
  LayoutTemplate,
  ConciergeBell,
  Tag,
} from 'lucide-react'

import { usePlayMode } from '@/lib/google-play/play-mode-context'

const mainItems = [
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/analytics', label: 'Analytics', icon: BarChart3 },
  { href: '/menus', label: 'Menus', icon: ClipboardList },
  { href: '/menu/categories', label: 'Categories', icon: FolderOpen },
  { href: '/menu/products', label: 'Products', icon: UtensilsCrossed },
]

const adminPanelItems = [
  { href: '/settings/store', label: 'Store', icon: Store },
  { href: '/settings/pos', label: 'POS integrations', icon: Building2 },
  { href: '/settings/locations', label: 'Locations', icon: Building2 },
  { href: '/settings/promo-codes', label: 'Promo codes', icon: Tag },
  { href: '/settings/subscription', label: 'Subscription', icon: CreditCard },
  { href: '/settings/branding', label: 'Branding', icon: Palette },
  { href: '/settings/menu-display', label: 'Menu display', icon: LayoutTemplate },
  { href: '/settings/seo', label: 'SEO', icon: Search },
  { href: '/settings/chat', label: 'AI Chat', icon: Bot },
  { href: '/settings/ai', label: 'AI & billing', icon: Sparkles },
  { href: '/settings/qrcode', label: 'QR Code', icon: QrCode },
  { href: '/settings/password', label: 'Change Password', icon: Key },
  { href: '/settings/staff', label: 'Staff', icon: Users },
  { href: '/settings/activity', label: 'Activity', icon: History },
]

type SidebarMenu = Pick<Menu, 'id' | 'name' | 'slug' | 'is_active' | 'is_default'> & { staging_of?: string | null; replaced_at?: string | null }

export default function AdminSidebar({
  tenantName,
  tenantSlug,
  role,
  appName = BRAND_NAME,
  logoUrl,
  menus = [],
  activeMenuId = null,
  capabilities = NO_CAPABILITIES,
  chatAvailable = false,
  ownedAuth = false,
  cashRegister = false,
}: {
  tenantName: string
  tenantSlug?: string
  role: UserRole
  appName?: string
  logoUrl?: string | null
  menus?: SidebarMenu[]
  activeMenuId?: string | null
  /** What this restaurant can do right now (getTenantCapabilities). Decides
   *  Orders, Waiter app, Ingredients and Blog. */
  capabilities?: TenantCapabilities
  /** The AI chat add-on is available on the plan: Chat Inbox and Settings > AI Chat. */
  chatAvailable?: boolean
  ownedAuth?: boolean
  cashRegister?: boolean
}) {
  const playMode = usePlayMode()
  const pathname = usePathname()
  const router = useRouter()
  const supabase = ownedAuth ? null : createClient()
  const isInSettings = pathname.startsWith('/settings')
  const [panelOpen, setPanelOpen] = useState(isInSettings)
  const [selectedMenuId, setSelectedMenuId] = useState<string | null>(activeMenuId)
  const [menuLoading, setMenuLoading] = useState(false)
  const isStaff = role === 'store-staff'

  const ordersItem = { href: '/orders', label: 'Orders', icon: Package }
  const chatInboxItem = { href: '/chat-inbox', label: 'Chat Inbox', icon: Inbox }
  const ingredientItem = { href: '/menu/ingredients', label: 'Ingredients', icon: Salad }
  const blogItem = { href: '/posts', label: 'Blog', icon: Newspaper }
  const websiteItem = { href: '/website', label: 'Website', icon: Globe }
  const waiterItem = tenantSlug ? { href: `/${tenantSlug}/waiter`, label: 'Waiter app', icon: ConciergeBell } : null
  const visibleMainItems = [
    ...mainItems,
    ...(capabilities.kds ? [ordersItem] : []),
    ...(cashRegister ? [{ href: '/orders/register', label: 'Cash register', icon: CreditCard }] : []),
    ...(chatAvailable ? [chatInboxItem] : []),
    ...(capabilities.waiterOrdering && waiterItem ? [waiterItem] : []),
    ...(capabilities.ingredientCustomization ? [ingredientItem] : []),
    ...(capabilities.plan.blog ? [blogItem] : []),
    ...(capabilities.plan.blog && !isStaff ? [websiteItem] : []),
  ].filter(item => isStaff ? item.href !== '/menus' : true)
  const visibleAdminPanelItems = (isStaff
    ? adminPanelItems.filter((item) => item.href === '/settings/qrcode' || item.href === '/settings/password')
    : adminPanelItems
  ).filter(item => item.href !== '/settings/chat' || chatAvailable)
    .filter(item => !playMode || item.href !== '/settings/subscription')
    .map(item => {
      if (ownedAuth && item.href === '/settings/password') return { ...item, href: '/identity', label: 'Account access' }
      if (playMode && item.href === '/settings/ai') return { ...item, label: 'AI usage' }
      return item
    })

  useEffect(() => {
    setSelectedMenuId(activeMenuId)
  }, [activeMenuId])

  const activeMenu = menus.find(menu => menu.id === selectedMenuId) ?? menus.find(menu => menu.is_default) ?? menus[0]
  const menuPublicPath = tenantSlug
    ? `/${tenantSlug}${activeMenu ? `/${activeMenu.slug}` : ''}`
    : null

  async function handleSelectMenu(menuId: string) {
    setSelectedMenuId(menuId)
    setMenuLoading(true)
    await fetch('/api/admin/menus/select', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ menu_id: menuId }),
    })
    router.refresh()
    setMenuLoading(false)
  }

  async function handleLogout() {
    await supabase?.auth.signOut()
    router.push('/auth/login')
  }

  return (
    <aside className="flex h-full w-full flex-col border-r border-zinc-800 bg-zinc-950 text-zinc-400">
      <div className="border-b border-zinc-800/50 border-t-2 border-t-platform-brand-accent p-6 pr-16 lg:pr-6">
        {/* The restaurant's identity leads its own panel; the platform signs the footer. */}
        <p className="text-lg font-black text-white truncate tracking-tight">{tenantName}</p>
        
        {menus.length > 0 && (
          <div className="mt-4">
            <label className="block text-[14px] font-bold text-zinc-400 mb-1.5 ml-1">Active menu</label>
            <div className="relative">
              <select
                value={selectedMenuId ?? ''}
                onChange={(e) => void handleSelectMenu(e.target.value)}
                disabled={menuLoading}
                className="w-full pl-3 pr-8 py-2 rounded-lg border border-zinc-800 text-xs font-bold text-zinc-300 bg-zinc-900 focus:outline-none focus:ring-2 focus:ring-primary appearance-none cursor-pointer transition-all hover:border-primary/50"
              >
                {menus.map((menu) => (
                  <option key={menu.id} value={menu.id}>
                    {menu.name}{menu.is_default ? ' (default)' : ''}{menu.staging_of ? (menu.replaced_at ? ' (previous version)' : ' (staging)') : !menu.is_active ? ' (off)' : ''}
                  </option>
                ))}
              </select>
              <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-zinc-500">
                <ChevronDown className="w-3 h-3" />
              </div>
            </div>
          </div>
        )}
      </div>

      <nav className="flex-1 p-4 space-y-1 overflow-y-auto">
        {visibleMainItems.map(({ href, label, icon: Icon }) => {
          const active = pathname.startsWith(href)
          return (
            <Link
              key={href}
              href={href}
              className={cn(
                'group flex min-h-11 items-center gap-3 px-4 py-2.5 rounded-lg text-sm font-bold transition-[background-color,color,scale] duration-150 active:scale-[0.98]',
                active
                  ? 'bg-primary text-primary-foreground'
                  : 'text-zinc-400 hover:bg-zinc-900 hover:text-white'
              )}
            >
              <Icon className={cn('w-4 h-4 transition-transform group-hover:scale-110', active ? 'text-primary-foreground' : 'text-zinc-500 group-hover:text-primary')} />
              {label}
            </Link>
          )
        })}

        {/* Admin Panel collapsible */}
        <div className="pt-2">
          <button
            onClick={() => setPanelOpen(o => !o)}
            className={cn(
              'w-full group flex min-h-11 items-center justify-between gap-3 px-4 py-2.5 rounded-lg text-sm font-bold transition-[background-color,color,scale] duration-150 active:scale-[0.98]',
              isInSettings 
                ? 'bg-zinc-900 text-white' 
                : 'text-zinc-400 hover:bg-zinc-900 hover:text-white'
            )}
          >
            <span className="flex items-center gap-3">
              <Settings className={cn('w-4 h-4', isInSettings ? 'text-primary' : 'text-zinc-500')} />
              Admin Panel
            </span>
            <ChevronDown className={cn('w-3.5 h-3.5 transition-transform duration-300', panelOpen ? 'rotate-180' : '')} />
          </button>

          {panelOpen && (
            <div className="mt-1 ml-4 pl-4 border-l border-zinc-800 space-y-1">
              {visibleAdminPanelItems.map(({ href, label, icon: Icon }) => {
                const active = pathname.startsWith(href)
                return (
                  <Link
                    key={href}
                    href={href}
                    className={cn(
                      'group flex min-h-10 items-center gap-3 px-3 py-2 rounded-lg text-sm font-bold transition-[color,scale] duration-150 active:scale-[0.98]',
                      active
                        ? 'text-primary'
                        : 'text-zinc-500 hover:text-white'
                    )}
                  >
                    <Icon className={cn('w-4 h-4 transition-all', active ? 'text-primary scale-110' : 'text-zinc-600 group-hover:text-primary')} />
                    {label}
                  </Link>
                )
              })}
            </div>
          )}
        </div>
      </nav>

      <div className="space-y-1 border-t border-zinc-800/50 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {menuPublicPath && (
          <a 
            href={menuPublicPath} 
            target="_blank" 
            rel="noopener noreferrer"
            className="w-full flex items-center gap-3 px-4 py-2.5 rounded-lg text-sm font-bold text-zinc-500 hover:bg-zinc-900 hover:text-white transition-all"
          >
            <ExternalLink className="w-4 h-4 text-zinc-500" />
            View active menu
          </a>
        )}
        {ownedAuth ? <form action="/api/auth/signout" method="post"><button type="submit"
          className="w-full flex items-center gap-3 px-4 py-2.5 rounded-lg text-sm font-bold text-zinc-500 hover:bg-red-500/10 hover:text-red-500 transition-all group">
          <LogOut className="w-4 h-4 text-zinc-500 group-hover:text-red-500 transition-colors" />Sign out
        </button></form> : <button
          onClick={handleLogout}
          className="w-full flex items-center gap-3 px-4 py-2.5 rounded-lg text-sm font-bold text-zinc-500 hover:bg-red-500/10 hover:text-red-500 transition-all group"
        >
          <LogOut className="w-4 h-4 text-zinc-500 group-hover:text-red-500 transition-colors" />
          Sign out
        </button>}
        <Link href={playMode ? "/dashboard" : "/"} aria-label={`Powered by ${appName}`} className="flex min-h-11 items-center gap-1 pl-4 text-[10px] font-bold uppercase tracking-[0.12em] text-zinc-500 transition-colors hover:text-white">
          <span aria-hidden="true" className="whitespace-nowrap">Powered by</span>
          <PanelPlatformBrand appName={appName} logoUrl={logoUrl} tone="ivory" placement="credit" />
        </Link>
      </div>
    </aside>
  )
}
