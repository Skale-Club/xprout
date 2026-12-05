export function registerCloseCsv(drawer: Record<string, unknown>, entries: Record<string, unknown>[], includeTableCheck = false) {
  const columns = [
    'drawer_id', 'location_id', 'currency', 'opened_at', 'opened_by', 'closed_at', 'closed_by',
    'opening_minor', 'expected_minor', 'counted_minor', 'difference_minor',
    'entry_id', 'kind', 'actor_id', 'created_at', 'order_id', 'amount_minor', 'received_minor', 'change_minor', 'reason',
    ...(includeTableCheck ? ['table_check_id', 'reverses_entry_id'] : []),
  ]
  function cell(value: unknown): string {
    if (value === null || value === undefined) return ''
    if (typeof value === 'number') return String(value)
    const valueText = value instanceof Date ? value.toISOString() : String(value)
    // Text from a reason field must remain text when opened in a spreadsheet.
    const text = /^[\p{White_Space}\uFEFF]*[=+\-@]/u.test(valueText) ? `'${valueText}` : valueText
    return `"${text.replaceAll('"', '""')}"`
  }
  const data = entries.map(entry => {
    const row = { ...drawer, ...entry }
    return columns.map(name => cell(row[name])).join(',')
  })
  return '\uFEFF' + [columns.join(','), ...data].join('\r\n') + '\r\n'
}
