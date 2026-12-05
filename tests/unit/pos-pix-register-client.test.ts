import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import RegisterClient from '@/app/(admin)/orders/register/RegisterClient'
import { pixActions, readPixSnapshot } from '@/app/(admin)/orders/register/PixRegister'

const orderId = '2def159d-e73a-4332-8d71-b08fa8218123'
const validPayload = 'XPROUT-PIX-TEST:pxs_1234567890abcdef1234567890abcdef'
const expiresAt = '2030-01-02T12:00:00.000Z'
const reserved = { orderId, amountMinor: 1925, state: 'reserved', payload: null, expiresAt: null, confirmedAt: null }
const pending = { ...reserved, state: 'pending', payload: validPayload, expiresAt }

describe('simulated Pix register', () => {
  it('mounts the independent Pix panel only at an enabled branch', () => {
    const props = {
      locations: [{ id: 'pilot', name: 'Unidade piloto' }, { id: 'cash-only', name: 'Outra unidade' }],
      currency: 'BRL', canManage: false, recoveryScope: 'test', pixLocationIds: ['pilot'],
    }
    const pilot = renderToStaticMarkup(createElement(RegisterClient, { ...props, initialLocationId: 'pilot' }))
    const other = renderToStaticMarkup(createElement(RegisterClient, { ...props, initialLocationId: 'cash-only' }))
    expect(pilot).toContain('Pagamentos por Pix simulado')
    expect(pilot).toContain('Use este QR Code de teste apenas no simulador local.')
    expect(other).not.toContain('Pagamentos por Pix simulado')
  })

  it('shows the test scope in the English register', () => {
    const html = renderToStaticMarkup(createElement(RegisterClient, {
      locations: [{ id: 'pilot', name: 'Test branch' }], currency: 'BRL', locale: 'en-US', canManage: false,
      recoveryScope: 'test', pixLocationIds: ['pilot'],
    }))
    expect(html).toContain('Simulated Pix payments')
    expect(html).toContain('Use this test QR code only in the local simulator.')
  })

  it('accepts only the fixture payload and requires pending expiration', () => {
    expect(readPixSnapshot({ attempts: [pending] })?.attempts[0]).toEqual(pending)
    expect(readPixSnapshot({ attempts: [{ ...pending, payload: '00020126580014br.gov.bcb.pix' }] })).toBeNull()
    expect(readPixSnapshot({ attempts: [{ ...pending, payload: null }] })).toBeNull()
    expect(readPixSnapshot({ attempts: [{ ...pending, expiresAt: null }] })).toBeNull()
    expect(readPixSnapshot({ attempts: [{ ...pending, expiresAt: 'invalid-date' }] })).toBeNull()
  })

  it('recognizes approval solely in a paid response carrying confirmation', () => {
    const confirmedAt = '2030-01-02T11:59:00.000Z'
    expect(readPixSnapshot({ attempts: [{ ...pending, confirmedAt }] })).toBeNull()
    expect(readPixSnapshot({ attempts: [{ ...reserved, state: 'paid' }] })).toBeNull()
    expect(readPixSnapshot({ attempts: [{ ...reserved, state: 'paid', confirmedAt }] })?.attempts[0].state).toBe('paid')
    expect(readPixSnapshot({ attempts: [{ ...pending, state: 'expired' }] })?.attempts[0].state).toBe('expired')
  })

  it('inspects scoped, unique attempts and handles service warnings', () => {
    expect(readPixSnapshot({ attempts: [reserved, { ...reserved, orderId: orderId.toUpperCase() }] })).toBeNull()
    expect(readPixSnapshot({ attempts: [{ ...reserved, amountMinor: 0 }] })).toBeNull()
    expect(readPixSnapshot({ attempts: [{ ...reserved, state: 'confirmed' }] })).toBeNull()
    expect(readPixSnapshot({ attempts: [], warning: 'provider_pending' })).toEqual({ attempts: [], warning: 'provider_pending' })
  })

  it('offers retry only during creation and cancellation only before the charge starts', () => {
    const actions = (state: Parameters<typeof pixActions>[0]) => pixActions(state).map(action => action.action)
    expect(actions('reserved')).toEqual(['start', 'cancel'])
    expect(actions('creating')).toEqual(['start', 'refresh'])
    expect(actions('pending')).toEqual(['refresh'])
    expect(actions('paid')).toEqual([])
    expect(actions('expired')).toEqual([])
    expect(actions('canceled')).toEqual([])
  })
})
