import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import pg from 'pg'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const PROJECT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/
const SUBJECT = /^[A-Za-z0-9_-]{1,128}$/
const SLUG = 'xprout-play-review'
const PLAN = 'payments'
const CONSTRAINT = 'app_identity_bindings_play_review_provider_check'

class ProvisioningError extends Error {}
function requireCondition(condition, message) {
  if (!condition) throw new ProvisioningError(message)
}

export function readOptions(args) {
  let mode = 'plan'
  let selectedMode = false
  let enableChat = false
  const values = {}
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (['--plan', '--inspect', '--apply'].includes(arg)) {
      requireCondition(!selectedMode, 'Choose a single operation')
      mode = arg.slice(2)
      selectedMode = true
    } else if (arg === '--enable-chat') {
      requireCondition(!enableChat, 'Duplicate chat setting')
      enableChat = true
    } else {
      const key = { '--tenant-id': 'tenantId', '--user-id': 'userId', '--project': 'projectId', '--subject': 'subject',
        '--guest-user-id': 'guestUserId', '--guest-subject': 'guestSubject' }[arg]
      requireCondition(key && !values[key] && typeof args[index + 1] === 'string', 'Unknown or duplicate option')
      values[key] = args[++index]
    }
  }
  requireCondition(UUID.test(values.tenantId) && UUID.test(values.userId), 'Explicit tenant and user UUIDs are required')
  const tenantId = values.tenantId.toLowerCase(), userId = values.userId.toLowerCase()
  requireCondition(tenantId !== userId && typeof values.projectId === 'string' && PROJECT.test(values.projectId) &&
    values.projectId.startsWith('xprout-play-review-') && typeof values.subject === 'string' && SUBJECT.test(values.subject), 'Dedicated review project, provider UID and distinct local UUIDs are required')
  let guest = null
  if (values.guestUserId || values.guestSubject) {
    const guestUserId = values.guestUserId?.toLowerCase()
    requireCondition(UUID.test(guestUserId) && ![userId, tenantId, fixtureId(tenantId, 'sample-staff')].includes(guestUserId) &&
      typeof values.guestSubject === 'string' && SUBJECT.test(values.guestSubject) && values.guestSubject !== values.subject,
      'The guest requires an independent user UUID and provider UID')
    guest = { userId: guestUserId, subject: values.guestSubject }
  }
  return { mode, enableChat, tenantId, userId, projectId: values.projectId, subject: values.subject, guest }
}

function fixtureId(tenantId, label) {
  const hex = createHash('sha256').update(JSON.stringify([SLUG, tenantId, label])).digest('hex')
  const variant = (8 | (Number.parseInt(hex[16], 16) & 3)).toString(16)
  return [hex.slice(0, 8), hex.slice(8, 12), '4' + hex.slice(13, 16), variant + hex.slice(17, 20), hex.slice(20, 32)].join('-')
}

export function createFixture(tenantId) {
  const id = label => fixtureId(tenantId, label)
  const categories = [
    { id: id('mains'), name: 'From the kitchen' },
    { id: id('drinks'), name: 'Drinks' },
  ]
  const products = [
    { id: id('grain-bowl'), category: categories[0].id, name: 'Harvest grain bowl', description: 'Roasted squash, farro, greens and lemon dressing.', price: '14.00' },
    { id: id('sandwich'), category: categories[0].id, name: 'Garden focaccia', description: 'Roasted vegetables, basil and olive oil on house focaccia.', price: '12.00' },
    { id: id('iced-tea'), category: categories[1].id, name: 'Peach iced tea', description: 'Steeped black tea, peach and a slice of lemon.', price: '4.50' },
  ]
  const tables = ['Table 1', 'Table 2', 'Patio 1'].map(name => ({ id: id(name), name }))
  return {
    menuId: id('main-menu'),
    staffId: id('sample-staff'),
    categories, products, tables,
    orders: ['pending', 'preparing', 'done'].map((status, index) => ({
      id: id('order-' + status), itemId: id('line-' + status), status, table: tables[index], product: products[index],
    })),
  }
}

const columns = {
  tenants: 'id slug name plan is_active is_demo published_at',
  profiles: 'id tenant_id role full_name phone must_change_password',
  app_accounts: 'id disabled_at',
  app_identity_bindings: 'project_id subject user_id provider binding_proof disabled_at',
  identity_google_subject_claims: 'account_id',
  plans: 'id slug is_active features',
  tenant_subscriptions: 'tenant_id plan_id status billing_cycle override_monthly_price override_annual_price override_transaction_fee_pct override_notes stripe_customer_id stripe_subscription_id chat_addon_override',
  stripe_connections: 'tenant_id',
  tenant_settings: 'tenant_id country currency orders_enabled direct_orders_enabled table_management_enabled dine_in_enabled pickup_enabled delivery_enabled item_notes_enabled whatsapp_orders_enabled whatsapp',
  menus: 'id tenant_id name slug description language supported_languages purpose is_active is_default is_private position',
  categories: 'id tenant_id menu_id name position',
  products: 'id tenant_id menu_id category_id name description price position',
  restaurant_tables: 'id tenant_id name position',
  orders: 'id tenant_id customer_name customer_phone customer_id customer_phone_e164 status subtotal total currency order_type table_id table_name payment_intent_id notes created_at updated_at',
  order_items: 'id order_id product_id product_name quantity unit_price',
  app_tenant_effects: 'tenant_id',
  chat_addon_settings: 'tenant_id enabled text_enabled audio_enabled audio_provider openrouter_model openrouter_api_key audio_api_key rate_limit_per_phone_per_day',
}

async function verifySchema(client) {
  const { rows: [db] } = await client.query('SELECT current_database() AS database, current_user AS role')
  requireCondition(db?.database === 'xmartmenu' && db.role === 'xmartmenu_owner', 'Explicit owned xmartmenu owner connection required')
  const { rows } = await client.query(
    'SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name=ANY($2::text[])',
    ['public', Object.keys(columns)])
  const actual = new Set(rows.map(row => row.table_name + '.' + row.column_name))
  const expected = Object.entries(columns).flatMap(([table, names]) => names.split(' ').map(name => table + '.' + name))
  const missing = expected.filter(name => !actual.has(name))
  requireCondition(!missing.length, 'Owned reviewer schema missing columns: ' + missing.join(', '))
  const { rows: [constraints] } = await client.query(
    "SELECT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.profiles'::regclass AND contype='f' AND confrelid=to_regclass('auth.users')) AS legacy, " +
    "EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.app_identity_bindings'::regclass AND conname=$1 AND contype='c' AND convalidated) AS ready",
    [CONSTRAINT])
  requireCondition(!constraints?.legacy, 'Legacy Auth profile foreign key is still installed')
  return constraints?.ready === true
}

async function readFixture(client, options, fixture, planId) {
  const { tenantId, userId, projectId, subject, guest } = options
  const roles = new Map([[userId, 'store-admin'], [fixture.staffId, 'store-staff']])
  if (guest) roles.set(guest.userId, 'customer')
  const userIds = [...roles.keys()]
  const { rows: tenants } = await client.query(
    'SELECT id,slug,is_demo,is_active,published_at FROM public.tenants WHERE id=$1 OR slug=$2 LIMIT 2',
    [tenantId, SLUG])
  const { rows: profiles } = await client.query(
    'SELECT id,role,tenant_id,phone,must_change_password FROM public.profiles WHERE tenant_id=$1 OR id=ANY($2::uuid[]) LIMIT $3',
    [tenantId, userIds, userIds.length + 1])
  const { rows: accounts } = await client.query('SELECT id,disabled_at FROM public.app_accounts WHERE id=ANY($1::uuid[])',
    [userIds])
  const { rows: bindings } = await client.query(
    'SELECT project_id,subject,user_id,provider,binding_proof,disabled_at FROM public.app_identity_bindings WHERE project_id=$1 OR user_id=ANY($2::uuid[]) LIMIT $3',
    [projectId, userIds, guest ? 3 : 2])
  const { rows: claims } = await client.query('SELECT 1 FROM public.identity_google_subject_claims WHERE account_id=ANY($1::uuid[]) LIMIT 1',
    [userIds])
  requireCondition(!claims.length, 'A reviewer fixture UUID already has a primary identity claim')
  if (!tenants.length) {
    requireCondition(!profiles.length && !accounts.length && !bindings.length, 'Review profile or identity collision')
    return null
  }
  const tenant = tenants[0]
  requireCondition(tenants.length === 1 && tenant.id === tenantId && tenant.slug === SLUG &&
    tenant.is_demo && tenant.is_active && tenant.published_at === null, 'Review tenant collision or isolation changed')
  requireCondition(profiles.length === roles.size && profiles.every(profile => profile.tenant_id === tenantId &&
    profile.must_change_password === false && profile.phone === null && roles.get(profile.id) === profile.role) &&
    accounts.length === roles.size && accounts.every(account => account.disabled_at === null), 'Review role or profile membership changed')
  const matches = (uid, localId, provider) => bindings.some(binding =>
    binding.project_id === projectId && binding.subject === uid && binding.user_id === localId &&
    binding.provider === provider && binding.binding_proof === 'operator-recovery' && binding.disabled_at === null)
  requireCondition(bindings.length === (guest ? 2 : 1) && matches(subject, userId, 'password') &&
    (!guest || matches(guest.subject, guest.userId, 'phone')), 'Review identity binding collision or state changed')
  const { rows: [grant] } = await client.query(
    "SELECT EXISTS (SELECT FROM public.tenant_subscriptions WHERE tenant_id=$1 AND plan_id=$2 AND status='active' AND billing_cycle='monthly'" +
    " AND override_monthly_price=0 AND override_annual_price=0 AND override_transaction_fee_pct=0 AND stripe_customer_id IS NULL" +
    " AND stripe_subscription_id IS NULL AND chat_addon_override=$3) AS complimentary," +
    " NOT EXISTS (SELECT FROM public.stripe_connections WHERE tenant_id=$1) AS no_stripe," +
    " NOT EXISTS (SELECT FROM public.app_tenant_effects WHERE tenant_id=$1) AS no_tenant_effects",
    [tenantId, planId, options.enableChat])
  requireCondition(grant?.complimentary && grant.no_stripe && grant.no_tenant_effects, 'Review billing, entitlement or integration isolation changed')
  if (options.enableChat) {
    const { rows: [chat] } = await client.query(
      'SELECT enabled,text_enabled,audio_enabled,rate_limit_per_phone_per_day,openrouter_api_key IS NULL AND audio_api_key IS NULL AS no_keys ' +
      'FROM public.chat_addon_settings WHERE tenant_id=$1', [tenantId])
    requireCondition(chat?.enabled && chat.text_enabled && chat.audio_enabled && chat.no_keys &&
      chat.rate_limit_per_phone_per_day === 20, 'Review chat settings or credential isolation changed')
  }
  const { rows: [counts] } = await client.query(
    "SELECT (SELECT count(*)::int FROM public.menus WHERE tenant_id=$1 AND id=$2) AS menus," +
    " (SELECT count(*)::int FROM public.categories WHERE tenant_id=$1 AND menu_id=$2 AND id=ANY($3::uuid[])) AS categories," +
    " (SELECT count(*)::int FROM public.products WHERE tenant_id=$1 AND menu_id=$2 AND id=ANY($4::uuid[])) AS products," +
    " (SELECT count(*)::int FROM public.restaurant_tables WHERE tenant_id=$1 AND id=ANY($5::uuid[])) AS tables," +
    " (SELECT count(*)::int FROM public.orders WHERE tenant_id=$1 AND id=ANY($6::uuid[]) AND customer_id IS NULL AND payment_intent_id IS NULL) AS orders," +
    " (SELECT count(*)::int FROM public.order_items i JOIN public.orders o ON o.id=i.order_id AND o.tenant_id=$1 WHERE i.id=ANY($7::uuid[])) AS items",
    [tenantId, fixture.menuId, fixture.categories.map(x => x.id), fixture.products.map(x => x.id),
      fixture.tables.map(x => x.id), fixture.orders.map(x => x.id), fixture.orders.map(x => x.itemId)])
  requireCondition(counts?.menus === 1 && counts.categories === fixture.categories.length && counts.products === fixture.products.length &&
    counts.tables === fixture.tables.length && counts.orders === fixture.orders.length && counts.items === fixture.orders.length,
    'Review fixtures are incomplete or have been changed')
  return counts
}

async function insertFixture(client, options, fixture, planId) {
  const { tenantId, userId, projectId, subject, enableChat, guest } = options
  await client.query("INSERT INTO public.tenants(id,slug,name,plan,is_active,is_demo,published_at) VALUES($1,$2,'Sample Restaurant',$3,true,true,NULL)",
    [tenantId, SLUG, PLAN])
  await client.query("INSERT INTO public.profiles(id,tenant_id,role,full_name,phone,must_change_password) VALUES " +
    "($1,$2,'store-admin','Sample Restaurant Manager',NULL,false),($3,$2,'store-staff','Sample Kitchen Staff',NULL,false)", [userId, tenantId, fixture.staffId])
  await client.query('INSERT INTO public.app_accounts(id) VALUES($1),($2)', [userId, fixture.staffId])
  await client.query("INSERT INTO public.app_identity_bindings(project_id,subject,user_id,provider,binding_proof) VALUES($1,$2,$3,'password','operator-recovery')",
    [projectId, subject, userId])
  if (guest) {
    await client.query("INSERT INTO public.profiles(id,tenant_id,role,full_name,phone,must_change_password) VALUES($1,$2,'customer','Sample Restaurant Guest',NULL,false)",
      [guest.userId, tenantId])
    await client.query('INSERT INTO public.app_accounts(id) VALUES($1)', [guest.userId])
    await client.query("INSERT INTO public.app_identity_bindings(project_id,subject,user_id,provider,binding_proof) VALUES($1,$2,$3,'phone','operator-recovery')",
      [projectId, guest.subject, guest.userId])
  }
  await client.query("INSERT INTO public.tenant_subscriptions(tenant_id,plan_id,status,billing_cycle,override_monthly_price,override_annual_price,override_transaction_fee_pct,override_notes,chat_addon_override) " +
    "VALUES($1,$2,'active','monthly',0,0,0,'Complimentary Google Play review access',$3)", [tenantId, planId, enableChat])
  if (enableChat) {
    await client.query("INSERT INTO public.chat_addon_settings(tenant_id,enabled,text_enabled,audio_enabled,audio_provider,rate_limit_per_phone_per_day) " +
      "VALUES($1,true,true,true,'whisper',20)", [tenantId])
  }
  await client.query("INSERT INTO public.tenant_settings(tenant_id,country,currency,orders_enabled,direct_orders_enabled,table_management_enabled,dine_in_enabled,pickup_enabled,delivery_enabled,item_notes_enabled,whatsapp_orders_enabled,whatsapp) " +
    "VALUES($1,'US','USD',true,true,true,true,true,false,true,false,NULL)", [tenantId])
  await client.query("INSERT INTO public.menus(id,tenant_id,name,slug,description,language,supported_languages,purpose,is_active,is_default,is_private,position) " +
    "VALUES($1,$2,'Sample Menu','main','Fictional menu for Google Play review','en',ARRAY['en'],'restaurant',true,true,false,0)", [fixture.menuId, tenantId])
  for (const [position, category] of fixture.categories.entries()) {
    await client.query('INSERT INTO public.categories(id,tenant_id,menu_id,name,position) VALUES($1,$2,$3,$4,$5)',
      [category.id, tenantId, fixture.menuId, category.name, position])
  }
  for (const [position, product] of fixture.products.entries()) {
    await client.query('INSERT INTO public.products(id,tenant_id,menu_id,category_id,name,description,price,position) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [product.id, tenantId, fixture.menuId, product.category, product.name, product.description, product.price, position])
  }
  for (const [position, table] of fixture.tables.entries()) {
    await client.query('INSERT INTO public.restaurant_tables(id,tenant_id,name,position) VALUES($1,$2,$3,$4)',
      [table.id, tenantId, table.name, position])
  }
  for (const order of fixture.orders) {
    await client.query("INSERT INTO public.orders(id,tenant_id,customer_name,customer_phone,status,subtotal,total,currency,order_type,table_id,table_name,notes) " +
      "VALUES($1,$2,'Sample Guest','',$3,$4,$4,'USD','dine_in',$5,$6,'Sample cash order')",
      [order.id, tenantId, order.status, order.product.price, order.table.id, order.table.name])
    await client.query('INSERT INTO public.order_items(id,order_id,product_id,product_name,quantity,unit_price) VALUES($1,$2,$3,$4,1,$5)',
      [order.itemId, order.id, order.product.id, order.product.name, order.product.price])
  }
}

export async function provision(client, options) {
  const fixture = createFixture(options.tenantId)
  const receipt = { tenantId: options.tenantId, userId: options.userId, staffId: fixture.staffId, menuId: fixture.menuId,
    slug: SLUG, plan: PLAN, chatEnabled: options.enableChat, ...(options.guest ? { guestUserId: options.guest.userId } : {}) }
  if (options.mode === 'plan') return { ...receipt, status: 'planned', tables: fixture.tables.length, products: fixture.products.length, orders: fixture.orders.length }
  const apply = options.mode === 'apply'
  await client.query(apply ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  try {
    await client.query("SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='5s'; SET LOCAL idle_in_transaction_session_timeout='8s'")
    const bindingConstraintReady = await verifySchema(client)
    requireCondition(!apply || bindingConstraintReady, 'Apply the owned review identity schema change first')
    if (apply) await client.query("SELECT pg_advisory_xact_lock(hashtextextended('xprout-play-review',0))")
    const { rows: plans } = await client.query(
      "SELECT id FROM public.plans WHERE slug=$1 AND is_active AND jsonb_typeof(features)='array' AND features ? 'payments' LIMIT 2", [PLAN])
    requireCondition(plans.length === 1, 'An active Menu + Payments entitlement is required')
    const planId = plans[0].id
    const existing = await readFixture(client, options, fixture, planId)
    if (apply && !existing) await insertFixture(client, options, fixture, planId)
    const counts = apply && !existing ? await readFixture(client, options, fixture, planId) : existing
    requireCondition(!apply || counts, 'Reviewer fixture readback failed')
    await client.query('COMMIT')
    return { ...receipt, status: existing ? 'present' : apply ? 'created' : 'absent', bindingConstraintReady, counts }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  }
}

async function main() {
  let client
  let deadline
  try {
    const options = readOptions(process.argv.slice(2))
    if (options.mode !== 'plan') {
      const connectionString = process.env.PLAY_REVIEW_DATABASE_URL
      let target
      try { target = new URL(connectionString ?? '') } catch {}
      requireCondition(['postgres:', 'postgresql:'].includes(target?.protocol) && target.hostname &&
        target.pathname === '/xmartmenu' && target.username, 'Set PLAY_REVIEW_DATABASE_URL for the selected owned database')
      client = new pg.Client({ connectionString, application_name: 'xprout-play-review-provision', connectionTimeoutMillis: 4_000,
        statement_timeout: 5_000, query_timeout: 6_000 })
      deadline = setTimeout(() => {
        process.stderr.write('Xprout reviewer provisioning timed out\n')
        process.exit(1)
      }, 35_000).unref()
      await client.connect()
    }
    console.log(JSON.stringify(await provision(client, options)))
  } catch (error) {
    const reason = error instanceof ProvisioningError ? error.message : 'Database operation failed'
    const state = typeof error?.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code) ? ' (' + error.code + ')' : ''
    console.error(reason + state)
    process.exitCode = 1
  } finally {
    await client?.end().catch(() => {})
    clearTimeout(deadline)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) await main()
