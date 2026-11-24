import { after } from 'next/server'
import { posSandboxSelected } from './security'

/** Schedule only after COMMIT; a crash leaves the durable pending row recoverable. */
export function schedulePosSandbox(tenantId: string) {
  if (!posSandboxSelected()) return
  try {
    after(async () => {
      try { const { flushPosSandbox } = await import('./runtime'); await flushPosSandbox(tenantId) }
      catch { /* Opening the authorized POS workbench can recover pending work. */ }
    })
  } catch { /* No request lifecycle in CLI/unit tests; never send inline instead. */ }
}
