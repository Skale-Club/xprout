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
})
