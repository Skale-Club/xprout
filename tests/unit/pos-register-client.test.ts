import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import RegisterClient, { parseRegisterAmount, splitTableCheck, validateCashRefund } from '@/app/(admin)/orders/register/RegisterClient'
import { CashReceipt, CASH_RECEIPT_PRINT_CSS } from '@/app/(admin)/orders/register/CashReceipt'
import { CheckItemPicker, selectedCheckItemTotal } from '@/app/(admin)/orders/register/CheckItemPicker'
import { formatRegisterAmount, REGISTER_COPY, registerErrorMessage } from '@/app/(admin)/orders/register/register-copy'
import type { CheckItemSplit } from '@/lib/orders/check-item-split'

describe('cash register amount entry', () => {
  it.each([['0', 0], [' 12.03 ', 1203], ['12,5', 1250], ['.7', 70], ['21.', 2100]] as const)(
    'parses %s directly into integer cents', (input, minor) => {
      expect(parseRegisterAmount(input, 100)).toBe(minor)
    },
  )

  it.each(['', '19.002', '2,000.50', '-1', '1e5', '1152921504606846976'])(
    'rejects invalid money input %s', input => {
      expect(parseRegisterAmount(input, 100)).toBeNull()
    },
  )

  it('uses whole minor units for a zero-decimal currency', () => {
    expect(parseRegisterAmount('1200', 1)).toBe(1200)
    expect(parseRegisterAmount('12.00', 1)).toBeNull()
  })

  it('accepts all minor digits of a three-decimal currency', () => {
    expect(parseRegisterAmount('7.012', 1000)).toBe(7012)
    expect(parseRegisterAmount('7.0124', 1000)).toBeNull()
  })

  it('renders the branch chooser and drawer loading state before operations are available', () => {
    const html = renderToStaticMarkup(createElement(RegisterClient, {
      locations: [{ id: 'north', name: 'North Branch' }, { id: 'south', name: 'South Branch' }],
      currency: 'USD', canManage: true, recoveryScope: 'tenant:actor', initialLocationId: 'south',
    }))
    expect(html).toContain('North Branch')
    expect(html).toContain('South Branch')
    expect(html).toMatch(/value="south" selected="">South Branch/)
    expect(html).toContain('Refreshing register')
    expect(html).not.toContain('Record cash payment')
  })
})

describe('cash refund entry', () => {
  const order = { id: 'order', label: '#ORDER', remainingMinor: 725 }

  it('accepts both a partial refund and the full remaining amount', () => {
    expect(validateCashRefund(1, 'Wrong item', order)).toBeNull()
    expect(validateCashRefund(725, 'Wrong item', order)).toBeNull()
  })

  it('requires the entire receipt amount for an item payment refund', () => {
    const itemReceipt = { remainingMinor: 725, fullRefundOnly: true }
    expect(validateCashRefund(724, 'Wrong item', itemReceipt, 'pt-BR')).toContain('estorno integral')
    expect(validateCashRefund(725, 'Wrong item', itemReceipt, 'pt-BR')).toBeNull()
  })

  it('rejects an amount above the remaining cash or a zero amount', () => {
    expect(validateCashRefund(726, 'Wrong item', order)).toMatch(/exceeds/)
    expect(validateCashRefund(0, 'Wrong item', order)).toMatch(/greater than zero/)
  })

  it('requires a currently refundable order and a nonblank reason', () => {
    expect(validateCashRefund(725, 'Wrong item')).toMatch(/choose a refundable/i)
    expect(validateCashRefund(725, '   ', order)).toMatch(/enter a reason/i)
  })
})

describe('table check item selection', () => {
  const split: CheckItemSplit = {
    enabled: true, lines: [
      { itemId: 'pastel', name: 'Pastel', units: [{ unit: 1, amountMinor: 723, paid: true }, { unit: 2, amountMinor: 724, paid: false }] },
      { itemId: 'juice', name: 'Suco de laranja', units: [{ unit: 1, amountMinor: 510, paid: false }] },
    ],
  }

  const selected = [{ itemId: 'pastel', unit: 2, amountMinor: 724 }, { itemId: 'juice', unit: 1, amountMinor: 510 }]

  it('sums the selected units and rejects selections that changed in a newer snapshot', () => {
    expect(selectedCheckItemTotal(split, selected)).toBe(1234)
    expect(selectedCheckItemTotal(split, [{ ...selected[0], unit: 1, amountMinor: 723 }])).toBeNull()
    expect(selectedCheckItemTotal(split, [{ ...selected[0], amountMinor: 723 }])).toBeNull()
    expect(selectedCheckItemTotal({ ...split, enabled: false }, selected)).toBeNull()
  })

  it('renders the available units as checkboxes, and shows paid units and amount in Brazilian Portuguese', () => {
    const markup = renderToStaticMarkup(createElement(CheckItemPicker, {
      split, selected, total: selectedCheckItemTotal(split, selected),
      format: amount => formatRegisterAmount(amount, 'BRL', 'pt-BR'), onChange: () => {}, locale: 'pt-BR',
    }))
    expect(markup).toContain('Pastel · unidade 1 · Pago')
    expect(markup).toContain('Pastel · unidade 2')
    expect(markup.match(/type="checkbox"/g)).toHaveLength(2)
    expect(markup).toContain('12,34')
    expect(registerErrorMessage({ error: 'This table check item unit is already paid' }, '', 'pt-BR')).toContain('já foi paga')
  })
})

describe('equal table check split', () => {
  it('assigns any remaining minor units to the last person', () => {
    const shares = splitTableCheck(1000, 3)
    expect(shares).toEqual({ firstMinor: 333, lastMinor: 334 })
    expect(REGISTER_COPY['en-US'].splitShares(3, '$3.33', '$3.34')).toBe('2 × $3.33 + $3.34 (last person)')
    expect(REGISTER_COPY['pt-BR'].splitShares(3, 'R$ 3,33', 'R$ 3,34')).toBe('2 × R$ 3,33 + R$ 3,34 (última pessoa)')
  })

  it('recalculates from the outstanding balance and people who still need to pay', () => {
    expect(splitTableCheck(1000 - 333, 2)).toEqual({ firstMinor: 333, lastMinor: 334 })
    expect(splitTableCheck(1000 - 400, 2)).toEqual({ firstMinor: 300, lastMinor: 300 })
  })

  it('requires two to twenty people and a positive share for everyone', () => {
    expect(splitTableCheck(20, 20)).toEqual({ firstMinor: 1, lastMinor: 1 })
    for (const people of [0, 1, 2.5, 21]) expect(splitTableCheck(1000, people)).toBeNull()
    expect(splitTableCheck(2, 3)).toBeNull()
    expect(splitTableCheck(10.25, 2)).toBeNull()
  })
})

describe('Brazilian cash register and paper receipt', () => {
  const locations = [{ id: 'unit-a', name: 'Unidade Centro' }]

  it('defaults to Brazilian Portuguese for BRL and respects the explicit locale for other currencies', () => {
    const ptProps = { locations, currency: 'BRL', canManage: true, recoveryScope: 'tenant:actor' }
    const pt = renderToStaticMarkup(createElement(RegisterClient, ptProps))
    const en = renderToStaticMarkup(createElement(RegisterClient, { ...ptProps, locale: 'en-US' }))
    expect(pt).toContain('lang="pt-BR"')
    expect(pt).toContain('Atualizando o caixa')
    expect(pt).toContain('Unidade Centro')
    expect(en).toContain('Cash register')
    expect(formatRegisterAmount(123456, 'BRL', 'pt-BR')).toMatch(/R\$\s1\.234,56/)
    expect(formatRegisterAmount(123456, 'USD', 'pt-BR')).toMatch(/US\$\s1\.234,56/)
  })

  it('localizes refund validation and known errors with a translated fallback', () => {
    const { load } = REGISTER_COPY['pt-BR'].error
    expect(validateCashRefund(100, '', undefined, 'pt-BR')).toMatch(/pedido pago em dinheiro/)
    expect(registerErrorMessage({ error: 'Invalid cash amount' }, load, 'pt-BR')).toBe('Valor em dinheiro inválido.')
    expect(registerErrorMessage({ error: 'Unknown message from server' }, load, 'pt-BR')).toBe(load)
    expect(registerErrorMessage({ error: 'Payment exceeds the table check balance' }, load, 'pt-BR')).toContain('saldo da conta de mesa')
    expect(REGISTER_COPY['pt-BR'].checkRefundRecorded('R$ 2,00', 'R$ 8,67')).toBe('Estorno de R$ 2,00 em dinheiro registrado. Saldo da mesa após o estorno: R$ 8,67.')
    expect(registerErrorMessage({ error: 'Table payment receipt not found for this check' }, load, 'pt-BR')).toContain('Comprovante de pagamento')
  })

  it('prints only payment details within the width available on an 80 mm roll', () => {
    const markup = renderToStaticMarkup(createElement(CashReceipt, {
      receipt: { entryId: 'receipt-123', orderId: 'ab12cd34-order', appliedMinor: 3125, receivedMinor: 4000, changeMinor: 875, currency: 'BRL', createdAt: '2026-12-04T20:30:00Z' },
      locale: 'pt-BR', restaurantName: 'Casa do Pão', locationName: locations[0].name,
    }))
    for (const text of ['Casa do Pão', 'Unidade Centro', 'Comprovante de pagamento', 'Sem valor fiscal', 'Pedido #AB12CD34', '#receipt-123', 'Valor pago', 'Dinheiro recebido', 'Troco', '31,25', '40,00', '8,75']) {
      expect(markup).toContain(text)
    }
    expect(markup).toContain('dateTime="2026-12-04T20:30:00Z"')
    expect(CASH_RECEIPT_PRINT_CSS).toContain('max-width: 72mm')
    expect(CASH_RECEIPT_PRINT_CSS).toContain('body > *:not(.cash-receipt-portal)')
  })

  it('references a table check receipt and its partial amount in Portuguese', () => {
    const markup = renderToStaticMarkup(createElement(CashReceipt, {
      receipt: { entryId: 'table-receipt-23', tableCheckId: 'decaf123-table', appliedMinor: 1500, receivedMinor: 2000, changeMinor: 500, currency: 'BRL',
        itemLines: [{ itemId: 'item-abc', name: 'Porção de mandioca', quantity: 2, amountMinor: 1500 }] },
      locale: 'pt-BR',
    }))
    expect(markup).toContain('Conta da mesa #DECAF123')
    expect(markup).toContain('Itens pagos')
    expect(markup).toContain('2 × Porção de mandioca')
    expect(markup).toContain('15,00')
    expect(markup).toContain('5,00')
  })
})
