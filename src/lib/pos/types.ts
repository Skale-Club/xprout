/** North American launch scope; registration alone never enables a connector. */
export const POS_PROVIDERS = ['square', 'toast', 'clover', 'lightspeed', 'aloha', 'simphony', 'par'] as const
export type PosProvider = typeof POS_PROVIDERS[number]
export type PosFetch = typeof fetch
/** Only implemented adapters may enter the durable dispatch path. */
export const POS_SANDBOX_ORDER_PROVIDERS: readonly PosProvider[] = ['square', 'toast', 'clover', 'simphony', 'par']
/** These contracts cannot safely replay a create after an uncertain outcome. */
export const POS_SINGLE_ATTEMPT_PROVIDERS: readonly PosProvider[] = ['clover', 'simphony', 'par']
export class PosError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message) }
}
export type SandboxCatalogItem = { id: string; name: string; priceMinor: number; currency: string; version: number }
export type SandboxCatalogPage = { items: SandboxCatalogItem[]; cursor: string | null }
export type SandboxOrderInput = { idempotencyKey: string; reference: string; totalMinor?: number; currency?: string; items: Array<{ variationId: string; version: number; quantity: number }> }
export type SandboxOrderResult = { externalId: string; state: string; fulfillmentState?: string; totalMinor?: number; currency?: string }
export interface PosSandboxAdapter {
  verifyConnection(): Promise<{ merchantId: string; locationId: string; name: string; currency: string }>
  listCatalog(cursor?: string): Promise<SandboxCatalogPage>
  createOrder(input: SandboxOrderInput): Promise<SandboxOrderResult>
  getOrder(externalId: string, reference: string): Promise<SandboxOrderResult>
  reconcileOrder?(externalId: string, input: SandboxOrderInput): Promise<SandboxOrderResult>
  recordSandboxPayment?(externalId: string, reference: string, key: string, amountMinor: number, currency: string): Promise<{ externalId: string; state: string }>
}
export type PosActor = { actorId: string; tenantId: string; role: 'store-admin' | 'superadmin' }
export type PosConnection = { provider: PosProvider; locationId: string; merchantId: string; name: string; currency: string; revision: number }
export type PosJob = { id: string; orderId: string; provider: PosProvider; state: 'pending' | 'sending' | 'submitted' | 'failed' | 'blocked'; externalId: string | null; externalState: string | null; fulfillmentState: string | null; paymentId: string | null; errorCode: string | null; attempts: number; createdAt: string }
export type PosOverview = { schemaReady: boolean; sandboxEnabled: boolean; squareOAuthConfigured?: boolean; cloverOAuthConfigured?: boolean; allowedProviders: PosProvider[]; connections: PosConnection[]; jobs: PosJob[] }
export function posProvider(value: unknown): PosProvider {
  if (typeof value !== 'string' || !POS_PROVIDERS.includes(value as PosProvider)) throw new PosError(400, 'invalid_provider', 'Choose a supported POS')
  return value as PosProvider
}
