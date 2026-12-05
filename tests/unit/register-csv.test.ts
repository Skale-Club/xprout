import { expect, it } from 'vitest'
import { registerCloseCsv } from '@/lib/orders/register-csv'

it('exports the register currency, numeric variance and escaped movement reason', () => {
  const report = registerCloseCsv({
    drawer_id: 'fixture', currency: 'BRL', difference_minor: -50,
    closed_at: new Date('2026-12-04T22:00:00Z'),
  }, [{ entry_id: 'entry', kind: 'refund', amount_minor: 200, reason: ' =HYPERLINK("x")\nDevolução' }])
  expect(report).toContain('2026-12-04T22:00:00.000Z')
  expect(report).toContain('"BRL"')
  expect(report).toContain(',-50,')
  expect(report).toContain(`"' =HYPERLINK(""x"")\nDevolução"`)
  expect(report).not.toContain('table_check_id')
})

it('exports a table check reference with its original tender and change', () => {
  const report = registerCloseCsv({ currency: 'USD' }, [{
    entry_id: 'cash-entry', kind: 'check_collect', table_check_id: 'check-entry', amount_minor: 400, received_minor: 500, change_minor: 100,
  }], true)
  expect(report).toContain('change_minor,reason,table_check_id,reverses_entry_id\r\n')
  expect(report).toContain('400,500,100,,"check-entry",\r\n')
})

it('preserves the original receipt identifier for a table payment refund', () => {
  const report = registerCloseCsv({ currency: 'USD' }, [{
    entry_id: 'refund-entry', kind: 'check_refund', table_check_id: 'check-entry', amount_minor: 200, reverses_entry_id: 'cash-entry',
  }], true)
  expect(report).toContain('"check_refund"')
  expect(report).toContain('200,,,,"check-entry","cash-entry"\r\n')
})
