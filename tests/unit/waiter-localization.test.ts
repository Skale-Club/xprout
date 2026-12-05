import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import WaiterPage from '@/app/(public)/[slug]/waiter/WaiterPage'
import { waiterPresentation } from '@/app/(public)/[slug]/waiter/waiter-copy'
import { NO_CAPABILITIES } from '@/lib/service-modes'

const location = { id: 'branch', name: 'Centro' }
const props: ComponentProps<typeof WaiterPage> = {
  slug: 'restaurant', actorId: 'waiter', tenantId: 'restaurant', tenantName: 'Restaurante',
  tables: [{ id: 'table', name: 'Mesa 1', position: 0, location_id: location.id }],
  categories: [], products: [], optionGroupsByProductId: {}, capabilities: NO_CAPABILITIES,
  activeOrders: null, locations: [location], counterLocationIds: [location.id], currency: 'BRL', primaryColor: '#123456',
}

describe('waiter locale and currency', () => {
  it('shows Portuguese controls, table status and register links when the restaurant opts in', () => {
    const html = renderToStaticMarkup(createElement(WaiterPage, { ...props, locale: 'pt-BR' }))
    expect(html).toContain('lang="pt-BR"')
    expect(html).toContain('Nova venda no balcão')
    expect(html).toContain('Abrir caixa')
    expect(html).toContain('aria-description="Livre"')
    expect(html).toContain('As mesas não estão sendo atualizadas.')
    const selection = renderToStaticMarkup(createElement(WaiterPage, { ...props, locale: 'pt-BR', locations: [location, { id: 'other', name: 'Norte' }] }))
    expect(selection).toContain('Selecione uma unidade')
  })

  it('keeps the established English default when no locale is passed', () => {
    const html = renderToStaticMarkup(createElement(WaiterPage, props))
    expect(html).toContain('lang="en-US"')
    expect(html).toContain('New counter sale')
    expect(html).toContain('aria-description="Free"')
  })

  it('formats reais and gives the waiter actionable recovery and branch messages', () => {
    const { copy, lang, price } = waiterPresentation('pt-BR', 'BRL')
    expect(lang).toBe('pt')
    expect(price(1234.5)).toMatch(/^R\$\s1\.234,50$/)
    expect(waiterPresentation('en-US', 'USD').price(1234.5)).toBe('$1,234.50')
    expect(copy.recover).toBe('Recuperar pedido')
    expect(copy.orderNotSent('This table belongs to another location', 400)).toBe('Pedido não enviado. A mesa pertence a outra unidade.')
    expect(copy.orderNotSent('Too many requests. Please slow down.', 429)).toBe('Pedido não enviado. Aguarde um momento e tente novamente.')
    expect(copy.itemCount(2)).toBe('2 itens')
    expect(copy.addProduct('Feijoada')).toBe('Adicionar Feijoada')
  })
})
