import { randomUUID } from 'node:crypto'
import { authorizeAdminActor } from './admin-actor'
import type { AdminMenuQuery } from './admin-menus'
import { POS_PROVIDERS, POS_SANDBOX_ORDER_PROVIDERS, POS_SINGLE_ATTEMPT_PROVIDERS, posProvider, PosError, type PosActor, type PosConnection, type PosJob, type PosOverview, type PosProvider, type SandboxCatalogItem, type SandboxOrderInput } from '../pos/types'
import { buildMappedSandboxOrder, type MappedOrder } from '../pos/order'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const id = (value: string) => { if (!UUID.test(value)) throw new PosError(400, 'invalid_id', 'Invalid POS resource') }
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : String(value)
export async function posSchemaReady(query: AdminMenuQuery) {
  return (await query(`SELECT to_regclass('public.pos_tenant_access') IS NOT NULL
    AND to_regclass('public.pos_connections') IS NOT NULL AND to_regclass('public.pos_product_mappings') IS NOT NULL
    AND to_regclass('public.pos_order_deliveries') IS NOT NULL AND to_regclass('public.pos_oauth_attempts') IS NOT NULL
    AND (SELECT count(*) FROM information_schema.columns WHERE table_schema='public'
      AND ((table_name='pos_oauth_attempts' AND column_name='provider')
        OR (table_name='pos_connections' AND column_name IN ('credential_refresh_lease_token','credential_refresh_lease_until'))))=3 AS ready`)).rows[0]?.ready === true
}
async function authorize(query: AdminMenuQuery, actor: PosActor, write: boolean) {
  id(actor.tenantId)
  await authorizeAdminActor(query, actor, write)
  if (!(await posSchemaReady(query))) throw new PosError(503, 'schema_pending', 'POS setup is awaiting its database update')
  if (!(await query('SELECT id FROM public.tenants WHERE id=$1 AND is_active=true', [actor.tenantId])).rows.length) throw new PosError(404, 'tenant_unavailable', 'Restaurant is unavailable')
}
const allowed = (value: unknown): PosProvider[] => Array.isArray(value) ? POS_PROVIDERS.filter(provider => value.includes(provider)) : []
export async function readPosOverview(query: AdminMenuQuery, actor: PosActor, sandboxEnabled: boolean): Promise<PosOverview> {
  id(actor.tenantId); await authorizeAdminActor(query, actor)
  if (!(await posSchemaReady(query))) return { schemaReady: false, sandboxEnabled, allowedProviders: [], connections: [], jobs: [] }
  const access = (await query('SELECT providers FROM public.pos_tenant_access WHERE tenant_id=$1', [actor.tenantId])).rows[0]
  const rows = (await query(`SELECT provider,location_id,merchant_id,display_name,currency,revision FROM public.pos_connections WHERE tenant_id=$1 AND active`, [actor.tenantId])).rows
  const deliveries = (await query(`SELECT id,order_id,provider,state,external_id,external_state,fulfillment_state,payment_id,error_code,attempts,created_at FROM public.pos_order_deliveries WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 20`, [actor.tenantId])).rows
  return { schemaReady: true, sandboxEnabled, allowedProviders: allowed(access?.providers), connections: rows.map(row => ({ provider: row.provider, locationId: row.location_id, merchantId: row.merchant_id, name: row.display_name, currency: row.currency, revision: row.revision } as PosConnection)), jobs: deliveries.map(row => ({ id: row.id, orderId: row.order_id, provider: row.provider, state: row.state, externalId: row.external_id, externalState: row.external_state, fulfillmentState: row.fulfillment_state, paymentId: row.payment_id, errorCode: row.error_code, attempts: row.attempts, createdAt: iso(row.created_at) } as PosJob)) }
}
export async function setPosAccess(query: AdminMenuQuery, actor: PosActor, providers: PosProvider[]) {
  if (actor.role !== 'superadmin') throw new PosError(403, 'forbidden', 'Only a platform administrator can enable POS providers')
  if (providers.length > POS_PROVIDERS.length || providers.some(provider => !POS_PROVIDERS.includes(provider))) throw new PosError(400, 'invalid_providers', 'Invalid POS selection')
  await authorize(query, actor, true)
  await query(`INSERT INTO public.pos_tenant_access(tenant_id,providers) VALUES($1,$2) ON CONFLICT(tenant_id) DO UPDATE SET providers=excluded.providers,updated_at=now()`, [actor.tenantId, [...new Set(providers)]])
  await query(`UPDATE public.pos_connections SET active=false,token_ciphertext=NULL,revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND active AND NOT(provider=ANY($2::text[]))`, [actor.tenantId, providers])
}
export async function assertPosAllowed(query: AdminMenuQuery, actor: PosActor, provider: PosProvider, write = false) {
  await authorize(query, actor, write)
  const access = (await query(`SELECT providers FROM public.pos_tenant_access WHERE tenant_id=$1${write ? ' FOR UPDATE' : ''}`, [actor.tenantId])).rows[0]
  if (!allowed(access?.providers).includes(provider)) throw new PosError(403, 'provider_disabled', 'Your administrator has not enabled this POS')
}
export async function readPosConnection(query: AdminMenuQuery, actor: PosActor, provider: PosProvider, write = false) {
  await assertPosAllowed(query, actor, provider, write)
  const row = (await query(`SELECT provider,location_id,merchant_id,display_name,currency,revision,token_ciphertext FROM public.pos_connections WHERE tenant_id=$1 AND provider=$2 AND active${write ? ' FOR UPDATE' : ''}`, [actor.tenantId, provider])).rows[0]
  if (!row) throw new PosError(409, 'not_connected', 'Connect this POS first')
  return { provider, locationId: String(row.location_id), merchantId: String(row.merchant_id), revision: Number(row.revision), ciphertext: String(row.token_ciphertext) }
}
export async function savePosConnection(query: AdminMenuQuery, actor: PosActor, provider: PosProvider, value: { merchantId: string; locationId: string; name: string; currency: string; ciphertext: string }) {
  await assertPosAllowed(query, actor, provider, true)
  // Switching vendors is explicit: a second active vendor would duplicate orders.
  if ((await query('SELECT provider FROM public.pos_connections WHERE tenant_id=$1 AND active AND provider<>$2', [actor.tenantId, provider])).rows.length) throw new PosError(409, 'other_pos_connected', 'Disconnect the current POS before switching providers')
  await query(`INSERT INTO public.pos_connections(tenant_id,provider,location_id,merchant_id,display_name,currency,token_ciphertext,connected_by)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(tenant_id,provider) DO UPDATE SET location_id=excluded.location_id,merchant_id=excluded.merchant_id,
    display_name=excluded.display_name,currency=excluded.currency,token_ciphertext=excluded.token_ciphertext,connected_by=excluded.connected_by,revision=pos_connections.revision+1,active=true,
    credential_refresh_lease_token=NULL,credential_refresh_lease_until=NULL,updated_at=now()`,
  [actor.tenantId, provider, value.locationId, value.merchantId, value.name.slice(0,255), value.currency, value.ciphertext, actor.actorId])
}
export async function disconnectPos(query: AdminMenuQuery, actor: PosActor, provider: PosProvider) {
  await authorize(query, actor, true)
  await query(`UPDATE public.pos_connections SET active=false,token_ciphertext=NULL,revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND provider=$2 AND active`, [actor.tenantId, provider])
}
export async function posProductOptions(query: AdminMenuQuery, actor: PosActor, provider: PosProvider = 'square') {
  await readPosConnection(query, actor, provider)
  return (await query(`SELECT p.id,p.name,p.price,CASE WHEN m.connection_revision=c.revision THEN m.variation_id ELSE NULL END AS variation_id FROM public.products p LEFT JOIN public.pos_product_mappings m
    ON m.tenant_id=p.tenant_id AND m.product_id=p.id AND m.provider=$2 JOIN public.pos_connections c ON c.tenant_id=p.tenant_id AND c.provider=$2 AND c.active
    WHERE p.tenant_id=$1 ORDER BY p.name,p.id LIMIT 200`, [actor.tenantId, provider])).rows
}
export async function mapPosProduct(query: AdminMenuQuery, actor: PosActor, provider: PosProvider, productId: string, item: SandboxCatalogItem, revision: number) {
  id(productId); const connection = await readPosConnection(query, actor, provider, true)
  if (connection.revision !== revision) throw new PosError(409, 'connection_changed', 'The POS connection changed; reload the catalog')
  if (!(await query('SELECT id FROM public.products WHERE tenant_id=$1 AND id=$2 FOR SHARE', [actor.tenantId, productId])).rows.length) throw new PosError(404, 'product_not_found', 'Product not found')
  await query(`INSERT INTO public.pos_product_mappings(tenant_id,provider,product_id,variation_id,catalog_version,price_minor,currency,connection_revision)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(tenant_id,provider,product_id) DO UPDATE SET variation_id=excluded.variation_id,catalog_version=excluded.catalog_version,
    price_minor=excluded.price_minor,currency=excluded.currency,connection_revision=excluded.connection_revision`,
  [actor.tenantId, provider, productId, item.id, item.version, item.priceMinor, item.currency, revision])
}
/** Called inside the order/payment transaction, never calls the POS network. */
export async function enqueueSandboxOrder(query: AdminMenuQuery, tenantId: string, orderId: string) {
  id(tenantId); id(orderId)
  if (!(await posSchemaReady(query))) return
  await query(`INSERT INTO public.pos_order_deliveries(tenant_id,provider,order_id,connection_revision)
    SELECT c.tenant_id,c.provider,o.id,c.revision FROM public.pos_connections c
    JOIN public.pos_tenant_access a ON a.tenant_id=c.tenant_id AND c.provider=ANY(a.providers)
    JOIN public.orders o ON o.tenant_id=c.tenant_id AND o.id=$2
    WHERE c.tenant_id=$1 AND c.active AND c.provider=ANY($3::text[]) AND o.status IN ('pending','paid')
    ON CONFLICT(tenant_id,provider,order_id) DO NOTHING`, [tenantId, orderId, POS_SANDBOX_ORDER_PROVIDERS])
}
export async function enqueuePosOrder(query: AdminMenuQuery, actor: PosActor, orderId: string, provider: PosProvider = 'square') {
  if (!POS_SANDBOX_ORDER_PROVIDERS.includes(provider)) throw new PosError(409, 'connector_pending', 'This provider cannot submit orders yet')
  await readPosConnection(query, actor, provider, true); id(orderId)
  if (!(await query('SELECT id FROM public.orders WHERE tenant_id=$1 AND id=$2', [actor.tenantId, orderId])).rows.length) throw new PosError(404, 'order_not_found', 'Order not found')
  await enqueueSandboxOrder(query, actor.tenantId, orderId)
  const job = (await query('SELECT id FROM public.pos_order_deliveries WHERE tenant_id=$1 AND provider=$2 AND order_id=$3', [actor.tenantId, provider, orderId])).rows[0]
  if (!job) throw new PosError(409, 'order_not_releasable', 'The order is waiting for payment or has been cancelled')
}
async function mappedPayload(query: AdminMenuQuery, actor: PosActor, jobId: string, orderId: string, revision: number, provider: PosProvider): Promise<SandboxOrderInput> {
  const row = (await query(`SELECT id,order_type,status,currency,total,to_jsonb(o)->>'tax_cents' AS tax_cents,to_jsonb(o)->>'discount_cents' AS discount_cents,
    tip_cents,delivery_fee_cents,to_jsonb(o)->>'scheduled_for' AS scheduled_for FROM public.orders o WHERE tenant_id=$1 AND id=$2`, [actor.tenantId, orderId])).rows[0]
  if (!row) throw new PosError(404, 'order_not_found', 'Order not found')
  const lines = (await query(`SELECT i.quantity,i.unit_price,i.selected_options,i.ingredient_modifications,i.notes,m.variation_id,m.catalog_version,m.price_minor,m.currency
    FROM public.order_items i JOIN public.orders o ON o.id=i.order_id AND o.tenant_id=$1
    LEFT JOIN public.pos_product_mappings m ON m.tenant_id=o.tenant_id AND m.provider=$4 AND m.product_id=i.product_id AND m.connection_revision=$3
    WHERE i.order_id=$2 ORDER BY i.id LIMIT 21`, [actor.tenantId, orderId, revision, provider])).rows
  const order: MappedOrder = { id: orderId, jobId, type: String(row.order_type), status: String(row.status), currency: String(row.currency), total: Number(row.total),
    taxCents: Number(row.tax_cents ?? 0), discountCents: Number(row.discount_cents ?? 0), tipCents: Number(row.tip_cents ?? 0), deliveryFeeCents: Number(row.delivery_fee_cents ?? 0), scheduledFor: row.scheduled_for,
    lines: lines.map(line => ({ quantity: Number(line.quantity), unitPrice: Number(line.unit_price), variationId: line.variation_id == null ? null : String(line.variation_id), version: line.catalog_version == null ? null : Number(line.catalog_version), priceMinor: line.price_minor == null ? null : Number(line.price_minor), currency: line.currency == null ? null : String(line.currency), selectedOptions: line.selected_options, ingredientModifications: line.ingredient_modifications, notes: line.notes == null ? null : String(line.notes) })) }
  return buildMappedSandboxOrder(order)
}
export async function posJobProvider(query: AdminMenuQuery, actor: PosActor, jobId: string): Promise<PosProvider> {
  id(jobId); await authorize(query, actor, false)
  const job = (await query('SELECT provider FROM public.pos_order_deliveries WHERE tenant_id=$1 AND id=$2', [actor.tenantId, jobId])).rows[0]
  if (!job) throw new PosError(404, 'job_not_found', 'POS delivery not found')
  return posProvider(job.provider)
}
export async function claimPosJob(query: AdminMenuQuery, actor: PosActor, jobId: string, provider: PosProvider = 'square') {
  id(jobId); const connection = await readPosConnection(query, actor, provider, true)
  if (!POS_SANDBOX_ORDER_PROVIDERS.includes(provider)) throw new PosError(409, 'connector_pending', 'This provider cannot submit orders yet')
  const job = (await query('SELECT * FROM public.pos_order_deliveries WHERE tenant_id=$1 AND id=$2 AND provider=$3 FOR UPDATE', [actor.tenantId, jobId, provider])).rows[0]
  if (!job) throw new PosError(404, 'job_not_found', 'POS delivery not found')
  if (job.state === 'submitted') return { submitted: true as const, externalId: String(job.external_id) }
  if (Number(job.connection_revision) !== connection.revision) throw new PosError(409, 'connection_changed', 'This delivery belongs to an earlier POS connection')
  if ((job.state === 'sending' && new Date(String(job.lease_until)).getTime() > Date.now()) || Number(job.attempts) >= 5) throw new PosError(409, 'delivery_busy', 'This delivery is running or has reached its retry limit')
  // These providers lack a durable, cross-restart replay guarantee.
  // An expired lease or failed COMMIT must never authorize another create.
  if (POS_SINGLE_ATTEMPT_PROVIDERS.includes(provider) && Number(job.attempts) > 0) {
    const error = new PosError(409, `${provider}_reconciliation_required`, 'Verify the previous POS order before taking any further action')
    await query(`UPDATE public.pos_order_deliveries SET state='blocked',error_code=$3,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE tenant_id=$1 AND id=$2`, [actor.tenantId, jobId, error.code])
    return { blocked: true as const, error }
  }
  let payload: SandboxOrderInput
  try {
    const current = (await query(`SELECT status FROM public.orders WHERE tenant_id=$1 AND id=$2`, [actor.tenantId, job.order_id])).rows[0]
    if (!current || !['pending','paid','preparing','ready','done'].includes(String(current.status))) throw new PosError(409, 'order_not_releasable', 'The order is waiting for payment or has been cancelled')
    if (provider !== 'square' && current.status !== 'pending') throw new PosError(409, `${provider}_payment_unverified`, 'This connector accepts only pending test orders; paid or progressed orders need the verified payment integration')
    payload = job.payload ? job.payload as SandboxOrderInput : await mappedPayload(query, actor, jobId, String(job.order_id), connection.revision, provider)
  }
  catch (error) {
    if (!(error instanceof PosError)) throw error
    await query(`UPDATE public.pos_order_deliveries SET state='blocked',error_code=$3,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE tenant_id=$1 AND id=$2`, [actor.tenantId, jobId, error.code])
    return { blocked: true as const, error }
  }
  const leaseToken = randomUUID()
  await query(`UPDATE public.pos_order_deliveries SET state='sending',attempts=attempts+1,payload=$3::jsonb,lease_token=$4,lease_until=now()+interval '2 minutes',error_code=NULL,updated_at=now() WHERE tenant_id=$1 AND id=$2`, [actor.tenantId, jobId, JSON.stringify(payload), leaseToken])
  return { claimed: true as const, connection, leaseToken, payload }
}
export async function settlePosJob(query: AdminMenuQuery, tenantId: string, jobId: string, leaseToken: string, result: { externalId: string; state: string; fulfillmentState?: string } | { errorCode: string; blocked?: boolean }) {
  id(tenantId); id(jobId); id(leaseToken)
  const rows = (await query(`UPDATE public.pos_order_deliveries SET state=$4,external_id=$5,external_state=$6,error_code=$7,fulfillment_state=$8,
    next_attempt_at=now()+make_interval(secs=>power(2,attempts)::int*10),lease_token=NULL,lease_until=NULL,updated_at=now()
    WHERE tenant_id=$1 AND id=$2 AND lease_token=$3 AND state='sending' RETURNING id`, [tenantId, jobId, leaseToken, 'errorCode' in result ? result.blocked ? 'blocked' : 'failed' : 'submitted', 'externalId' in result ? result.externalId : null, 'state' in result ? result.state : null, 'errorCode' in result ? result.errorCode : null, 'fulfillmentState' in result ? result.fulfillmentState ?? null : null])).rows
  if (rows.length !== 1) throw new PosError(409, 'lease_expired', 'POS delivery ownership changed; reload its status')
}
/** Read a single-attempt delivery for reconciliation, never for resubmission. */
export async function posReconciliationFacts(query: AdminMenuQuery, actor: PosActor, jobId: string, write = false, provider: PosProvider = 'clover') {
  id(jobId)
  if (!POS_SINGLE_ATTEMPT_PROVIDERS.includes(provider)) throw new PosError(409, 'reconciliation_unavailable', 'This connector does not use manual reconciliation')
  const connection = await readPosConnection(query, actor, provider, write)
  const job = (await query(`SELECT order_id,payload,connection_revision,attempts,state,lease_until FROM public.pos_order_deliveries
    WHERE tenant_id=$1 AND id=$2 AND provider=$3${write ? ' FOR UPDATE' : ''}`, [actor.tenantId, jobId, provider])).rows[0]
  if (!job || !['sending','failed','blocked'].includes(String(job.state)) || Number(job.attempts) < 1) throw new PosError(409, 'reconciliation_unavailable', 'Choose an attempted POS delivery that needs verification')
  if (connection.revision !== Number(job.connection_revision)) throw new PosError(409, 'connection_changed', 'This delivery belongs to an earlier POS connection')
  if (job.state === 'sending' && new Date(String(job.lease_until)).getTime() > Date.now()) throw new PosError(409, 'delivery_busy', 'Wait for the running POS attempt before verifying it')
  const payload = job.payload as SandboxOrderInput | null
  if (!payload || payload.reference !== String(job.order_id) || !Number.isSafeInteger(payload.totalMinor) || payload.totalMinor! < 0
    || typeof payload.currency !== 'string' || !Array.isArray(payload.items) || !payload.items.length) throw new PosError(409, 'reconciliation_unavailable', 'The original POS order evidence is unavailable')
  return { connection, payload }
}
export async function completePosReconciliation(query: AdminMenuQuery, actor: PosActor, jobId: string, revision: number, result: { externalId: string; state: string; fulfillmentState?: string; totalMinor?: number; currency?: string }, provider: PosProvider = 'clover') {
  const facts = await posReconciliationFacts(query, actor, jobId, true, provider)
  if (facts.connection.revision !== revision || result.totalMinor !== facts.payload.totalMinor || result.currency !== facts.payload.currency) throw new PosError(409, 'provider_total_mismatch', 'The POS receipt does not match the original Xprout delivery')
  const saved = await query(`UPDATE public.pos_order_deliveries SET state='submitted',external_id=$3,external_state=$4,fulfillment_state=$5,
    error_code=NULL,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE tenant_id=$1 AND id=$2 AND provider=$7
    AND connection_revision=$6 AND attempts>0 AND state IN ('sending','failed','blocked') RETURNING id`,
  [actor.tenantId, jobId, result.externalId, result.state, result.fulfillmentState ?? null, revision, provider])
  if (saved.rows.length !== 1) throw new PosError(409, 'connection_changed', 'The POS delivery changed; reload its status')
}
export async function refreshPosJob(query: AdminMenuQuery, actor: PosActor, jobId: string, result: { externalId: string; state: string; fulfillmentState?: string }, revision: number, provider: PosProvider = 'square') {
  const connection = await readPosConnection(query, actor, provider, true)
  if (revision !== connection.revision) throw new PosError(409, 'connection_changed', 'The POS connection changed')
  const saved = await query(`UPDATE public.pos_order_deliveries SET external_state=$4,fulfillment_state=$6,updated_at=now() WHERE tenant_id=$1 AND id=$2 AND external_id=$3 AND provider=$7 AND connection_revision=$5 AND state='submitted' RETURNING id`, [actor.tenantId, jobId, result.externalId, result.state, revision, result.fulfillmentState ?? null, provider])
  if (saved.rows.length !== 1) throw new PosError(409, 'connection_changed', 'The POS delivery changed; reload its status')
}
export async function sandboxPaymentFacts(query: AdminMenuQuery, actor: PosActor, jobId: string, provider: PosProvider = 'square') {
  id(jobId); const connection = await readPosConnection(query, actor, provider)
  const row = (await query(`SELECT d.external_id,d.order_id,o.total,o.currency FROM public.pos_order_deliveries d
    JOIN public.orders o ON o.id=d.order_id AND o.tenant_id=d.tenant_id
    WHERE d.tenant_id=$1 AND d.id=$2 AND d.provider=$4 AND d.connection_revision=$3 AND d.state='submitted'
    AND o.status IN ('pending','paid','preparing','ready','done')`, [actor.tenantId, jobId, connection.revision, provider])).rows[0]
  if (!row || !row.external_id) throw new PosError(409, 'order_not_payable', 'Choose a submitted, active test order')
  return { connection, externalId: String(row.external_id), reference: String(row.order_id), amountMinor: Math.round(Number(row.total) * 100), currency: String(row.currency) }
}
export async function recordPosSandboxPayment(query: AdminMenuQuery, actor: PosActor, jobId: string, revision: number, paymentId: string, provider: PosProvider = 'square') {
  const connection = await readPosConnection(query, actor, provider, true)
  if (revision !== connection.revision) throw new PosError(409, 'connection_changed', 'The POS connection changed')
  const result = await query(`UPDATE public.pos_order_deliveries SET payment_id=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2 AND connection_revision=$4 AND provider=$5 AND state='submitted' RETURNING id`, [actor.tenantId, jobId, paymentId, revision, provider])
  if (result.rows.length !== 1) throw new PosError(409, 'connection_changed', 'POS payment readback could not be recorded; reload the connection')
}
export async function submittedPosJob(query: AdminMenuQuery, actor: PosActor, jobId: string, provider: PosProvider = 'square') {
  id(jobId); const connection = await readPosConnection(query, actor, provider)
  const row = (await query(`SELECT external_id,order_id FROM public.pos_order_deliveries WHERE tenant_id=$1 AND id=$2 AND provider=$4 AND connection_revision=$3 AND state='submitted'`, [actor.tenantId, jobId, connection.revision, provider])).rows[0]
  if (!row || !row.external_id) throw new PosError(404, 'job_not_found', 'Submitted POS delivery not found')
  return { externalId: String(row.external_id), reference: String(row.order_id) }
}
/** Server-only recovery reads the owner who connected the account, never the shopper. */
export async function pendingPosWork(query: AdminMenuQuery, tenantId: string): Promise<{ actor: PosActor; jobs: string[] } | null> {
  id(tenantId); if (!(await posSchemaReady(query))) return null
  const owner = (await query(`SELECT p.id,p.role FROM public.pos_connections c JOIN public.profiles p ON p.id=c.connected_by
    JOIN public.app_accounts u ON u.id=p.id AND u.disabled_at IS NULL
    JOIN public.pos_tenant_access a ON a.tenant_id=c.tenant_id AND c.provider=ANY(a.providers)
    WHERE c.tenant_id=$1 AND c.provider=ANY($2::text[]) AND c.active AND p.must_change_password=false
    AND (p.role='superadmin' OR (p.role='store-admin' AND p.tenant_id=c.tenant_id))`, [tenantId, POS_SANDBOX_ORDER_PROVIDERS])).rows[0]
  if (!owner) return null
  const actor: PosActor = { actorId: String(owner.id), role: owner.role as PosActor['role'], tenantId }
  const rows = (await query(`SELECT d.id FROM public.pos_order_deliveries d JOIN public.pos_connections c ON c.tenant_id=d.tenant_id AND c.provider=d.provider AND c.active AND c.revision=d.connection_revision
    WHERE d.tenant_id=$1 AND d.provider=ANY($2::text[]) AND d.attempts<5 AND d.next_attempt_at<=now()
    AND (d.state IN ('pending','failed') OR (d.state='sending' AND d.lease_until<=now())) ORDER BY d.created_at LIMIT 3`, [tenantId, POS_SANDBOX_ORDER_PROVIDERS])).rows
  return { actor, jobs: rows.map(row => String(row.id)) }
}
export async function refreshPosCredentials(query: AdminMenuQuery, actor: PosActor, revision: number, previousCiphertext: string, ciphertext: string) {
  await assertPosAllowed(query, actor, 'square', true)
  const result = await query(`UPDATE public.pos_connections SET token_ciphertext=$5,updated_at=now() WHERE tenant_id=$1 AND provider='square' AND active AND revision=$2 AND token_ciphertext=$3 AND merchant_id=$4 RETURNING tenant_id`, [actor.tenantId, revision, previousCiphertext, (await readPosConnection(query, actor, 'square')).merchantId, ciphertext])
  if (result.rows.length !== 1) throw new PosError(409, 'connection_changed', 'The POS credentials changed; retry the request')
}
