import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { guestTableCheckPath, WaiterTableCheck } from '@/app/(public)/[slug]/waiter/WaiterTableCheck'
import { waiterPresentation } from '@/app/(public)/[slug]/waiter/waiter-copy'

const baseState: ComponentProps<typeof WaiterTableCheck>['state'] = {
  check: null, ready: true, failed: false, result: null, busy: false, operation: null,
  changing: { current: false }, change: vi.fn(), refresh: vi.fn(),
}
const openCheck = {
  id: 'check-1', tableId: 'table-1', locationId: 'branch-1', currency: 'BRL',
  totalMinor: 1250, paidMinor: 250, dueMinor: 1000, closedAt: null, token: 'current-token',
}

const tables = [
  { id: 'table-1', name: 'Mesa de origem', location_id: 'branch-1' },
  { id: 'table-2', name: 'Mesa 2', location_id: 'branch-1' },
  { id: 'table-3', name: 'Mesa inativa', location_id: 'branch-1', is_active: false },
  { id: 'table-4', name: 'Mesa da outra unidade', location_id: 'branch-2' },
  { id: 'table-5', name: 'Mesa sem unidade' },
]

function renderCheck(state: Partial<typeof baseState>, orderBusy = false, registerEnabled = true, hasDraft = false) {
  const { copy, lang } = waiterPresentation('pt-BR', 'BRL')
  return renderToStaticMarkup(createElement(WaiterTableCheck, {
    state: { ...baseState, ...state }, orderBusy, registerEnabled, hasDraft, tables, slug: 'restaurant', copy, lang,
  }))
}

describe('waiter shared check', () => {
  it('puts the rotating guest token in the fragment and keeps the table and location in the query', () => {
    const path = guestTableCheckPath('restaurant', 'table-1', 'branch-1', 'token +/?')
    const url = new URL(path, 'https://restaurant.example')
    expect(url.pathname).toBe('/restaurant')
    expect(Object.fromEntries(url.searchParams)).toEqual({ table: 'table-1', location: 'branch-1' })
    expect(url.hash).toBe('#table-check=token%20%2B%2F%3F')
  })

  it('shows the balance, current guest links and the scoped cash register link', () => {
    const html = renderCheck({ check: openCheck })
    expect(html).toContain('Saldo a pagar')
    expect(html).toMatch(/R\$\s10,00/)
    expect(html).toContain('Copiar link para clientes')
    expect(html).toContain('Mostrar QR code para clientes')
    expect(html).toContain('/restaurant?table=table-1&amp;location=branch-1#table-check=current-token')
    expect(html).toContain('/orders/register?location=branch-1&amp;check=check-1')
    expect(html).not.toContain('Encerrar comanda')
    expect(renderCheck({ check: openCheck }, false, false)).not.toContain('/orders/register?')
  })

  it('offers closure only after the balance is paid and disables it during order submission', () => {
    const check = { ...openCheck, paidMinor: 1250, dueMinor: 0 }
    expect(renderCheck({ check })).toContain('Encerrar comanda')
    expect(renderCheck({ check }, true)).toMatch(/<button[^>]+disabled=""[^>]*>Encerrar comanda/)
  })

  it('offers opening and explains separate rounds only when a check is confirmed absent', () => {
    expect(renderCheck({})).toContain('Abrir comanda')
    expect(renderCheck({})).toContain('Os pedidos são enviados separadamente')
    const unavailable = renderCheck({ ready: false, failed: true })
    expect(unavailable).toContain('Tentar novamente')
    expect(unavailable).not.toContain('Abrir comanda')
  })

  it('offers only other active assigned tables at the same location and protects an unsent draft', () => {
    const html = renderCheck({ check: openCheck })
    expect(html).toContain('Mesa de destino')
    expect(html).toContain('<option value="table-2">Mesa 2</option>')
    expect(html).not.toContain('Mesa de origem')
    expect(html).not.toContain('Mesa inativa')
    expect(html).not.toContain('Mesa da outra unidade')
    expect(html).not.toContain('Mesa sem unidade')
    const draft = renderCheck({ check: openCheck }, false, true, true)
    expect(draft).toContain('<fieldset disabled=""')
    expect(draft).toContain('Envie ou limpe este pedido antes de transferir a comanda.')
  })

  it('hides the old guest link and disallows a second transfer while moving or after success', () => {
    const pending = renderCheck({ check: openCheck, ready: false, busy: true, operation: 'transfer' })
    expect(pending).toContain('Transferindo comanda…')
    expect(pending).not.toContain('current-token')
    expect(pending).not.toContain('Transferir comanda')
    const moved = renderCheck({ result: { type: 'transferred', selection: 1, destinationName: 'Mesa 2' } })
    expect(moved).toContain('Comanda transferida para Mesa 2.')
    expect(moved).not.toContain('current-token')
    const failure = renderCheck({ check: openCheck, result: { type: 'transfer-failed', selection: 1 } })
    expect(failure).toContain('Não foi possível confirmar a transferência.')
  })
})
