import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import RegisterClient from '@/app/(admin)/orders/register/RegisterClient'
import { readTerminalSnapshot, terminalActions } from '@/app/(admin)/orders/register/TerminalRegister'

const reserved = {
  orderId: '2def159d-e73a-4332-8d71-b08fa8218123',
  amountMinor: 1925,
  state: 'reserved',
  generation: 0,
  confirmedAt: null,
  submitted: false,
}

describe('simulated Terminal register', () => {
  it('only renders the independent Terminal section for a configured location', () => {
    const props = {
      locations: [{ id: 'pilot', name: 'Pilot' }, { id: 'cash-only', name: 'Cash only' }],
      currency: 'USD', canManage: false, recoveryScope: 'test', terminalLocationIds: ['pilot'],
    }
    const pilot = renderToStaticMarkup(createElement(RegisterClient, { ...props, initialLocationId: 'pilot' }))
    const other = renderToStaticMarkup(createElement(RegisterClient, { ...props, initialLocationId: 'cash-only' }))

    expect(pilot).toContain('Simulated card payments')
    expect(pilot).toContain('Updating card payments')
    expect(other).toContain('Refreshing register')
    expect(other).not.toContain('Simulated card payments')
  })

  it('renders Portuguese copy for an explicitly localized location', () => {
    const html = renderToStaticMarkup(createElement(RegisterClient, {
      locations: [{ id: 'pilot', name: 'Unidade piloto' }],
      currency: 'USD', canManage: false, recoveryScope: 'test', terminalLocationIds: ['pilot'],
      locale: 'pt-BR',
    }))
    expect(html).toContain('Pagamentos por cartão simulado')
    expect(html).toContain('Atualizando pagamentos por cartão')
  })

  it('keeps submission pending until the server returns a paid state and evidence', () => {
    const reader = { ...reserved, state: 'reader', generation: 1, submitted: true }
    const paid = { ...reader, state: 'paid' }

    expect(readTerminalSnapshot({ attempts: [reader] })?.attempts[0]).toMatchObject({ state: 'reader' })
    expect(readTerminalSnapshot({ attempts: [paid] })).toBeNull()
    expect(readTerminalSnapshot({ attempts: [{ ...paid, confirmedAt: '2030-01-02T12:00:00.000Z' }] })?.attempts[0])
      .toMatchObject({ state: 'paid' })
  })

  it('rejects duplicate rows and incomplete provider responses', () => {
    expect(readTerminalSnapshot({ attempts: [reserved, reserved] })).toBeNull()
    expect(readTerminalSnapshot({ attempts: [{ ...reserved, amountMinor: 0 }] })).toBeNull()
    expect(readTerminalSnapshot({ attempts: [{ ...reserved, state: 'authorized' }] })).toBeNull()
    expect(readTerminalSnapshot({ attempts: [], warning: 'reader_busy' })).toEqual({ attempts: [], warning: 'reader_busy' })
  })

  it('only offers creation, recovery and same-sale retry in the corresponding phases', () => {
    const actions = (state: Parameters<typeof terminalActions>[0]['state'], submitted = false) =>
      terminalActions({ state, submitted }).map(entry => entry.action)

    expect(actions('reserved')).toEqual(['start', 'cancel'])
    expect(actions('starting')).toEqual(['start', 'refresh'])
    expect(actions('reader')).toEqual(['refresh', 'start'])
    expect(actions('reader', true)).toEqual(['refresh'])
    expect(actions('declined', true)).toEqual(['retry', 'refresh'])
    expect(actions('paid', true)).toEqual([])
    expect(actions('canceled')).toEqual([])
  })
})
